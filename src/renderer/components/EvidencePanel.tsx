import { useEffect, useId, useState } from 'react';
import type { Run } from '../../shared/protocol';
import type { EvidenceFileChange, LocalExperiment, RunEvidence } from '../../shared/runEvidence';
import { errorMessage, useReportError } from './WorkbenchErrorDialog';
import type { Messages } from '../i18n';
import { EvidenceChangeDialog } from './EvidenceChangeDialog';

import { localRunTime } from './ExperimentNotes';
import { scoreLabel } from './ExperimentScore';
import { ShareExperimentButton } from './SharedExperimentPanel';

function ExperimentActions({
  evidence,
  messages,
  onCheckout,
}: {
  evidence: RunEvidence;
  messages: Messages;
  onCheckout: (runId: string, createdAt: string, experimentId?: string) => Promise<void>;
}): JSX.Element | null {
  const labels = messages.evidence;
  const [pending, setPending] = useState(false);
  const reportError = useReportError();
  const experiment = evidence.experiment;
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
      <ShareExperimentButton
        source={evidence.experimentId ? { ...evidence, experimentId: evidence.experimentId } : undefined}
        experimentId={evidence.experimentId}
        runId={evidence.runId}
        createdAt={evidence.runCreatedAt}
        messages={messages}
      />
    </div>
  );
}

export function EvidenceReport({
  evidence,
  messages,
  onCheckout,
}: {
  evidence: RunEvidence;
  messages: Messages;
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
          {labels.manualDetails} {evidence.capturedAt && localRunTime(evidence.capturedAt)}
        </p>
      )}
      {!evidence.manual && evidence.capturedAt && (
        <dl className="evidence-event-metadata">
          <div>
            <dt>{labels.snapshotRange}</dt>
            <dd>
              <time dateTime={evidence.baselineAt}>{localRunTime(evidence.baselineAt)}</time> →{' '}
              <time dateTime={evidence.capturedAt}>{localRunTime(evidence.capturedAt)}</time>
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
      {onCheckout && <ExperimentActions evidence={evidence} messages={messages} onCheckout={onCheckout} />}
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
                      <span className="experiment-file-status" data-kind={change.kind}>
                        {labels.fileChange[change.kind]}
                      </span>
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
        const saved = await window.executionBackend.saveExperiment(id, createdAt);
        setReport(saved);
        return saved;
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
  onExperiment,
  report,
  messages,
  onRetry,
}: {
  onExperiment: (record: LocalExperiment, artifacts?: boolean) => void;
  report?: RunEvidence;
  messages: Messages;
  onRetry?: () => Promise<void>;
}): JSX.Element | null {
  const headingId = useId();
  const [pending, setPending] = useState(false);
  const reportError = useReportError();
  if (!report) return null;
  const labels = messages.evidence;
  const id = report.state === 'ready' && !report.retryable && report.experimentId;
  const saved = report.manual
    ? labels.manualSaved
    : report.experiment?.state === 'committed'
      ? labels.experimentSaved
      : report.experiment?.state === 'ready'
        ? labels.snapshotSaved
        : labels.manualSaved;
  return (
    <section className="evidence-panel" aria-labelledby={headingId}>
      {id ? (
        <div className="experiment-link">
          <strong id={headingId} role="status">
            {saved}
          </strong>
          {report.scoreSnapshot && <span>{scoreLabel(report.scoreSnapshot, messages)}</span>}
          {report.changes && (
            <button className="secondary-button" onClick={() => onExperiment({ ...report, experimentId: id }, true)}>
              {labels.title} · {report.changes.length}
            </button>
          )}
          <button className="secondary-button" onClick={() => onExperiment({ ...report, experimentId: id })}>
            {messages.comparison.open}
          </button>
        </div>
      ) : (
        <div className="evidence-heading" id={headingId}>
          {labels.title}
        </div>
      )}
      {!id && (
        <div className="evidence-scroll" tabIndex={0} aria-label={labels.details} role="region">
          <EvidenceReport evidence={{ ...report, changes: undefined }} messages={messages} />
          {report.retryable && onRetry && (
            <button
              type="button"
              className="secondary-button"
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
          )}
        </div>
      )}
    </section>
  );
}
