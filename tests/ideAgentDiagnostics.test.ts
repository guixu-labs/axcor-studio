import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowQueries } from '../src/main/ideAgentWorkflow';
import { runQueries } from '../src/main/ideAgentRuns';

const signal = new AbortController().signal;
function inspect(source: string, validate = false) {
  const tools = workflowQueries({ id: 'turn', prompt: 'check', workflow: 'dev.yml', source });
  return tools[Number(validate)].execute({}, signal).then(String);
}
test('editor snapshot exposes structure without commands, prompts or values', async () => {
  const source = 'workflow: build\nparams: {arch: hidden}\nnodes: [{id: compile, command: hidden, prompt: hidden}]';
  const summary = await inspect(source);
  assert.doesNotMatch(summary, /hidden/);
  assert.deepEqual(JSON.parse(summary).params, ['arch']);
  assert.equal(JSON.parse(summary).nodes[0].id, 'compile');
  assert.equal(JSON.parse(await inspect(source, true)).errorCount, 0);
});
test('validation reports malformed YAML, invalid ids, references and cycles without raw source', async () => {
  const syntax = await inspect('workflow: hidden\nnodes: [', true);
  assert.doesNotMatch(syntax, /hidden/);
  assert.ok(JSON.parse(syntax).errors[0].line);
  const result = await inspect(
    `nodes:
  - {id: a, depends_on: [b, missing]}
  - {id: b, depends_on: [a]}
  - {id: c}
  - {id: c}
  - {depends_on: a}`,
    true,
  );
  for (const error of [
    'workflow name',
    'unknown dependency',
    'cycle',
    'duplicate id',
    'missing id',
    'invalid depends_on',
  ])
    assert.ok(result.includes(error), result);
  const large = await inspect(
    'workflow: big\nnodes:\n' + Array.from({ length: 600 }, (_, i) => '  - id: n' + i).join('\n'),
  );
  assert.ok(large.length <= 8000 && JSON.parse(large).truncated);
});
const tools = runQueries({ kind: 'local', id: 'workspace', root: process.cwd() }, { read: async () => undefined }, [
  'one',
]);
const run = {
  kind: 'workflow',
  format: 'graph-yaml@1',
  work_dir: process.cwd(),
  created_at: '2026-12-01',
  run_id: 'one',
  status: 'failed',
};
const query = (name: string, fields: Record<string, string> = {}) =>
  tools
    .find(tool => tool.name === name)!
    .execute({ run_id: '#1', ...fields }, signal)
    .then(String);
test('diagnostics verify workspace before reading state or events', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json({ run: { ...run, work_dir: run.work_dir + '-other' } });
  });
  assert.match(await query('get_workflow_nodes'), /not found/);
  assert.equal(requests.length, 1);
});
test('diagnoses executed snapshot, filters events by ownership and explicit attempt across pages', async t => {
  const event = (id: number, node_id: string, line: string, attempt?: number) => ({
    id,
    run_id: 'one',
    event_type: 'process_output',
    data: { node_id, line, attempt },
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/state'))
      return Response.json({
        driver: {
          nodes: [
            {
              id: 'build',
              attempts: 2,
              status: 'failed',
              task_description: 'hidden',
              failure_reason: 'compile failed',
            },
          ],
        },
      });
    if (url.includes('cursor=next'))
      return Response.json({
        limit: 4,
        events: [event(5, 'build', 'api_key=hidden', 2), event(6, 'build', 'bad path', 2)],
      });
    if (url.includes('/events?'))
      return Response.json({
        limit: 4,
        next_cursor: 'next',
        events: [
          event(1, 'other', 'hidden'),
          event(2, 'build', 'first', 1),
          event(3, 'build', 'untagged'),
          { ...event(4, 'build', 'hidden'), run_id: 'other' },
        ],
      });
    return Response.json({ run });
  });
  const nodes = await query('get_workflow_nodes');
  assert.doesNotMatch(nodes, /hidden/);
  assert.equal(JSON.parse(nodes).nodes[0].failure, 'compile failed');
  const fields = { node_id: 'build', attempt: '2', offset: '0' };
  const logs = await query('get_node_logs', fields);
  assert.doesNotMatch(logs, /hidden|untagged|first/);
  assert.equal(JSON.parse(logs).newestFirst[0].output, 'bad path');
  const rest = await query('get_node_logs', { ...fields, attempt: 'all', offset: '1' });
  assert.doesNotMatch(rest, /hidden|bad path/);
  assert.match(rest, /untagged/);
});
