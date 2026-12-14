import type { EvidenceTest } from '../../shared/runEvidence';
import type { Messages } from '../i18n';

type Labels = Messages['evidence'];

export function acceptanceStatus(test: EvidenceTest, labels: Labels): string {
  return labels.testStatus[
    test.status === 'not-run' && test.reason === 'unconfigured' ? 'unconfigured' : test.status
  ];
}

export function EvidenceTests({ test, labels }: { test: EvidenceTest; labels: Labels }): JSX.Element {
  return (
    <div className="evidence-tests">
      <h3>
        {labels.tests} · {acceptanceStatus(test, labels)}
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
