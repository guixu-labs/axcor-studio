import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  checkoutWorkspaceVersion,
  commitWorkspaceVersion,
  fetchProjectGitRemote,
  git as workspaceGit,
  initWorkspaceGit,
  listWorkspaceVersions,
  prepareGitCheckout,
  removeGitWorktree,
  RUN_EVIDENCE_WORKTREES,
  stageWorkspaceChanges,
} from '../src/workflowCheckout';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('loads Git credential helpers from the launch environment in isolated development mode', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-git-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const config = path.join(home, '.config');
  const customConfig = path.join(root, 'config');
  const isolated = path.join(root, 'isolated');
  await Promise.all([
    mkdir(path.join(config, 'git'), { recursive: true }),
    mkdir(path.join(customConfig, 'git'), {
      recursive: true,
    }),
    mkdir(isolated),
  ]);
  await writeFile(
    path.join(config, 'git', 'config'),
    '[credential "https://fixture.invalid"]\n\thelper = default-home\n',
  );
  await writeFile(
    path.join(customConfig, 'git', 'config'),
    '[credential "https://fixture.invalid"]\n\thelper = custom-xdg\n',
  );

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: isolated,
    XDG_CONFIG_HOME: isolated,
    AXCOR_STUDIO_GIT_HOME: home,
  };
  const args = ['config', '--get-urlmatch', 'credential.helper', 'https://fixture.invalid'];
  assert.equal(await workspaceGit(root, args, env), 'default-home');
  assert.equal(
    await workspaceGit(root, args, { ...env, AXCOR_STUDIO_GIT_XDG_CONFIG_HOME: customConfig }),
    'custom-xdg',
  );
});

test('opens and reuses version worktrees without switching or cleaning the source workspace', async t => {
  const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-version-worktrees-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const repo = path.join(scratch, 'original');
  const workspace = path.join(repo, 'flows');
  const storage = path.join(scratch, 'worktrees');
  await mkdir(workspace, { recursive: true });
  git(repo, 'init', '--initial-branch=main');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  await writeFile(path.join(workspace, 'program.yaml'), 'first');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'first');
  const first = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'tag', 'v1');
  git(repo, 'branch', 'candidate');
  await writeFile(path.join(workspace, 'program.yaml'), 'second');
  git(repo, 'commit', '-am', 'second');
  const second = git(repo, 'rev-parse', 'HEAD');
  await writeFile(path.join(workspace, 'program.yaml'), 'source draft');
  git(repo, 'add', '.');

  const evidence = await prepareGitCheckout(workspace, undefined, first, RUN_EVIDENCE_WORKTREES);
  const version = await checkoutWorkspaceVersion(workspace, 'tag', 'v1', storage).finally(() =>
    removeGitWorktree(evidence.worktree),
  );
  assert.notEqual(version, evidence.workspacePath);
  assert.notEqual(version, workspace);
  assert.equal(path.basename(version), 'flows');
  assert.equal(git(version, 'rev-parse', 'HEAD'), first);
  assert.equal(await readFile(path.join(version, 'program.yaml'), 'utf8'), 'first');
  assert.equal(git(workspace, 'rev-parse', 'HEAD'), second);
  assert.equal(git(workspace, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(workspace, 'diff', '--cached', '--name-only'), 'flows/program.yaml');

  await writeFile(path.join(version, 'program.yaml'), 'version draft');
  assert.equal(await checkoutWorkspaceVersion(workspace, 'commit', first, storage), version);
  assert.equal(await readFile(path.join(version, 'program.yaml'), 'utf8'), 'version draft');
  assert.equal(await checkoutWorkspaceVersion(version, 'branch', 'main', storage), workspace);
  const candidate = await checkoutWorkspaceVersion(workspace, 'branch', 'candidate', storage);
  assert.notEqual(candidate, version);
  assert.equal(git(candidate, 'symbolic-ref', '--short', 'HEAD'), 'candidate');
  assert.equal(await checkoutWorkspaceVersion(version, 'branch', 'candidate', storage), candidate);
});

test('initializes a plain workspace and reuses its repository when opened from a subdirectory', async t => {
  const repo = await mkdtemp(path.join(tmpdir(), 'axcor-init-git-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const workspace = path.join(repo, 'flows');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'workflow.yaml'), 'workflow: first\n');

  assert.equal(await listWorkspaceVersions(repo), null);
  assert.deepEqual(await readdir(repo), ['flows']);
  await initWorkspaceGit(repo);
  const versions = await listWorkspaceVersions(repo);
  assert.equal(versions?.commit, null);
  assert.deepEqual(versions?.changes, [
    { path: 'flows/workflow.yaml', status: '??', staged: false, unstaged: true, inWorkspace: true },
  ]);
  await initWorkspaceGit(workspace);
  assert.equal((await listWorkspaceVersions(workspace))?.workspacePrefix, 'flows/');
  assert.deepEqual(await readdir(workspace), ['workflow.yaml']);
});

test('preserves invalid Git metadata and reports it as a Git error', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-invalid-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marker = path.join(root, '.git');
  await mkdir(marker);
  await assert.rejects(listWorkspaceVersions(root), /\.git entry/);
  await assert.rejects(initWorkspaceGit(root), /\.git entry/);
  assert.deepEqual(await readdir(marker), []);
});

test('lists an unborn branch and retains versions on other refs', async t => {
  const repo = await mkdtemp(path.join(tmpdir(), 'axcor-unborn-branch-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  git(repo, 'init', '--initial-branch=main');
  assert.deepEqual(await listWorkspaceVersions(repo), {
    commit: null,
    branch: 'main',
    refs: [],
    commits: [],
    changes: [],
  });

  git(
    repo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-m',
    'first',
  );
  const commit = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'branch', 'candidate');
  git(
    repo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'tag',
    '-a',
    'release-v1',
    '-m',
    'Release',
  );
  const versions = await listWorkspaceVersions(repo);
  assert.ok(versions);
  assert.deepEqual(versions.commits, [
    { commit, subject: 'first', committedAt: git(repo, 'log', '-1', '--format=%cI') },
  ]);
  assert.deepEqual(
    versions.refs.find(ref => ref.kind === 'tag'),
    { kind: 'tag', name: 'release-v1', commit },
  );
  git(repo, 'branch', '-d', 'candidate');
  git(repo, 'tag', '-d', 'release-v1');
  git(repo, 'switch', '--orphan', 'draft');
  assert.deepEqual(await listWorkspaceVersions(repo), {
    commit: null,
    branch: 'draft',
    refs: [{ kind: 'branch', name: 'main', commit }],
    commits: versions.commits,
    changes: [],
  });
});

test('stages only the selected workspace and commits on a named branch after detached checkout', async t => {
  const repo = await mkdtemp(path.join(tmpdir(), 'axcor-commit-version-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  git(repo, 'init', '--initial-branch=main');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'user.email', 'fixture@example.test');
  const workspace = path.join(repo, 'flows');
  await mkdir(workspace);
  const workflow = path.join(workspace, 'workflow.yaml');
  await writeFile(workflow, 'workflow: first\n');
  await writeFile(path.join(repo, 'outside.md'), 'outside');
  await stageWorkspaceChanges(workspace);
  assert.deepEqual((await listWorkspaceVersions(workspace))?.changes, [
    { path: 'flows/workflow.yaml', status: 'A ', staged: true, unstaged: false, inWorkspace: true },
    { path: 'outside.md', status: '??', staged: false, unstaged: true, inWorkspace: false },
  ]);
  await commitWorkspaceVersion(workspace, 'first version');
  assert.equal(git(repo, 'tag', '--list'), '');
  assert.equal(git(repo, 'show', 'HEAD:flows/workflow.yaml'), 'workflow: first');
  assert.equal(git(repo, 'status', '--porcelain'), '?? outside.md');

  git(repo, 'switch', '--detach');
  await writeFile(workflow, 'workflow: second\n');
  await stageWorkspaceChanges(workspace);
  await assert.rejects(commitWorkspaceVersion(workspace, 'second version'), /valid branch name/);
  assert.deepEqual(await commitWorkspaceVersion(workspace, 'second version', 'workflow-v2', 'v2.0.0'), {});
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'workflow-v2');
  assert.equal(git(repo, 'show', 'main:flows/workflow.yaml'), 'workflow: first');
  assert.equal(git(repo, 'show', 'HEAD:flows/workflow.yaml'), 'workflow: second');
  const second = git(repo, 'rev-parse', 'HEAD');
  assert.equal(git(repo, 'rev-parse', 'refs/tags/v2.0.0'), second);

  await writeFile(workflow, 'workflow: third\n');
  await stageWorkspaceChanges(workspace);
  await assert.rejects(commitWorkspaceVersion(workspace, 'third version', undefined, 'v2.0.0'), /already exists/);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), second);
  assert.equal(git(repo, 'diff', '--cached', '--name-only'), 'flows/workflow.yaml');

  const hook = path.join(repo, '.git', 'hooks', 'post-commit');
  await writeFile(hook, '#!/bin/sh\ngit tag -- concurrent-tag main\n', { mode: 0o700 });
  const result = await commitWorkspaceVersion(workspace, 'third version', undefined, 'concurrent-tag');
  assert.match(result.tagError ?? '', /already exists/);
  assert.equal(git(repo, 'rev-parse', 'HEAD^'), second);
  assert.equal(git(repo, 'rev-parse', 'refs/tags/concurrent-tag'), git(repo, 'rev-parse', 'main'));

  await writeFile(workflow, 'workflow: fourth\n');
  await stageWorkspaceChanges(workspace);
  await writeFile(hook, '#!/bin/sh\ngit switch --quiet main\n');
  assert.deepEqual(await commitWorkspaceVersion(workspace, 'fourth version', undefined, 'v4.0.0'), {});
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(repo, 'rev-parse', 'refs/tags/v4.0.0'), git(repo, 'rev-parse', 'workflow-v2'));
});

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
    tags: ['release-v1'],
    sourceDirectory: await realpath(workspace),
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

test('refreshes and prunes fetched refs without changing previously opened worktrees', async t => {
  const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-fetched-refs-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const origin = path.join(scratch, 'remote.git');
  const author = path.join(scratch, 'author');
  const reviewer = path.join(scratch, 'reviewer');
  const storage = path.join(scratch, 'worktrees');
  git(scratch, 'init', '--bare', '--initial-branch=main', origin);
  git(scratch, 'clone', origin, author);
  git(author, 'config', 'user.name', 'Fixture');
  git(author, 'config', 'user.email', 'fixture@example.test');
  await writeFile(path.join(author, 'workflow.yaml'), 'workflow: base');
  git(author, 'add', '.');
  git(author, 'commit', '-m', 'Base');
  git(author, 'push', 'origin', 'main');
  git(scratch, 'clone', origin, reviewer);

  git(author, 'switch', '-c', 'candidate');
  await writeFile(path.join(author, 'workflow.yaml'), 'workflow: first');
  git(author, 'commit', '-am', 'First candidate');
  const first = git(author, 'rev-parse', 'HEAD');
  git(author, 'tag', 'v1');
  git(author, 'push', 'origin', 'candidate', 'refs/tags/v1');
  await fetchProjectGitRemote(reviewer, 'origin');
  const checkout = await checkoutWorkspaceVersion(reviewer, 'remote-branch', 'candidate', storage, 'origin', first);

  await writeFile(path.join(author, 'workflow.yaml'), 'workflow: second');
  git(author, 'commit', '-am', 'Second candidate');
  const second = git(author, 'rev-parse', 'HEAD');
  git(author, 'push', 'origin', 'candidate', ':refs/tags/v1');
  await fetchProjectGitRemote(reviewer, 'origin');
  const versions = await listWorkspaceVersions(reviewer);
  assert.deepEqual(
    versions?.remotes?.[0]?.refs.filter(ref => ref.name !== 'main'),
    [{ kind: 'remote-branch', name: 'candidate', commit: second }],
  );
  await assert.rejects(
    checkoutWorkspaceVersion(reviewer, 'remote-branch', 'candidate', storage, 'origin', first),
    /selected Git version changed/,
  );
  assert.equal(await readFile(path.join(checkout, 'workflow.yaml'), 'utf8'), 'workflow: first');
  assert.equal(await checkoutWorkspaceVersion(reviewer, 'remote-commit', first, storage, 'origin'), checkout);

  git(reviewer, 'replace', first, second);
  await writeFile(path.join(checkout, 'workflow.yaml'), 'reviewer draft');
  const experiment = await checkoutWorkspaceVersion(reviewer, 'commit', first, storage, 'origin', first, true);
  assert.notEqual(experiment, checkout);
  assert.equal(await readFile(path.join(experiment, 'workflow.yaml'), 'utf8'), 'workflow: first');
  assert.equal(await readFile(path.join(checkout, 'workflow.yaml'), 'utf8'), 'reviewer draft');

  git(author, 'push', 'origin', ':refs/heads/candidate');
  await fetchProjectGitRemote(reviewer, 'origin');
  await assert.rejects(
    checkoutWorkspaceVersion(reviewer, 'remote-commit', first, storage, 'origin'),
    /not in a fetched branch or version tag/,
  );
});
