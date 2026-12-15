import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { recordedInsight } from '../src/observability/insightInstance';
import { ensureInsightRunning, getInsightStatus, stopInsightIfStarted } from '../src/observability/insightService';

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
    await assert.rejects(recordedInsight(home)!.cleanup(), /Unverified/);
    assert.equal(child.exitCode, null);
    await writeFile(file, JSON.stringify({ ...record, port: 29998 }));
    await assert.rejects(recordedInsight(home)!.cleanup(), /Unverified/);
    await writeFile(file, JSON.stringify(record));
    await recordedInsight(home)!.cleanup();
    assert.equal(child.signalCode, 'SIGTERM');
    assert.equal(recordedInsight(home), undefined);
  },
);

test('reuses the healthy isolated port and leaves it running on quit', async t => {
  const home = await mkdtemp(join(tmpdir(), 'studio-'));
  const previous = process.env.CONTEXT_INSIGHT_HOME;
  process.env.CONTEXT_INSIGHT_HOME = home;
  const server = createServer((_req, res) => res.end('{"items":[]}'));
  t.after(async () => {
    server.close();
    if (previous === undefined) delete process.env.CONTEXT_INSIGHT_HOME;
    else process.env.CONTEXT_INSIGHT_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await writeFile(join(home, 'insight.pid'), JSON.stringify({ port, launcher: process.ppid }));
  await ensureInsightRunning(() => assert.fail('unexpected launch'));
  await stopInsightIfStarted();
  assert.deepEqual(await getInsightStatus(), { running: true, port });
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
