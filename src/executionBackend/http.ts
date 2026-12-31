import { readGraphSnapshot, type GraphSnapshot } from '../shared/runGraph';
import { localControllerUrl } from '../localRuntime';
import { EXECUTION_BACKEND_NAME } from '../shared/executionBackendConfig';
import { findInsightSession, importInsightTranscript } from '../observability/insightService';
import { REVIEWER_THINKING_MODES, type CreateRunInput, type Run, type WorkflowVersion } from '../shared/protocol';
import {
  mapRun,
  mapSession,
  ExecutionBackendApiError,
  type BackendRun,
  type BackendRunDetailResponse,
  type BackendRunListResponse,
  type BackendSessionRecord,
  type BackendStartRunResponse,
} from './api';
import type {
  HandoffAction,
  HandoffInfo,
  InsightImportResult,
  ProviderKey,
  ProviderKeyInput,
  ProviderTestResult,
  ProviderValidation,
  SessionModelOption,
  RunSession,
} from '../shared/executionBackendIpc';

const REQUEST_TIMEOUT_MS = 10_000;
const PROVIDER_TEST_TIMEOUT_MS = 30_000;
// The Controller validates entries in sequence. Each reviewer can try four modes with a 45 s timeout.
const PROVIDER_SAVE_VALIDATION_TIMEOUT_MS_PER_ENTRY = 200_000;
type WorkflowVersionLookup = (workDir: string, programRef: string) => Promise<WorkflowVersion | undefined>;

async function mapRecordedRun(record: BackendRun, lookup?: WorkflowVersionLookup): Promise<Run> {
  const run = mapRun(record);
  if (!run.workflowVersion && lookup && record.work_dir && record.program_ref) {
    const workflowVersion = await lookup(record.work_dir, record.program_ref);
    if (workflowVersion) run.workflowVersion = workflowVersion;
  }
  return run;
}

let remote: { url?: string } | undefined;
let requests = new AbortController();

export function executionWorkspaceSignal(): AbortSignal {
  return requests.signal;
}

function invalidateRequests(): void {
  requests.abort();
  requests = new AbortController();
}

export function setRemoteBackend(active: boolean, url?: string, switched = false): void {
  if (switched) {
    sessionRunIds.clear();
    sessionRuntimes.clear();
  }
  invalidateRequests();
  remote = active ? { url } : undefined;
}

export function isRemoteBackend(): boolean {
  return remote !== undefined;
}

export function isBackendDisconnected(): boolean {
  return remote !== undefined && remote.url === undefined;
}

export async function backendRequest<T>(
  method: 'GET' | 'POST' | 'DELETE',
  apiPath: string,
  body?: Record<string, unknown>,
  timeoutMs = REQUEST_TIMEOUT_MS,
  scope: 'workspace' | 'localSubmission' = 'workspace',
): Promise<T> {
  const requestBaseUrl = scope === 'localSubmission' ? localControllerUrl : remote ? remote.url : localControllerUrl;
  if (!requestBaseUrl) throw new ExecutionBackendApiError(0, 'SSH workspace is disconnected. Reconnect and retry.');
  const context = requests.signal;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = scope === 'localSubmission' ? deadline : AbortSignal.any([context, deadline]);
  const timeoutMessage = (): string | undefined =>
    deadline.aborted && signal.reason === deadline.reason
      ? `等待 ${EXECUTION_BACKEND_NAME} 响应超时（${timeoutMs / 1000} 秒）。`
      : undefined;
  let response: Response;
  try {
    response = await fetch(requestBaseUrl + apiPath, {
      method,
      ...(scope === 'localSubmission' ? { redirect: 'error' as const } : {}),
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
  } catch (error) {
    throw new ExecutionBackendApiError(
      0,
      timeoutMessage() ??
        `无法连接 ${EXECUTION_BACKEND_NAME}（${requestBaseUrl}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let text: string;
  try {
    text = await response.text();
    signal.throwIfAborted();
  } catch {
    throw new ExecutionBackendApiError(0, timeoutMessage() ?? 'Controller response interrupted.');
  }
  if (!response.ok) {
    if (response.status === 404 && method === 'GET' && apiPath === '/api/v1/runs') {
      throw new ExecutionBackendApiError(
        404,
        `地址 ${requestBaseUrl} 未提供 GET /api/v1/runs，请确认该端口运行的是 ${EXECUTION_BACKEND_NAME}。`,
      );
    }
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { detail?: string };
      detail = parsed.detail ?? text;
    } catch {
      // Non-JSON error body; keep the raw text.
    }
    throw new ExecutionBackendApiError(
      response.status,
      `${EXECUTION_BACKEND_NAME} API 错误（${response.status}）：${detail}`,
    );
  }
  return JSON.parse(text) as T;
}

// Tracks which run ids were created as sessions so list/get/stop/events
// dispatch to the session API instead of the run API.
const sessionRunIds = new Set<string>();
const sessionRuntimes = new Map<string, string>();

export function isSessionRun(runId: string): boolean {
  return sessionRunIds.has(runId);
}

export function rememberSession(id: string, runtime?: string): void {
  sessionRunIds.add(id);
  if (runtime) sessionRuntimes.set(id, runtime);
}

function workflowBody(input: CreateRunInput) {
  if (!input.workspacePath) {
    throw new ExecutionBackendApiError(422, '运行工作流需要先选择工作区');
  }
  const body: Record<string, unknown> = {
    format: input.format,
    program_path: input.programPath,
    work_dir: input.workspacePath,
  };
  if (input.label) body.label = input.label;
  if (input.params && Object.keys(input.params).length > 0) body.params = input.params;
  if (input.maxParallel !== undefined) body.max_parallel = input.maxParallel;
  return body;
}

export class SubmissionUnknown extends Error {}

export function validRunId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w-][\w.-]{0,255}$/.test(id);
}

export async function submitLocalWorkflow(input: CreateRunInput, uncertain: () => void) {
  const body = workflowBody(input);
  try {
    const response = await backendRequest<BackendStartRunResponse>(
      'POST',
      '/api/v1/runs',
      body,
      undefined,
      'localSubmission',
    );
    if (validRunId(response?.run_id)) return response.run_id;
  } catch (error) {
    if (error instanceof ExecutionBackendApiError && error.status >= 400 && error.status < 500) throw error;
  }
  // Recover only a unique match for this freshly allocated worktree. Never repeat the POST.
  const list = await backendRequest<BackendRunListResponse>(
    'GET',
    '/api/v1/runs',
    undefined,
    undefined,
    'localSubmission',
  ).catch(() => undefined);
  if (Array.isArray(list?.runs)) {
    const matches = list.runs.filter(run => run?.kind === 'workflow' && run.work_dir === input.workspacePath);
    if (matches.length === 1 && validRunId(matches[0].run_id)) return matches[0].run_id;
  }
  uncertain();
  throw new SubmissionUnknown();
}

export async function startWorkflowRun(
  input: CreateRunInput,
  onAccepted?: (runId: string) => void,
  lookup?: WorkflowVersionLookup,
): Promise<Run> {
  const body = workflowBody(input);
  const context = requests.signal;
  const started = await backendRequest<BackendStartRunResponse>('POST', '/api/v1/runs', body);
  onAccepted?.(started.run_id);
  context.throwIfAborted();
  return getRun(started.run_id, lookup).catch(() => {
    throw new ExecutionBackendApiError(0, 'Run was submitted, but its details could not be loaded.');
  });
}

export async function startSessionRun(input: CreateRunInput, onAccepted?: (id: string) => void): Promise<Run> {
  if (!input.workspacePath) {
    throw new ExecutionBackendApiError(422, '启动会话需要先选择工作区');
  }
  const prompt = input.prompt?.trim();
  if (!prompt) {
    throw new ExecutionBackendApiError(422, '会话模式需要填写提示词');
  }
  const body: Record<string, unknown> = {
    project_dir: input.workspacePath,
    prompt,
  };
  const options = input.sessionOptions;
  if (options) {
    body.cli_wrapper = options.cli_wrapper;
    body.evaluator = options.evaluator;
    if (input.reviewerEnabled !== false) {
      body.reviewer_model = options.reviewer_model;
      body.reviewer_provider_index = options.reviewer_provider_index;
      body.reviewer_task_goal = options.reviewer_task_goal;
      body.reviewer_thinking_mode = options.reviewer_thinking_mode;
      body.reviewer_thinking_budget_tokens = options.reviewer_thinking_budget_tokens;
    }
  }
  if (input.sessionRuntime) body.runtime = input.sessionRuntime;
  if (input.model?.trim()) body.model = input.model.trim();
  if (input.providerIndex !== undefined) body.provider_index = input.providerIndex;
  if (input.systemPrompt?.trim()) body.system_prompt = input.systemPrompt.trim();
  if (input.maxIterations !== undefined) body.max_iterations = input.maxIterations;
  if (input.reviewerEnabled !== undefined) body.reviewer_enabled = input.reviewerEnabled;
  const context = requests.signal;
  const started = await backendRequest<{ session_id?: string; error?: string }>(
    'POST',
    '/api/v1/sessions/start',
    body,
  );
  if (!started.session_id) throw new ExecutionBackendApiError(422, started.error ?? 'Missing session ID.');
  onAccepted?.(started.session_id);
  context.throwIfAborted();
  rememberSession(started.session_id, input.sessionRuntime);
  return getRun(started.session_id).catch(() => {
    throw new ExecutionBackendApiError(0, 'Session was submitted, but its details could not be loaded.');
  });
}

export async function listRuns(lookup?: WorkflowVersionLookup, directories?: Map<Run, string>): Promise<Run[]> {
  const context = requests.signal;
  const [runsResponse, sessions] = await Promise.all([
    backendRequest<BackendRunListResponse>('GET', '/api/v1/runs'),
    backendRequest<BackendSessionRecord[]>('GET', '/api/v1/sessions'),
  ]);
  context.throwIfAborted();
  for (const session of sessions) sessionRunIds.add(session.id);
  const runs = await Promise.all(runsResponse.runs.map(record => mapRecordedRun(record, lookup)));
  context.throwIfAborted();
  const standalone = sessions.map(mapSession);
  if (directories) {
    runsResponse.runs.forEach((record, i) => {
      if (record.work_dir) directories.set(runs[i], record.work_dir);
    });
    sessions.forEach((session, i) => {
      if (session.project_dir && !session.run_id) directories.set(standalone[i], session.project_dir);
    });
  }
  return [...runs, ...standalone];
}

export async function getRunGraph(runId: string): Promise<GraphSnapshot> {
  const state = await backendRequest<unknown>('GET', `/api/v1/runs/${encodeURIComponent(runId)}/state`);
  return readGraphSnapshot(state);
}

export function getWorkflowRunDetails(runId: string): Promise<BackendRunDetailResponse> {
  return backendRequest('GET', `/api/v1/runs/${encodeURIComponent(runId)}`);
}

export function getSessionRunDetails(id: string): Promise<BackendSessionRecord> {
  return backendRequest('GET', `/api/v1/sessions/${encodeURIComponent(id)}`);
}

export async function stopStandaloneSession(id: string): Promise<void> {
  const response = await backendRequest<{ ok?: boolean }>(
    'POST',
    `/api/v1/sessions/${encodeURIComponent(id)}/stop`,
    undefined,
    60_000,
  );
  if (response.ok !== true) throw new ExecutionBackendApiError(0, 'The controller did not confirm the session stop.');
}

export async function getRun(runId: string, lookup?: WorkflowVersionLookup): Promise<Run> {
  if (sessionRunIds.has(runId)) {
    return mapSession(await getSessionRunDetails(runId));
  }
  try {
    return mapRecordedRun((await getWorkflowRunDetails(runId)).run, lookup);
  } catch (error) {
    if (error instanceof ExecutionBackendApiError && error.status === 404) {
      const session = await backendRequest<BackendSessionRecord>(
        'GET',
        `/api/v1/sessions/${encodeURIComponent(runId)}`,
      );
      sessionRunIds.add(runId);
      return mapSession(session);
    }
    throw error;
  }
}

export async function stopRun(runId: string): Promise<Run> {
  const context = requests.signal;
  if (sessionRunIds.has(runId)) {
    const target = await sessionControlTarget(runId);
    context.throwIfAborted();
    await backendRequest('POST', `${target.path}/stop`);
    context.throwIfAborted();
    return getRun(runId);
  }
  await backendRequest<{ run_id: string; status: string; accepted: boolean }>(
    'POST',
    `/api/v1/runs/${encodeURIComponent(runId)}/stop`,
  );
  context.throwIfAborted();
  return getRun(runId);
}

export async function getRunSessions(runId: string): Promise<RunSession[]> {
  return (await getWorkflowRunDetails(runId)).sessions;
}

async function sessionControlTarget(sessionId: string): Promise<{ path: string; workflowMember: boolean }> {
  const sessionPath = `/sessions/${encodeURIComponent(sessionId)}`;
  const path = '/api/v1' + sessionPath;
  const session = await backendRequest<BackendSessionRecord>('GET', path);
  if (session.id !== sessionId) throw new ExecutionBackendApiError(404, `Session not found: ${sessionId}`);
  if (session.run_id) {
    const runPath = `/api/v1/runs/${encodeURIComponent(session.run_id)}`;
    try {
      const { run } = await backendRequest<BackendRunDetailResponse>('GET', runPath);
      if (run.kind === 'workflow') return { path: runPath + sessionPath, workflowMember: true };
    } catch (error) {
      if (!(error instanceof ExecutionBackendApiError && error.status === 404)) throw error;
    }
  }
  return { path, workflowMember: false };
}

export async function setSessionPaused(sessionId: string, paused: boolean): Promise<void> {
  const context = requests.signal;
  const target = await sessionControlTarget(sessionId);
  context.throwIfAborted();
  await backendRequest('POST', `${target.path}/${paused ? 'pause' : 'resume'}`);
}

export async function sendSessionReply(sessionId: string, message: string): Promise<void> {
  const text = message.trim();
  if (!text) throw new ExecutionBackendApiError(422, 'text is required');
  const context = requests.signal;
  const target = await sessionControlTarget(sessionId);
  context.throwIfAborted();
  await backendRequest('POST', `${target.path}/send`, target.workflowMember ? { prompt: text } : { text });
}

export async function injectSessionPrompt(runId: string, sessionId: string, prompt: string): Promise<void> {
  await backendRequest<{ run_id: string; session_id: string; accepted: boolean }>(
    'POST',
    `/api/v1/runs/${encodeURIComponent(runId)}/sessions/${encodeURIComponent(sessionId)}/inject`,
    { prompt },
  );
}

export async function importSessionToInsight(
  sessionId: string,
  insightUrl: string,
  requireFramework = false,
): Promise<InsightImportResult> {
  const signal = requests.signal;
  const sessionPath = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
  const transcript = await backendRequest<{
    ok: boolean;
    source?: string;
    sessionId?: string;
    filePath?: string;
    error?: string;
  }>('GET', `${sessionPath}/transcript-source`).catch(error => {
    if (error instanceof ExecutionBackendApiError && error.status === 404) return undefined;
    throw error;
  });
  signal.throwIfAborted();
  if (transcript === undefined || (requireFramework && transcript.ok === false)) {
    const session = await backendRequest<{ native_session_id?: string }>('GET', sessionPath);
    signal.throwIfAborted();
    if (!session?.native_session_id) {
      return { ok: false, error: 'Axcor 尚未记录此会话的原生会话 ID。' };
    }
    return findInsightSession(insightUrl, session.native_session_id, signal, requireFramework);
  }
  if (transcript?.ok === false) return { ok: false, error: transcript.error };
  if (!transcript?.ok || !transcript.source || !transcript.sessionId || !transcript.filePath) {
    throw new Error('Workflow Controller 未返回有效的会话转录源。');
  }
  return importInsightTranscript(
    insightUrl,
    {
      source: transcript.source,
      sessionId: transcript.sessionId,
      filePath: transcript.filePath,
    },
    signal,
  );
}

export async function listProviders(): Promise<ProviderKey[]> {
  const result = await backendRequest<{ keys?: ProviderKey[] }>('GET', '/api/v1/auth/keys');
  return result.keys ?? [];
}

// Older Controllers expose only a provider index. Resolve it outside the run polling path.
export async function getSessionRuntime(id: string): Promise<string | undefined> {
  const startedWith = sessionRuntimes.get(id);
  if (startedWith) return startedWith;
  const context = requests.signal;
  const session = await getSessionRunDetails(id);
  context.throwIfAborted();
  if (session.runtime) return session.runtime;
  if (session.provider_index == null || !session.model) return undefined;
  const { providers } = await providerStatus();
  return providers?.find(p => p.index === session.provider_index && p.model === session.model)?.runtime;
}

function providerStatus() {
  return backendRequest<{
    providers?: Array<{
      index: number;
      runtime?: string;
      model?: string;
      status: string;
      is_active?: boolean;
      worker_validation?: ProviderValidation;
      reviewer_validation?: ProviderValidation;
    }>;
  }>('GET', '/api/v1/auth/status');
}
export async function listSessionModels(runtime?: string): Promise<SessionModelOption[]> {
  const result = await providerStatus();
  const models = new Map<string, SessionModelOption>();
  const reviewerModels: SessionModelOption[] = [];
  for (const provider of result.providers ?? []) {
    const model = provider.model?.trim();
    if (!model || (provider.status !== 'unused' && provider.status !== 'active')) continue;
    if (runtime === undefined) {
      const validation = provider.reviewer_validation;
      if (validation?.status !== 'valid') continue;
      const modes =
        Array.isArray(validation.thinking_modes) && validation.thinking_modes.length
          ? validation.thinking_modes
          : [validation.thinking_mode];
      const thinkingModes = REVIEWER_THINKING_MODES.filter(mode => modes.includes(mode));
      reviewerModels.push({ model, providerIndex: provider.index, thinkingModes });
      continue;
    }
    if (provider.runtime !== runtime) continue;
    if (provider.worker_validation?.status === 'invalid' || provider.worker_validation?.success === false) continue;
    if (!models.has(model) || provider.is_active) models.set(model, { model, providerIndex: provider.index });
  }
  return runtime === undefined ? reviewerModels : [...models.values()];
}

export async function saveProviders(keys: ProviderKeyInput[]): Promise<{ ok: boolean; error?: string }> {
  const result = await backendRequest<{ ok?: boolean; error?: string }>(
    'POST',
    '/api/v1/auth/keys',
    { keys },
    REQUEST_TIMEOUT_MS + keys.length * PROVIDER_SAVE_VALIDATION_TIMEOUT_MS_PER_ENTRY,
  );
  return { ok: result.ok === true, error: result.error };
}

export async function deleteProvider(providerIndex: number): Promise<void> {
  await backendRequest<{ ok: boolean }>('DELETE', `/api/v1/auth/keys/${providerIndex}`);
}

export async function activateProvider(providerIndex: number): Promise<{ ok: boolean; activeIndex?: number }> {
  const result = await backendRequest<{ ok?: boolean; active_index?: number }>('POST', '/api/v1/auth/activate', {
    index: providerIndex,
  });
  return { ok: result.ok === true, activeIndex: result.active_index };
}

export async function testProvider(providerIndex: number): Promise<ProviderTestResult> {
  return backendRequest<ProviderTestResult>(
    'POST',
    `/api/v1/auth/keys/${providerIndex}/test`,
    undefined,
    PROVIDER_TEST_TIMEOUT_MS,
  );
}

export async function testProviderKey(
  key: string,
  model: string,
  baseUrl: string,
  runtime?: string,
): Promise<ProviderTestResult> {
  return backendRequest<ProviderTestResult>(
    'POST',
    '/api/v1/auth/test-key',
    { key, model, base_url: baseUrl, ...(runtime ? { runtime } : {}) },
    PROVIDER_TEST_TIMEOUT_MS,
  );
}

type ControllerPlugin = 'breather' | 'agent_traceback';

export async function pluginEnabled(name: ControllerPlugin) {
  const { plugins } = await backendRequest<{ plugins: { name: string; enabled: boolean }[] }>(
    'GET',
    '/api/v1/plugins',
  );
  const state = plugins.find(plugin => plugin.name === name)?.enabled;
  return typeof state === 'boolean' ? state : undefined;
}

export async function setPluginEnabled(name: ControllerPlugin, desired: boolean) {
  const context = requests.signal;
  const enabled = await pluginEnabled(name);
  context.throwIfAborted();
  if (typeof enabled !== 'boolean') throw new Error(name + ' plugin not found');
  if (enabled === desired) return;
  const result = await backendRequest<{ enabled?: boolean; error?: string }>(
    'POST',
    '/api/v1/plugins/' + name + '/toggle',
  );
  if (result.enabled !== desired) throw new Error(result.error || name + ' toggle failed');
}

async function handoffPhase(id: string): Promise<HandoffInfo['phase']> {
  const state = await backendRequest<{
    finalizing: boolean;
    pending: boolean;
    force_pending: boolean;
    stop_armed: boolean;
  }>('GET', '/api/breather/state?session_id=' + encodeURIComponent(id));
  if (state.finalizing) return 'finalizing';
  return state.pending || state.force_pending || state.stop_armed ? 'pending' : 'idle';
}

export async function getHandoff(id: string): Promise<HandoffInfo> {
  const context = requests.signal;
  const [enabled, chain, session] = await Promise.all([
    pluginEnabled('breather'),
    backendRequest<{
      predecessors: { from_session_id: string }[];
      successors: { to_session_id: string }[];
      error?: string;
    }>('GET', '/api/v1/sessions/' + encodeURIComponent(id) + '/chain'),
    getSessionRunDetails(id),
  ]);
  context.throwIfAborted();
  if (chain.error) throw new Error(chain.error);
  return {
    enabled,
    role: session.role,
    phase: enabled ? await handoffPhase(id) : 'idle',
    previous: chain.predecessors.map(edge => edge.from_session_id),
    next: chain.successors.map(edge => edge.to_session_id),
  };
}

export async function changeHandoff(id: string, action: HandoffAction): Promise<void> {
  const context = requests.signal;
  if (action === 'enable' || action === 'disable') {
    return setPluginEnabled('breather', action === 'enable');
  }
  // Breather can fall back to the first worker when an unknown ID is supplied.
  const session = await getSessionRunDetails(id);
  context.throwIfAborted();
  if (!id || session.id !== id || session.state !== 'running') throw new Error('Session is not running');
  if (action === 'cancel-agent' && session.role === 'handoff_agent') {
    const result = await backendRequest<{ ok: boolean; error?: string }>(
      'POST',
      '/api/v1/sessions/' + encodeURIComponent(id) + '/cancel-handoff',
    );
    if (!result.ok) throw new Error(result.error || 'Handoff cancellation failed');
    return;
  }
  if (session.role !== 'worker') throw new Error('Handoff requires a worker session');
  if (action === 'cancel') {
    const phase = await handoffPhase(id);
    context.throwIfAborted();
    if (phase !== 'pending') throw new Error('Handoff is no longer pending');
    const result = await backendRequest<{ ok: boolean }>('POST', '/api/breather/cancel', { session_id: id });
    if (!result.ok) throw new Error('Handoff cancellation failed');
    return;
  }
  if (action !== 'request' && action !== 'force') throw new Error('Invalid handoff action');
  const result = await backendRequest<{
    handoff_triggered: boolean;
    reason?: string;
    context?: { percentage?: number | null };
  }>('POST', '/api/breather/handoff', { session_id: id, force: action === 'force' });
  if (result.handoff_triggered) return;
  if (result.reason === 'context_usage_unknown') throw new Error('无法获取上下文用量，未触发交接。');
  const usage = result.context?.percentage;
  if (!result.reason && typeof usage === 'number') {
    throw new Error(`上下文用量 ${usage.toFixed(1)}%，未超过交接阈值。`);
  }
  throw new Error(result.reason || 'Handoff rejected');
}
