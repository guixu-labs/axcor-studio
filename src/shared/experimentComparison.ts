import type { ScoreSnapshot, WorkflowScore } from './workflowScore';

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
      config.memberCount,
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
    (config.ruleItemVersion == null && !config.memberCount) ||
    !Object.keys(config.weights).length ||
    review === 'partial' ||
    (review === 'completed' && (!reviewer || !config.promptVersion))
  )
    return;
  if (JSON.stringify(scoreSettings(left)) !== JSON.stringify(scoreSettings(right))) return;
  return Math.round((right.total - left.total) * 100) / 100;
}

export function comparability(
  left?: ScoreSnapshot,
  right?: ScoreSnapshot,
  leftEnvironment?: string,
  rightEnvironment?: string,
) {
  if (scoreDifference(left, right) === undefined) return 'incompatible';
  if (
    left?.config.memberCount ||
    !leftEnvironment ||
    leftEnvironment !== rightEnvironment ||
    !left?.inputHash ||
    left.inputHash !== right?.inputHash ||
    !left.models?.length ||
    !right.models?.length ||
    JSON.stringify([...left.models].sort()) !== JSON.stringify([...right.models].sort())
  )
    return 'reference';
  return 'direct';
}

// Insight v3 normalizes weights before applying coverage. Exported weights are rounded.
export function explainScore(snapshot: ScoreSnapshot | WorkflowScore) {
  const { config, dimensions, coverage, vetoed, total } = snapshot;
  if (
    total === null ||
    config.scorerVersion !== 'v3.0' ||
    vetoed !== false ||
    coverage == null ||
    !(coverage >= 0 && coverage <= 1)
  )
    return;
  const points = new Map<string, number>();
  let weighted = 0,
    sum = 0;
  for (const [id, weight] of Object.entries(config.weights)) {
    const item = dimensions.find(d => d.id === id);
    if (!item || item.status !== 'scored' || item.score == null || !Number.isFinite(weight) || weight < 0) return;
    const raw = item.score * weight;
    sum += weight;
    weighted += raw;
    points.set(id, Number((raw * coverage).toFixed(2)));
  }
  if (
    !points.size ||
    Math.abs(1 - sum) > points.size * 0.005001 ||
    Math.abs(weighted * coverage - total) > 0.51 + points.size * 0.5 * coverage
  )
    return;
  return { weighted: Number(weighted.toFixed(2)), points };
}
