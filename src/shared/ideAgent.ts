export type AgentSettings = { endpoint: string; model: string; hasKey: boolean };
export type AgentDraft = Omit<AgentSettings, 'hasKey'> & { apiKey: string; removeKey: boolean };
export type AgentFailure = 'invalid' | 'storage' | 'network' | 'auth' | 'protocol' | 'timeout';
export type AgentRequest = {
  id: string;
  prompt: string;
  workspaceId?: string;
  displayedRunIds?: string[];
  workflow?: string;
};
export type TurnStatus = AgentFailure | 'done' | 'cancelled' | 'limit' | 'busy' | 'duplicate';
export interface AgentSettingsBridge {
  send(request: AgentRequest): Promise<TurnStatus>;
  stop(id: string): Promise<void>;
  subscribe(listener: (id: string, event: AgentEvent) => void): () => void;
  read(): Promise<AgentSettings>;
  testAndSave(draft: AgentDraft): Promise<AgentSettings | AgentFailure>;
}
export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; state: 'running' | 'failed' | 'done'; result?: string };

export function isAgentWorkflow(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    !/[\\\r\n\0]|^[a-z]:/i.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')
  );
}

export type AgentRun = { id: string; name: string; status: string; createdAt: string };
