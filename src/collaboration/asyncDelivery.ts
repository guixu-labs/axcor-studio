import { createHash, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { CollaborationTask, EvidenceSnapshot, InterfaceReply, TaskDelivery } from '../shared/collaboration';
import { parseResult } from './collaboratorAdapter';
import { automaticReply, checkReply, readFollowUps } from './followUps';
import type { PeerDirectory } from './peerDirectory';
import type { CollaborationTaskStore } from './taskStore';

type Connection = Awaited<ReturnType<PeerDirectory['connect']>>;
type Approval = Pick<Connection, 'receipt'> & Partial<Pick<Connection, 'peer'>>;
type Operation = 'send' | 'refresh' | 'cancel' | InterfaceReply;

function payload(task: CollaborationTask, delivery: TaskDelivery, connection: Approval) {
  const { protocolVersion, id, type, question, deliverables, scope } = task;
  // A live dispatch always uses the pinned contact. Offline verification reconstructs the same wire identities.
  const { requester, collaborator: target } = connection.peer ?? task;
  const { principalId, agentId, projectId, fingerprint } = target;
  const collaborator = { principalId, agentId, projectId, fingerprint };
  const { manifestHash, expiresAt } = delivery;
  return JSON.stringify({
    protocolVersion,
    task: { id, type, question, deliverables, requester, collaborator, scope, interaction: task.interaction },
    snapshot: { manifestHash, expiresAt },
  });
}

function seal(task: CollaborationTask, delivery: TaskDelivery, connection: Approval) {
  const body = payload(task, delivery, connection);
  const binding: unknown[] = [
    body,
    task.source,
    task.snapshotId,
    task.status,
    delivery.revision,
    delivery.cancelling,
  ];
  if (task.interaction || task.followUps || delivery.pendingReply || delivery.suggestedInterface)
    binding.push(
      delivery.suggestedInterface,
      task.followUps,
      delivery.pendingReply,
      task.collaborator,
      task.title,
      task.createdAt,
      task.conclusions,
      task.evidence,
      task.error,
    );
  return { ...delivery, receipt: connection.receipt(JSON.stringify(binding)) };
}

export function prepareDelivery(
  task: CollaborationTask,
  snapshot: EvidenceSnapshot,
  connection: Connection,
  suggestedInterface?: string,
) {
  const { manifestHash, expiresAt } = snapshot;
  return seal(
    task,
    { manifestHash, expiresAt, revision: 0, cancelling: false, receipt: '', suggestedInterface },
    connection,
  );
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
  const followUps = readFollowUps(task, data);
  const updated = { ...delivery, revision: data.revision, cancelling: false, pendingReply: undefined };
  const snapshots = task.evidence.filter(item => item.sourceKind === 'snapshot');
  if (['queued', 'running', 'cancelled'].includes(data.status)) {
    if (!isDeepStrictEqual(data.conclusions, []) || !isDeepStrictEqual(data.evidence, []))
      throw Error('Unexpected partial result.');
    return {
      delivery: updated,
      status: data.status,
      error: undefined,
      followUps,
      conclusions: [],
      evidence: snapshots,
    };
  }
  const result = parseResult(data, 2, collaborator.agentId);
  if (
    (result.status === 'waiting_human' && (result.error || (!result.evidence.length && result.conclusions.length))) ||
    (followUps?.at(-1)?.kind === 'compatibility' && !result.conclusions.some(item => item.type === 'fact')) ||
    (task.followUps?.at(-1)?.kind === 'compatibility' &&
      (!isDeepStrictEqual(task.evidence, [...snapshots, ...result.evidence]) ||
        !isDeepStrictEqual(task.conclusions, result.conclusions))) ||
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
    followUps,
    status: result.status,
    error: followUps?.at(-1)?.answer?.choice === 'decline' ? undefined : result.error,
    conclusions: result.conclusions,
    evidence: [...snapshots, ...result.evidence],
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
  const turn = updated.followUps?.at(-1);
  await store.appendEvent(task.id, event, remote ? task.collaborator.agentId : task.requester.agentId, {
    status: updated.status,
    revision: updated.delivery!.revision,
    questionId: turn?.id,
    kind: turn?.kind,
    choice: turn?.answer?.choice ?? updated.delivery?.pendingReply?.choice,
    error: updated.error,
  });
  return updated;
}

export function verifyDelivery(task: CollaborationTask, connection: Approval) {
  const delivery = task.delivery;
  if (
    !delivery ||
    typeof delivery.receipt !== 'string' ||
    !/^[a-f0-9]{64}$/.test(delivery.receipt) ||
    !timingSafeEqual(Buffer.from(delivery.receipt), Buffer.from(seal(task, delivery, connection).receipt))
  )
    throw Error('Missing or changed task approval. Create and review a new task.');
  return delivery;
}

export async function synchronize(
  store: CollaborationTaskStore,
  task: CollaborationTask,
  connection: Connection,
  operation: Operation,
): Promise<CollaborationTask> {
  const delivery = verifyDelivery(task, connection);
  const request = payload(task, delivery, connection);
  if (!(Date.parse(delivery.expiresAt) > Date.now()))
    return save(store, task, connection, { status: 'stale', error: 'Task authorization expired.' }, 'task.stale');

  if (typeof operation === 'object') return sendReply(store, task, connection, checkReply(task, operation));
  if (operation === 'cancel' && !delivery.cancelling)
    task = await save(
      store,
      task,
      connection,
      { delivery: { ...delivery, cancelling: true }, error: undefined },
      'task.cancel_requested',
    );
  const updated = await exchange(store, task, connection, operation, request);
  const reply = automaticReply(updated);
  return reply ? sendReply(store, updated, connection, reply) : updated;
}

async function sendReply(
  store: CollaborationTaskStore,
  task: CollaborationTask,
  connection: Connection,
  pendingReply: NonNullable<TaskDelivery['pendingReply']>,
) {
  // Persist before sending so a lost acknowledgement can only replay the same answer.
  const delivery = { ...task.delivery!, pendingReply };
  const pending = await save(store, task, connection, { delivery, error: undefined }, 'task.reply_pending');
  return exchange(store, pending, connection, 'refresh', payload(task, delivery, connection));
}

async function exchange(
  store: CollaborationTaskStore,
  task: CollaborationTask,
  connection: Connection,
  operation: 'send' | 'refresh' | 'cancel',
  request: string,
) {
  const delivery = task.delivery!;
  const { cancelling, pendingReply, revision } = delivery;
  if (!cancelling && pendingReply && (await store.readSnapshot(task)).manifestHash !== delivery.manifestHash)
    throw Error('Approved snapshot changed.');
  const submit = () => connection.exchange('POST', task.id, request);
  let response;
  try {
    if (cancelling) response = await connection.exchange('DELETE', task.id);
    else if (pendingReply) {
      const requestHash = createHash('sha256').update(request).digest('hex');
      response = await connection.exchange(
        'ANSWER',
        task.id,
        JSON.stringify({ ...pendingReply, requestHash, revision }),
      );
      if (response.code === 409) response = await connection.exchange('GET', task.id);
    } else response = operation === 'send' ? await submit() : await connection.exchange('GET', task.id);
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
    if (cancelling && ['queued', 'running', 'waiting_human'].includes(update.status!))
      throw Error('Unconfirmed cancellation.');
  } catch {
    update = { status: 'failed', error: 'Invalid agent response. Verify the paired agent and task protocol.' };
  }
  const event =
    update.delivery?.revision === 1 && delivery.revision === 0 ? 'task.accepted' : 'task.' + update.status;
  return save(store, task, connection, update, event);
}
