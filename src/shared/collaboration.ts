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

export type CollaborationInteraction = 'clarify' | 'confirm_compatibility';
export type CompatibilityChoice = 'keep' | 'migrate' | 'decline';

export interface InterfaceReply {
  questionId: string;
  choice: 'provide' | 'decline';
  text: string;
}

export interface FollowUp {
  id: string;
  revision: number;
  askedAt: string;
  kind: 'interface' | 'compatibility';
  reason: 'missing' | 'unmatched' | 'remove' | 'rename' | 'add' | 'signature';
  symbol?: string;
  answer?: { choice: 'provide' | 'suggest' | CompatibilityChoice; text: string; at: string };
}

export interface DecisionItem {
  taskId: string;
  requester: AgentIdentity;
  question: FollowUp;
  expiresAt: number;
  evidenceCount: number;
  sites: string[];
}

export interface DecisionInbox {
  workspaceId: string;
  collaborator: AgentIdentity;
  items: DecisionItem[];
}

export interface CompatibilityDecision {
  workspaceId: string;
  owner: string;
  questionId: string;
  choice: CompatibilityChoice;
  text: string;
}

export interface TaskDelivery {
  revision: number;
  receipt: string;
  manifestHash: string;
  expiresAt: string;
  cancelling: boolean;
  suggestedInterface?: string;
  pendingReply?: Omit<InterfaceReply, 'choice'> & { choice: InterfaceReply['choice'] | 'suggest' };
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
  interaction?: CollaborationInteraction;
  followUps?: FollowUp[];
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
  interaction?: CollaborationInteraction;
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
  interaction?: CollaborationInteraction;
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
  suggestedInterface?: string;
}

export interface CollaborationBridge {
  contacts(): Promise<{ configured: boolean; peers: CollaborationPeer[] }>;
  inbox(): Promise<DecisionInbox | undefined>;
  decide(input: CompatibilityDecision): Promise<void>;
  answer(taskId: string, reply: InterfaceReply): Promise<CollaborationTask>;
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
  return (
    task.protocolVersion === 2 &&
    ['queued', 'running', 'waiting_human'].includes(task.status) &&
    Boolean(task.delivery)
  );
}

export function needsInterface(task: CollaborationTask): boolean {
  return (
    task.status === 'waiting_human' &&
    isActiveDelivery(task) &&
    !task.delivery?.cancelling &&
    !task.delivery?.pendingReply &&
    task.followUps?.at(-1)?.kind === 'interface'
  );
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
