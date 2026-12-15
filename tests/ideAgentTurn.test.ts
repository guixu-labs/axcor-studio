import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncompleteReply, runAgentTurn, type AgentTool } from '../src/main/ideAgentTurn';
import type { AgentChunk } from '../src/main/ideAgentModel';

const done = { type: 'done' } as const;
const call = (id: string, name = 'read', args = '{}') => ({ type: 'tool', name, id, arguments: args }) as const;
function fixture(rounds: AgentChunk[][]) {
  const requests: unknown[][] = [];
  const events: unknown[] = [];
  const controller = new AbortController();
  const tools: AgentTool[] = [];
  const options = {
    async *stream(messages: unknown[]) {
      requests.push(messages);
      yield* rounds.shift() ?? [];
    },
    tools,
    signal: controller.signal,
    emit: (event: unknown) => events.push(event),
    current: () => true,
  };
  return { requests, events, options, controller };
}
test('a registered read tool runs serially and the model receives paired results', async () => {
  const { requests, options, events } = fixture([
    [call('a'), call('b'), done],
    [{ type: 'text', text: 'ok' }, done],
  ]);
  const order: string[] = [];
  options.tools.push({
    name: 'read',
    description: 'Read',
    effect: 'read',
    parameters: {},
    async execute() {
      order.push('start');
      await Promise.resolve();
      order.push('end');
      return 'value';
    },
  });
  await runAgentTurn('question', options);
  assert.deepEqual(order, ['start', 'end', 'start', 'end']);
  assert.deepEqual(
    requests[1].slice(-2),
    ['a', 'b'].map(tool_call_id => ({ role: 'tool', tool_call_id, content: 'value' })),
  );
  assert.deepEqual(events.at(-1), { type: 'text', text: 'ok' });
});
test('denies malformed, unknown and unauthorized calls and reports failures without leaking host errors', async () => {
  const { options, requests } = fixture([
    [
      call('a', 'missing'),
      call('b', 'read', '{'),
      call('c', 'read', '{"root":"x"}'),
      call('d', 'write'),
      call('e'),
      done,
    ],
    [{ type: 'text', text: 'ok' }, done],
  ]);
  let count = 0;
  const read: AgentTool = {
    name: 'read',
    description: 'Read',
    effect: 'read',
    parameters: {},
    async execute() {
      count++;
      throw Error('secret');
    },
  };
  options.tools.push(read, { ...read, name: 'write', effect: 'confirm' });
  await runAgentTurn('?', options);
  assert.equal(count, 1);
  assert.deepEqual(
    requests[1].slice(-5).map(m => (m as { content: string }).content),
    ['unknown', 'invalid', 'invalid', 'denied', 'failed'],
  );
});
test('incomplete batches, repeated IDs and limits stop before unexpected tool work', async () => {
  for (const [rounds, code] of [
    [[[call('a')]], 'protocol'],
    [[[call('a'), call('a'), done]], 'duplicate'],
    [[[{ type: 'text', text: 'a'.repeat(20000) }, done]], 'limit'],
    [
      [
        [call('a'), done],
        [call('a'), done],
      ],
      'duplicate',
    ],
    [Array.from({ length: 8 }, (_, i) => [call(String(i)), done]), 'limit'],
  ] as [AgentChunk[][], string][]) {
    const { options, requests } = fixture(rounds);
    let count = 0;
    options.tools.push({
      name: 'read',
      description: 'Read',
      effect: 'read',
      parameters: {},
      async execute() {
        count++;
        return 'value';
      },
    });
    await assert.rejects(runAgentTurn('?', options), { message: code });
    assert.equal(count, requests.length - 1);
  }
});
test('timeout and cancellation settle even if the host ignores the signal', async () => {
  for (const mode of ['timeout', 'cancelled']) {
    const { options, controller, events } = fixture([[call('a'), done]]);
    options.tools.push({
      name: 'read',
      description: 'Read',
      effect: 'read',
      parameters: {},
      execute() {
        if (mode === 'cancelled') controller.abort();
        return new Promise(() => {});
      },
    });
    await assert.rejects(runAgentTurn('?', { ...options, timeoutMs: 25 }), { message: mode });
    assert.equal(events.length, 1);
  }
});
test('context keeps complete tool exchanges and drops earlier exchanges as a unit', async () => {
  const { options, requests } = fixture([
    [call('x'), done],
    [{ type: 'text', text: 'answer' }, done],
    [{ type: 'text', text: 'next' }, done],
  ]);
  const history = await runAgentTurn('first', options);
  await runAgentTurn('second', { ...options, history: [[{ role: 'user', content: 'z'.repeat(48000) }], ...history] });
  assert.deepEqual(
    requests[2].map(m => (m as { role: string }).role),
    ['user', 'assistant', 'tool', 'assistant', 'user'],
  );
});

test('turn sends current references without source or connection data', async () => {
  const answer = [{ type: 'text', text: 'ok' } as const, done];
  const { requests, options } = fixture([answer, answer]);
  const context = {
    workspace: 'demo',
    environment: 'docker',
    workflow: 'one.yaml',
    config: { password: 'secret' },
    content: 'source',
    logs: 'node output',
  };
  const history = await runAgentTurn('first', { ...options, context });
  await runAgentTurn('next', { ...options, history, context: { ...context, workflow: 'two.yaml' } });
  assert.match(JSON.stringify(requests[0]), /one.yaml/);
  const current = JSON.stringify(requests[1]);
  for (const value of ['demo', 'docker', 'two.yaml', 'first']) assert.ok(current.includes(value));
  assert.doesNotMatch(current, /one.yaml|secret|source|node output/);
});

test('truncated answers retain completed exchanges and never execute incomplete tools', async () => {
  const { options, events } = fixture([
    [call('a'), done],
    [{ type: 'text', text: 'partial' }, call('b'), { type: 'truncated' }],
  ]);
  await assert.rejects(runAgentTurn('show runs', options), error => {
    assert.ok(error instanceof IncompleteReply);
    const turn = error.history.at(-1)!;
    assert.deepEqual(turn.at(-1), { role: 'assistant', content: 'partial' });
    assert.equal((turn.at(-2) as { tool_call_id: string }).tool_call_id, 'a');
    return true;
  });
  assert.doesNotMatch(JSON.stringify(events), /"id":"b"/);
});
test('a chunk crossing the text budget keeps its visible prefix', async () => {
  const { options, events } = fixture([
    [{ type: 'text', text: 'a'.repeat(15998) }, { type: 'text', text: '完整后续' }, done],
  ]);
  await assert.rejects(runAgentTurn('long', options), IncompleteReply);
  assert.deepEqual(events.at(-1), { type: 'text', text: '完整' });
});
