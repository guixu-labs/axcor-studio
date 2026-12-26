import { useEffect, useState } from 'react';
import type { CollaborationTask, CollaborationReview } from '../../shared/collaboration';
import type { Workspace } from '../../shared/workspace';
import { useReportError } from './WorkbenchErrorDialog';

interface CollaborationPanelProps {
  workspace?: Workspace;
  workflow?: string;
  english: boolean;
  onClose: () => void;
}

export function CollaborationPanel({ workspace, workflow, english, onClose }: CollaborationPanelProps): JSX.Element {
  const [tasks, setTasks] = useState<CollaborationTask[]>([]);
  const [task, setTask] = useState<CollaborationTask>();
  const [review, setReview] = useState<CollaborationReview>();
  const snapshot = review?.snapshot;
  const locations = task?.evidence.filter(item => item.sourceKind === 'file' && item.locator) ?? [];
  const [agentId, setAgentId] = useState('collaborator-agent');
  const [allowRead, setAllowRead] = useState(false);
  const local = workspace?.kind === 'local';
  const [question, setQuestion] = useState('');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8710');
  const [busy, setBusy] = useState(false);
  const report = useReportError();

  useEffect(() => {
    if (workspace?.kind !== 'local') return;
    let live = true;
    void window.collaboration
      .list()
      .then(rows => {
        if (live) setTasks(rows);
      })
      .catch(report);
    return () => {
      live = false;
    };
  }, [workspace, report]);

  const createTask = async (): Promise<void> => {
    if (!workspace || workspace.kind !== 'local' || !workflow || !question.trim()) return;
    setBusy(true);
    try {
      const created = await window.collaboration.create({
        workspaceId: workspace.id,
        workflow,
        question,
        endpoint,
        agentId,
        allowRead,
      });
      setReview(undefined);
      setTask(created);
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
      setTask(prepared.task);
    } catch (reason) {
      report(reason);
    } finally {
      setBusy(false);
    }
  };

  const send = async (): Promise<void> => {
    if (!task || review?.task.id !== task.id) return;
    setBusy(true);
    setReview(undefined);
    try {
      const updated = await window.collaboration.approveAndSend(task.id, review.token);
      if (updated.error || updated.status === 'failed')
        report(updated.error || (english ? 'Task failed.' : '协作失败。'));
      setTask(updated);
      setTasks(previous => previous.map(item => (item.id === updated.id ? updated : item)));
    } catch (reason) {
      report(reason);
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
      {!local && <p>{english ? 'Open a local workspace first.' : '请先打开本地工作区。'}</p>}
      {local && !workflow && (
        <p>{english ? 'Open a workflow file to create a collaboration task.' : '请先打开工作流文件。'}</p>
      )}
      {!task ? (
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
            disabled={busy || !local || !workflow || !question.trim() || !agentId.trim() || !endpoint.trim()}
          >
            {english ? 'Create task' : '创建协作任务'}
          </button>
          {tasks.length > 0 && (
            <div className="collaboration-task-list">
              <strong>{english ? 'Recent tasks' : '最近任务'}</strong>
              {tasks.slice(0, 3).map(item => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReview(undefined);
                    setTask(item);
                  }}
                >
                  <span>{item.title}</span>
                  <small>{item.status}</small>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="collaboration-task-detail">
          <strong>{task.question}</strong>
          <small>{task.status}</small>
          {task.error && <p>{task.error}</p>}
          <div className="collaboration-recipient">
            <strong>{task.collaborator.agentId}</strong>
            <div>{task.collaborator.endpoint ?? (english ? 'Recreate this legacy task.' : '旧任务请重新创建。')}</div>
          </div>
          {!snapshot && task.collaborator.endpoint && task.status === 'awaiting_approval' && (
            <button className="secondary-button" type="button" onClick={() => void capture()} disabled={busy}>
              {english ? 'Prepare controlled snapshot' : '生成受控证据快照'}
            </button>
          )}
          {snapshot && (
            <div className="collaboration-snapshot-summary">
              <strong>{english ? 'Review sharing scope' : '核对共享范围'}</strong>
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
              <p>
                {english
                  ? 'Send the question and file manifest. Contents stay local.'
                  : '发送问题和文件清单，文件正文仅保存在本地。'}
              </p>
              <details>
                <summary>{english ? 'Manifest' : '查看清单'}</summary>
                <pre>{JSON.stringify(snapshot, null, 2)}</pre>
              </details>
            </div>
          )}
          {review && review.task.id === task.id && task.status === 'awaiting_approval' && (
            <button className="primary-button" type="button" onClick={() => void send()} disabled={busy}>
              {english ? 'Approve once and send' : '一次确认并发送'}
            </button>
          )}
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
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              setReview(undefined);
              setTask(undefined);
              setQuestion('');
            }}
            disabled={busy}
          >
            {english ? 'New task' : '新建任务'}
          </button>
        </div>
      )}
    </section>
  );
}
