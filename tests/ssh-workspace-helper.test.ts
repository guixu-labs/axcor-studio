import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { test } from 'node:test';
import { validateRemoteConfig } from '../src/remoteWorkspace/sshWorkspace';

test('validates SSH config without allowing option injection or ambiguous paths', () => {
  assert.deepEqual(
    validateRemoteConfig({ host: 'me@dev-server', root: '/home/me/my project/', controllerPort: 18600 }),
    { host: 'me@dev-server', root: '/home/me/my project', controllerPort: 18600 },
  );
  for (const host of ['-F', 'dev;echo bad', '']) {
    assert.throws(() => validateRemoteConfig({ host, root: '/workspace', controllerPort: 18600 }), /SSH host/);
  }
  assert.throws(
    () => validateRemoteConfig({ host: 'dev', root: '/home/../etc', controllerPort: 18600 }),
    /directory/,
  );
  assert.throws(() => validateRemoteConfig({ host: 'dev', root: '/workspace', controllerPort: 70000 }), /port/);
});

const pythonAvailable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0;
const gitAvailable = spawnSync('git', ['--version']).status === 0;
test(
  'remote helper lists files, saves atomically, detects conflicts and rejects symlinks',
  { skip: !pythonAvailable },
  async () => {
    const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-helper-'));
    const file = path.join(scratch, 'workflow.yml');
    await writeFile(file, 'original');
    await mkdir(path.join(scratch, 'large', 'nested'), { recursive: true });
    await mkdir(path.join(scratch, 'sibling'));
    await mkdir(path.join(scratch, '.github', 'workflows'), { recursive: true });
    await mkdir(path.join(scratch, 'large', '.venv'));
    await mkdir(path.join(scratch, 'node_modules'));
    await mkdir(path.join(scratch, 'large', '.jj'));
    await writeFile(path.join(scratch, '.DS_Store'), '');
    await writeFile(path.join(scratch, '.axcor-save-temporary'), '');
    await writeFile(path.join(scratch, 'large', '.git'), 'gitdir: elsewhere');
    await writeFile(path.join(scratch, 'large', 'Thumbs.db'), '');
    await writeFile(path.join(scratch, 'large', 'nested', 'deep.md'), 'deep');
    await writeFile(path.join(scratch, '.github', 'workflows', 'ci.yml'), 'name: CI');
    await symlink(file, path.join(scratch, 'alias.yml'));
    const process = spawn('python3', ['remote/axcor-workspace-helper', '--stdio'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = once(process, 'exit');
    const replies = createInterface({ input: process.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    const events: { tree: boolean; paths: string[] | null }[] = [];
    const request = async (action: string, params: Record<string, unknown> = {}) => {
      process.stdin.write(JSON.stringify({ action, ...params }) + '\n');
      for (;;) {
        const line = await replies.next();
        assert.equal(line.done, false);
        const response = JSON.parse(line.value);
        if (response.event === 'files-changed') events.push(response);
        else return response;
      }
    };
    try {
      assert.deepEqual(await request('open', { root: scratch }), { value: scratch });
      if (gitAvailable) {
        assert.deepEqual(await request('list-versions'), { value: null });
        assert.deepEqual(await request('init-git'), { value: null });
        const versions = (await request('list-versions')).value;
        assert.equal(versions.commit, null);
        assert.ok(versions.changes.some((change: { path: string }) => change.path === 'workflow.yml'));
      }
      assert.deepEqual((await request('list')).value, [
        { name: '.github', path: '.github', type: 'dir' },
        { name: 'large', path: 'large', type: 'dir' },
        { name: 'node_modules', path: 'node_modules', type: 'dir' },
        { name: 'sibling', path: 'sibling', type: 'dir' },
        { name: 'workflow.yml', path: 'workflow.yml', type: 'file' },
      ]);
      assert.deepEqual((await request('list', { path: 'large' })).value, [
        { name: '.venv', path: 'large/.venv', type: 'dir' },
        { name: 'nested', path: 'large/nested', type: 'dir' },
      ]);
      assert.deepEqual((await request('list', { path: 'large/nested' })).value, [
        { name: 'deep.md', path: 'large/nested/deep.md', type: 'file' },
      ]);
      assert.deepEqual((await request('list', { path: '.github/workflows' })).value, [
        { name: 'ci.yml', path: '.github/workflows/ci.yml', type: 'file' },
      ]);
      assert.equal((await request('read', { path: '.github/workflows/ci.yml' })).value.content, 'name: CI');
      const hiddenFile = '.github/workflows/ci.yml';
      assert.match(
        (await request('rename', { path: hiddenFile, name: '../moved.yml' })).error,
        /valid file name|Invalid/,
      );
      assert.match((await request('delete', { path: 'alias.yml' })).error, /regular files/);
      await writeFile(path.join(scratch, '.github', 'workflows', 'exists.yml'), 'exists');
      assert.match((await request('rename', { path: hiddenFile, name: 'exists.yml' })).error, /already exists/);
      assert.equal((await request('read', { path: hiddenFile })).value.content, 'name: CI');
      assert.equal((await request('read', { path: '.github/workflows/exists.yml' })).value.content, 'exists');
      assert.deepEqual(await request('rename', { path: hiddenFile, name: 'CI.yml' }), { value: null });
      assert.ok((await readdir(path.join(scratch, '.github', 'workflows'))).includes('CI.yml'));
      assert.deepEqual(await request('delete', { path: '.github/workflows/CI.yml' }), { value: null });
      assert.ok((await request('read', { path: '.github/workflows/CI.yml' })).error);
      await mkdir(path.join(scratch, 'folder', 'nested'), { recursive: true });
      await writeFile(path.join(scratch, 'folder', 'nested', 'note.txt'), 'note');
      await symlink(path.join(scratch, 'sibling'), path.join(scratch, 'folder', 'link'));
      assert.match(
        (await request('rename', { path: 'folder', name: 'sibling', type: 'dir' })).error,
        /already exists/,
      );
      const beforeFolderRename = await request('read', { path: 'folder/nested/note.txt' });
      assert.deepEqual(await request('rename', { path: 'folder', name: 'renamed', type: 'dir' }), { value: null });
      assert.deepEqual(await request('read', { path: 'renamed/nested/note.txt' }), beforeFolderRename);
      assert.deepEqual(await request('delete', { path: 'renamed', type: 'dir' }), { value: null });
      assert.ok((await request('list', { path: 'renamed' })).error);
      assert.deepEqual(await request('list', { path: 'sibling' }), { value: [] });
      assert.ok((await request('list', { path: '../' })).error);
      const related = { path: 'workflow.yml', related: true };
      assert.equal((await request('read', related)).value.content, 'original');
      await link(file, path.join(scratch, 'twice.yml'));
      assert.ok((await request('read', related)).error);
      await rm(path.join(scratch, 'twice.yml'));
      const { value: original } = await request('read', { path: 'workflow.yml' });
      assert.equal(original.content, 'original');
      const { value: saved } = await request('write', {
        path: 'workflow.yml',
        content: '新内容',
        version: original.version,
      });
      assert.equal(await readFile(file, 'utf8'), '新内容');
      assert.notEqual(saved.version, original.version);
      assert.equal((await request('read', { path: 'workflow.yml' })).value.version, saved.version);
      if (globalThis.process.getuid?.() !== 0) {
        await chmod(file, 0o444);
        const readonly = (await request('read', { path: 'workflow.yml' })).value;
        assert.match(
          (await request('write', { path: 'workflow.yml', content: 'draft', version: readonly.version })).error,
          /Permission denied/,
        );
        await chmod(file, 0o644);
      }
      await writeFile(file, 'external edit');
      if (globalThis.process.platform === 'linux') {
        const deadline = Date.now() + 3_000;
        while (!events.some(event => event.paths?.includes('workflow.yml') && !event.tree) && Date.now() < deadline) {
          await request('root');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.ok(events.some(event => event.paths?.includes('workflow.yml') && !event.tree));
      }
      assert.match(
        (await request('write', { path: 'workflow.yml', content: 'draft', version: saved.version })).error,
        /changed/,
      );
      assert.equal(await readFile(file, 'utf8'), 'external edit');
      for (const invalid of ['../workflow.yml', 'alias.yml', '/etc/passwd']) {
        assert.ok((await request('program', { path: invalid })).error);
        assert.ok((await request('read', { path: invalid })).error);
      }
      assert.deepEqual(await request('program', { path: 'workflow.yml' }), { value: file });
      const create = (path: string) => request('create-workflow', { path, content: '新工作流' });
      const created = (await create('large/nested/test.YAML')).value;
      assert.equal(created.content, '新工作流');
      assert.ok(created.version);
      assert.deepEqual((await request('read', { path: 'large/nested/test.YAML' })).value, created);
      assert.match((await create('workflow.yml')).error, /already exists/);
      assert.equal(await readFile(file, 'utf8'), 'external edit');
      await symlink(path.join(scratch, 'large'), path.join(scratch, 'link'));
      for (const invalid of ['../escape.yml', 'alias.yml', 'link/alias.yml', '.git/bad.yml', 'README.md']) {
        assert.ok((await create(invalid)).error);
      }
      assert.ok((await create('large/plan.workflow.MD')).value);
      assert.ok((await create('runner.WORKFLOW.py')).value);
      await writeFile(path.join(scratch, 'large', '.jj', 'private.yml'), '');
      await writeFile(path.join(scratch, 'node_modules', 'library.yml'), '');
      await writeFile(path.join(scratch, 'large', '.venv', 'package.workflow.py'), '');
      await writeFile(path.join(scratch, 'large/nested/test.YAML'), 'workflow: test\nnodes: [{id: x}]');
      await create('draft.workflow.yml');
      assert.deepEqual((await request('list-workflows')).value, [
        'draft.workflow.yml',
        'large/nested/test.YAML',
        'large/plan.workflow.MD',
        'runner.WORKFLOW.py',
      ]);
      assert.deepEqual(await request('create', { path: 'created', type: 'dir' }), { value: null });
      const entry = { path: 'created/new.txt', type: 'file' };
      assert.deepEqual(await request('create', entry), { value: null });
      assert.equal(await readFile(path.join(scratch, entry.path), 'utf8'), '');
      assert.ok((await request('create', entry)).error);
    } finally {
      process.stdin.end();
      await exited;
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  'remote helper opens and reuses a worktree while retaining the source edits',
  {
    skip: !pythonAvailable || !gitAvailable,
  },
  async () => {
    const scratch = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-helper-git-'));
    const repository = path.join(scratch, 'repository');
    const workspace = path.join(repository, 'component');
    const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
    await mkdir(workspace, { recursive: true });
    const child = spawn('python3', ['remote/axcor-workspace-helper', '--stdio'], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, XDG_DATA_HOME: path.join(scratch, 'data') },
    });
    const exited = once(child, 'exit');
    const replies = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    const request = async (action: string, fields: Record<string, unknown>) => {
      child.stdin.write(JSON.stringify({ action, ...fields }) + '\n');
      const line = await replies.next();
      assert.equal(line.done, false);
      return JSON.parse(line.value);
    };
    try {
      git('init', '-q', '--initial-branch=main');
      assert.deepEqual(await request('open', { root: workspace }), { value: workspace });
      assert.deepEqual(await request('list-versions', {}), {
        value: { commit: null, branch: 'main', workspacePrefix: 'component/', refs: [], commits: [], changes: [] },
      });
      assert.deepEqual(await request('init-git', {}), { value: null });
      assert.equal(git('-C', workspace, 'rev-parse', '--show-toplevel'), repository);
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.test');
      await writeFile(path.join(workspace, 'historical.yml'), 'original workflow');
      await writeFile(path.join(workspace, 'dependency.txt'), 'historical dependency');
      const change = (staged: boolean, path = 'component/dependency.txt') => request('git-change', { path, staged });
      assert.ok((await change(false, 'component/../outside')).error);
      assert.ok((await change(false, 'outside')).error);
      assert.ok((await change(false, 'component/')).error);
      assert.deepEqual(await change(false), { value: null });
      assert.equal(git('diff', '--cached', '--name-only'), 'component/dependency.txt');
      assert.ok((await change(false)).error);
      assert.deepEqual(await change(true), { value: null });
      assert.equal(git('diff', '--cached', '--name-only'), '');
      assert.equal(await readFile(path.join(workspace, 'dependency.txt'), 'utf8'), 'historical dependency');
      assert.equal((await request('stage-changes', {})).error, undefined);
      const staging = (await request('list-versions', {})).value;
      assert.equal(staging.changes.length, 2);
      assert.ok(staging.changes.every((entry: { staged: boolean }) => entry.staged));
      assert.deepEqual(await request('commit-version', { message: 'first workflow', tag: 'release-v1' }), {
        value: {},
      });
      const commit = git('rev-parse', 'HEAD');
      assert.equal(git('rev-parse', 'refs/tags/release-v1'), commit);
      git('rm', '-q', 'component/historical.yml');
      git('commit', '-qm', 'remove historical workflow');
      const current = git('rev-parse', 'HEAD');
      await writeFile(path.join(workspace, 'dependency.txt'), 'current draft');
      const hook = path.join(repository, '.git', 'hooks', 'post-checkout');
      await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o700 });

      const versions = (await request('list-versions', {})).value;
      assert.equal(versions.commit, current);
      assert.deepEqual(
        versions.refs.find((ref: { name: string }) => ref.name === 'release-v1'),
        { kind: 'tag', name: 'release-v1', commit },
      );
      assert.equal(versions.commits.length, 2);
      assert.ok((await request('checkout-version', { kind: 'tag', name: '--help' })).error);
      const switched = await request('checkout-version', { kind: 'tag', name: 'release-v1' });
      const checkout = switched.value as string;
      assert.ok(checkout && checkout !== workspace);
      assert.deepEqual(await request('root', {}), { value: checkout });
      assert.equal((await request('list-versions', {})).value.commit, commit);
      assert.equal((await request('read', { path: 'historical.yml' })).value.content, 'original workflow');
      assert.equal(await readFile(path.join(workspace, 'dependency.txt'), 'utf8'), 'current draft');
      assert.equal(git('rev-parse', 'HEAD'), current);
      assert.deepEqual(await request('checkout-version', { kind: 'branch', name: versions.branch }), {
        value: workspace,
      });
      assert.deepEqual(await request('checkout-version', { kind: 'commit', name: commit }), { value: checkout });
    } finally {
      child.stdin.end();
      await exited;
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
