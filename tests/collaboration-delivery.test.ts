import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import { draft } from './collaboration-fixtures';
import { listen } from './collaboration-identity-fixture';
import { startPair } from './collaboration-server-fixture';

const unix = { skip: process.platform === 'win32' };
type Exchange = Awaited<ReturnType<PeerDirectory['connect']>>['exchange'];

async function fixture(t: TestContext, config: Record<string, string> = {}) {
  const pair = await startPair(config);
  t.after(pair.cleanup);
  const { workspace, alice, bobId, endpoint, exchange } = pair;
  const store = new CollaborationTaskStore(workspace);
  const details = {
    ...draft(workspace),
    agentId: 'reviewer',
    endpoint,
    peerId: bobId,
    question: '修改 submit_task() 会影响哪些调用方？',
  };
  const calls: Parameters<Exchange>[] = [];
  let transport = exchange;
  class Directory extends PeerDirectory {
    async connect(pin: string) {
      const connection = await super.connect(pin);
      const send: Exchange = (...args) => {
        calls.push(args);
        return transport(...args);
      };
      return { ...connection, exchange: send };
    }
  }
  const reopen = () =>
    new CollaborationService(
      store,
      details.workspaceId,
      () => assert.fail('unauthenticated fallback'),
      new Directory(workspace, alice),
    );
  const service = reopen();
  async function prepare() {
    const task = await service.create(details);
    return service.captureSnapshot(task.id);
  }
  return {
    ...pair,
    store,
    service,
    reopen,
    prepare,
    details,
    calls,
    intercept: (next: Exchange) => {
      transport = next;
    },
  };
}

test(
  'a single approval binds a minimal v2 request and resumed results to the workspace and both users',
  unix,
  async t => {
    const { prepare, service, reopen, details, store, calls, status, aliceId, bobId, bob } = await fixture(t);
    assert.equal((await service.contacts()).peers[0].collaborator.fingerprint, bobId);
    await assert.rejects(service.create({ ...details, peerId: undefined }), /paired agent/);
    await assert.rejects(service.create({ ...details, endpoint: 'https://another.invalid' }), /Contact changed/);
    const { task, token } = await prepare();
    assert.equal(task.requester.fingerprint, aliceId);
    assert.equal(task.collaborator.fingerprint, bobId);
    assert.equal(task.protocolVersion, 2);
    const other = new CollaborationService(
      store,
      details.workspaceId,
      undefined,
      new PeerDirectory(store.workspaceRoot, bob),
    );
    assert.equal(await other.get(task.id), undefined);
    assert.deepEqual(await other.list(), []);
    await assert.rejects(other.cancel(task.id), /not found/);
    assert.equal(calls.length, 0);
    const send = service.approveAndSend(task.id, token);
    await assert.rejects(service.approveAndSend(task.id, token), /Review/);
    const queued = await send;
    assert.equal(queued.status, 'queued');
    assert.equal(queued.delivery?.revision, 1);
    assert.equal(calls[0][0], 'POST');
    assert.doesNotMatch(calls[0][2]!, /api_key|do-not-share|build.yaml|workspaceId|endpoint|receipt|CERTIFICATE/);
    await status(task.id, 'completed');
    const resumed = reopen();
    const [first, second] = await Promise.all([resumed.refresh(task.id), resumed.refresh(task.id)]);
    assert.equal(first.status, 'completed');
    assert.deepEqual(first.evidence, second.evidence);
    assert.deepEqual(
      first.evidence.map(item => item.sourceKind),
      ['snapshot', 'file'],
    );
    assert.equal(first.evidence[1].locator, 'consumer.py:1');
    assert.equal((await resumed.cancel(task.id)).status, 'completed');
    assert.deepEqual(
      calls.map(([method]) => method),
      ['POST', 'GET'],
    );
    const dir = store.directory + '/tasks/' + task.id;
    const log = await readFile(dir + '/events.jsonl', 'utf8');
    assert.match(log, /task.accepted/);
    assert.equal(log.match(/task.completed/g)?.length, 1);
    assert.doesNotMatch(
      log + (await readFile(dir + '/task.json', 'utf8')),
      /PRIVATE KEY|CERTIFICATE|do-not-share|identity.key/,
    );
  },
);

test(
  'after a lost acknowledgement a fresh client queries the original ID before considering replay',
  unix,
  async t => {
    const { prepare, intercept, exchange, service, status, calls, reopen } = await fixture(t);
    const { task, token } = await prepare();
    intercept(async (...args) => {
      await exchange(...args);
      throw Error('Acknowledgement lost.');
    });
    const uncertain = await service.approveAndSend(task.id, token);
    assert.equal(uncertain.delivery?.revision, 0);
    assert.match(uncertain.error!, /lost/);
    await status(task.id, 'completed');
    intercept(exchange);
    const done = await reopen().refresh(task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.error, undefined);
    assert.deepEqual(
      calls.map(([method]) => method),
      ['POST', 'GET'],
    );
  },
);

test('only a missing unacknowledged task is retried and only with the exact approved payload', unix, async t => {
  const { prepare, stop, restart, service, status, calls, reopen, store, workspace } = await fixture(t);
  await stop();
  const first = await prepare();
  const queued = await service.approveAndSend(first.task.id, first.token);
  assert.equal(queued.delivery?.revision, 0);
  assert.equal(queued.status, 'queued');
  assert.match(queued.error!, /trusted/);
  await restart();
  const restored = reopen();
  await writeFile(workspace + '/build.yaml', 'name: changed after approval');
  const accepted = await restored.refresh(queued.id);
  assert.equal(accepted.delivery?.revision, 1);
  assert.deepEqual(
    calls.map(([method]) => method),
    ['POST', 'GET', 'POST'],
  );
  assert.deepEqual(calls[0], calls[2]);
  await status(queued.id, 'completed');
  await store.update(queued.id, task => ({ ...task, question: 'Different question', title: 'Different question' }));
  await assert.rejects(restored.refresh(queued.id), /approval/);
  await assert.rejects(restored.cancel(queued.id), /approval/);
  assert.equal(calls.length, 3);
});

test('queued cancellation survives lost connectivity and never permits a late result to win', unix, async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const model = createServer(async (_req, res) => {
    await gate;
    res.end(JSON.stringify({ choices: [{ message: { content: 'Try this.' } }] }));
  });
  const port = await listen(model);
  t.after(() => {
    release();
    model.close();
  });
  const { prepare, service, intercept, exchange, reopen, status, calls } = await fixture(t, {
    COLLABORATOR_MODEL: 'stub',
    COLLABORATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + port,
  });
  const { task, token } = await prepare();
  await service.approveAndSend(task.id, token);
  await status(task.id, 'running');
  assert.equal((await service.refresh(task.id)).status, 'running');
  intercept(async () => {
    throw Error('offline');
  });
  const pending = await service.cancel(task.id);
  assert.equal(pending.delivery?.cancelling, true);
  assert.equal(pending.status, 'running');
  intercept(exchange);
  const resumed = reopen();
  const cancelled = await resumed.refresh(task.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.delivery?.cancelling, false);
  release();
  assert.equal((await resumed.refresh(task.id)).status, 'cancelled');
  assert.deepEqual(
    calls.map(([method]) => method),
    ['POST', 'GET', 'DELETE', 'DELETE'],
  );
});

test('a valid TLS channel cannot substitute a different task, project, revision, or request', unix, async t => {
  const { prepare, service, exchange, intercept, status } = await fixture(t);
  for (const changes of [
    { taskId: 'another' },
    { collaborator: { agentId: 'reviewer' } },
    { requestHash: 'other' },
    { revision: 0 },
    { protocolVersion: 1 },
    { evidence: [] },
  ]) {
    const { task, token } = await prepare();
    intercept(exchange);
    await service.approveAndSend(task.id, token);
    const result = await status(task.id, 'completed');
    intercept(async () => ({ code: 200, body: JSON.stringify({ ...result, ...changes }) }));
    const rejected = await service.refresh(task.id);
    assert.equal(rejected.status, 'failed');
    assert.equal(rejected.evidence.length, 1);
    assert.match(rejected.error!, /Invalid agent/);
  }
});
