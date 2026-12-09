import { useEffect, useId, useRef, useState } from 'react';
import type { Run } from '../../shared/protocol';
import type { EvidenceFileChange, EvidenceTest, RunEvidence } from '../../shared/runEvidence';
import type { Messages } from '../i18n';
import { EvidenceChangeDialog } from './EvidenceChangeDialog';

type Labels = Messages['evidence'];

function EvidenceTests({ test, labels }: { test: EvidenceTest; labels: Labels }): JSX.Element {
  return (
    <div className="evidence-tests">
      <h3>
        {labels.tests} · {labels.testStatus[test.status]}
      </h3>
      {test.status === 'not-run' ? (
        <p>
          {labels.testReason[test.reason]} {test.detail}
        </p>
      ) : (
        <>
          <p>
            <code>{test.command}</code>
          </p>
          {test.exitCode !== null && (
            <p>
              {labels.exitCode} {test.exitCode}
            </p>
          )}
          {test.signal && (
            <p>
              {labels.signal} {test.signal}
            </p>
          )}
          {test.timedOut && <p>{labels.timedOut}</p>}
          {test.output && <pre className="evidence-payload">{test.output}</pre>}
          {test.truncated && <p>{labels.truncated}</p>}
        </>
      )}
    </div>
  );
}

function ExperimentCommit({
  evidence,
  messages,
  onCommit,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onCommit: (message: string) => Promise<void>;
}): JSX.Element | null {
  const labels = messages.evidence;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [message, setMessage] = useState(() => labels.experimentDefaultMessage + ' ' + evidence.runId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const experiment = evidence.experiment;
  if (experiment?.state === 'committed') {
    return (
      <div className="experiment-summary" role="status">
        <strong>{labels.experimentSaved}</strong>
        <code>{experiment.branch}</code>
        <code title={experiment.commit}>{experiment.commit.slice(0, 12)}</code>
      </div>
    );
  }
  if (experiment?.state === 'unavailable') {
    return (
      <p>
        {labels.experimentUnavailable} {experiment.error}
      </p>
    );
  }
  if (experiment?.state !== 'ready') return null;
  return (
    <div className="experiment-summary">
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          setError('');
          dialog.current?.showModal();
        }}
      >
        {labels.commitExperiment}
      </button>
      <dialog
        className="workbench-dialog experiment-dialog"
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={event => {
          if (pending) event.preventDefault();
        }}
      >
        <h2 id={titleId}>{labels.commitExperiment}</h2>
        <p>{labels.experimentScope}</p>
        <form
          aria-busy={pending}
          onSubmit={event => {
            event.preventDefault();
            if (pending || !message.trim()) return;
            setPending(true);
            setError('');
            void onCommit(message)
              .then(
                () => dialog.current?.close(),
                reason => setError(reason instanceof Error ? reason.message : String(reason)),
              )
              .finally(() => setPending(false));
          }}
        >
          <label className="run-config-field">
            <span>{labels.experimentMessage}</span>
            <textarea
              className="run-config-input"
              rows={2}
              value={message}
              disabled={pending}
              onChange={event => setMessage(event.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="workbench-dialog-actions">
            <button
              className="secondary-button"
              type="button"
              disabled={pending}
              onClick={() => dialog.current?.close()}
            >
              {messages.cancel}
            </button>
            <button className="primary-button" type="submit" disabled={pending || !message.trim()}>
              {pending ? labels.experimentSaving : labels.commitExperiment}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

function EvidenceReport({
  evidence,
  messages,
  onCommit,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onCommit: (message: string) => Promise<void>;
}): JSX.Element {
  const labels = messages.evidence;
  const [limit, setLimit] = useState(100);
  const [selectedChange, setSelectedChange] = useState<EvidenceFileChange>();
  const { changes } = evidence;
  return (
    <>
      {evidence.capturedAt && (
        <dl className="evidence-event-metadata">
          <div>
            <dt>{labels.snapshotRange}</dt>
            <dd>
              <time dateTime={evidence.baselineAt}>{evidence.baselineAt}</time> →{' '}
              <time dateTime={evidence.capturedAt}>{evidence.capturedAt}</time>
            </dd>
          </div>
        </dl>
      )}
      {evidence.state === 'awaiting-end' && <p role="status">{labels.awaitingEnd}</p>}
      {evidence.state === 'collecting' && <p role="status">{labels.collecting}</p>}
      {evidence.state === 'incomplete' && (
        <p role="status">
          {labels.incomplete} {evidence.error}
        </p>
      )}
      <ExperimentCommit evidence={evidence} messages={messages} onCommit={onCommit} />
      {evidence.test && <EvidenceTests test={evidence.test} labels={labels} />}
      {changes && (
        <div>
          <h3>
            {labels.files} · {changes.length}
          </h3>
          {changes.length ? (
            <>
              <p>
                {(['added', 'modified', 'deleted'] as const)
                  .map(kind => `${labels.fileChange[kind]} ${changes.filter(change => change.kind === kind).length}`)
                  .join(' · ')}
              </p>
              <ul className="evidence-events">
                {changes.slice(0, limit).map(change => (
                  <li key={change.path}>
                    <button
                      type="button"
                      className="evidence-event"
                      aria-haspopup="dialog"
                      onClick={() => setSelectedChange(change)}
                    >
                      <span>{labels.fileChange[change.kind]}</span>
                      <strong>{change.path}</strong>
                      <span className="evidence-event-open">{labels.viewChange}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {changes.length > limit && (
                <button
                  className="secondary-button evidence-more"
                  type="button"
                  onClick={() => setLimit(limit + 100)}
                >
                  {labels.moreFiles}
                </button>
              )}
            </>
          ) : (
            <p>{labels.noChanges}</p>
          )}
        </div>
      )}
      {selectedChange && (
        <EvidenceChangeDialog change={selectedChange} labels={labels} onClose={() => setSelectedChange(undefined)} />
      )}
    </>
  );
}

export function useRunEvidence(run: Run, active = false) {
  const [report, setReport] = useState<RunEvidence>();
  const [error, setError] = useState('');
  const { id, createdAt } = run;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh(): Promise<void> {
      try {
        const evidence = await window.executionBackend.getRunEvidence(id, createdAt);
        if (cancelled) return;
        setError('');
        setReport(evidence);
        if (evidence?.state === 'collecting' || evidence?.state === 'awaiting-end') {
          timer = setTimeout(() => void refresh(), 1000);
        }
      } catch (error) {
        if (cancelled) return;
        setError(error instanceof Error ? error.message : String(error));
        timer = setTimeout(() => void refresh(), 3000);
      }
    }
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, createdAt, active]);

  return {
    report: report?.runId === id && report.runCreatedAt === createdAt ? report : undefined,
    error,
    commitExperiment: async (message: string): Promise<void> => {
      setReport(await window.executionBackend.commitExperiment(id, createdAt, message));
    },
  };
}

export function EvidencePanel({
  report,
  error,
  messages,
  onCommit,
}: {
  report?: RunEvidence;
  error: string;
  messages: Messages;
  onCommit: (message: string) => Promise<void>;
}): JSX.Element | null {
  const headingId = useId();
  if (!report && !error) return null;
  const labels = messages.evidence;
  return (
    <section className="evidence-panel" aria-labelledby={headingId}>
      <details open>
        <summary className="evidence-heading" id={headingId}>
          {labels.title}
        </summary>
        <div className="evidence-scroll" tabIndex={0} aria-label={labels.details} role="region">
          {error && (
            <p role="status">
              {labels.incomplete} {error}
            </p>
          )}
          {report && <EvidenceReport evidence={report} messages={messages} onCommit={onCommit} />}
        </div>
      </details>
    </section>
  );
}
