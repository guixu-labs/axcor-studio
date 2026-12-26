import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { checkScope, requestFor, taskInput } from './approval';
import type {
  CollaborationTask,
  CollaborationDraft,
  CollaborationReview,
  CollaboratorAgentConfig,
  EvidenceSnapshot,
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

export class CollaborationService {
  private pending?: CollaborationReview;
  constructor(
    private readonly store: CollaborationTaskStore,
    private readonly workspaceId: string,
    private readonly createAdapter: (config: CollaboratorAgentConfig) => CollaboratorAdapter = config =>
      new HttpCollaboratorAdapter(config),
  ) {}

  async create(draft: CollaborationDraft): Promise<CollaborationTask> {
    return this.store.create(taskInput(draft, this.workspaceId));
  }

  list(): Promise<CollaborationTask[]> {
    return this.store.list();
  }

  get(taskId: string): Promise<CollaborationTask | undefined> {
    return this.store.get(taskId);
  }

  async captureSnapshot(taskId: string): Promise<CollaborationReview> {
    this.pending = undefined;
    let task = await this.requireTask(taskId);
    checkScope(task, this.workspaceId);
    if (!task.snapshotId) {
      const snapshot = await this.store.captureSnapshot(taskId, task.snapshot!);
      task = await this.store.update(taskId, current => ({
        ...current,
        evidence: [...current.evidence, snapshotEvidence(snapshot)],
      }));
    }
    checkScope(task, this.workspaceId);
    const snapshot = await this.store.readSnapshot(task);
    this.pending = { task, snapshot, token: randomUUID() };
    return structuredClone(this.pending);
  }

  async approveAndSend(taskId: string, token: string): Promise<CollaborationTask> {
    const review = this.pending;
    if (!review || review.task.id !== taskId || token !== review.token)
      throw Error('Review this task before sending.');
    // Consume before any asynchronous work, including a second click or a concurrent IPC call.
    this.pending = undefined;
    const config = checkScope(review.task, this.workspaceId);
    const snapshot = await this.store.readSnapshot(review.task);
    if (!isDeepStrictEqual(snapshot, review.snapshot)) throw Error('Snapshot changed. Review again.');
    let task = await this.store.update(taskId, current => {
      if (!isDeepStrictEqual(current, review.task)) throw Error('Task changed. Review again.');
      return { ...current, status: 'queued' };
    });
    await this.store.appendEvent(taskId, 'task.approved', task.requester.agentId, {
      collaboratorAgent: config.id,
      endpoint: config.endpoint,
      scope: task.scope,
      snapshotId: snapshot.id,
      manifestHash: snapshot.manifestHash,
    });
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
      await this.store.appendEvent(taskId, 'task.completed', task.requester.agentId, {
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
    const task = await this.requireTask(taskId);
    if (['completed', 'failed', 'cancelled'].includes(task.status)) return task;
    const updated = await this.store.update(taskId, current => ({ ...current, status: 'cancelled' }));
    await this.store.appendEvent(taskId, 'task.cancelled', task.requester.agentId);
    return updated;
  }

  private async requireTask(taskId: string): Promise<CollaborationTask> {
    const task = await this.store.get(taskId);
    if (!task) throw new Error('Collaboration task not found: ' + taskId);
    return task;
  }
}
