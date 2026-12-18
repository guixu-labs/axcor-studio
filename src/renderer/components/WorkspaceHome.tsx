import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CaretRight,
  Code,
  Flask,
  FolderOpen,
  NotePencil,
  PlusSquare,
  Sparkle,
  TerminalWindow,
  TextAlignLeft,
  TreeStructure,
} from '@phosphor-icons/react';
import type { Run } from '../../shared/protocol';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { Messages } from '../i18n';
import type { WorkflowDialogState, WorkflowItem } from './workflowItems';
import { experimentNotes } from './ExperimentNotes';
import { useReportError } from './WorkbenchErrorDialog';
import { HomeArt } from './HomeArt';
import { HomeComposer, type HomeComposerProps } from './HomeComposer';
import { RunState } from './RunHistory';
import './workspaceHome.css';

export interface HomeProps extends HomeComposerProps {
  tab: number;
  setTab: (index: number) => void;
  lastRun?: string;
  notice?: string;

  items: WorkflowItem[];
  runs: Run[];
  agentOpen: boolean;
  style: string;
  messages: Messages;
  edit: (path: string) => void;
  inspect: (run: Run) => void;
  session: () => void;
  library: () => void;
  history: () => void;
  experiments: () => void;
  openExperiment: (record: LocalExperiment) => void;
  show: (dialog: WorkflowDialogState) => void;
}
function RecentExperiments({ workspace, english, openExperiment, experiments }: HomeProps) {
  const [rows, setRows] = useState<LocalExperiment[]>();
  const report = useReportError();
  useEffect(() => {
    let live = true;
    void window.executionBackend
      .listLocalExperiments(workspace.kind === 'ssh')
      .then(data => {
        if (live)
          setRows(
            data
              .sort((a, b) => Date.parse(b.capturedAt || b.runCreatedAt) - Date.parse(a.capturedAt || a.runCreatedAt))
              .slice(0, 4),
          );
      })
      .catch(error => {
        if (live) {
          setRows([]);
          report(error);
        }
      });
    return () => {
      live = false;
    };
  }, [workspace, report]);
  if (!rows) return <p>{english ? 'Loading…' : '加载中…'}</p>;
  if (!rows.length)
    return (
      <button className="home-row" onClick={experiments}>
        <Flask />
        {english ? 'View experiments' : '查看实验'}
        <ArrowRight />
      </button>
    );
  return (
    <>
      {rows.map(record => (
        <button className="home-row" key={record.experimentId} onClick={() => openExperiment(record)}>
          <Flask />
          <strong>{experimentNotes(workspace.id, record).name}</strong>
          <small>{record.workflowPath}</small>
          <small>{new Date(record.capturedAt || record.runCreatedAt).toLocaleDateString()}</small>
          <CaretRight />
        </button>
      ))}
    </>
  );
}
function Activity(props: HomeProps) {
  const { english, items, runs, library, history, experiments, edit, inspect, session, show, messages } = props;
  const { tab, setTab, lastRun } = props;
  const labels = english
    ? ['Recent workflows', 'Active tasks', 'Recent experiments']
    : ['最近工作流', '当前任务', '最近实验'];
  const active = runs
    .filter(r => ['paused', 'running', 'queued'].includes(r.status))
    .sort(
      (a, b) =>
        Number(b.status === 'paused') - Number(a.status === 'paused') ||
        Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
  const recent = items.filter(item => item.seen);
  return (
    <div className="home-activity">
      <div className="home-strip">
        {labels.map((label, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
            {label}
            {i === 1 && active.length > 0 && <span>{active.length}</span>}
          </button>
        ))}
        <button onClick={[library, history, experiments][tab]}>
          {english ? 'View all' : '查看全部'}
          <ArrowRight />
        </button>
      </div>
      {tab === 0 &&
        (recent.length ? recent : items).slice(0, 4).map(({ f, kind, run, title, dirty }) => {
          const Icon = { yaml: TreeStructure, text: TextAlignLeft, py: Code }[kind];
          const name = items.some(item => item.f !== f && item.title === title) ? f : title;
          return (
            <div className="home-row" key={f}>
              <button
                className="home-resume"
                autoFocus={!!run && run.id === lastRun}
                title={run ? (english ? 'View run #' : '查看运行 #') + run.id : f}
                onClick={() => (run ? inspect(run) : edit(f))}
              >
                <Icon />
                <strong>{name}</strong>
                {dirty && <small>{english ? 'Unsaved' : '未保存'}</small>}
                {run ? (
                  <>
                    <small>#{run.id}</small>
                    <RunState run={run} messages={messages} />
                  </>
                ) : (
                  <small>
                    {kind === 'yaml'
                      ? english
                        ? 'Not run'
                        : '未运行'
                      : kind === 'py'
                        ? 'Python'
                        : english
                          ? 'Natural language'
                          : '自然语言'}
                  </small>
                )}
              </button>
              <button title={(english ? 'Edit ' : '编辑 ') + f} onClick={() => edit(f)}>
                <NotePencil />
              </button>
            </div>
          );
        })}
      {tab === 0 && !items.length && props.notice && <p role="status">{props.notice}</p>}
      {tab === 0 && !items.length && !props.notice && (
        <button className="home-row" onClick={() => show({ kind: 'example' })}>
          <TreeStructure />
          {english ? 'Create a sample workflow' : '创建示例工作流'}
          <ArrowRight />
        </button>
      )}
      {tab === 1 &&
        (active.length ? (
          active.slice(0, 4).map(run => (
            <button key={run.id} autoFocus={run.id === lastRun} className="home-row" onClick={() => inspect(run)}>
              {run.runtimeId === 'session' ? <TerminalWindow /> : <TreeStructure />}
              <strong>{run.workflowId}</strong>
              <small>#{run.id}</small>
              <RunState run={run} messages={messages} />
            </button>
          ))
        ) : (
          <button className="home-row" onClick={session}>
            {english ? 'No active tasks' : '当前没有进行中的任务'}
            <small>{english ? 'Start a session' : '发起独立会话'}</small>
            <ArrowRight />
          </button>
        ))}
      {tab === 2 && <RecentExperiments {...props} />}
    </div>
  );
}
export function WorkspaceHome(props: HomeProps) {
  const { english, items, runs, style, chat, show, openAgent, agentOpen, session } = props;
  return (
    <div className="home-wrap">
      <HomeArt style={style} />
      <h1>{english ? 'What workflow will you build?' : '想构建什么工作流？'}</h1>
      {!agentOpen && <HomeComposer {...props} />}
      <div className="home-shortcuts">
        <button onClick={() => show({ kind: 'new' })}>
          <PlusSquare />
          {english ? 'New workflow' : '新建工作流'}
        </button>
        <i />
        <button onClick={() => show({ kind: 'open' })}>
          <FolderOpen />
          {english ? 'Open workflow' : '打开工作流'}
        </button>
        <i />
        <button onClick={session}>
          <TerminalWindow />
          {english ? 'Start a session' : '发起独立会话'}
        </button>
      </div>
      {props.notice && !items.length && !runs.length ? (
        <div className="home-activity" role="status">
          {props.notice}
        </div>
      ) : items.length || runs.length ? (
        <Activity {...props} />
      ) : (
        <div className="home-activity">
          <div className="home-strip">
            <strong>{english ? 'Get started' : '从这里开始'}</strong>
            <button onClick={() => show({ kind: 'templates' })}>
              {english ? 'Browse templates' : '浏览模板'}
              <ArrowRight />
            </button>
          </div>
          <button className="home-row" onClick={() => show({ kind: 'example' })}>
            <TreeStructure />
            {english ? 'Create a sample workflow' : '创建示例工作流'}
            <small>{english ? 'Minimal check · YAML' : '最小验证 · YAML'}</small>
            <CaretRight />
          </button>
          <button
            className="home-row"
            onClick={() => {
              if (!chat.draft)
                chat.setDraft(
                  english
                    ? 'How do I compare FP16 and FP32 precision?'
                    : '如何设计一个对比 FP16 与 FP32 精度的工作流？',
                );
              openAgent();
            }}
          >
            <Sparkle />
            {english ? 'Ask Agent' : '向 Agent 提问'}
            <small>{english ? 'Compare FP16 and FP32' : '比较 FP16 与 FP32 精度'}</small>
            <CaretRight />
          </button>
        </div>
      )}
    </div>
  );
}
