import { artifactKind } from '../workbench/artifacts';
import { ExperimentScore, scoreLabel } from './ExperimentScore';
import { ExperimentNotes, localRunTime } from './ExperimentNotes';
import { useEffect, useId, useRef, useState } from 'react';
import type {
  ExperimentSharePreview,
  SharedExperiment,
  ExperimentInsightOpenResult,
} from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { ExperimentInsight } from './ExperimentInsight';
import { conclusionText, experimentNotes } from './ExperimentNotes';
import type { LocalExperiment } from '../../shared/runEvidence';
import type { PublicNotes } from '../../shared/sharedExperiment';
import { useReportError } from './WorkbenchErrorDialog';

export function teamEnvironment(record: SharedExperiment, messages: Messages) {
  const kind = record.report.executionEnvironment;
  return kind === 'local'
    ? messages.catalog.local
    : kind === 'ssh'
      ? 'SSH'
      : kind === 'docker'
        ? 'Docker'
        : messages.catalog.missing;
}

export function scorePath(
  { path, status }: ExperimentInsightOpenResult,
  id: string,
  labels: Messages['experimentInsight'],
) {
  if (status === 'available' && path === '/run/' + encodeURIComponent(id) + '?tab=score') return path;
  if (status === 'not-uploaded') throw new Error(labels.absentScore);
  if (status === 'unauthorized') throw new Error(labels.deniedScore);
  throw new Error(labels.unavailableScore);
}

function SnapshotFile({
  path,
  onRead,
  messages,
}: {
  path: string;
  onRead: (path: string) => Promise<string | undefined>;
  messages: Messages;
}): JSX.Element {
  const reportError = useReportError();
  const [state, setState] = useState<{ text?: string }>();
  const [loading, setLoading] = useState(false);
  return (
    <details
      onToggle={event => {
        if (!event.currentTarget.open || loading || state) return;
        setLoading(true);
        void onRead(path)
          .then(
            text => setState({ text }),
            error => {
              reportError(errorMessage(error, messages));
            },
          )
          .finally(() => setLoading(false));
      }}
    >
      <summary>{path}</summary>
      {loading && <p role="status">{messages.sharedExperiment.loading}</p>}
      {state &&
        (state.text !== undefined ? (
          <pre className="evidence-payload">{state.text}</pre>
        ) : (
          <p>{messages.sharedExperiment.fileUnavailable}</p>
        ))}
    </details>
  );
}

export function CommitReference({ commit, copyLabel }: { commit: string; copyLabel: string }): JSX.Element {
  const reportError = useReportError();
  return (
    <button
      type="button"
      className="experiment-sha"
      title={commit}
      aria-label={copyLabel + ' ' + commit}
      onClick={() => void navigator.clipboard.writeText(commit).catch(reportError)}
    >
      <code>{commit.slice(0, 12)}</code>
      <span className="workspace-glyph" aria-hidden="true">
        {'\uebcc'}
      </span>
    </button>
  );
}

function ExperimentContents({
  tab = 0,
  record,
  messages,
  onRead,
}: {
  tab?: number;
  record: Pick<SharedExperiment, 'report' | 'changes' | 'snapshotLogs'>;
  messages: Messages;
  onRead?: (path: string) => Promise<string | undefined>;
}): JSX.Element {
  const { report, changes, snapshotLogs } = record;
  const zh = messages.experiments === '实验';
  const headings = zh
    ? ['业务产物', '源码与其他变更', '运行配置', '内部文件']
    : ['Deliverables', 'Source and other changes', 'Configuration', 'Internal files'];
  const labels = messages.sharedExperiment;
  const revision = (commit: string) =>
    onRead ? <CommitReference commit={commit} copyLabel={messages.versionPage.copyCommit} /> : <code>{commit}</code>;
  const fileRow = (path: string, canRead: boolean) =>
    onRead && canRead ? <SnapshotFile path={path} messages={messages} onRead={onRead} /> : path;
  return (
    <>
      {(tab === 0 || tab === 3) && (
        <dl className="shared-experiment-metadata">
          <dt>{labels.run}</dt>
          <dd>
            <code>{report.runId}</code>
          </dd>
          <dt>{labels.runCreated}</dt>
          <dd>
            <time dateTime={report.runCreatedAt} title={report.runCreatedAt}>
              {localRunTime(report.runCreatedAt)}
            </time>
          </dd>
          {(report.workflowPath || onRead) && (
            <>
              <dt>{labels.workflowFile}</dt>
              <dd>{report.workflowPath || messages.catalog.missing}</dd>
            </>
          )}
          <dt>{labels.version}</dt>
          <dd>{revision(report.sourceCommit)}</dd>
          <dt>{labels.snapshot}</dt>
          <dd>{revision(report.snapshotCommit)}</dd>
        </dl>
      )}
      {(tab === 0 || tab === 2) && (
        <>
          <h3>
            {messages.evidence.files} <small>{changes.length}</small>
          </h3>
          {changes.length ? (
            (['deliverable', 'source', 'config', 'internal'] as const).map((kind, i) => {
              const files = changes.filter(file => artifactKind(file, report.artifacts) === kind);
              return (
                files.length > 0 && (
                  <details key={kind} className="artifact-section" open={!onRead || i < 2}>
                    <summary>
                      {headings[i]} · {files.length}
                    </summary>
                    <ul className="experiment-files">
                      {files.map(({ path, kind }) => (
                        <li key={path}>
                          <span className="experiment-file-status" data-kind={kind}>
                            {messages.evidence.fileChange[kind]}
                          </span>
                          {fileRow(path, kind !== 'deleted')}
                        </li>
                      ))}
                    </ul>
                  </details>
                )
              );
            })
          ) : (
            <p>{labels.noChanges}</p>
          )}
        </>
      )}
      {(tab === 0 || tab === 4) && snapshotLogs.length > 0 && (
        <>
          <h3>{labels.snapshotLogs}</h3>
          <ul>
            {snapshotLogs.map(file => (
              <li key={file}>{fileRow(file, true)}</li>
            ))}
          </ul>
        </>
      )}
      {(tab === 0 || tab === 4) && report.standaloneLogs.length > 0 && (
        <>
          <h3>{labels.publishedLogs}</h3>
          {report.standaloneLogs.map(log => (
            <details key={log.path}>
              <summary>{log.path}</summary>
              <pre className="evidence-payload">{log.content}</pre>
            </details>
          ))}
        </>
      )}
    </>
  );
}

function errorMessage(error: unknown, messages: Messages): string {
  const detail = error instanceof Error ? error.message : String(error);
  const reason = detail.replace(/^Error invoking remote method '[^']+': Error: /, '');
  const labels = messages.sharedExperiment;
  if (reason.startsWith('AXCOR_EXPERIMENT_SOURCE_UNPUBLISHED: ')) return labels.sourceUnpublished;
  if (reason.startsWith('AXCOR_EXPERIMENT_CONFLICT: ')) return labels.shareConflict;
  if (reason.startsWith('AXCOR_EXPERIMENT_UNREADABLE: ')) return labels.shareUnreadable;
  for (const [code, message] of [
    ['AXCOR_EXPERIMENT_RETRY: ', labels.retryShare],
    ['AXCOR_EXPERIMENT_UNVERIFIED: ', labels.shareUnverified],
  ]) {
    if (reason.startsWith(code)) return message + '\n' + reason.slice(code.length);
  }
  return detail;
}

export function ShareExperimentButton({
  source,
  runId,
  createdAt,
  experimentId,
  messages,
}: {
  runId: string;
  createdAt: string;
  experimentId?: string;
  source?: LocalExperiment;
  messages: Messages;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [remoteNames, setRemoteNames] = useState<string[]>([]);
  const [remote, setRemote] = useState('');
  const [publicNotes, setNotes] = useState<PublicNotes>();
  const [preview, setPreview] = useState<ExperimentSharePreview>();
  const [logs, setLogs] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<'published' | 'already-shared'>();
  async function open(): Promise<void> {
    setPreview(undefined);
    setLogs([]);
    setResult(undefined);
    setError('');
    setPending(true);
    dialog.current?.showModal();
    try {
      const names = await window.executionBackend.listExperimentRemotes();
      setRemoteNames(names);
      setRemote(names.includes('origin') ? 'origin' : (names[0] ?? ''));
    } catch (error) {
      setError(errorMessage(error, messages));
    } finally {
      setPending(false);
    }
  }
  async function submit(): Promise<void> {
    setError('');
    setPending(true);
    try {
      if (preview) {
        setResult(
          await window.executionBackend.shareExperiment(
            runId,
            createdAt,
            remote,
            {
              fingerprint: preview.fingerprint,
              publicNotes,
              artifacts: source?.artifacts,
              logs,
            },
            experimentId,
          ),
        );
      } else {
        if (source) {
          const { name, tags, purpose, explanation, conclusion } = experimentNotes(
            source.projectIdentity ?? source.workspaceRoot,
            source,
          );
          setNotes({ name, tags, purpose, explanation, conclusion });
        }
        setPreview(await window.executionBackend.previewExperiment(runId, createdAt, remote, experimentId));
      }
    } catch (error) {
      setError(errorMessage(error, messages));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button type="button" className="secondary-button" onClick={() => void open()}>
        {labels.title}
      </button>
      <dialog
        className="workbench-dialog experiment-dialog shared-experiment-dialog"
        ref={dialog}
        aria-labelledby={heading}
        onCancel={event => {
          if (pending) event.preventDefault();
        }}
      >
        <h2 id={heading}>{labels.title}</h2>
        <form
          aria-busy={pending}
          onSubmit={event => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="shared-experiment-scroll">
            {remoteNames.length ? (
              <label className="run-config-field">
                <span>{labels.remote}</span>
                <select
                  className="run-config-input"
                  disabled={pending}
                  value={remote}
                  onChange={event => {
                    setRemote(event.target.value);
                    setPreview(undefined);
                    setLogs([]);
                    setResult(undefined);
                    setError('');
                  }}
                >
                  {remoteNames.map(name => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            ) : (
              !pending && !error && <p>{labels.noRemote}</p>
            )}
            {preview && (
              <>
                {publicNotes && (
                  <section className="share-notes">
                    <strong>{publicNotes.name}</strong>
                    <p>{publicNotes.purpose}</p>
                    <p>
                      {conclusionText(publicNotes.conclusion, messages)} {publicNotes.explanation}
                    </p>
                    <p>{publicNotes.tags.join(' · ')}</p>
                  </section>
                )}
                {source?.artifacts && <pre>{JSON.stringify(source.artifacts, null, 2)}</pre>}
                {preview.report.scoreSnapshot ? (
                  <ExperimentScore snapshot={preview.report.scoreSnapshot} messages={messages} />
                ) : (
                  <p>{messages.catalog.scoreMissing}</p>
                )}
                <ExperimentContents record={preview} messages={messages} />
              </>
            )}
            {preview && preview.optionalLogs.length > 0 && (
              <fieldset>
                <legend>{labels.optionalLogs}</legend>
                {preview.optionalLogs.map(log => (
                  <div key={log.path}>
                    <label>
                      <input
                        type="checkbox"
                        checked={logs.includes(log.path)}
                        disabled={pending || Boolean(result)}
                        onChange={event => {
                          setLogs(
                            event.target.checked ? [...logs, log.path] : logs.filter(file => file !== log.path),
                          );
                        }}
                      />
                      {log.path}
                    </label>
                    <details>
                      <summary>{messages.evidence.details}</summary>
                      <pre className="evidence-payload">{log.content}</pre>
                    </details>
                  </div>
                ))}
              </fieldset>
            )}
          </div>
          {error && (
            <p role="alert" className="shared-experiment-error" tabIndex={0}>
              {error}
            </p>
          )}
          {result && <p role="status">{result === 'published' ? labels.published : labels.alreadyShared}</p>}
          {result && <p>{messages.experimentInsight.shareHint}</p>}
          <div className="workbench-dialog-actions">
            <button
              className="secondary-button"
              type="button"
              disabled={pending}
              onClick={() => dialog.current?.close()}
            >
              {messages.done}
            </button>
            {!result && (
              <button className="primary-button" disabled={pending || !remote} type="submit">
                {pending ? (preview ? labels.sharing : labels.loading) : preview ? labels.confirm : labels.preview}
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}

export function sharedExperimentName(record: SharedExperiment): string {
  const { runId, workflowPath } = record.report;
  return /^[a-f0-9-]{12,}$/i.test(runId) && workflowPath ? (workflowPath.split('/').at(-1) ?? runId) : runId;
}

export function experimentTabTitle(record: SharedExperiment, messages: Messages): string {
  const id = record.report.runId;
  const shortId = /^[a-f0-9-]{12,}$/i.test(id) ? id.slice(0, 8) : id;
  return messages.sharedExperiment.experiment + ' · ' + shortId;
}

export function SharedExperimentsSection({
  workspace,
  remote,
  refresh,
  disabled,
  messages,
  openExperiment,
}: {
  workspace: Workspace;
  remote: string;
  refresh: object;
  disabled: boolean;
  messages: Messages;
  openExperiment: (record: SharedExperiment) => void;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const reportError = useReportError();
  const [result, setResult] = useState<{
    refresh: object;
    records: SharedExperiment[];
    unreadable: { id: string; reason: string }[];
  }>();
  const [selectedTip, setSelectedTip] = useState<string>();
  const selected = result?.records.find(record => record.tip === selectedTip);
  const refreshing = result?.refresh !== refresh;
  useEffect(() => {
    let current = true;
    void window.workbench.listSharedExperiments(workspace.id, remote).then(
      response => {
        if (current) setResult({ ...response, refresh });
      },
      error => {
        if (current) {
          setResult(previous => ({ records: [], unreadable: [], ...previous, refresh }));
          reportError(errorMessage(error, messages));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [workspace.id, remote, refresh, messages, reportError]);

  return (
    <section className="version-history" aria-label={labels.team}>
      <div className="version-checkout-options">
        {!result && (
          <p className="sidebar-notice" role="status">
            {labels.loading}
          </p>
        )}
        {result && !result.records.length && !result.unreadable.length && (
          <p className="sidebar-notice">{labels.noExperiments}</p>
        )}
        <ul className="sidebar-list">
          {result?.records.map(record => (
            <li key={record.tip}>
              <button
                type="button"
                className="version-experiment-row"
                aria-label={sharedExperimentName(record)}
                aria-pressed={selectedTip === record.tip}
                disabled={disabled || refreshing}
                onClick={() => setSelectedTip(record.tip)}
              >
                <strong>{sharedExperimentName(record)}</strong>
                <small>{localRunTime(record.report.runCreatedAt)}</small>
                <small className="experiment-row-status">
                  <span>{scoreLabel(record.report.scoreSnapshot, messages)}</span>
                  <code title={labels.version + ' · ' + record.report.sourceCommit}>
                    {record.report.sourceCommit.slice(0, 8)}
                  </code>
                </small>
              </button>
            </li>
          ))}
          {result?.unreadable.map(({ id, reason }) => (
            <li className="sidebar-notice" key={id}>
              {labels.unreadable} · {id.slice(0, 12)} · {reason}
            </li>
          ))}
        </ul>
      </div>
      {selected && (
        <div className="version-footer">
          <button
            type="button"
            className="secondary-button sidebar-button"
            disabled={disabled || refreshing}
            onClick={() => openExperiment(selected)}
          >
            {messages.versionPage.viewDetails}
          </button>
        </div>
      )}
    </section>
  );
}

export function SharedExperimentDetails({
  replay,
  workspaceId,
  remote,
  record,
  messages,
  checkout,
  openInsight,
  onUpdate,
}: {
  workspaceId: string;
  remote: string;
  record: SharedExperiment;
  messages: Messages;
  replay?: (original: boolean) => Promise<void>;
  checkout: (id: string, tip: string) => Promise<void>;
  openInsight: (path: string) => void;
  onUpdate: (record: SharedExperiment) => void;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const reportError = useReportError();
  const [pending, setPending] = useState(false);
  const [opening, setOpening] = useState(false);
  const insight = messages.experimentInsight;
  const current = useRef(record.tip);
  useEffect(() => {
    current.current = record.tip;
    return () => {
      current.current = '';
    };
  }, [record.tip]);
  const openScore = async () => {
    setOpening(true);
    try {
      const result = await window.executionBackend.openExperimentInsight(
        remote,
        record.report.id,
        record.tip,
        'score',
      );
      if (current.current !== record.tip) return;
      openInsight(scorePath(result, record.report.runId, insight));
    } catch (error) {
      if (current.current === record.tip) reportError(error);
    } finally {
      setOpening(false);
    }
  };
  const [tab, setTab] = useState(0);
  const zh = messages.experiments === '实验';
  const tabs = zh
    ? ['概览', '评分详情', '运行产物', '配置', '日志']
    : ['Overview', 'Scoring', 'Artifacts', 'Configuration', 'Logs'];
  const replayRun = async (original: boolean) => {
    setPending(true);
    try {
      await replay?.(original);
    } catch (error) {
      reportError(error);
    } finally {
      setPending(false);
    }
  };
  const checkoutSnapshot = async (): Promise<void> => {
    setPending(true);
    try {
      await checkout(record.report.id, record.tip);
    } catch (error) {
      reportError(errorMessage(error, messages));
    } finally {
      setPending(false);
    }
  };
  return (
    <article className="version-detail experiment-report">
      <header className="version-detail-heading">
        <div>
          <span>
            {remote} · {teamEnvironment(record, messages)}
          </span>
          <ExperimentNotes
            remote={remote}
            workspaceId={record.notesOwner ?? workspaceId}
            record={record.report}
            messages={messages}
          />
        </div>
        <button type="button" className="primary-button" disabled={pending} onClick={() => void checkoutSnapshot()}>
          {labels.checkout}
        </button>
      </header>
      <nav className="detail-sections">
        {tabs.map((title, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
            {title}
          </button>
        ))}
      </nav>
      {tab === 0 && (
        <div className="experiment-overview">
          <div>
            <span>{messages.workflowScore.execution}</span>
            <strong>{messages.runDetail.status[record.report.outcome]}</strong>
          </div>
          <div>
            <span>{messages.evidence.files}</span>
            <strong>{record.changes.length}</strong>
          </div>
          <ExperimentInsight
            key={record.report.id}
            record={record}
            remote={remote}
            messages={messages.experimentInsight}
            onOpen={openInsight}
            onUpdate={onUpdate}
          />
        </div>
      )}
      {tab === 0 && replay && (
        <div className="experiment-replay">
          <button className="secondary-button" disabled={pending} onClick={() => void replayRun(true)}>
            {zh ? '复现实验' : 'Reproduce'}
          </button>
          <button className="secondary-button" disabled={pending} onClick={() => void replayRun(false)}>
            {zh ? '基于此实验运行' : 'Run with changes'}
          </button>
        </div>
      )}
      {(tab === 0 || tab === 1) && (
        <>
          {!record.report.scoreSnapshot && <p>{messages.catalog.scoreMissing}</p>}
          <ExperimentScore compact={tab === 0} snapshot={record.report.scoreSnapshot} messages={messages} />
          {record.report.scoreSnapshot && (
            <>
              {tab === 1 && <p>{insight.traceHint}</p>}
              <button type="button" className="secondary-button" disabled={opening} onClick={() => void openScore()}>
                {opening ? messages.sharedExperiment.loading : insight.openScore}
              </button>
            </>
          )}
        </>
      )}
      {tab === 4 && !record.snapshotLogs.length && !record.report.standaloneLogs.length && (
        <p>{messages.catalog.missing}</p>
      )}
      <ExperimentContents
        tab={tab}
        key={record.tip}
        record={record}
        messages={messages}
        onRead={file =>
          window.workbench.readSharedExperimentFile(workspaceId, remote, record.report.id, record.tip, file)
        }
      />
    </article>
  );
}
