import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { HttpCollaboratorAdapter } from '../src/collaboration/collaboratorAdapter';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import type { CollaboratorRequest } from '../src/shared/collaboration';
import { modelBridge } from '../examples/collaboration/modelBridge';
import { startProjectAgent } from './collaboration-agent-fixture';
import { draft, temporaryWorkspace } from './collaboration-fixtures';

const unix = { skip: process.platform === 'win32' };
const source = [
  'raise Exception("the agent must not execute this file")',
  '# client.submit_task("comment")',
  'example = "submit_task()"',
  'def submit_task(value): pass',
  'client.submit_task("do-not-disclose", retry=True)',
].join('\n');

async function fixture(t: TestContext, config: Record<string, string> = {}, file = 'consumer.py') {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-receiver-'));
  const requester = await temporaryWorkspace();
  t.after(() => rm(requester, { recursive: true, force: true }));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(root + '/consumer.py', source);
  await writeFile(root + '/not-in-scope.py', 'submit_task("off-limits")');
  await symlink(root + '/not-in-scope.py', root + '/alias.py');
  const { endpoint, close } = await startProjectAgent(root, [file], config);
  t.after(close);
  const details = {
    ...draft(requester),
    endpoint,
    agentId: 'project-b',
    question: '修改 submit_task() 影响哪些调用方？',
  };
  const store = new CollaborationTaskStore(requester);
  const service = new CollaborationService(store, details.workspaceId);
  async function run(changes: Partial<typeof details> = {}) {
    const task = await service.create({ ...details, ...changes });
    const review = await service.captureSnapshot(task.id);
    return service.approveAndSend(task.id, review.token);
  }
  return { run, store, root, endpoint };
}

test('independent Python receiver inspects only the allowlist and returns reproducible call sites', unix, async t => {
  const { run, store, root } = await fixture(t);
  const task = await run();
  assert.equal(task.status, 'completed');
  const hits = task.evidence.filter(item => item.sourceKind === 'file');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].locator, 'consumer.py:5');
  assert.equal(hits[0].versionRef, 'sha256:' + createHash('sha256').update(source).digest('hex'));
  assert.deepEqual(task.conclusions[0].evidenceIds, [hits[0].id]);
  assert.doesNotMatch(JSON.stringify(task), /do-not-disclose|off-limits|not-in-scope|位置参数/);
  assert.ok(!JSON.stringify(task).includes(root));
  assert.deepEqual((await store.get(task.id))?.evidence, task.evidence);
  const read = await run({ allowRead: true });
  assert.match(read.evidence.at(-1)!.summary, /位置参数 1，关键字参数 1/);
  assert.equal((await run({ agentId: 'unexpected' })).status, 'blocked');
  assert.equal((await run({ question: 'Which interface?' })).status, 'blocked');
  assert.equal((await run({ question: 'other_api()' })).status, 'blocked');
  await writeFile(root + '/consumer.py', 'submit_task(x, y)');
  const updated = await run();
  assert.equal(updated.evidence.at(-1)?.locator, 'consumer.py:1');
  assert.notEqual(updated.evidence.at(-1)?.versionRef, hits[0].versionRef);
});

test('the receiver enforces its own permissions even when the requester grants more', unix, async t => {
  const { run, endpoint } = await fixture(t, { COLLABORATOR_ALLOW_READ: '0' });
  const task = await run({ allowRead: true });
  assert.equal(task.status, 'completed');
  assert.doesNotMatch(JSON.stringify(task), /位置参数/);
  const adapter = new HttpCollaboratorAdapter({ id: 'project-b', name: 'B', endpoint });
  for (const changes of [
    { scope: { ...task.scope, tools: ['search', 'shell'] } },
    { requester: { agentId: 'other', principalId: 'other' } },
  ]) {
    const blocked = await adapter.send({ protocolVersion: 1, task: { ...task, ...changes } });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.evidence.length, 0);
  }
  const linked = await fixture(t, {}, 'alias.py');
  const result = await linked.run();
  assert.equal(result.status, 'failed');
  assert.deepEqual(
    result.evidence.map(e => e.sourceKind),
    ['snapshot'],
  );
});

test(
  'only derived data goes to the receiver model and model failure preserves deterministic evidence',
  unix,
  async t => {
    const bodies: string[] = [];
    const server = createServer(async (req, res) => {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer fixture-model-key');
      let body = '';
      for await (const chunk of req) body += chunk;
      bodies.push(body);
      if (bodies.length === 2) res.writeHead(500);
      const finish_reason = bodies.length === 3 ? 'length' : 'stop';
      res.end(JSON.stringify({ choices: [{ finish_reason, message: { content: '请验证可选参数的默认值。' } }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const key = path.join(await mkdtemp(path.join(tmpdir(), 'model-config-')), 'key');
    t.after(() => rm(path.dirname(key), { recursive: true, force: true }));
    await writeFile(key, 'fixture-model-key');
    const { run } = await fixture(t, {
      COLLABORATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1',
      COLLABORATOR_MODEL: 'independent-model',
      COLLABORATOR_API_KEY_FILE: key,
    });
    const task = await run({ allowRead: true });
    assert.equal(task.status, 'completed');
    assert.deepEqual(
      task.conclusions.map(c => c.type),
      ['fact', 'recommendation'],
    );
    assert.match(task.conclusions[1].statement, /默认值/);
    assert.equal(JSON.parse(bodies[0]).model, 'independent-model');
    assert.match(bodies[0], /submit_task/);
    assert.doesNotMatch(bodies[0], /do-not-disclose|consumer\.py|调用方|fixture-model-key|build.yaml/);
    assert.doesNotMatch(JSON.stringify(task), /fixture-model-key/);
    const failed = await run();
    assert.equal(failed.status, 'blocked');
    assert.equal(failed.conclusions[0].type, 'fact');
    assert.equal(failed.evidence.at(-1)?.locator, 'consumer.py:5');
    const truncated = await run();
    assert.equal(truncated.status, 'blocked');
    assert.deepEqual(
      truncated.conclusions.map(item => item.type),
      ['fact'],
    );
    assert.doesNotMatch(bodies[2], /位置参数/);
  },
);

test('adapter rejects mismatched agent and unresolvable evidence in a reply', async t => {
  const server = createServer((req, res) => {
    const wrongAgent = req.url?.startsWith('/foreign');
    res.end(
      JSON.stringify({
        protocolVersion: 1,
        status: 'completed',
        conclusions: [
          {
            id: 'r',
            type: wrongAgent ? 'recommendation' : 'fact',
            statement: 'reply',
            sourceAgent: wrongAgent ? 'another-agent' : 'project-b',
            evidenceIds: wrongAgent ? [] : ['absent'],
            createdAt: new Date().toISOString(),
          },
        ],
        evidence: [],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  for (const suffix of ['foreign', 'dangling']) {
    const endpoint = 'http://127.0.0.1:' + address.port + '/' + suffix;
    const adapter = new HttpCollaboratorAdapter({ id: 'project-b', name: 'B', endpoint });
    const request = { protocolVersion: 1, task: { collaborator: { agentId: 'project-b' } } } as CollaboratorRequest;
    await assert.rejects(adapter.send(request), /identity or evidence/);
  }
});

test('desktop receiver asks Studio on every task and never substitutes canned advice', unix, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ax-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const socket = path.join(directory, 'model');
  const { run } = await fixture(t, { COLLABORATOR_STUDIO_SOCKET: socket });
  const missing = await run();
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.evidence.at(-1)?.locator, 'consumer.py:5');
  const inputs: string[] = [];
  const bridge = modelBridge(async function* (messages) {
    inputs.push(JSON.stringify(messages));
    yield { type: 'text', text: '检查' };
    yield { type: 'text', text: '默认参数。' };
    if (inputs.length === 1) yield { type: 'done' };
    else yield { type: 'truncated' };
  });
  bridge.listen(socket);
  await once(bridge, 'listening');
  t.after(() => {
    bridge.close();
  });
  const ok = await run({ allowRead: true });
  assert.equal(ok.status, 'completed');
  assert.equal(ok.conclusions[1].statement, '检查默认参数。');
  assert.match(inputs[0], /submit_task/);
  assert.match(inputs[0], /位置参数/);
  assert.doesNotMatch(inputs[0], /do-not-disclose|consumer\.py|调用方|build.yaml/);
  const partial = await run();
  assert.equal(partial.status, 'blocked');
  assert.doesNotMatch(inputs[1], /位置参数/);
  assert.deepEqual(
    partial.conclusions.map(c => c.type),
    ['fact'],
  );
});
