import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import { input, rm, temporaryWorkspace } from './collaboration-fixtures';

test('collaboration task store persists tasks, events, and controlled snapshots', async t => {
  const root = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  assert.equal(store.directory, path.join(await realpath(root), '.axcor', 'collaboration'));
  const task = await store.create(input(root));
  assert.equal(task.status, 'awaiting_approval');
  assert.equal((await store.list()).length, 1);

  const snapshot = await store.captureSnapshot(task.id, task.snapshot!);
  assert.equal(snapshot.files.length, 1);
  assert.equal(snapshot.files[0].redacted, true);
  const snapshotFile = path.join(
    store.directory,
    'tasks',
    task.id,
    'evidence',
    'snapshots',
    snapshot.id,
    'src',
    'src.ts',
  );
  assert.match(await readFile(snapshotFile, 'utf8'), /\[REDACTED\]/);
  assert.doesNotMatch(await readFile(snapshotFile, 'utf8'), /do-not-share/);
  assert.equal((await store.get(task.id))?.snapshotId, snapshot.id);
  assert.match(
    await readFile(path.join(store.directory, 'tasks', task.id, 'events.jsonl'), 'utf8'),
    /snapshot.captured/,
  );
  await symlink(path.join(root, 'src'), path.join(root, 'linked-src'));
  await assert.rejects(
    store.captureSnapshot(task.id, { ...task.snapshot!, paths: ['linked-src'] }),
    /symbolic links/,
  );
});

test('snapshot rejects nested links, binary input, and a redirected storage directory', async t => {
  const root = await temporaryWorkspace();
  const outside = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  assert.deepEqual(await store.list(), []);
  await symlink(outside, root + '/linked', 'junction');
  await symlink(outside, root + '/.axcor', 'junction');
  await assert.rejects(store.create(input(root)), /symbolic/);
  await rm(root + '/.axcor');
  const task = await store.create(input(root));
  await assert.rejects(
    store.captureSnapshot(task.id, { ...task.snapshot!, paths: ['linked/build.yaml'] }),
    /symbolic/,
  );
  await writeFile(root + '/src/src.ts', Buffer.from([0, 127]));
  await assert.rejects(store.captureSnapshot(task.id, task.snapshot!), /Binary/);
  await mkdir(root + '/sub');
  await writeFile(root + '/sub/build.yaml', 'name: local');
  const snapshot = await store.captureSnapshot(task.id, { ...task.snapshot!, paths: ['sub/build.yaml'] });
  assert.deepEqual(
    snapshot.files.map(f => f.path),
    ['sub/build.yaml'],
  );
});
