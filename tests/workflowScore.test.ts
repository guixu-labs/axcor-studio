import assert from 'node:assert/strict';
import test from 'node:test';
import sample from './fixtures/workflowScore.json';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { executionWorkspaceSignal, setRemoteBackend } from '../src/executionBackend/http';
import { parseWorkflowScore, readWorkflowScore } from '../src/observability/workflowScore';

test('reads a two-member Insight 1.0.10 rule card without turning missing scores into zero', () => {
  const score = parseWorkflowScore(sample, 'e57e5103215a', 2);
  assert.equal(score.total, 35);
  assert.deepEqual(
    score.dimensions.map(d => d.score),
    [null, 100, null, 100, null, null],
  );
  assert.equal(score.dimensions[0].reason, '无法判定');
  assert.match(score.dimensions[2].reason!, /基准测试/);
  assert.equal(score.review, 'none');
  assert.equal(score.config.ruleItemVersion, 7);
});

test('rejects stale, unrelated, incomplete and failed score exports', () => {
  const id = sample.run.runId;
  const card = sample.scorecard;
  for (const override of [
    { version: 1 },
    { schema: 'old' },
    { run: { ...sample.run, runId: 'wrong' } },
    { scorecard: { ...card, subject: { kind: 'run', id: 'wrong' } } },
    { scorecard: { ...card, status: 'aborted' } },
    { scorecard: { ...card, dimensions: [] } },
    { scorecard: { ...card, framework: { ...card.framework, weightsUsed: null } } },
    { scorecard: { ...card, framework: { ...card.framework, weightsUsed: { D1: 'secret' } } } },
    { scorecard: { ...card, meta: { ...card.meta, sessionCount: 1 } } },
  ])
    assert.throws(() => parseWorkflowScore({ ...sample, ...override }, id, 2), /评分/);
  assert.throws(
    () => parseWorkflowScore({ ...sample, scorecard: null, scorecardError: 'not ready' }, id, 2),
    /not ready/,
  );
});

test('a workspace change discards a delayed score response for the same run', async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port;
    const request = once(server, 'request');
    const oldScore = readWorkflowScore(url, sample.run.runId, 2, executionWorkspaceSignal());
    const [, response] = await request;
    setRemoteBackend(false, undefined, true);
    response.end(JSON.stringify(sample));
    await assert.rejects(oldScore, { name: 'AbortError' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

import { snapshotWorkflowScore } from '../src/observability/workflowScore';

test('saved score captures run costs and verifiable settings without evidence or raw inputs', () => {
  const score = parseWorkflowScore(sample, sample.run.runId, 2);
  const run = {
    run_id: score.runId,
    created_at: '2026-11-01T12:00:00Z',
    finished_at: '2026-11-01T12:00:15Z',
    params: { secret: 'private input' },
  };
  const saved = snapshotWorkflowScore(score, run);
  assert.equal(saved?.total, 35);
  assert.equal(saved?.coverage, 0.35);
  assert.equal(saved?.vetoed, false);
  assert.equal(saved?.durationMs, 15000);
  assert.equal(saved?.totalTokens, 0);
  assert.deepEqual(saved?.models, ['claude']);
  assert.match(saved!.config.definitionsHash!, /^[a-f0-9]{64}$/);
  assert.match(saved!.inputHash!, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(saved), /private input|reason|note/);
  assert.equal(snapshotWorkflowScore({ ...score, total: null }, run), undefined);
  assert.equal(snapshotWorkflowScore(score, { ...run, run_id: 'other' }), undefined);
});

import { explainScore } from '../src/shared/experimentComparison';
test('reconciles rounded v3 weights with coverage without inventing missing evidence', () => {
  const score = parseWorkflowScore(sample, sample.run.runId, 2);
  const saved = snapshotWorkflowScore(score, {
    run_id: score.runId,
    created_at: '2026-01-01',
    finished_at: null,
    params: {},
  })!;
  assert.equal(explainScore(saved)?.weighted, 100);
  assert.equal(explainScore(saved)?.points.get('D2'), 17.5);
  assert.equal(explainScore(saved)?.points.get('D1'), undefined);
  for (const override of [{ coverage: undefined }, { vetoed: true }, { total: 78 }]) {
    assert.equal(explainScore({ ...saved, ...override }), undefined);
  }
});
