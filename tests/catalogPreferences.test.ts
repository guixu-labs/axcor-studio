import type { LocalExperiment } from '../src/shared/runEvidence';
import { localEnvironment, localExperimentKey } from '../src/shared/personalBaseline';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  numberRows,
  resolveWorkflow,
  replaceBaseline,
  restoreBaseline,
  linkWorkflow,
  flowKey,
  median,
} from '../src/renderer/workbench/catalogPreferences';
import type { ScoreSnapshot } from '../src/shared/workflowScore';

const row = (id: string, timestamp: number, workflow = 'a.yml') => ({ id, timestamp, workflow, key: id });
test('numbers survive duplicate sources, late imports, deletion and renamed paths', () => {
  const first = numberRows(defaults(), [row('b', 10), row('a', 2), row('x', 3, '__proto__'), row('a', 2)]);
  assert.deepEqual(first.numbers, { '"a"': 1, '"b"': 2, '"x"': 1 });
  assert.equal(numberRows(first, [row('a', 2)]), first);
  const linked = linkWorkflow(first, 'renamed', 'a.yml');
  const again = numberRows(linked, [row('c', 1, 'renamed')]);
  assert.equal(again.numbers[flowKey('c')], 3);
  const moved = linkWorkflow(again, 'a.yml', 'new');
  assert.equal(resolveWorkflow(moved, 'renamed'), 'new');
  assert.equal(resolveWorkflow(linkWorkflow(moved, 'renamed', 'renamed'), 'renamed'), 'renamed');
});
test('baseline replacement keeps old score and explicit removal preserves history', () => {
  const baseline = (total: number) => ({
    id: 'a',
    key: 'local',
    environment: 'local',
    name: 'a',
    score: { total } as ScoreSnapshot,
  });
  const old = replaceBaseline(defaults(), 'flow', baseline(78));
  const next = replaceBaseline(old, 'flow', baseline(84));
  const cleared = replaceBaseline(next, 'flow');
  assert.equal(old.baselines[flowKey('flow')].score.total, 78);
  assert.equal(next.baselines[flowKey('flow')].score.total, 84);
  assert.deepEqual(
    cleared.history[flowKey('flow')].map(v => v.score.total),
    [78, 84],
  );
  assert.deepEqual(cleared.baselines, {});
});
test('version trend median distinguishes no samples from zero', () => {
  assert.equal(median([]), undefined);
  assert.equal(median([2, 0, 0]), 0);
  assert.equal(median([5, 1, 4, 2]), 3);
});

test('restoring a local baseline keeps both frozen scores and rejects missing or mismatched experiments', () => {
  const runCreatedAt = '2026-01-01T00:00:00Z';
  const local: LocalExperiment = {
    runId: 'run',
    runCreatedAt,
    experimentId: 'a',
    workspaceRoot: '/repo',
    workflowPath: 'flow',
    state: 'ready',
    baselineAt: runCreatedAt,
  };
  const make = (total: number) => ({
    key: localExperimentKey(local),
    id: 'a',
    name: 'A',
    environment: localEnvironment(local),
    score: { runId: 'run', runCreatedAt, scoredAt: runCreatedAt, total } as ScoreSnapshot,
  });
  const original = replaceBaseline(defaults(), 'flow', make(82));
  const updated = replaceBaseline(original, 'flow', make(86));
  const restore = (rows: LocalExperiment[]) => restoreBaseline(updated, '/repo', 'flow', 0, rows);
  const restored = restore([{ ...local, scoreSnapshot: make(19).score }])!;
  const k = flowKey('flow');
  assert.deepEqual(restored.baselines[k], make(82));
  assert.deepEqual(restored.history[k], [make(82), make(86)]);
  assert.equal(restoreBaseline(restored, '/repo', 'flow', 0, [local]), undefined);
  const cleared = replaceBaseline(original, 'flow');
  assert.deepEqual(restoreBaseline(cleared, '/repo', 'flow', 0, [local])?.baselines[k], make(82));
  assert.equal(restore([]), undefined);
  for (const change of [
    { workspaceRoot: '/other' },
    { workflowPath: 'other' },
    { runId: 'other' },
    { runCreatedAt: 'other' },
    { linkedSource: 'remote' },
    { executionEnvironment: 'docker' },
    { sessionEnded: true },
  ] as const) {
    assert.equal(restore([{ ...local, ...change }]), undefined);
  }
});
