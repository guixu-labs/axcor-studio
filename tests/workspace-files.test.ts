import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createLocalWorkspaceEntry,
  createWorkflowFile,
  listWorkflowFiles,
  listWorkspaceDirectory,
  mutateLocalWorkspaceEntry,
} from '../src/workspaceFiles';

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
  await fs.mkdir(path.join(root, '.axcor/collaboration/tasks'), { recursive: true });
  await fs.writeFile(path.join(root, '.axcor/collaboration/tasks/private.yaml'), 'saved snapshot');
  await fs.writeFile(path.join(root, '.axcor/config.json'), '{}');
  assert.deepEqual(
    (await listWorkspaceDirectory(root, '.axcor')).map(node => node.name),
    ['config.json'],
  );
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
  const graph = 'workflow: train\nnodes:\n  - id: run';
  for (const [file, text] of Object.entries({
    'FUNDING.yml': 'github: example',
    'ci.yml': 'name: ci\njobs: {}',
    'nested.yml': 'config:\n  workflow: train\n  nodes: [{id: x}]',
    'wrong.yaml': 'workflow: x\nnodes: [{}]',
    'bad.yaml': 'workflow: train\nnodes: [',
    'workflow-controller.yaml': graph,
  }))
    await fs.writeFile(path.join(root, file), text);
  await fs.mkdir(path.join(root, '.claude'));
  await fs.writeFile(path.join(root, '.claude/plugin.yaml'), graph);
  const paths = ['demo.yml', 'draft.workflow.YML', 'nested/任务.YAML', 'plan.workflow.MD', 'run.WORKFLOW.py'];
  for (const file of paths) {
    const content = !file.toLowerCase().includes('.workflow.') ? graph : '示例';
    assert.deepEqual(await createWorkflowFile(root, file, content), { content });
    await assert.rejects(createWorkflowFile(root, file, 'replaced'), /already exists/);
    assert.equal(await fs.readFile(path.join(root, file), 'utf8'), content);
  }
  assert.deepEqual(await listWorkflowFiles(root), paths);
  const race = await Promise.allSettled(['first', 'second'].map(text => createWorkflowFile(root, 'race.yml', text)));
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(race.filter(result => result.status === 'rejected').length, 1);
});

test('creates empty entries without replacing files or escaping the workspace', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-create-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const create = (path: string, type: 'file' | 'dir') => createLocalWorkspaceEntry(root, { path, type });
  await create('nested', 'dir');
  await create('nested/file', 'file');
  const file = path.join(root, 'nested/file');
  assert.equal(await fs.readFile(file, 'utf8'), '');
  await fs.writeFile(file, 'preserve');
  await assert.rejects(create('nested/file', 'file'), /already exists/);
  assert.equal(await fs.readFile(file, 'utf8'), 'preserve');
  await assert.rejects(create('nested', 'dir'), /already exists/);
  await assert.rejects(create('../outside', 'file'), /Invalid/);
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
