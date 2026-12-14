import { useEffect, useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperimentReport } from '../../shared/sharedExperiment';
import type { Messages } from '../i18n';
import { loadWorkbenchState } from '../workbench/storage';
import { useReportError } from './WorkbenchErrorDialog';

type RecordData =
  | LocalExperiment
  | Pick<
      SharedExperimentReport,
      'id' | 'sourceCommit' | 'runId' | 'runCreatedAt' | 'snapshotCommit' | 'workflowPath'
    >;
const changed = 'axcor:experiment-notes';

export function useNotesRevision() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = () => setRevision(value => value + 1);
    window.addEventListener(changed, update);
    return () => window.removeEventListener(changed, update);
  }, []);
  return revision;
}

export function experimentNotes(workspaceId: string, record: RecordData, remote?: string) {
  const id = 'id' in record ? record.id : record.experimentId;
  const owner =
    'workspaceRoot' in record
      ? (record.projectIdentity ?? (record.executionEnvironment ? workspaceId : 'local:' + record.workspaceRoot))
      : workspaceId;
  const base =
    'experiment-notes:' + JSON.stringify([owner, remote, id, record.sourceCommit, record.runId, record.runCreatedAt]);
  const key = 'snapshotCommit' in record ? base + ':' + record.snapshotCommit : base;
  const workflow = record.workflowPath?.split('/').at(-1) || record.runId;
  type Notes = { name: string; notes: string; tags: string[] };
  const saved =
    loadWorkbenchState<Notes | null>(key, null) ??
    (key === base ? null : loadWorkbenchState<Notes | null>(base, null));
  return {
    key,
    name: saved?.name || workflow + ' · ' + localRunTime(record.runCreatedAt),
    notes: saved?.notes ?? '',
    tags: saved?.tags ?? [],
  };
}

export function ExperimentNotes({
  workspaceId,
  record,
  messages,
  remote,
}: {
  workspaceId: string;
  remote?: string;
  record: RecordData;
  messages: Messages;
}) {
  useNotesRevision();
  const { key, name, notes, tags } = experimentNotes(workspaceId, record, remote);
  const [editing, setEditing] = useState(false);
  const labels = messages.catalog;
  const reportError = useReportError();
  return (
    <>
      <h2>{name}</h2>
      {editing ? (
        <form
          className="experiment-editor"
          onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const name = String(data.get('name')).trim();
            if (!name) return reportError(labels.required);
            const tags = [
              ...new Set(
                String(data.get('tags'))
                  .split(/[,，]/)
                  .map(value => value.trim())
                  .filter(Boolean),
              ),
            ];
            try {
              window.localStorage.setItem(key, JSON.stringify({ name, tags, notes: data.get('notes') }));
              window.dispatchEvent(new Event(changed));
              setEditing(false);
            } catch (error) {
              reportError(error);
            }
          }}
        >
          <label>
            {labels.name}
            <input name="name" defaultValue={name} />
          </label>
          <label>
            {labels.notes}
            <textarea name="notes" defaultValue={notes} />
          </label>
          <label>
            {labels.tags}
            <input name="tags" defaultValue={tags.join(', ')} />
          </label>
          <div>
            <button type="submit" className="primary-button">
              {messages.save}
            </button>{' '}
            <button type="button" className="secondary-button" onClick={() => setEditing(false)}>
              {messages.cancel}
            </button>
          </div>
        </form>
      ) : (
        <>
          {notes && <p style={{ whiteSpace: 'pre-wrap' }}>{notes}</p>}
          {tags.length > 0 && <p>#{tags.join(' #')}</p>}
          <button type="button" className="secondary-button" onClick={() => setEditing(true)}>
            {labels.edit}
          </button>
        </>
      )}
    </>
  );
}
export function localRunTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
