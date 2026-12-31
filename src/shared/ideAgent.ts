import type { GraphRunParams } from './protocol';
import type { CollaborationProposal } from './collaborationChat';
export type AgentSettings = { endpoint: string; model: string; hasKey: boolean };
export type AgentDraft = Omit<AgentSettings, 'hasKey'> & { apiKey: string; removeKey: boolean };
export type AgentFailure = 'invalid' | 'storage' | 'network' | 'auth' | 'protocol' | 'timeout';
export interface StartOptions {
  dirty: boolean;
  digest: string;
  params: GraphRunParams;
  label: string;
  maxParallel?: number;
}
export type OptimizationEvent = {
  type: 'optimization';
  workspaceId: string;
  runId: string;
  stage:
    'waiting' | 'scoring' | 'failed' | 'cancelled' | 'interrupted' | 'timeout' | 'unavailable' | 'unscored' | 'done';
  comparison?: AgentExperimentComparison;
  promotion?: { workflow: string; project: string; createdAt: string; fingerprint: string };
};
export type StartReview = {
  control?: { id: string; createdAt: string; score: number; baselineScoredAt?: string };
  type: 'review';
  token: string;
  root: string;
  workflow: string;
  commit: string;
  parameters: string;
  scope?: { target: string; included: string[]; excluded: number };
};
export type AgentRequest = {
  start?: StartOptions;
  english?: boolean;
  id: string;
  prompt: string;
  workspaceId?: string;
  displayedRunIds?: string[];
  pendingDecision?: boolean;
  workflow?: string;
  source?: string;
};
export type TurnStatus = AgentFailure | 'done' | 'cancelled' | 'limit' | 'busy' | 'duplicate' | 'truncated';
export interface AgentSettingsBridge {
  resolveRelatedPatch(token: string): Promise<RelatedDraft>;
  verifyNode(workspaceId: string, runId: string, nodeId: string): Promise<NodeVerification>;
  decide(id: string, token: string, approved: boolean): Promise<void>;
  invalidate(id: string): Promise<void>;
  send(request: AgentRequest): Promise<TurnStatus>;
  stop(id: string): Promise<void>;
  subscribe(listener: (id: string, event: AgentEvent) => void): () => void;
  read(): Promise<AgentSettings>;
  revealKey(endpoint: string): Promise<string>;
  testAndSave(draft: AgentDraft): Promise<AgentSettings | AgentFailure>;
}
export type NodeVerification = {
  verification: 'passed' | 'failed' | 'pending' | 'inconclusive';
  run_id: string;
  node_id: string;
  run_status: string;
  node_status: string;
  attempts: number;
  elapsed?: string;
};
interface ExperimentMetrics {
  experiment_id: string;
  created_at: string;
  outcome: string;
  snapshot_input: boolean;
  score: number | null;
  duration_ms: number | null;
  tokens: number | null;
  dimensions: Record<string, number | null>;
}
export interface BaselineSummary extends Omit<ExperimentMetrics, 'dimensions'> {
  baseline_scored_at: string;
  eligible_control: boolean;
}
export interface AgentExperimentComparison {
  baseline_scored_at?: string;
  comparability: 'direct' | 'reference' | 'incompatible';
  reasons: (
    | 'missing_score'
    | 'different_or_unverified_scoring_rules'
    | 'aggregate_score'
    | 'missing_inputs'
    | 'different_inputs'
    | 'missing_models'
    | 'different_models'
    | 'different_environments'
    | 'completion_not_confirmed'
    | 'snapshot_may_be_partial_run'
    | 'incomplete_evidence'
  )[];
  before: ExperimentMetrics;
  after: ExperimentMetrics;
  after_minus_before: Pick<ExperimentMetrics, 'score' | 'duration_ms' | 'tokens'>;
}
export type ToolValue =
  BaselineSummary | AgentExperimentComparison | NodeVerification | string | AgentRun[] | { accepted: string };
export type ToolFailure = 'failed' | 'denied' | 'unknown' | 'invalid';
export type ToolError = { state: 'failed'; error: ToolFailure; message?: string; action?: 'changes' };
export type ToolOutcome = { state: 'done'; result: ToolValue } | ToolError;
export type PatchReview = {
  type: 'patch';
  workflow: string;
  next: string;
  diff: string;
  actions: { op: 'add' | 'update' | 'remove'; id: string; added: string[]; removed: string[] }[];
};
export type RelatedDraft = { file: string; before: string; next: string; version?: string };
export type RelatedPatchReview = {
  type: 'related-patch';
  workflow: string;
  file: string;
  diff: string;
  token: string;
};
export type FileReview = {
  type: 'file-review';
  token: string;
  workflow: string;
  file: string;
  start: number;
  end: number;
  excerpt: string;
  next_line: number | null;
};
export type AgentEvent =
  | CollaborationProposal
  | OptimizationEvent
  | RelatedPatchReview
  | FileReview
  | PatchReview
  | StartReview
  | { type: 'receipt'; workspaceId: string; runId?: string; nodeId?: string }
  | { type: 'text'; text: string }
  | ({ type: 'tool'; id: string; name: string } & ({ state: 'running' } | ToolOutcome));

export function isAgentWorkflow(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    !/[\\\r\n\0]|^[a-z]:/i.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')
  );
}

export type AgentRun = { id: string; name: string; status: string; createdAt: string };
