import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { identity, listen, pairedAgents } from './collaboration-identity-fixture';
import { startPair } from './collaboration-server-fixture';

const unix = { skip: process.platform === 'win32' };
const newId = () => 'collab_' + randomUUID();

test('both receivers can bind and announce their port without reverse DNS', unix, async t => {
  const pair = await pairedAgents();
  t.after(pair.cleanup);
  const script = `
import runpy
from unittest.mock import patch

def ready(server):
    assert server.server_name == server.server_address[0] == '127.0.0.1'
    assert server.server_port == server.socket.getsockname()[1] > 0

with patch('socket.getfqdn', side_effect=AssertionError('unexpected reverse DNS lookup')):
    with patch('socketserver.BaseServer.serve_forever', ready):
        runpy.run_path('remote/collaboration_agent.py', run_name='__main__')
`;
  const start = (config: Record<string, string>) =>
    execFileSync('python3', ['-IB', '-c', script], {
      encoding: 'utf8',
      timeout: 7000,
      env: {
        PATH: process.env.PATH,
        COLLABORATOR_AGENT_PORT: '0',
        COLLABORATOR_PROJECT_ROOT: pair.workspace,
        ...config,
      },
    });
  assert.match(start({}), /^Listening on [1-9]\d*\n$/);
  assert.match(
    start({ AXCOR_COLLABORATION_HOME: pair.bob, AXCOR_COLLABORATION_STATE: pair.root + '/queue' }),
    /^Listening on [1-9]\d*\n$/,
  );
});

test('v2 validates both participants, exact scope, expiry, idempotency and per-owner results', unix, async t => {
  const { cleanup, state, body, exchange, status, workspace, alice, root, bob, bobId, aliceId } = await startPair();
  t.after(cleanup);
  const id = newId();
  const submit = (data: unknown) => exchange('POST', id, JSON.stringify(data));
  const request = body(id);
  const spoofed = structuredClone(request);
  spoofed.task.requester.principalId = 'mallory';
  assert.equal((await submit(spoofed)).code, 403);
  const wrongProject = structuredClone(request);
  wrongProject.task.collaborator.projectId = 'other';
  assert.equal((await submit(wrongProject)).code, 403);
  const expanded = structuredClone(request);
  expanded.task.scope.tools.push('shell');
  assert.equal((await submit(expanded)).code, 403);
  assert.equal((await submit(body(id, true))).code, 403);
  assert.equal((await submit({ ...request, callback: 'https://example.org' })).code, 400);
  const expired = body(id);
  expired.snapshot.expiresAt = new Date(Date.now() - 5000).toISOString();
  assert.equal((await submit(expired)).code, 410);
  assert.equal((await exchange('GET', id)).code, 404);
  const queued = await submit(request);
  assert.equal(queued.code, 202);
  assert.equal(JSON.parse(queued.body).status, 'queued');
  const final = await status(id, 'completed');
  assert.equal(final.revision, 3);
  assert.equal(final.taskId, id);
  assert.equal(final.requestHash, createHash('sha256').update(JSON.stringify(request)).digest('hex'));
  assert.deepEqual(final.requester, request.task.requester);
  assert.deepEqual(final.collaborator, request.task.collaborator);
  assert.equal(final.evidence[0].locator, 'consumer.py:1');
  assert.equal(final.conclusions[0].sourceAgent, 'reviewer');
  assert.doesNotMatch(JSON.stringify(final), /never-share|位置参数/);
  assert.deepEqual(JSON.parse((await submit(request)).body), final);
  assert.equal((await submit(body(id))).code, 409);
  assert.deepEqual(JSON.parse((await exchange('DELETE', id)).body), final);
  assert.doesNotMatch((await readFile(state + '/tasks.sqlite3')).toString(), /有哪些影响|never-share|PRIVATE KEY/);

  const charlie = root + '/charlie';
  const pin = identity(charlie, 'init', '--user', 'alice', '--agent', 'author', '--project', 'orders');
  identity(charlie, 'connect', bob + '/identity.json', '--pin', bobId);
  const other = await new PeerDirectory(workspace, charlie).connect(bobId);
  await assert.rejects(other.exchange('GET', id), /trusted connection|Incomplete/);
  identity(bob, 'allow', charlie + '/identity.json', '--pin', pin);
  assert.equal((await other.exchange('GET', id)).code, 404);
  assert.equal((await other.exchange('DELETE', id)).code, 404);
  assert.equal((await other.exchange('POST', id, JSON.stringify(request))).code, 403);

  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId, '--read');
  const allowed = body(newId(), true);
  assert.equal((await submit(allowed)).code, 202);
  assert.match((await status(allowed.task.id, 'completed')).evidence[0].summary, /位置参数/);
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId);
  assert.equal((await exchange('GET', allowed.task.id)).code, 403);
  identity(bob, 'revoke', '--pin', aliceId);
  await assert.rejects(exchange('GET', id), /trusted connection|Incomplete/);
});

test(
  'v2 stays responsive during analysis and persists cancellation over late results and restarts',
  unix,
  async t => {
    let calls = 0;
    let release!: () => void;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    const model = createServer(async (_req, res) => {
      calls++;
      await slow;
      res.end(JSON.stringify({ choices: [{ message: { content: 'Check the signature.' } }] }));
    });
    const port = await listen(model);
    t.after(() => {
      release();
      model.close();
    });
    const { cleanup, body, exchange, status, get, restart } = await startPair({
      COLLABORATOR_MODEL: 'mock',
      COLLABORATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + port,
    });
    t.after(cleanup);
    const id = newId();
    const original = JSON.stringify(body(id));
    assert.equal((await exchange('POST', id, original)).code, 202);
    await status(id, 'running');
    assert.equal((await exchange('POST', id, original)).code, 200);
    const another = newId();
    await exchange('POST', another, JSON.stringify(body(another)));
    assert.equal((await get(another)).status, 'queued');
    const cancelled = JSON.parse((await exchange('DELETE', id)).body);
    assert.equal(cancelled.status, 'cancelled');
    assert.deepEqual(JSON.parse((await exchange('DELETE', id)).body), cancelled);
    release();
    await status(another, 'completed');
    assert.equal(calls, 2);
    assert.deepEqual(await get(id), cancelled);
    await restart();
    assert.deepEqual(await get(id), cancelled);
    await status(another, 'completed');
    assert.equal((await exchange('POST', id, original)).code, 200);
    assert.equal(calls, 2);
  },
);

test('restart resumes interrupted and queued work with new revisions, including a revoked grant', unix, async t => {
  let release!: () => void;
  const slow = new Promise<void>(resolve => {
    release = resolve;
  });
  const model = createServer(async (_req, res) => {
    await slow;
    res.end(JSON.stringify({ choices: [{ message: { content: 'Check the signature.' } }] }));
  });
  const port = await listen(model);
  t.after(() => {
    release();
    model.close();
  });
  const { cleanup, body, exchange, get, status, stop, restart, bob, aliceId, alice } = await startPair({
    COLLABORATOR_MODEL: 'mock',
    COLLABORATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + port,
  });
  t.after(cleanup);
  const running = newId();
  const queued = newId();
  const revoked = newId();
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId, '--read');
  await exchange('POST', running, JSON.stringify(body(running)));
  await status(running, 'running');
  await exchange('POST', queued, JSON.stringify(body(queued)));
  await exchange('POST', revoked, JSON.stringify(body(revoked, true)));
  assert.equal((await get(queued)).status, 'queued');
  await stop();
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId);
  release();
  await restart();
  assert.equal((await status(running, 'completed')).revision, 5);
  assert.equal((await status(queued, 'completed')).revision, 3);
  assert.equal((await exchange('GET', revoked)).code, 403);
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId, '--read');
  assert.equal((await status(revoked, 'blocked')).evidence.length, 0);
});
