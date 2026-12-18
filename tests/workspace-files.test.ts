import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowFile, listWorkflowFiles, listWorkspaceDirectory } from '../src/workspaceFiles';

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

test('keeps the explorer tolerant but reports unavailable workspaces during workflow search', async () => {
  assert.deepEqual(await listWorkspaceDirectory('/nonexistent/workspace'), []);
  await assert.rejects(listWorkflowFiles('/nonexistent/workspace'), { code: 'ENOENT' });
});

test('discovers workflow candidates and creates files exclusively inside existing directories', async t => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-workflows-'));
  const root = path.join(scratch, 'workspace');
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'nested/.git'), { recursive: true });
  for (const file of ['notes.md', 'run.py', 'nested/.git/index.yaml', 'ignored.yml.bak']) {
    await fs.writeFile(path.join(root, file), '');
  }
  await fs.symlink(scratch, path.join(root, 'alias'), 'junction');
  for (const dependency of ['node_modules', '.venv', '.tox', '__pycache__']) {
    await fs.mkdir(path.join(root, 'nested', dependency));
    await fs.writeFile(path.join(root, 'nested', dependency, 'ignore.yaml'), '');
  }
  await assert.rejects(createWorkflowFile(root, 'large.yaml', '字'.repeat(700000)), /2 MiB/);
  for (const file of [
    '../escape.yml',
    'a/../escape.yml',
    '/a.yml',
    'nested/.git/hidden.yml',
    'notes.md',
    'run.py',
    'missing/child.yaml',
    'alias/out.yml',
    'C:\\test.yml',
  ]) {
    await assert.rejects(createWorkflowFile(root, file, 'test'));
  }
  await assert.rejects(fs.stat(path.join(scratch, 'out.yml')), { code: 'ENOENT' });
  const paths = ['demo.yml', 'nested/任务.YAML', 'plan.workflow.MD', 'run.WORKFLOW.py'];
  for (const file of paths) {
    assert.deepEqual(await createWorkflowFile(root, file, '示例'), { content: '示例' });
    await assert.rejects(createWorkflowFile(root, file, 'replaced'), /already exists/);
    assert.equal(await fs.readFile(path.join(root, file), 'utf8'), '示例');
  }
  assert.deepEqual(await listWorkflowFiles(root), paths);
  const race = await Promise.allSettled(['first', 'second'].map(text => createWorkflowFile(root, 'race.yml', text)));
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(race.filter(result => result.status === 'rejected').length, 1);
});
