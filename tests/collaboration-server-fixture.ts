import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startProjectAgent } from './collaboration-agent-fixture';
import { pairedAgents } from './collaboration-identity-fixture';

export async function startPair(config: Record<string, string> = {}) {
  const pair = await pairedAgents();
  const { root, port, directory, bob, bobId } = pair;
  const project = root + '/project';
  const state = root + '/queue';
  await mkdir(project);
  await writeFile(project + '/consumer.py', 'client.submit_task("never-share", retries=3)');
  const start = () =>
    startProjectAgent(project, ['consumer.py'], {
      AXCOR_COLLABORATION_HOME: bob,
      AXCOR_COLLABORATION_STATE: state,
      COLLABORATOR_AGENT_PORT: String(port),
      ...config,
    });
  let agent = await start().catch(async error => {
    await pair.cleanup();
    throw error;
  });
  const { peer, exchange } = await directory.connect(bobId);
  const body = (id: string, read = false) => ({
    protocolVersion: 2,
    task: {
      id,
      requester: peer.requester,
      collaborator: peer.collaborator,
      type: 'interface_impact_analysis',
      question: '修改 submit_task() 有哪些影响？',
      deliverables: ['affected_call_sites', 'compatibility_tests'],
      scope: {
        tools: read ? ['search', 'read'] : ['search'],
        dataClasses: ['source'],
        resultVisibility: 'task_participants',
        approval: 'single_dispatch_confirmation',
      },
    },
    snapshot: {
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      manifestHash: createHash('sha256').update(randomUUID()).digest('hex'),
    },
  });
  const get = async (id: string) => JSON.parse((await exchange('GET', id)).body);
  const status = async (id: string, expected: string) => {
    for (let i = 0; i < 80; i++) {
      const result = await get(id);
      if (result.status === expected) return result;
      await delay(40);
    }
    throw Error('Timed out waiting for ' + expected + ' ' + JSON.stringify(await get(id)));
  };
  return {
    ...pair,
    project,
    state,
    body,
    exchange,
    get,
    status,
    stop: () => agent.close(),
    async restart() {
      await agent.close();
      agent = await start();
    },
    async cleanup() {
      await agent.close();
      await pair.cleanup();
    },
  };
}
