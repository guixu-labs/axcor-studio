import { ExperimentScore, scoreLabel } from './ExperimentScore';
import { ExperimentFilters } from './ExperimentFilters';
import { ExperimentNotes, experimentNotes, useNotesRevision, localRunTime } from './ExperimentNotes';
import { useEffect, useState } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperiment } from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { EvidenceReport } from './EvidencePanel';
import { acceptanceStatus } from './EvidenceTests';
import { CommitReference } from './SharedExperimentPanel';
import { useReportError } from './WorkbenchErrorDialog';

export type CatalogEntry = { local: LocalExperiment } | { remote: string; record: SharedExperiment };

function metadata(entry: CatalogEntry) {
  return 'local' in entry ? entry.local : entry.record.report;
}

function identity(entry: CatalogEntry) {
  const record = metadata(entry);
  const id = 'id' in record ? record.id : record.experimentId;
  const snapshot =
    'snapshotCommit' in record
      ? record.snapshotCommit
      : record.experiment?.state === 'committed'
        ? record.experiment.commit
        : undefined;
  const key = 'local' in entry ? id : JSON.stringify([entry.remote, entry.record.tip]);
  // An uncommitted tree cannot establish that two reports refer to the same snapshot.
  const groupKey =
    record.sourceCommit && snapshot
      ? JSON.stringify([id, record.runId, record.runCreatedAt, record.sourceCommit, snapshot])
      : key;
  return { key, groupKey, id, snapshot };
}

async function loadCatalog(workspace: Workspace, refresh: boolean, reportError: (error: unknown) => void) {
  const entries: CatalogEntry[] = [];
  const unreadable: string[] = [];
  const local = await window.executionBackend.listLocalExperiments().catch(error => {
    reportError(error);
    return [];
  });
  for (const record of local) entries.push({ local: record });
  if (workspace.kind === 'ssh') return { entries, unreadable };
  const { id } = workspace;
  const versions = await window.workbench.listVersions(id).catch(reportError);
  for (const { name } of versions?.remotes ?? []) {
    if (refresh) await window.workbench.fetchWorkspaceVersions(id, name).catch(reportError);
    const team = await window.workbench.listSharedExperiments(id, name).catch(reportError);
    if (!team) continue;
    for (const record of team.records) entries.push({ remote: name, record });
    for (const key of team.unreadable) unreadable.push(name + ' · ' + key.slice(0, 12));
  }

  return { entries, unreadable };
}

export function ExperimentCatalog({
  scoreRevision,
  workspace,
  messages,
  open,
}: {
  scoreRevision: number;
  workspace?: Workspace;
  messages: Messages;
  open: (entry: CatalogEntry) => void;
}): JSX.Element {
  useNotesRevision();
  const labels = messages.catalog;
  const reportError = useReportError();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadCatalog>>>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!workspace || (workspace.kind === 'ssh' && !workspace.connected)) return;
    let current = true;
    setBusy(true);
    void loadCatalog(workspace, refresh > 0, error => {
      if (current) reportError(error);
    })
      .then(data => {
        if (current) setResult(data);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [scoreRevision, workspace, refresh, reportError]);
  if (!workspace) return <p className="sidebar-notice">{messages.noWorkspace}</p>;
  const environment = workspace.kind === 'local' ? labels.local : workspace.config.container ? 'Docker' : 'SSH';
  const source = workspace.kind === 'local' ? labels.privateSource : environment;
  return (
    <>
      <button
        type="button"
        className="secondary-button sidebar-button"
        disabled={busy || (workspace.kind === 'ssh' && !workspace.connected)}
        onClick={() => setRefresh(refresh + 1)}
      >
        {busy ? messages.sharedExperiment.loading : labels.refresh}
      </button>
      {result && !result.entries.length && !result.unreadable.length && (
        <p className="sidebar-notice">{labels.empty}</p>
      )}
      {!!result?.entries.length && (
        <ExperimentFilters
          labels={labels}
          rows={result.entries.map(entry => {
            const record = metadata(entry);
            const { name, tags } = experimentNotes(
              workspace.id,
              record,
              'remote' in entry ? entry.remote : undefined,
            );
            return {
              entry,
              name,
              tags,
              ...identity(entry),
              timestamp: Date.parse(record.runCreatedAt),
              workflow: record.workflowPath || labels.missing,
              source: 'local' in entry ? source : entry.remote,
              acceptance: record.test ? acceptanceStatus(record.test, messages.evidence) : labels.missing,
              score: JSON.stringify(record.scoreSnapshot, (_, value) =>
                value && typeof value === 'object' && !Array.isArray(value)
                  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
                  : value,
              ),
              evaluation: record.scoreSnapshot
                ? record.scoreSnapshot.review === 'none'
                  ? messages.workflowScore.rule
                  : messages.workflowScore.review + ' · ' + messages.workflowScore[record.scoreSnapshot.review]
                : labels.unscored,
            };
          })}
        >
          {({ entry, name, tags, snapshot, key }) => {
            const { scoreSnapshot, runCreatedAt, test, sourceCommit, standaloneLogs } = metadata(entry);
            const local = 'local' in entry;
            const changes = local ? entry.local.changes : entry.record.changes;
            return (
              <button
                type="button"
                key={key}
                className="version-experiment-row"
                title={name}
                onClick={() => open(entry)}
              >
                <strong>{name}</strong>
                {tags.length > 0 && <small>#{tags.join(' #')}</small>}
                <small>
                  <time dateTime={runCreatedAt} title={runCreatedAt}>
                    {localRunTime(runCreatedAt)}
                  </time>
                </small>
                <small>
                  {local
                    ? environment + ' · ' + (workspace.kind === 'local' ? labels.privateSource : workspace.root)
                    : messages.sharedExperiment.team + ' · ' + entry.remote}
                </small>
                <small className="experiment-row-status">
                  <span>
                    {messages.evidence.tests} · {test ? acceptanceStatus(test, messages.evidence) : labels.missing}
                  </span>
                  <code title={sourceCommit}>{sourceCommit?.slice(0, 8) || labels.missing}</code>
                </small>
                {snapshot && (
                  <small title={snapshot}>
                    {messages.sharedExperiment.snapshot} · {snapshot.slice(0, 12)}
                  </small>
                )}
                {scoreSnapshot && (
                  <small title={scoreSnapshot.scoredAt}>
                    {localRunTime(scoreSnapshot.scoredAt)} · {messages.workflowScore.review}{' '}
                    {messages.workflowScore[scoreSnapshot.review]}
                  </small>
                )}
                <small className="experiment-row-status">
                  <span>{scoreLabel(scoreSnapshot, messages)}</span>
                  <span>
                    {labels.artifacts} · {changes ? changes.length + (standaloneLogs?.length ?? 0) : labels.missing}
                  </span>
                </small>
              </button>
            );
          }}
        </ExperimentFilters>
      )}
      <ul className="sidebar-list">
        {result?.unreadable.map(key => (
          <li className="sidebar-notice" key={key}>
            {messages.sharedExperiment.unreadable} · {key}
          </li>
        ))}
      </ul>
    </>
  );
}

export function LocalExperimentDetails({
  record,
  workspaceId,
  messages,
  openRun,
  scoreAction,
  onCheckout,
}: {
  workspaceId: string;
  record: LocalExperiment;
  messages: Messages;
  onCheckout: (runId: string, createdAt: string) => Promise<void>;
  scoreAction?: (update: boolean) => Promise<void>;
  openRun?: () => void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  const reportError = useReportError();
  const action = async (update: boolean) => {
    setBusy(true);
    try {
      await scoreAction?.(update);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const labels = messages.sharedExperiment;
  const copyLabel = messages.versionPage.copyCommit;
  const { experiment, workflowPath, sourceCommit, runId, runCreatedAt } = record;
  const { missing } = messages.catalog;
  return (
    <article className="version-detail experiment-report">
      <header className="version-detail-heading">
        <div>
          <span>
            {record.executionEnvironment ? messages.catalog.remote : messages.catalog.personal} ·{' '}
            {scoreLabel(record.scoreSnapshot, messages)}
          </span>
          <ExperimentNotes workspaceId={workspaceId} record={record} messages={messages} />
        </div>
        {openRun && (
          <button type="button" className="primary-button" onClick={openRun}>
            {messages.catalog.openRun}
          </button>
        )}
      </header>
      <ExperimentScore snapshot={record.scoreSnapshot} messages={messages} />
      {scoreAction && (
        <div className="experiment-score-actions">
          <button className="secondary-button" disabled={busy} onClick={() => void action(false)}>
            {messages.workflowScore.current}
          </button>
          <button className="secondary-button" disabled={busy} onClick={() => void action(true)}>
            {messages.workflowScore.update}
          </button>
          {busy && <span role="status">{messages.workflowProgress.score}</span>}
        </div>
      )}
      {!openRun && <p>{messages.catalog.noRun}</p>}
      <dl className="shared-experiment-metadata">
        <dt>{labels.run}</dt>
        <dd>{runId}</dd>
        <dt>{labels.runCreated}</dt>
        <dd>{localRunTime(runCreatedAt)}</dd>
        <dt>{labels.workflowFile}</dt>
        <dd>{workflowPath || missing}</dd>
        <dt>{labels.version}</dt>
        <dd>{sourceCommit ? <CommitReference commit={sourceCommit} copyLabel={copyLabel} /> : missing}</dd>
        <dt>{labels.snapshot}</dt>
        <dd>
          {experiment?.state === 'committed' ? (
            <>
              <CommitReference commit={experiment.commit} copyLabel={copyLabel} /> {experiment.branch}
            </>
          ) : experiment?.state === 'ready' ? (
            messages.catalog.tree
          ) : (
            experiment?.error || missing
          )}
        </dd>
      </dl>
      {!record.test && (
        <p>
          {messages.evidence.tests} · {missing}
        </p>
      )}
      {!record.changes && (
        <p>
          {messages.evidence.files} · {missing}
        </p>
      )}
      <EvidenceReport evidence={record} messages={messages} onCheckout={onCheckout} />
      <h3>{messages.catalog.logs}</h3>
      {record.standaloneLogs?.length ? (
        record.standaloneLogs.map(log => (
          <details key={log.path}>
            <summary>{log.path}</summary>
            <pre className="evidence-payload">{log.content}</pre>
          </details>
        ))
      ) : (
        <p>{missing}</p>
      )}
    </article>
  );
}
