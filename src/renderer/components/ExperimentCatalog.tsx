import { useExperimentEvidence } from './useExperimentEvidence';
import { ExperimentComparison, type ComparisonActions } from './ExperimentComparison';
import { ExperimentSummary, OfflineTeam } from './OfflineExperiments';
import { ExperimentScore, scoreLabel } from './ExperimentScore';
import { cacheSummaries, readSummaries } from '../workbench/experimentCache';
import { ExperimentFilters } from './ExperimentFilters';
import { ExperimentNotes, experimentNotes, useNotesRevision, localRunTime } from './ExperimentNotes';
import { useEffect, useState, useRef } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperiment } from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { EvidenceReport } from './EvidencePanel';
import { acceptanceStatus } from './EvidenceTests';
import { CommitReference, teamEnvironment } from './SharedExperimentPanel';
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
  const entries: Extract<CatalogEntry, { remote: string }>[] = [];
  let failed = false;
  const failure = (error: unknown) => {
    failed = true;
    reportError(error);
  };
  const unreadable: string[] = [];
  const { id } = workspace;
  const names =
    workspace.kind === 'ssh'
      ? await window.executionBackend.listExperimentRemotes()
      : ((await window.workbench.listVersions(id))?.remotes?.map(remote => remote.name) ?? []);
  for (const name of names) {
    if (refresh) await window.workbench.fetchWorkspaceVersions(id, name).catch(failure);
    const team = await window.workbench.listSharedExperiments(id, name).catch(failure);
    if (!team) continue;
    for (const record of team.records) entries.push({ remote: name, record });
    for (const { id, reason } of team.unreadable) unreadable.push(name + ' · ' + id.slice(0, 12) + ' · ' + reason);
  }

  return { entries, unreadable, failed };
}

export function ExperimentCatalog({
  runActions,
  scoreRevision,
  workspace,
  messages,
  open,
}: {
  scoreRevision: number;
  workspace?: Workspace;
  messages: Messages;
} & ComparisonActions): JSX.Element {
  useNotesRevision();
  const labels = messages.catalog;
  const reportError = useReportError();
  const [refresh, setRefresh] = useState(0);
  const [cache, setCache] = useState(() =>
    workspace?.kind === 'ssh' && workspace.projectIdentity
      ? readSummaries(localStorage, workspace.projectIdentity)
      : undefined,
  );
  const [live, setTeam] = useState<Awaited<ReturnType<typeof loadCatalog>>>();
  const [personal, setPersonal] = useState<LocalExperiment[]>();
  const offline = workspace?.kind === 'ssh' && !workspace.connected;
  const team = offline ? undefined : live;
  const local = offline ? cache?.records : (personal ?? cache?.records);
  const result = (local || team) && {
    entries: [...(local ?? []).map((local): CatalogEntry => ({ local })), ...(team?.entries ?? [])],
    unreadable: team?.unreadable ?? [],
  };
  const lastRefresh = useRef(0);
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
      const requested = refresh > lastRefresh.current;
      const records = await window.executionBackend.listLocalExperiments(workspace.kind === 'ssh').catch(fail);
      if (!current) return;
      if (!records && workspace.kind === 'ssh') return;
      if (records && workspace.kind === 'local') setPersonal(records);
      const data = await loadCatalog(workspace, requested, fail);
      if (!current) return;
      if (workspace.kind === 'ssh' && records && !data.failed) {
        // Closing the window as soon as a score appears must leave the synced snapshot available offline.
        if (!data.unreadable.length) setCache(cacheSummaries(localStorage, workspace, records, data.entries));
        setPersonal(records);
      }
      if (!data.failed || workspace.kind === 'local') setTeam(data);
      lastRefresh.current = refresh;
      if (requested && data.unreadable.length)
        fail(messages.sharedExperiment.unreadable + '\n' + data.unreadable.join('\n'));
    };
    void load()
      .catch(fail)
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [scoreRevision, workspace, refresh, reportError, messages.sharedExperiment.unreadable]);
  const [picked, setPicked] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const selected = picked.flatMap(key => result?.entries.filter(entry => identity(entry).key === key) ?? []);
  const keys = selected.map(entry => identity(entry).key);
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
      {offline && cache && workspace.projectIdentity && (
        <div className="sidebar-notice">
          <OfflineTeam cache={cache} project={workspace.projectIdentity} messages={messages} />
        </div>
      )}
      {!(offline && cache?.team?.length) && result && !result.entries.length && !result.unreadable.length && (
        <p className="sidebar-notice">{labels.empty}</p>
      )}
      {!!result?.entries.length && (
        <>
          <div className="comparison-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={selected.length !== 2}
              onClick={() => setComparing(true)}
            >
              {messages.comparison.title} ({selected.length}/2)
            </button>
            {!!selected.length && (
              <button className="secondary-button" onClick={() => setPicked([])}>
                {messages.comparison.clear}
              </button>
            )}
          </div>
          {comparing && selected.length === 2 && (
            <ExperimentComparison
              entries={selected}
              workspace={workspace}
              open={open}
              messages={messages}
              runActions={runActions}
              close={() => setComparing(false)}
            />
          )}
          <ExperimentFilters
            labels={labels}
            rows={result.entries.map(entry => {
              const record = metadata(entry);
              const { name, tags } = experimentNotes(
                'remote' in entry ? (entry.record.notesOwner ?? workspace.id) : workspace.id,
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
                <div key={key} className="comparison-pick">
                  <input
                    type="checkbox"
                    aria-label={messages.comparison.title + ' · ' + name + ' · ' + (local ? source : entry.remote)}
                    checked={keys.includes(key)}
                    disabled={keys.length === 2 && !keys.includes(key)}
                    onChange={event =>
                      setPicked(event.target.checked ? [...keys, key] : keys.filter(item => item !== key))
                    }
                  />
                  <button type="button" className="version-experiment-row" title={name} onClick={() => open(entry)}>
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
                        : teamEnvironment(entry.record, messages) +
                          ' · ' +
                          messages.sharedExperiment.team +
                          ' · ' +
                          entry.remote}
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
                </div>
              );
            }}
          </ExperimentFilters>
        </>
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
  const { full, failed, retry } = useExperimentEvidence(record, offline || !active, messages);
  if (!record.summary) return <ExperimentDetail {...props} />;
  if (!offline && full) return <ExperimentDetail {...props} record={full} />;
  return (
    <article className="version-detail experiment-report">
      <p>
        {offline ? (
          messages.catalog.offline
        ) : failed ? (
          <button className="secondary-button" onClick={retry}>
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
