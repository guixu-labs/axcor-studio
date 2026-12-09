import { useEffect, useId, useRef, useState } from 'react';
import type { ExperimentSharePreview, SharedExperiment } from '../../shared/sharedExperiment';
import type { Workspace } from '../../shared/workspace';
import type { Messages } from '../i18n';
import { ExperimentInsight } from './ExperimentInsight';
import { EvidenceTests } from './EvidenceTests';
import { SidebarSection } from './SidebarFrame';

function SnapshotFile({
  path,
  onRead,
  messages,
}: {
  path: string;
  onRead: (path: string) => Promise<string | undefined>;
  messages: Messages;
}): JSX.Element {
  const [state, setState] = useState<{ text?: string; error?: string }>();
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
              setState({ error: errorMessage(error, messages) });
            },
          )
          .finally(() => setLoading(false));
      }}
    >
      <summary>{path}</summary>
      {loading && <p role="status">{messages.sharedExperiment.loading}</p>}
      {state?.error && <p role="alert">{state.error}</p>}
      {state &&
        !state.error &&
        (state.text !== undefined ? (
          <pre className="evidence-payload">{state.text}</pre>
        ) : (
          <p>{messages.sharedExperiment.fileUnavailable}</p>
        ))}
    </details>
  );
}

function ExperimentContents({
  record,
  messages,
  onRead,
}: {
  record: Pick<SharedExperiment, 'report' | 'changes' | 'snapshotLogs'>;
  messages: Messages;
  onRead?: (path: string) => Promise<string | undefined>;
}): JSX.Element {
  const { report, changes, snapshotLogs } = record;
  const labels = messages.sharedExperiment;
  const fileRow = (path: string, canRead: boolean) =>
    onRead && canRead ? <SnapshotFile path={path} messages={messages} onRead={onRead} /> : path;
  return (
    <>
      <dl className="shared-experiment-metadata">
        <dt>{labels.run}</dt>
        <dd>
          {report.runId} · <time dateTime={report.runCreatedAt}>{report.runCreatedAt}</time>
        </dd>
        <dt>{labels.version}</dt>
        <dd>
          {report.workflowPath && <div>{report.workflowPath}</div>}
          <code>{report.sourceCommit}</code>
        </dd>
        <dt>{labels.snapshot}</dt>
        <dd>
          <code>{report.snapshotCommit}</code>
        </dd>
      </dl>
      <EvidenceTests test={report.test} labels={messages.evidence} />
      <h3>{messages.evidence.files}</h3>
      {changes.length ? (
        <ul>
          {changes.map(({ path, kind }) => (
            <li key={path}>
              {messages.evidence.fileChange[kind]} · {fileRow(path, kind !== 'deleted')}
            </li>
          ))}
        </ul>
      ) : (
        <p>{labels.noChanges}</p>
      )}
      {snapshotLogs.length > 0 && (
        <>
          <h3>{labels.snapshotLogs}</h3>
          <ul>
            {snapshotLogs.map(file => (
              <li key={file}>{fileRow(file, true)}</li>
            ))}
          </ul>
        </>
      )}
      {report.standaloneLogs.length > 0 && (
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
  runId,
  createdAt,
  messages,
}: {
  runId: string;
  createdAt: string;
  messages: Messages;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [remoteNames, setRemoteNames] = useState<string[]>([]);
  const [remote, setRemote] = useState('');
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
          await window.executionBackend.shareExperiment(runId, createdAt, remote, {
            fingerprint: preview.fingerprint,
            logs,
          }),
        );
      } else {
        setPreview(await window.executionBackend.previewExperiment(runId, createdAt, remote));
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
            {preview && <ExperimentContents record={preview} messages={messages} />}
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

export function SharedExperimentsSection({
  workspace,
  remote,
  refresh,
  disabled,
  messages,
  checkout,
  openInsight,
}: {
  workspace: Workspace;
  remote: string;
  refresh: object;
  disabled: boolean;
  messages: Messages;
  checkout: (name: string, tip: string) => Promise<void>;
  openInsight: (path: string) => void;
}): JSX.Element {
  const labels = messages.sharedExperiment;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [records, setRecords] = useState<SharedExperiment[]>([]);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [selected, setSelected] = useState<SharedExperiment>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let current = true;
    setError('');
    void window.workbench
      .listSharedExperiments(workspace.id, remote)
      .then(result => {
        if (current) {
          setRecords(result.records);
          setUnreadable(result.unreadable);
          setSelected(record => result.records.find(item => item.report.id === record?.report.id) ?? record);
        }
      })
      .catch(error => {
        if (current) setError(errorMessage(error, messages));
      });
    return () => {
      current = false;
    };
  }, [workspace.id, remote, refresh, messages]);
  return (
    <SidebarSection title={labels.team}>
      {!records.length && <p className="sidebar-notice">{labels.noExperiments}</p>}
      <ul className="sidebar-list">
        {records.map(record => (
          <li key={record.report.id}>
            <button
              type="button"
              className="secondary-button sidebar-button"
              disabled={disabled}
              onClick={() => {
                setSelected(record);
                setError('');
                dialog.current?.showModal();
              }}
            >
              {record.report.runId}
            </button>
          </li>
        ))}
        {unreadable.map(id => (
          <li className="sidebar-notice" key={id}>
            {labels.unreadable} · {id.slice(0, 12)}
          </li>
        ))}
      </ul>
      {error && !selected && (
        <p className="sidebar-notice sidebar-error" role="alert">
          {error}
        </p>
      )}
      <dialog
        className="workbench-dialog experiment-dialog shared-experiment-dialog"
        ref={dialog}
        aria-labelledby={heading}
        onClose={() => setSelected(undefined)}
        onCancel={event => {
          if (pending) event.preventDefault();
        }}
      >
        <h2 id={heading}>{labels.title}</h2>
        {selected && (
          <div className="shared-experiment-scroll">
            <ExperimentInsight
              key={selected.report.id}
              record={selected}
              remote={remote}
              messages={messages.experimentInsight}
              onOpen={path => {
                dialog.current?.close();
                openInsight(path);
              }}
              onUpdate={record => {
                setRecords(items => items.map(item => (item.report.id === record.report.id ? record : item)));
                setSelected(current => (current?.report.id === record.report.id ? record : current));
              }}
            />
            <ExperimentContents
              key={selected.tip}
              record={selected}
              messages={messages}
              onRead={file =>
                window.workbench.readSharedExperimentFile(
                  workspace.id,
                  remote,
                  selected.report.id,
                  selected.tip,
                  file,
                )
              }
            />
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="workbench-dialog-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={pending}
            onClick={() => dialog.current?.close()}
          >
            {messages.done}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!selected || pending}
            onClick={() => {
              if (!selected) return;
              setPending(true);
              setError('');
              void checkout(selected.report.id, selected.tip)
                .then(() => dialog.current?.close())
                .catch(error => setError(errorMessage(error, messages)))
                .finally(() => setPending(false));
            }}
          >
            {labels.checkout}
          </button>
        </div>
      </dialog>
    </SidebarSection>
  );
}
