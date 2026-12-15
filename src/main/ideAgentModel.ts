import { app, safeStorage } from 'electron';
import { readAgentFile, saveAgentFile, type AgentFile } from './ideAgentFile';
import path from 'node:path';
import type { AgentDraft, AgentFailure, AgentSettings } from '../shared/ideAgent';

type Model = Pick<AgentFile, 'endpoint' | 'model'> & { key: string };
export type AgentChunk =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; arguments: string }
  | { type: 'truncated' }
  | { type: 'done' };
class ModelError extends Error {
  constructor(readonly code: AgentFailure) {
    super(code);
  }
}
const file = () => path.join(app.getPath('userData'), 'ide-agent.json');
function read(): AgentFile {
  try {
    return readAgentFile(file());
  } catch {
    throw new ModelError('storage');
  }
}
function summary({ endpoint, model, apiKey, encrypted }: AgentFile): AgentSettings {
  return { endpoint, model, hasKey: !!(apiKey || encrypted) };
}
function unlock({ endpoint, apiKey, encrypted }: AgentFile) {
  if (!encrypted) return apiKey ?? '';
  // Only old profiles need Electron's credential store. Migrate on explicit save.
  try {
    if (
      !safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    )
      throw new ModelError('storage');
    const saved = JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, 'base64')));
    if (saved.endpoint === endpoint && typeof saved.key === 'string') return saved.key;
  } catch {
    /* Avoid forwarding OS error details. */
  }
  throw new ModelError('storage');
}
function normalize(raw: string) {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    raw.includes('?') ||
    raw.includes('#') ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new ModelError('invalid');
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

async function* chat(
  { endpoint, model, key }: Model,
  messages: unknown[],
  tools: unknown[],
  signal: AbortSignal,
  probe = false,
): AsyncGenerator<AgentChunk> {
  const response = await fetch(endpoint + '/chat/completions', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      ...(tools.length ? { tools } : {}),
      ...(probe ? { tool_choice: { type: 'function', function: { name: 'ping' } } } : {}),
    }),
  });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw new ModelError('auth');
    throw new ModelError(response.status >= 500 ? 'network' : 'protocol');
  }
  const calls = new Map<number, Extract<AgentChunk, { type: 'tool' }>>();
  let pending = '',
    bytes = 0,
    finish = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const invalid = () => new ModelError('protocol');
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += part.length;
    if (bytes > 2_000_000) throw invalid();
    const lines = (pending + decoder.decode(part, { stream: true })).split(/\r?\n/);
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        if (finish !== (calls.size ? 'tool_calls' : 'stop')) throw invalid();
        for (let i = 0; i < calls.size; i++) {
          const call = calls.get(i);
          if (!call?.id || !call.name || !call.arguments) throw invalid();
        }
        for (let i = 0; i < calls.size; i++) yield calls.get(i)!;
        yield { type: 'done' };
        return;
      }
      const chunk = JSON.parse(data);
      if (!chunk || chunk.error || !Array.isArray(chunk.choices)) throw invalid();
      if (!chunk.choices.length) continue;
      if (finish || !chunk.choices[0] || chunk.choices.length !== 1) throw invalid();
      const { delta, finish_reason } = chunk.choices[0];
      if (!delta || typeof delta !== 'object' || (delta.tool_calls != null && !Array.isArray(delta.tool_calls)))
        throw invalid();
      if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content };
      for (const item of delta.tool_calls ?? []) {
        if (
          !item ||
          !Number.isInteger(item.index) ||
          item.index < 0 ||
          item.index >= 64 ||
          (item.type && item.type !== 'function')
        )
          throw invalid();
        const call = calls.get(item.index) ?? { type: 'tool', id: '', name: '', arguments: '' };
        const { name = '', arguments: args = '' } = item.function ?? {};
        if (typeof name !== 'string' || typeof args !== 'string' || (item.id != null && typeof item.id !== 'string'))
          throw invalid();
        call.id += item.id ?? '';
        call.name += name;
        call.arguments += args;
        calls.set(item.index, call);
      }
      if (finish_reason === 'length' && !probe) {
        yield { type: 'truncated' };
        return;
      }
      finish = finish_reason ?? '';
    }
  }
  throw invalid();
}

async function* stream(messages: unknown[], tools: unknown[], signal: AbortSignal): AsyncGenerator<AgentChunk> {
  const saved = read();
  if (!saved.model || !saved.endpoint) throw new ModelError('invalid');
  try {
    yield* chat({ ...saved, key: unlock(saved) }, messages, tools, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ModelError) throw error;
    throw new ModelError(error instanceof SyntaxError ? 'protocol' : 'network');
  }
}
async function testAndSave(draft: AgentDraft): Promise<AgentSettings | AgentFailure> {
  let endpoint, model, key;
  try {
    endpoint = normalize(draft.endpoint);
    model = draft.model.trim();
    key = draft.apiKey.trim();
    if (!model || model.length > 256 || endpoint.length > 2048 || key.length > 4096 || /[\r\n]/.test(key))
      return 'invalid';
  } catch {
    return 'invalid';
  }
  const signal = AbortSignal.timeout(30000);
  try {
    const previous = read();
    if (!key && !draft.removeKey && endpoint === previous.endpoint) key = unlock(previous);
  } catch {
    return 'storage';
  }
  try {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'ping',
          description: 'Test connection',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
    ];
    let count = 0;
    for await (const event of chat(
      { endpoint, model, key },
      [{ role: 'user', content: 'Call ping once.' }],
      tools,
      signal,
      true,
    )) {
      if (event.type === 'tool') {
        if (event.name !== 'ping' || JSON.stringify(JSON.parse(event.arguments)) !== '{}') return 'protocol';
        count++;
      }
    }
    if (count !== 1) return 'protocol';
  } catch (error) {
    if (signal.aborted) return 'timeout';
    if (error instanceof ModelError) return error.code;
    return error instanceof SyntaxError ? 'protocol' : 'network';
  }
  try {
    const saved = { endpoint, model, apiKey: key };
    saveAgentFile(file(), saved);
    return summary(saved);
  } catch {
    return 'storage';
  }
}
function revealKey(endpoint: string) {
  const saved = read();
  if (!endpoint || saved.endpoint !== endpoint) throw new ModelError('storage');
  return unlock(saved);
}

export const agentModel = { read: () => summary(read()), revealKey, testAndSave, stream };
