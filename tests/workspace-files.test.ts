import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listWorkspaceDirectory, mutateLocalWorkspaceEntry } from '../src/workspaceFiles';

test('lists only direct children in directory-first order with VS Code default exclusions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-tree-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const directory of ['src/.vscode', 'node_modules/pkg', '.venv', '.git', 'src/.svn', '.hg', '.jj']) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }
  for (const file of [
    'workflow.md',
    'node_modules/pkg/index.js',
    'src/.vscode/settings.json',
    '.DS_Store',
    'src/Thumbs.db',
    'src/.git',
  ]) {
    await fs.writeFile(path.join(root, file), '');
  }

  assert.deepEqual(
    (await listWorkspaceDirectory(root)).map(node => node.path),
    ['.venv', 'node_modules', 'src', 'workflow.md'],
  );
  assert.deepEqual(await listWorkspaceDirectory(root, 'src'), [
    { name: '.vscode', path: 'src/.vscode', type: 'dir' },
  ]);
  assert.deepEqual(await listWorkspaceDirectory(root, 'src/.vscode'), [
    { name: 'settings.json', path: 'src/.vscode/settings.json', type: 'file' },
  ]);
});

test('matches excluded names with the platform casing rules', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-case-tree-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'THUMBS.DB'), '');
  const ignoreCase = process.platform === 'darwin' || process.platform === 'win32';
  assert.deepEqual(
    (await listWorkspaceDirectory(root)).map(node => node.path),
    ignoreCase ? [] : ['THUMBS.DB'],
  );
});

test('tolerates a missing root', async () => {
  assert.deepEqual(await listWorkspaceDirectory('/nonexistent/workspace'), []);
});

test('renames and deletes a regular file without replacing an existing entry', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-file-actions-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.md');
  const existing = path.join(root, 'existing.md');
  await fs.writeFile(source, 'source');
  await fs.writeFile(existing, 'existing');
  await fs.mkdir(path.join(root, 'folder'));
  await assert.rejects(
    mutateLocalWorkspaceEntry(root, { path: 'source.md', type: 'file' }, 'existing.md'),
    /already exists/,
  );
  await assert.rejects(
    mutateLocalWorkspaceEntry(root, { path: 'source.md', type: 'file' }, 'folder'),
    /already exists/,
  );
  assert.equal(await fs.readFile(source, 'utf8'), 'source');
  assert.equal(await fs.readFile(existing, 'utf8'), 'existing');
  await mutateLocalWorkspaceEntry(root, { path: 'source.md', type: 'file' }, 'Source.md');
  assert.ok((await fs.readdir(root)).includes('Source.md'));
  assert.ok(!(await fs.readdir(root)).includes('source.md'));
  await mutateLocalWorkspaceEntry(root, { path: 'Source.md', type: 'file' }, 'renamed.md');
  const renamed = path.join(root, 'renamed.md');
  assert.equal(await fs.readFile(renamed, 'utf8'), 'source');
  await mutateLocalWorkspaceEntry(root, { path: 'renamed.md', type: 'file' });
  await assert.rejects(fs.stat(renamed), { code: 'ENOENT' });
  await assert.rejects(mutateLocalWorkspaceEntry(root, { path: 'folder', type: 'file' }), /regular files/);
});

test('file mutations reject links instead of following them', { skip: process.platform === 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-file-links-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'folder'));
  await fs.writeFile(path.join(root, 'folder', 'target.txt'), 'target');
  await fs.symlink(path.join(root, 'folder', 'target.txt'), path.join(root, 'file-link'));
  await fs.symlink(path.join(root, 'folder'), path.join(root, 'folder-link'));
  await assert.rejects(mutateLocalWorkspaceEntry(root, { path: 'file-link', type: 'file' }), /regular files/);
  await assert.rejects(
    mutateLocalWorkspaceEntry(root, { path: 'folder-link/target.txt', type: 'file' }),
    /Symbolic links/,
  );
  assert.equal(await fs.readFile(path.join(root, 'folder', 'target.txt'), 'utf8'), 'target');
});

test('renames and recursively deletes a folder without replacing an existing folder', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-folder-actions-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'source', 'nested'), { recursive: true });
  await fs.writeFile(path.join(root, 'source', 'nested', 'note.txt'), 'note');
  await fs.mkdir(path.join(root, 'exists'));
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(root, 'exists'), path.join(root, 'source', 'link'));
  }
  const folder = { path: 'source', type: 'dir' } as const;
  await assert.rejects(mutateLocalWorkspaceEntry(root, folder, 'exists'), /already exists/);
  await assert.rejects(mutateLocalWorkspaceEntry(root, { path: '.', type: 'dir' }), /outside the workspace/);
  await mutateLocalWorkspaceEntry(root, folder, 'renamed');
  assert.equal(await fs.readFile(path.join(root, 'renamed', 'nested', 'note.txt'), 'utf8'), 'note');
  await mutateLocalWorkspaceEntry(root, { path: 'renamed', type: 'dir' });
  assert.deepEqual(await fs.readdir(root), ['exists']);
});
