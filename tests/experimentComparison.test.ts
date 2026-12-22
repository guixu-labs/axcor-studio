import assert from 'node:assert/strict';
import test from 'node:test';
import type { ScoreSnapshot } from '../src/shared/workflowScore';
import { previewBaseline, scoreDifference } from '../src/shared/experimentComparison';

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

test('baseline preview subtracts current from selected, retaining zeros and frozen scores', () => {
  const current = {
    environment: 'local',
    score: { ...score, inputHash: 'a', models: ['one'], durationMs: 100, totalTokens: 0 },
  };
  const selected = { ...current, score: { ...current.score, total: 75.55, durationMs: 0, totalTokens: 25 } };
  const result = previewBaseline(current, selected);
  assert.equal(result.level, 'direct');
  assert.equal(result.sameExperiment, true);
  assert.deepEqual(result.score, { current: 78, selected: 75.55, delta: -2.45 });
  assert.equal(result.duration.delta, -100);
  assert.equal(result.tokens.delta, 25);
  assert.equal(previewBaseline(current, { ...selected, environment: 'ssh' }).level, 'reference');
  assert.equal(previewBaseline(current, current).score.delta, 0);
});

test('preview handles incompatible rules, missing baselines and unrecorded metrics', () => {
  const saved = { environment: 'local', score };
  const other = { ...saved, score: { ...score, runId: 'two', total: 82, config: { ...score.config, weights: {} } } };
  const preview = previewBaseline(saved, other);
  assert.equal(preview.level, 'incompatible');
  assert.equal(preview.sameExperiment, false);
  assert.deepEqual(preview.score, { current: 78, selected: 82, delta: undefined });
  assert.equal(preview.duration.delta, undefined);
  const missing = previewBaseline(undefined, saved);
  assert.equal(missing.level, 'missing');
  assert.deepEqual(missing.score, { current: undefined, selected: 78, delta: undefined });
  assert.equal(previewBaseline(saved, saved).level, 'reference');
});
