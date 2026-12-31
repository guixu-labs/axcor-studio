import { bundledBin } from '../bundledServices';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import os from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { ServiceStartupError, serviceExitError, serviceSpawnError } from '../serviceStartupError';
import { setTimeout as delay } from 'node:timers/promises';
import type { InsightImportResult } from '../shared/executionBackendIpc';

import { localInsightPort } from '../localRuntime';
import { recordedInsights } from './insightInstance';
import { captureStartupOutput, stopOwned } from '../serviceProcess';
import { executableName, localToolDirectories } from '../platform';

export let insightBaseUrl = `http://127.0.0.1:${localInsightPort}`;

let child: ChildProcess | undefined;
let starting: Promise<void> | undefined;
let stopping = false;

function findExecutable(path: string, command: string): string | undefined {
  return path
    .split(delimiter)
    .filter(isAbsolute)
    .map(directory => join(directory, command))
    .find(file => {
      try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

async function insightLaunchPath(home: string): Promise<string> {
  const path = [process.env.PATH, ...localToolDirectories(home)].filter(Boolean).join(delimiter);
  if (process.platform === 'win32') return path;
  const canLaunch = (searchPath: string) =>
    findExecutable(searchPath, 'context-insight') && findExecutable(searchPath, 'node');
  if (canLaunch(path)) return path;

  const npm = findExecutable(path, 'npm');
  if (npm && findExecutable(path, 'node')) {
    try {
      const { stdout } = await promisify(execFile)(npm, ['prefix', '-g'], {
        cwd: home,
        env: { ...process.env, PATH: path },
        timeout: 2_000,
        maxBuffer: 16_384,
      });
      const prefix = stdout.trim();
      const npmPath = [join(prefix, 'bin'), path].join(delimiter);
      if (isAbsolute(prefix) && canLaunch(npmPath)) return npmPath;
    } catch {
      // A missing or unresponsive npm does not prevent NVM discovery.
    }
  }

  const nvmHome = process.env.NVM_DIR;
  const versions = join(nvmHome && isAbsolute(nvmHome) ? nvmHome : join(home, '.nvm'), 'versions', 'node');
  try {
    const installed = readdirSync(versions).filter(version => /^v\d+\.\d+\.\d+$/.test(version));
    installed.sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
    for (const version of installed) {
      const bin = join(versions, version, 'bin');
      if (canLaunch(bin)) return [bin, path].join(delimiter);
    }
  } catch {
    // NVM is optional.
  }
  return path;
}

export async function probeInsight(url: string, timeout = 1500): Promise<boolean> {
  try {
    const response = await fetch(url + '/api/observe/data?pageSize=1', {
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
    });
    if (response.ok) {
      const data = (await response.json()) as { items?: unknown } | null;
      return Array.isArray(data?.items);
    }
  } catch {
    // A stopped or still-starting instance is reported as unavailable.
  }
  return false;
}

export async function getInsightStatus(): Promise<{ running: boolean; port: number }> {
  return { running: await probeInsight(insightBaseUrl), port: Number(new URL(insightBaseUrl).port || 80) };
}

export async function findInsightSession(
  url: string,
  sessionId: string,
  workspaceSignal: AbortSignal,
  requireFramework = false,
): Promise<InsightImportResult> {
  if (requireFramework) {
    const path = new URL('/api/observe/data', url);
    path.search = new URLSearchParams({ kind: 'session', q: sessionId, pageSize: '100' }).toString();
    const signal = AbortSignal.any([workspaceSignal, AbortSignal.timeout(10_000)]);
    const response = await fetch(path, { redirect: 'error', signal });
    const result = (await response.json().catch(() => null)) as {
      items?: Array<{ taskId?: string; framework?: string }>;
      total?: number;
    } | null;
    signal.throwIfAborted();
    if (!response.ok || !Array.isArray(result?.items) || result.total !== result.items.length) {
      return { ok: false, error: 'Insight could not uniquely identify the indexed session.' };
    }
    const matches = result.items.filter(item => item?.taskId === sessionId);
    const framework = matches.length === 1 ? matches[0].framework : undefined;
    if (typeof framework !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(framework)) {
      return { ok: false, error: 'Insight could not uniquely identify the indexed session.' };
    }
    return {
      ok: true,
      sessionId,
      imported: false,
      framework,
      insightUrl: `/run/solo:${encodeURIComponent(sessionId)}?framework=${framework}`,
    };
  }
  const path = new URL('/api/observe/stats', url);
  path.searchParams.set('taskId', sessionId);
  const signal = AbortSignal.any([workspaceSignal, AbortSignal.timeout(10_000)]);
  const response = await fetch(path, { redirect: 'error', signal });
  signal.throwIfAborted();
  if (response.status === 404) {
    return { ok: false, error: 'Context Insight 中还没有此会话。请在 Insight 中导入会话转录后重试。' };
  }
  if (!response.ok) return { ok: false, error: `Context Insight API 错误（${response.status}）` };
  const result = (await response.json().catch(() => null)) as { taskId?: string } | null;
  signal.throwIfAborted();
  if (result?.taskId !== sessionId) return { ok: false, error: 'Context Insight 未返回匹配的会话。' };
  return { ok: true, sessionId, imported: false, insightUrl: `/run/solo:${encodeURIComponent(sessionId)}` };
}

interface InsightTurn {
  turnId: string;
  role: string;
  isSubagent: boolean;
}

// The session list and the turn summary are themselves previews. Only the turn detail has the full text.
export async function readInitialUserMessage(url: string, taskId: string, preview: string, workspace: AbortSignal) {
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(5000)]);
  const id = encodeURIComponent(taskId);
  const list = await fetch(new URL(`/api/observe/run/solo:${id}/turns?member=${id}&pageSize=1`, url), {
    redirect: 'error',
    signal,
  });
  if (!list.ok) return;
  const { items } = (await list.json()) as { items?: Array<InsightTurn & { member?: { taskId: string } }> };
  const first = items?.[0];
  if (
    first?.member?.taskId !== taskId ||
    first.role !== 'user' ||
    first.isSubagent !== false ||
    typeof first.turnId !== 'string' ||
    !/^[\w-]+$/.test(first.turnId)
  )
    return;
  const detail = await fetch(new URL('/api/observe/turn/' + encodeURIComponent(first.turnId), url), {
    redirect: 'error',
    signal,
  });
  if (!detail.ok) return;
  const turn = (await detail.json()) as InsightTurn & { taskId: string; content?: string };
  signal.throwIfAborted();
  if (
    turn?.taskId === taskId &&
    turn.turnId === first.turnId &&
    turn.role === 'user' &&
    turn.isSubagent === false &&
    typeof turn.content === 'string' &&
    turn.content.startsWith(preview)
  )
    return turn.content;
}

export async function importInsightTranscript(
  url: string,
  transcript: { source: string; sessionId: string; filePath: string },
  workspaceSignal: AbortSignal,
): Promise<InsightImportResult> {
  const signal = AbortSignal.any([workspaceSignal, AbortSignal.timeout(30_000)]);
  const response = await fetch(new URL('/api/ingest/import-file', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(transcript),
    redirect: 'error',
    signal,
  });
  const result = (await response.json().catch(() => null)) as {
    imported?: boolean;
    reason?: string;
    taskId?: string;
    framework?: string;
    error?: string;
  } | null;
  signal.throwIfAborted();
  if (!response.ok) return { ok: false, error: result?.error ?? `Context Insight API 错误（${response.status}）` };
  if (result?.reason === 'no-interactions')
    return { ok: false, error: 'Context Insight 未从转录文件中读到会话内容。' };
  if (typeof result?.imported !== 'boolean') return { ok: false, error: 'Context Insight 未返回有效的导入结果。' };
  const sessionId = result.taskId || transcript.sessionId;
  return {
    ok: true,
    sessionId,
    imported: result.imported,
    ...(typeof result.framework === 'string' &&
      result.reason !== 'imported-empty' && { framework: result.framework }),
    insightUrl: `/run/solo:${encodeURIComponent(sessionId)}`,
  };
}

async function startInsight(onStarting?: () => void): Promise<void> {
  const records = recordedInsights();
  for (const record of records) {
    const url = `http://127.0.0.1:${record.port}`;
    let ready = await probeInsight(url);
    if (!ready && !stopping) {
      await delay(500);
      ready = await probeInsight(url);
    }
    if (ready) {
      await record.verifyIdentity(url);
      insightBaseUrl = url;
      return;
    }
  }
  for (const record of records) {
    if (stopping) throw new Error('The workbench is closing');
    await record.cleanup();
  }
  insightBaseUrl = `http://127.0.0.1:${localInsightPort}`;
  if ((await getInsightStatus()).running) return;
  if (stopping) throw new Error('The workbench is closing');
  onStarting?.();
  let startupError: ServiceStartupError | undefined;
  if (child) await stopCurrentInsight();
  const home = os.homedir();
  const bin = await bundledBin();
  if (bin) {
    // Prisma migrate needs the SQLite file to exist on first launch.
    const data = process.env.CONTEXT_INSIGHT_HOME || join(home, '.context-insight');
    await mkdir(data, { recursive: true, mode: 0o700 });
    await (await open(join(data, 'insight.db'), 'a', 0o600)).close();
  }
  const path = bin
    ? [bin, process.env.PATH, '/usr/bin', '/bin'].filter(Boolean).join(delimiter)
    : await insightLaunchPath(home);
  if (stopping) throw new Error('The workbench is closing');
  const command = bin ? join(bin, executableName('context-insight')) : executableName('context-insight');
  const instance = spawn(command, [], {
    cwd: home,
    env: {
      ...process.env,
      PATH: path,
      ...(bin && { INSIGHT_DIST_DIR: undefined }),
      CONTEXT_INSIGHT_PORT: String(localInsightPort),
      CONTEXT_NO_BROWSER: '1',
    },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
  });
  child = instance;
  const output = captureStartupOutput(instance);
  instance.once('error', error => {
    startupError = serviceSpawnError('context-insight', error);
    if (child === instance) child = undefined;
  });
  instance.once('close', (code, signal) => {
    startupError ??= serviceExitError(code, signal, output());
    if (child === instance) child = undefined;
  });

  // The CLI can build the Web UI on first launch.
  const deadline = Date.now() + 180_000;
  while (!stopping && Date.now() < deadline) {
    if (startupError) throw startupError;
    if ((await getInsightStatus()).running) {
      output();
      return;
    }
    if (startupError) throw startupError;
    if (!child) throw new ServiceStartupError('exited', 'context-insight');
    await delay(500);
  }
  if (stopping) throw new Error('The workbench is closing');
  const detail = output();
  await stopCurrentInsight();
  throw new ServiceStartupError('timeout', [insightBaseUrl, detail].filter(Boolean).join('\n'));
}

export function ensureInsightRunning(onStarting?: () => void): Promise<void> {
  starting ??= startInsight(onStarting).finally(() => {
    starting = undefined;
  });
  return starting;
}

async function stopCurrentInsight(): Promise<void> {
  const owned = child;
  if (!owned) return;
  await stopOwned(owned);
  if (child === owned) child = undefined;
  for (const record of recordedInsights()) {
    if (record.launcher === owned.pid) await record.cleanup();
  }
}

export function stopInsightIfStarted(): Promise<void> {
  stopping = true;
  return stopCurrentInsight();
}
