import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import type { CompatibilityDecision } from '../src/shared/collaboration';
import { draft } from './collaboration-fixtures';
import { startPair } from './collaboration-server-fixture';

const unix = { skip: process.platform === 'win32' };

async function fixture(t: TestContext) {
  const pair = await startPair();
  t.after(pair.cleanup);
  const { workspace, project, alice, bob, bobId, endpoint, status } = pair;
  const service = (root: string, peers: PeerDirectory) =>
    new CollaborationService(new CollaborationTaskStore(root), 'local:' + root, undefined, peers);
  const sender = () => service(workspace, new PeerDirectory(workspace, alice));
  const receiver = (peers = new PeerDirectory(project, bob)) => service(project, peers);
  async function send(question = '修改 submit_task() 会影响哪些调用方？') {
    const user = sender();
    const task = await user.create({
      ...draft(workspace),
      question,
      interaction: 'confirm_compatibility',
      agentId: 'reviewer',
      peerId: bobId,
      endpoint,
    });
    const review = await user.captureSnapshot(task.id);
    await user.approveAndSend(task.id, review.token);
    await status(task.id, 'waiting_human');
    return task.id;
  }
  const decision = (questionId: string): CompatibilityDecision => ({
    workspaceId: 'local:' + project,
    owner: bobId,
    questionId,
    choice: 'keep',
    text: '兼容到下一次发布',
  });
  return { ...pair, send, sender, receiver, decision };
}

test(
  'the local receiving identity resolves a decision with no outgoing contacts or selected workflow',
  unix,
  async t => {
    const { sender, receiver, send, decision, aliceId, bobId, restart, workspace } = await fixture(t);
    const bob = receiver();
    assert.equal(await sender().inbox(), undefined);
    assert.equal((await bob.contacts()).peers.length, 0);
    assert.deepEqual((await bob.inbox())?.items, []);
    const id = await send('删除 submit_task() 的参数可以吗？');
    const pending = await sender().refresh(id);
    const inbox = (await bob.inbox())!;
    assert.equal(inbox.collaborator.fingerprint, bobId);
    assert.equal(inbox.items.length, 1);
    const item = inbox.items[0];
    assert.equal(item.taskId, id);
    assert.equal(item.requester.fingerprint, aliceId);
    assert.equal(item.question.reason, 'remove');
    assert.equal(item.question.symbol, 'submit_task');
    assert.deepEqual(item.sites, ['consumer.py:1']);
    assert.doesNotMatch(JSON.stringify(inbox), /删除 submit_task|never-share|build\.yaml|key|CERTIFICATE/);
    const reply = decision(item.question.id);
    await assert.rejects(sender().decide(reply));
    await assert.rejects(receiver().decide(reply));
    for (const invalid of [
      { owner: aliceId },
      { workspaceId: 'local:' + workspace },
      { questionId: 'gone' },
      { text: 'x'.repeat(501) },
      { text: 'a\nb' },
      { choice: 'decline' as const },
      { choice: 'suggest' as 'keep' },
    ])
      await assert.rejects(bob.decide({ ...reply, ...invalid }));
    // Changing the caller's copy of the inbox cannot redirect an answer.
    item.taskId = 'other';
    item.requester.fingerprint = bobId;
    await restart();
    await bob.decide(reply);
    assert.deepEqual((await receiver().inbox())!.items, []);
    const done = await sender().refresh(id);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.conclusions, pending.conclusions);
    assert.deepEqual(done.evidence, pending.evidence);
    assert.equal(done.followUps![0].answer!.text, reply.text);
    const events = await readFile(workspace + '/.axcor/collaboration/tasks/' + id + '/events.jsonl', 'utf8');
    assert.doesNotMatch(events, /兼容到下一次发布/);
  },
);

test(
  'automatic clarification reaches only its owner, cancellation and decline never grant consent',
  unix,
  async t => {
    const { sender, receiver, send, decision, status } = await fixture(t);
    const bob = receiver();
    const id = await send('我要修改 submit_task 接口，帮我和瑞恒确认兼容性');
    assert.deepEqual((await bob.inbox())!.items, []);
    await sender().refresh(id);
    await status(id, 'waiting_human');
    const next = await send();
    const { items } = (await bob.inbox())!;
    assert.equal(items.length, 2);
    const first = decision(items.find(item => item.taskId === id)!.question.id);
    const second = decision(items.find(item => item.taskId === next)!.question.id);
    await sender().cancel(next);
    await assert.rejects(bob.decide(second), /refresh/i);
    await bob.decide({ ...first, choice: 'decline', text: '' });
    const declined = await sender().refresh(id);
    assert.equal(declined.status, 'blocked');
    assert.equal(declined.followUps?.[0].answer?.choice, 'suggest');
    assert.equal(declined.followUps?.[1].answer?.choice, 'decline');
    assert.equal(declined.evidence.length, 2);
    assert.deepEqual((await bob.inbox())!.items, []);
  },
);

test('a decision can be retried after an uncertain acknowledgement without repeating the analysis', unix, async t => {
  const { sender, receiver, send, decision, project, bob, get } = await fixture(t);
  let lost = true;
  class Directory extends PeerDirectory {
    override async receiver() {
      const current = (await super.receiver())!;
      return {
        ...current,
        decide: async (id: string, body: string) => {
          const result = await current.decide(id, body);
          if (lost) {
            lost = false;
            throw Error('lost acknowledgement');
          }
          return result;
        },
      };
    }
  }
  const owner = receiver(new Directory(project, bob));
  const task = await send();
  const [item] = (await owner.inbox())!.items;
  const reply = { ...decision(item.question.id), choice: 'migrate' as const };
  await assert.rejects(owner.decide(reply), /lost acknowledgement/);
  const revision = (await get(task)).revision;
  await owner.decide(reply);
  assert.equal((await get(task)).revision, revision);
  const result = await sender().refresh(task);
  assert.equal(result.status, 'completed');
  assert.equal(result.followUps?.[0].answer?.choice, 'migrate');
});

test(
  'reopening offline verifies the saved decision and evidence independently of the contact directory',
  unix,
  async t => {
    const { workspace, sender, receiver, send, decision, stop, alice, bobId } = await fixture(t);
    const bob = receiver();
    const id = await send();
    const [item] = (await bob.inbox())!.items;
    await bob.decide(decision(item.question.id));
    const done = await sender().refresh(id);
    assert.equal(done.status, 'completed');
    const other = await send();
    await sender().refresh(other);
    await stop();
    await rename(alice + '/contacts/' + bobId + '.json', alice + '/old-contact.json');
    const valid = (await sender().get(id))!;
    assert.equal(valid.followUps?.[0].answer?.choice, 'keep');
    const file = workspace + '/.axcor/collaboration/tasks/' + id + '/task.json';
    const original = await readFile(file, 'utf8');
    for (const edit of [
      (task: typeof valid) => (task.followUps![0].answer!.choice = 'migrate'),
      (task: typeof valid) => (task.followUps![0].answer!.text = 'unverified response'),
      (task: typeof valid) => (task.conclusions[0].statement = 'unverified result'),
      (task: typeof valid) => (task.evidence[1].locator = 'unverified.py:1'),
      (task: typeof valid) => (task.delivery = undefined),
    ]) {
      const altered = structuredClone(valid);
      edit(altered);
      await writeFile(file, JSON.stringify(altered));
      const service = sender();
      await assert.rejects(service.get(id), /approval/);
      const rows = await service.list();
      const record = rows.find(task => task.id === id)!;
      assert.equal(record.status, 'failed');
      assert.equal(record.followUps, undefined);
      assert.deepEqual(record.conclusions, []);
      assert.deepEqual(record.evidence, []);
      assert.equal(rows.find(task => task.id === other)?.status, 'waiting_human');
      assert.equal(await readFile(file, 'utf8'), JSON.stringify(altered));
    }
    await writeFile(file, original);
    assert.deepEqual(await sender().get(id), valid);
  },
);

test('rejects malformed inboxes and mismatched acknowledgements', unix, async t => {
  const { receiver, send, decision, project, bob } = await fixture(t);
  let fault = 'wrong owner';
  class Directory extends PeerDirectory {
    override async receiver() {
      const current = (await super.receiver())!;
      return {
        ...current,
        read: async () => {
          const response = await current.read();
          const data = JSON.parse(response.body);
          if (fault === 'wrong owner') data.collaborator = data.items[0].requester;
          if (fault === 'duplicate') data.items.push(data.items[0]);
          if (fault === 'different revision') data.items[0].revision++;
          if (fault === 'missing evidence') data.items[0].sites = [];
          if (fault === 'wrong kind') data.items[0].question.kind = 'interface';
          return { ...response, body: JSON.stringify(data) };
        },
        decide: async (id: string, body: string) => {
          const response = await current.decide(id, body);
          const data = JSON.parse(response.body);
          data.followUps[0].answer.choice = 'migrate';
          return { ...response, body: JSON.stringify(data) };
        },
      };
    }
  }
  await send();
  const owner = receiver(new Directory(project, bob));
  for (fault of ['wrong owner', 'duplicate', 'different revision', 'missing evidence', 'wrong kind'])
    await assert.rejects(owner.inbox(), /Invalid|Unexpected/);
  fault = '';
  const [item] = (await owner.inbox())!.items;
  await assert.rejects(owner.decide(decision(item.question.id)), /verified/);
});
