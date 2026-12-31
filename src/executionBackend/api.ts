import type { Run, RunEvent, RunStatus, WorkflowVersion } from '../shared/protocol';
import { eventPayloadRecord } from '../shared/run';
import type { RunSession } from '../shared/executionBackendIpc';

// API v1 wire types consumed by the workbench and their mappings to the shared protocol.

export type BackendRunStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'stopped';

export interface BackendRun {
  run_id: string;
  kind: string;
  format: string;
  status: BackendRunStatus;
  program_ref: string;
  params: Record<string, string>;
  label: string | null;
  work_dir: string | null;
  max_parallel: number | null;
  pause_reason: string | null;
  created_at: string;
  finished_at: string | null;
  reopened_at: string | null;
  error: string | null;
  member_count: number;
  running_count: number;
  workflow_version?: unknown;
}

export interface BackendRunListResponse {
  runs: BackendRun[];
}

export interface BackendRunDetailResponse {
  run: BackendRun;
  sessions: RunSession[];
}

export interface BackendStartRunResponse {
  run_id: string;
  status: BackendRunStatus;
  format: string;
  kind: string;
}

export interface BackendEventPage {
  events: BackendEvent[];
  next_cursor: string;
  limit: number;
}

export interface BackendEvent {
  context?: string | null;
  id: number;
  run_id: string;
  session_id?: string | null;
  iteration?: number | null;
  timestamp: string;
  event_type: string;
  data: unknown;
  source: 'run_events' | 'events';
}

const RUN_STATUS_MAP: Record<BackendRunStatus, RunStatus> = {
  pending: 'queued',
  running: 'running',
  paused: 'paused',
  completed: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
};

export function mapRunStatus(status: string): RunStatus {
  return RUN_STATUS_MAP[status as BackendRunStatus] ?? 'queued';
}

export function mapRun(record: BackendRun): Run {
  const workflowVersion = mapWorkflowVersion(record.workflow_version);
  return {
    id: record.run_id,
    workflowId: record.label || workflowVersion?.path || record.program_ref || record.run_id,
    status: mapRunStatus(record.status),
    createdAt: record.created_at,
    updatedAt: record.finished_at ?? record.reopened_at ?? record.created_at,
    runtimeId: 'workflow',
    ...(record.kind === 'workflow' && record.format === 'graph-yaml@1' && { graphRun: true }),
    memberCount: record.member_count,
    runningCount: record.running_count,
    ...(workflowVersion && { workflowVersion }),
  };
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function gitCommit(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value : undefined;
}

function gitPath(value: unknown): string | undefined {
  const path = nonemptyString(value);
  if (path?.includes('\0')) return undefined;
  return path?.split('/').some(part => part === '' || part === '.' || part === '..') ? undefined : path;
}

function mapWorkflowVersion(raw: unknown): WorkflowVersion | undefined {
  const record = eventPayloadRecord(raw);
  if (!record) return undefined;
  const { kind } = record;
  if (kind !== 'commit' && kind !== 'draft' && kind !== 'unverified') return undefined;
  const commit = gitCommit(record.commit);
  const path = gitPath(record.path);
  const repository = nonemptyString(record.repository);
  const baseCommit = gitCommit(record.base_commit);
  const reason = nonemptyString(record.reason);
  const dependencies = Array.isArray(record.dependencies)
    ? record.dependencies.flatMap(value => {
        const dependency = eventPayloadRecord(value);
        const path = gitPath(dependency?.path);
        if (!path) return [];
        const repository = nonemptyString(dependency?.repository);
        const commit = gitCommit(dependency?.commit);
        return [{ path, ...(repository && { repository }), ...(commit && { commit }) }];
      })
    : undefined;
  const pinned = kind === 'commit' && commit && path && repository;
  return {
    kind: kind === 'commit' && !pinned ? 'unverified' : kind,
    ...(pinned && { commit }),
    ...(path && { path }),
    ...(repository && { repository }),
    ...(baseCommit && { baseCommit }),
    ...(reason && { reason }),
    ...(dependencies?.length && { dependencies }),
  };
}

export interface BackendSessionRecord {
  birth_handoff_doc?: string | null;
  native_session_id?: string | null;
  plugin_metadata?: {
    agent_traceback?: { birth_traceback?: { origin_session_id?: string; origin_checkpoint_id?: string } };
  };
  runtime?: string;
  provider_index?: number | null;
  id: string;
  name?: string | null;
  role?: string | null;
  run_id?: string | null;
  state?: string;
  created_at?: string | null;
  created_at_iso?: string | null;
  stop_reason?: string | null;
  loop_status?: string | null;
  project_dir?: string;
  model?: string | null;
  current_iteration?: number;
  max_iterations?: number;
  elapsed_seconds?: number;
  context_window?: number | null;
}

export interface BackendSessionEventPage {
  cursor: string;
  events: Array<Pick<BackendEvent, 'timestamp' | 'event_type' | 'data' | 'iteration'>>;
}

const SESSION_STATUS_MAP: Record<string, RunStatus> = {
  creating: 'queued',
  idle: 'queued',
  waiting_retry: 'queued',
  running: 'running',
  paused: 'paused',
  completed: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
};

export function mapSession(session: BackendSessionRecord): Run {
  const createdAt = session.created_at_iso || session.created_at || '';
  const birth = session.plugin_metadata?.agent_traceback?.birth_traceback;
  const origin = nonemptyString(birth?.origin_session_id);
  const checkpoint = nonemptyString(birth?.origin_checkpoint_id);
  let status = SESSION_STATUS_MAP[session.state ?? ''] ?? 'queued';
  if (session.state === 'idle') {
    if (session.stop_reason === 'user_pause') status = 'paused';
    if (['max_iterations', 'reviewer_complete', 'evaluator_complete'].includes(session.stop_reason ?? ''))
      status = 'completed';
  }
  return {
    id: session.id,
    workflowId: session.name || session.id,
    status,
    createdAt,
    updatedAt: createdAt,
    runtimeId: 'session',
    ...(origin && checkpoint && { traceback: { origin, checkpoint, directory: session.project_dir ?? '' } }),
    model: session.model || undefined,
    iteration: session.current_iteration,
    maxIterations: session.max_iterations,
    elapsedSeconds: session.elapsed_seconds,
    sessionRole: session.role ?? undefined,
    handoffDocument: session.birth_handoff_doc ?? undefined,
    sessionDirectory: session.project_dir,
    contextWindow: session.context_window ?? undefined,
  };
}

export function mapEvent(raw: BackendEvent): RunEvent {
  return {
    id: String(raw.id),
    runId: raw.run_id,
    type: raw.event_type,
    timestamp: raw.timestamp,
    ...(raw.session_id ? { stepId: raw.session_id } : {}),
    ...(raw.context ? { context: raw.context } : {}),
    source: raw.source,
    payload: parseEventData(raw.data),
  };
}

function parseEventData(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

export class ExecutionBackendApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ExecutionBackendApiError';
    this.status = status;
  }
}
