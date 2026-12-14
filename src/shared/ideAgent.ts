export type AgentSettings = { endpoint: string; model: string; hasKey: boolean };
export type AgentDraft = Omit<AgentSettings, 'hasKey'> & { apiKey: string; removeKey: boolean };
export type AgentFailure = 'invalid' | 'storage' | 'network' | 'auth' | 'protocol' | 'timeout';
export interface AgentSettingsBridge {
  read(): Promise<AgentSettings>;
  testAndSave(draft: AgentDraft): Promise<AgentSettings | AgentFailure>;
}
