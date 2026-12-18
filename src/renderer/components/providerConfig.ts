import { DEFAULT_EXECUTION_BACKEND_URL } from '../../shared/executionBackendConfig';
import type { ProviderKey, ProviderKeyInput } from '../../shared/executionBackendIpc';

export const runtimes = [
  { id: 'claude_sdk', label: 'Claude SDK', address: 'https://api.anthropic.com', model: 'claude-sonnet-4-6' },
  {
    id: 'claude_cli',
    label: 'Claude CLI',
    address: 'https://gateway.example.com/anthropic',
    model: 'claude-opus-4-6',
  },
  { id: 'opencode', label: 'OpenCode', address: 'https://gateway.example.com/v1', model: 'glm-4.7' },
  { id: 'codex_cli', label: 'Codex CLI', address: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
];
export const providerNamesStorageKey = 'workbench.providerNames';
export type Saved = ProviderKey & { identity: string };
export type Draft = {
  name: string;
  runtime: string;
  model: string;
  url: string;
  key: string;
  source?: Saved;
  editing?: boolean;
};
export const fresh = (): Draft => ({ name: '', runtime: 'claude_sdk', model: '', url: '', key: '' });

export async function providerIdentity(provider: ProviderKeyInput): Promise<string> {
  const config = [DEFAULT_EXECUTION_BACKEND_URL, provider.key, provider.runtime, provider.model, provider.base_url];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(config)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
export function credentials(p: ProviderKeyInput): ProviderKeyInput {
  return {
    key: p.key,
    ...(p.model && { model: p.model }),
    ...(p.base_url && { base_url: p.base_url }),
    ...(p.runtime && { runtime: p.runtime }),
  };
}
export function safeDetail(message: string, keys: string[]) {
  const detail = keys.filter(Boolean).reduce((s, key) => s.replaceAll(key, '••••'), message);
  return detail
    .replace(/\bsk-[\w.-]+/gi, '••••')
    .replace(/(bearer\s+)[^\s"',}]+/gi, '$1••••')
    .replace(/((?:key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1••••')
    .replace(/(https?:\/\/)[^/\s]+@/gi, '$1••••@');
}

export function validationOf({
  worker_validation: validation,
}: ProviderKey): 'providerValidated' | 'providerFailed' | 'providerUntested' {
  if (validation?.success !== undefined) return validation.success ? 'providerValidated' : 'providerFailed';
  if (!validation?.status) return 'providerUntested';
  return validation.status === 'valid' ? 'providerValidated' : 'providerFailed';
}
