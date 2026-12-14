import type { ScoreSnapshot } from '../../shared/workflowScore';
import type { Messages } from '../i18n';

export function scoreLabel(snapshot: ScoreSnapshot | undefined, messages: Messages) {
  if (!snapshot) return messages.catalog.scoreMissing;
  const copy = messages.workflowScore;
  return (snapshot.review === 'none' ? copy.rule : copy.total) + ' ' + snapshot.total;
}

export function ExperimentScore({ snapshot, messages }: { snapshot?: ScoreSnapshot; messages: Messages }) {
  if (!snapshot) return null;
  const copy = messages.workflowScore;
  const { config } = snapshot;
  return (
    <section aria-label={copy.snapshot} className="experiment-score">
      <strong>
        {copy.snapshot} · {scoreLabel(snapshot, messages)}
      </strong>
      <p>
        {copy.review} {copy[snapshot.review]} {snapshot.reviewer} ·{' '}
        <time dateTime={snapshot.scoredAt}>{snapshot.scoredAt}</time>
      </p>
      <p>
        {snapshot.dimensions
          .map(
            (item, index) =>
              copy.names[index] +
              ' ' +
              (item.score ?? (item.status === 'not-applicable' ? copy.notApplicable : copy.unavailable)),
          )
          .join(' · ')}
      </p>
      <details>
        <summary>{copy.settings}</summary>
        <p>
          Insight {config.insightVersion} · {config.scorerVersion} · {copy.rule}{' '}
          {config.ruleItemVersion ?? copy.unavailable} · {config.profile?.name ?? copy.defaultProfile}{' '}
          {config.profile?.id} {config.promptVersion}
        </p>
        <p>
          {copy.weights} ·{' '}
          {Object.entries(config.weights)
            .map(([id, value]) => id + ' ' + value)
            .join(' · ') || copy.unavailable}
        </p>
        {!!snapshot.models?.length && (
          <p>
            {messages.catalog.scoreModels} · {snapshot.models.join(' / ')}
          </p>
        )}
        {snapshot.inputHash && (
          <p>
            {messages.catalog.inputHash} · SHA-256 · {snapshot.inputHash}
          </p>
        )}
        <p>SHA-256 · {config.definitionsHash ?? copy.unavailable}</p>
        <p>
          {copy.resources} · {snapshot.totalTokens ?? copy.unavailable} Token ·{' '}
          {snapshot.durationMs ?? copy.unavailable} ms
        </p>
      </details>
    </section>
  );
}
