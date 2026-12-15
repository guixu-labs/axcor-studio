import { expect, test } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchWorkbench, workbenchPage } from './launch';

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

test('real Insight survives reuse, recovers from a launcher crash and exits with its owner', async () => {
  test.setTimeout(180_000);
  const bin = path.resolve('.runtime/insight/bin');
  const cli = path.join(bin, 'context-insight');
  const python = path.resolve('.runtime/insight-python/bin');
  const prepared = existsSync(cli) && existsSync(path.join(python, 'python3'));
  test.skip(!process.env.CI && !prepared, 'Run bash scripts/prepare-runtime.sh --insight-test first');
  expect(prepared, 'CI requires real Insight and its Python environment').toBe(true);
  // Keep the launcher's Unix socket path below the macOS limit, including after a crash.
  const root = await realpath(
    await mkdtemp(path.join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'axcor-real-')),
  );
  const home = path.join(root, '.context-insight');
  await mkdir(home);
  await writeFile(path.join(home, 'insight.db'), '');
  const port = await freePort();
  const env = {
    ...process.env,
    HOME: root,
    PATH: [bin, python, process.env.PATH].join(path.delimiter),
    CONTEXT_INSIGHT_HOME: home,
    CONTEXT_PROXY_DIR: path.join(home, 'proxy'),
    CONTEXT_NO_BROWSER: '1',
    DATABASE_URL: `file:${home}/insight.db`,
    NEXT_TELEMETRY_DISABLED: '1',
    CONTEXT_INSIGHT_PORT: String(port),
  };
  const record = async (p: number) =>
    JSON.parse(await readFile(path.join(home, 'instances', p + '.json'), 'utf8')) as {
      launcher: number;
      next: number;
      agents: number[];
      version: string;
    };
  const identity = async (p: number) => {
    const response = await fetch(`http://127.0.0.1:${p}/api/instance/identity`, {
      signal: AbortSignal.timeout(2000),
    });
    return (await response.json()) as { product: string; home: string; pid: number };
  };
  const external = spawn(cli, [], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  external.on('error', error => {
    log += error.message;
  });
  for (const stream of [external.stdout, external.stderr])
    stream.on('data', chunk => {
      log += chunk;
    });
  const open = async (name: string, p: number, expectedPort: number) => {
    const app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${path.join(root, name)}`],
      env: { ...env, AXCOR_STUDIO_INSIGHT_PORT: String(p), AXCOR_STUDIO_USER_DATA: path.join(root, name) },
      insightPort: p,
    });
    try {
      const startup = await app.firstWindow();
      await startup.getByRole('button', { name: '打开本地工作区' }).click();
      await expect
        .poll(
          async () => {
            if (startup.isClosed()) return true;
            const error = await startup
              .locator('[data-phase="failed"] small')
              .allTextContents()
              .catch(() => []);
            if (error.length) throw new Error(error.join('\n'));
            return false;
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      const page = await workbenchPage(app, false);
      expect(await page.evaluate(() => window.executionBackend.insightStatus())).toEqual({
        running: true,
        port: expectedPort,
      });
      const current = await record(expectedPort);
      expect(await identity(expectedPort)).toMatchObject({ product: 'context-insight', home, pid: current.next });
      expect(current.agents.length).toBeGreaterThan(0);
      const pids = [current.launcher, current.next, ...current.agents];
      expect(pids.every(running)).toBe(true);
      return pids;
    } finally {
      await app.close();
    }
  };
  try {
    await expect
      .poll(
        async () => {
          if (external.exitCode !== null || external.signalCode || !external.pid) throw new Error(log);
          return (await identity(port).catch(() => null))?.home;
        },
        { timeout: 60_000 },
      )
      .toBe(home);
    const first = await record(port);
    expect(first.launcher).toBe(external.pid);
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    expect(first.version).toBe(pkg.runtimeDependencies['context-insight']);
    const other = await freePort();
    const reused = await open('reuse', other, port);
    expect(reused.every(running)).toBe(true);
    expect((await identity(port)).pid).toBe(first.next);
    external.kill('SIGKILL');
    await expect.poll(() => running(first.launcher)).toBe(false);
    process.kill(first.next, 'SIGSTOP');
    expect(first.agents.every(running)).toBe(true);
    let owned: number[];
    try {
      owned = await open('recovery', other, other);
    } finally {
      if (running(first.next)) process.kill(first.next, 'SIGCONT');
    }
    await expect.poll(() => [...reused, ...owned].filter(running)).toEqual([]);
    await expect(identity(other)).rejects.toThrow();
  } finally {
    await test.info().attach('Insight launcher', { body: log, contentType: 'text/plain' });
    await promisify(execFile)(cli, ['--stop'], { cwd: root, env, timeout: 20_000 });
    await rm(root, { recursive: true, force: true });
  }
});
