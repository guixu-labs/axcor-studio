import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  assertLiveSharedExperiment,
  listSharedExperiments,
  publishSharedExperiment,
  previewSharedExperiment,
  getFetchedSharedExperiment,
  sharingDestination,
  updateSharedExperimentInsight,
  writeSharedExperimentTip,
} from '../src/sharedExperiments';
import { fetchProjectGitRemote, git } from '../src/workflowCheckout';

test('adds an Insight reference to the same experiment without replacing its report or snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axcor-shared-insight-'));
  try {
    const bare = join(root, 'project.git');
    const author = join(root, 'author');
    const reader = join(root, 'reader');
    await git(root, ['init', '--bare', bare]);
    await git(root, ['clone', bare, author]);
    await git(author, ['config', 'user.name', 'Experiment Author']);
    await git(author, ['config', 'user.email', 'author@example.test']);
    await git(author, ['commit', '--allow-empty', '-m', 'source']);
    const sourceCommit = await git(author, ['rev-parse', 'HEAD']);
    await git(author, ['push', 'origin', 'HEAD:refs/heads/source']);
    await git(author, ['commit', '--allow-empty', '-m', 'snapshot', '-m', 'Axcor-Experiment: ' + 'a'.repeat(64)]);
    const snapshotCommit = await git(author, ['rev-parse', 'HEAD']);
    const id = 'a'.repeat(64);
    const report = {
      schemaVersion: 1 as const,
      id,
      sourceCommit,
      snapshotCommit,
      runId: 'test-run',
      runCreatedAt: '2026-12-09T01:00:00Z',
      outcome: 'completed' as const,
      test: {
        status: 'not-run' as const,
        reason: 'start-failed' as const,
        detail: 'spawn /private/tmp/author/shell ENOENT',
      },
      standaloneLogs: [],
    };
    const scoreSnapshot = {
      runId: report.runId,
      runCreatedAt: report.runCreatedAt,
      total: 78,
      scoredAt: '2026-12-09T02:00:00Z',
      dimensions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'].map(id => ({
        id,
        score: 78,
        status: 'scored',
        reason: 'PRIVATE',
      })),
      review: 'none' as const,
      transcript: 'PRIVATE',
      config: {
        insightVersion: '1.0.10',
        scorerVersion: 'v3.0',
        weights: { D2: 1 },
        profile: { id: 'standard', name: 'Standard', evidence: 'PRIVATE' },
        definitions: ['PRIVATE'],
      },
    };
    const evidence = {
      ...report,
      workspaceRoot: author,
      state: 'ready' as const,
      baselineAt: report.runCreatedAt,
      experiment: { state: 'committed' as const, branch: 'snapshot', commit: snapshotCommit },
      scoreSnapshot,
    };
    const proposed = await previewSharedExperiment(author, 'origin', evidence, id);
    assert.equal(proposed.report.scoreSnapshot?.total, 78);
    assert.doesNotMatch(JSON.stringify(proposed), /PRIVATE/);
    for (const invalid of [{ total: 101 }, { runId: 'other' }, { scoredAt: 'wrong' }, { dimensions: [] }]) {
      await assert.rejects(
        previewSharedExperiment(
          author,
          'origin',
          { ...evidence, scoreSnapshot: { ...scoreSnapshot, ...invalid } },
          id,
        ),
        /Invalid shared experiment report/,
      );
    }
    const tip = await writeSharedExperimentTip(author, { ...report, scoreSnapshot });
    const ref = 'refs/heads/experiments/' + id;
    await git(author, ['push', 'origin', tip + ':' + ref]);
    await git(root, ['clone', '-b', 'source', bare, reader]);
    await git(reader, ['config', 'remote.origin.receivepack', 'false']);
    await assert.rejects(git(reader, ['push', 'origin', 'HEAD:refs/heads/reader']));
    await fetchProjectGitRemote(reader, 'origin');
    const before = (await listSharedExperiments(reader, 'origin')).records[0];
    assert.equal(before.insight, undefined);
    assert.equal(before.report.scoreSnapshot?.total, 78);
    assert.doesNotMatch(await git(reader, ['show', tip + ':report.json']), /PRIVATE/);
    assert.deepEqual(before.report.scoreSnapshot?.config.weights, { D2: 1 });
    const preview = { ...before, fingerprint: 'confirmed', optionalLogs: [] };
    const confirmation = { fingerprint: preview.fingerprint, logs: [] };
    assert.equal(await publishSharedExperiment(author, 'origin', preview, confirmation), 'already-shared');
    assert.equal(await git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/experiments/']), ref);
    assert.deepEqual(before.report.test, { status: 'not-run', reason: 'start-failed', detail: 'ENOENT' });
    const reviewed = await previewSharedExperiment(
      author,
      'origin',
      { ...evidence, scoreSnapshot: { ...scoreSnapshot, total: 84 } },
      id,
    );
    await assert.rejects(
      publishSharedExperiment(author, 'origin', reviewed, { fingerprint: reviewed.fingerprint, logs: [] }),
      /AXCOR_EXPERIMENT_CONFLICT/,
    );
    const pointer = {
      schemaVersion: 1 as const,
      lakeIdentity: 'f'.repeat(64),
      sid: 'portable-id',
      recording: 'native' as const,
    };
    const signal = new AbortController().signal;
    const destination = await sharingDestination(reader, 'origin');
    await assertLiveSharedExperiment(reader, 'origin', before, destination, signal);
    const after = await updateSharedExperimentInsight(
      author,
      'origin',
      before,
      pointer,
      new AbortController().signal,
    );
    assert.equal(
      await git(author, ['rev-parse', after.tip + ':report.json']),
      await git(author, ['rev-parse', tip + ':report.json']),
    );
    assert.equal(
      (await updateSharedExperimentInsight(author, 'origin', before, pointer, new AbortController().signal)).tip,
      after.tip,
    );
    await assert.rejects(
      updateSharedExperimentInsight(
        author,
        'origin',
        before,
        { ...pointer, sid: 'different' },
        new AbortController().signal,
      ),
      /AXCOR_EXPERIMENT_CONFLICT/,
    );
    assert.equal((await listSharedExperiments(reader, 'origin')).records[0].tip, before.tip);
    await assert.rejects(
      assertLiveSharedExperiment(reader, 'origin', before, destination, signal),
      /AXCOR_EXPERIMENT_CONFLICT/,
    );
    await fetchProjectGitRemote(reader, 'origin');
    assert.deepEqual((await listSharedExperiments(reader, 'origin')).records[0], {
      ...before,
      tip: after.tip,
      insight: pointer,
    });
    const shortRef = 'refs/heads/experiments/' + id.slice(0, 12);
    await git(bare, ['update-ref', shortRef, after.tip]);
    await fetchProjectGitRemote(reader, 'origin');
    assert.equal((await listSharedExperiments(reader, 'origin')).records.length, 1);
    await git(author, ['commit', '--allow-empty', '-m', 'alternate source']);
    const alternate = await git(author, ['rev-parse', 'HEAD']);
    await git(author, ['commit', '--allow-empty', '-m', 'alternate snapshot']);
    const other = await writeSharedExperimentTip(author, {
      ...report,
      sourceCommit: alternate,
      snapshotCommit: await git(author, ['rev-parse', 'HEAD']),
    });
    await git(author, ['push', '--force', 'origin', other + ':' + shortRef]);
    await fetchProjectGitRemote(reader, 'origin');
    const conflicts = (await listSharedExperiments(reader, 'origin')).records;
    assert.deepEqual(new Set(conflicts.map(item => item.tip)), new Set([other, after.tip]));
    assert.equal((await getFetchedSharedExperiment(reader, 'origin', id, other)).report.sourceCommit, alternate);
    await git(bare, ['update-ref', shortRef, after.tip]);
    await git(bare, ['update-ref', '-d', ref]);
    await fetchProjectGitRemote(reader, 'origin');
    const [short] = (await listSharedExperiments(reader, 'origin')).records;
    assert.equal(short.report.id, id);
    await assertLiveSharedExperiment(reader, 'origin', short, destination, signal);
    const collision = id.slice(0, 12) + 'b'.repeat(52);
    await assert.rejects(getFetchedSharedExperiment(reader, 'origin', collision, after.tip));
    await assert.rejects(
      publishSharedExperiment(
        author,
        'origin',
        { ...preview, report: { ...preview.report, id: collision } },
        confirmation,
      ),
      /AXCOR_EXPERIMENT_CONFLICT/,
    );
    assert.equal(await git(bare, ['rev-parse', shortRef]), after.tip);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
