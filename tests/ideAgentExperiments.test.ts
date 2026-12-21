import assert from 'node:assert/strict';
import test from 'node:test';
import { monitorOptimization, optimizationControl } from '../src/main/ideAgentOptimization';
import type { OptimizationEvent } from '../src/shared/ideAgent';
import {
  catalogKey,
  flowKey,
  localEnvironment,
  localExperimentKey,
  readPersonalBaseline,
} from '../src/shared/personalBaseline';
import { experimentQueries, personalBaseline } from '../src/main/ideAgentExperiments';
import type { LocalExperiment } from '../src/shared/runEvidence';

const local = { kind: 'local' as const, root: '/private', id: 'local' };
const workflow = 'flows/a.yaml';
const signal = new AbortController().signal;
function row(n: number): LocalExperiment {
  const runId = 'run-' + n;
  const runCreatedAt = new Date(n * 1000).toISOString();
  return {
    runId,
    runCreatedAt,
    workflowPath: workflow,
    workspaceRoot: local.root,
    baselineAt: runCreatedAt,
    experimentId: n.toString(16).padStart(64, '0'),
    state: 'ready',
    outcome: 'completed',
    changes: [{ path: 'hidden', kind: 'added', diff: 'sensitive' }],
    scoreSnapshot: {
      runId,
      runCreatedAt,
      scoredAt: runCreatedAt,
      total: 70 + n,
      review: 'none',
      inputHash: 'private',
      models: ['secret'],
      dimensions: [{ id: 'D1', status: 'scored', score: n }],
      durationMs: 100 - n,
      totalTokens: n,
      config: {
        insightVersion: '1',
        scorerVersion: '2',
        ruleItemVersion: 3,
        definitionsHash: 'private',
        weights: { D1: 1 },
      },
    },
  };
}
function queries(rows: LocalExperiment[]) {
  return experimentQueries(
    local,
    { workflow },
    {
      async listExperiments(root) {
        assert.equal(root, local.root);
        return rows;
      },
    },
  );
}

test('lists bounded current YAML experiments without logs, paths, models or raw inputs', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(i));
  rows.push(
    { ...row(12), workflowPath: 'a.yaml' },
    { ...row(13), linkedSource: 'remote' },
    { ...row(14), sessionEnded: true },
  );
  const [list] = queries(rows);
  const output = String(await list.execute({}, signal));
  assert.doesNotMatch(output, /private|secret|sensitive|hidden|run-/);
  const result = JSON.parse(output);
  assert.equal(result.has_more, true);
  assert.deepEqual(
    result.experiments.map((r: { experiment_id: string }) => r.experiment_id),
    rows
      .slice(2, 12)
      .reverse()
      .map(r => r.experimentId),
  );
  const evidence = { listExperiments: async () => rows };
  assert.deepEqual(experimentQueries(local, {}, evidence), []);
  assert.deepEqual(
    experimentQueries(
      { ...local, kind: 'ssh', connected: true, config: { host: 'host', root: '/', controllerPort: 1, sshPort: 22 } },
      { workflow },
      evidence,
    ),
    [],
  );
});

test('compares by stable IDs, rechecks scope and downgrades incomplete evidence', async () => {
  const a = row(1),
    b = row(2);
  const rows = [a, b];
  const [, tool] = queries(rows);
  const before = a.experimentId,
    after = b.experimentId;
  async function compare() {
    const value = await tool.execute({ before, after }, signal);
    assert.ok(typeof value === 'object' && 'comparability' in value);
    assert.doesNotMatch(JSON.stringify(value), /private|secret|sensitive|hidden/);
    return value;
  }
  rows.unshift(row(3));
  const result = await compare();
  assert.equal(result.comparability, 'direct');
  assert.deepEqual(result.after_minus_before, { score: 1, duration_ms: -1, tokens: 1 });
  assert.equal(result.before.dimensions.completion, 1);
  for (const overrides of [
    { inputBaseCommit: 'base' },
    { state: 'incomplete' },
    { outcome: 'failed' },
    { projectIdentity: 'other' },
    { scoreSnapshot: { ...b.scoreSnapshot!, inputHash: undefined } },
    { scoreSnapshot: { ...b.scoreSnapshot!, models: ['other'] } },
  ] as const) {
    rows[2] = { ...b, ...overrides } as LocalExperiment;
    const reference = await compare();
    assert.equal(reference.comparability, 'reference');
    assert.ok(reference.reasons.length);
  }
  b.scoreSnapshot!.config.weights = { D2: 1 };
  rows[2] = b;
  assert.equal((await compare()).after_minus_before.score, null);
  b.scoreSnapshot!.runId = 'mismatched';
  assert.equal((await compare()).after.score, null);
  delete b.scoreSnapshot;
  assert.equal((await compare()).comparability, 'incompatible');
  b.workflowPath = 'other.yaml';
  for (const id of [before, after, 'unknown']) {
    assert.match(JSON.stringify(await tool.execute({ before, after: id }, signal)), /invalid/);
  }
});

test('optimization freezes a scored full run without retaining artifacts or accepting unrelated controls', () => {
  const a = row(1);
  const control = optimizationControl([a], workflow, a.experimentId)!;
  a.scoreSnapshot!.total = 19;
  assert.equal(control.scoreSnapshot.total, 71);
  assert.doesNotMatch(JSON.stringify(control), /sensitive/);
  for (const change of [
    { workflowPath: 'other.yaml' },
    { linkedSource: 'other' },
    { executionEnvironment: 'docker' },
    { inputBaseCommit: 'partial' },
    { state: 'incomplete' },
    { outcome: 'failed' },
    { scoreSnapshot: undefined },
    { scoreSnapshot: { ...a.scoreSnapshot!, runId: 'other' } },
  ] as const) {
    assert.equal(optimizationControl([{ ...a, ...change }], workflow, a.experimentId), undefined);
  }
});

function verification() {
  const control = row(1);
  const after = { ...row(2), sourceCommit: 'head', executionDirectory: '/isolated' };
  const run = {
    kind: 'workflow',
    work_dir: '/isolated',
    run_id: after.runId,
    created_at: after.runCreatedAt,
    status: 'completed' as const,
  };
  const events: Omit<OptimizationEvent, 'type' | 'workspaceId' | 'runId'>[] = [];
  const job: Parameters<typeof monitorOptimization>[0] = {
    signal,
    control,
    runId: after.runId,
    root: local.root,
    directory: '/isolated',
    commit: 'head',
    interval: 1,
    current: () => true,
    getRun: async () => run,
    evidence: { read: async () => after },
    score: async () => assert.fail('unexpected import'),
    emit: event => events.push(event),
  };
  return { events, job, run, after };
}

test('waits for capture and imports once, then compares only the newly scored run', async () => {
  const { events, job, run, after } = verification();
  let checks = 0,
    reads = 0,
    imports = 0;
  job.getRun = async () => (++checks === 1 ? { ...run, status: 'running' } : run);
  job.evidence.read = async (root, id, at) => {
    assert.deepEqual([root, id, at], [local.root, after.runId, after.runCreatedAt]);
    if (++reads === 1) return { ...after, state: 'collecting' };
    return imports ? after : { ...after, scoreSnapshot: undefined };
  };
  job.score = async at => {
    assert.equal(at, after.runCreatedAt);
    imports++;
  };
  await monitorOptimization(job);
  assert.equal(imports, 1);
  assert.deepEqual(
    events.map(e => e.stage),
    ['waiting', 'scoring', 'done'],
  );
  assert.equal(events.at(-1)?.comparison?.after_minus_before.score, 1);
  assert.doesNotMatch(JSON.stringify(events), /sensitive|private|secret/);
});

test('does not import failed, cancelled, mismatched or partial runs, or rank mismatched inputs', async () => {
  for (const [stage, change] of [
    ['failed', { status: 'failed' }],
    ['cancelled', { status: 'stopped' }],
    ['unavailable', { work_dir: 'wrong' }],
    ['unavailable', { run_id: 'wrong' }],
  ] as const) {
    const { job, events, run } = verification();
    job.getRun = async () => ({ ...run, ...change });
    await monitorOptimization(job);
    assert.equal(events.at(-1)?.stage, stage);
  }
  for (const change of [
    { sourceCommit: 'wrong' },
    { runCreatedAt: 'wrong' },
    { workflowPath: 'wrong.yaml' },
    { executionDirectory: 'wrong' },
    { inputBaseCommit: 'partial' },
    { state: 'incomplete' },
  ] as const) {
    const { job, after, events } = verification();
    job.evidence.read = async () => ({ ...after, ...change });
    await monitorOptimization(job);
    assert.equal(events.at(-1)?.stage, 'unavailable');
  }
  const { job, after, events } = verification();
  after.scoreSnapshot!.inputHash = 'other';
  await monitorOptimization(job);
  assert.equal(events.at(-1)?.comparison?.comparability, 'reference');
});

test('reports cancellation, deadline and missing scores without launching another run', async () => {
  for (const stage of ['unscored', 'interrupted', 'timeout']) {
    const { job, events, after } = verification();
    delete after.scoreSnapshot;
    job.score = async () => {
      throw Error('no sessions');
    };
    if (stage === 'interrupted') job.current = () => false;
    if (stage === 'timeout') job.signal = AbortSignal.abort(new DOMException('expired', 'TimeoutError'));
    await monitorOptimization(job);
    assert.equal(events.at(-1)?.stage, stage);
    assert.equal(events.at(-1)?.comparison, undefined);
  }
});

test('frozen score stays available beyond recent results without leaking notes', async () => {
  const rows = Array.from({ length: 13 }, (_, i) => ({ ...row(i), projectIdentity: 'project' }));
  const target = rows[0];
  const baseline = {
    id: target.experimentId,
    key: localExperimentKey(target),
    environment: localEnvironment(target),
    score: structuredClone(target.scoreSnapshot!),
    name: 'secret-name',
  };
  const storage = {
    getItem: (key: string) => {
      assert.equal(key, catalogKey('project'));
      return JSON.stringify({
        aliases: {},
        baselines: { [flowKey(workflow)]: baseline },
        history: { private: 'secret-history' },
      });
    },
  };
  const reader = async (project: string, path: string) => readPersonalBaseline(storage, project, path);
  target.scoreSnapshot!.total = 99;
  const [list, compare, get] = experimentQueries(local, { workflow }, { listExperiments: async () => rows }, reader);
  assert.doesNotMatch(String(await list.execute({}, signal)), new RegExp(target.experimentId));
  const info = await get.execute({}, signal);
  assert.ok(typeof info === 'object' && 'eligible_control' in info);
  assert.equal(info.score, 70);
  assert.equal(info.eligible_control, true);
  const compared = await compare.execute({ before: 'baseline', after: rows[1].experimentId }, signal);
  assert.ok(typeof compared === 'object' && 'comparability' in compared);
  assert.equal(compared.after_minus_before.score, 1);
  assert.equal(compared.baseline_scored_at, baseline.score.scoredAt);
  assert.doesNotMatch(JSON.stringify({ compared, info }), /secret|private|sensitive|hidden|project/);
  assert.equal(target.scoreSnapshot!.total, 99);
  const self = await compare.execute({ before: 'baseline', after: target.experimentId }, signal);
  assert.ok(typeof self === 'object' && 'state' in self && self.state === 'failed');
  baseline.score.total = 89;
  const updated = await personalBaseline(rows, workflow, reader);
  assert.equal(updated?.scoreSnapshot.total, 89);
});

test('missing, foreign, corrupted or unavailable frozen scores cannot fall back to live scores', async () => {
  const a = row(1);
  const baseline = {
    id: a.experimentId,
    key: localExperimentKey(a),
    environment: localEnvironment(a),
    score: a.scoreSnapshot!,
  };
  for (const overrides of [
    { key: 'remote' },
    { environment: 'other' },
    { id: 'missing' },
    { score: { ...baseline.score, runId: 'foreign' } },
    { score: { ...baseline.score, runCreatedAt: 'old' } },
    { score: { ...baseline.score, scoredAt: 'invalid' } },
    { score: { ...baseline.score, total: NaN } },
  ]) {
    assert.equal(await personalBaseline([a], workflow, async () => ({ ...baseline, ...overrides })), undefined);
  }
  for (const overrides of [{ workflowPath: 'other.yaml' }, { linkedSource: 'remote' }, { sessionEnded: true }]) {
    assert.equal(await personalBaseline([{ ...a, ...overrides }], workflow, async () => baseline), undefined);
  }
  const [, compare, get] = experimentQueries(
    local,
    { workflow },
    { listExperiments: async () => [a, row(2)] },
    async () => undefined,
  );
  assert.match(String(await get.execute({}, signal)), /No matching/);
  const result = await compare.execute({ before: 'baseline', after: row(2).experimentId }, signal);
  assert.ok(typeof result === 'object' && 'state' in result && result.state === 'failed');
});

test('only a direct improvement over the personal baseline offers an update', async () => {
  for (const scenario of ['direct', 'reference', 'veto', 'tie', 'lower', 'ordinary', 'incompatible']) {
    const { job, after, events } = verification();
    if (scenario !== 'ordinary') job.control.baselineScoredAt = job.control.scoreSnapshot!.scoredAt;
    const score = after.scoreSnapshot!;
    if (scenario === 'reference') score.models = ['another'];
    if (scenario === 'incompatible') score.config.scorerVersion = 'changed';
    if (scenario === 'veto') score.vetoed = true;
    if (scenario === 'tie') score.total = 71;
    if (scenario === 'lower') score.total = 70;
    await monitorOptimization(job);
    assert.equal(events.at(-1)?.stage, 'done');
    assert.equal(!!events.at(-1)?.promotion, scenario === 'direct', scenario);
    assert.doesNotMatch(JSON.stringify(events), /sensitive|secret/);
  }
});
