import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheSummaries, readSummaries } from '../src/renderer/workbench/experimentCache';
import type { SharedExperiment } from '../src/shared/sharedExperiment';
import type { LocalExperiment } from '../src/shared/runEvidence';
import type { Workspace } from '../src/shared/workspace';

test('same-name projects and containers retain distinct offline summaries across reload', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  };
  const workspace = (id: string, root: string): Extract<Workspace, { kind: 'ssh' }> => ({
    id,
    projectIdentity: id + '-project',
    root,
    kind: 'ssh',
    connected: true,
    config: { host: 'example', root, controllerPort: 1234 },
  });
  const first = workspace('a', '/first/project');
  const second = workspace('b', '/second/project');
  const record: LocalExperiment = {
    experimentId: 'same',
    projectIdentity: first.projectIdentity,
    runId: 'run',
    runCreatedAt: '2026-10-01',
    baselineAt: '2026-10-01',
    executionEnvironment: 'ssh',
    workspaceRoot: first.root,
    state: 'ready',
    summary: { artifacts: 2 },
    scoreSnapshot: {
      runId: 'run',
      runCreatedAt: '2026-10-01',
      scoredAt: '2026-10-02',
      total: 78,
      review: 'none',
      dimensions: [{ id: 'D1', score: 78, status: 'ok' }],
      config: { insightVersion: '1', scorerVersion: '1', weights: { D1: 1 } },
    },
  };
  cacheSummaries(storage, first, [record, record]);
  cacheSummaries(storage, second, [
    { ...record, projectIdentity: second.projectIdentity, workspaceRoot: second.root, scoreSnapshot: undefined },
  ]);
  assert.deepEqual(readSummaries(storage, first.projectIdentity!)?.records, [record]);
  assert.equal(readSummaries(storage, second.projectIdentity!)?.records[0].scoreSnapshot, undefined);
  const linked = { ...first, id: 'linked', root: '/linked' };
  cacheSummaries(storage, linked, [record]);
  assert.equal(store.size, 2);
  const replacement = { ...first, projectIdentity: 'replacement' };
  assert.throws(() => cacheSummaries(storage, replacement, [record]));
  assert.equal(readSummaries(storage, replacement.projectIdentity), undefined);
  assert.equal(readSummaries(storage, 'another-container'), undefined);
  const shared: SharedExperiment = {
    notesOwner: first.projectIdentity,
    tip: 'd'.repeat(40),
    snapshotLogs: ['private.log'],
    changes: [{ path: 'private.txt', kind: 'added' }],
    report: {
      schemaVersion: 1,
      id: 'e'.repeat(64),
      runId: record.runId,
      runCreatedAt: record.runCreatedAt,
      executionEnvironment: 'docker',
      sourceCommit: 'a'.repeat(40),
      snapshotCommit: 'b'.repeat(40),
      outcome: 'completed',
      scoreSnapshot: record.scoreSnapshot,
      standaloneLogs: [{ path: 'private.log', content: 'secret output' }],
      test: {
        status: 'passed',
        output: 'secret transcript',
        command: 'private',
        signal: null,
        exitCode: 0,
        truncated: false,
        timedOut: false,
      },
    },
  };
  const entries = ['origin', 'origin', 'other'].map(remote => ({ remote, record: shared }));
  cacheSummaries(storage, first, [], entries);
  const cached = readSummaries(storage, first.projectIdentity!);
  assert.deepEqual(
    cached?.team?.map(row => row.remote),
    ['origin', 'other'],
  );
  assert.equal(cached?.team?.[0].scoreSnapshot?.total, 78);
  assert.equal(cached?.team?.[0].snapshotCommit, shared.report.snapshotCommit);
  assert.doesNotMatch(JSON.stringify(cached), /private|secret|transcript|command|snapshotLogs/);
  assert.throws(() => cacheSummaries(storage, second, [], entries));
  assert.deepEqual(readSummaries(storage, first.projectIdentity!), cached);
  assert.deepEqual(readSummaries(storage, second.projectIdentity!)?.team, []);
});
