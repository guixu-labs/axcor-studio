import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { type SpawnOptions } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  ensureExecutionBackendRunning,
  isExecutionBackendReachable,
  stopExecutionBackendIfStarted,
} from '../src/executionBackend/lifecycle';
import { serviceSpawnError } from '../src/serviceStartupError';

const FAKE_SERVER = `
const http = require('http');
if (require('node:fs').existsSync('workflow-controller-config.yaml')) process.exit(8);
const args = process.argv.slice(2);
if (args[0] === 'web') {
  console.error('Error: Web UI is not available in this kernel-only install: workflow_controller.web is missing.');
  process.exit(1);
}
const [command, hostFlag, host, portFlag, portValue] = args;
const port = Number(portValue);
if (args.length !== 5 || command !== 'serve' || hostFlag !== '--host' || host !== '127.0.0.1'
    || portFlag !== '--port' || !Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/fixture/cwd') { res.end(JSON.stringify(process.cwd())); return; }
  if (req.method === 'GET' && req.url === '/api/v1/runs') { res.end(JSON.stringify({ runs: [] })); return; }
  if (req.method === 'GET' && req.url === '/api/v1/sessions') { res.end(JSON.stringify([])); return; }
  res.statusCode = 404; res.end(JSON.stringify({ detail: 'nf' }));
});
server.listen(port, host);
`;

async function freePort(): Promise<number> {
  const probe = http.createServer(() => {});
  await new Promise<void>(resolve => {
    probe.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => {
    probe.close(() => resolve());
  });
  return port;
}

async function unreachable(url: string): Promise<boolean> {
  for (let i = 0; i < 20; i += 1) {
    if (!(await isExecutionBackendReachable(url))) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

test('isExecutionBackendReachable', async t => {
  const server = http.createServer((req, res) => {
    if (req.url !== '/api/v1/runs') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html></html>');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ runs: [] }));
  });
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => server.close());

  await t.test('reports true for a healthy backend', async () => {
    assert.equal(await isExecutionBackendReachable(url), true);
  });

  await t.test('reports false for an unreachable backend', async () => {
    assert.equal(await isExecutionBackendReachable('http://127.0.0.1:1'), false);
  });

  await t.test('rejects an HTML response from the runs endpoint', async () => {
    assert.equal(await isExecutionBackendReachable(url + '/frontend'), false);
  });
});

test('execution backend lifecycle', async t => {
  const binDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wb-service-')));
  const script = path.join(binDir, 'fake-server.cjs');
  await fs.writeFile(script, FAKE_SERVER);
  if (process.platform === 'win32') {
    // Windows cannot execute a shell fixture as an .exe. Keep the real child process and launch options.
    const { spawn } = childProcess;
    const launcher = t.mock.method(
      childProcess,
      'spawn',
      (command: string, args: string[], options: SpawnOptions) => {
        assert.equal(command, 'workflow-controller.exe');
        assert.equal(options.shell, false);
        return spawn(process.execPath, [script, ...args], options);
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      launcher.mock.restore();
      syncBuiltinESMExports();
    });
  } else {
    await fs.writeFile(path.join(binDir, 'workflow-controller'), `#!/bin/sh\nexec node "${script}" "$@"\n`, {
      mode: 0o755,
    });
  }
  const home = path.join(binDir, 'home');
  const cwd = path.join(home, 'Axcor Studio');
  await fs.mkdir(home);
  await fs.writeFile(path.join(home, 'workflow-controller-config.yaml'), 'legacy config');
  t.mock.method(os, 'homedir', () => home);
  const originalPath = process.env.PATH;
  t.after(async () => {
    await stopExecutionBackendIfStarted();
    process.env.PATH = originalPath;
    await fs.rm(binDir, { recursive: true, force: true });
  });

  await t.test('reports a startup directory error before spawning', async () => {
    await fs.writeFile(cwd, 'occupied');
    try {
      await assert.rejects(ensureExecutionBackendRunning(undefined, String(await freePort())), {
        reason: 'launch-error',
        detail: /Axcor Studio/,
      });
    } finally {
      await fs.unlink(cwd);
    }
  });

  await t.test('creates its dedicated directory on retry and stops the instance on quit', async () => {
    process.env.PATH = binDir + path.delimiter + (process.env.PATH ?? '');
    const port = String(await freePort());
    const url = `http://127.0.0.1:${port}`;
    assert.equal(await ensureExecutionBackendRunning(undefined, port), true);
    assert.equal(await isExecutionBackendReachable(url), true);
    const response = await fetch(url + '/fixture/cwd');
    assert.equal(await fs.realpath(await response.json()), await fs.realpath(cwd));
    assert.equal(await fs.readFile(path.join(home, 'workflow-controller-config.yaml'), 'utf8'), 'legacy config');
    await stopExecutionBackendIfStarted();
    assert.equal(await unreachable(url), true);
  });

  await t.test('leaves a reused instance running', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ runs: [] }));
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = String((server.address() as AddressInfo).port);
    const url = `http://127.0.0.1:${port}`;
    assert.equal(await ensureExecutionBackendRunning(undefined, port), true);
    await stopExecutionBackendIfStarted();
    assert.equal(await isExecutionBackendReachable(url), true);
    await new Promise<void>(resolve => {
      server.close(() => resolve());
    });
  });

  await t.test('distinguishes a missing interpreter from a process that exits during startup', async () => {
    const port = String(await freePort());
    const missing = serviceSpawnError(
      'workflow-controller',
      Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
    );
    assert.equal(missing.reason, 'missing-command');
    assert.equal(missing.detail, 'workflow-controller');
    await fs.writeFile(script, 'console.error("Invalid server configuration"); process.exit(7);');
    await assert.rejects(ensureExecutionBackendRunning(undefined, port), {
      reason: 'exited',
      detail: 'exit 7 · Invalid server configuration',
    });
  });

  await t.test('reports a readiness timeout while the service process stays alive', async t => {
    const port = String(await freePort());
    const url = `http://127.0.0.1:${port}`;
    await fs.writeFile(script, 'setInterval(() => {}, 1000);');
    const start = Date.now();
    let reads = 0;
    t.mock.method(Date, 'now', () => start + reads++ * 11_000);
    try {
      await assert.rejects(ensureExecutionBackendRunning(undefined, port), { reason: 'timeout', detail: url });
    } finally {
      await stopExecutionBackendIfStarted();
    }
  });
});
