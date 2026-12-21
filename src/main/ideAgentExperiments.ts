import type { RunEvidenceCollector } from '../executionBackend/runEvidence';
import { comparability, scoreDifference } from '../shared/experimentComparison';
import type { AgentExperimentComparison, AgentRequest } from '../shared/ideAgent';
import type { LocalExperiment } from '../shared/runEvidence';
import type { Workspace } from '../shared/workspace';
import type { AgentTool } from './ideAgentTurn';

export function scoreOf(record: LocalExperiment) {
  const score = record.scoreSnapshot;
  if (
    score?.config?.weights &&
    score.runId === record.runId &&
    score.runCreatedAt === record.runCreatedAt &&
    Number.isFinite(score.total)
  )
    return score;
}

export function controlScore(row: LocalExperiment) {
  const score = scoreOf(row);
  if (
    row.outcome === 'completed' &&
    row.state === 'ready' &&
    !row.sessionEnded &&
    !row.linkedSource &&
    !row.inputBaseCommit &&
    !row.executionEnvironment &&
    score &&
    !score.config.memberCount
  )
    return score;
}

function metric(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function summary(record: LocalExperiment) {
  const score = scoreOf(record);
  return {
    experiment_id: record.experimentId,
    created_at: new Date(record.runCreatedAt).toISOString(),
    outcome: ['completed', 'failed', 'cancelled'].includes(record.outcome ?? '') ? record.outcome! : 'unknown',
    snapshot_input: !!record.inputBaseCommit,
    score: metric(score?.total),
    duration_ms: metric(score?.durationMs),
    tokens: metric(score?.totalTokens),
  };
}

export function compare(left: LocalExperiment, right: LocalExperiment): AgentExperimentComparison {
  const a = scoreOf(left);
  const b = scoreOf(right);
  const environment = (row: LocalExperiment) =>
    (row.executionEnvironment ?? 'local') + '@' + (row.projectIdentity ?? row.workspaceRoot);
  const level = comparability(a, b, environment(left), environment(right));
  const reasons: AgentExperimentComparison['reasons'] = [];
  if (!a || !b) reasons.push('missing_score');
  else if (level === 'incompatible') reasons.push('different_or_unverified_scoring_rules');
  if (a?.config.memberCount || b?.config.memberCount) reasons.push('aggregate_score');
  if (!a?.inputHash || !b?.inputHash) reasons.push('missing_inputs');
  else if (a.inputHash !== b.inputHash) reasons.push('different_inputs');
  if (!a?.models?.length || !b?.models?.length) reasons.push('missing_models');
  else if (JSON.stringify([...a.models].sort()) !== JSON.stringify([...b.models].sort()))
    reasons.push('different_models');
  if (environment(left) !== environment(right)) reasons.push('different_environments');
  if ([left, right].some(row => row.outcome !== 'completed')) reasons.push('completion_not_confirmed');
  if ([left, right].some(row => row.inputBaseCommit)) reasons.push('snapshot_may_be_partial_run');
  if ([left, right].some(row => row.state !== 'ready')) reasons.push('incomplete_evidence');

  const dimensions = (record: LocalExperiment) => {
    const score = scoreOf(record);
    return Object.fromEntries(
      ['completion', 'trust', 'quality', 'efficiency', 'redundancy', 'autonomy'].map((name, index) => {
        const entry = score?.dimensions?.find(item => item.id === 'D' + (index + 1));
        return [name, entry?.status === 'scored' ? metric(entry.score) : null];
      }),
    );
  };
  const before = summary(left);
  const after = summary(right);
  const delta = (x: number | null, y: number | null) => (x === null || y === null ? null : y - x);
  return {
    comparability: level === 'direct' && reasons.length ? 'reference' : level,
    reasons,
    before: { ...before, dimensions: dimensions(left) },
    after: { ...after, dimensions: dimensions(right) },
    after_minus_before: {
      score: scoreDifference(a, b) ?? null,
      duration_ms: delta(before.duration_ms, after.duration_ms),
      tokens: delta(before.tokens, after.tokens),
    },
  };
}

export function experimentQueries(
  workspace: Workspace,
  request: Pick<AgentRequest, 'workflow' | 'english'>,
  evidence: Pick<RunEvidenceCollector, 'listExperiments'>,
): AgentTool[] {
  const { workflow, english } = request;
  if (workspace.kind !== 'local' || !workflow || !/\.ya?ml$/i.test(workflow)) return [];
  async function load(signal: AbortSignal) {
    const records = await evidence.listExperiments(workspace.root);
    signal.throwIfAborted();
    return records.filter(
      row =>
        row.workflowPath === workflow &&
        !row.linkedSource &&
        !row.sessionEnded &&
        /^[a-f0-9]{64}$/.test(row.experimentId) &&
        Number.isFinite(Date.parse(row.runCreatedAt)),
    );
  }
  return [
    {
      name: 'list_workflow_experiments',
      description:
        'List up to 10 latest local experiments for the active YAML, newest first. ' +
        'These are current scores, not frozen personal baselines. Use experiment_id, never run numbers.',
      effect: 'read',
      parameters: {},
      async execute(_, signal) {
        const rows = await load(signal);
        rows.sort(
          (a, b) =>
            Date.parse(b.runCreatedAt) - Date.parse(a.runCreatedAt) || a.experimentId.localeCompare(b.experimentId),
        );
        return JSON.stringify({
          experiments: rows.slice(0, 10).map(row => ({ ...summary(row), eligible_control: !!controlScore(row) })),
          has_more: rows.length > 10,
        });
      },
    },
    {
      name: 'compare_workflow_experiments',
      description:
        'Compare two distinct experiment IDs from list_workflow_experiments. Use older as before ' +
        'unless specified. Cite timestamps, deltas and reasons. Only direct comparisons support ranking. ' +
        'For reference or incompatible results explain limitations and suggest a controlled rerun. ' +
        'Never infer causality. For requested optimization inspect get_current_workflow before proposing a ' +
        'targeted propose_workflow_patch and describe how to verify it. Draft may differ from both runs.',
      effect: 'read',
      parameters: { before: { type: 'string' }, after: { type: 'string' } },
      async execute({ before, after }, signal) {
        const rows = await load(signal);
        const left = rows.find(row => row.experimentId === before);
        const right = rows.find(row => row.experimentId === after);
        if (!left || !right || left === right)
          return {
            state: 'failed',
            error: 'invalid',
            message: english
              ? 'Refresh experiments and choose two distinct records for this workflow.'
              : '请重新查询当前工作流的实验，并选择两条不同的记录。',
          };
        return compare(left, right);
      },
    },
  ];
}
