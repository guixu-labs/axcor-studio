import { useMemo, useRef, useState } from 'react';
import { rollbackState } from '../../shared/graphRollback';
import type { RunEvent } from '../../shared/protocol';
import type { GraphNode } from '../../shared/runGraph';
import type { Messages } from '../i18n';
import { useReportError } from './WorkbenchErrorDialog';

interface Props {
  runId: string;
  nodes: GraphNode[];
  events: RunEvent[];
  selected?: string;
  enabled: boolean;
  messages: Messages;
}

export function useGraphRollback({ runId, nodes, events, selected, enabled, messages }: Props) {
  const labels = messages.runDetail;
  const reportError = useReportError();
  const dialog = useRef<HTMLDialogElement>(null);
  const state = useMemo(() => rollbackState(runId, events), [runId, events]);
  const [snapshot, setSnapshot] = useState<typeof state>();
  const [ids, setIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [completed, setCompleted] = useState<string[]>([]);
  const eligible = nodes.filter(node => node.status !== 'pending' && state.checkpoints.has(node.id));
  const changed =
    snapshot &&
    (snapshot.rootEpoch !== state.rootEpoch ||
      ids.some(
        id => !eligible.some(node => node.id === id) || snapshot.checkpoints.get(id) !== state.checkpoints.get(id),
      ));

  async function submit() {
    if (!snapshot || pending || !enabled || changed || !ids.length) return;
    dialog.current?.close();
    setPending(true);
    setCompleted([]);
    try {
      const targets = ids.map(node_id => ({ node_id, checkpoint_id: snapshot.checkpoints.get(node_id)! }));
      await window.executionBackend.rollbackNodes(runId, targets, snapshot.rootEpoch);
      setCompleted(ids);
    } catch (error) {
      reportError(error);
    } finally {
      setPending(false);
    }
  }

  const button = selected && eligible.some(node => node.id === selected) && (
    <button
      type="button"
      disabled={!enabled || pending}
      onClick={() => {
        setSnapshot({ ...state, checkpoints: new Map(eligible.map(n => [n.id, state.checkpoints.get(n.id)!])) });
        setIds([selected]);
        dialog.current?.showModal();
      }}
    >
      {pending ? labels.rollingBack : labels.rollback}
    </button>
  );
  const modal = (
    <dialog className="workbench-dialog" ref={dialog} aria-label={labels.rollbackTitle}>
      <h2>{labels.rollbackTitle}</h2>
      <p>{labels.rollbackWarning}</p>
      <div className="rollback-targets">
        {snapshot &&
          [...snapshot.checkpoints.keys()].map(id => (
            <label key={id}>
              <input
                type="checkbox"
                checked={ids.includes(id)}
                onChange={event => setIds(event.target.checked ? [...ids, id] : ids.filter(item => item !== id))}
              />
              {id}
            </label>
          ))}
      </div>
      {changed && <p role="alert">{labels.rollbackChanged}</p>}
      <div className="workbench-dialog-actions">
        <button className="secondary-button" type="button" onClick={() => dialog.current?.close()}>
          {messages.cancel}
        </button>
        <button
          className="primary-button"
          type="button"
          disabled={!enabled || pending || changed || !ids.length}
          onClick={() => void submit()}
        >
          {labels.confirmRollback}
        </button>
      </div>
    </dialog>
  );
  const status = pending
    ? labels.rollingBack
    : completed.length
      ? labels.rolledBack + ' · ' + completed.join(', ')
      : '';
  return { button, modal, status };
}
