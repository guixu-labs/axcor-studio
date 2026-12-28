import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { checkScope, requestFor, taskInput } from './approval';
import { prepareDelivery, synchronize, verifyDelivery } from './asyncDelivery';
import { suggestedInterface } from './followUps';
import { OwnerInbox } from './decisionInbox';
import { PeerDirectory } from './peerDirectory';
import type {
  CollaborationTask,
  CollaborationDraft,
  CollaborationReview,
  CompatibilityDecision,
  CollaboratorAgentConfig,
  EvidenceSnapshot,
  InterfaceReply,
} from '../shared/collaboration';
import { HttpCollaboratorAdapter, type CollaboratorAdapter } from './collaboratorAdapter';
import { CollaborationTaskStore } from './taskStore';

function snapshotEvidence(snapshot: EvidenceSnapshot) {
  return {
    id: 'evidence_' + createHash('sha256').update(snapshot.id).digest('hex').slice(0, 24),
    sourceKind: 'snapshot' as const,
    sourceId: snapshot.id,
    locator: 'evidence/snapshots/' + snapshot.id,
    summary: snapshot.files.length + ' files, ' + snapshot.totalBytes + ' bytes',
    contentHash: snapshot.manifestHash,
    dataClass: 'controlled_snapshot',
    capturedAt: snapshot.capturedAt,
    snapshotId: snapshot.id,
  };
}

function requiresVerification(task: CollaborationTask) {
  return task.followUps !== undefined || Boolean(task.interaction && task.delivery);
}

function visibleTo(task: CollaborationTask, owner?: string) {
  if (task.protocolVersion === 1) return task.followUps === undefined && task.interaction === undefined;
  return task.protocolVersion === 2 && !!owner && task.requester?.fingerprint === owner;
}

export class CollaborationService {
  private pending?: CollaborationReview;
  private readonly decisions: OwnerInbox;
  private readonly operations = new Map<string, Promise<unknown>>();
  constructor(
    private readonly store: CollaborationTaskStore,
    private readonly workspaceId: string,
    private readonly createAdapter: (config: CollaboratorAgentConfig) => CollaboratorAdapter = config =>
      new HttpCollaboratorAdapter(config),
    private readonly peers = new PeerDirectory(store.workspaceRoot),
  ) {
    this.decisions = new OwnerInbox(peers, workspaceId);
  }

  inbox() {
    return this.decisions.read();
  }

  decide(input: CompatibilityDecision) {
    return this.decisions.decide(input);
  }

  async contacts() {
    return { configured: this.peers.configured, peers: await this.peers.list() };
  }

  private async connection(pin?: string) {
    if (pin !== undefined) return this.peers.connect(pin);
    if (this.peers.configured) throw Error('Select a paired agent. Unauthenticated dispatch is disabled.');
  }

  private async exclusive<T>(taskId: string, run: () => Promise<T>) {
    const operation = (this.operations.get(taskId) ?? Promise.resolve()).then(run, run);
    this.operations.set(taskId, operation);
    try {
      return await operation;
    } finally {
      if (this.operations.get(taskId) === operation) this.operations.delete(taskId);
    }
  }

  async create(draft: CollaborationDraft): Promise<CollaborationTask> {
    const connection = await this.connection(draft.peerId);
    const input = taskInput(draft, this.workspaceId, connection?.peer);
    if (!connection) this.requireLoopback(input.collaborator.endpoint!);
    return this.store.create(input);
  }

  private requireLoopback(endpoint: string) {
    if (!['127.0.0.1', '[::1]', 'localhost'].includes(new URL(endpoint).hostname))
      throw Error('Pair a verified agent before sending outside the local demo.');
  }

  async list(): Promise<CollaborationTask[]> {
    const owner = await this.peers.localId();
    const rows = (await this.store.list()).filter(task => visibleTo(task, owner));
    if (!rows.some(requiresVerification)) return rows;
    const approval = await this.peers.localApproval();
    return rows.map(task => {
      if (!requiresVerification(task)) return task;
      try {
        verifyDelivery(task, approval);
        return task;
      } catch {
        // Keep the original file for recovery. Never show an unverified answer as an owner's decision.
        return {
          ...task,
          status: 'failed' as const,
          delivery: undefined,
          followUps: undefined,
          evidence: [],
          conclusions: [],
          error: 'Stored collaboration result could not be verified.',
        };
      }
    });
  }

  async get(taskId: string): Promise<CollaborationTask | undefined> {
    const task = await this.store.get(taskId);
    if (!task || !visibleTo(task, task.protocolVersion === 1 ? undefined : await this.peers.localId())) return;
    if (requiresVerification(task)) verifyDelivery(task, await this.peers.localApproval());
    return task;
  }

  async captureSnapshot(taskId: string): Promise<CollaborationReview> {
    return this.exclusive(taskId, () => this.review(taskId));
  }

  private async review(taskId: string) {
    this.pending = undefined;
    let task = await this.requireTask(taskId);
    if (task.status !== 'awaiting_approval') throw Error('Collaboration task is no longer awaiting approval.');
    const connection = await this.connection(task.collaborator.fingerprint);
    checkScope(task, this.workspaceId, connection?.peer);
    if (!task.snapshotId) {
      const snapshot = await this.store.captureSnapshot(taskId, task.snapshot!);
      task = await this.store.update(taskId, current => ({
        ...current,
        evidence: [...current.evidence, snapshotEvidence(snapshot)],
      }));
    }
    checkScope(task, this.workspaceId, connection?.peer);
    if (task.status !== 'awaiting_approval') throw Error('Collaboration task is no longer awaiting approval.');
    const { snapshot, text } = await this.store.readControlledWorkflow(task);
    this.pending = {
      task,
      snapshot,
      token: randomUUID(),
      ...(task.interaction && {
        suggestedInterface: suggestedInterface(task.question, text, task.collaborator.principalId),
      }),
    };
    return structuredClone(this.pending);
  }

  async approveAndSend(taskId: string, token: string): Promise<CollaborationTask> {
    const review = this.pending;
    if (!review || review.task.id !== taskId || token !== review.token)
      throw Error('Review this task before sending.');
    // Consume before any asynchronous work, including a second click or a concurrent IPC call.
    this.pending = undefined;
    return this.exclusive(taskId, () => this.sendApproved(review));
  }

  private async sendApproved(review: CollaborationReview) {
    const taskId = review.task.id;
    const connection = await this.connection(review.task.collaborator.fingerprint);
    const config = checkScope(review.task, this.workspaceId, connection?.peer);
    const snapshot = await this.store.readSnapshot(review.task);
    if (!isDeepStrictEqual(snapshot, review.snapshot)) throw Error('Snapshot changed. Review again.');
    let task = await this.store.update(taskId, current => {
      if (!isDeepStrictEqual(current, review.task)) throw Error('Task changed. Review again.');
      if (!connection) this.requireLoopback(config.endpoint);
      const queued: CollaborationTask = { ...current, status: 'queued' };
      if (connection) queued.delivery = prepareDelivery(queued, snapshot, connection, review.suggestedInterface);
      return queued;
    });
    await this.store.appendEvent(taskId, 'task.approved', task.requester.agentId, {
      collaboratorAgent: config.id,
      endpoint: config.endpoint,
      scope: task.scope,
      interaction: task.interaction,
      snapshotId: snapshot.id,
      manifestHash: snapshot.manifestHash,
      peer: connection?.peer.collaborator.fingerprint,
    });
    if (connection) return synchronize(this.store, task, connection, 'send');
    task = await this.store.update(taskId, current => ({ ...current, status: 'running' }));
    await this.store.appendEvent(taskId, 'task.sent', task.requester.agentId, { endpoint: config.endpoint });
    const request = requestFor(review.task, review.snapshot);
    try {
      const response = await this.createAdapter(config).send(request);
      task = await this.store.update(taskId, current => ({
        ...current,
        status: response.status,
        conclusions: response.conclusions,
        evidence: [...current.evidence, ...response.evidence],
        error: response.error,
      }));
      await this.store.appendEvent(taskId, 'task.' + response.status, config.id, {
        status: response.status,
        conclusions: response.conclusions.length,
        evidence: response.evidence.length,
      });
      return task;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      task = await this.store.update(taskId, current => ({ ...current, status: 'failed', error: message }));
      await this.store.appendEvent(taskId, 'task.failed', task.requester.agentId, { error: message });
      return task;
    }
  }

  async cancel(taskId: string): Promise<CollaborationTask> {
    if (this.pending?.task.id === taskId) this.pending = undefined;
    return this.exclusive(taskId, () => this.applyAction(taskId, 'cancel'));
  }

  async refresh(taskId: string): Promise<CollaborationTask> {
    return this.exclusive(taskId, () => this.applyAction(taskId, 'refresh'));
  }

  async answer(taskId: string, reply: InterfaceReply): Promise<CollaborationTask> {
    if (!reply || typeof reply !== 'object') throw Error('Invalid interface reply.');
    return this.exclusive(taskId, () => this.applyAction(taskId, reply));
  }

  private async applyAction(
    taskId: string,
    action: 'refresh' | 'cancel' | InterfaceReply,
  ): Promise<CollaborationTask> {
    const task = await this.requireTask(taskId);
    if (task.protocolVersion === 2 && ['queued', 'running', 'waiting_human'].includes(task.status)) {
      const connection = await this.peers.connect(task.collaborator.configId);
      checkScope(task, this.workspaceId, connection.peer);
      return synchronize(this.store, task, connection, action);
    }
    if (typeof action === 'object') throw Error('This question is no longer pending.');
    if (action === 'refresh' || task.status !== 'awaiting_approval') return task;
    const updated = await this.store.update(taskId, current => ({ ...current, status: 'cancelled' }));
    await this.store.appendEvent(taskId, 'task.cancelled', task.requester.agentId);
    return updated;
  }

  private async requireTask(taskId: string): Promise<CollaborationTask> {
    const task = await this.get(taskId);
    if (!task) throw new Error('Collaboration task not found: ' + taskId);
    return task;
  }
}
