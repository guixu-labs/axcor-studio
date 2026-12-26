import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { mapRun, mapSession, type BackendRun, type BackendRunDetailResponse } from '../src/executionBackend/api';
import { RunEvidenceCollector } from '../src/executionBackend/runEvidence';
import type { RunEvidence } from '../src/shared/runEvidence';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function commitFixture(source: string): string {
  git(source, 'init', '-q');
  git(source, 'config', 'core.autocrlf', 'false');
  git(source, 'config', 'user.name', 'Fixture');
  git(source, 'config', 'user.email', 'fixture@example.test');
  git(source, 'add', '.');
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'baseline');
  return git(source, 'rev-parse', 'HEAD');
}

const scenarios = [
  { id: 'pass', outcome: 'completed' },
  { id: 'fail', outcome: 'failed' },
  { id: 'run-stopped', outcome: 'stopped' },
] as const;

test('captures terminal isolated runs without running legacy commands', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'evidence-test-'));
  const root = await fs.realpath(base);
  const source = path.join(root, 'source');
  const reports = path.join(root, 'reports');
  const workspaces = new Set<string>();
  const runDetails = new Map<string, BackendRunDetailResponse>();
  const collector = new RunEvidenceCollector(reports, async id => runDetails.get(id), 10);
  t.after(async () => {
    collector.close();
    await Promise.all([...workspaces, root].map(directory => fs.rm(directory, { recursive: true, force: true })));
  });

  await fs.mkdir(source);
  const baseline = 'artifacts: { include: ["output/**"] }\nwork_dir: .\nbaseline: true\n';
  await fs.writeFile(path.join(source, 'workflow.yaml'), baseline);
  await fs.writeFile(path.join(source, 'removed.txt'), 'delete me\n');
  await fs.writeFile(path.join(source, '.gitignore'), '*.ignore\n');
  await fs.writeFile(path.join(source, 'unsafe.yaml'), 'base: &base {work_dir: ../shared}\n<<: *base\n');
  const commit = commitFixture(source);
  await fs.writeFile(path.join(source, 'workflow.yaml'), 'uncommitted draft\n');
  await assert.rejects(
    collector.start(
      {
        runtime: 'workflow',
        workflowId: 'workflow.yaml',
        programPath: 'workflow.yaml',
        workspacePath: source,
        evidence: {},
      },
      async () => assert.fail('An isolated run must not silently discard drafts.'),
    ),
    /Commit or stash/,
  );
  assert.equal(await fs.readFile(path.join(source, 'workflow.yaml'), 'utf8'), 'uncommitted draft\n');
  await fs.writeFile(path.join(source, 'workflow.yaml'), baseline);

  const created = '2026-12-02T09:00:00.000Z';

  async function waitForReport(id: string): Promise<RunEvidence> {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const report = await collector.read(source, id, created);
      if (report && report.state !== 'collecting') return report;
      await delay(20);
    }
    throw new Error('Evidence did not complete: ' + id);
  }

  for (const scenario of scenarios) {
    await collector.start(
      {
        runtime: 'workflow',
        workflowId: 'workflow.yaml',
        programPath: 'workflow.yaml',
        workspacePath: source,
        label: 'First trial',
        evidence: { testCommand: 'echo unsafe > acceptance.txt' } as unknown as Record<string, never>,
      },
      async (input, accepted) => {
        const directory = input.workspacePath!;
        workspaces.add(directory);
        assert.notEqual(directory, source);
        assert.equal(await fs.readFile(input.programPath!, 'utf8'), baseline);
        assert.equal(git(directory, 'rev-parse', 'HEAD'), commit);
        assert.equal((await fs.stat(path.join(directory, '.git'))).isFile(), true);
        await fs.writeFile(input.programPath!, scenario.id + '\n');
        await fs.writeFile(path.join(directory, 'added.bin'), new Uint8Array([0]));
        await fs.rm(path.join(directory, 'removed.txt'));
        const run: BackendRun = {
          run_id: scenario.id,
          kind: 'workflow',
          format: 'graph-yaml@1',
          program_ref: input.programPath!,
          work_dir: directory,
          status: scenario.outcome,
          params: {},
          label: null,
          max_parallel: null,
          pause_reason: null,
          created_at: created,
          finished_at: '2026-12-02T09:01:00.000Z',
          reopened_at: null,
          error: null,
          member_count: 0,
          running_count: 0,
        };
        runDetails.set(scenario.id, { run, sessions: [] });
        accepted(scenario.id);
        return mapRun(run);
      },
    );

    // The first detail view only polls if an isolated run has already been registered.
    const files = await fs.readdir(reports);
    assert.equal(files.filter(name => name.endsWith('.json')).length, workspaces.size);
    assert.ok(await collector.read(source, scenario.id, created));
    const evidence = await waitForReport(scenario.id);
    assert.equal(evidence.runId, scenario.id);
    assert.equal(evidence.state, 'ready');
    assert.equal(evidence.outcome, scenario.outcome === 'stopped' ? 'cancelled' : scenario.outcome);
    assert.deepEqual(
      evidence.changes?.map(({ path, kind }) => [path, kind]),
      [
        ['added.bin', 'added'],
        ['removed.txt', 'deleted'],
        ['workflow.yaml', 'modified'],
      ],
    );
    assert.equal(evidence.changes?.[0].omitted, 'binary');
    assert.ok(evidence.changes?.[2].diff?.includes(`-baseline: true\n+${scenario.id}\n`));
    assert.equal(evidence.test, undefined);
    assert.deepEqual(evidence.artifacts, { include: ['output/**'], exclude: [] });
    assert.equal(evidence.runName, 'First trial');
  }

  assert.equal(workspaces.size, scenarios.length);
  await assert.rejects(
    collector.start(
      {
        runtime: 'workflow',
        workflowId: 'unsafe.yaml',
        programPath: 'unsafe.yaml',
        workspacePath: source,
        evidence: {},
      },
      async () => {
        throw new Error('The workflow must not be submitted.');
      },
    ),
    /requires the workflow work_dir/,
  );

  assert.equal(await fs.readFile(path.join(source, 'workflow.yaml'), 'utf8'), baseline);
  for (
    let attempt = 0;
    attempt < 40 && git(source, 'worktree', 'list').includes('axcor-run-evidence');
    attempt += 1
  ) {
    await delay(25);
  }
  assert.equal(git(source, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1);
  assert.equal(git(source, 'branch', '--list').split('\n').length, 1);
  git(source, 'gc', '--prune=now');
  const restarted = new RunEvidenceCollector(reports, async () => undefined);
  assert.equal(await restarted.read(root, 'pass', created), undefined);
  assert.equal(await restarted.read(source, 'pass', '2026-12-02T10:00:00.000Z'), undefined);
  assert.equal((await restarted.read(source, 'pass', created))?.experiment?.state, 'ready');
  const ids = new Set<string>();
  for (const { id } of scenarios) {
    const report = await restarted.read(source, id, created);
    assert.ok(report?.experimentId);
    ids.add(report.experimentId);
    assert.equal(report.sourceCommit, commit);
    assert.ok(report.snapshotTree);
    assert.equal(git(source, 'show', report.snapshotTree + ':workflow.yaml'), id);
    assert.doesNotMatch(git(source, 'ls-tree', '--name-only', report.snapshotTree), /acceptance.txt/);
  }
  assert.equal(ids.size, scenarios.length);
  const bare = path.join(root, 'published.git');
  git(root, 'init', '--bare', '-q', bare);
  git(source, 'remote', 'add', 'origin', bare);
  git(source, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const share = (confirmation?: { fingerprint: string; logs: string[] }) =>
    restarted.shareExperiment(
      source,
      'fail',
      created,
      'origin',
      async () => {
        throw new Error('No history');
      },
      () => true,
      confirmation,
    );
  const preview = await share();
  assert.ok(typeof preview !== 'string');
  assert.equal(git(source, 'branch', '--list', 'experiments/*'), '');
  const confirmation = { fingerprint: preview.fingerprint, logs: [] };
  assert.equal(await share(confirmation), 'published');
  assert.equal(await share(confirmation), 'already-shared');
  const published = (await restarted.read(source, 'fail', created))?.experiment;
  assert.equal(published?.state, 'committed');
  assert.equal(published.commit, preview.report.snapshotCommit);
  assert.equal(git(bare, 'rev-parse', 'experiments/' + preview.report.id.slice(0, 12) + '^'), published.commit);
  await assert.rejects(restarted.commitExperiment(source, 'pass', created, ''), /commit message/);
  const saved = await restarted.commitExperiment(source, 'pass', created, 'Experiment baseline check');
  const experiment = saved.experiment;
  assert.equal(experiment?.state, 'committed');
  const records = await restarted.listExperiments(source);
  assert.equal(records.find(record => record.runId === 'pass')?.sourceCommit, commit);
  assert.equal(records.find(record => record.runId === 'fail')?.outcome, 'failed');
  assert.deepEqual(await restarted.listExperiments(root), []);
  assert.equal(git(source, 'rev-parse', experiment.branch + '^'), commit);
  assert.equal(git(source, 'show', experiment.branch + ':workflow.yaml'), 'pass');
  const tree = git(source, 'ls-tree', '-r', '--name-only', experiment.branch).split('\n');
  assert.ok(tree.includes('added.bin'));
  assert.ok(!tree.includes('removed.txt'));
  assert.ok(!tree.includes('private.ignore'));
  assert.match(git(source, 'show', '-s', '--format=%B', experiment.branch), /Run: "pass"/);
  assert.equal(git(source, 'rev-parse', 'HEAD'), commit);
  assert.equal(git(source, 'status', '--porcelain'), '');
  assert.deepEqual((await restarted.commitExperiment(source, 'pass', created, 'Retry')).experiment, experiment);
  await assert.rejects(restarted.deleteLocalExperiment(root, saved.experimentId!), /not found/);
  await restarted.deleteLocalExperiment(source, saved.experimentId!);
  assert.equal(await restarted.read(source, 'pass', created), undefined);
  assert.equal(git(source, 'rev-parse', experiment.branch), experiment.commit);
});

test('keeps a session baseline until an explicit, acknowledged end', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'session-evidence-test-')));
  const source = path.join(root, 'source');
  const reports = path.join(root, 'reports');
  const collector = new RunEvidenceCollector(reports, async () => undefined);
  const reopened = new RunEvidenceCollector(reports, async () => undefined);
  let directory: string | undefined;
  t.after(async () => {
    collector.close();
    reopened.close();
    if (directory) await fs.rm(directory, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'notes.txt'), 'original\n');
  commitFixture(source);
  const session = {
    id: 'isolated-session',
    created_at_iso: '2026-12-03T08:00:00Z',
    state: 'idle',
    stop_reason: 'max_iterations',
    project_dir: '',
  };
  const run = await collector.start(
    {
      runtime: 'session',
      workflowId: '',
      workspacePath: source,
      evidence: {},
    },
    async (input, accepted) => {
      directory = input.workspacePath!;
      session.project_dir = directory;
      accepted(session.id);
      return mapSession(session);
    },
  );
  await fs.writeFile(path.join(session.project_dir, 'notes.txt'), 'first turn\n');
  assert.equal((await reopened.read(source, run.id, run.createdAt))?.state, 'awaiting-end');
  assert.equal((await reopened.read(source, run.id, run.createdAt))?.changes, undefined);
  await assert.rejects(
    reopened.endSession(source, session, async () => {
      throw new Error('Stop failed');
    }),
    /Stop failed/,
  );
  assert.equal((await reopened.read(source, run.id, run.createdAt))?.state, 'awaiting-end');

  session.state = 'running';
  let stops = 0;
  assert.equal(
    await reopened.endSession(source, session, async () => {
      stops += 1;
      await fs.writeFile(path.join(session.project_dir, 'notes.txt'), 'last turn after drain\n');
    }),
    true,
  );
  let report = await reopened.read(source, run.id, run.createdAt);
  for (let attempt = 0; attempt < 100 && report?.state === 'collecting'; attempt += 1) {
    await delay(20);
    report = await reopened.read(source, run.id, run.createdAt);
  }
  assert.equal(report?.state, 'ready');
  assert.equal(report?.outcome, 'cancelled');
  assert.equal(report?.test, undefined);
  assert.match(report?.changes?.[0].diff ?? '', /\+last turn after drain/);
  assert.equal(
    await reopened.endSession(source, session, async () => {
      stops += 1;
    }),
    true,
  );
  assert.equal(stops, 1);
  assert.equal(await fs.readFile(path.join(source, 'notes.txt'), 'utf8'), 'original\n');
});

test('retries a failed Git snapshot after restart without executing a legacy command', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'retry-evidence-')));
  const source = path.join(root, 'source');
  const reports = path.join(root, 'reports');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'file'), 'original');
  commitFixture(source);
  const collector = new RunEvidenceCollector(reports, async () => undefined);
  const restarted = new RunEvidenceCollector(reports, async () => undefined);
  const session = {
    id: 'retry',
    created_at_iso: '2026-12-03T08:00:00Z',
    state: 'idle',
    stop_reason: 'max_iterations',
    project_dir: '',
  };
  t.after(async () => {
    collector.close();
    restarted.close();
    if (session.project_dir) await fs.rm(session.project_dir, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  const run = await collector.start(
    {
      runtime: 'session',
      workflowId: '',
      workspacePath: source,
      evidence: {},
    },
    async (input, accepted) => {
      session.project_dir = input.workspacePath!;
      accepted(session.id);
      return mapSession(session);
    },
  );
  const lock = path.join(git(session.project_dir, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  await fs.writeFile(lock, '');
  await collector.endSession(source, session, async () => {});
  let report = await collector.read(source, run.id, run.createdAt);
  for (let i = 0; i < 150 && report?.state === 'collecting'; i++) {
    await delay(20);
    report = await collector.read(source, run.id, run.createdAt);
  }
  assert.equal(report?.state, 'incomplete');
  assert.match(report.error ?? '', /index.lock/);
  assert.ok(report.experimentId);
  assert.equal(report.test, undefined);
  const recovery = path.join(reports, report.experimentId + '.retry.json');
  const pending = JSON.parse(await fs.readFile(recovery, 'utf8'));
  pending.capture.command = 'echo unsafe > result.txt';
  await fs.writeFile(recovery, JSON.stringify(pending));
  await fs.unlink(lock);
  await fs.writeFile(path.join(session.project_dir, 'retry.txt'), 'recovered');
  collector.close();
  const retry = await restarted.retryExperiment(source, run.id, run.createdAt);
  assert.equal(retry.state, 'ready');
  assert.equal(retry.experimentId, report.experimentId);
  assert.deepEqual(
    retry.changes?.map(change => change.path),
    ['retry.txt'],
  );
  assert.equal(git(source, 'show', retry.snapshotTree! + ':retry.txt'), 'recovered');
  assert.doesNotMatch(git(source, 'ls-tree', '--name-only', retry.snapshotTree!), /result.txt/);
  await assert.rejects(fs.stat(session.project_dir), { code: 'ENOENT' });
  assert.deepEqual(await restarted.retryExperiment(source, run.id, run.createdAt), retry);
});

test('reopens legacy committed experiments after switching worktrees without inventing missing snapshots', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'experiment-history-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const reports = path.join(root, 'reports');
  const switched = path.join(root, 'switched');
  await fs.mkdir(source);
  await fs.mkdir(reports);
  await fs.writeFile(path.join(source, 'flow.yaml'), 'v1');
  const baseCommit = commitFixture(source);
  const runCreatedAt = '2026-11-03T12:00:00Z';
  const runId = 'old';
  const id = createHash('sha256')
    .update(JSON.stringify([source, runId, runCreatedAt]))
    .digest('hex');
  const branch = 'experiments/' + id;
  git(source, 'switch', '-qc', branch);
  await fs.writeFile(path.join(source, 'flow.yaml'), 'snapshot');
  git(source, 'commit', '-qam', 'saved experiment');
  const experiment = { state: 'committed', branch, commit: git(source, 'rev-parse', 'HEAD') };
  const record = {
    runId,
    runCreatedAt,
    workspaceRoot: source,
    state: 'ready',
    experiment,
    changes: [{ path: 'flow.yaml', kind: 'modified' }],
    test: { status: 'not-run', reason: 'unconfigured' },
  };
  await fs.writeFile(path.join(reports, id + '.json'), JSON.stringify(record));
  git(source, 'worktree', 'add', '-q', '--detach', switched, baseCommit);
  const restarted = new RunEvidenceCollector(reports, async () => undefined);
  t.after(() => restarted.close());
  const [entry] = await restarted.listExperiments(switched);
  assert.equal(entry?.experimentId, id);
  assert.equal(entry.sourceCommit, baseCommit);
  assert.deepEqual(entry.changes, record.changes);
  assert.deepEqual(entry.test, record.test);
  assert.deepEqual((await restarted.commitExperiment(switched, runId, runCreatedAt, 'open')).experiment, experiment);
  assert.equal(git(switched, 'show', experiment.commit + ':flow.yaml'), 'snapshot');
  await fs.writeFile(
    path.join(reports, id + '.json'),
    JSON.stringify({ ...record, experiment: { state: 'ready', baseCommit, repository: source } }),
  );
  const [incomplete] = await restarted.listExperiments(switched);
  assert.equal(incomplete.experiment?.state, 'unavailable');
  assert.equal(incomplete.sourceCommit, baseCommit);
  const otherId = createHash('sha256')
    .update(JSON.stringify([switched, runId, runCreatedAt]))
    .digest('hex');
  await fs.writeFile(path.join(reports, otherId + '.json'), JSON.stringify({ ...record, workspaceRoot: switched }));
  const selected = await restarted.commitExperiment(source, runId, runCreatedAt, 'open', false, otherId);
  assert.deepEqual(selected.experiment, experiment);
  await assert.rejects(restarted.commitExperiment(source, runId, runCreatedAt, 'open', false, 'f'.repeat(64)));
});

test('keeps worktree experiments in the original project after removal and path reuse', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'saved-worktree-')));
  const source = path.join(root, 'source');
  const linked = path.join(root, 'worktree');
  const reports = path.join(root, 'reports');
  const collector = new RunEvidenceCollector(reports, async () => undefined);
  t.after(async () => {
    collector.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'flow.yaml'), 'workflow');
  commitFixture(source);
  git(source, 'worktree', 'add', '-q', '--detach', linked);
  const session = { id: 'manual', created_at_iso: '2026-12-03T08:00:00Z', project_dir: linked, state: 'idle' };
  const saved = await collector.saveManual(linked, session.id, session.created_at_iso, async () => session);
  git(source, 'worktree', 'remove', linked);
  git(source, 'clone', '-q', source, linked);
  assert.deepEqual(
    (await collector.listExperiments(source)).map(item => item.experimentId),
    [saved.experimentId],
  );
  const score = {
    runId: session.id,
    runCreatedAt: session.created_at_iso,
    total: 84,
    review: 'none' as const,
    scoredAt: session.created_at_iso,
    dimensions: [],
    config: { weights: {}, insightVersion: '1', scorerVersion: '1' },
  };
  await collector.saveScore(source, score, true, saved.experimentId);
  assert.equal((await collector.listExperiments(source))[0].scoreSnapshot?.total, 84);
  await assert.rejects(collector.saveScore(source, score, true, 'a'.repeat(64)));
  assert.deepEqual(await collector.listExperiments(linked), []);
  assert.equal(await collector.read(linked, session.id, session.created_at_iso), undefined);
  const origin = { ...session, project_dir: source };
  const first = await collector.saveManual(source, origin.id, origin.created_at_iso, async () => origin);
  await collector.saveScore(source, score, true, first.experimentId);
  await fs.rename(source, path.join(root, 'previous'));
  git(linked, 'clone', '-q', linked, source);
  assert.deepEqual(await collector.listExperiments(source), []);
  const replacement = await collector.saveManual(source, origin.id, origin.created_at_iso, async () => origin);
  assert.notEqual(replacement.experimentId, first.experimentId);
  assert.equal(replacement.scoreSnapshot, undefined);
  await assert.rejects(collector.saveScore(source, score, true, first.experimentId));
});

test('the first evaluation sticks across reloads in either save order until explicit update', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'score-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runCreatedAt = '2026-10-02T00:00:00Z';
  const reports = path.join(root, 'reports');
  const collector = new RunEvidenceCollector(reports, async run_id => ({
    run: {
      run_id,
      created_at: runCreatedAt,
      work_dir: root,
      status: 'completed',
      kind: 'workflow',
      format: 'graph-yaml@1',
      params: {},
      label: null,
      program_ref: 'a.yaml',
      max_parallel: null,
      pause_reason: null,
      finished_at: null,
      reopened_at: null,
      error: null,
      member_count: 2,
      running_count: 0,
    },
    sessions: [],
  }));
  for (const runId of ['first', 'second']) {
    const score = {
      runId,
      runCreatedAt,
      scoredAt: runCreatedAt,
      total: 78,
      dimensions: [],
      review: 'none' as const,
      config: { weights: {}, insightVersion: '1', scorerVersion: '1' },
    };
    if (runId === 'first') await collector.saveManual(root, runId, runCreatedAt);
    await collector.saveScore(root, score, false);
    if (runId === 'second')
      assert.equal((await collector.saveManual(root, runId, runCreatedAt)).scoreSnapshot?.total, 78);
    const reopened = new RunEvidenceCollector(reports, async () => undefined);
    const updated = { ...score, total: 84 };
    await reopened.saveScore(root, updated, false);
    assert.equal((await reopened.read(root, runId, runCreatedAt))?.scoreSnapshot?.total, 78);
    await reopened.saveScore(root, updated, true);
    assert.equal((await reopened.listExperiments(root)).find(r => r.runId === runId)?.scoreSnapshot?.total, 84);
  }
});

test('freezes saved inputs inside a nested workspace without changing the index or branch', async t => {
  const { freezeInput } = await import('../src/executionBackend/inputSnapshot');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'axcor-input-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sub = path.join(root, 'sub');
  await fs.mkdir(sub);
  await fs.writeFile(path.join(root, 'outside'), 'original');
  await fs.writeFile(path.join(sub, '.gitignore'), '*.ignore');
  await fs.writeFile(path.join(sub, 'removed'), 'original');
  const file = path.join(sub, 'workflow.yaml');
  await fs.writeFile(file, 'original');
  const base = commitFixture(root);
  await fs.writeFile(file, 'staged');
  git(root, 'add', '.');
  await fs.writeFile(file, 'saved');
  await fs.writeFile(path.join(root, 'outside'), 'not included');
  await fs.writeFile(path.join(sub, 'local.ignore'), 'ignored');
  await fs.writeFile(path.join(sub, 'new'), 'new input');
  await fs.unlink(path.join(sub, 'removed'));
  const paths = ['sub/new', 'sub/removed', 'sub/workflow.yaml'];
  const index = git(root, 'write-tree');
  const frozen = await freezeInput(sub, { base, paths });
  assert.equal(git(root, 'rev-parse', frozen + '^'), base);
  assert.equal(git(root, 'show', frozen + ':sub/workflow.yaml'), 'saved');
  assert.equal(git(root, 'show', frozen + ':sub/new'), 'new input');
  assert.equal(git(root, 'show', frozen + ':outside'), 'original');
  assert.equal(git(root, 'ls-tree', frozen, 'sub/removed', 'sub/local.ignore'), '');
  assert.equal(git(root, 'rev-parse', 'HEAD'), base);
  assert.equal(git(root, 'write-tree'), index);
  await fs.writeFile(path.join(sub, '.env'), 'sensitive');
  await assert.rejects(freezeInput(sub, { base, paths }), /changed/);
  await assert.rejects(freezeInput(sub, { base, paths: ['sub/.env', ...paths] }), /sensitive/);
});
