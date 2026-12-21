import { localExperimentKey } from '../../shared/personalBaseline';
import { artifactKind } from '../workbench/artifacts';
import { recipeFor } from '../workbench/replay';
import { useExperimentEvidence } from './useExperimentEvidence';
import type { ComparisonActions } from './ExperimentComparison';
import { ExperimentSummary, OfflineTeam } from './OfflineExperiments';
import { ExperimentScore } from './ExperimentScore';
import { cacheSummaries, readSummaries } from '../workbench/experimentCache';
import { ExperimentEmpty } from './ExperimentEmpty';
import { ExperimentFilters } from './ExperimentFilters';
import { ExperimentNotes, experimentNotes, useNotesRevision, localRunTime } from './ExperimentNotes';
import { useEffect, useState, useRef } from 'react';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { SharedExperiment } from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { EvidenceReport } from './EvidencePanel';
import { useLinkedExperiments } from '../workbench/linkedExperiments';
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
  const key = 'local' in entry ? localExperimentKey(entry.local) : JSON.stringify([entry.remote, entry.record.tip]);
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
  const versions = workspace.kind === 'local' ? await window.workbench.listVersions(id, true) : undefined;
  const names =
    workspace.kind === 'ssh'
      ? await window.executionBackend.listExperimentRemotes()
      : (versions?.remotes?.map(remote => remote.name) ?? []);
  for (const name of names) {
    if (refresh) await window.workbench.fetchWorkspaceVersions(id, name).catch(failure);
    const team = await window.workbench.listSharedExperiments(id, name).catch(failure);
    if (!team) continue;
    for (const record of team.records) entries.push({ remote: name, record });
    for (const { id, reason } of team.unreadable) unreadable.push(name + ' · ' + id.slice(0, 12) + ' · ' + reason);
  }

  return {
    entries,
    unreadable,
    failed,
    projectIdentity: versions?.projectIdentity,
    hasRemote: names.length > 0,
    fetched: refresh && names.length > 0 && !failed,
    needsRepository: versions === null,
    needsCommit: versions?.commit === null,
    hasChanges: !!versions?.changes.length,
  };
}

export function ExperimentCatalog({
  onConfigureIsolated,
  onCompare,
  onDeleted,
  active,
  scoreRevision,
  workspace,
  messages,
  open,
}: {
  onConfigureIsolated: () => void;
  onCompare: (entries: CatalogEntry[]) => void;
  onDeleted: (id: string) => void;
  active: boolean;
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
  const { linked, controls } = useLinkedExperiments(
    workspace,
    personal,
    team?.entries,
    messages,
    team?.projectIdentity,
  );
  const result =
    local || team || linked.length
      ? {
          entries: [
            ...[...(local ?? []), ...linked].map((local): CatalogEntry => ({ local })),
            ...(team?.entries ?? []),
          ],
          unreadable: team?.unreadable ?? [],
        }
      : undefined;
  const lastRefresh = useRef(0);
  const [busy, setBusy] = useState(!offline && !!workspace);
  const [failed, setFailed] = useState(false);
  const requestRefresh = () => setRefresh(n => n + 1);
  useEffect(() => {
    if (!active || !workspace || (workspace.kind === 'ssh' && !workspace.connected)) {
      setBusy(false);
      return;
    }
    let current = true;
    setBusy(true);
    const fail = (error: unknown) => {
      if (!current) return;
      setFailed(true);
      reportError(error);
    };
    const load = async () => {
      const requested = refresh > lastRefresh.current;
      const records = await window.executionBackend.listLocalExperiments(workspace.kind === 'ssh').catch(fail);
      if (!current) return;
      if (!records && workspace.kind === 'ssh') return;
      const data = await loadCatalog(workspace, requested, fail);
      if (!current) return;
      if (records && workspace.kind === 'local') setPersonal(records);
      if (workspace.kind === 'ssh' && records && !data.failed) {
        // Closing the window as soon as a score appears must leave the synced snapshot available offline.
        if (!data.unreadable.length) setCache(cacheSummaries(localStorage, workspace, records, data.entries));
        setPersonal(records);
      }
      if (!data.failed || workspace.kind === 'local') setTeam(data);
      if (records && !data.failed) setFailed(false);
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
  }, [active, scoreRevision, workspace, refresh, reportError, messages.sharedExperiment.unreadable]);
  if (!workspace) return <p className="sidebar-notice">{messages.noWorkspace}</p>;
  if (!result && busy) return <p className="sidebar-notice">{messages.sharedExperiment.loading}</p>;
  const project =
    (workspace.kind === 'ssh'
      ? workspace.projectIdentity
      : (team?.projectIdentity ?? personal?.find(item => item.projectIdentity)?.projectIdentity)) ??
    team?.entries[0]?.record.notesOwner ??
    workspace.root;
  return (
    <div className="experiment-directory">
      {offline && <p className="sidebar-notice">{labels.offline}</p>}
      {cache && (
        <p className="sidebar-notice">
          {labels.synced} · <time dateTime={cache.syncedAt}>{localRunTime(cache.syncedAt)}</time>
        </p>
      )}
      {offline && cache && workspace.kind === 'ssh' && workspace.projectIdentity && (
        <OfflineTeam cache={cache} project={workspace.projectIdentity} messages={messages} />
      )}
      <ExperimentFilters
        key={project}
        project={project}
        workspace={workspace}
        messages={messages}
        open={open}
        controls={controls}
        onCompare={onCompare}
        onDeleted={id => {
          onDeleted(id);
          requestRefresh();
        }}
        empty={
          <ExperimentEmpty
            messages={messages}
            offline={offline}
            busy={busy}
            failed={failed || !!team?.unreadable.length}
            fetched={!!team?.fetched}
            team={team}
            onConfigureIsolated={onConfigureIsolated}
            onRefresh={requestRefresh}
          />
        }
        refresh={
          <button
            type="button"
            className="secondary-button directory-refresh"
            aria-label={busy ? messages.sharedExperiment.loading : labels.refresh}
            title={labels.refresh}
            aria-busy={busy}
            disabled={busy || offline}
            onClick={requestRefresh}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 10a8.2 8.2 0 1 0-.8 6M20 4v6h-6" />
            </svg>
          </button>
        }
        rows={(result?.entries ?? []).map(entry => {
          const record = metadata(entry);
          const local = 'local' in entry;
          const notes = experimentNotes(
            local ? workspace.id : (entry.record.notesOwner ?? workspace.id),
            record,
            local ? undefined : entry.remote,
          );
          const changes = local ? entry.local.changes : entry.record.changes;
          const environment = local
            ? entry.local.executionEnvironment === 'docker'
              ? 'Docker'
              : entry.local.executionEnvironment === 'ssh'
                ? 'SSH'
                : labels.local
            : teamEnvironment(entry.record, messages);
          return {
            entry,
            ...identity(entry),
            notes,
            name: notes.name,
            tags: notes.tags,
            record,
            changes,
            environment,
            timestamp: Date.parse(record.runCreatedAt),
            workflow: record.workflowPath || '',
            source: local
              ? (entry.local.linkedSource ?? (workspace.kind === 'local' ? labels.privateSource : environment))
              : entry.remote,
            evaluation: record.scoreSnapshot
              ? record.scoreSnapshot.review === 'none'
                ? messages.workflowScore.rule
                : messages.workflowScore.review + ' · ' + messages.workflowScore[record.scoreSnapshot.review]
              : labels.unscored,
          };
        })}
      />
      {result?.unreadable.map(key => (
        <p className="sidebar-notice" key={key}>
          {messages.sharedExperiment.unreadable} · {key}
        </p>
      ))}
    </div>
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
  artifacts,
  onCheckout,
  replay,
}: {
  workspaceId: string;
  record: LocalExperiment;
  artifacts?: boolean;
  replay?: (original: boolean) => Promise<void>;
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
  const zh = messages.experiments === '实验';
  const [tab, setTab] = useState(artifacts ? 2 : 0);
  const { recipe } = recipeFor(workspaceId, record);
  const categories = ['deliverable', 'source', 'config', 'internal'] as const;
  const headings = zh
    ? ['业务产物', '源码与其他变更', '运行配置', '内部文件']
    : ['Deliverables', 'Source and other changes', 'Configuration', 'Internal files'];
  const grouped = categories.map(
    kind => record.changes?.filter(file => artifactKind(file, record.artifacts) === kind) ?? [],
  );
  const tabs = zh
    ? ['概览', '评分详情', '运行产物', '配置', '日志']
    : ['Overview', 'Scoring', 'Artifacts', 'Configuration', 'Logs'];
  const selectReplay = async (original: boolean) => {
    setBusy(true);
    try {
      await replay?.(original);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const { missing } = messages.catalog;
  return (
    <article className="version-detail experiment-report catalog-detail">
      <header className="version-detail-heading">
        <div>
          <ExperimentNotes workspaceId={workspaceId} record={record} messages={messages} />
        </div>
        {openRun && (
          <button type="button" className="primary-button" onClick={openRun}>
            {messages.catalog.openRun}
          </button>
        )}
      </header>
      <nav className="detail-sections">
        {tabs.map((title, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
            {title}
            {i === 2 && record.changes ? ' · ' + record.changes.length : ''}
          </button>
        ))}
      </nav>
      <div className="catalog-body">
        <div className="catalog-results">
          {tab === 0 && (
            <div className="experiment-kpis">
              <span>
                {messages.workflowScore.execution}
                <strong>
                  {record.outcome ? messages.runDetail.status[record.outcome] : messages.workflowScore.unavailable}
                </strong>
              </span>
              <span>
                {messages.runDetail.elapsed}
                <strong>
                  {record.scoreSnapshot?.durationMs == null
                    ? '—'
                    : (record.scoreSnapshot.durationMs / 1000).toLocaleString() + ' s'}
                </strong>
              </span>
              <span>
                Token<strong>{record.scoreSnapshot?.totalTokens?.toLocaleString() ?? '—'}</strong>
              </span>
              <span>
                {headings[0]}
                <strong>{record.changes ? grouped[0].length : '—'}</strong>
              </span>
            </div>
          )}
          {(tab === 0 || tab === 1) && (
            <>
              {!record.scoreSnapshot && <p>{messages.catalog.scoreMissing}</p>}
              <ExperimentScore compact={tab === 0} snapshot={record.scoreSnapshot} messages={messages} />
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
            </>
          )}
          {(tab === 0 || tab === 2) && (
            <>
              <EvidenceReport
                evidence={{
                  ...record,
                  changes: undefined,
                  capturedAt: tab === 2 || record.manual ? record.capturedAt : undefined,
                }}
                messages={messages}
                onCheckout={onCheckout}
              />
              {!record.changes && !record.manual && (
                <p>
                  {messages.evidence.files} · {missing}
                </p>
              )}
              {record.changes?.length === 0 && <p>{messages.evidence.noChanges}</p>}
              {grouped.map(
                (changes, i) =>
                  changes.length > 0 && (
                    <details key={i} className="artifact-section" open={i === 0 || i === 1}>
                      <summary>
                        {headings[i]} · {changes.length}
                      </summary>
                      <EvidenceReport
                        evidence={{ ...record, manual: false, capturedAt: undefined, changes }}
                        messages={messages}
                      />
                    </details>
                  ),
              )}
            </>
          )}
          {tab === 3 && (
            <>
              <h3>{messages.comparison.setup}</h3>
              <p>
                {messages.comparison.env} · {record.executionEnvironment ?? messages.catalog.local}
              </p>
              <p>
                {messages.comparison.models} · {record.scoreSnapshot?.models?.join(', ') || recipe?.model || missing}
              </p>
              <p>
                {messages.comparison.input} · {record.scoreSnapshot?.inputHash || missing}
              </p>
              {record.artifacts && <pre>{JSON.stringify(record.artifacts, null, 2)}</pre>}
            </>
          )}
          {tab === 4 && !record.standaloneLogs?.length && <p>{missing}</p>}
          {(tab === 4 || tab === 0) && !!record.standaloneLogs?.length && (
            <section>
              <h3>{messages.catalog.logs}</h3>
              {record.standaloneLogs.map(log => (
                <details key={log.path}>
                  <summary>{log.path}</summary>
                  <pre className="evidence-payload">{log.content}</pre>
                </details>
              ))}
            </section>
          )}
        </div>
        <aside>
          {recipe?.origin && (
            <p title={recipe.origin.id}>
              {zh ? '来源实验' : 'Based on'} · {recipe.origin.name}
            </p>
          )}
          {replay && (
            <div className="experiment-replay">
              <button
                className="secondary-button"
                disabled={busy || !sourceCommit}
                onClick={() => void selectReplay(true)}
              >
                {zh ? '复现实验' : 'Reproduce'}
              </button>
              <button className="secondary-button" disabled={busy} onClick={() => void selectReplay(false)}>
                {zh ? '基于此实验运行' : 'Run with changes'}
              </button>
            </div>
          )}

          <dl className="shared-experiment-metadata">
            <dt>{messages.comparison.env}</dt>
            <dd>{record.executionEnvironment?.toUpperCase() ?? messages.catalog.local}</dd>
            <dt>{labels.runCreated}</dt>
            <dd>{localRunTime(runCreatedAt)}</dd>
            <dt>{labels.workflowFile}</dt>
            <dd>{workflowPath || missing}</dd>
            {record.inputBaseCommit && (
              <>
                <dt>{zh ? '基准提交' : 'Base commit'}</dt>
                <dd>
                  <CommitReference commit={record.inputBaseCommit} copyLabel={copyLabel} />
                </dd>
              </>
            )}
            <dt>{record.inputBaseCommit ? messages.runDetail.inputSnapshot : labels.version}</dt>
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
            <dt>{labels.run}</dt>
            <dd>{runId}</dd>
          </dl>
        </aside>
      </div>
    </article>
  );
}
