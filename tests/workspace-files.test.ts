import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listWorkspaceDirectory } from '../src/workspaceFiles';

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
