import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isAgentWorkflow, type AgentEvent, type TurnStatus } from '../../shared/ideAgent';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';
import { agentLabels } from './AgentSettingsPanel';
import type { LocaleId } from '../i18n';

type Line = AgentEvent | { type: 'user'; text: string } | { type: 'stopped'; name: string };
function finishTools(previous: Line[]): Line[] {
  return previous.map(line =>
    line.type === 'tool' && line.state === 'running' ? { type: 'stopped', name: line.name } : line,
  );
}
export function useAgentChat(
  workspace: Workspace | undefined,
  editor: string | undefined,
  locale: LocaleId,
  report: (message: string) => void,
) {
  const english = locale === 'en-US';
  const workspaceId = workspace?.id;
  const workflow = isAgentWorkflow(editor) ? editor : undefined;
  const [sessions, setSessions] = useState(new Map<string, Line[]>());
  const lines = workspaceId ? (sessions.get(workspaceId) ?? []) : [];
  const setLines = useCallback(
    (update: (previous: Line[]) => Line[]) => {
      if (!workspaceId) return;
      setSessions(previous => new Map(previous).set(workspaceId, update(previous.get(workspaceId) ?? [])));
    },
    [workspaceId],
  );
  const remoteConnected = workspace?.kind === 'ssh' && workspace.connected;
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<TurnStatus | 'working' | 'idle'>('idle');
  const active = useRef('');
  useLayoutEffect(() => {
    setStatus('idle');
    setDraft('');
    const unsubscribe = window.ideAgent.subscribe((id, event) => {
      if (id !== active.current) return;
      setLines(previous => {
        const last = previous.at(-1);
        if (last?.type === 'text' && event.type === 'text')
          return [...previous.slice(0, -1), { type: 'text', text: last.text + event.text }];
        if (last?.type === 'tool' && event.type === 'tool' && last.id === event.id)
          return [...previous.slice(0, -1), event];
        return [...previous.slice(-159), event];
      });
    });
    return () => {
      unsubscribe();
      if (active.current) {
        setLines(finishTools);
        void window.ideAgent.stop(active.current);
      }
      active.current = '';
    };
  }, [setLines, remoteConnected]);
  async function send() {
    if (!workspaceId || active.current || !draft.trim()) return;
    const id = crypto.randomUUID();
    active.current = id;
    setLines(previous => [...previous.slice(-159), { type: 'user', text: draft.trim() }]);
    setStatus('working');
    setDraft('');
    const result = await window.ideAgent
      .send({ id, prompt: draft.trim(), workspaceId, workflow })
      .catch(() => 'network' as const);
    if (active.current !== id) return;
    active.current = '';
    setStatus(result);
    setLines(finishTools);
    const errors = {
      ...agentLabels[locale],
      protocol: english
        ? 'Reply interrupted or invalid. Check the model and retry.'
        : '回答中断或格式无效，请检查模型后重试。',
      duplicate: english ? 'Duplicate tool call. Retry the request.' : '模型重复调用工具，请重新提问。',
      limit: english ? 'Turn limit reached. Shorten your request.' : '已达到回合或内容上限，请缩短问题后重试。',
      timeout: english ? 'Turn timed out after 90 seconds. Try again.' : '本次对话超过 90 秒，请重试。',
      busy: english ? 'Another turn is active. Retry shortly.' : '仍有对话在进行，请稍后重试。',
    };
    if (result !== 'done' && result !== 'cancelled') report(errors[result]);
  }
  return {
    lines,
    workflow,
    draft,
    setDraft,
    send,
    status,
    stop: () => window.ideAgent.stop(active.current).catch(() => report(agentLabels[locale].network)),
  };
}
export function AgentSidebar({
  chat,
  workspace,
  english,
  settingsOpen,
  configure,
}: {
  chat: ReturnType<typeof useAgentChat>;
  workspace?: Workspace;
  english: boolean;
  settingsOpen: boolean;
  configure: () => void;
}) {
  const [model, setModel] = useState('');
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (settingsOpen) return;
    let live = true;
    window.ideAgent
      .read()
      .then(settings => {
        if (live) setModel(settings.model);
      })
      .catch(() => setModel(''));
    return () => {
      live = false;
    };
  }, [settingsOpen]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.lines]);
  const working = chat.status === 'working';
  const status = english
    ? { working: 'Thinking…', done: 'Complete', cancelled: 'Cancelled', idle: '', failed: 'Failed' }
    : { working: '思考中…', done: '已完成', cancelled: '已取消', idle: '', failed: '失败' };
  const label = english ? 'Ask Agent' : '询问 Agent';
  return (
    <div className="agent-sidebar">
      <small>
        {workspace?.kind === 'ssh'
          ? remoteWorkspaceLabel(workspace.config, workspace.root)
          : (workspace?.root ?? (english ? 'Open a workspace from the startup page.' : '请从启动页打开工作空间。'))}
      </small>
      {workspace && (
        <small>
          {chat.workflow
            ? (english ? 'Workflow · ' : '工作流 · ') + chat.workflow
            : english
              ? 'Open a workflow file in Workbench.'
              : '请在工作台打开工作流文件。'}
        </small>
      )}
      <button className="text-button" onClick={configure}>
        {model || (english ? 'Configure model' : '配置模型')}
      </button>
      <div role="log" aria-label="Agent" ref={log}>
        {!chat.lines.length && (
          <p>
            {model
              ? english
                ? 'Ask about your workspace environment.'
                : '试着问「当前工作空间是什么环境？」'
              : english
                ? 'Configure a model to start chatting.'
                : '先配置模型，再向 Agent 提问。'}
          </p>
        )}
        {chat.lines.map((line, index) =>
          line.type === 'stopped' ? (
            <small key={index}>
              {line.name} · {english ? 'Stopped' : '已停止'}
            </small>
          ) : line.type === 'tool' ? (
            <small key={index}>
              {line.name} ·{' '}
              {line.state === 'running'
                ? working
                  ? english
                    ? 'Running…'
                    : '执行中…'
                  : english
                    ? 'Stopped'
                    : '已停止'
                : line.state === 'failed'
                  ? status.failed
                  : status.done}{' '}
              {line.result}
            </small>
          ) : (
            <p key={index} className={line.type}>
              {line.text}
            </p>
          ),
        )}
      </div>
      <textarea
        rows={3}
        aria-label={label}
        placeholder={label}
        maxLength={4000}
        disabled={!workspace || !model}
        value={chat.draft}
        onChange={e => chat.setDraft(e.target.value)}
      />
      <footer>
        <span role="status">
          {chat.status === 'working' ||
          chat.status === 'idle' ||
          chat.status === 'done' ||
          chat.status === 'cancelled'
            ? status[chat.status]
            : status.failed}
        </span>
        {working ? (
          <button onClick={chat.stop}>{english ? 'Stop' : '停止'}</button>
        ) : (
          <button disabled={!workspace || !model || !chat.draft.trim()} onClick={chat.send}>
            {english ? 'Send' : '发送'}
          </button>
        )}
      </footer>
    </div>
  );
}
