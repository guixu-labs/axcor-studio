import assert from 'node:assert/strict';
import test from 'node:test';
import type { ScoreSnapshot } from '../src/shared/workflowScore';
import { scoreDifference } from '../src/shared/experimentComparison';

const score: ScoreSnapshot = {
  runId: 'one',
  runCreatedAt: '2026-01-01',
  scoredAt: '2026-01-02',
  total: 78,
  review: 'none',
  config: {
    insightVersion: '1',
    scorerVersion: '2',
    ruleItemVersion: 3,
    definitionsHash: 'a'.repeat(64),
    weights: { D2: 0.4, D4: 0.6 },
  },
  dimensions: [],
};
test('reports a signed score difference only for matching, verifiable score settings', () => {
  const next = { ...score, runId: 'two', total: 84, config: { ...score.config, weights: { D4: 0.6, D2: 0.4 } } };
  assert.equal(scoreDifference(score, next), 6);
  for (const config of [{ ruleItemVersion: undefined }, { definitionsHash: undefined }, { weights: {} }]) {
    const unknown = { ...score, config: { ...score.config, ...config } };
    assert.equal(scoreDifference(unknown, unknown), undefined);
  }
  for (const config of [
    { profile: { name: 'x', id: 'y' } },
    { weights: { D2: 1 } },
    { scorerVersion: '3' },
    { definitionsHash: 'b'.repeat(64) },
  ])
    assert.equal(scoreDifference(score, { ...next, config: { ...next.config, ...config } }), undefined);
  assert.equal(scoreDifference(undefined, next), undefined);
  assert.equal(scoreDifference(score, { ...next, review: 'partial' }), undefined);
});

import { comparability } from '../src/shared/experimentComparison';
test('only verified inputs, models and environment allow directional conclusions', () => {
  const a = { ...score, inputHash: 'a'.repeat(64), models: ['a', 'b'] };
  assert.equal(comparability(a, { ...a, models: ['b', 'a'] }, 'ssh', 'ssh'), 'direct');
  assert.equal(comparability(a, a), 'reference');
  assert.equal(comparability(a, a, 'local', 'ssh'), 'reference');
  assert.equal(comparability(a, { ...a, inputHash: undefined }, 'local', 'local'), 'reference');
  assert.equal(comparability(a, { ...a, models: ['a'] }, 'local', 'local'), 'reference');
  assert.equal(comparability(a, undefined), 'incompatible');
});

test('member means give reference differences only for matching legacy rules and counts', () => {
  const config = { ...score.config, memberCount: 2, ruleItemVersion: undefined };
  const left = { ...score, config };
  const right = { ...left, total: 82 };
  assert.equal(scoreDifference(left, right), 4);
  assert.equal(scoreDifference(left, score), undefined);
  assert.equal(scoreDifference(left, { ...right, config: { ...config, memberCount: 3 } }), undefined);
  assert.equal(scoreDifference(left, { ...right, config: { ...config, weights: {} } }), undefined);
});
