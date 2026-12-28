import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:https';
import test, { type TestContext } from 'node:test';
import { identity } from './collaboration-identity-fixture';
import { startPair } from './collaboration-server-fixture';

const unix = { skip: process.platform === 'win32' };

interface ResponseData {
  revision?: number;
  items: { requester: { fingerprint: string }; question: { id: string }; sites: string[] }[];
}

async function fixture(t: TestContext) {
  const pair = await startPair();
  t.after(pair.cleanup);
  const { bob, alice, endpoint, aliceId, body, exchange } = pair;
  const ca = JSON.parse(await readFile(bob + '/identity.json', 'utf8')).authority;
  const send = async (home: string, path: string, input?: unknown) => {
    const cert = await readFile(home + '/identity.pem');
    const key = await readFile(home + '/identity.key');
    const payload = input && JSON.stringify(input);
    return new Promise<{ code: number; data: ResponseData }>((resolve, reject) => {
      const req = request(
        endpoint + '/v2/collaboration/' + path,
        {
          cert,
          key,
          ca,
          agent: false,
          method: payload ? 'POST' : 'GET',
          headers:
            typeof payload === 'string'
              ? { 'Content-Length': Buffer.byteLength(payload), 'Content-Type': 'application/json' }
              : {},
        },
        res => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', chunk => (data += chunk));
          res.on('end', () => resolve({ code: res.statusCode!, data: JSON.parse(data) }));
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
  };
  async function submit(question: string, interaction = 'confirm_compatibility', id = 'collab_' + randomUUID()) {
    const input = body(id);
    Object.assign(input.task, { question, interaction });
    const response = await exchange('POST', id, JSON.stringify(input));
    assert.equal(response.code, 202);
    return id;
  }
  return {
    ...pair,
    submit,
    send,
    inbox: async () => (await send(bob, 'inbox')).data.items,
    clarify: (id: string, answer: object) => send(alice, 'tasks/' + id + '/answers', answer),
    decide: (id: string, answer: object) => send(bob, 'inbox/' + id + '/answers', { requester: aliceId, ...answer }),
  };
}

function reply(
  task: { revision: number; requestHash: string; followUps: { id: string }[] },
  choice: string,
  text = '',
) {
  return {
    revision: task.revision,
    requestHash: task.requestHash,
    questionId: task.followUps.at(-1)!.id,
    choice,
    text,
  };
}

test('missing interface, evidence, and owner decision survive restart and are idempotent', unix, async t => {
  const { submit, status, clarify, decide, inbox, restart, state, aliceId, get, exchange } = await fixture(t);
  const id = await submit('删除参数会影响哪些调用方？原始问题不入库');
  const first = await status(id, 'waiting_human');
  assert.equal(first.followUps[0].kind, 'interface');
  assert.equal(first.followUps[0].reason, 'missing');
  assert.deepEqual(await inbox(), []);
  const answer = reply(first, 'suggest', 'submit_task');
  assert.equal((await clarify(id, answer)).code, 200);
  const ready = await status(id, 'waiting_human');
  assert.equal(ready.followUps[1].kind, 'compatibility');
  assert.equal(ready.followUps[1].reason, 'remove');
  assert.equal(ready.evidence.length, 1);
  assert.equal(ready.followUps[0].answer.choice, 'suggest');
  assert.equal((await clarify(id, answer)).data.revision, ready.revision);
  assert.equal((await clarify(id, { ...answer, text: 'different' })).code, 409);
  await restart();
  const [item] = await inbox();
  assert.equal(item.requester.fingerprint, aliceId);
  assert.equal(item.question.id, ready.followUps[1].id);
  assert.equal(item.sites[0], 'consumer.py:1');
  assert.doesNotMatch(JSON.stringify(item), /never-share|原始问题不入库/);
  assert.doesNotMatch((await readFile(state + '/tasks.sqlite3')).toString('utf8'), /原始问题不入库/);
  const decision = reply(ready, 'keep', '旧调用至少保留到下一版');
  const results = await Promise.all([decide(id, decision), decide(id, decision)]);
  assert.deepEqual(
    results.map(r => r.code),
    [200, 200],
  );
  assert.equal((await decide(id, { ...decision, choice: 'migrate' })).code, 409);
  assert.deepEqual(await inbox(), []);
  await restart();
  const done = await get(id);
  assert.equal(done.status, 'completed');
  assert.equal(done.revision, ready.revision + 1);
  assert.equal(done.followUps[1].answer.text, decision.text);
  assert.deepEqual(done.evidence, ready.evidence);
  assert.deepEqual(done.conclusions, ready.conclusions);
  assert.equal(JSON.parse((await exchange('DELETE', id)).body).status, 'completed');
});

test('only the receiving identity may decide and a peer cannot address someone else’s question', unix, async t => {
  const { submit, send, status, clarify, decide, alice, aliceId, bob, inbox, exchange, restart } = await fixture(t);
  const id = await submit('请确认 submit_task() 兼容要求');
  const pending = await status(id, 'waiting_human');
  const decision = reply(pending, 'migrate', '分两批切换');
  assert.equal((await send(alice, 'inbox')).code, 403);
  assert.equal((await send(alice, 'inbox/' + id + '/answers', { ...decision, requester: aliceId })).code, 403);
  assert.equal((await send(bob, 'tasks/' + id)).code, 403);
  assert.equal((await clarify(id, decision)).code, 403);
  for (const change of [{ revision: 1 }, { questionId: 'a'.repeat(32) }, { requestHash: '0'.repeat(64) }]) {
    assert.equal((await decide(id, { ...decision, ...change })).code, 409);
  }
  assert.equal((await decide(id, { ...decision, requester: '0'.repeat(64) })).code, 404);
  for (const change of [{ text: 'x'.repeat(501) }, { tools: ['read'] }, { choice: 'execute' }, { text: '\u0000' }]) {
    assert.equal((await decide(id, { ...decision, ...change })).code, 400);
  }
  assert.equal((await inbox()).length, 1);
  assert.equal(JSON.parse((await exchange('DELETE', id)).body).status, 'cancelled');
  await restart();
  assert.equal((await decide(id, decision)).code, 409);
  assert.deepEqual(await inbox(), []);
  const second = await submit('修改 submit_task()');
  const waiting = await status(second, 'waiting_human');
  identity(bob, 'revoke', '--pin', aliceId);
  assert.deepEqual(await inbox(), []);
  assert.equal((await decide(second, reply(waiting, 'keep'))).code, 403);
});

test('clarification is bounded and ordinary or declined tasks never imply consent', unix, async t => {
  const { submit, status, clarify, decide, inbox, get } = await fixture(t);
  const ordinary = await submit('查询 submit_task()', 'clarify');
  assert.equal((await status(ordinary, 'completed')).followUps, undefined);
  const id = await submit('查询 unknown_api()', 'clarify');
  const pending = await status(id, 'waiting_human');
  assert.equal(pending.followUps[0].reason, 'unmatched');
  assert.equal(pending.followUps[0].symbol, 'unknown_api');
  for (const value of ['foo()', 'a/b', 'x'.repeat(129), 'foo\n', 'a..b', '']) {
    assert.equal((await clarify(id, reply(pending, 'provide', value))).code, 400);
  }
  assert.equal((await clarify(id, reply(pending, 'provide', 'still_unknown'))).code, 200);
  const blocked = await status(id, 'blocked');
  assert.equal(blocked.followUps.length, 1);
  const next = await submit('修改 submit_task()');
  const wait = await status(next, 'waiting_human');
  const declined = await decide(next, reply(wait, 'decline'));
  assert.equal(declined.code, 200);
  assert.equal((await get(next)).status, 'blocked');
  assert.equal((await get(next)).followUps[0].answer.choice, 'decline');
  assert.deepEqual(await inbox(), []);
});

test(
  'upgrades the previous v2 queue, frees the worker while waiting and removes expired decisions',
  unix,
  async t => {
    const { body, state, stop, restart, submit, status, exchange, get, inbox, decide } = await fixture(t);
    const edit = (sql: string, ...args: string[]) =>
      execFileSync('python3', [
        '-IB',
        '-c',
        'import sqlite3,sys\nwith sqlite3.connect(sys.argv[1]) as db:\n' +
          '    db.execute(sys.argv[2],sys.argv[3:]) if sys.argv[3:] else db.executescript(sys.argv[2])',
        state + '/tasks.sqlite3',
        sql,
        ...args,
      ]);
    const old = 'collab_' + randomUUID();
    await exchange('POST', old, JSON.stringify(body(old)));
    const original = await status(old, 'completed');
    await stop();
    edit(`ALTER TABLE tasks RENAME TO old_tasks;
    CREATE TABLE tasks (owner TEXT, id TEXT, digest TEXT, symbol TEXT, needs_read INTEGER, expires REAL,
      status TEXT, revision INTEGER, attempts INTEGER, result TEXT, PRIMARY KEY(owner, id));
    INSERT INTO tasks SELECT owner,id,digest,symbol,needs_read,expires,status,revision,attempts,result FROM old_tasks;
    DROP TABLE old_tasks;`);
    await restart();
    assert.deepEqual(await get(old), original);
    const id = await submit('修改 submit_task()');
    const pending = await status(id, 'waiting_human');
    const other = await submit('查询 submit_task()', 'clarify');
    await status(other, 'completed');
    assert.equal((await inbox()).length, 1);
    edit('UPDATE tasks SET expires=1 WHERE id=?', id);
    assert.deepEqual(await inbox(), []);
    assert.equal((await decide(id, reply(pending, 'keep'))).code, 404);
    assert.equal((await exchange('GET', id)).code, 404);
  },
);
