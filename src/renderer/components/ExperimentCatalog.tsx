import { ExperimentSummary } from './OfflineExperiments';
import { ExperimentScore, scoreLabel } from './ExperimentScore';
import { cacheSummaries, readSummaries } from '../workbench/experimentCache';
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
  const [cache, setCache] = useState(() =>
    workspace?.kind === 'ssh' ? readSummaries(localStorage, workspace.id) : undefined,
  );
  const [localResult, setResult] = useState<Awaited<ReturnType<typeof loadCatalog>>>();
  const result =
    workspace?.kind === 'ssh'
      ? cache && { entries: cache.records.map((local): CatalogEntry => ({ local })), unreadable: [] as string[] }
      : localResult;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!workspace || (workspace.kind === 'ssh' && !workspace.connected)) {
      setBusy(false);
      return;
    }
    let current = true;
    setBusy(true);
    const fail = (error: unknown) => {
      if (current) reportError(error);
    };
    const load = async () => {
      if (workspace.kind === 'ssh') {
        const records = await window.executionBackend.listLocalExperiments(true);
        if (current) setCache(cacheSummaries(localStorage, workspace, records));
      } else {
        const data = await loadCatalog(workspace, refresh > 0, fail);
        if (current) setResult(data);
      }
    };
    void load()
      .catch(fail)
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
      {workspace.kind === 'ssh' && !workspace.connected && <p className="sidebar-notice">{labels.offline}</p>}
      {cache && (
        <p className="sidebar-notice">
          {labels.synced} · <time dateTime={cache.syncedAt}>{localRunTime(cache.syncedAt)}</time>
        </p>
      )}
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
              score: JSON.stringify(record.scoreSnapshot, (_, value) =>
                value && typeof value === 'object' && !Array.isArray(value)
                  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
                  : value,
              ),
              acceptance:
                'local' in entry && entry.local.summary?.status
                  ? messages.evidence.testStatus[entry.local.summary.status]
                  : record.test
                    ? acceptanceStatus(record.test, messages.evidence)
                    : labels.missing,
              evaluation: record.scoreSnapshot
                ? record.scoreSnapshot.review === 'none'
                  ? messages.workflowScore.rule
                  : messages.workflowScore.review + ' · ' + messages.workflowScore[record.scoreSnapshot.review]
                : labels.unscored,
            };
          })}
        >
          {({ entry, name, tags, snapshot, key, acceptance }) => {
            const { scoreSnapshot, runCreatedAt, sourceCommit, standaloneLogs } = metadata(entry);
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
                    {messages.evidence.tests} · {acceptance}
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
                    {labels.artifacts} ·{' '}
                    {changes
                      ? changes.length + (standaloneLogs?.length ?? 0)
                      : local && entry.local.summary?.artifacts !== undefined
                        ? entry.local.summary.artifacts
                        : labels.missing}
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

export function LocalExperimentDetails(
  props: Parameters<typeof ExperimentDetail>[0] & { offline: boolean; active: boolean },
) {
  const { record, offline, active, messages } = props;
  const [full, setFull] = useState<LocalExperiment>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const reportError = useReportError();
  useEffect(() => {
    if (!record.summary || offline || !active) {
      setFull(undefined);
      return;
    }
    let current = true;
    setFailed(false);
    setFull(undefined);
    void window.executionBackend
      .getRunEvidence(record.runId, record.runCreatedAt)
      .then(data => {
        if (!current) return;
        if (
          !data ||
          data.experimentId !== record.experimentId ||
          data.runId !== record.runId ||
          data.runCreatedAt !== record.runCreatedAt
        )
          throw new Error(messages.catalog.missing);
        setFull({ ...data, experimentId: record.experimentId });
      })
      .catch(error => {
        if (current) {
          setFailed(true);
          reportError(error);
        }
      });
    return () => {
      current = false;
    };
  }, [active, offline, record, retry, reportError, messages.catalog.missing]);
  if (!record.summary) return <ExperimentDetail {...props} />;
  if (!offline && full) return <ExperimentDetail {...props} record={full} />;
  return (
    <article className="version-detail experiment-report">
      <p>
        {offline ? (
          messages.catalog.offline
        ) : failed ? (
          <button className="secondary-button" onClick={() => setRetry(retry + 1)}>
            {messages.catalog.refresh}
          </button>
        ) : (
          messages.sharedExperiment.loading
        )}
      </p>
      <ExperimentNotes workspaceId={props.workspaceId} record={record} messages={messages} />
      <ExperimentSummary record={record} messages={messages} />
    </article>
  );
}

function ExperimentDetail({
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
