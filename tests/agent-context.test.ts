import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentContext } from '../src/renderer/components/agentContext';
import type { Workspace } from '../src/shared/workspace';
import { addressedRequest } from '../src/shared/collaborationChat';

test('demo desktops suggest chat prompts for the actual peer and both types of request', () => {
  for (const english of [true, false]) {
    const local: Workspace = { kind: 'local', root: '/repo', id: 'fixture' };
    const demo = agentContext(local, 'build.yaml', english, 'sam');
    assert.equal(demo.canStart, false);
    const plans = demo.suggestions.map(addressedRequest);
    assert.deepEqual(
      plans.map(plan => plan?.recipient),
      ['sam', 'sam'],
    );
    assert.deepEqual(
      plans.map(plan => plan?.interaction),
      ['confirm_compatibility', 'clarify'],
    );
  }
});

test('Agent offers a confirmed local run only with an active workflow', () => {
  const local: Workspace = { kind: 'local', root: '/repo', id: 'fixture' };
  const empty = agentContext(local, undefined, false);
  assert.equal(empty.canStart, false);
  assert.match(empty.guidance, /YAML/);
  assert.deepEqual(empty.suggestions, ['最近有哪些运行？']);
  const ready = agentContext(local, 'demo.yaml', false);
  assert.equal(ready.canStart, true);
  assert.match(ready.guidance, /确认后才会在本地隔离运行/);
  assert.doesNotMatch(ready.guidance, /打开/);
  assert.deepEqual(ready.suggestions, ['最近有哪些运行？', '运行我正在编辑的工作流']);
  assert.deepEqual(agentContext(undefined, undefined, false).suggestions, []);
});

test('Agent offers only queries for connected SSH and Docker workspaces', () => {
  for (const container of [undefined, { id: 'abc', name: 'test' }]) {
    const remote: Workspace = {
      kind: 'ssh',
      root: '/repo',
      id: 'fixture',
      connected: true,
      config: { host: 'example', root: '/repo', controllerPort: 1234, container },
    };
    for (const english of [false, true]) {
      const ready = agentContext(remote, 'demo.yml', english);
      assert.equal(ready.canStart, false);
      assert.ok(ready.guidance.includes(container ? 'Docker' : 'SSH'));
      assert.deepEqual(ready.suggestions, [english ? 'Show recent workflow runs' : '最近有哪些运行？']);
      const offline = agentContext({ ...remote, connected: false }, 'demo.yml', english);
      assert.equal(offline.canStart, false);
      assert.deepEqual(offline.suggestions, []);
      assert.match(offline.guidance, /Reconnect|重新连接/);
    }
  }
});
