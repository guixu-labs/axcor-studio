import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  isAgentWorkflow,
  type AgentEvent,
  type AgentRun,
  type StartOptions,
  type StartReview,
  type TurnStatus,
} from '../../shared/ideAgent';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';
import { agentLabels } from './AgentSettingsPanel';
import type { LocaleId } from '../i18n';

function isRunQuery(name: string) {
  return name === 'list_workflow_runs' || name === 'get_workflow_run';
}
type Line = Exclude<AgentEvent, StartReview> | { type: 'user'; text: string } | { type: 'stopped'; name: string };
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
  source: string,
  options: Omit<StartOptions, 'digest'>,
  runtime: string,
) {
  const english = locale === 'en-US';
  const workspaceId = workspace?.id;
  const workflow = isAgentWorkflow(editor) && /\.ya?ml$/i.test(editor) ? editor : undefined;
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
  const failed = useRef(false);
  const [status, setStatus] = useState<'failed' | TurnStatus | 'working' | 'idle'>('idle');
  const active = useRef('');
  const [review, setReview] = useState<StartReview>();
  const invalidated = useRef(false);
  const configuration = JSON.stringify(options);
  useLayoutEffect(() => {
    if (!active.current) return;
    invalidated.current = true;
    setReview(undefined);
    void window.ideAgent.invalidate(active.current).catch(() => report(agentLabels[locale].network));
  }, [workflow, source, configuration, runtime, report, locale]);
  useLayoutEffect(() => {
    setReview(undefined);
    setStatus('idle');
    setDraft('');
    const unsubscribe = window.ideAgent.subscribe((id, event) => {
      if (event.type === 'receipt') {
        setSessions(previous =>
          new Map(previous).set(event.workspaceId, [...(previous.get(event.workspaceId) ?? []).slice(-159), event]),
        );
        return;
      }
      if (id !== active.current) return;
      if (event.type === 'review') {
        if (!invalidated.current) setReview(event);
        return;
      }
      if (event.type === 'tool' && event.state === 'failed') {
        const messages = {
          invalid: english ? 'Invalid tool arguments. Rephrase the request.' : '工具参数无效，请重新提问。',
          unknown: english ? 'Unknown tool. Check the model and retry.' : '模型请求了未知工具，请检查模型后重试。',
          denied: english
            ? 'Tool access denied. Check workspace and retry.'
            : '工具调用被拒绝，请检查工作空间后重试。',
          failed: isRunQuery(event.name)
            ? english
              ? 'Could not load workflow runs. Check the Axcor connection and retry.'
              : '无法加载工作流运行记录，请检查 Axcor 连接后重试。'
            : english
              ? 'Tool failed. Check workspace and retry.'
              : '工具执行失败，请检查工作空间后重试。',
        };
        setReview(undefined);
        if (!failed.current) report(event.message ?? messages[event.error]);
        failed.current = true;
      }
      setLines(previous => {
        const last = previous.at(-1);
        if (last?.type === 'text' && event.type === 'text')
          return [...previous.slice(0, -1), { type: 'text', text: last.text + event.text }];
        if (event.type === 'tool' && event.state !== 'running')
          return previous.map(line =>
            line.type === 'tool' && line.state === 'running' && line.id === event.id ? event : line,
          );
        return [...previous.slice(-159), event];
      });
    });
    return () => {
      unsubscribe();
      if (active.current) {
        setLines(finishTools);
        void window.ideAgent.stop(active.current).catch(() => report(agentLabels[locale].network));
      }
      active.current = '';
    };
  }, [setLines, remoteConnected, english, report, workspaceId, locale]);
  async function send() {
    if (!workspaceId || active.current || !draft.trim()) return;
    const id = crypto.randomUUID();
    active.current = id;
    invalidated.current = false;
    failed.current = false;
    setLines(previous => [...previous.slice(-159), { type: 'user', text: draft.trim() }]);
    setStatus('working');
    setDraft('');
    const list = [...lines]
      .reverse()
      .find(line => line.type === 'tool' && line.name === 'list_workflow_runs' && line.state === 'done');
    const displayedRunIds =
      list?.type === 'tool' && list.state === 'done' && Array.isArray(list.result)
        ? list.result.map(run => run.id)
        : undefined;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    if (active.current !== id) return;
    const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    const result = await window.ideAgent
      .send({
        id,
        prompt: draft.trim(),
        workspaceId,
        displayedRunIds,
        workflow,
        english,
        start: { ...options, digest, dirty: options.dirty || invalidated.current },
      })
      .catch(() => 'network' as const);
    if (active.current !== id) return;
    active.current = '';
    setReview(undefined);
    setStatus(result === 'done' && failed.current ? 'failed' : result);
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
    report,
    review,
    decide(approved: boolean) {
      if (!review) return;
      setReview(undefined);
      void window.ideAgent
        .decide(active.current, review.token, approved)
        .catch(() => report(agentLabels[locale].network));
    },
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
  openRun,
  openRuns,
  workspace,
  english,
  settingsOpen,
  configure,
}: {
  openRuns: () => void;
  openRun: (id: string) => void;
  chat: ReturnType<typeof useAgentChat>;
  workspace?: Workspace;
  english: boolean;
  settingsOpen: boolean;
  configure: () => void;
}) {
  const { report } = chat;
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
      .catch(() => {
        if (!live) return;
        setModel('');
        report(agentLabels[english ? 'en-US' : 'zh-CN'].storage);
      });
    return () => {
      live = false;
    };
  }, [settingsOpen, english, report]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.lines, chat.review]);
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
                ? 'Ask “What are my recent workflow runs?”'
                : '试着问「最近有哪些运行？」'
              : english
                ? 'Configure a model to start chatting.'
                : '先配置模型，再向 Agent 提问。'}
          </p>
        )}
        {chat.lines.map((line, index) =>
          line.type === 'receipt' && !line.runId ? (
            <button key={index} className="agent-run" onClick={openRuns}>
              {english ? 'Submission uncertain · Check runs' : '启动结果不确定 · 核对运行列表'} →
            </button>
          ) : line.type === 'receipt' ? (
            <button key={index} className="agent-run" onClick={() => openRun(line.runId!)}>
              {english ? 'Accepted' : '已受理'} · {line.runId} · {english ? 'Open details' : '打开详情'} →
            </button>
          ) : line.type === 'stopped' ? (
            <small key={index}>
              {line.name} · {english ? 'Stopped' : '已停止'}
            </small>
          ) : line.type === 'tool' &&
            line.state === 'done' &&
            (Array.isArray(line.result) || line.result === 'clarify') ? (
            line.result === 'clarify' ? (
              <p key={index}>
                {english ? 'Choose a run number or provide a run ID.' : '请选择运行序号或提供运行 ID。'}
              </p>
            ) : (
              <WorkflowRuns key={index} name={line.name} runs={line.result} english={english} openRun={openRun} />
            )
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
              {line.state === 'failed'
                ? line.message
                : line.state === 'done' && typeof line.result === 'string'
                  ? line.result
                  : ''}
            </small>
          ) : (
            <p key={index} className={line.type}>
              {line.text}
            </p>
          ),
        )}
        {chat.review && (
          <section className="start-review">
            <strong>{english ? 'Local · isolated Git worktree' : '本地 · 隔离 Git 工作树'}</strong>
            <div>{chat.review.root}</div>
            <b>{chat.review.workflow}</b>
            <div>SHA · {chat.review.commit}</div>
            <div>{english ? 'Run parameters' : '运行参数'}</div>
            <code>{chat.review.parameters}</code>
            <p>
              {english ? 'Acceptance command' : '验收命令'} · {chat.review.command || '—'}
            </p>
            <footer>
              <button onClick={() => chat.decide(false)}>{english ? 'Decline' : '拒绝'}</button>
              <button className="primary-button" onClick={() => chat.decide(true)}>
                {english ? 'Confirm run' : '确认启动'}
              </button>
            </footer>
          </section>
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
          {chat.review
            ? english
              ? 'Awaiting approval'
              : '等待确认'
            : chat.status === 'working' ||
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

function WorkflowRuns({
  name,
  runs,
  english,
  openRun,
}: {
  name: string;
  runs: AgentRun[];
  english: boolean;
  openRun: (id: string) => void;
}) {
  return (
    <div>
      <small>
        {name} · {runs.length}
      </small>
      {!runs.length &&
        (name === 'get_workflow_run'
          ? english
            ? 'Run not found in this workspace.'
            : '当前工作空间未找到该运行。'
          : english
            ? 'No workflow runs in this workspace.'
            : '当前工作空间没有可见的工作流运行。')}
      {runs.map((run, index) => (
        <button className="agent-run" key={run.id} onClick={() => openRun(run.id)}>
          <strong>
            {name === 'list_workflow_runs' && index + 1 + '. '}
            {run.name}
          </strong>
          <span>
            {run.id} · {run.status}
          </span>
          <span>{run.createdAt}</span>
          <span>{english ? 'Open details' : '打开详情'} →</span>
        </button>
      ))}
    </div>
  );
}
