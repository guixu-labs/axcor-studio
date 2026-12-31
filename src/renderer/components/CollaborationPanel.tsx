import { useEffect, useState } from 'react';
import {
  isActiveDelivery,
  needsInterface,
  type CollaborationBridge,
  type CollaborationReview,
  type CollaborationTask,
  type InterfaceReply,
} from '../../shared/collaboration';
import type { Workspace } from '../../shared/workspace';
import { useReportError } from './WorkbenchErrorDialog';
import { CollaborationInbox, type InboxState } from './CollaborationInbox';
import {
  CollaborationFollowUp,
  defaultInteraction,
  InteractionOptions,
  type InteractionOption,
} from './CollaborationFollowUp';

interface CollaborationPanelProps {
  inbox: InboxState;
  workspace?: Workspace;
  workflow?: string;
  english: boolean;
  onClose: () => void;
  onUpdate: (task: CollaborationTask) => void;
}

export function statusLabel(task: CollaborationTask, english: boolean) {
  if (task.protocolVersion === 1) return task.status;
  if (isActiveDelivery(task)) {
    if (task.delivery?.cancelling) return english ? 'Cancellation pending' : '取消待确认';
    if (task.error) return english ? 'Waiting to reconnect' : '等待重连';
    if (task.status === 'waiting_human') {
      if (task.delivery?.pendingReply) return english ? 'Sending reply' : '正在补充';
      if (needsInterface(task)) return english ? 'Your input needed' : '待我补充';
      return english ? 'Awaiting ' + task.collaborator.principalId : '待 ' + task.collaborator.principalId + ' 确认';
    }
    if (!task.delivery?.revision) return english ? 'Awaiting receipt' : '等待受理';
  }
  const labels: Partial<Record<CollaborationTask['status'], string>> = {
    awaiting_approval: '待确认',
    queued: '已排队',
    running: '分析中',
    cancelled: '已取消',
    blocked: '受阻',
    completed: '已完成',
    failed: '失败',
    stale: '已过期',
  };
  return english ? task.status.replaceAll('_', ' ') : (labels[task.status] ?? task.status);
}

function updateTask(tasks: CollaborationTask[], next: CollaborationTask) {
  return [next, ...tasks.filter(item => item.id !== next.id)];
}

export function taskError(task: CollaborationTask, english: boolean) {
  if (english || task.protocolVersion !== 2 || !task.error) return task.error;
  if (task.error.startsWith('Agent denied')) return '协作方未授权此操作。请核对项目权限，或仅勾选已获授权的工具。';
  if (task.interaction && task.error.endsWith('HTTP 400'))
    return '接收服务拒绝了追问请求。请核对版本，旧版 v2 可新建任务并选择「只分析」。';
  if (task.error.startsWith('Cannot establish'))
    return '暂时无法与对方建立可信连接。请检查网络、身份凭据和项目授权，工作台会自动重试。';
  if (task.error.startsWith('Collaboration timed out')) return '等待协作方响应超时，工作台会自动重试。';
  if (task.error.startsWith('Invalid agent response')) return '协作结果校验失败，请核对对方身份与协议版本。';
  if (task.error.startsWith('Stored collaboration result'))
    return '本地协作记录校验失败，已隐藏回复和证据。请核对原始记录和身份目录，或新建任务。';
  return task.error;
}

export function CollaborationPanel({
  workspace,
  workflow,
  inbox,
  english,
  onClose,
  onUpdate,
}: CollaborationPanelProps): JSX.Element {
  const [tasks, setTasks] = useState<CollaborationTask[]>([]);
  const orderedTasks = [...tasks].sort((a, b) => Number(needsInterface(b)) - Number(needsInterface(a)));
  const [selectedId, selectTask] = useState<string>();
  const task = tasks.find(item => item.id === selectedId);
  const [contacts, setContacts] = useState<Awaited<ReturnType<CollaborationBridge['contacts']>>>();
  const [peerId, setPeerId] = useState('');
  const peer = contacts?.peers.find(item => item.collaborator.fingerprint === peerId);
  const [review, setReview] = useState<CollaborationReview>();
  const snapshot = review?.snapshot;
  const [agentId, setAgentId] = useState('collaborator-agent');
  const [allowRead, setAllowRead] = useState(false);
  const local = workspace?.kind === 'local';
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<InteractionOption>();
  const interaction = mode ?? defaultInteraction(question);
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8710');
  const [busy, setBusy] = useState(false);
  const report = useReportError();
  const [showInbox, setShowInbox] = useState<boolean>();
  const refreshInbox = inbox.refresh;
  const hasInbox = local && !task && Boolean(inbox.inbox || inbox.error);
  const receiving = hasInbox && (showInbox ?? (!question && (inbox.count > 0 || !contacts?.peers.length)));

  useEffect(() => {
    if (workspace?.kind !== 'local') return;
    refreshInbox();
    let live = true;
    const unsubscribe = window.collaboration.subscribe(updated => {
      if (updated.source.workspaceId !== workspace.id) return;
      setTasks(previous => updateTask(previous, updated));
      if (updated.error) report(taskError(updated, english), updated.title);
    });
    void Promise.all([window.collaboration.list(), window.collaboration.contacts()])
      .then(([rows, directory]) => {
        if (!live) return;
        setTasks(rows);
        setContacts(directory);
        setPeerId(directory.peers[0]?.collaborator.fingerprint ?? '');
      })
      .catch(error => {
        if (live) report(error);
      });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [workspace, report, english, refreshInbox]);

  const createTask = async (): Promise<void> => {
    if (!workspace || workspace.kind !== 'local' || !workflow || !question.trim()) return;
    setBusy(true);
    try {
      const created = await window.collaboration.create({
        workspaceId: workspace.id,
        workflow,
        question,
        peerId: peer?.collaborator.fingerprint,
        interaction: peer && interaction !== 'off' ? interaction : undefined,
        endpoint: peer?.endpoint ?? endpoint,
        agentId: peer?.collaborator.agentId ?? agentId,
        allowRead,
      });
      setReview(undefined);
      selectTask(created.id);
      setTasks(previous => [created, ...previous]);
    } catch (reason) {
      report(reason);
    } finally {
      setBusy(false);
    }
  };

  const capture = async (): Promise<void> => {
    if (!task) return;
    setBusy(true);
    try {
      const prepared = await window.collaboration.captureSnapshot(task.id);
      setReview(prepared);
      setTasks(previous => updateTask(previous, prepared.task));
    } catch (reason) {
      report(reason);
    } finally {
      setBusy(false);
    }
  };

  const act = async (action: 'send' | 'refresh' | 'cancel' | InterfaceReply): Promise<void> => {
    if (!task || (action === 'send' && review?.task.id !== task.id)) return;
    setBusy(true);
    setReview(undefined);
    try {
      const updated =
        typeof action === 'object'
          ? await window.collaboration.answer(task.id, action)
          : action === 'send'
            ? await window.collaboration.approveAndSend(task.id, review!.token)
            : await window.collaboration[action](task.id);
      if (updated.error || updated.status === 'failed')
        report(taskError(updated, english) || (english ? 'Task failed.' : '协作失败。'));
      inbox.observe(updated);
      onUpdate(updated);
      setTasks(previous => updateTask(previous, updated));
    } catch (reason) {
      report(
        reason,
        typeof action === 'object'
          ? english
            ? 'Check the interface name or refresh the task.'
            : '请核对接口名或刷新任务，例如填写 submit_task。'
          : undefined,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="collaboration-panel" aria-label={english ? 'Agent collaboration' : 'Agent 协作'}>
      <div className="collaboration-panel-heading">
        <strong>{english ? 'Agent collaboration' : 'Agent 协作'}</strong>
        <button type="button" className="icon-button" onClick={onClose} aria-label={english ? 'Close' : '关闭'}>
          ×
        </button>
      </div>
      {hasInbox && (
        <div className="collaboration-choices">
          <button aria-pressed={!receiving} onClick={() => setShowInbox(false)}>
            {english ? 'My tasks' : '我的任务'}
            {inbox.missing ? ' · ' + inbox.missing : ''}
          </button>
          <button aria-pressed={receiving} onClick={() => setShowInbox(true)}>
            {english ? 'My decisions' : '待我确认'} · {inbox.count}
          </button>
        </div>
      )}
      {!local && <p>{english ? 'Open a local workspace first.' : '请先打开本地工作区。'}</p>}
      {local && !workflow && !receiving && (
        <p>{english ? 'Open a workflow file to create a collaboration task.' : '请先打开工作流文件。'}</p>
      )}
      {receiving ? (
        <CollaborationInbox state={inbox} english={english} onDecide={() => setShowInbox(true)} />
      ) : !task ? (
        <>
          <label>
            {english ? 'Question' : '问题'}
            <textarea
              value={question}
              placeholder={english ? 'Who calls submit_task()?' : '修改 submit_task() 会影响哪些调用方？'}
              onChange={event => setQuestion(event.target.value)}
              maxLength={4000}
              rows={3}
              disabled={!local || !workflow || busy}
            />
          </label>
          {contacts?.configured ? (
            <>
              <label>
                {english ? 'Paired agent' : '已配对的协作 Agent'}
                <select
                  value={peerId}
                  onChange={event => setPeerId(event.target.value)}
                  disabled={busy || !contacts.peers.length}
                >
                  {contacts.peers.map(({ collaborator: recipient }) => (
                    <option key={recipient.fingerprint} value={recipient.fingerprint}>
                      {recipient.principalId} · {recipient.agentId} / {recipient.projectId} ·{' '}
                      {recipient.fingerprint.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {peer
                  ? (english ? 'Sending as ' : '发起身份 · ') +
                    peer.requester.principalId +
                    ' / ' +
                    peer.requester.agentId
                  : english
                    ? 'Add a verified contact and reopen the panel.'
                    : '请先配对联系人，再重新打开协作面板。'}
              </small>
              {peer && <InteractionOptions mode={interaction} select={setMode} english={english} busy={busy} />}
            </>
          ) : (
            contacts && (
              <>
                <small>{english ? 'Local demo · no authentication' : '本机演示 · 未认证'}</small>
                <label>
                  {english ? 'Collaborator ID' : '协作 Agent ID'}
                  <input
                    value={agentId}
                    onChange={e => setAgentId(e.target.value)}
                    disabled={!local || !workflow || busy}
                  />
                </label>
                <label>
                  {english ? 'Remote collaborator endpoint' : '远程协作 Agent 地址'}
                  <input
                    value={endpoint}
                    onChange={event => setEndpoint(event.target.value)}
                    disabled={!local || !workflow || busy}
                  />
                </label>
              </>
            )
          )}
          <label className="collaboration-option">
            <input
              type="checkbox"
              checked={allowRead}
              disabled={!local || !workflow || busy}
              onChange={e => setAllowRead(e.target.checked)}
            />
            {english ? 'Allow reading matched lines after search' : '允许检索后读取匹配行'}
          </label>
          <button
            className="primary-button"
            type="button"
            onClick={() => void createTask()}
            disabled={
              busy ||
              !local ||
              !workflow ||
              !question.trim() ||
              !contacts ||
              (contacts.configured ? !peer : !agentId.trim() || !endpoint.trim())
            }
          >
            {english ? 'Create task' : '创建协作任务'}
          </button>
          {tasks.length > 0 && (
            <div className="collaboration-task-list">
              <strong>{english ? 'Recent tasks' : '最近任务'}</strong>
              {orderedTasks.map(item => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReview(undefined);
                    selectTask(item.id);
                    if (item.error) report(taskError(item, english), item.title);
                  }}
                >
                  <span>{item.title}</span>
                  <small>{statusLabel(item, english)}</small>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="collaboration-task-detail" key={task.status === 'awaiting_approval' ? 'review' : task.id}>
          <strong>{task.question}</strong>
          <small role="status">{statusLabel(task, english)}</small>
          {task.error && <p>{taskError(task, english)}</p>}
          {task.followUps && (
            <CollaborationFollowUp
              key={task.id}
              task={task}
              english={english}
              busy={busy}
              reply={reply => void act(reply)}
            />
          )}
          <div className="collaboration-recipient">
            {task.protocolVersion === 2 ? (
              <>
                <strong>
                  {task.requester.principalId} / {task.requester.agentId} → {task.collaborator.principalId} /{' '}
                  {task.collaborator.agentId}
                </strong>
                <div>
                  {task.requester.projectId} → {task.collaborator.projectId}
                </div>
                <details>
                  <summary>{english ? 'Paired fingerprints' : '核对身份指纹'}</summary>
                  <div>{task.requester.fingerprint}</div>
                  <div>{task.collaborator.fingerprint}</div>
                </details>
              </>
            ) : (
              <strong>{task.collaborator.agentId}</strong>
            )}
            <div>{task.collaborator.endpoint ?? (english ? 'Recreate this legacy task.' : '旧任务请重新创建。')}</div>
          </div>
          {isActiveDelivery(task) && (
            <div className="collaboration-actions">
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void act('refresh')}>
                {english ? 'Refresh' : '刷新状态'}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy || task.delivery?.cancelling}
                onClick={() => void act('cancel')}
              >
                {english ? 'Cancel task' : '取消任务'}
              </button>
            </div>
          )}
          {!snapshot && task.collaborator.endpoint && task.status === 'awaiting_approval' && (
            <button className="secondary-button" type="button" onClick={() => void capture()} disabled={busy}>
              {english ? 'Prepare controlled snapshot' : '生成受控证据快照'}
            </button>
          )}
          {snapshot && (
            <div className="collaboration-snapshot-summary">
              <strong>{english ? 'Review sharing scope' : '核对共享范围'}</strong>
              {task.interaction && (
                <div className="collaboration-review-mode">
                  {review.suggestedInterface
                    ? (english ? 'Can auto-reply with ' : '可自动补充 · ') + review.suggestedInterface
                    : english
                      ? 'Ask you if the interface is unclear.'
                      : '接口不明确时向你追问一次。'}
                  {task.interaction === 'confirm_compatibility' && (
                    <div>
                      {english
                        ? 'Ask ' + task.collaborator.principalId + ' about compatibility'
                        : '请 ' + task.collaborator.principalId + ' 确认兼容要求'}
                    </div>
                  )}
                </div>
              )}
              <p>
                {task.protocolVersion === 2
                  ? english
                    ? 'Send identities, question, scope, manifest hash and expiry. Paths and contents stay local.'
                    : '发送双方身份、问题、范围、清单哈希和到期时间。文件路径和正文保留在本机。'
                  : english
                    ? 'Send the question and file manifest. Contents stay local.'
                    : '发送问题和文件清单，文件正文仅保存在本地。'}
              </p>
              <div>{english ? 'Source · participants only' : '源代码 · 仅任务参与者可见'}</div>
              <div>
                {english ? 'Tools' : '只读工具'} · {task.scope.tools.join(' / ')}
              </div>
              <div>
                {english ? 'Local snapshot expires' : '本地快照到期'} ·{' '}
                {new Date(snapshot.expiresAt).toLocaleString()}
              </div>
              {snapshot.files.map(file => (
                <div key={file.path}>
                  <code>{file.path}</code> · {file.bytes} B{file.redacted && (english ? ' · redacted' : ' · 已脱敏')}
                </div>
              ))}
              <details>
                <summary>{english ? 'Manifest' : '查看清单'}</summary>
                <pre>{JSON.stringify(snapshot, null, 2)}</pre>
              </details>
            </div>
          )}
          <CollaborationResult task={task} english={english} />
        </div>
      )}
      {task && (
        <div className="collaboration-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              setReview(undefined);
              selectTask(undefined);
              setQuestion('');
              setMode(undefined);
              setAllowRead(false);
            }}
            disabled={busy}
          >
            {english ? 'New task' : '新建任务'}
          </button>
          {review && review.task.id === task.id && task.status === 'awaiting_approval' && (
            <button className="primary-button" type="button" onClick={() => void act('send')} disabled={busy}>
              {english ? 'Approve once and send' : '一次确认并发送'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function CollaborationResult({ task, english }: { task: CollaborationTask; english: boolean }) {
  const locations = task.evidence.filter(item => item.sourceKind === 'file' && item.locator);
  return (
    <>
      {task.conclusions.length > 0 && (
        <ul className="collaboration-conclusions">
          {task.conclusions.map(conclusion => (
            <li key={conclusion.id}>
              <small>
                {!english && conclusion.type === 'fact'
                  ? '检索结果'
                  : !english && conclusion.type === 'recommendation'
                    ? '建议'
                    : conclusion.type}
              </small>{' '}
              {conclusion.statement}
            </li>
          ))}
        </ul>
      )}
      {locations.length > 0 && (
        <section className="collaboration-evidence" aria-label={english ? 'Call sites' : '调用位置'}>
          <strong>
            {english ? 'Call sites' : '调用位置'} · {locations.length}
          </strong>
          {locations.map(item => (
            <details key={item.id}>
              <summary>
                <code>{item.locator}</code>
              </summary>
              <div>{item.summary}</div>
              <small>
                {item.projectId} · {item.versionRef}
              </small>
            </details>
          ))}
        </section>
      )}
    </>
  );
}
