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

async function loadCatalog(id: string, refresh: boolean, reportError: (error: unknown) => void) {
  const entries: CatalogEntry[] = [];
  const unreadable: string[] = [];
  const local = await window.executionBackend.listLocalExperiments().catch(error => {
    reportError(error);
    return [];
  });
  for (const record of local) entries.push({ local: record });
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
  workspace,
  messages,
  open,
}: {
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
    if (workspace?.kind !== 'local') return;
    let current = true;
    setBusy(true);
    void loadCatalog(workspace.id, refresh > 0, error => {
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
  }, [workspace?.id, workspace?.kind, refresh, reportError]);
  if (workspace?.kind !== 'local')
    return <p className="sidebar-notice">{workspace ? labels.remote : messages.noWorkspace}</p>;
  return (
    <>
      <button
        type="button"
        className="secondary-button sidebar-button"
        disabled={busy}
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
              key:
                'local' in entry ? entry.local.experimentId : JSON.stringify([entry.remote, entry.record.report.id]),
              timestamp: Date.parse(record.runCreatedAt),
              workflow: record.workflowPath || labels.missing,
              source: 'local' in entry ? labels.privateSource : entry.remote,
              acceptance: record.test ? acceptanceStatus(record.test, messages.evidence) : labels.missing,
              evaluation: labels.unscored,
            };
          })}
        >
          {({ entry, name, tags }) => {
            const { runCreatedAt, test, sourceCommit, standaloneLogs } = metadata(entry);
            const local = 'local' in entry;
            const changes = local ? entry.local.changes : entry.record.changes;
            return (
              <button type="button" className="version-experiment-row" title={name} onClick={() => open(entry)}>
                <strong>{name}</strong>
                {tags.length > 0 && <small>#{tags.join(' #')}</small>}
                <small>
                  <time dateTime={runCreatedAt} title={runCreatedAt}>
                    {localRunTime(runCreatedAt)}
                  </time>
                </small>
                <small>
                  {labels.local} ·{' '}
                  {local ? labels.privateSource : messages.sharedExperiment.team + ' · ' + entry.remote}
                </small>
                <small className="experiment-row-status">
                  <span>
                    {messages.evidence.tests} · {test ? acceptanceStatus(test, messages.evidence) : labels.missing}
                  </span>
                  <code title={sourceCommit}>{sourceCommit?.slice(0, 8) || labels.missing}</code>
                </small>
                <small className="experiment-row-status">
                  <span>{labels.scoreMissing}</span>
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
  onCheckout,
}: {
  workspaceId: string;
  record: LocalExperiment;
  messages: Messages;
  onCheckout: (runId: string, createdAt: string) => Promise<void>;
  openRun?: () => void;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const copyLabel = messages.versionPage.copyCommit;
  const { experiment, workflowPath, sourceCommit, runId, runCreatedAt } = record;
  const { missing } = messages.catalog;
  return (
    <article className="version-detail experiment-report">
      <header className="version-detail-heading">
        <div>
          <span>
            {messages.catalog.personal} · {messages.catalog.scoreMissing}
          </span>
          <ExperimentNotes workspaceId={workspaceId} record={record} messages={messages} />
        </div>
        {openRun && (
          <button type="button" className="primary-button" onClick={openRun}>
            {messages.catalog.openRun}
          </button>
        )}
      </header>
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
