import { useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { Messages } from '../i18n';
import { readSummaries, summaryPrefix } from '../workbench/experimentCache';
import { ExperimentScore } from './ExperimentScore';
import { experimentNotes, localRunTime } from './ExperimentNotes';

export function ExperimentSummary({ record, messages }: { record: LocalExperiment; messages: Messages }) {
  if (!record.summary) return null;
  return (
    <>
      <p>
        {record.runId} · {localRunTime(record.runCreatedAt)}
      </p>
      <p>{record.workflowPath}</p>
      <p>
        {messages.sharedExperiment.version} · {record.sourceCommit || messages.catalog.missing}
      </p>
      <p>
        {messages.sharedExperiment.snapshot} ·{' '}
        {record.experiment?.state === 'committed'
          ? record.experiment.commit
          : record.snapshotTree || messages.catalog.missing}
      </p>
      <p>
        {messages.evidence.tests} ·{' '}
        {record.summary.status ? messages.evidence.testStatus[record.summary.status] : messages.catalog.missing}
      </p>
      <p>
        {messages.catalog.artifacts} · {record.summary.artifacts ?? messages.catalog.missing}
      </p>
      <ExperimentScore snapshot={record.scoreSnapshot} messages={messages} />
    </>
  );
}

export function OfflineExperiments({ messages }: { messages: Messages }) {
  const [sources] = useState(() =>
    Object.keys(localStorage)
      .filter(key => key.startsWith(summaryPrefix))
      .flatMap(key => {
        const id = key.slice(summaryPrefix.length);
        const cache = readSummaries(localStorage, id);
        return cache?.records.length ? [{ ...cache, id }] : [];
      }),
  );
  const [selected, setSelected] = useState(sources[0]?.id);
  const source = sources.find(item => item.id === selected);
  if (!source) return null;
  return (
    <details className="offline-experiments">
      <summary>{messages.catalog.cached}</summary>
      <p>{messages.catalog.offline}</p>
      <select
        aria-label={messages.catalog.cached}
        value={selected}
        onChange={event => setSelected(event.target.value)}
      >
        {sources.map(item => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      <p>{source.label}</p>
      <p>
        {messages.catalog.synced} · {localRunTime(source.syncedAt)}
      </p>
      {source.records.map(record => (
        <article key={record.experimentId}>
          <strong>{experimentNotes(selected, record).name}</strong>
          <ExperimentSummary record={record} messages={messages} />
        </article>
      ))}
    </details>
  );
}
