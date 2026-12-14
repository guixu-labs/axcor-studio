import type { ScoreSnapshot } from './workflowScore';

export function scoreSettings(snapshot: ScoreSnapshot) {
  const { config, review, reviewer } = snapshot;
  return {
    rules: [
      config.insightVersion,
      config.scorerVersion,
      config.ruleItemVersion,
      config.profile?.id,
      config.profile?.name,
      config.promptVersion,
      config.definitionsHash,
    ],
    weights: Object.entries(config.weights).sort(([a], [b]) => a.localeCompare(b)),
    review: [review, reviewer],
  };
}

export function scoreDifference(left?: ScoreSnapshot, right?: ScoreSnapshot) {
  if (!left || !right) return;
  const { config, review, reviewer } = left;
  if (
    !config.insightVersion ||
    !config.scorerVersion ||
    !config.definitionsHash ||
    config.ruleItemVersion == null ||
    !Object.keys(config.weights).length ||
    review === 'partial' ||
    (review === 'completed' && (!reviewer || !config.promptVersion))
  )
    return;
  if (JSON.stringify(scoreSettings(left)) !== JSON.stringify(scoreSettings(right))) return;
  return Math.round((right.total - left.total) * 100) / 100;
}
