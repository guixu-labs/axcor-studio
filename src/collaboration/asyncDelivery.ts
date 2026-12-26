import { createHash, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { CollaborationTask, EvidenceSnapshot, TaskDelivery } from '../shared/collaboration';
import { parseResult } from './collaboratorAdapter';
import type { PeerDirectory } from './peerDirectory';
import type { CollaborationTaskStore } from './taskStore';

type Connection = Awaited<ReturnType<PeerDirectory['connect']>>;
type Operation = 'send' | 'refresh' | 'cancel';

function payload(task: CollaborationTask, delivery: TaskDelivery, connection: Connection) {
  const { protocolVersion, id, type, question, deliverables, scope } = task;
  const { requester, collaborator } = connection.peer;
  const { manifestHash, expiresAt } = delivery;
  return JSON.stringify({
    protocolVersion,
    task: { id, type, question, deliverables, requester, collaborator, scope },
    snapshot: { manifestHash, expiresAt },
  });
}

function seal(task: CollaborationTask, delivery: TaskDelivery, connection: Connection) {
  const body = payload(task, delivery, connection);
  const binding = [body, task.source, task.snapshotId, task.status, delivery.revision, delivery.cancelling];
  return { ...delivery, receipt: connection.receipt(JSON.stringify(binding)) };
}

export function prepareDelivery(task: CollaborationTask, snapshot: EvidenceSnapshot, connection: Connection) {
  const { manifestHash, expiresAt } = snapshot;
  return seal(task, { manifestHash, expiresAt, revision: 0, cancelling: false, receipt: '' }, connection);
}

function parseUpdate(
  task: CollaborationTask,
  connection: Connection,
  request: string,
  body: string,
): Partial<CollaborationTask> {
  const data = JSON.parse(body);
  const { requester, collaborator } = connection.peer;
  const delivery = task.delivery!;
  if (
    data?.protocolVersion !== 2 ||
    data.taskId !== task.id ||
    !isDeepStrictEqual(data.requester, requester) ||
    !isDeepStrictEqual(data.collaborator, collaborator) ||
    data.requestHash !== createHash('sha256').update(request).digest('hex') ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 1 ||
    data.revision < delivery.revision ||
    (data.revision === delivery.revision && data.status !== task.status)
  )
    throw Error('Invalid task binding or revision.');
  const updated = { ...delivery, revision: data.revision, cancelling: false };
  if (['queued', 'running', 'cancelled'].includes(data.status)) {
    if (!isDeepStrictEqual(data.conclusions, []) || !isDeepStrictEqual(data.evidence, []))
      throw Error('Unexpected partial result.');
    return { delivery: updated, status: data.status, error: undefined };
  }
  const result = parseResult(data, 2, collaborator.agentId);
  if (
    result.status === 'waiting_human' ||
    result.evidence.some(
      item =>
        item.sourceKind !== 'file' ||
        item.projectId !== collaborator.projectId ||
        item.dataClass !== 'source' ||
        !item.contentHash ||
        !/^[a-f0-9]{64}$/.test(item.contentHash) ||
        item.versionRef !== 'sha256:' + item.contentHash,
    )
  )
    throw Error('Unexpected result scope.');
  return {
    delivery: updated,
    status: result.status,
    error: result.error,
    conclusions: result.conclusions,
    evidence: [...task.evidence, ...result.evidence],
  };
}

async function save(
  store: CollaborationTaskStore,
  task: CollaborationTask,
  connection: Connection,
  changes: Partial<CollaborationTask>,
  event: string,
) {
  const next = { ...task, ...changes };
  next.delivery = seal(next, next.delivery!, connection);
  if (JSON.stringify(task) === JSON.stringify(next)) return task;
  const updated = await store.update(task.id, current => {
    if (JSON.stringify(current) !== JSON.stringify(task)) throw Error('Task changed. Refresh before continuing.');
    return next;
  });
  const remote = updated.delivery!.revision > task.delivery!.revision;
  await store.appendEvent(task.id, event, remote ? task.collaborator.agentId : task.requester.agentId, {
    status: updated.status,
    revision: updated.delivery!.revision,
    error: updated.error,
  });
  return updated;
}

export async function synchronize(
  store: CollaborationTaskStore,
  task: CollaborationTask,
  connection: Connection,
  operation: Operation,
): Promise<CollaborationTask> {
  const delivery = task.delivery;
  if (
    !delivery ||
    !/^[a-f0-9]{64}$/.test(delivery.receipt) ||
    !timingSafeEqual(Buffer.from(delivery.receipt), Buffer.from(seal(task, delivery, connection).receipt))
  )
    throw Error('Missing or changed task approval. Create and review a new task.');
  const request = payload(task, delivery, connection);
  if (!(Date.parse(delivery.expiresAt) > Date.now()))
    return save(store, task, connection, { status: 'stale', error: 'Task authorization expired.' }, 'task.stale');

  if (operation === 'cancel' && !delivery.cancelling)
    task = await save(
      store,
      task,
      connection,
      { delivery: { ...delivery, cancelling: true }, error: undefined },
      'task.cancel_requested',
    );
  const cancelling = task.delivery!.cancelling;
  const submit = () => connection.exchange('POST', task.id, request);
  let response;
  try {
    response =
      operation === 'send' ? await submit() : await connection.exchange(cancelling ? 'DELETE' : 'GET', task.id);
  } catch (error) {
    return save(store, task, connection, { error: (error as Error).message }, 'task.disconnected');
  }
  // If acknowledgement was lost, reconcile first. Never recreate a previously accepted task.
  if (response.code === 404 && delivery.revision === 0 && !cancelling && operation === 'refresh') {
    const snapshot = await store.readSnapshot(task);
    if (snapshot.manifestHash !== delivery.manifestHash) throw Error('Approved snapshot changed.');
    try {
      response = await submit();
    } catch (error) {
      return save(store, task, connection, { error: (error as Error).message }, 'task.disconnected');
    }
  }
  const { code, body } = response;
  if (code === 429 || code >= 500)
    return save(
      store,
      task,
      connection,
      { error: 'Agent temporarily unavailable. HTTP ' + code },
      'task.disconnected',
    );
  if (![200, 202].includes(code)) {
    const status = [410, 404].includes(code) ? 'stale' : 'blocked';
    const error =
      code === 403
        ? 'Agent denied the requested scope. Check the project grant.'
        : 'Agent rejected the request. HTTP ' + code;
    return save(store, task, connection, { status, error }, 'task.' + status);
  }
  let update: Partial<CollaborationTask>;
  try {
    update = parseUpdate(task, connection, request, body);
    if (cancelling && ['queued', 'running'].includes(update.status!)) throw Error('Unconfirmed cancellation.');
  } catch {
    update = { status: 'failed', error: 'Invalid agent response. Verify the paired agent and task protocol.' };
  }
  const event =
    update.delivery?.revision === 1 && delivery.revision === 0 ? 'task.accepted' : 'task.' + update.status;
  return save(store, task, connection, update, event);
}
