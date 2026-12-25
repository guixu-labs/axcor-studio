import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { CollaborationService } from '../src/collaboration/collaborationService';
import { HttpCollaboratorAdapter } from '../src/collaboration/collaboratorAdapter';
import { CollaborationTaskStore } from '../src/collaboration/taskStore';
import type { CollaboratorAgentConfig } from '../src/shared/collaboration';
import { input, rm, temporaryWorkspace } from './collaboration-fixtures';

test('service enforces one dispatch approval and records collaborator response', async t => {
  const root = await temporaryWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CollaborationTaskStore(root);
  const service = new CollaborationService(store, () => ({
    async send(request) {
      assert.equal(request.task.scope.approval, 'single_dispatch_confirmation');
      assert.ok(request.snapshot);
      return {
        protocolVersion: request.protocolVersion,
        status: 'completed' as const,
        conclusions: [
          {
            id: 'conclusion-1',
            type: 'fact' as const,
            statement: 'src.ts has one caller.',
            sourceAgent: 'agent:b',
            evidenceIds: [],
            createdAt: new Date().toISOString(),
          },
        ],
        evidence: [],
      };
    },
  }));
  const task = await service.create(input(root));
  await assert.rejects(
    service.approveAndSend(task.id, {
      id: 'remote-b',
      name: 'Remote B',
      endpoint: 'http://127.0.0.1:3210',
    }),
    /Capture the controlled snapshot/,
  );
  await service.captureSnapshot(task.id);
  const completed = await service.approveAndSend(task.id, {
    id: 'remote-b',
    name: 'Remote B',
    endpoint: 'http://127.0.0.1:3210',
  });
  assert.equal(completed.status, 'completed');
  await assert.rejects(
    service.approveAndSend(task.id, { id: 'remote-b', name: 'Remote B', endpoint: 'http://127.0.0.1:3210' }),
    /no longer awaiting approval/,
  );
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
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server?.close());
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
