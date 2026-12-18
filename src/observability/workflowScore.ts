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

interface MemberExport {
  run: { runId: string; kind: string; memberCount: number };
  source: ExportFile['source'];
  dimensions: unknown[];
  members: {
    taskId: string;
    sessionId: string;
    scorecard: Omit<ExportFile['scorecard'], 'subject' | 'meta'> & {
      sessionId: string;
      meta: { scorerVersion: string; semanticUsed: boolean };
    };
  }[];
}

function memberMean(file: MemberExport, runId: string, tasks: (string | null)[]): WorkflowScore {
  const { members, source } = file;
  const expected = new Set(tasks);
  if (
    !tasks.length ||
    expected.size !== tasks.length ||
    file.run.memberCount !== tasks.length ||
    !Array.isArray(members) ||
    members.length !== tasks.length ||
    source?.scorecardSchema !== 'workflow-scorecard@2' ||
    !source.insightVersion ||
    !source.scorerVersion ||
    !Array.isArray(file.dimensions)
  )
    throw new Error('Insight 旧版评分导出不完整或成员数量不匹配');
  const sessions = new Set<string>();
  const cards = members.map(member => {
    const card = member?.scorecard;
    if (
      !member?.taskId ||
      !expected.delete(member.taskId) ||
      !member.sessionId ||
      sessions.has(member.sessionId) ||
      !card ||
      card.sessionId !== member.sessionId ||
      card.schemaVersion !== source.scorecardSchema ||
      card.status !== 'completed' ||
      !Number.isFinite(Date.parse(card.computedAt)) ||
      card.meta?.scorerVersion !== source.scorerVersion ||
      typeof card.meta.semanticUsed !== 'boolean' ||
      !Array.isArray(card.dimensions) ||
      !card.dimensions.length ||
      !card.framework?.weightsUsed ||
      typeof card.framework.weightsUsed !== 'object' ||
      Array.isArray(card.framework.weightsUsed) ||
      Object.values(card.framework.weightsUsed).some(w => !Number.isFinite(w) || w < 0) ||
      percent(card.framework.totalScore) === null
    )
      throw new Error('Insight 成员评分缺失或与本次运行不匹配，请检查每个会话的评分卡');
    sessions.add(member.sessionId);
    return card;
  });
  const first = cards[0];
  const settings = (card: typeof first) => digest(card.framework.profile ?? null);
  if (cards.some(card => settings(card) !== settings(first)))
    throw new Error('Insight 成员评分配置不同，无法计算均分');
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const reviewed = cards.filter(c => c.review || c.meta.semanticUsed);
  const reviewers = new Set(reviewed.map(c => c.review?.tool ?? c.review?.reviewer));
  return {
    runId,
    computedAt: new Date(Math.max(...cards.map(c => Date.parse(c.computedAt)))).toISOString(),
    total: percent(mean(cards.map(c => c.framework.totalScore!))),
    dimensions: Array.from({ length: 6 }, (_, i) => {
      const id = 'D' + (i + 1);
      const values = cards
        .map(c => c.dimensions.find(d => d.dimensionId === id)?.score)
        .filter((n): n is number => n != null);
      values.forEach(percent);
      return {
        id,
        status: values.length ? 'scored' : 'missing',
        score: values.length ? percent(mean(values)) : null,
      };
    }),
    review: !reviewed.length ? 'none' : reviewed.length === cards.length ? 'completed' : 'partial',
    reviewer: reviewers.size === 1 ? (reviewed[0]?.review?.tool ?? reviewed[0]?.review?.reviewer) : undefined,
    totalTokens: cards.every(c => Number.isSafeInteger(c.context?.totalTokens) && c.context!.totalTokens >= 0)
      ? cards.reduce((sum, c) => sum + c.context!.totalTokens, 0)
      : undefined,
    models: [...new Set(cards.flatMap(c => c.context?.models ?? []))],
    config: {
      memberCount: cards.length,
      insightVersion: source.insightVersion,
      scorerVersion: source.scorerVersion,
      profile: first.framework.profile,
      weights: cards.every(c => digest(c.framework.weightsUsed) === digest(first.framework.weightsUsed))
        ? first.framework.weightsUsed
        : {},
      definitions: file.dimensions,
    },
  };
}

export function parseWorkflowScore(data: unknown, runId: string, members: number | (string | null)[]): WorkflowScore {
  const file = data as ExportFile;
  const legacy = file?.schema === 'insight-score-export@1' && file.version === 1;
  if (!legacy && (file?.schema !== 'insight-score-export@2' || file.version !== 2))
    throw new Error('Insight 评分导出版本不支持，请使用 @1 或 @2');
  if (file.run?.kind !== 'workflow' || file.run.runId !== runId) throw new Error('Insight 评分运行类型或 ID 不匹配');
  if (legacy) {
    if (!Array.isArray(members)) throw new Error('Insight 成员评分需要核对会话清单');
    return memberMean(data as MemberExport, runId, members);
  }
  const count = typeof members === 'number' ? members : members.length;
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

export async function readWorkflowScore(
  url: string,
  id: string,
  members: number | (string | null)[],
  workspace: AbortSignal,
) {
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(120000)]);
  const response = await fetch(url + '/api/observe/run/' + encodeURIComponent(id) + '/score-export', {
    signal,
    redirect: 'error',
  });
  if (!response.ok) throw new Error('读取 Insight 评分失败 HTTP ' + response.status);
  const payload = await response.json();
  signal.throwIfAborted();
  return parseWorkflowScore(payload, id, members);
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
      memberCount: score.config.memberCount,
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
