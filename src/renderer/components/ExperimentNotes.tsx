import { useEffect, useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { PublicNotes, SharedExperimentReport } from '../../shared/sharedExperiment';
import type { Messages } from '../i18n';
import { loadWorkbenchState } from '../workbench/storage';
import { useReportError } from './WorkbenchErrorDialog';

type RecordData =
  | LocalExperiment
  | Pick<
      SharedExperimentReport,
      'id' | 'sourceCommit' | 'runId' | 'runCreatedAt' | 'snapshotCommit' | 'workflowPath' | 'publicNotes'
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

const options = ['pending', 'recommend', 'improve', 'reject'] as const;
export function conclusionText(value: string, messages: Messages) {
  const labels =
    messages.experiments === '实验'
      ? ['未标记', '推荐采用', '有待改进', '不采用']
      : ['Unmarked', 'Recommended', 'Needs improvement', 'Rejected'];
  return labels[options.findIndex(v => v === value)] ?? labels[0];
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
  type Notes = PublicNotes & { notes?: string };
  const shared = 'publicNotes' in record ? record.publicNotes : undefined;
  const saved =
    loadWorkbenchState<Notes | null>(key, null) ??
    (key === base ? null : loadWorkbenchState<Notes | null>(base, null));
  return {
    key,
    purpose: saved?.purpose ?? shared?.purpose ?? '',
    explanation: saved?.explanation ?? shared?.explanation ?? '',
    conclusion: saved?.conclusion ?? shared?.conclusion ?? 'pending',
    name:
      saved?.name ||
      shared?.name ||
      ('runName' in record && record.runName) ||
      workflow + ' · ' + localRunTime(record.runCreatedAt),
    notes: saved?.notes ?? '',
    tags: saved?.tags ?? shared?.tags ?? [],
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
  const zh = messages.experiments === '实验';
  const { key, name, notes, tags, purpose, conclusion, explanation } = experimentNotes(workspaceId, record, remote);
  const [editing, setEditing] = useState(false);
  const labels = messages.catalog;
  const reportError = useReportError();
  return (
    <>
      <h2 title={name}>{displayName(name, record.runCreatedAt)}</h2>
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
              window.localStorage.setItem(
                key,
                JSON.stringify({
                  name,
                  tags,
                  notes: data.get('notes'),
                  purpose: data.get('purpose'),
                  conclusion: data.get('conclusion'),
                  explanation: data.get('explanation'),
                }),
              );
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
            {zh ? '实验目的' : 'Purpose'}
            <input name="purpose" maxLength={2000} defaultValue={purpose} />
          </label>
          <label>
            {zh ? '人工结论' : 'Decision'}
            <select name="conclusion" defaultValue={conclusion}>
              {options.map(v => (
                <option key={v} value={v}>
                  {conclusionText(v, messages)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {zh ? '结论说明' : 'Rationale'}
            <textarea name="explanation" maxLength={2000} defaultValue={explanation} />
          </label>
          <label>
            {labels.notes} <small>{zh ? '仅自己可见' : 'Private'}</small>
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
          {purpose && (
            <p>
              {zh ? '实验目的' : 'Purpose'} · {purpose}
            </p>
          )}
          {(conclusion !== 'pending' || explanation) && (
            <p>
              {conclusionText(conclusion, messages)} {explanation}
            </p>
          )}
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

export function compactTime(timestamp: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) return timestamp;
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + '/';
  return (
    year +
    pad(date.getMonth() + 1) +
    '/' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

export function displayName(name: string, timestamp: string) {
  const suffix = ' · ' + localRunTime(timestamp);
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) + ' · ' + compactTime(timestamp) : name;
}
