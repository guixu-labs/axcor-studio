import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { TaskMonitor } from '../src/collaboration/taskMonitor';
import type { CollaborationTask } from '../src/shared/collaboration';
import { input } from './collaboration-fixtures';

function queued(): CollaborationTask {
  return {
    ...input('/workspace'),
    protocolVersion: 2,
    id: 'collab_1',
    status: 'queued',
    updatedAt: 'initial',
    createdAt: 'initial',
    conclusions: [],
    evidence: [],
    delivery: { revision: 1, cancelling: false, manifestHash: '', expiresAt: '', receipt: '' },
  };
}

test('monitor backs off during outages, resets after recovery and stops on completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  const current = queued();
  const offline = { ...current, error: 'offline', updatedAt: 'offline' };
  const running = { ...current, status: 'running' as const, updatedAt: 'running' };
  const completed = { ...current, status: 'completed' as const, updatedAt: 'done' };
  const replies = [offline, offline, running, completed];
  const updates: string[] = [];
  const monitor = new TaskMonitor(
    { refresh: async () => replies.shift()! },
    () => true,
    task => updates.push(task.updatedAt),
  );
  monitor.watch(current);
  monitor.watch(current);
  await tick(2000);
  assert.deepEqual(updates, ['offline']);
  await tick(3999);
  assert.equal(replies.length, 3);
  await tick(1);
  assert.equal(replies.length, 2);
  await tick(7999);
  assert.deepEqual(updates, ['offline']);
  await tick(1);
  assert.deepEqual(updates, ['offline', 'running']);
  await tick(2000);
  await tick(60_000);
  assert.deepEqual(updates, ['offline', 'running', 'done']);
});

test('workspace switch, explicit stop and manual cancellation all supersede an in-flight poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const action of ['switch', 'stop', 'cancel']) {
    const task = queued();
    let active = true;
    let polls = 0;
    let notifications = 0;
    const monitor = new TaskMonitor(
      {
        refresh: async () => {
          polls++;
          return { ...task, updatedAt: 'late' };
        },
      },
      () => active,
      () => {
        notifications++;
      },
    );
    monitor.watch(task);
    t.mock.timers.tick(2000);
    if (action === 'switch') active = false;
    if (action === 'stop') monitor.stop();
    if (action === 'cancel') monitor.watch({ ...task, status: 'cancelled' });
    await setImmediate();
    t.mock.timers.tick(60_000);
    assert.equal(notifications, 0);
    assert.equal(polls, 1);
  }
});
