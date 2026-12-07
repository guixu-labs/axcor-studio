import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareGitCheckout } from '../src/workflowCheckout';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('checks out a historical workflow and its tracked inputs without changing the open workspace', async t => {
  const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-workflow-checkout-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const repo = path.join(scratch, 'repo');
  const workspace = path.join(repo, 'flows');
  const storage = path.join(scratch, 'run-checkouts');
  await mkdir(workspace, { recursive: true });
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'axcor@example.invalid');
  git(repo, 'config', 'user.name', 'Axcor Test');
  git(repo, 'remote', 'add', 'origin', 'https://name:secret@example.invalid/team/repo.git?token=secret#private');
  await writeFile(path.join(workspace, 'workflow.yaml'), 'old workflow');
  await writeFile(path.join(workspace, 'agent.md'), 'old dependency');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'add workflow');
  git(repo, 'tag', '-a', 'release-v1', '-m', 'release');
  const commit = git(repo, 'rev-parse', 'HEAD');

  await rm(path.join(workspace, 'workflow.yaml'));
  git(repo, 'add', '-u');
  git(repo, 'commit', '-m', 'remove workflow from current branch');
  await writeFile(path.join(workspace, 'agent.md'), 'unsaved dependency');
  const currentCommit = git(repo, 'rev-parse', 'HEAD');
  const branch = git(repo, 'symbolic-ref', 'HEAD');
  const hookDirectory = path.join(scratch, 'hooks');
  await mkdir(hookDirectory);
  await writeFile(path.join(hookDirectory, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  git(repo, 'config', 'core.hooksPath', hookDirectory);

  const prepared = await prepareGitCheckout(workspace, path.join(workspace, 'workflow.yaml'), 'release-v1', storage);
  assert.ok(prepared.programPath);
  assert.equal(path.basename(prepared.workspacePath), 'flows');
  assert.equal(path.relative(prepared.workspacePath, prepared.programPath), 'workflow.yaml');
  assert.deepEqual(prepared.version, {
    kind: 'commit',
    repository: 'https://example.invalid/team/repo.git',
    path: 'flows/workflow.yaml',
    commit,
    executionDirectory: prepared.workspacePath,
  });
  assert.equal(await readFile(prepared.programPath, 'utf8'), 'old workflow');
  assert.equal(await readFile(path.join(prepared.workspacePath, 'agent.md'), 'utf8'), 'old dependency');
  assert.equal(git(prepared.workspacePath, 'rev-parse', 'HEAD'), commit);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), currentCommit);
  assert.equal(git(repo, 'symbolic-ref', 'HEAD'), branch);
  assert.equal(await readFile(path.join(workspace, 'agent.md'), 'utf8'), 'unsaved dependency');
  await assert.rejects(readFile(path.join(workspace, 'workflow.yaml')), { code: 'ENOENT' });
});

test('rejects paths outside the selected workspace and historical symlink sources', async t => {
  const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-workflow-checkout-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const repo = path.join(scratch, 'repo');
  const workspace = path.join(repo, 'flows');
  const storage = path.join(scratch, 'run-checkouts');
  await mkdir(workspace, { recursive: true });
  await mkdir(storage);
  git(repo, 'init');
  await writeFile(path.join(repo, 'outside.yaml'), 'example');
  await symlink('../outside.yaml', path.join(workspace, 'workflow.yaml'));
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Axcor Test', '-c', 'user.email=axcor@example.invalid', 'commit', '-m', 'fixture');

  await assert.rejects(prepareGitCheckout(workspace, '../outside.yaml', 'HEAD', storage), /inside the selected/);
  await assert.rejects(
    prepareGitCheckout(workspace, path.join(repo, 'outside.yaml'), 'HEAD', storage),
    /outside the selected/,
  );
  await assert.rejects(prepareGitCheckout(workspace, 'workflow.yaml', 'HEAD', storage), /not a regular file/);
  assert.deepEqual(await readdir(storage), []);
});

test('removes a checkout when Git attributes change the workflow file bytes', async t => {
  const repo = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-workflow-attributes-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const storage = path.join(repo, 'run-checkouts');
  git(repo, 'init');
  await writeFile(path.join(repo, '.gitattributes'), 'workflow.yaml text eol=crlf\n');
  await writeFile(path.join(repo, 'workflow.yaml'), 'name: example\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Axcor Test', '-c', 'user.email=axcor@example.invalid', 'commit', '-m', 'fixture');

  await assert.rejects(prepareGitCheckout(repo, 'workflow.yaml', 'HEAD', storage), /changed the workflow file/);
  assert.equal(
    git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter(line => line.startsWith('worktree ')).length,
    1,
  );
  assert.deepEqual(await readdir(storage), []);
});
