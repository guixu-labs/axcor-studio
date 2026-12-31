import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { suggestedInterface } from '../src/collaboration/followUps';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import { draft } from './collaboration-fixtures';
import { listen } from './collaboration-identity-fixture';
import { startPair } from './collaboration-server-fixture';

const unix = { skip: process.platform === 'win32' };
type Exchange = Awaited<ReturnType<PeerDirectory['connect']>>['exchange'];

test('only one explicitly named symbol can be preapproved', () => {
  assert.equal(suggestedInterface('修改 api.submit_task 接口', ''), 'api.submit_task');
  assert.equal(suggestedInterface('修改接口 submit_task', 'interface: other'), 'submit_task');
  assert.equal(suggestedInterface('修改 submit_task 接口，和 bob 确认', '', 'bob'), 'submit_task');
  assert.equal(suggestedInterface('@Bob，检查 submit_task 接口', '', 'bob'), 'submit_task');
  assert.equal(suggestedInterface('@Other，检查 submit_task 接口', '', 'bob'), undefined);
  assert.equal(
    suggestedInterface(
      '我准备修改 submit_task 接口，把 priority 改成必须使用关键字传参，帮我和 Bob 确认一下有没有影响。',
      '',
      'bob',
    ),
    'submit_task',
  );
  assert.equal(suggestedInterface('修改 foo 和 bob 接口', '', 'bob'), undefined);
  assert.equal(suggestedInterface('修改 foo 接口，和 bar 确认', '', 'bob'), undefined);
  assert.equal(suggestedInterface('修改接口', 'interface: "submit_task"'), 'submit_task');
  for (const question of ['修改 foo 和 bar 接口', '修改 foo 接口和 bar 接口', 'foo()', '`foo`', '修改 foo_api']) {
    assert.equal(suggestedInterface(question, 'interface: other'), undefined);
  }
  for (const workflow of [
    'name: submit_task',
    'job:\n  interface: nested',
    'interface: [one, two]',
    'interface: submit_task\ninterface: other',
    'interface: [REDACTED]',
    'other: &ref secret\ninterface: *ref',
    'interface: ../private',
  ])
    assert.equal(suggestedInterface('确认兼容性', workflow), undefined);
});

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
  async function prepare(changes: Partial<Parameters<typeof service.create>[0]> = {}) {
    const task = await service.create({ ...details, ...changes });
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

test('only an approved candidate can answer once across a lost reply and desktop restart', unix, async t => {
  const { service, prepare, calls, workspace, status, reopen, exchange, intercept, store } = await fixture(t);
  await writeFile(workspace + '/build.yaml', 'interface: submit_task\napi_key: do-not-share\nname: privateFlow\n');
  const { task, token, suggestedInterface } = await prepare({
    question: '查一下接口的调用影响',
    interaction: 'clarify',
  });
  assert.equal(suggestedInterface, 'submit_task');
  assert.equal(calls.length, 0);
  await writeFile(workspace + '/build.yaml', 'interface: after_review\n');
  await service.approveAndSend(task.id, token);
  await status(task.id, 'waiting_human');
  intercept(async (...args) => {
    const response = await exchange(...args);
    if (args[0] === 'ANSWER') throw Error('lost reply acknowledgement');
    return response;
  });
  const pending = await reopen().refresh(task.id);
  assert.equal(pending.delivery?.pendingReply?.choice, 'suggest');
  assert.match(pending.error!, /lost reply/);
  await status(task.id, 'completed');
  intercept(exchange);
  const result = await reopen().refresh(task.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.delivery?.pendingReply, undefined);
  assert.equal(result.followUps?.[0].answer?.choice, 'suggest');
  assert.equal(result.followUps?.[0].answer?.text, 'submit_task');
  assert.equal(result.evidence.filter(item => item.sourceKind === 'file').length, 1);
  const answers = calls.filter(call => call[0] === 'ANSWER');
  assert.equal(answers.length, 2);
  assert.equal(answers[0][2], answers[1][2]);
  assert.doesNotMatch(JSON.stringify(calls), /build.yaml|after_review|privateFlow|api_key|do-not-share/);
  const log = await readFile(store.directory + '/tasks/' + task.id + '/events.jsonl', 'utf8');
  assert.equal(log.match(/task.reply_pending/g)?.length, 1);
  assert.doesNotMatch(log, /submit_task|privateFlow/);
});

test('asks a person only for missing input, keeps evidence once and cancels a pending decision', unix, async t => {
  const { service, prepare, calls, status, reopen } = await fixture(t);
  const { task, token, suggestedInterface } = await prepare({
    question: '删除参数需要保留兼容吗？',
    interaction: 'confirm_compatibility',
  });
  assert.equal(suggestedInterface, undefined);
  await service.approveAndSend(task.id, token);
  await status(task.id, 'waiting_human');
  const missing = await reopen().refresh(task.id);
  assert.equal(missing.status, 'waiting_human');
  const questionId = missing.followUps![0].id;
  const reply = { questionId, choice: 'provide' as const, text: 'submit_task' };
  await assert.rejects(service.answer(task.id, { ...reply, questionId: 'stale' }));
  await assert.rejects(service.answer(task.id, { ...reply, text: '/etc' }));
  await assert.rejects(service.answer(task.id, { ...reply, choice: 'suggest' as 'provide' }));
  assert.equal(calls.filter(call => call[0] === 'ANSWER').length, 0);
  assert.equal((await service.answer(task.id, reply)).status, 'queued');
  await assert.rejects(service.answer(task.id, reply));
  await status(task.id, 'waiting_human');
  const owner = await service.refresh(task.id);
  assert.equal(owner.followUps?.[1].kind, 'compatibility');
  await assert.rejects(service.answer(task.id, { ...reply, questionId: owner.followUps![1].id }));
  assert.equal(owner.evidence.length, 2);
  const unchanged = await reopen().refresh(task.id);
  assert.equal(unchanged.updatedAt, owner.updatedAt);
  assert.deepEqual(unchanged.evidence, owner.evidence);
  const cancelled = await reopen().cancel(task.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.followUps, undefined);
  assert.equal(cancelled.evidence.length, 1);
  assert.equal(cancelled.conclusions.length, 0);
});

test('binds mode, suggested name, and the pending turn to the original approval', unix, async t => {
  const { service, prepare, calls, status, store, reopen, details } = await fixture(t);
  await assert.rejects(service.create({ ...details, interaction: 'chat' as 'clarify' }));
  const { task, token, suggestedInterface } = await prepare({
    question: '我要修改 submit_task 接口，帮我和瑞恒确认兼容性',
    interaction: 'confirm_compatibility',
  });
  assert.equal(suggestedInterface, 'submit_task');
  const submitted = await service.approveAndSend(task.id, token);
  await status(task.id, 'waiting_human');
  await store.update(task.id, value => ({ ...value, interaction: 'clarify' }));
  await assert.rejects(reopen().refresh(task.id), /approval/);
  await store.update(task.id, () => ({
    ...submitted,
    delivery: { ...submitted.delivery!, suggestedInterface: 'other' },
  }));
  await assert.rejects(reopen().refresh(task.id), /approval/);
  assert.equal(calls.length, 1);
  await store.update(task.id, () => submitted);
  assert.equal((await reopen().refresh(task.id)).status, 'queued');
  await status(task.id, 'waiting_human');
  const decision = await reopen().refresh(task.id);
  assert.equal(decision.followUps?.[1].kind, 'compatibility');
  await store.update(task.id, value => ({ ...value, followUps: [] }));
  await assert.rejects(reopen().refresh(task.id), /approval/);
});

test('rejects forged turns and never approves an out-of-scope or stale reply', unix, async t => {
  const { service, prepare, status, intercept, exchange, calls, get } = await fixture(t);
  for (const invalid of ['unsolicited', 'owner', 'revision', 'invented', 'duplicate', 'scope']) {
    const { task, token } = await prepare({
      interaction: invalid === 'unsolicited' ? undefined : 'clarify',
      question: '需要补充接口名',
    });
    intercept(exchange);
    await service.approveAndSend(task.id, token);
    await status(task.id, invalid === 'unsolicited' ? 'blocked' : 'waiting_human');
    const data = await get(task.id);
    data.status = 'waiting_human';
    const turn = data.followUps?.[0] ?? {
      id: 'a'.repeat(32),
      kind: 'interface',
      reason: 'missing',
      revision: data.revision,
      askedAt: new Date().toISOString(),
    };
    data.followUps = [turn];
    if (invalid === 'owner') Object.assign(turn, { kind: 'compatibility', reason: 'remove', symbol: 'submit_task' });
    if (invalid === 'revision') turn.revision++;
    if (invalid === 'duplicate') data.followUps.push(turn);
    if (invalid === 'scope') turn.tools = ['read'];
    if (invalid === 'invented') {
      data.revision++;
      data.status = 'completed';
      turn.answer = { choice: 'suggest', text: 'made_up', at: turn.askedAt };
    }
    intercept(async () => ({ code: 200, body: JSON.stringify(data) }));
    const rejected = await service.refresh(task.id);
    assert.equal(rejected.status, 'failed', invalid);
    assert.equal(rejected.followUps, undefined);
  }
  assert.equal(
    calls.some(call => call[0] === 'ANSWER'),
    false,
  );
});

test('an offline cancellation supersedes a pending clarification, even after restart', unix, async t => {
  const { service, prepare, status, intercept, exchange, calls, reopen } = await fixture(t);
  const { task, token } = await prepare({ question: '修改 submit_task 接口', interaction: 'clarify' });
  await service.approveAndSend(task.id, token);
  await status(task.id, 'waiting_human');
  intercept(async (...args) => {
    if (args[0] === 'GET') return exchange(...args);
    throw Error('offline');
  });
  assert.equal((await service.refresh(task.id)).delivery?.pendingReply?.choice, 'suggest');
  assert.equal((await service.cancel(task.id)).delivery?.cancelling, true);
  intercept(exchange);
  const cancelled = await reopen().refresh(task.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.delivery?.pendingReply, undefined);
  assert.deepEqual(
    calls.slice(-3).map(args => args[0]),
    ['ANSWER', 'DELETE', 'DELETE'],
  );
});

test(
  'snapshot integrity is checked again before an automatic reply but cancellation remains available',
  unix,
  async t => {
    const { service, prepare, status, calls, store } = await fixture(t);
    const { task, token, snapshot } = await prepare({ question: '修改 submit_task 接口', interaction: 'clarify' });
    await service.approveAndSend(task.id, token);
    await status(task.id, 'waiting_human');
    await writeFile(
      store.directory + '/tasks/' + task.id + '/evidence/snapshots/' + snapshot.id + '/build.yaml',
      'interface: different\n',
    );
    await assert.rejects(service.refresh(task.id), /Snapshot/);
    assert.equal(
      calls.some(call => call[0] === 'ANSWER'),
      false,
    );
    assert.equal((await service.cancel(task.id)).status, 'cancelled');
  },
);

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
