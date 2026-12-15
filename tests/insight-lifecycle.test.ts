import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { recordedInsights } from '../src/observability/insightInstance';

test(
  'checks all recorded identities before stopping stale Insight',
  { skip: process.platform === 'win32' },
  async t => {
    const home = await mkdtemp(join(tmpdir(), 'studio insight-'));
    const script = join(home, 'context-insight.mjs');
    await writeFile(script, 'setInterval(() => {}, 1000)');
    const child = spawn(process.execPath, [script], {
      env: { CONTEXT_INSIGHT_HOME: home, CONTEXT_INSIGHT_PORT: '29999' },
    });
    t.after(async () => {
      child.kill();
      await rm(home, { recursive: true, force: true });
    });
    await once(child, 'spawn');
    const file = join(home, 'insight.pid');
    const record = { launcher: child.pid, port: 29999 };
    await writeFile(file, JSON.stringify({ ...record, next: process.ppid }));
    await assert.rejects(recordedInsights(home)[0].cleanup(), /Unverified/);
    assert.equal(child.exitCode, null);
    await writeFile(file, JSON.stringify({ ...record, port: 29998 }));
    await assert.rejects(recordedInsights(home)[0].cleanup(), /Unverified/);
    await writeFile(file, JSON.stringify(record));
    await recordedInsights(home)[0].cleanup();
    assert.equal(child.signalCode, 'SIGTERM');
    assert.deepEqual(recordedInsights(home), []);
  },
);

test('rejects a recorded port now serving a different Insight home or PID', async t => {
  const home = await mkdtemp(join(tmpdir(), 'studio-'));
  const identity = { product: 'context-insight', home: join(home, 'other'), pid: process.ppid };
  const server = createServer((_req, res) => res.end(JSON.stringify(identity)));
  t.after(async () => {
    server.close();
    await rm(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const records = join(home, 'instances');
  await mkdir(records);
  await writeFile(
    join(records, port + '.json'),
    JSON.stringify({
      port,
      product: identity.product,
      launcher: process.ppid,
      next: identity.pid,
    }),
  );
  const [record] = recordedInsights(home);
  const url = `http://127.0.0.1:${port}`;
  await assert.rejects(record.verifyIdentity(url), /identity mismatch/);
  identity.home = await realpath(home);
  identity.pid = process.pid;
  await assert.rejects(record.verifyIdentity(url), /identity mismatch/);
});

test('reaps a service that ignores SIGTERM', { skip: process.platform === 'win32' }, async t => {
  const { stopOwned } = await import('../src/serviceProcess');
  const child = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('ready')"],
    { detached: true },
  );
  t.after(() => {
    child.kill('SIGKILL');
  });
  await once(child.stdout, 'data');
  await stopOwned(child);
  assert.equal(child.signalCode, 'SIGKILL');
});

test('retries a transient group probe error only after signalling', async t => {
  const { terminate } = await import('../src/serviceProcess');
  const signals: Array<number | string | undefined> = [];
  t.mock.method(process, 'kill', (_pid: number, signal?: number | string) => {
    signals.push(signal);
    if (signals.length <= 2) return true;
    throw Object.assign(new Error('kill'), { code: signals.length === 3 ? 'EPERM' : 'ESRCH' });
  });
  await terminate(-12345, () => true);
  assert.deepEqual(signals, [0, 'SIGTERM', 0, 0]);
});
