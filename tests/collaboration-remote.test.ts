import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { HttpCollaboratorAdapter } from '../src/collaboration/collaboratorAdapter';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import type { CollaboratorAgentConfig } from '../src/shared/collaboration';
import { draft, rm, temporaryWorkspace } from './collaboration-fixtures';

test('service enforces one dispatch approval and records collaborator response', async t => {
  const root = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  const details = draft(root);
  let sends = 0;
  const service = new CollaborationService(store, details.workspaceId, config => ({
    async send(request) {
      assert.equal(request.task.scope.approval, 'single_dispatch_confirmation');
      sends++;
      assert.equal(config.id, details.agentId);
      assert.equal(config.endpoint, details.endpoint);
      assert.deepEqual(request.task.scope.tools, ['search']);
      assert.deepEqual(request.snapshot?.paths, [details.workflow]);
      assert.doesNotMatch(JSON.stringify(request), /workspaceId|do-not-share|name: original|endpoint|api_key/);
      return {
        protocolVersion: request.protocolVersion,
        status: 'completed' as const,
        conclusions: [
          {
            id: 'conclusion-1',
            type: 'fact' as const,
            statement: 'src.ts has one caller.',
            sourceAgent: 'agent-b',
            evidenceIds: [],
            createdAt: new Date().toISOString(),
          },
        ],
        evidence: [],
      };
    },
  }));
  const task = await service.create(details);
  await assert.rejects(service.approveAndSend(task.id, 'unknown'), /Review/);
  const first = await service.captureSnapshot(task.id);
  const review = await service.captureSnapshot(task.id);
  await assert.rejects(service.approveAndSend(task.id, first.token), /Review/);
  await assert.rejects(service.approveAndSend('other', review.token), /Review/);
  await writeFile(root + '/build.yaml', 'name: later');
  review.task.collaborator.endpoint = 'https://other.invalid';
  const sending = service.approveAndSend(task.id, review.token);
  await assert.rejects(service.approveAndSend(task.id, review.token), /Review/);
  const completed = await sending;
  assert.equal(completed.status, 'completed');
  assert.deepEqual(
    completed.conclusions.map(item => item.id),
    ['conclusion-1'],
  );
  await assert.rejects(service.captureSnapshot(task.id), /no longer awaiting approval/);
  assert.equal(sends, 1);
});

test('scope and recipient are constrained by the host and changed tasks need a fresh review', async t => {
  const root = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  const details = draft(root);
  const service = new CollaborationService(store, details.workspaceId, () => assert.fail('unexpected send'));
  for (const workflow of ['../build.yaml', '/build.yaml', '.axcor/build.yaml', 'secret.yaml', 'src', 'a.py'])
    await assert.rejects(service.create({ ...details, workflow }), /workflow/);
  for (const endpoint of ['http://remote.invalid', 'https://a:b@example.org', 'https://example.org?key=1'])
    await assert.rejects(service.create({ ...details, endpoint }), /endpoint/);
  await assert.rejects(service.create({ ...details, workspaceId: 'other' }), /workspace/);
  const task = await service.create({ ...details, allowRead: true });
  assert.deepEqual(task.scope.tools, ['search', 'read']);
  const review = await service.captureSnapshot(task.id);
  const reopened = new CollaborationService(store, details.workspaceId);
  await assert.rejects(reopened.approveAndSend(task.id, review.token), /Review/);
  await store.update(task.id, current => ({
    ...current,
    collaborator: { ...current.collaborator, endpoint: 'https://other.invalid' },
  }));
  await assert.rejects(service.approveAndSend(task.id, review.token), /changed/);
  const updated = await service.captureSnapshot(task.id);
  assert.equal(updated.task.collaborator.endpoint, 'https://other.invalid');
  await assert.rejects(service.approveAndSend(task.id, updated.token), /Pair a verified agent/);
  const next = await service.captureSnapshot(task.id);
  await store.update(task.id, current => ({
    ...current,
    scope: { ...current.scope, tools: ['search', 'shell'] },
  }));
  await assert.rejects(service.approveAndSend(task.id, next.token), /changed/);
  await assert.rejects(service.captureSnapshot(task.id), /Scope changed/);
});

test('snapshot and manifest edits invalidate approval before network access', async t => {
  const root = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  const details = draft(root);
  const service = new CollaborationService(store, details.workspaceId, () => assert.fail('unexpected send'));
  for (const name of ['manifest.json', 'build.yaml']) {
    const task = await service.create(details);
    const review = await service.captureSnapshot(task.id);
    await writeFile(
      store.directory + '/tasks/' + task.id + '/evidence/snapshots/' + review.snapshot.id + '/' + name,
      '{}',
    );
    await assert.rejects(service.approveAndSend(task.id, review.token), /Snapshot/);
    assert.equal((await service.get(task.id))?.status, 'awaiting_approval');
  }
});

test('HTTP collaborator adapter sends versioned requests and validates responses', async t => {
  const server: Server = createServer(async (request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/collaboration/tasks');
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body) as { protocolVersion: number };
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        protocolVersion: payload.protocolVersion,
        status: 'completed',
        conclusions: [],
        evidence: [],
      }),
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const config: CollaboratorAgentConfig = {
    id: 'remote-b',
    name: 'Remote B',
    endpoint: `http://127.0.0.1:${address.port}`,
  };
  const response = await new HttpCollaboratorAdapter(config).send({
    protocolVersion: 1,
    task: {} as never,
  });
  assert.equal(response.status, 'completed');
});

test('adapter never follows redirects with the approved request', async t => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url!);
    response.writeHead(307, { Location: '/unreviewed' });
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const adapter = new HttpCollaboratorAdapter({
    id: 'remote-b',
    name: 'Remote B',
    endpoint: 'http://127.0.0.1:' + address.port,
  });
  await assert.rejects(adapter.send({ protocolVersion: 1, task: {} as never }), /request failed/);
  assert.deepEqual(hits, ['/v1/collaboration/tasks']);
});
