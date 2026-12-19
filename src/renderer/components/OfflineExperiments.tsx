import type { LocalExperiment } from '../../shared/runEvidence';
import type { Messages } from '../i18n';
import type { SummaryCache } from '../workbench/experimentCache';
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
        {messages.catalog.artifacts} · {record.summary.artifacts ?? messages.catalog.missing}
      </p>
      <ExperimentScore snapshot={record.scoreSnapshot} messages={messages} />
    </>
  );
}

export function OfflineTeam({
  cache,
  project,
  messages,
}: {
  cache: SummaryCache;
  project: string;
  messages: Messages;
}) {
  return cache.team?.map(row => {
    const environment = row.executionEnvironment;
    return (
      <article key={JSON.stringify([row.remote, row.tip])}>
        <strong>{experimentNotes(project, row, row.remote).name}</strong>
        <p>
          {messages.sharedExperiment.team} · {row.remote} ·{' '}
          {environment === 'local'
            ? messages.catalog.local
            : environment === 'docker'
              ? 'Docker'
              : environment === 'ssh'
                ? 'SSH'
                : messages.catalog.missing}
        </p>
        <p>
          {row.runId} · {localRunTime(row.runCreatedAt)}
        </p>
        <p>{row.workflowPath}</p>
        <p>
          {messages.sharedExperiment.version} · {row.sourceCommit}
        </p>
        <p>
          {messages.sharedExperiment.snapshot} · {row.snapshotCommit}
        </p>
        <p>
          {messages.catalog.artifacts} · {row.artifacts}
        </p>
        <ExperimentScore snapshot={row.scoreSnapshot} messages={messages} />
      </article>
    );
  });
}
