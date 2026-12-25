import { useEffect, useState } from 'react';
import type { CollaborationTask, EvidenceSnapshot } from '../../shared/collaboration';
import type { Workspace } from '../../shared/workspace';

interface CollaborationPanelProps {
  workspace?: Workspace;
  workflow?: string;
  english: boolean;
  onClose: () => void;
}

export function CollaborationPanel({ workspace, workflow, english, onClose }: CollaborationPanelProps): JSX.Element {
  const [tasks, setTasks] = useState<CollaborationTask[]>([]);
  const [task, setTask] = useState<CollaborationTask>();
  const [snapshot, setSnapshot] = useState<EvidenceSnapshot>();
  const [question, setQuestion] = useState('');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8710');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (workspace?.kind !== 'local') return;
    void window.collaboration
      .list()
      .then(setTasks)
      .catch(reason => setError(String(reason)));
  }, [workspace]);

  const createTask = async (): Promise<void> => {
    if (!workspace || workspace.kind !== 'local' || !workflow || !question.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await window.collaboration.create({
        type: 'interface_impact_analysis',
        title: question.trim().slice(0, 120),
        question: question.trim(),
        deliverables: ['affected_call_sites', 'relevant_commits', 'compatibility_tests'],
        requester: { principalId: 'local-user', agentId: 'requester-agent' },
        collaborator: { principalId: 'remote-user', agentId: 'collaborator-agent', configId: 'collaborator-agent' },
        source: { workspaceId: workspace.id, workflowId: workflow, paths: [workflow] },
        scope: {
          dataClasses: ['source', 'test_result', 'architecture_decision'],
          tools: ['search', 'read', 'test'],
          resultVisibility: 'task_participants',
          approval: 'single_dispatch_confirmation',
        },
        snapshot: {
          mode: 'controlled',
          paths: [workflow],
          maxFiles: 200,
          maxBytes: 50 * 1024 * 1024,
          retentionDays: 14,
          redaction: 'required',
        },
      });
      setTask(created);
      setTasks(previous => [created, ...previous]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const capture = async (): Promise<void> => {
    if (!task) return;
    setBusy(true);
    setError(undefined);
    try {
      setSnapshot(await window.collaboration.captureSnapshot(task.id));
      setTask(await window.collaboration.get(task.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const send = async (): Promise<void> => {
    if (!task) return;
    setBusy(true);
    setError(undefined);
    try {
      const updated = await window.collaboration.approveAndSend(task.id, {
        id: 'collaborator-agent',
        name: 'Collaborator Agent',
        endpoint,
        timeoutMs: 60_000,
      });
      setTask(updated);
      setTasks(previous => previous.map(item => (item.id === updated.id ? updated : item)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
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
      {!workflow && (
        <p>{english ? 'Open a workflow file to create a collaboration task.' : '请先打开工作流文件。'}</p>
      )}
      {!task ? (
        <>
          <label>
            {english ? 'Question' : '问题'}
            <textarea
              value={question}
              onChange={event => setQuestion(event.target.value)}
              rows={3}
              disabled={!workflow}
            />
          </label>
          <label>
            {english ? 'Remote collaborator endpoint' : '远程协作 Agent 地址'}
            <input value={endpoint} onChange={event => setEndpoint(event.target.value)} disabled={!workflow} />
          </label>
          <button
            className="primary-button"
            type="button"
            onClick={() => void createTask()}
            disabled={busy || !workflow || !question.trim()}
          >
            {english ? 'Create task' : '创建协作任务'}
          </button>
          {tasks.length > 0 && (
            <div className="collaboration-task-list">
              <strong>{english ? 'Recent tasks' : '最近任务'}</strong>
              {tasks.slice(0, 3).map(item => (
                <button key={item.id} type="button" onClick={() => setTask(item)}>
                  <span>{item.title}</span>
                  <small>{item.status}</small>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="collaboration-task-detail">
          <strong>{task.title}</strong>
          <small>{task.status}</small>
          {!snapshot && task.status === 'awaiting_approval' && (
            <button type="button" onClick={() => void capture()} disabled={busy}>
              {english ? 'Prepare controlled snapshot' : '生成受控证据快照'}
            </button>
          )}
          {snapshot && (
            <div className="collaboration-snapshot-summary">
              {snapshot.files.length} {english ? 'files' : '个文件'} · {snapshot.totalBytes} bytes
            </div>
          )}
          {snapshot && task.status === 'awaiting_approval' && (
            <button className="primary-button" type="button" onClick={() => void send()} disabled={busy}>
              {english ? 'Approve once and send' : '一次确认并发送'}
            </button>
          )}
          {task.conclusions.length > 0 && (
            <ul className="collaboration-conclusions">
              {task.conclusions.map(conclusion => (
                <li key={conclusion.id}>
                  <small>{conclusion.type}</small> {conclusion.statement}
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => setTask(undefined)} disabled={busy}>
            {english ? 'New task' : '新建任务'}
          </button>
        </div>
      )}
      {error && (
        <p className="collaboration-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
