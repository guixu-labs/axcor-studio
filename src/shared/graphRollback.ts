import type { RunEvent } from './protocol';
import { eventPayloadRecord as record } from './run';

export interface RollbackTarget {
  node_id: string;
  checkpoint_id: string;
}

export function checkpointFields({ node_id, checkpoint_id }: RollbackTarget) {
  const match = typeof checkpoint_id === 'string' && /^(.+):scope_start:e([1-9]\d*)$/.exec(checkpoint_id);
  if (!match || !Number.isSafeInteger(Number(match[2])) || typeof node_id !== 'string' || !node_id) {
    throw new Error('Invalid rollback checkpoint');
  }
  return { node_id, checkpoint_id, scope_id: match[1], expected_epoch: Number(match[2]) };
}

// The HTTP projection omits workspace scopes. Replay the controller's ordered run events.
export function rollbackState(runId: string, events: RunEvent[]) {
  const checkpoints = new Map<string, string>();
  let rootEpoch = 1;
  for (const event of events) {
    if (event.runId !== runId || event.source !== 'run_events') continue;
    const data = record(event.payload);
    if (!data) continue;
    if (event.type === 'node_rollback' || event.type === 'nodes_rollback') {
      const epoch = data.new_root_epoch;
      if (typeof epoch === 'number' && Number.isSafeInteger(epoch)) rootEpoch = Math.max(rootEpoch, epoch);
      if (Array.isArray(data.reset)) for (const id of data.reset) checkpoints.delete(id);
    } else if (event.type === 'node_history' && data.status === 'running' && typeof data.node_id === 'string') {
      const ref = record(data.checkpoint)?.ref;
      checkpoints.delete(data.node_id);
      if (typeof ref === 'string' && /^.+:scope_start:e[1-9]\d*$/.test(ref)) checkpoints.set(data.node_id, ref);
    }
  }
  return { checkpoints, rootEpoch };
}
