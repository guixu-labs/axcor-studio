import { memo, useRef, useEffect, useMemo, useState } from 'react';
import { loadWorkbenchState, saveWorkbenchState } from '../workbench/storage';
import { recipeFor } from '../workbench/replay';
import { type WorkflowDialogState, type WorkflowPreferences, workflowItems } from './workflowItems';
import { WorkspaceHome, type HomeProps } from './WorkspaceHome';
import { WorkflowLibrary } from './WorkflowLibrary';
import { WorkflowDialogs } from './WorkflowDialogs';
import { useReportError } from './WorkbenchErrorDialog';
import type { useAgentChat } from './AgentSidebar';

interface StartProps extends Omit<HomeProps, 'items' | 'show' | 'pins' | 'togglePin' | 'paths' | 'lastRun'> {
  chat: ReturnType<typeof useAgentChat>;
  page: 'home' | 'library' | undefined;
  focused?: string;
  isDirty: (file: string) => boolean;
  configure: (file: string) => void;
  create: (file: string, content: string, copyFrom?: string) => Promise<void>;
}
function WorkspaceStartView({ page, focused, configure, create, isDirty, ...props }: StartProps) {
  const { workspace, english, edit, inspect, runs, chat } = props;
  const key =
    'workbench.workflows:' +
    JSON.stringify(
      workspace.kind === 'local'
        ? ['local', workspace.root]
        : ['ssh', workspace.config.host, workspace.config.sshPort, workspace.config.container?.id, workspace.root],
    );
  const [prefs, setPrefs] = useState<WorkflowPreferences>(() => loadWorkbenchState(key, { stars: [], recent: {} }));
  const [files, setFiles] = useState<string[]>([]);
  const [read, setRead] = useState<'loading' | 'error' | 'ready'>('loading');
  const [revision, reload] = useState(0);
  const agentPrefix = useRef('');
  const pins = prefs.pins ?? [];
  const [lastRun, setLastRun] = useState<string>();
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (page === 'library') setOpened(true);
  }, [page]);
  const [dialog, show] = useState<WorkflowDialogState>();
  const report = useReportError();
  const disconnected = workspace.kind === 'ssh' && !workspace.connected;
  useEffect(() => {
    saveWorkbenchState(key, prefs);
  }, [key, prefs]);
  useEffect(() => {
    if (!focused || !/(?:\.ya?ml|\.workflow\.(?:py|md))$/i.test(focused)) return;
    const now = Date.now();
    setPrefs(p => ({
      ...p,
      recent: Object.fromEntries(
        [[focused, now], ...Object.entries(p.recent).filter(([f]) => f !== focused)].slice(0, 150),
      ),
    }));
  }, [focused]);
  useEffect(() => {
    if (!page || disconnected) return;
    let live = true;
    setRead('loading');
    void window.workbench
      .listWorkflowFiles(workspace.id)
      .then(list => {
        if (!live) return;
        setFiles(list);
        setRead('ready');
      })
      .catch(error => {
        if (live) {
          setRead('error');
          report(error);
        }
      });
    return () => {
      live = false;
    };
  }, [page, revision, workspace.id, report, disconnected]);
  useEffect(() => {
    if (!page || disconnected) return;
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = window.workbench.onFilesChanged((id, change) => {
      if (workspace.id !== id || (!change.tree && !change.paths)) return;
      if (change.paths && !change.paths.some(path => /(?:\.ya?ml|\.workflow\.(?:py|md))$/i.test(path))) return;
      clearTimeout(timer);
      timer = setTimeout(() => reload(v => v + 1), 200);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [workspace.id, page, disconnected]);
  const notice = disconnected
    ? english
      ? 'Workspace disconnected'
      : '工作区已断开'
    : read === 'loading'
      ? english
        ? 'Loading workflows…'
        : '正在读取工作流…'
      : read === 'error'
        ? english
          ? 'Could not load workflows'
          : '工作流读取失败'
        : undefined;
  const sources = useMemo(
    () =>
      new Map(
        runs.map(run => [
          run.id,
          recipeFor(workspace.id, { runId: run.id, runCreatedAt: run.createdAt }).recipe?.programPath,
        ]),
      ),
    [runs, workspace.id],
  );
  const items =
    page || opened ? workflowItems(files, prefs, runs, workspace.root, isDirty, run => sources.get(run.id)) : [];
  const toggleStar = (file: string) =>
    setPrefs(p => ({ ...p, stars: p.stars.includes(file) ? p.stars.filter(f => f !== file) : [...p.stars, file] }));
  return (
    <>
      {page && read === 'error' && !disconnected && (
        <button className="workflow-retry" onClick={() => reload(v => v + 1)}>
          {english ? 'Retry loading workflows' : '重新读取工作流'}
        </button>
      )}
      {page === 'home' && (
        <section className="workspace-grid single-panel">
          <div className="empty-panel home-surface">
            <WorkspaceHome
              {...props}
              openAgent={run => {
                const prefix = english ? `Check run #${run.id}.\n` : `请查看运行 #${run.id}。\n`;
                const previous = agentPrefix.current;
                chat.setDraft(draft => prefix + (draft.startsWith(previous) ? draft.slice(previous.length) : draft));
                agentPrefix.current = prefix;
                props.openAgent(run);
              }}
              notice={notice}
              paths={sources}
              pins={pins}
              togglePin={file =>
                setPrefs(p => {
                  const current = p.pins ?? [];
                  return {
                    ...p,
                    pins: current.includes(file) ? current.filter(f => f !== file) : [file, ...current],
                  };
                })
              }
              lastRun={lastRun}
              inspect={run => {
                setLastRun(run.id);
                inspect(run);
              }}
              items={items}
              show={show}
            />
          </div>
        </section>
      )}
      {(opened || page === 'library') && (
        <>
          <WorkflowLibrary
            active={page === 'library'}
            notice={notice}
            items={items}
            english={english}
            edit={edit}
            inspect={inspect}
            configure={configure}
            toggleStar={toggleStar}
            show={show}
          />
        </>
      )}
      <WorkflowDialogs
        items={items}
        english={english}
        prompt={chat.draft}
        notice={notice}
        dialog={dialog}
        close={() => show(undefined)}
        edit={f => {
          show(undefined);
          edit(f);
        }}
        create={async (f, contents, copy) => {
          await create(f, contents, copy);
          show(undefined);
        }}
      />
    </>
  );
}

export const WorkspaceStart = memo(
  WorkspaceStartView,
  (previous, next) =>
    !previous.page && !next.page && previous.focused === next.focused && previous.workspace.id === next.workspace.id,
);
