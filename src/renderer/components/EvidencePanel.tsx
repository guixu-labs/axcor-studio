import { useEffect, useId, useState } from 'react';
import type { Run } from '../../shared/protocol';
import type { EvidenceFileChange, RunEvidence } from '../../shared/runEvidence';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';
import type { Messages } from '../i18n';
import { EvidenceChangeDialog } from './EvidenceChangeDialog';

import { EvidenceTests } from './EvidenceTests';
import { ShareExperimentButton } from './SharedExperimentPanel';

function ExperimentActions({
  evidence,
  messages,
  onRetry,
  onCheckout,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onRetry?: () => Promise<void>;
  onCheckout: (runId: string, createdAt: string, experimentId?: string) => Promise<void>;
}): JSX.Element | null {
  const labels = messages.evidence;
  const [pending, setPending] = useState(false);
  const reportError = useReportError();
  const experiment = evidence.experiment;
  if (evidence.retryable && onRetry) {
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
  if (evidence.manual) return null;
  if (experiment?.state === 'unavailable') {
    return (
      <p>
        {labels.experimentUnavailable} {experiment.error}
      </p>
    );
  }
  if (experiment?.state !== 'ready' && experiment?.state !== 'committed') return null;
  const committed = experiment.state === 'committed';
  const revision = committed ? experiment.commit : evidence.snapshotTree;
  return (
    <div className="experiment-summary">
      <strong role="status">{committed ? labels.experimentSaved : labels.snapshotSaved}</strong>
      {committed && <code>{experiment.branch}</code>}
      {revision && <code title={revision}>{revision.slice(0, 12)}</code>}
      <button
        type="button"
        className="secondary-button"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void onCheckout(evidence.runId, evidence.runCreatedAt, evidence.experimentId)
            .catch(reportError)
            .finally(() => setPending(false));
        }}
      >
        {messages.sharedExperiment.checkout}
      </button>
      {!evidence.executionEnvironment && (
        <ShareExperimentButton
          experimentId={evidence.experimentId}
          runId={evidence.runId}
          createdAt={evidence.runCreatedAt}
          messages={messages}
        />
      )}
    </div>
  );
}

export function EvidenceReport({
  evidence,
  messages,
  onRetry,
  onCheckout,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onRetry?: () => Promise<void>;
  onCheckout?: (runId: string, createdAt: string, experimentId?: string) => Promise<void>;
}): JSX.Element {
  const labels = messages.evidence;
  const [limit, setLimit] = useState(100);
  const [selectedChange, setSelectedChange] = useState<EvidenceFileChange>();
  const { changes } = evidence;
  return (
    <>
      {evidence.manual && <strong role="status">{labels.manualSaved}</strong>}
      {evidence.manual && (
        <p>
          {labels.manualDetails} {evidence.capturedAt}
        </p>
      )}
      {!evidence.manual && evidence.capturedAt && (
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
      {onCheckout && (
        <ExperimentActions evidence={evidence} messages={messages} onRetry={onRetry} onCheckout={onCheckout} />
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
  };
}

export function EvidencePanel({
  report,
  messages,
  onRetry,
  onCheckout,
}: {
  report?: RunEvidence;
  messages: Messages;
  onRetry?: () => Promise<void>;
  onCheckout: (runId: string, createdAt: string, experimentId?: string) => Promise<void>;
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
          <EvidenceReport evidence={report} messages={messages} onRetry={onRetry} onCheckout={onCheckout} />
        </div>
      </details>
    </section>
  );
}
