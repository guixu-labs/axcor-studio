import assert from 'node:assert/strict';
import test from 'node:test';
import { rollbackNodes } from '../src/executionBackend/rollback';
import { rollbackState } from '../src/shared/graphRollback';
import type { RunEvent } from '../src/shared/protocol';

const first = { node_id: 'build', checkpoint_id: 'build-w1:scope_start:e2' };
const second = { node_id: 'test', checkpoint_id: 'test-w1:scope_start:e1' };

test('replays only current controller checkpoints and invalidates downstream scopes after rollback', () => {
  const event = (type: string, payload: unknown): RunEvent => ({
    type,
    payload,
    id: '1',
    runId: 'r',
    timestamp: '',
    source: 'run_events',
  });
  const history = (id: string, ref: string) =>
    event('node_history', { node_id: id, status: 'running', checkpoint: { ref } });
  const state = rollbackState('r', [
    history('build', 'build-w1:scope_start:e1'),
    history('test', second.checkpoint_id),
    event('nodes_rollback', { reset: ['build', 'test'], new_root_epoch: 3 }),
    history('build', first.checkpoint_id),
    history('bad', 'bad:terminal:e1'),
    { ...history('other', first.checkpoint_id), runId: 'elsewhere' },
    { ...history('session', first.checkpoint_id), source: 'events' },
    event('node_history', { node_id: 'build', status: 'passed' }),
  ]);
  assert.equal(state.rootEpoch, 3);
  assert.deepEqual([...state.checkpoints], [['build', first.checkpoint_id]]);
});

test('batch rollback uses one operation and polls its receipt', async t => {
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.ok(url.endsWith('/api/v1/runs/a%2Fb/driver/op'));
    assert.equal(options.method, 'POST');
    const body = JSON.parse(String(options.body));
    if (body.op === 'rollback_nodes') {
      assert.ok(body.args.client_op_id);
      delete body.args.client_op_id;
    }
    requests.push(body);
    return Response.json({ operation_id: 'op1', phase: requests.length === 1 ? 'pending' : 'succeeded' });
  });
  assert.equal(await rollbackNodes('a/b', [first, second], 3), 'op1');
  assert.deepEqual(requests, [
    {
      op: 'rollback_nodes',
      args: {
        expected_root_epoch: 3,
        targets: [
          { ...first, scope_id: 'build-w1', expected_epoch: 2 },
          { ...second, scope_id: 'test-w1', expected_epoch: 1 },
        ],
      },
    },
    { op: 'get_operation', args: { operation_id: 'op1' } },
  ]);
});

test('rejects invalid checkpoints locally and propagates asynchronous driver errors', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ operation_id: 'op2', phase: 'failed', error: 'scope changed' }),
  );
  await assert.rejects(rollbackNodes('r', [{ ...first, checkpoint_id: 'bad' }], 1), /Invalid/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(rollbackNodes('r', [first], 1), /scope changed/);
});
