import { useEffect, useId, useState } from 'react';
import type { Run } from '../../shared/protocol';
import type { EvidenceFileChange, EvidenceTest, RunEvidence } from '../../shared/runEvidence';
import type { Messages } from '../i18n';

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

function EvidenceChange({ change, labels }: { change: EvidenceFileChange; labels: Labels }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <li>
      <details onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary className="evidence-event">
          <span>{labels.fileChange[change.kind]}</span>
          <strong>{change.path}</strong>
        </summary>
        {expanded && (
          <>
            {change.modeChanged && <p>{labels.modeChanged}</p>}
            {change.diff && <pre className="evidence-payload">{change.diff}</pre>}
            {change.omitted && <p>{labels.omitted[change.omitted]}</p>}
            {!change.diff && !change.omitted && !change.modeChanged && <p>{labels.emptyDiff}</p>}
          </>
        )}
      </details>
    </li>
  );
}

function EvidenceReport({ evidence, labels }: { evidence: RunEvidence; labels: Labels }): JSX.Element {
  const [limit, setLimit] = useState(100);
  const { changes } = evidence;
  return (
    <>
      <dl className="evidence-event-metadata">
        <div>
          <dt>{labels.runId}</dt>
          <dd>{evidence.runId}</dd>
        </div>
        <div>
          <dt>{labels.runStarted}</dt>
          <dd>
            <time dateTime={evidence.runCreatedAt}>{evidence.runCreatedAt}</time>
          </dd>
        </div>
        <div>
          <dt>{labels.source}</dt>
          <dd>{evidence.workspaceRoot}</dd>
        </div>
        {evidence.outcome && (
          <div>
            <dt>{labels.result}</dt>
            <dd>{labels.outcome[evidence.outcome]}</dd>
          </div>
        )}
        {evidence.capturedAt && (
          <div>
            <dt>{labels.snapshotRange}</dt>
            <dd>
              <time dateTime={evidence.baselineAt}>{evidence.baselineAt}</time> →{' '}
              <time dateTime={evidence.capturedAt}>{evidence.capturedAt}</time>
            </dd>
          </div>
        )}
      </dl>
      {evidence.state === 'awaiting-end' && <p role="status">{labels.awaitingEnd}</p>}
      {evidence.state === 'collecting' && <p role="status">{labels.collecting}</p>}
      {evidence.state === 'incomplete' && (
        <p role="status">
          {labels.incomplete} {evidence.error}
        </p>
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
                  <EvidenceChange key={change.path} change={change} labels={labels} />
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
    </>
  );
}

export function useRunEvidence(run: Run, active = false): { report?: RunEvidence; error: string } {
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

  return { report: report?.runId === id && report.runCreatedAt === createdAt ? report : undefined, error };
}

export function EvidencePanel({
  report,
  error,
  messages,
}: {
  report?: RunEvidence;
  error: string;
  messages: Messages;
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
          {report && <EvidenceReport evidence={report} labels={labels} />}
        </div>
      </details>
    </section>
  );
}
