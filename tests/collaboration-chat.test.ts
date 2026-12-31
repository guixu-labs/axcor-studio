import assert from 'node:assert/strict';
import test from 'node:test';
import { collaborationTool } from '../src/main/ideAgentCollaboration';
import { runAgentTurn } from '../src/main/ideAgentTurn';
import {
  addressedRequest,
  interfaceReply,
  matchingPeers,
  ownerReply,
  proposalFor,
  type CollaborationProposal,
} from '../src/shared/collaborationChat';

const question = '我准备修改 submit_task 接口，把 priority 改成必须使用关键字传参，帮我和 Bob 确认一下有没有影响。';

test('chat routes addressed questions and distinguishes an owner decision from analysis', () => {
  assert.deepEqual(addressedRequest(question), {
    type: 'collaboration-proposal',
    recipient: 'Bob',
    interaction: 'confirm_compatibility',
  });
  assert.equal(addressedRequest('请 Bob 检查 submit_task() 的调用')?.interaction, 'clarify');
  assert.equal(addressedRequest('＠bob/checkout，检查影响')?.recipient, 'bob/checkout');
  assert.equal(
    addressedRequest('Ask Sam-2 to confirm compatibility for task()')?.interaction,
    'confirm_compatibility',
  );
  for (const text of ['不要请 Bob 确认兼容性', 'Bob 的模块里有哪些接口？', '介绍下协作', 'email bob@host.test']) {
    assert.equal(addressedRequest(text), undefined);
  }
});

test('matching is exact and never picks one of several matching projects', () => {
  const peers = ['checkout', 'cart'].map(projectId => {
    const id = { principalId: 'bob', agentId: 'reviewer', projectId, fingerprint: projectId };
    return { collaborator: id, requester: id, endpoint: 'https://example.test' };
  });
  assert.deepEqual(matchingPeers(peers, 'BOB'), peers);
  assert.deepEqual(matchingPeers(peers, 'bob/cart'), [peers[1]]);
  assert.deepEqual(matchingPeers(peers, 'checkout'), [peers[0]]);
  assert.deepEqual(matchingPeers(peers, 'review'), []);
  assert.deepEqual(matchingPeers(peers, 'missing'), []);
});

test('a model can propose only a literal recipient from the current question and a supported interaction', async () => {
  const prompt = '这次 submit_task 改动需要征求 Bob 的意见';
  const proposals: CollaborationProposal[] = [];
  const tool = collaborationTool(prompt, plan => proposals.push(plan));
  let round = 0;
  await runAgentTurn(prompt, {
    tools: [tool],
    current: () => true,
    signal: new AbortController().signal,
    emit() {},
    async *stream(messages) {
      if (!round++) {
        yield { type: 'tool', id: '1', name: tool.name, arguments: '{"recipient":"bob","interaction":"clarify"}' };
      } else {
        assert.match(JSON.stringify(messages.at(-1)), /Nothing sent/);
        yield { type: 'text', text: '请核对发送范围。' };
      }
      yield { type: 'done' };
    },
  });
  assert.deepEqual(proposals, [{ type: 'collaboration-proposal', recipient: 'bob', interaction: 'clarify' }]);
  for (const recipient of ['alice', 'bo', 'https://example.test', 'bob/elsewhere', '']) {
    assert.equal(proposalFor(prompt, recipient, 'clarify'), undefined);
  }
  assert.equal(proposalFor(prompt, 'Bob', 'send'), undefined);
  assert.equal(proposalFor('不要联系 Bob', 'Bob', 'clarify'), undefined);
});

test('replies keep owner wording and accept only one interface name, with an explicit decline', () => {
  const text = '让他先保留兼容，我们下个版本再迁移。';
  assert.deepEqual(ownerReply(text), { choice: 'keep', text });
  assert.equal(ownerReply('同意协同迁移，下个版本')?.choice, 'migrate');
  assert.equal(ownerReply('协同迁移，下个版本')?.choice, 'migrate');
  assert.deepEqual(ownerReply('暂不确认'), { choice: 'decline', text: '' });
  for (const value of ['需要保留兼容吗？', '不要保留兼容', '确认', '分析一下这段代码'])
    assert.equal(ownerReply(value), undefined);
  assert.deepEqual(interfaceReply('接口是 client.submit_task()'), { choice: 'provide', text: 'client.submit_task' });
  assert.equal(interfaceReply('无法补充')?.choice, 'decline');
  for (const value of ['接口是 /etc/private', '补充 a 和 b', '补充 ' + 'a'.repeat(129)])
    assert.equal(interfaceReply(value), undefined);
});
