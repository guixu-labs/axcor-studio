import { useEffect, useId, useRef, useState } from 'react';
import type { Run } from '../../shared/protocol';
import type { EvidenceFileChange, RunEvidence } from '../../shared/runEvidence';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';
import type { Messages } from '../i18n';
import { EvidenceChangeDialog } from './EvidenceChangeDialog';

import { EvidenceTests } from './EvidenceTests';
import { ShareExperimentButton } from './SharedExperimentPanel';

function ExperimentCommit({
  evidence,
  messages,
  onRetry,
  onCommit,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onRetry: () => Promise<void>;
  onCommit: (message: string) => Promise<void>;
}): JSX.Element | null {
  const labels = messages.evidence;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [message, setMessage] = useState(() => labels.experimentDefaultMessage + ' ' + evidence.runId);
  const [pending, setPending] = useState(false);
  const reportError = useReportError();
  const experiment = evidence.experiment;
  if (experiment?.state === 'committed') {
    return (
      <div className="experiment-summary">
        <strong role="status">{labels.experimentSaved}</strong>
        <code>{experiment.branch}</code>
        <code title={experiment.commit}>{experiment.commit.slice(0, 12)}</code>
        {!evidence.executionEnvironment && (
          <ShareExperimentButton
            key={experiment.commit}
            runId={evidence.runId}
            createdAt={evidence.runCreatedAt}
            messages={messages}
          />
        )}
      </div>
    );
  }
  if (evidence.retryable) {
    return (
      <button
        className="secondary-button"
        type="button"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void onRetry()
            .catch(reportError)
            .finally(() => setPending(false));
        }}
      >
        {pending ? labels.experimentSaving : labels.retrySave}
      </button>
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
      <strong role="status">{labels.snapshotSaved}</strong>
      {evidence.snapshotTree && <code title={evidence.snapshotTree}>{evidence.snapshotTree.slice(0, 12)}</code>}
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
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
            void onCommit(message)
              .then(() => dialog.current?.close(), reportError)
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

export function EvidenceReport({
  evidence,
  messages,
  onRetry,
  onCommit,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onRetry?: () => Promise<void>;
  onCommit?: (message: string) => Promise<void>;
}): JSX.Element {
  const labels = messages.evidence;
  const [limit, setLimit] = useState(100);
  const [selectedChange, setSelectedChange] = useState<EvidenceFileChange>();
  const { changes } = evidence;
  return (
    <>
      {evidence.manual && <strong role="status">{labels.manualSaved}</strong>}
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
      {onCommit && onRetry && (
        <ExperimentCommit evidence={evidence} messages={messages} onRetry={onRetry} onCommit={onCommit} />
      )}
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
  const reportError = useReportError();
  const { id, createdAt } = run;
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLoaded(false);
    if (!active) return;
    let cancelled = false;
    let lastReadError: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh(): Promise<void> {
      try {
        const evidence = await window.executionBackend.getRunEvidence(id, createdAt);
        if (cancelled) return;
        lastReadError = undefined;
        setReport(evidence);
        setLoaded(true);
        if (
          evidence?.state === 'incomplete' &&
          evidence.error &&
          (evidence.retryable || evidence.executionEnvironment)
        )
          reportError(evidence.error);
        if (evidence?.state === 'collecting' || evidence?.state === 'awaiting-end') {
          timer = setTimeout(() => void refresh(), 1000);
        }
      } catch (error) {
        if (cancelled) return;
        const message = errorMessage(error);
        if (message !== lastReadError) reportError(message);
        lastReadError = message;
        timer = setTimeout(() => void refresh(), 3000);
      }
    }
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, createdAt, active, reportError]);

  return {
    report: report?.runId === id && report.runCreatedAt === createdAt ? report : undefined,
    canSave: loaded && !report,
    saving,
    saveExperiment: async () => {
      setSaving(true);
      try {
        setReport(await window.executionBackend.saveExperiment(id, createdAt));
      } catch (error) {
        reportError(error);
      } finally {
        setSaving(false);
      }
    },
    retryExperiment: async () => {
      const updated = await window.executionBackend.retryExperiment(id, createdAt);
      setReport(updated);
      if (updated.retryable && updated.error) reportError(updated.error);
    },
    commitExperiment: async (message: string): Promise<void> => {
      setReport(await window.executionBackend.commitExperiment(id, createdAt, message));
    },
  };
}

export function EvidencePanel({
  report,
  messages,
  onRetry,
  onCommit,
}: {
  report?: RunEvidence;
  messages: Messages;
  onRetry: () => Promise<void>;
  onCommit: (message: string) => Promise<void>;
}): JSX.Element | null {
  const headingId = useId();
  if (!report) return null;
  const labels = messages.evidence;
  return (
    <section className="evidence-panel" aria-labelledby={headingId}>
      <details open>
        <summary className="evidence-heading" id={headingId}>
          {labels.title}
        </summary>
        <div className="evidence-scroll" tabIndex={0} aria-label={labels.details} role="region">
          <EvidenceReport evidence={report} messages={messages} onRetry={onRetry} onCommit={onCommit} />
        </div>
      </details>
    </section>
  );
}
