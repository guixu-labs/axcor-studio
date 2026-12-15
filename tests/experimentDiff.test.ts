import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { experimentDiff } from '../src/experimentDiff';
import { git } from '../src/workflowCheckout';
import type { LocalExperiment } from '../src/shared/runEvidence';

test('compares retained trees and pinned sources independently, refusing untracked selectors', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-diff-'));
  try {
    const repo = (...args: string[]) => git(root, args);
    await repo('init', '-q');
    const records: LocalExperiment[] = [];
    const write = (file: string, value: string) => writeFile(path.join(root, file), value);
    await mkdir(path.join(root, 'output'));
    const sides = [];
    for (const letter of ['a', 'b']) {
      await write('workflow.yaml', letter);
      await repo('add', 'workflow.yaml');
      await repo('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', letter);
      const source = await repo('rev-parse', 'HEAD');
      await write('output/same.txt', 'common');
      await write('output/[demo].txt', letter);
      await write('output/large', letter.repeat(65537));
      await repo('add', 'output');
      const snapshot = await repo('write-tree');
      await repo('restore', '--staged', 'output');
      const id = letter.repeat(64);
      records.push({
        runId: letter,
        runCreatedAt: letter,
        experimentId: id,
        workspaceRoot: root,
        baselineAt: letter,
        state: 'ready',
        sourceCommit: source,
        snapshotTree: snapshot,
      });
      sides.push({ id, runId: letter, createdAt: letter, source, snapshot });
    }
    const [a, b] = sides;
    const local = async () => records;
    const workflow = await experimentDiff(root, { a, b, target: 'workflow' }, local);
    assert.deepEqual(
      workflow.files.map(file => file.path),
      ['workflow.yaml'],
    );
    const request = { a, b, target: 'artifacts' as const };
    const remote = { execute: (args: string[]) => repo(...args) };
    const files = await experimentDiff(remote, request, local);
    assert.deepEqual(files.equal, ['output/same.txt']);
    assert.deepEqual(
      files.files.map(item => item.path),
      ['output/[demo].txt', 'output/large'],
    );
    const preview = await experimentDiff(root, { ...request, file: 'output/[demo].txt' }, local);
    assert.match(preview.files[0].diff!, /-a\n/);
    assert.equal((await experimentDiff(root, { ...request, file: 'output/large' }, local)).files[0].omitted, 'limit');
    await assert.rejects(experimentDiff(root, { ...request, file: 'workflow.yaml' }, local), /changed/);
    await assert.rejects(experimentDiff(root, { ...request, a: { ...a, snapshot: b.snapshot } }, local), /changed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
