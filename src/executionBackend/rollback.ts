import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { checkpointFields, type RollbackTarget } from '../shared/graphRollback';
import { backendRequest, executionWorkspaceSignal } from './http';

interface Operation {
  operation_id: string;
  phase: string;
  error?: string;
}

export async function rollbackNodes(runId: string, selection: RollbackTarget[], rootEpoch: number): Promise<string> {
  const targets = selection.map(checkpointFields);
  if (!targets.length || !Number.isSafeInteger(rootEpoch) || rootEpoch < 1)
    throw new Error('Invalid rollback request');
  const signal = executionWorkspaceSignal();
  const path = '/api/v1/runs/' + encodeURIComponent(runId) + '/driver/op';
  const single = targets.length === 1;
  let result = await backendRequest<Operation>('POST', path, {
    op: single ? 'rollback_node' : 'rollback_nodes',
    args: {
      client_op_id: randomUUID(),
      expected_root_epoch: rootEpoch,
      ...(single ? targets[0] : { targets }),
    },
  });
  const id = result?.operation_id;
  if (!id || typeof id !== 'string') throw new Error('Missing rollback operation ID');
  const deadline = Date.now() + 120_000;
  while (result?.operation_id === id) {
    if (result.phase === 'succeeded') return id;
    if (result.phase === 'failed') throw new Error(result.error || 'Rollback failed: ' + id);
    if (!['pending', 'retracting', 'abandoning', 'rebuilding'].includes(result.phase)) break;
    if (Date.now() >= deadline) throw new Error('Rollback status unknown after timeout: ' + id);
    await delay(500, undefined, { signal });
    signal.throwIfAborted();
    result = await backendRequest<Operation>('POST', path, { op: 'get_operation', args: { operation_id: id } });
  }
  throw new Error('Unexpected rollback response: ' + id);
}
