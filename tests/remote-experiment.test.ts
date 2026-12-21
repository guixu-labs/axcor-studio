import { RemoteEvidence } from '../src/executionBackend/remoteEvidence';
import { fetchProjectGitRemote } from '../src/workflowCheckout';
import { listSharedExperiments, readSharedExperimentFile } from '../src/sharedExperiments';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test(
  'remote experiment survives helper restart and Git GC without executing legacy commands',
  { skip: process.platform === 'win32' },
  async t => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'studio-experiment-'));
    const home = await mkdtemp(path.join(await realpath(tmpdir()), 'studio-home-'));
    t.after(async () => {
      for (const dir of [root, home]) await rm(dir, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.org');
    await writeFile(path.join(root, 'workflow.yml'), 'name: test');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'first');
    const source = git('rev-parse', 'HEAD');
    const run = { runId: 'same', runCreatedAt: '2026-10-01' };
    const experiments = await readFile('remote/experiments.py', 'utf8');
    const helper = (await readFile('remote/axcor-workspace-helper', 'utf8')).replace(
      '# EXPERIMENTS',
      () => experiments,
    );
    function request(action: string, fields = {}, project = root) {
      const input = [
        { action: 'open', root: project },
        { action: 'experiment', operation: action, environment: 'ssh', scope: 'fixture', ...run, ...fields },
      ];
      const reply = JSON.parse(
        execFileSync('python3', ['-c', helper, '--stdio'], {
          input: input.map(row => JSON.stringify(row) + '\n').join(''),
          env: { ...process.env, HOME: home },
          encoding: 'utf8',
        })
          .trim()
          .split('\n')[1],
      );
      assert.ok(!reply.error, reply.error);
      return reply.value;
    }
    await writeFile(path.join(root, 'workflow.yml'), 'name: draft');
    await writeFile(path.join(root, 'input.txt'), 'remote input');
    const input = { base: source, paths: ['input.txt', 'workflow.yml'] };
    assert.throws(() => request('prepare', { input: { ...input, paths: ['workflow.yml'] } }), /changed/);
    const frozen = request('prepare', { path: 'workflow.yml', input });
    assert.equal(frozen.program, 'name: draft');
    assert.equal(frozen.inputBaseCommit, source);
    assert.equal(git('rev-parse', frozen.source + '^'), source);
    assert.equal(await readFile(path.join(frozen.directory, 'input.txt'), 'utf8'), 'remote input');
    assert.equal(git('rev-parse', 'HEAD'), source);
    assert.equal(git('diff', '--cached'), '');
    request('discard', { token: frozen.token });
    await rm(path.join(root, 'input.txt'));
    await writeFile(path.join(root, 'workflow.yml'), 'name: test');
    const linked = path.join(home, 'linked');
    git('worktree', 'add', '--detach', linked, 'HEAD');
    const score = { ...run, total: 78 };
    request('score', { environment: 'docker', score });
    const manual = request('save', { environment: 'docker', status: 'completed' });
    assert.equal(request('read', { environment: 'docker' }, linked)?.experimentId, manual.experimentId);
    const sub = path.join(linked, 'sub');
    await mkdir(sub);
    assert.equal(request('read', { environment: 'docker' }, sub), null);
    assert.equal(manual.executionEnvironment, 'docker');
    assert.equal(manual.scoreSnapshot.total, 78);
    request('score', { environment: 'docker', score: { ...score, total: 84 } });
    assert.equal(request('read', { environment: 'docker' }).scoreSnapshot.total, 78);
    assert.throws(
      () => request('score', { environment: 'docker', score, replace: true, experimentId: 'a'.repeat(64) }),
      /different experiment/,
    );
    request('score', {
      environment: 'docker',
      score: { ...score, total: 84 },
      replace: true,
      experimentId: manual.experimentId,
    });
    assert.equal(request('list', { environment: 'docker' })[0].scoreSnapshot.total, 84);
    assert.equal(manual.snapshotTree, undefined);
    assert.equal(request('save', { environment: 'docker' }).experimentId, manual.experimentId);
    const started = request('prepare', {
      runName: 'First trial',
      path: 'workflow.yml',
      command: 'echo testing; echo test > accepted',
    });
    const artifacts = { include: ['output/**'], exclude: [] };
    request('configure', { token: started.token, artifacts });
    await writeFile(path.join(started.directory, 'generated'), 'output');
    request('recover', { runs: [{ ...run, directory: started.directory, runtime: 'workflow' }] });
    assert.equal(request('read').state, 'collecting');
    request('finish', { directory: started.directory, outcome: 'completed' });
    let report = request('read');
    for (let i = 0; i < 60 && report.state === 'collecting'; i++) {
      await delay(100);
      report = request('read');
    }
    assert.equal(report.state, 'ready', report.error);
    assert.equal(report.test, undefined);
    assert.doesNotMatch(git('ls-tree', '--name-only', report.snapshotTree), /accepted/);
    assert.deepEqual(
      report.changes.map((change: { path: string }) => change.path),
      ['generated'],
    );
    assert.match(report.changes[0].diff, /\+output/);
    assert.equal(report.sourceCommit, source);
    assert.equal(request('list').length, 1);
    const [summary] = request('list', { summariesOnly: true });
    assert.equal(summary.sourceCommit, source);
    assert.deepEqual(summary.artifacts, artifacts);
    assert.equal(summary.runName, 'First trial');
    assert.deepEqual(summary.summary, { artifacts: 1 });
    assert.equal(summary.test, undefined);
    assert.equal(summary.changes, undefined);
    assert.equal(request('list', { environment: 'docker', summariesOnly: true })[0].scoreSnapshot.total, 84);
    assert.equal(request('read', { scope: 'another' }), null);
    assert.throws(
      () => request('commit', { experimentId: manual.experimentId, message: 'wrong environment' }),
      /different experiment/,
    );
    assert.deepEqual(request('list', { environment: 'docker' }), [
      { ...manual, scoreSnapshot: { ...score, total: 84 } },
    ]);
    assert.equal(git('worktree', 'list', '--porcelain').includes(started.directory), false);
    assert.equal(git('branch', '--list', 'experiments/*'), '');
    const session = { runId: 'session' };
    const sandbox = request('prepare', { command: 'echo once >> counter' });
    request('register', { ...session, token: sandbox.token });
    const sessionId = request('read', session).experimentId;
    assert.equal(request('read', session).state, 'awaiting-end');
    const blocked = path.join(root, '.git', 'refs', 'axcor', 'experiments', sessionId);
    await writeFile(blocked, 'locked');
    request('finish', { ...session, directory: sandbox.directory, outcome: 'completed' });
    assert.equal(request('read', session).retryable, true);
    await assert.rejects(readFile(path.join(sandbox.directory, 'counter'), 'utf8'), { code: 'ENOENT' });
    await rm(blocked);
    request('retry', session);
    const retried = request('read', session);
    assert.equal(retried.experimentId, sessionId);
    assert.equal(retried.sessionEnded, true);
    assert.doesNotMatch(git('ls-tree', '--name-only', retried.snapshotTree), /counter/);
    assert.equal(git('worktree', 'list').includes(sandbox.directory), false);
    git('gc', '--prune=now');
    const target = path.join(home, 'target.git');
    const reader = path.join(home, 'reader');
    git('init', '--bare', '-q', target);
    git('remote', 'add', 'origin', target);
    const author = new RemoteEvidence(root, async (action, fields) => request(action, fields));
    assert.deepEqual(await author.remotes(), ['origin']);
    const preview = () => author.share(run.runId, run.runCreatedAt, 'origin', report.experimentId);
    await assert.rejects(preview, /SOURCE_UNPUBLISHED/);
    git('push', '-q', 'origin', 'HEAD:refs/heads/main');
    git('clone', '-q', '-b', 'main', target, reader);
    request('score', {
      score: {
        ...score,
        scoredAt: run.runCreatedAt,
        review: 'none',
        transcript: 'private-session',
        dimensions: Array.from({ length: 6 }, (_, i) => ({ id: 'D' + (i + 1), score: 78, status: 'ok' })),
        config: { weights: {}, insightVersion: '1', scorerVersion: '1' },
      },
    });
    const draft = await preview();
    assert.ok(typeof draft !== 'string');
    assert.equal(draft.report.scoreSnapshot?.total, 78);
    assert.equal(draft.report.executionEnvironment, 'ssh');
    assert.equal(git('branch', '--list', 'experiments/*'), '');
    assert.equal(git('ls-remote', 'origin', 'refs/heads/experiments/*'), '');
    const publish = (fingerprint = draft.fingerprint) =>
      author.share(run.runId, run.runCreatedAt, 'origin', report.experimentId, { fingerprint, logs: [] });
    await assert.rejects(publish('invalid'), /preview/);
    assert.equal(await publish(), 'published');
    assert.equal(await publish(), 'already-shared');
    await fetchProjectGitRemote(reader, 'origin');
    const { records } = await listSharedExperiments(reader, 'origin');
    assert.equal(records.length, 1);
    assert.equal(records[0].report.id, report.experimentId);
    assert.equal(records[0].report.scoreSnapshot?.total, 78);
    const remoteReader = new RemoteEvidence(reader, async (action, fields) => request(action, fields, reader));
    git('push', '-q', 'origin', 'HEAD:refs/heads/experiments/aaaaaaaaaaaa');
    await fetchProjectGitRemote(remoteReader.git, 'origin');
    const team = await listSharedExperiments(remoteReader.git, 'origin');
    assert.equal(team.records[0].report.executionEnvironment, 'ssh');
    assert.match(team.unreadable[0].reason, /report/);
    assert.equal(
      await readSharedExperimentFile(remoteReader.git, 'origin', report.experimentId, records[0].tip, 'generated'),
      'output',
    );
    git('remote', 'add', 'invalid', path.join(home, 'SECRET'));
    await assert.rejects(fetchProjectGitRemote(author.git, 'invalid'), error => {
      assert.match(String(error), /fetch.*repository/i);
      assert.doesNotMatch(String(error), /SECRET/);
      return true;
    });
    assert.doesNotMatch(git('show', records[0].tip + ':report.json'), /private-session/);
    const saved = request('commit', { message: 'restore' });
    assert.equal(git('show', saved.experiment.commit + ':generated'), 'output');
    assert.equal(git('rev-parse', saved.experiment.commit + '^'), source);
    // A path-only record can be restored only when this clone still retains its Git refs.
    const oldHash = (...parts: string[]) =>
      createHash('sha256').update(JSON.stringify(parts).replaceAll(',', ', ')).digest('hex');
    const oldScope = oldHash('ssh', 'fixture', root);
    const legacy = path.join(home, '.local/state/axcor-studio/experiments', oldScope);
    await mkdir(legacy);
    const oldId = oldHash(oldScope, 'legacy', run.runCreatedAt);
    const old = { ...report, runId: 'legacy', experimentId: oldId, projectIdentity: undefined };
    await writeFile(path.join(legacy, oldId + '.json'), JSON.stringify({ report: old }));
    git('update-ref', 'refs/axcor/experiments/' + oldId + '/source', source);
    git('update-ref', 'refs/axcor/experiments/' + oldId + '/tree', report.snapshotTree);
    assert.equal(request('read', { runId: 'legacy' })?.experimentId, oldId);
    assert.equal(request('read', { runId: 'legacy' }, linked)?.experimentId, oldId);
    await rename(path.join(root, '.git'), path.join(home, 'old-git'));
    git('init', '-q');
    assert.deepEqual(request('list'), []);
    assert.equal(request('read', { environment: 'docker' }), null);
  },
);
