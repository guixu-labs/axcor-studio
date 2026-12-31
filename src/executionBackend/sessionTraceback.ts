import type {
  CheckpointEntry,
  CheckpointFile,
  CheckpointRef,
  SessionCheckpoint,
  SessionTracebackInfo,
} from '../shared/executionBackendIpc';
import { isTerminalRun } from '../shared/run';
import { ExecutionBackendApiError, mapSession } from './api';
import {
  backendRequest,
  executionWorkspaceSignal,
  getSessionRunDetails,
  pluginEnabled,
  rememberSession,
  setPluginEnabled,
} from './http';

function segment(id: string) {
  if (typeof id !== 'string' || !id.trim() || id === '.' || id === '..') throw Error('Invalid traceback ID');
  return encodeURIComponent(id);
}

// Plugin routes are mounted under /api/sessions, separate from the kernel's /api/v1/sessions.
const sessionPath = (id: string) => '/api/sessions/' + segment(id);

export function setSessionTracebackEnabled(enabled: boolean) {
  if (typeof enabled !== 'boolean') throw Error('Invalid Agent Traceback setting');
  return setPluginEnabled('agent_traceback', enabled);
}

async function listCheckpoints(id: string) {
  const result = await backendRequest<{ checkpoints: SessionCheckpoint[]; error?: string }>(
    'GET',
    sessionPath(id) + '/checkpoints',
  );
  if (result.error || !Array.isArray(result.checkpoints)) throw Error(result.error || 'Invalid checkpoint list');
  return result.checkpoints.filter(cp => cp.session_id === id && cp.checkpoint_id);
}

export async function getSessionTraceback(id?: string): Promise<SessionTracebackInfo> {
  const signal = executionWorkspaceSignal();
  const enabled = await pluginEnabled('agent_traceback').catch(error => {
    if (error instanceof ExecutionBackendApiError && error.status === 404) return undefined;
    throw error;
  });
  signal.throwIfAborted();
  if (!enabled || id === undefined) return { enabled, checkpoints: [] };
  const base = sessionPath(id);
  const [session, checkpoints, { runtime }] = await Promise.all([
    getSessionRunDetails(id),
    listCheckpoints(id),
    backendRequest<{ runtime: string }>('GET', base + '/traceback/runtime'),
  ]);
  signal.throwIfAborted();
  if (session.id !== id) throw Error('Session not found');
  const info: SessionTracebackInfo = { enabled, checkpoints, runtime };
  if (runtime !== 'opencode' && runtime !== 'claude_cli') info.blocked = 'unsupported';
  else if (
    !isTerminalRun(mapSession(session)) &&
    !(session.state === 'idle' && session.loop_status === 'no' && session.stop_reason !== 'user_pause')
  )
    info.blocked = 'unfinished';
  else if (!session.native_session_id) info.blocked = 'noTranscript';
  return info;
}

function verifyCheckpoint(checkpoints: SessionCheckpoint[], ref: CheckpointRef) {
  const cp = checkpoints.find(item => item.checkpoint_id === ref.checkpoint_id);
  if (!cp || cp.status !== 'ok' || !cp.git_ref || cp.git_ref !== ref.git_ref)
    throw Error('检查点已变化或文件快照不可用，请刷新后再试。');
}

// The plugin resolves previews by checkpoint ID. Verify session ownership before reading any snapshot.
async function preview<T>(ref: CheckpointRef, kind: 'files' | 'file', path: string) {
  const signal = executionWorkspaceSignal();
  if (typeof path !== 'string' || (path && path.split('/').some(part => !part || part === '.' || part === '..')))
    throw Error('Invalid checkpoint path');
  verifyCheckpoint(await listCheckpoints(ref.session_id), ref);
  signal.throwIfAborted();
  const base = sessionPath(ref.session_id) + '/checkpoints/' + segment(ref.checkpoint_id);
  const result = await backendRequest<T & { error?: string }>(
    'GET',
    base + '/' + kind + (path ? '?path=' + encodeURIComponent(path) : ''),
  );
  if (result.error) throw Error(result.error);
  return result;
}

export async function listCheckpointFiles(ref: CheckpointRef, path: string) {
  const { entries } = await preview<{ entries: CheckpointEntry[] }>(ref, 'files', path);
  if (!Array.isArray(entries)) throw Error('Invalid checkpoint directory');
  const prefix = path ? path + '/' : '';
  return entries.map(entry => {
    if (!entry.name || entry.path !== prefix + entry.name || typeof entry.is_dir !== 'boolean')
      throw Error('Cannot preview this checkpoint directory');
    // Agent Traceback 0.1.0 forwards git ls-tree's C-quoted UTF-8 names.
    if (!entry.name.startsWith('"') || !entry.name.endsWith('"')) return entry;
    const name: string = JSON.parse(
      entry.name.replace(/\\\\|(?:\\[23][0-7]{2})+/g, bytes =>
        bytes === '\\\\'
          ? bytes
          : Buffer.from(
              bytes
                .slice(1)
                .split('\\')
                .map(value => parseInt(value, 8)),
            ).toString(),
      ),
    );
    return { ...entry, name, path: prefix + name };
  });
}

export async function readCheckpointFile(ref: CheckpointRef, path: string) {
  if (!path) throw Error('Missing checkpoint file');
  const file = await preview<CheckpointFile>(ref, 'file', path);
  if (file.path !== path || typeof file.content !== 'string') throw Error('Cannot preview this checkpoint file');
  return file;
}

export async function replaySession(ref: CheckpointRef, runtime: string) {
  const signal = executionWorkspaceSignal();
  const info = await getSessionTraceback(ref.session_id);
  signal.throwIfAborted();
  if (!info.enabled || info.blocked || runtime !== info.runtime)
    throw Error('会话状态或运行时已变化，请刷新检查点后再试。');
  verifyCheckpoint(info.checkpoints, ref);
  const uncertain = '未能确认回滚结果，请先检查运行记录，避免重复启动新会话。';
  const result = await backendRequest<{
    ok: boolean;
    error?: string;
    session_id?: string;
    origin_checkpoint_id?: string;
  }>(
    'POST',
    sessionPath(ref.session_id) + '/traceback',
    { checkpoint_id: ref.checkpoint_id, runtime },
    120_000,
  ).catch(error => {
    if (error instanceof ExecutionBackendApiError && error.status > 0 && error.status < 500) throw error;
    throw Error(uncertain + ' ' + String(error));
  });
  signal.throwIfAborted();
  if (result?.ok === false || result?.error) throw Error(result.error || 'Agent Traceback rejected this checkpoint');
  const id = result?.session_id;
  if (
    result?.ok !== true ||
    typeof id !== 'string' ||
    !id.trim() ||
    id === ref.session_id ||
    result.origin_checkpoint_id !== ref.checkpoint_id
  )
    throw Error(uncertain);
  rememberSession(id, runtime);
  return id;
}
