import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  git,
  listWorkspaceVersions,
  commitWorkspaceVersion,
  checkoutWorkspaceVersion,
  pullWorkspaceBranch,
} from '../src/workflowCheckout';
import { commitFiles, commitDiff, previewGitChange, applyGitChange } from '../src/gitChanges';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-index-'));
  await git(root, ['init', '-q']);
  await git(root, ['config', 'core.autocrlf', 'false']);
  await git(root, ['config', 'user.name', 'Test']);
  await git(root, ['config', 'user.email', 'test@example.org']);
  return root;
}

test('stages literal paths before first commit, including inside a workspace subfolder', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sub = path.join(root, '流程');
  await mkdir(sub);
  // A literal pathspec must not select the sibling that matches the glob.
  const literal = process.platform === 'win32' ? '[ab]' : '*';
  for (const name of [literal, 'a']) await writeFile(path.join(sub, name), 'new\n');
  const item = { path: '流程/' + literal, staged: false };
  assert.match((await previewGitChange(sub, item))!.hunks[0], /\+new/);
  await applyGitChange(sub, item);
  assert.equal(await git(root, ['ls-files', '-z']), item.path + '\0');
  await applyGitChange(sub, { ...item, staged: true });
  assert.equal(await git(root, ['ls-files']), '');
  for (const file of ['other', '流程/../other', '流程/', '流程/.git/config'])
    await assert.rejects(applyGitChange(sub, { ...item, path: file }));
});

test('selects, reverses and revalidates individual hunks without touching worktree content', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sub = path.join(root, 'work');
  await mkdir(sub);
  const item = { path: 'work/test file', staged: false };
  const file = path.join(root, item.path);
  const original = Array.from({ length: 25 }, (_, i) => 'line ' + i).join('\n');
  await writeFile(file, original);
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'base']);
  const changed = 'added\n' + original + ' end';
  await writeFile(file, changed);
  const preview = (await previewGitChange(sub, item))!;
  assert.equal(preview.hunks.length, 2);
  assert.ok(preview.partial);
  const change = { ...item, hunk: 1, fingerprint: preview.fingerprint };
  await applyGitChange(sub, change);
  assert.equal(await git(root, ['show', ':' + item.path]), original + ' end');
  await assert.rejects(applyGitChange(sub, change));
  const staged = { ...item, staged: true };
  const cached = (await previewGitChange(sub, staged))!;
  await applyGitChange(sub, { ...staged, hunk: 0, fingerprint: cached.fingerprint });
  assert.equal(await git(root, ['diff', '--cached']), '');
  assert.equal(await readFile(file, 'utf8'), changed);
  await writeFile(file, changed + ' later');
  await assert.rejects(applyGitChange(sub, change));
  await rm(file);
  assert.equal((await previewGitChange(sub, item))?.partial, false);
  await applyGitChange(sub, item);
  assert.equal(await git(root, ['ls-files']), '');
});

test('binary changes support whole-file staging only', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const item = { path: '-file', staged: false };
  await writeFile(path.join(root, item.path), Buffer.from([0, 1, 2]));
  assert.equal(await previewGitChange(root, item), null);
  await applyGitChange(root, item);
  assert.equal(await previewGitChange(root, { ...item, staged: true }), null);
});

test('discard only changes the reviewed unstaged hunk and cannot undo a staged change', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const item = { path: 'job.yaml', staged: false };
  const file = path.join(root, item.path);
  const base = Array.from({ length: 20 }, (_, i) => 'value: ' + i + '\n').join('');
  await writeFile(file, base);
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'Initial']);
  const staged = 'name: job\n' + base;
  await writeFile(file, staged);
  await git(root, ['add', '.']);
  const keep = staged.replace('value: 0', 'value: 100');
  await writeFile(file, keep + 'end: true\n');
  const { fingerprint } = (await previewGitChange(root, item))!;
  const request = { ...item, hunk: 1, fingerprint, discard: true };
  await assert.rejects(applyGitChange(root, { ...request, staged: true }));
  await applyGitChange(root, request);
  assert.equal(await readFile(file, 'utf8'), keep);
  assert.equal(await git(root, ['show', ':job.yaml']), staged.trim());
  await assert.rejects(applyGitChange(root, request));
});

test('a commit refuses external restaging even if the file list did not change', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'file.txt');
  await writeFile(file, 'first');
  await git(root, ['add', '.']);
  const snapshot = (await listWorkspaceVersions(root))?.stagedSnapshot;
  assert.ok(snapshot);
  await writeFile(file, 'second');
  await git(root, ['add', '.']);
  await assert.rejects(commitWorkspaceVersion(root, 'stale', undefined, undefined, snapshot), /staged changes/);
  assert.equal(await git(root, ['rev-list', '--all', '--count']), '0');
});

test('creates a separate branch worktree at the reviewed HEAD and leaves edits alone', async t => {
  const root = await fixture();
  const storage = await mkdtemp(path.join(tmpdir(), 'git-branch-test-'));
  t.after(() => Promise.all([root, storage].map(dir => rm(dir, { recursive: true, force: true }))).then(() => {}));
  const file = path.join(root, 'example');
  await writeFile(file, 'original');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'base']);
  const head = await git(root, ['rev-parse', 'HEAD']);
  await writeFile(file, 'staged');
  await git(root, ['add', '.']);
  await writeFile(file, 'working');
  const create = (branch: string, from = head) =>
    checkoutWorkspaceVersion(root, 'new-branch', branch, storage, undefined, from);
  await assert.rejects(create('bad name'));
  await assert.rejects(create('feat/test', '0'.repeat(40)));
  const folder = await create('feat/test');
  await assert.rejects(create('feat/test'));
  assert.equal(await readFile(path.join(folder, 'example'), 'utf8'), 'original');
  assert.equal(await git(folder, ['branch', '--show-current']), 'feat/test');
  assert.equal(await git(root, ['show', ':example']), 'staged');
  assert.equal(await readFile(file, 'utf8'), 'working');
});

test('pull fast-forwards a clean same-name branch and refuses dirt, stale HEAD and divergence', async t => {
  const root = await fixture();
  const source = await fixture();
  t.after(async () => {
    for (const dir of [root, source]) await rm(dir, { recursive: true, force: true });
  });
  const publish = async (content: string) => {
    await writeFile(path.join(source, 'example'), content);
    await git(source, ['add', '.']);
    await git(source, ['commit', '-qm', content]);
  };
  await git(source, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await publish('base');
  await git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await git(root, ['remote', 'add', 'origin', source]);
  await git(root, ['pull', '-q', 'origin', 'main']);
  const head = () => git(root, ['rev-parse', 'HEAD']);
  const base = await head();
  const pull = (sha: string) => pullWorkspaceBranch(root, 'origin', 'main', sha);
  await publish('second');
  await writeFile(path.join(root, 'draft'), 'unsaved');
  await assert.rejects(pull(base), /stash/);
  await rm(path.join(root, 'draft'));
  await pull(base);
  assert.equal(await readFile(path.join(root, 'example'), 'utf8'), 'second');
  await assert.rejects(pull(base), /branch changed/);
  await publish('third');
  await git(root, ['commit', '--allow-empty', '-qm', 'local']);
  const before = await head();
  await assert.rejects(pull(before));
  assert.equal(await head(), before);
  const remote = (await listWorkspaceVersions(root))?.remotes?.[0];
  assert.equal(remote?.ahead, 1);
  assert.equal(remote?.behind, 1);
});

test('commit review is scoped to the workspace and uses saved history instead of the working copy', async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sub = path.join(root, 'flows');
  await mkdir(sub);
  const name = 'a [1].yaml';
  await writeFile(path.join(root, 'outside'), 'hidden');
  await writeFile(path.join(sub, name), 'workflow: base\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-qm', 'base']);
  const head = await git(root, ['rev-parse', 'HEAD']);
  await writeFile(path.join(sub, name), 'workflow: later\n');
  assert.deepEqual(await commitFiles(sub, head), [name]);
  assert.match((await commitDiff(sub, head, name))![0], /\+workflow: base/);
  await assert.rejects(commitDiff(sub, head, '../outside'));
  await assert.rejects(commitFiles(root, '--all'));
});
