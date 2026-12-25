import { createHash } from 'node:crypto';
import type {
  CollaborationTask,
  CollaborationTaskInput,
  CollaboratorAgentConfig,
  CollaboratorRequest,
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
  constructor(
    private readonly store: CollaborationTaskStore,
    private readonly createAdapter: (config: CollaboratorAgentConfig) => CollaboratorAdapter = config =>
      new HttpCollaboratorAdapter(config),
  ) {}

  create(input: CollaborationTaskInput): Promise<CollaborationTask> {
    if (!input.question.trim()) throw new Error('Collaboration question is required.');
    if (!input.deliverables.length) throw new Error('At least one collaboration deliverable is required.');
    return this.store.create(input);
  }

  list(): Promise<CollaborationTask[]> {
    return this.store.list();
  }

  get(taskId: string): Promise<CollaborationTask | undefined> {
    return this.store.get(taskId);
  }

  async captureSnapshot(taskId: string): Promise<EvidenceSnapshot> {
    const task = await this.requireTask(taskId);
    if (!task.snapshot) throw new Error('This collaboration task has no snapshot policy.');
    if (task.status !== 'awaiting_approval') throw new Error('Snapshot capture is only available before approval.');
    if (task.snapshotId) return this.readSnapshot(task.snapshotId, task.id);
    const snapshot = await this.store.captureSnapshot(taskId, task.snapshot);
    await this.store.update(taskId, current => ({
      ...current,
      evidence: [...current.evidence, snapshotEvidence(snapshot)],
    }));
    return snapshot;
  }

  async approveAndSend(taskId: string, config: CollaboratorAgentConfig): Promise<CollaborationTask> {
    let task = await this.requireTask(taskId);
    if (task.status !== 'awaiting_approval') throw new Error('Collaboration task is no longer awaiting approval.');
    if (task.snapshot && !task.snapshotId)
      throw new Error('Capture the controlled snapshot before approving this collaboration task.');
    task = await this.store.update(taskId, current => ({ ...current, status: 'queued' }));
    await this.store.appendEvent(taskId, 'task.approved', task.requester.agentId, {
      collaboratorAgent: config.id,
      approval: 'single_dispatch_confirmation',
      snapshotId: task.snapshotId,
    });
    task = await this.store.update(taskId, current => ({ ...current, status: 'running' }));
    await this.store.appendEvent(taskId, 'task.sent', task.requester.agentId, { endpoint: config.endpoint });
    const request: CollaboratorRequest = {
      protocolVersion: task.protocolVersion,
      task,
      snapshot: task.snapshotId ? await this.readSnapshot(task.snapshotId, task.id) : undefined,
    };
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

  private async readSnapshot(snapshotId: string, taskId: string): Promise<EvidenceSnapshot> {
    const taskDirectory = this.store.directory + '/tasks/' + taskId + '/evidence/snapshots/' + snapshotId;
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(taskDirectory + '/manifest.json', 'utf8')) as EvidenceSnapshot;
  }
}
