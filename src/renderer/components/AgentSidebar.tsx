import { flushSync } from 'react-dom';
import { BaselineHistory } from './BaselineHistory';
import { AgentBaselinePromotion } from './AgentBaselinePromotion';
import {
  ArrowUp,
  ArrowUpRight,
  CaretDown,
  FileCode,
  Folder,
  GearSix,
  SlidersHorizontal,
  Sparkle,
  Stop,
  UsersThree,
  X,
} from '@phosphor-icons/react';
import { agentContext } from './agentContext';
import './agentSidebar.css';
import { AgentMarkdown } from './AgentMarkdown';
import { CollaborationPanel, taskError } from './CollaborationPanel';
import { ChatApproval, ChatDecision, ChatTask, LocalDraft } from './CollaborationChat';
import { useCollaborationChat } from './useCollaborationChat';
import type { LocalDraftContent } from '../../shared/collaborationDrafts';
import type { CollaborationTask } from '../../shared/collaboration';
import type { CollaborationProposal } from '../../shared/collaborationChat';
import type { InboxState } from './CollaborationInbox';
import type { ReportError } from './WorkbenchErrorDialog';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  isAgentWorkflow,
  type AgentEvent,
  type OptimizationEvent,
  type AgentExperimentComparison,
  type AgentRun,
  type PatchReview,
  type RelatedDraft,
  type RelatedPatchReview,
  type StartOptions,
  type StartReview,
  type FileReview,
  type TurnStatus,
} from '../../shared/ideAgent';
import { remoteWorkspaceLabel, type Workspace } from '../../shared/workspace';
import { agentLabels } from './AgentSettingsPanel';
import type { LocaleId } from '../i18n';

function optimizationLabel(stage: OptimizationEvent['stage'], english: boolean) {
  const labels = {
    waiting: ['等待运行完成并收集实验记录', 'Waiting for the run and its evidence'],
    scoring: ['正在导入 Insight 并读取评分', 'Importing into Insight and reading scores'],
    failed: ['运行失败，未进行对比。请查看运行日志。', 'Run failed. Check the run logs.'],
    cancelled: ['运行已取消，未进行对比。', 'Run cancelled. No comparison was made.'],
    interrupted: ['工作区已切换，自动跟踪已结束。', 'Workspace changed. Tracking ended.'],
    timeout: [
      '跟踪已满 30 分钟，未停止运行。请查看运行详情。',
      'Tracking expired after 30 minutes. Check the run details.',
    ],
    unavailable: [
      '无法核实本次运行或实验记录。请查看运行详情。',
      'Could not verify this run or its evidence. Check the run details.',
    ],
    unscored: [
      '未取得有效评分。请在实验详情检查 Insight 导入和评分。',
      'No valid score. Check the Insight import and scoring in experiment details.',
    ],
    done: ['已完成对比', 'Comparison complete'],
  };
  return labels[stage][english ? 1 : 0];
}

function isRunQuery(name: string) {
  return [
    'list_workflow_runs',
    'get_workflow_run',
    'get_workflow_nodes',
    'get_node_logs',
    'verify_workflow_node',
  ].includes(name);
}
type Preview = PatchReview | RelatedPatchReview;
export type Line =
  | Exclude<AgentEvent, StartReview | Preview | FileReview | OptimizationEvent | CollaborationProposal>
  | { type: 'collaboration'; task: CollaborationTask }
  | ({ type: 'local-draft' } & LocalDraftContent)
  | { type: 'notice'; text: string }
  | (OptimizationEvent & { promoted?: boolean })
  | { type: 'user'; text: string }
  | { type: 'stopped'; name: string };
function finishTools(previous: Line[]): Line[] {
  return previous.map(line =>
    line.type === 'tool' && line.state === 'running' ? { type: 'stopped', name: line.name } : line,
  );
}
export function useAgentChat(
  workspace: Workspace | undefined,
  editor: string | undefined,
  locale: LocaleId,
  report: ReportError,
  openChanges: () => void,
  source: string,
  options: Omit<StartOptions, 'digest'>,
  runtime: string,
  inbox: InboxState,
  dirty: boolean,
  applyRelated: (draft: RelatedDraft) => boolean,
  applyDraft: (file: string, before: string, after: string) => boolean,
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
  const collaboration = useCollaborationChat({
    workspaceId: workspace?.kind === 'local' ? workspaceId : undefined,
    workflow,
    source,
    dirty,
    english,
    inbox,
    report,
    lines,
    setLines,
  });
  const proposal = useRef<CollaborationProposal>();
  const [draft, setDraft] = useState('');
  const failed = useRef(false);
  const [status, setStatus] = useState<'failed' | TurnStatus | 'working' | 'idle'>('idle');
  const active = useRef('');
  const [review, setReview] = useState<StartReview | FileReview>();
  const [patch, setPatch] = useState<Preview>();
  const applying = useRef<string>();
  const applyCurrent = useRef(applyRelated);
  useLayoutEffect(() => {
    applyCurrent.current = applyRelated;
  });
  const invalidated = useRef(false);
  useLayoutEffect(() => {
    setPatch(undefined);
    applying.current = undefined;
    return () => {
      applying.current = undefined;
    };
  }, [workspaceId, workflow, source, remoteConnected]);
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
      if (event.type === 'optimization') {
        setSessions(previous => {
          const history = previous.get(event.workspaceId) ?? [];
          const updated = history.filter(line => line.type !== 'optimization' || line.runId !== event.runId);
          return new Map(previous).set(event.workspaceId, [...updated.slice(-159), event]);
        });
        if (
          event.workspaceId === workspaceId &&
          ['failed', 'timeout', 'unavailable', 'unscored'].includes(event.stage)
        )
          report(optimizationLabel(event.stage, english));
        return;
      }
      if (event.type === 'receipt') {
        setSessions(previous =>
          new Map(previous).set(event.workspaceId, [...(previous.get(event.workspaceId) ?? []).slice(-159), event]),
        );
        return;
      }
      if (id !== active.current) return;
      if (event.type === 'collaboration-proposal' || event.type === 'decision-proposal') {
        if (!invalidated.current) proposal.current = event;
        return;
      }
      if (event.type === 'patch' || event.type === 'related-patch') {
        if (!invalidated.current) setPatch(event);
        return;
      }
      if (event.type === 'review' || event.type === 'file-review') {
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
        if (!failed.current)
          report(
            event.message ?? messages[event.error],
            undefined,
            event.action === 'changes'
              ? { label: english ? 'Open changes' : '打开变更', run: openChanges }
              : undefined,
          );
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
  }, [setLines, remoteConnected, english, report, workspaceId, locale, openChanges]);
  function send(message?: string) {
    const prompt = (message ?? draft).trim();
    if (!workspaceId || active.current || collaboration.busy || !prompt) return false;
    if (collaboration.handle(prompt)) {
      if (message === undefined) setDraft('');
      setStatus('idle');
      return true;
    }
    proposal.current = undefined;
    const id = crypto.randomUUID();
    setPatch(undefined);
    applying.current = undefined;
    active.current = id;
    invalidated.current = false;
    failed.current = false;
    setLines(previous => [...previous.slice(-159), { type: 'user', text: prompt }]);
    setStatus('working');
    if (message === undefined) setDraft('');
    void runTurn(id, workspaceId, prompt);
    return true;
  }
  async function runTurn(id: string, workspaceId: string, prompt: string) {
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
        prompt,
        workspaceId,
        displayedRunIds,
        pendingDecision: inbox.count === 1 && !collaboration.review,
        workflow,
        source: workflow && source.length <= 2097152 ? source : undefined,
        english,
        start: { ...options, digest, dirty: options.dirty || invalidated.current },
      })
      .catch(() => 'network' as const);
    if (active.current !== id) return;
    active.current = '';
    setReview(undefined);
    setStatus(result === 'done' && failed.current ? 'failed' : result);
    setLines(finishTools);
    if (result === 'done' && !failed.current && proposal.current && !invalidated.current)
      collaboration.prepare(prompt, proposal.current);
    const errors = {
      ...agentLabels[locale],
      protocol: english
        ? 'Reply interrupted or invalid. Check the model and retry.'
        : '回答中断或格式无效，请检查模型后重试。',
      truncated: english
        ? 'The reply reached the output limit. Select Continue answer to resume.'
        : '回复达到输出上限，内容未完成。可点击「继续回答」。',
      duplicate: english ? 'Duplicate tool call. Retry the request.' : '模型重复调用工具，请重新提问。',
      limit: english ? 'Turn limit reached. Shorten your request.' : '已达到回合或内容上限，请缩短问题后重试。',
      timeout: english ? 'Turn timed out after 90 seconds. Try again.' : '本次对话超过 90 秒，请重试。',
      busy: english ? 'Another turn is active. Retry shortly.' : '仍有对话在进行，请稍后重试。',
    };
    if (result !== 'done' && result !== 'cancelled') report(errors[result]);
  }
  return {
    lines,
    collaboration,
    report,
    review,
    patch: status === 'done' ? patch : undefined,
    promoted(event: OptimizationEvent) {
      setLines(previous => previous.map(line => (line === event ? { ...event, promoted: true } : line)));
    },
    async verifyNode(runId: string, nodeId: string) {
      if (!workspaceId) return;
      try {
        const result = await window.ideAgent.verifyNode(workspaceId, runId, nodeId);
        setLines(previous => [
          ...previous.slice(-159),
          {
            type: 'tool',
            id: crypto.randomUUID(),
            name: 'verify_workflow_node',
            state: 'done',
            result,
          },
        ]);
      } catch {
        report(
          english
            ? 'Node result unavailable. Check the run details and connection.'
            : '暂时无法获取节点结果，请检查运行详情和 Axcor 连接。',
        );
      }
    },
    async resolvePatch(approve: boolean) {
      if (!patch) return;
      setPatch(undefined);
      if (approve && patch.type === 'related-patch') {
        applying.current = patch.token;
        const draft = await window.ideAgent.resolveRelatedPatch(patch.token).catch(() => undefined);
        if (applying.current !== patch.token) return;
        applying.current = undefined;
        if (!draft || draft.file !== patch.file || patch.workflow !== workflow || !applyCurrent.current(draft)) {
          report(
            english
              ? 'File changed, unavailable or has unsaved edits. Check the file and request a new preview.'
              : '关联文件已变化、无法读取或有未保存的修改。请检查文件后重新生成预览。',
          );
          return;
        }
      } else if (
        approve &&
        patch.type === 'patch' &&
        (patch.workflow !== workflow || !applyDraft(patch.workflow, source, patch.next))
      ) {
        report(english ? 'Open the original file and request a fresh preview.' : '请打开原文件，重新生成修改预览。');
        return;
      }
      const text = approve
        ? english
          ? 'Applied to draft. Save when ready.'
          : '已应用到草稿，尚未保存。'
        : english
          ? 'Discarded preview.'
          : '已放弃修改。';
      setLines(previous => [...previous, { type: 'text', text }]);
    },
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
    stop: () => {
      setReview(undefined);
      return window.ideAgent.stop(active.current).catch(() => report(agentLabels[locale].network));
    },
  };
}
export function AgentSidebar({
  inbox,
  demoPeer,
  chat,
  openRun,
  openRuns,
  openChanges,
  openConfig,
  workspace,
  english,
  settingsOpen,
  close,
  configure,
}: {
  inbox: InboxState;
  demoPeer?: string;
  openRuns: () => void;
  openConfig: () => void;
  openChanges: () => void;
  openRun: (id: string) => void;
  chat: ReturnType<typeof useAgentChat>;
  workspace?: Workspace;
  english: boolean;
  settingsOpen: boolean;
  close: () => void;
  configure: () => void;
}) {
  const { report } = chat;
  const { collaboration: thread } = chat;
  const [model, setModel] = useState<string>();
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  const { unread, markRead } = inbox;
  const last = chat.lines.at(-1);
  const user = chat.lines.filter(line => line.type === 'user').at(-1);
  const resultInChat = last?.type === 'collaboration' && thread.shownInChat(last.task.id);
  useEffect(() => setCollaborationOpen(false), [user]);
  useEffect(() => {
    if ((collaborationOpen || resultInChat) && unread) markRead();
  }, [collaborationOpen, resultInChat, unread, markRead]);
  useEffect(() => {
    if (collaborationOpen || workspace?.kind !== 'local') return;
    return window.collaboration.subscribe(task => {
      if (task.source.workspaceId !== workspace.id) return;
      if (task.error) report(taskError(task, english), task.title);
    });
  }, [collaborationOpen, workspace, report, english]);
  const input = useRef<HTMLTextAreaElement>(null);
  const setup = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!settingsOpen) (model || !setup.current ? input : setup).current?.focus();
  }, [model, settingsOpen]);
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
    const area = log.current;
    if (!area) return;
    area.scrollTop = area.scrollHeight;
    // Long analyses should open on the owner's answer, with the evidence available directly below.
    const task = area.lastElementChild;
    if (task?.hasAttribute('data-chat-task')) {
      const offset = task.getBoundingClientRect().top - area.getBoundingClientRect().top;
      if (offset < 0) area.scrollTop += offset - 8;
    }
  }, [chat.lines, chat.review, chat.patch, model, thread.review, inbox.count, collaborationOpen]);
  const working = chat.status === 'working';
  const canContinue =
    chat.status === 'truncated' ||
    (chat.status === 'done' && last?.type === 'text' && /[,，、：:]\s*$/.test(last.text));
  const status = english
    ? { working: 'Thinking…', done: 'Complete', cancelled: 'Cancelled', idle: '', failed: 'Failed' }
    : { working: '思考中…', done: '已完成', cancelled: '已取消', idle: '', failed: '失败' };
  const label = english ? 'Ask Agent' : '询问 Agent';
  const contextId = useId();
  const { remote, environment, disconnected, canStart, guidance, suggestions } = agentContext(
    workspace,
    chat.workflow,
    english,
    demoPeer,
  );
  const settings = english ? 'Agent settings' : 'Agent 设置';
  const collaboration = english ? 'Agent collaboration' : 'Agent 协作';
  const closeAgent = english ? 'Close Agent' : '收起 Agent';
  const runSettings = english ? 'Run settings' : '设置运行参数';
  const setupModel = english ? 'Configure model' : '配置模型';
  const sendLabel = english ? 'Send' : '发送';
  const stopLabel = english ? 'Stop' : '停止';
  const location =
    workspace?.kind === 'ssh' ? remoteWorkspaceLabel(workspace.config, workspace.root) : workspace?.root;
  const project = workspace
    ? environment + ' · ' + (workspace.root.split(/[/\\]/).filter(Boolean).at(-1) || location)
    : english
      ? 'No workspace'
      : '未打开工作空间';
  const context = chat.workflow ? (english ? 'Workflow · ' : '工作流 · ') + chat.workflow : project;
  const submit = () => {
    if (!workspace || disconnected || !chat.draft.trim() || working || thread.busy || model === undefined) return;
    if (!model && !thread.accepts(chat.draft)) return configure();
    chat.send();
  };
  const progress = thread.busy
    ? english
      ? 'Processing…'
      : '处理中…'
    : chat.review || thread.review
      ? english
        ? 'Awaiting approval'
        : '等待确认'
      : chat.status === 'truncated'
        ? english
          ? 'Incomplete'
          : '未完成'
        : chat.status in status
          ? status[chat.status as keyof typeof status]
          : status.failed;
  return (
    <aside
      className="agent-sidebar"
      aria-label="Axcor Agent"
      onKeyDown={event => {
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !event.currentTarget.querySelector(':popover-open')
        )
          close();
      }}
    >
      <div className="agent-heading">
        <strong>
          <Sparkle weight="duotone" size={19} aria-hidden /> Axcor Agent
        </strong>
        {remote && (
          <small>{disconnected ? (english ? 'Offline' : '已断线') : english ? 'Query only' : '仅查询'}</small>
        )}
        <span role="status">{progress}</span>
        <button className="icon-button" aria-label={settings} title={settings} onClick={configure}>
          <GearSix size={17} />
        </button>
        <button
          className="icon-button"
          aria-label={collaboration}
          title={
            inbox.pending
              ? (english ? 'Pending requests · ' : '协作待办 · ') + inbox.pending
              : unread
                ? english
                  ? 'New collaboration result'
                  : '有新的协作结果'
                : collaboration
          }
          aria-expanded={collaborationOpen}
          data-unread={unread || Boolean(inbox.pending) || undefined}
          onClick={() => setCollaborationOpen(previous => !previous)}
        >
          <UsersThree size={17} />
        </button>
        <button className="icon-button" aria-label={closeAgent} title={closeAgent} onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="agent-context">
        <button className="agent-target" title={context} {...{ popovertarget: contextId }}>
          {chat.workflow ? <FileCode size={16} /> : <Folder size={16} />}
          <span>{context}</span>
          <CaretDown size={12} />
        </button>
        <div className="agent-context-detail" id={contextId} {...{ popover: 'auto' }}>
          <strong>{english ? 'Current context' : '当前上下文'}</strong>
          <div>{project}</div>
          <div>{location}</div>
          {chat.workflow && <div>{chat.workflow}</div>}
          <small>{guidance}</small>
        </div>
        {canStart && !chat.review && (
          <button
            className="agent-parameters"
            disabled={working}
            aria-label={runSettings}
            title={runSettings}
            onClick={openConfig}
          >
            <SlidersHorizontal size={15} />
            <span>{english ? 'Run settings' : '运行参数'}</span>
          </button>
        )}
      </div>
      {collaborationOpen && (
        <CollaborationPanel
          inbox={inbox}
          key={JSON.stringify([workspace?.id, chat.workflow])}
          workspace={workspace}
          workflow={chat.workflow}
          english={english}
          onClose={() => setCollaborationOpen(false)}
          onUpdate={thread.observe}
        />
      )}
      <div role="log" aria-label="Agent" ref={log}>
        {(!chat.lines.length || (model === '' && !thread.recipient)) &&
          !inbox.count &&
          !thread.review &&
          model !== undefined && (
            <div className="agent-welcome">
              <Sparkle size={28} weight="duotone" aria-hidden />
              <strong>
                {!model
                  ? english
                    ? 'Set up a chat model'
                    : '先配置对话模型'
                  : english
                    ? 'How can I help?'
                    : '有什么可以帮你？'}
              </strong>
              {!model ? (
                <>
                  <p>
                    {english
                      ? 'Test and save a model, then send your draft.'
                      : '测试通过并保存后再发送，草稿会保留。'}
                  </p>
                  <button className="primary-button" ref={setup} data-agent-focus onClick={configure}>
                    {setupModel}
                  </button>
                  {workspace?.kind === 'local' && !chat.workflow && (
                    <small>{english ? 'Open a workflow file in Workbench.' : '请在工作台打开工作流文件。'}</small>
                  )}
                  {remote && <small>{guidance}</small>}
                </>
              ) : (
                <>
                  <p>{guidance}</p>
                  {suggestions.map(prompt => (
                    <button
                      key={prompt}
                      onClick={() => {
                        chat.setDraft(prompt);
                        input.current?.focus();
                      }}
                    >
                      {prompt}
                      <ArrowUpRight size={14} aria-hidden />
                    </button>
                  ))}
                </>
              )}
              {thread.recipient && canStart && (
                <button
                  type="button"
                  onClick={() => {
                    const name = thread.recipient;
                    const start = english ? 'Ask ' + name + ' to confirm compatibility for ' : '我准备修改 ';
                    // Commit the template before moving the caret so the first keystroke lands in the gap.
                    const template = start + (english ? '' : ' 接口，帮我和 ' + name + ' 确认兼容性');
                    flushSync(() => chat.setDraft(template));
                    input.current?.focus();
                    input.current?.setSelectionRange(start.length, start.length);
                  }}
                >
                  {english
                    ? 'Ask ' + thread.recipient + ' about an interface'
                    : '请 ' + thread.recipient + ' 确认接口影响'}
                  <ArrowUpRight size={14} aria-hidden />
                </button>
              )}
            </div>
          )}
        {chat.lines.map((line, index) => {
          if (line.type === 'local-draft')
            return (
              <LocalDraft key={index + line.source + line.title} draft={line} english={english} report={report} />
            );
          if (line.type === 'notice') return <p key={index}>{line.text}</p>;
          if (line.type === 'collaboration')
            return (
              <ChatTask
                key={line.task.id}
                task={line.task}
                english={english}
                disabled={working || thread.busy}
                cancel={() => thread.cancel(line.task)}
              />
            );
          if (line.type === 'optimization')
            return (
              <div key={index}>
                <small>
                  {english ? 'Optimization check' : '优化验证'} · {line.runId} ·{' '}
                  {optimizationLabel(line.stage, english)}
                </small>
                {line.comparison && <ExperimentResult result={line.comparison} english={english} />}
                {line.promoted && (
                  <small>
                    {english ? 'Personal baseline updated' : '已更新个人基线'} · {line.comparison?.after.score}
                  </small>
                )}
                {line.promotion &&
                  workspace?.kind === 'local' &&
                  chat.workflow === line.promotion.workflow &&
                  (line.promoted ? (
                    <BaselineHistory
                      key={line.workspaceId + '/' + line.runId}
                      showReceipt
                      project={line.promotion.project}
                      workflow={line.promotion.workflow}
                      english={english}
                    />
                  ) : (
                    <AgentBaselinePromotion
                      key={line.workspaceId + ':' + line.runId}
                      event={line}
                      english={english}
                      onSaved={() => chat.promoted(line)}
                    />
                  ))}
              </div>
            );
          if (line.type === 'receipt') {
            const id = line.runId;
            return (
              <div key={index}>
                <button className="agent-run" onClick={id ? () => openRun(id) : openRuns}>
                  {id
                    ? (english ? 'Accepted · ' : '已受理 · ') + id + (english ? ' · Open details' : ' · 打开详情')
                    : english
                      ? 'Submission uncertain · Check runs'
                      : '启动结果不确定 · 核对运行列表'}{' '}
                  →
                </button>
                {id && line.nodeId && (
                  <button
                    className="agent-inline"
                    disabled={working}
                    onClick={() => void chat.verifyNode(id, line.nodeId!)}
                  >
                    {english ? 'Check result · ' : '查看验证结果 · '}
                    {line.nodeId}
                  </button>
                )}
              </div>
            );
          }
          if (line.type === 'text') return <AgentMarkdown key={index} text={line.text} />;
          if (line.type === 'user')
            return (
              <p key={index} className={line.type}>
                {line.text}
              </p>
            );
          if (line.type === 'tool' && line.state === 'done') {
            if (Array.isArray(line.result))
              return (
                <WorkflowRuns key={index} name={line.name} runs={line.result} english={english} openRun={openRun} />
              );
            if (
              typeof line.result === 'object' &&
              'baseline_scored_at' in line.result &&
              !('comparability' in line.result)
            ) {
              const row = line.result;
              return (
                <section key={index} className="agent-comparison">
                  <strong>
                    {english ? 'Personal baseline' : '个人基线'} · {row.score}
                  </strong>
                  <small>
                    {english ? 'Run' : '运行'} · {new Date(row.created_at).toLocaleString()}
                  </small>
                  <small>
                    {english ? 'Frozen score' : '冻结评分'} · {new Date(row.baseline_scored_at).toLocaleString()}
                  </small>
                  <div>
                    {row.duration_ms ?? '—'} ms · {row.tokens ?? '—'} Token
                  </div>
                </section>
              );
            }
            if (typeof line.result === 'object' && 'comparability' in line.result)
              return <ExperimentResult key={index} result={line.result} english={english} />;
            if (typeof line.result === 'object' && 'verification' in line.result) {
              const result = line.result;
              const labels = english
                ? { passed: 'Passed', failed: 'Failed', pending: 'Pending', inconclusive: 'Inconclusive' }
                : { passed: '验证通过', failed: '验证失败', pending: '等待结果', inconclusive: '未能确认' };
              return (
                <button key={index} className="agent-run" onClick={() => openRun(result.run_id)}>
                  {labels[result.verification]} · {result.node_id} · {result.node_status}
                  {' · '}
                  {english ? 'Attempts ' : '尝试次数 '}
                  {result.attempts} · {result.run_id} →
                </button>
              );
            }
            if (line.result === 'clarify')
              return (
                <p key={index}>
                  {english ? 'Choose a run number or provide a run ID.' : '请选择运行序号或提供运行 ID。'}
                </p>
              );
          }
          return (
            <div key={index}>
              <ToolProgress line={line} english={english} waiting={!!chat.review} />
              {line.type === 'tool' && line.state === 'failed' && line.action === 'changes' && (
                <button className="agent-inline" onClick={openChanges}>
                  {english ? 'Open changes' : '打开变更'}
                </button>
              )}
            </div>
          );
        })}
        {canContinue && (
          <button
            className="agent-inline"
            onClick={() =>
              chat.send(
                english
                  ? 'Continue the previous answer without repeating any operations.'
                  : '请接着上次的回答继续说明，不要重复执行操作。',
              )
            }
          >
            {english ? 'Continue answer' : '继续回答'}
          </button>
        )}
        {chat.patch && <PatchPreview patch={chat.patch} english={english} resolve={chat.resolvePatch} />}
        {chat.review?.type === 'file-review' && (
          <section className="start-review agent-patch" key={chat.review.token}>
            <strong>{english ? 'Share this excerpt with the model?' : '将以下片段发送给模型？'}</strong>
            <div>
              {chat.review.workflow} → {chat.review.file}
            </div>
            <div>
              {english ? 'Saved file · lines ' : '已保存版本 · 行 '}
              {chat.review.start}–{chat.review.end}
            </div>
            <pre tabIndex={0}>{chat.review.excerpt}</pre>
            <div>{english ? 'Check for sensitive content before sending.' : '发送前请核对是否还有敏感内容。'}</div>
            <div className="agent-actions">
              <button onClick={() => chat.decide(false)}>{english ? 'Decline' : '拒绝'}</button>
              <button className="primary-button" onClick={() => chat.decide(true)}>
                {english ? 'Send excerpt' : '发送片段'}
              </button>
            </div>
          </section>
        )}
        {chat.review?.type === 'review' && (
          <Approval
            key={chat.review.token}
            review={chat.review}
            english={english}
            decide={chat.decide}
            edit={() => {
              const original = [...chat.lines].reverse().find(line => line.type === 'user');
              if (original?.type === 'user' && !chat.draft) chat.setDraft(original.text);
              chat.stop();
              openConfig();
            }}
          />
        )}
        {inbox.inbox?.items.map(item =>
          thread.review?.kind === 'decision' && thread.review.input.questionId === item.question.id ? null : (
            <ChatDecision key={item.question.id} item={item} english={english} multiple={inbox.count > 1} />
          ),
        )}
        {thread.review && (
          <ChatApproval
            pending={thread.review}
            english={english}
            disabled={working || thread.busy}
            resolve={thread.resolve}
          />
        )}
      </div>
      {model !== undefined && (
        <div className="agent-composer">
          <textarea
            ref={input}
            data-agent-focus={model ? true : undefined}
            rows={1}
            aria-label={label}
            placeholder={
              thread.review
                ? english
                  ? 'Confirm send or Cancel'
                  : '输入「确认发送」或「取消」'
                : inbox.count
                  ? english
                    ? 'Reply to a request or ask Agent…'
                    : '回复待办，或向 Agent 提问…'
                  : english
                    ? 'Ask Axcor Agent…'
                    : '向 Axcor Agent 提问…'
            }
            title={english ? 'Shift + Enter for a new line' : 'Shift + Enter 换行'}
            maxLength={4000}
            disabled={!workspace}
            value={chat.draft}
            onChange={e => chat.setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                return;
              e.preventDefault();
              if (!e.repeat) submit();
            }}
          />
          <div className="agent-actions">
            <button className="agent-model" title={model || settings} onClick={configure}>
              <span>{model || (english ? 'Select model' : '选择模型')}</span>
              <CaretDown size={12} />
            </button>
            {working ? (
              <button aria-label={stopLabel} title={stopLabel} onClick={chat.stop}>
                <Stop weight="fill" size={14} />
              </button>
            ) : (
              <button
                className="primary-button"
                aria-label={sendLabel}
                title={model || thread.accepts(chat.draft) ? sendLabel : setupModel}
                disabled={!workspace || disconnected || thread.busy || !chat.draft.trim()}
                onClick={submit}
              >
                <ArrowUp size={16} />
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

function toolLabel(name: string, english: boolean) {
  switch (name) {
    case 'prepare_collaboration':
      return english ? 'Propose collaboration' : '拟定协作请求';
    case 'prepare_compatibility_reply':
      return english ? 'Draft a reply' : '拟定兼容回复';
    case 'list_workflow_experiments':
      return english ? 'Recent experiments' : '最近实验';
    case 'get_workflow_baseline':
      return english ? 'Personal baseline' : '个人基线';
    case 'compare_workflow_experiments':
      return english ? 'Compare experiments' : '对比实验';
    case 'list_workflow_runs':
      return english ? 'Recent runs' : '最近运行';
    case 'get_workflow_run':
      return english ? 'Run status' : '运行状态';
    case 'read_workspace_file':
      return english ? 'Related file' : '关联文件';
    case 'propose_workflow_patch':
      return english ? 'Propose changes' : '生成修改方案';
    case 'get_current_workflow':
      return english ? 'Workflow structure' : '工作流结构';
    case 'validate_workflow':
      return english ? 'Workflow checks' : '工作流检查';
    case 'get_workflow_nodes':
      return english ? 'Run nodes' : '运行节点';
    case 'get_node_logs':
      return english ? 'Node logs' : '节点日志';
    case 'verify_workflow_optimization':
      return english ? 'Run and compare' : '运行并对比';
    case 'rerun_workflow_node':
      return english ? 'Isolated node run' : '节点隔离重跑';
    case 'verify_workflow_node':
      return english ? 'Check node result' : '核对节点结果';
    case 'start_current_workflow':
      return english ? 'Isolated run' : '隔离启动';
    default:
      return name;
  }
}

function ExperimentResult({ result, english }: { result: AgentExperimentComparison; english: boolean }) {
  const { before, after, comparability, reasons, after_minus_before: delta } = result;
  const grades = english
    ? { direct: 'Direct', reference: 'Reference only', incompatible: 'Incompatible scores' }
    : { direct: '可直接比较', reference: '仅供参考', incompatible: '评分不可比' };
  const labels = {
    missing_score: ['缺少评分', 'Missing score'],
    different_or_unverified_scoring_rules: ['评分规则不同或无法核实', 'Scoring rules differ or are unverified'],
    aggregate_score: ['包含成员均分', 'Includes member averages'],
    missing_inputs: ['缺少输入信息', 'Missing input information'],
    different_inputs: ['运行参数不同', 'Different inputs'],
    missing_models: ['缺少模型信息', 'Missing model information'],
    different_models: ['模型不同', 'Different models'],
    different_environments: ['执行环境不同', 'Different environments'],
    completion_not_confirmed: ['未确认双方均已完成', 'Completion not confirmed for both runs'],
    snapshot_may_be_partial_run: ['输入快照可能来自局部重跑', 'Input snapshot may reflect a partial run'],
    incomplete_evidence: ['运行证据不完整', 'Incomplete evidence'],
  };
  const signed = (n: number | null) => (n === null ? '—' : n > 0 ? '+' + n : String(n));
  return (
    <section className="agent-comparison">
      <strong>
        {english ? 'Experiments' : '对比实验'} · {grades[comparability]}
      </strong>
      {result.baseline_scored_at && (
        <small>
          {english ? 'Personal baseline · scored' : '个人基线 · 冻结评分'}{' '}
          {new Date(result.baseline_scored_at).toLocaleString()}
        </small>
      )}
      {reasons.length > 0 && (
        <small>{reasons.map(reason => labels[reason][english ? 1 : 0]).join(english ? ', ' : '、')}</small>
      )}
      {[before, after].map((row, i) => (
        <div key={row.experiment_id}>
          <small>
            {(english ? ['Before', 'After'] : ['对照', '候选'])[i]} · {new Date(row.created_at).toLocaleString()}
          </small>
          <div>
            {english ? 'Score' : '评分'} {row.score ?? '—'} · {row.duration_ms ?? '—'} ms · {row.tokens ?? '—'} Token
          </div>
        </div>
      ))}
      <div>
        {english ? 'Change' : '变化'} · {signed(delta.score)} · {signed(delta.duration_ms)} ms ·{' '}
        {signed(delta.tokens)} Token
      </div>
    </section>
  );
}

function ToolProgress({
  line,
  english,
  waiting,
}: {
  line: Extract<Line, { type: 'tool' | 'stopped' }>;
  english: boolean;
  waiting: boolean;
}) {
  let detail: string;
  if (line.type === 'stopped') detail = english ? 'Stopped' : '已停止';
  else if (line.state === 'running')
    detail = waiting ? (english ? 'Awaiting approval' : '等待确认') : english ? 'Running…' : '执行中…';
  else if (line.state === 'failed') detail = line.message || (english ? 'Failed' : '请求失败');
  else if (line.result === 'declined') detail = english ? 'Declined' : '已拒绝';
  else detail = english ? 'Complete' : '已完成';
  return (
    <small className="agent-progress" title={line.name}>
      {toolLabel(line.name, english)} · {detail}
    </small>
  );
}

function PatchPreview({
  patch,
  english,
  resolve,
}: {
  patch: Preview;
  english: boolean;
  resolve: (approve: boolean) => void;
}) {
  const labels = english
    ? { add: 'Add', update: 'Update', remove: 'Remove' }
    : { add: '新增', update: '修改', remove: '删除' };
  return (
    <section className="start-review agent-patch">
      {patch.type === 'related-patch' ? (
        <>
          <strong>{english ? 'Review related file changes' : '核对关联文件修改'}</strong>
          <div>{patch.file}</div>
          <div>
            {english
              ? 'Review the changes before saving. No syntax checks were run.'
              : '仅应用到编辑器草稿，未检查语法。保存前请核对修改。'}
          </div>
        </>
      ) : (
        <>
          <strong>{english ? 'Review YAML changes' : '核对 YAML 修改'}</strong>
          <div>{patch.workflow}</div>
          <ul>
            {patch.actions.map(({ op, id, added, removed }) => (
              <li key={id}>
                {labels[op]} <code>{id}</code>
                {removed.length > 0 && (
                  <div data-change="-">
                    − {english ? 'Dependencies' : '依赖'} {removed.join(', ')}
                  </div>
                )}
                {added.length > 0 && (
                  <div data-change="+">
                    + {english ? 'Dependencies' : '依赖'} {added.join(', ')}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div>
            {english
              ? 'Static checks passed. Review commands before saving.'
              : '静态检查通过。保存前请核对命令和参数。'}
          </div>
        </>
      )}
      <pre
        tabIndex={0}
        aria-label={
          patch.type === 'related-patch'
            ? english
              ? 'Related file diff'
              : '关联文件差异'
            : english
              ? 'YAML diff'
              : 'YAML 差异'
        }
      >
        {patch.diff
          .replace(/\n$/, '')
          .split('\n')
          .map((line, i) => (
            <span key={i} data-change={i > 2 ? line[0] : undefined}>
              {line}
              {'\n'}
            </span>
          ))}
      </pre>
      <div className="agent-actions">
        <button onClick={() => resolve(false)}>{english ? 'Discard' : '放弃修改'}</button>
        <button className="primary-button" onClick={() => resolve(true)}>
          {english ? 'Apply to draft' : '应用到草稿'}
        </button>
      </div>
    </section>
  );
}

function Approval({
  review,
  english,
  decide,
  edit,
}: {
  edit: () => void;
  review: StartReview;
  english: boolean;
  decide: (approved: boolean) => void;
}) {
  const [copied, setCopied] = useState<boolean>();
  const parameters: Record<string, unknown> = JSON.parse(review.parameters);
  const labels = new Map(
    Object.entries({
      maxParallel: english ? 'Max parallel' : '最大并行数',
      label: english ? 'Label' : '运行名称',
      runtime: english ? 'Runtime' : '运行时',
      model: english ? 'Model' : '模型',
      provider_index: english ? 'Provider index' : '供应商索引',
      variables: english ? 'Variables' : '变量',
    }),
  );
  return (
    <section className="start-review">
      <div className="agent-review-heading">
        <strong>{english ? 'Local · isolated Git worktree' : '本地 · 隔离 Git 工作树'}</strong>
        <button className="agent-inline" onClick={edit}>
          {english ? 'Edit settings' : '修改配置'}
        </button>
      </div>
      <small>
        {english
          ? 'Editing cancels this approval. Send again after editing.'
          : '修改配置会取消本次确认，请修改后重新发送。'}
      </small>
      <dl>
        {review.control && (
          <>
            <dt>{english ? 'Control experiment' : '对照实验'}</dt>
            {review.control.baselineScoredAt && (
              <dd>
                {english ? 'Personal baseline · scored' : '个人基线 · 冻结评分'}{' '}
                {new Date(review.control.baselineScoredAt).toLocaleString()}
              </dd>
            )}
            <dd>
              {new Date(review.control.createdAt).toLocaleString()} · {english ? 'Score' : '评分'}{' '}
              {review.control.score}
            </dd>
            <dd>
              <code>{review.control.id}</code>
            </dd>
            <dd>
              {english
                ? 'Run once. If needed, import sessions into Insight to score and compare the full run.'
                : '完整运行一次。若缺少评分，将本次运行的会话导入 Insight 评分，并与以上分数对比。'}
            </dd>
          </>
        )}
        {review.scope && (
          <>
            <dt>{english ? 'Verification target' : '验证目标'}</dt>
            <dd>
              <strong>{review.scope.target}</strong>
            </dd>
            <dt>
              {english ? 'Target and all upstream nodes' : '目标及全部上游节点'} · {review.scope.included.length}
            </dt>
            <dd className="agent-params">{review.scope.included.join(', ')}</dd>
            <dd>
              {english ? 'Excluded nodes: ' : '排除节点数 '}
              {review.scope.excluded}
              {english ? ' · Fresh run without previous outputs.' : ' · 新建运行，不复用历史产物。'}
            </dd>
          </>
        )}
        <dt>{english ? 'Workflow' : '工作流'}</dt>
        <dd>{review.workflow}</dd>
        <dt>{english ? 'Workspace' : '工作空间'}</dt>
        <dd>{review.root}</dd>
        <dt>
          {review.scope ? (english ? 'Base Git SHA' : '基础 Git SHA') : 'Git SHA'}{' '}
          <button
            className="text-button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(review.commit);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied === undefined
              ? english
                ? 'Copy'
                : '复制'
              : copied
                ? english
                  ? 'Copied'
                  : '已复制'
                : english
                  ? 'Copy manually'
                  : '请手动复制'}
          </button>
        </dt>
        <dd>
          <code>{review.commit}</code>
        </dd>
      </dl>
      <details open>
        <summary>
          {english ? 'Run parameters' : '运行参数'} · {Object.keys(parameters).length}
        </summary>
        <dl className="agent-params">
          {Object.entries(parameters).map(([key, value]) => (
            <div key={key}>
              <dt title={key}>{labels.get(key) ?? key}</dt>
              <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
            </div>
          ))}
        </dl>
      </details>
      <div className="agent-actions">
        <button onClick={() => decide(false)}>{english ? 'Decline' : '拒绝'}</button>
        <button className="primary-button" onClick={() => decide(true)}>
          {review.control
            ? english
              ? 'Run and compare'
              : '确认运行并对比'
            : review.scope
              ? english
                ? 'Confirm node run'
                : '确认重跑'
              : english
                ? 'Confirm run'
                : '确认启动'}
        </button>
      </div>
    </section>
  );
}

const runStates = new Map(
  Object.entries({
    completed: '已完成',
    running: '运行中',
    failed: '失败',
    pending: '等待中',
    cancelled: '已取消',
    queued: '排队中',
    succeeded: '成功',
  }),
);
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
  const list = name === 'list_workflow_runs';
  const format = new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="agent-results">
      <small title={name}>
        {toolLabel(name, english)} · {runs.length}
      </small>
      {!runs.length && (
        <p>
          {list
            ? english
              ? 'No workflow runs in this workspace.'
              : '当前工作空间没有可见的工作流运行。'
            : english
              ? 'Run not found in this workspace.'
              : '当前工作空间未找到该运行。'}
        </p>
      )}
      {runs.map((run, index) => {
        const date = new Date(run.createdAt);
        return (
          <button className="agent-run" key={run.id} onClick={() => openRun(run.id)}>
            <strong>
              {list && index + 1 + '. '}
              {run.name}
            </strong>
            <span>{run.id}</span>
            <b data-state={run.status}>{english ? run.status : (runStates.get(run.status) ?? run.status)}</b>
            <time dateTime={run.createdAt} title={run.createdAt}>
              {Number.isNaN(date.getTime()) ? run.createdAt : format.format(date)}
            </time>
            <span className="agent-link">{english ? 'Open details' : '打开详情'} →</span>
          </button>
        );
      })}
    </div>
  );
}
