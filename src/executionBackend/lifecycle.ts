import { bundledBin } from '../bundledServices';
import { captureStartupOutput, stopOwned } from '../serviceProcess';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ServiceStartupError, serviceExitError, serviceSpawnError } from '../serviceStartupError';
import { localControllerPort, localControllerUrl } from '../localRuntime';
import { EXECUTION_BACKEND_COMMAND } from '../shared/executionBackendConfig';
import { executableName, localToolDirectories } from '../platform';

const PROBE_TIMEOUT_MS = 1_500;
const STARTUP_WAIT_MS = 20_000;
const POLL_INTERVAL_MS = 500;

let starting = false;
let closing = false;
type BackendProcess = { child: ChildProcess; port: string; output: () => string; failure?: ServiceStartupError };
let spawnedBackend: BackendProcess | undefined;

/**
 * Stop the execution backend this workbench started, if any. Instances
 * that were already running (reused) are never touched.
 */
export async function stopExecutionBackendIfStarted(quit = false): Promise<void> {
  if (quit) closing = true;
  const child = spawnedBackend?.child;
  spawnedBackend = undefined;
  if (child && !child.killed) {
    console.log(`[${EXECUTION_BACKEND_COMMAND}] stopping instance started by the workbench (pid ${child.pid})`);
    await stopOwned(child);
  }
}

export async function isExecutionBackendReachable(baseUrl = localControllerUrl): Promise<boolean> {
  try {
    const response = await fetch(baseUrl + '/api/v1/runs', { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) return false;
    const payload = (await response.json()) as { runs?: unknown } | null;
    return Array.isArray(payload?.runs);
  } catch {
    return false;
  }
}

function spawnExecutionBackend(port: string, bin?: string): Promise<BackendProcess> {
  const home = os.homedir();
  const cwd = path.join(home, 'Axcor Studio');
  try {
    mkdirSync(cwd, { recursive: true });
  } catch (error) {
    throw new ServiceStartupError('launch-error', error instanceof Error ? error.message : String(error));
  }
  // GUI-launched Electron has a minimal PATH, so append the well-known user
  // tool locations after the inherited PATH (which may itself be augmented,
  // e.g. by tests injecting a fixture binary first).
  const uvTools =
    process.env.UV_TOOL_DIR ||
    path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'uv', 'tools');
  const env = {
    ...process.env,
    PATH: [
      bin,
      process.env.PATH,
      ...localToolDirectories(home),
      path.join(uvTools, 'workflow-controller-kernel', 'bin'),
      path.join(uvTools, 'workflow-controller', 'bin'),
    ]
      .filter(Boolean)
      .join(path.delimiter),
  };
  const args = ['serve', '--host', '127.0.0.1', '--port', port];
  const hookPort = process.env.AXCOR_STUDIO_CONTROLLER_HOOK_PORT;
  if (hookPort) args.push('--hook-port', hookPort);
  return new Promise((resolve, reject) => {
    const command = bin
      ? path.join(bin, executableName(EXECUTION_BACKEND_COMMAND))
      : executableName(EXECUTION_BACKEND_COMMAND);
    const child = spawn(command, args, {
      env,
      cwd,
      detached: true,
      shell: process.platform === 'win32' && command.endsWith('.cmd'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const instance: BackendProcess = { child, port, output: captureStartupOutput(child) };
    spawnedBackend = instance;
    child.once('close', (code, signal) => {
      instance.failure ??= serviceExitError(code, signal, instance.output());
      if (spawnedBackend === instance) spawnedBackend = undefined;
    });
    child.once('error', error => {
      instance.failure = serviceSpawnError(EXECUTION_BACKEND_COMMAND, error);
      if (spawnedBackend === instance) spawnedBackend = undefined;
      reject(instance.failure);
    });
    child.once('spawn', () => {
      console.log(`[${EXECUTION_BACKEND_COMMAND}] started (pid ${child.pid})`);
      child.unref();
      resolve(instance);
    });
  });
}

/** Reuse the local execution backend if its API is ready, or start an instance. */
export async function ensureExecutionBackendRunning(
  onStarting?: () => void,
  port = localControllerPort,
): Promise<boolean> {
  const baseUrl = `http://127.0.0.1:${port}`;
  if (await isExecutionBackendReachable(baseUrl)) return true;
  if (starting || closing) return false;
  starting = true;
  try {
    onStarting?.();
    if (spawnedBackend && spawnedBackend.port !== port) await stopExecutionBackendIfStarted();
    const bin = await bundledBin();
    if (closing) return false;
    const instance = spawnedBackend ?? (await spawnExecutionBackend(port, bin));
    const deadline = Date.now() + STARTUP_WAIT_MS;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      if (await isExecutionBackendReachable(baseUrl)) {
        instance.output();
        return true;
      }
      if (instance.failure) throw instance.failure;
    }
    const detail = instance.output();
    await stopExecutionBackendIfStarted();
    throw new ServiceStartupError('timeout', [baseUrl, detail].filter(Boolean).join('\n'));
  } finally {
    starting = false;
  }
}
