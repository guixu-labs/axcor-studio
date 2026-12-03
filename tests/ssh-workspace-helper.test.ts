import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
    await mkdir(path.join(scratch, '.git'));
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
    } finally {
      process.stdin.end();
      await exited;
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
