export const COLLABORATION_PROTOCOL_VERSION = 2;

export interface AgentIdentity {
  principalId: string;
  agentId: string;
  projectId: string;
  fingerprint: string;
}

export interface CollaborationPeer {
  requester: AgentIdentity;
  collaborator: AgentIdentity;
  endpoint: string;
}

type Participant = Pick<AgentIdentity, 'principalId' | 'agentId'> & Partial<AgentIdentity>;

export interface TaskDelivery {
  revision: number;
  receipt: string;
  manifestHash: string;
  expiresAt: string;
  cancelling: boolean;
}

export type CollaborationTaskType = 'interface_impact_analysis';
export type CollaborationTaskStatus =
  | 'draft'
  | 'awaiting_approval'
  | 'queued'
  | 'running'
  | 'waiting_human'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'stale';

export type CollaborationConclusionType =
  'fact' | 'inference' | 'recommendation' | 'conflict' | 'pending_human' | 'blocked';

export interface CollaborationScope {
  dataClasses: string[];
  tools: string[];
  resultVisibility: 'task_participants' | 'requester_only';
  approval: 'single_dispatch_confirmation';
}

export interface ControlledSnapshotPolicy {
  mode: 'controlled';
  paths: string[];
  maxFiles: number;
  maxBytes: number;
  retentionDays: number;
  redaction: 'required';
}

export interface CollaborationSource {
  workspaceId: string;
  branch?: string;
  commit?: string;
  workflowId?: string;
  workflowVersion?: string;
  runId?: string;
  paths: string[];
}

export interface CollaboratorAgentConfig {
  id: string;
  name: string;
  endpoint: string;
  model?: string;
  timeoutMs?: number;
}

export interface CollaborationTask {
  id: string;
  protocolVersion: number;
  type: CollaborationTaskType;
  status: CollaborationTaskStatus;
  title: string;
  question: string;
  deliverables: string[];
  requester: Participant;
  collaborator: Participant & { configId: string; endpoint?: string };
  delivery?: TaskDelivery;
  source: CollaborationSource;
  scope: CollaborationScope;
  snapshot?: ControlledSnapshotPolicy;
  snapshotId?: string;
  conclusions: CollaborationConclusion[];
  evidence: EvidenceRef[];
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface CollaborationConclusion {
  id: string;
  type: CollaborationConclusionType;
  statement: string;
  confidence?: number;
  sourceAgent: string;
  applicableVersion?: string;
  evidenceIds: string[];
  uncertainty?: string;
  nextActions?: string[];
  createdAt: string;
}

export interface EvidenceRef {
  id: string;
  sourceKind: 'file' | 'commit' | 'workflow_version' | 'run' | 'test' | 'issue' | 'review' | 'adr' | 'snapshot';
  sourceId: string;
  projectId?: string;
  versionRef?: string;
  locator?: string;
  summary: string;
  contentHash?: string;
  dataClass: string;
  capturedAt: string;
  snapshotId?: string;
}

export interface EvidenceSnapshot {
  id: string;
  taskId: string;
  paths: string[];
  files: Array<{ path: string; bytes: number; contentHash: string; redacted: boolean }>;
  totalBytes: number;
  capturedAt: string;
  expiresAt: string;
  manifestHash: string;
}

export interface CollaborationTaskEvent {
  id: string;
  taskId: string;
  type: string;
  at: string;
  actor: string;
  detail?: Record<string, unknown>;
}

export interface CollaborationTaskInput {
  type: CollaborationTaskType;
  title: string;
  question: string;
  deliverables: string[];
  requester: CollaborationTask['requester'];
  collaborator: CollaborationTask['collaborator'];
  source: CollaborationSource;
  scope: CollaborationScope;
  snapshot?: ControlledSnapshotPolicy;
}

export interface CollaboratorRequest {
  protocolVersion: number;
  task: Pick<CollaborationTask, 'id' | 'type' | 'question' | 'deliverables' | 'scope' | 'requester'> & {
    collaborator: Pick<CollaborationTask['collaborator'], 'agentId'>;
    source: Pick<CollaborationSource, 'workflowId' | 'paths'>;
  };
  snapshot?: EvidenceSnapshot;
}

export interface CollaboratorResponse {
  protocolVersion: number;
  status: Extract<CollaborationTaskStatus, 'completed' | 'waiting_human' | 'blocked' | 'failed'>;
  conclusions: CollaborationConclusion[];
  evidence: EvidenceRef[];
  error?: string;
}

export interface CollaborationDraft {
  workspaceId: string;
  peerId?: string;
  workflow: string;
  question: string;
  agentId: string;
  endpoint: string;
  allowRead: boolean;
}

export interface CollaborationReview {
  token: string;
  task: CollaborationTask;
  snapshot: EvidenceSnapshot;
}

export interface CollaborationBridge {
  contacts(): Promise<{ configured: boolean; peers: CollaborationPeer[] }>;
  subscribe(listener: (task: CollaborationTask) => void): () => void;
  create(input: CollaborationDraft): Promise<CollaborationTask>;
  list(): Promise<CollaborationTask[]>;
  get(taskId: string): Promise<CollaborationTask | undefined>;
  approveAndSend(taskId: string, token: string): Promise<CollaborationTask>;
  cancel(taskId: string): Promise<CollaborationTask>;
  refresh(taskId: string): Promise<CollaborationTask>;
  captureSnapshot(taskId: string): Promise<CollaborationReview>;
}

export function isActiveDelivery(task: CollaborationTask): boolean {
  return task.protocolVersion === 2 && ['queued', 'running'].includes(task.status) && Boolean(task.delivery);
}

export function isCollaborationTaskStatus(value: unknown): value is CollaborationTaskStatus {
  return (
    typeof value === 'string' &&
    [
      'draft',
      'awaiting_approval',
      'queued',
      'running',
      'waiting_human',
      'blocked',
      'completed',
      'failed',
      'cancelled',
      'stale',
    ].includes(value)
  );
}
