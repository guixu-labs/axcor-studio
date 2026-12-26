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
    directory && path.isAbsolute(directory) && (!mode || mode === '--verify-stored'),
    'Usage: node --import tsx tests/collaboration-containers.ts /absolute/demo/directory [--verify-stored]',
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

  if (!mode) {
    const task = await service.create({
      workspaceId,
      workflow: 'build.yaml',
      peerId: collaborator.fingerprint,
      endpoint,
      agentId: collaborator.agentId,
      question: '修改 submit_task() 会影响哪些调用方？',
      allowRead: false,
    });
    const review = await service.captureSnapshot(task.id);
    let result = await service.approveAndSend(task.id, review.token);
    assert.equal(result.delivery?.revision, 1, result.error);
    for (let attempt = 0; attempt < 20 && ['queued', 'running'].includes(result.status); attempt++) {
      await delay(150);
      result = await service.refresh(task.id);
    }
    assert.equal(result.status, 'completed', result.error);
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
