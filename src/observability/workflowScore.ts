import { createHash } from 'node:crypto';
import type { BackendRun } from '../executionBackend/api';
import type { ScoreSnapshot, WorkflowScore } from '../shared/workflowScore';

interface ExportFile {
  schema: string;
  version: number;
  run: { runId: string; kind: string; sessionCount: number };
  source: { insightVersion: string; scorerVersion: string; scorecardSchema: string };
  dimensions: unknown[];
  scorecardError?: string;
  scorecard: {
    schemaVersion: string;
    subject: { kind: string; id: string };
    computedAt: string;
    status: string;
    framework: {
      coverage?: number;
      veto?: { triggered: boolean } | null;
      totalScore: number | null;
      weightsUsed: Record<string, number>;
      profile?: { id: string; name: string } | null;
    };
    dimensions: {
      dimensionId: string;
      status: string;
      score?: number | null;
      verdict?: string;
      disclose?: string;
      items: { note?: string }[];
    }[];
    context?: { totalTokens: number; models?: string[] };
    meta: {
      sessionCount: number;
      scorerVersion: string;
      ruleItemVersion?: number;
      llmReview?: { promptVersion: string };
    };
    review?: { outcome?: 'partial' | 'completed'; reviewer: string; tool?: string };
    outdated?: string | null;
  };
}
function percent(value: number | null) {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Insight 评分超出范围');
  return Math.round(value * 10000) / 100;
}

export function parseWorkflowScore(data: unknown, runId: string, count: number): WorkflowScore {
  const file = data as ExportFile;
  if (
    file?.schema !== 'insight-score-export@2' ||
    file.version !== 2 ||
    file.run?.kind !== 'workflow' ||
    file.run.runId !== runId
  )
    throw new Error('Insight 评分导出版本或运行身份不匹配');
  const card = file.scorecard;
  if (!card) throw new Error('Insight 未生成评分卡 · ' + (file.scorecardError || 'unknown'));
  if (
    card.schemaVersion !== 'workflow-scorecard@3' ||
    file.source?.scorecardSchema !== card.schemaVersion ||
    card.subject?.kind !== 'run' ||
    card.subject.id !== runId ||
    !count ||
    file.run.sessionCount !== count ||
    card.meta?.sessionCount !== count ||
    card.status !== 'completed' ||
    !Number.isFinite(Date.parse(card.computedAt)) ||
    !card.framework?.weightsUsed ||
    typeof card.framework.weightsUsed !== 'object' ||
    Array.isArray(card.framework.weightsUsed) ||
    Object.values(card.framework.weightsUsed).some(value => !Number.isFinite(value) || value < 0) ||
    typeof file.source.insightVersion !== 'string' ||
    typeof card.meta.scorerVersion !== 'string' ||
    file.source.scorerVersion !== card.meta.scorerVersion ||
    !Array.isArray(file.dimensions) ||
    !Array.isArray(card.dimensions) ||
    !card.dimensions.length ||
    (card.review?.outcome && !['partial', 'completed'].includes(card.review.outcome))
  )
    throw new Error('Insight 评分卡不完整或与运行不匹配');
  return {
    runId,
    computedAt: card.computedAt,
    total: percent(card.framework.totalScore),
    coverage:
      typeof card.framework.coverage === 'number' && card.framework.coverage >= 0 && card.framework.coverage <= 1
        ? card.framework.coverage
        : undefined,
    vetoed:
      card.framework.veto === null
        ? false
        : typeof card.framework.veto?.triggered === 'boolean'
          ? card.framework.veto.triggered
          : undefined,
    dimensions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'].map(id => {
      const d = card.dimensions.find(item => item.dimensionId === id);
      const score = percent(d?.score ?? null);
      const reason = d?.disclose || d?.verdict || d?.items?.find(item => item.note)?.note;
      return {
        id,
        score,
        status: d?.status ?? 'missing',
        reason: score === null && typeof reason === 'string' ? reason : undefined,
      };
    }),
    review: card.review ? (card.review.outcome ?? 'completed') : 'none',
    reviewer: card.review?.tool ?? card.review?.reviewer,
    totalTokens: card.context?.totalTokens,
    models: card.context?.models,
    config: {
      insightVersion: file.source.insightVersion,
      scorerVersion: card.meta.scorerVersion,
      ruleItemVersion: card.meta.ruleItemVersion,
      profile: card.framework.profile,
      weights: card.framework.weightsUsed,
      definitions: file.dimensions,
      outdated: card.outdated,
      promptVersion: card.meta.llmReview?.promptVersion,
    },
  };
}

export async function readWorkflowScore(url: string, id: string, count: number, workspace: AbortSignal) {
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(120000)]);
  const response = await fetch(url + '/api/observe/run/' + encodeURIComponent(id) + '/score-export', {
    signal,
    redirect: 'error',
  });
  if (!response.ok) throw new Error('读取 Insight 评分失败 HTTP ' + response.status);
  const payload = await response.json();
  signal.throwIfAborted();
  return parseWorkflowScore(payload, id, count);
}

function digest(data: unknown) {
  const canonical = JSON.stringify(data, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, value[key]]),
        )
      : value,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

export function snapshotWorkflowScore(
  score: WorkflowScore,
  run: Pick<BackendRun, 'run_id' | 'created_at' | 'finished_at' | 'params'>,
): ScoreSnapshot | undefined {
  if (score.total === null || score.runId !== run.run_id) return;
  const { insightVersion, scorerVersion, ruleItemVersion, profile, weights, definitions, promptVersion } =
    score.config;
  const elapsed = Date.parse(run.finished_at ?? '') - Date.parse(run.created_at);
  return {
    runId: score.runId,
    runCreatedAt: run.created_at,
    scoredAt: score.computedAt,
    total: score.total,
    coverage: score.coverage,
    vetoed: score.vetoed,
    dimensions: score.dimensions.map(({ id, status, score }) => ({ id, status, score })),
    review: score.review,
    reviewer: score.reviewer,
    totalTokens: Number.isSafeInteger(score.totalTokens) && score.totalTokens! >= 0 ? score.totalTokens : undefined,
    models: Array.isArray(score.models) ? score.models.filter(m => typeof m === 'string') : undefined,
    durationMs: elapsed >= 0 ? elapsed : undefined,
    inputHash: run.params ? digest(run.params) : undefined,
    config: {
      insightVersion,
      scorerVersion,
      ruleItemVersion,
      profile: profile && { id: profile.id, name: profile.name },
      weights,
      definitionsHash: definitions.length ? digest(definitions) : undefined,
      promptVersion,
    },
  };
}
