import assert from 'node:assert/strict';
import test from 'node:test';
import { experimentQueries } from '../src/main/ideAgentExperiments';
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
