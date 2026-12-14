import type { WorkflowScore } from '../shared/workflowScore';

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
    context?: { totalTokens: number };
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
    !card.framework ||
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
