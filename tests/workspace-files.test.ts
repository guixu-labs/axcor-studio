import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listWorkspaceDirectory, mutateLocalWorkspaceFile } from '../src/workspaceFiles';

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
  await assert.rejects(mutateLocalWorkspaceFile(root, 'source.md', 'existing.md'), /already exists/);
  await assert.rejects(mutateLocalWorkspaceFile(root, 'source.md', 'folder'), /already exists/);
  assert.equal(await fs.readFile(source, 'utf8'), 'source');
  assert.equal(await fs.readFile(existing, 'utf8'), 'existing');
  await mutateLocalWorkspaceFile(root, 'source.md', 'Source.md');
  assert.ok((await fs.readdir(root)).includes('Source.md'));
  assert.ok(!(await fs.readdir(root)).includes('source.md'));
  await mutateLocalWorkspaceFile(root, 'Source.md', 'renamed.md');
  const renamed = path.join(root, 'renamed.md');
  assert.equal(await fs.readFile(renamed, 'utf8'), 'source');
  await mutateLocalWorkspaceFile(root, 'renamed.md');
  await assert.rejects(fs.stat(renamed), { code: 'ENOENT' });
  await assert.rejects(mutateLocalWorkspaceFile(root, 'folder'), /regular files/);
});

test('file mutations reject links instead of following them', { skip: process.platform === 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-file-links-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'folder'));
  await fs.writeFile(path.join(root, 'folder', 'target.txt'), 'target');
  await fs.symlink(path.join(root, 'folder', 'target.txt'), path.join(root, 'file-link'));
  await fs.symlink(path.join(root, 'folder'), path.join(root, 'folder-link'));
  await assert.rejects(mutateLocalWorkspaceFile(root, 'file-link'), /regular files/);
  await assert.rejects(mutateLocalWorkspaceFile(root, 'folder-link/target.txt'), /Symbolic links/);
  assert.equal(await fs.readFile(path.join(root, 'folder', 'target.txt'), 'utf8'), 'target');
});
