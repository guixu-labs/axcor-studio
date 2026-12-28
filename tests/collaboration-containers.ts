// Live smoke test for the two loopback peers provisioned by prepare-peers.sh.
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';

async function check(user: string, project: string, expected: string[]) {
  const [, , directory, mode] = process.argv;
  assert.ok(
    directory &&
      path.isAbsolute(directory) &&
      (!mode || ['--verify-stored', '--request-decisions', '--answer-decisions'].includes(mode)),
    'Pass an absolute demo directory and optionally --verify-stored, --request-decisions or --answer-decisions',
  );
  const store = new CollaborationTaskStore(path.join(directory, project));
  const peers = new PeerDirectory(store.workspaceRoot, path.join(directory, user));
  const workspaceId = 'local:' + store.workspaceRoot;
  const service = new CollaborationService(store, workspaceId, undefined, peers);
  const [peer] = await peers.list();
  const { requester, collaborator, endpoint } = peer;
  assert.match(endpoint, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(requester.principalId, user);
  assert.equal(requester.projectId, project);
  assert.equal(collaborator.principalId, user === 'alice' ? 'bob' : 'alice');
  assert.equal(collaborator.projectId, project === 'orders' ? 'checkout' : 'orders');

  const requestDecision = mode === '--request-decisions';
  if (!mode || requestDecision) {
    const task = await service.create({
      workspaceId,
      workflow: 'build.yaml',
      peerId: collaborator.fingerprint,
      endpoint,
      agentId: collaborator.agentId,
      question: requestDecision ? '修改 submit_task 接口，请确认兼容性' : '修改 submit_task() 会影响哪些调用方？',
      interaction: requestDecision ? 'confirm_compatibility' : undefined,
      allowRead: false,
    });
    const review = await service.captureSnapshot(task.id);
    let result = await service.approveAndSend(task.id, review.token);
    assert.equal(result.delivery?.revision, 1, result.error);
    for (let attempt = 0; attempt < 20 && ['queued', 'running'].includes(result.status); attempt++) {
      await delay(150);
      result = await service.refresh(task.id);
    }
    if (requestDecision) {
      assert.equal(result.status, 'waiting_human', result.error);
      assert.equal(result.followUps?.[0].answer?.choice, 'suggest');
      assert.equal(result.followUps?.[1].kind, 'compatibility');
      assert.equal(result.followUps[1].answer, undefined);
      console.log(user, '→', collaborator.principalId, result.id, 'awaiting owner');
      return;
    }
    assert.equal(result.status, 'completed', result.error);
  }
  if (mode === '--answer-decisions') {
    const [task] = (await service.list()).filter(
      item =>
        item.status === 'waiting_human' &&
        item.collaborator.fingerprint === collaborator.fingerprint &&
        item.question === '修改 submit_task 接口，请确认兼容性',
    );
    assert.ok(task, 'Run --request-decisions before restarting the receivers.');
    const otherRoot = path.join(directory, collaborator.projectId);
    const otherPeers = new PeerDirectory(otherRoot, path.join(directory, collaborator.principalId));
    const owner = new CollaborationService(
      new CollaborationTaskStore(otherRoot),
      'local:' + otherRoot,
      undefined,
      otherPeers,
    );
    assert.equal(await otherPeers.localId(), collaborator.fingerprint);
    let attempts = 0;
    async function inboxAfterRestart(): ReturnType<typeof owner.inbox> {
      try {
        return await owner.inbox();
      } catch (error) {
        if (++attempts >= 12) throw error;
        await delay(250);
        return inboxAfterRestart();
      }
    }
    const inbox = await inboxAfterRestart();
    const pending = inbox?.items.find(item => item.taskId === task.id);
    assert.ok(pending && inbox);
    assert.equal(pending.requester.fingerprint, requester.fingerprint);
    assert.equal(pending.question.id, task.followUps?.[1].id);
    assert.deepEqual(pending.sites, expected);
    const choice = user === 'alice' ? 'keep' : 'migrate';
    await owner.decide({
      workspaceId: inbox.workspaceId,
      owner: collaborator.fingerprint,
      questionId: pending.question.id,
      choice,
      text: '仅用于本机容器演示',
    });
    const done = await service.refresh(task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.followUps?.[1].answer?.choice, choice);
    assert.deepEqual(done.evidence, task.evidence);
    assert.deepEqual(done.conclusions, task.conclusions);
    assert.equal(done.delivery?.revision, pending.question.revision + 1);
    console.log(user, '←', collaborator.principalId, task.id, choice, 'evidence unchanged');
    return;
  }
  const saved = (await service.list()).find(
    task => task.status === 'completed' && task.collaborator.fingerprint === collaborator.fingerprint,
  );
  assert.ok(saved, 'Run the smoke test before verifying persisted tasks.');
  const connection = await peers.connect(collaborator.fingerprint);
  // Compose can return before the restarted receiver opens its listener.
  const readStored = async (retries: number): ReturnType<typeof connection.exchange> => {
    try {
      return await connection.exchange('GET', saved.id);
    } catch (error) {
      if (!retries) throw error;
      await delay(250);
      return readStored(retries - 1);
    }
  };
  const response = await readStored(mode ? 12 : 0);
  assert.equal(response.code, 200);
  const remote = JSON.parse(response.body);
  const files = saved.evidence.filter(item => item.sourceKind === 'file');
  assert.equal(remote.taskId, saved.id);
  assert.equal(remote.status, 'completed');
  assert.equal(remote.revision, saved.delivery?.revision);
  assert.deepEqual(remote.evidence, files);
  assert.deepEqual(
    files.map(item => item.locator),
    expected,
  );
  assert.ok(files.every(file => file.projectId === collaborator.projectId && file.contentHash));
  console.log(user, '→', collaborator.principalId, saved.id, remote.status, expected.join(', '));
}

Promise.all([
  check('alice', 'orders', ['src/checkout.py:5', 'tests/test_checkout.py:5']),
  check('bob', 'checkout', ['orders.py:1']),
]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
