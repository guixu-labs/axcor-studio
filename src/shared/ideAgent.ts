import type { GraphRunParams } from './protocol';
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
export type StartReview = {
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
  workflow?: string;
  source?: string;
};
export type TurnStatus = AgentFailure | 'done' | 'cancelled' | 'limit' | 'busy' | 'duplicate' | 'truncated';
export interface AgentSettingsBridge {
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
export type ToolValue = NodeVerification | string | AgentRun[] | { accepted: string };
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
