import type { ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

export async function terminate(pid: number, verify: () => boolean): Promise<void> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!alive(pid)) return;
    if (!verify()) throw new Error(`Cannot verify service PID ${pid}. Check the process before retrying.`);
    try {
      process.kill(pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      return;
    }
    const deadline = performance.now() + (signal === 'SIGTERM' ? 3500 : 1000);
    while (performance.now() < deadline) {
      // macOS can temporarily reject a group probe while the child is being reaped.
      await delay(50);
      try {
        if (!alive(pid)) return;
      } catch (error) {
        if (pid >= 0 || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      }
    }
  }
  if (alive(pid)) throw new Error(`Service PID ${pid} did not stop`);
}

// Each local launcher starts in its own process group on POSIX.
export async function stopOwned(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await terminate(process.platform === 'win32' ? child.pid : -child.pid, () => true);
}

export function captureStartupOutput(child: ChildProcess): () => string {
  let output = '';
  const collect = (chunk: string) => {
    output += chunk;
  };
  for (const stream of [child.stdout, child.stderr]) stream?.setEncoding('utf8').on('data', collect);
  // Drain both pipes throughout the service lifetime, retaining only startup diagnostics.
  return () => {
    for (const stream of [child.stdout, child.stderr]) stream?.off('data', collect).resume();
    const detail = output.trim();
    output = '';
    return detail;
  };
}
