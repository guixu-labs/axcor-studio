import { setRemoteBackend } from '../src/executionBackend/http';
import { realpathSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runAgentTurn } from '../src/main/ideAgentTurn';
import { runQueries, listWorkflowRuns, getWorkflowRun } from '../src/main/ideAgentRuns';
import { RUN_EVIDENCE_WORKTREES } from '../src/workflowCheckout';
import type { Workspace } from '../src/shared/workspace';
import type { AgentEvent } from '../src/shared/ideAgent';

const root = process.cwd();
const created = '2026-12-01T00:00:00Z';
const checkout = path.join(
  existsSync(RUN_EVIDENCE_WORKTREES) ? realpathSync(RUN_EVIDENCE_WORKTREES) : RUN_EVIDENCE_WORKTREES,
  'workflow-abc',
  'checkout',
);
const record = {
  kind: 'workflow',
  run_id: 'one',
  label: 'Build',
  status: 'running',
  created_at: created,
  work_dir: root,
  params: { secret: 'secret' },
  error: 'secret',
};
function listed(event: AgentEvent) {
  assert.ok(event.type === 'tool' && event.state === 'done' && Array.isArray(event.result));
  return event.result;
}
async function query(workspace: Workspace) {
  const events: AgentEvent[] = [];
  const history = await runAgentTurn('最近有哪些运行？', {
    tools: [
      listWorkflowRuns(workspace, {
        async read(_, id) {
          return {
            workspaceRoot: root,
            runId: id,
            runCreatedAt: id === 'stale' ? 'old' : created,
            baselineAt: created,
            state: 'ready',
          };
        },
      }),
    ],
    async *stream(messages) {
      if ((messages.at(-1) as { role: string }).role !== 'tool')
        yield { type: 'tool', id: 'list', name: 'list_workflow_runs', arguments: '{}' };
      else yield { type: 'text', text: 'ok' };
      yield { type: 'done' };
    },
    signal: new AbortController().signal,
    current: () => true,
    emit: event => events.push(event),
  });
  const result = events.at(-2);
  assert.ok(result?.type === 'tool');
  assert.doesNotMatch(JSON.stringify(history), /hiddendata/);
  assert.ok(JSON.stringify(history).includes('list_workflow_runs'));
  return result;
}
test('list filters before sorting, accepts matching isolated evidence and returns only summaries', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.ok(url.endsWith('/api/v1/runs'));
    return Response.json({
      runs: [
        ...Array.from({ length: 15 }, (_, i) => ({
          ...record,
          run_id: 'outside' + i,
          work_dir: root + '-other',
          created_at: '2026-12-05',
        })),
        { ...record, kind: 'session' },
        { ...record, work_dir: null },
        { ...record, work_dir: checkout, run_id: 'stale' },
        { ...record, work_dir: checkout, run_id: 'isolated' },
        { ...record, created_at: '2026-12-02T00:00:00Z' },
      ],
    });
  });
  const result = await query({ kind: 'local', id: 'local', root });
  assert.deepEqual(listed(result), [
    { id: 'one', name: 'Build', status: 'running', createdAt: '2026-12-02T00:00:00Z' },
    { id: 'isolated', name: 'Build', status: 'running', createdAt: created },
  ]);
});

test('SSH and Docker use the connected controller and distinguish empty results from disconnection', async t => {
  t.after(() => setRemoteBackend(false));
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json({
      runs: [
        { ...record, work_dir: '/ssh' },
        { ...record, work_dir: checkout },
      ],
    });
  });
  for (const docker of [false, true]) {
    const target = docker ? 'docker' : 'ssh';
    const workspace: Workspace = {
      kind: 'ssh',
      id: target,
      root: '/' + target,
      connected: true,
      config: {
        host: 'host',
        root: '/' + target,
        controllerPort: 5000,
        container: docker ? { id: 'abc', name: 'docker' } : undefined,
      },
    };
    setRemoteBackend(true, 'http://' + target);
    const result = await query(workspace);
    assert.equal(listed(result).length, docker ? 0 : 1);
    assert.equal((await query({ ...workspace, connected: false })).state, 'failed');
  }
  assert.deepEqual(requests, ['http://ssh/api/v1/runs', 'http://docker/api/v1/runs']);
});

test('returns only the ten newest matching runs, even if the controller sends oldest first', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      runs: Array.from({ length: 12 }, (_, index) => ({
        ...record,
        run_id: 'r' + index,
        created_at: new Date(Date.parse(created) + index * 1000).toISOString(),
      })),
    }),
  );
  const result = await query({ kind: 'local', id: 'local', root });
  assert.deepEqual(
    listed(result).map((item: { id: string }) => item.id),
    ['r11', 'r10', 'r9', 'r8', 'r7', 'r6', 'r5', 'r4', 'r3', 'r2'],
  );
});

const local: Workspace = { kind: 'local', id: 'local', root };
const noEvidence = {
  async read() {
    return undefined;
  },
};
test('list then detail pairs both calls and refreshes only the chosen workflow summary', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(new URL(url).pathname);
    return Response.json(
      requests.length === 1 ? { runs: [record] } : { run: { ...record, status: 'completed' }, sessions: ['secret'] },
    );
  });
  const [messages] = await runAgentTurn('查最近运行再更新状态', {
    tools: runQueries(local, noEvidence, ['old']),
    async *stream(messages) {
      const last = messages.at(-1) as { role: string; tool_call_id?: string };
      if (last.role === 'user') yield { type: 'tool', name: 'list_workflow_runs', id: 'a', arguments: '{}' };
      else if (last.tool_call_id === 'a')
        yield { type: 'tool', name: 'get_workflow_run', id: 'b', arguments: '{"run_id":"#1"}' };
      else yield { type: 'text', text: 'ok' };
      yield { type: 'done' };
    },
    signal: new AbortController().signal,
    current: () => true,
    emit: () => {},
  });
  assert.deepEqual(requests, ['/api/v1/runs', '/api/v1/runs/one']);
  assert.deepEqual(messages[2], {
    role: 'tool',
    tool_call_id: 'a',
    content: JSON.stringify([{ id: 'one', name: 'Build', status: 'running', createdAt: created }]),
  });
  assert.deepEqual(messages[4], {
    role: 'tool',
    tool_call_id: 'b',
    content: JSON.stringify([{ id: 'one', name: 'Build', status: 'completed', createdAt: created }]),
  });
});

test('missing, unverified, mismatched and foreign details look identical, unlike connection failures', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const id = url.split('/').at(-1)!;
    requests.push(id);
    if (id === 'missing' || id === 'offline') return new Response('secret', { status: id === 'missing' ? 404 : 503 });
    return Response.json({
      run: {
        ...record,
        run_id: id === 'wrong' ? 'one' : id,
        work_dir: id === 'foreign' ? root + '2' : id === 'unverified' ? checkout : root,
      },
    });
  });
  const results: unknown[] = [];
  const ids = ['missing', 'unverified', 'foreign', 'wrong', '../path', 'offline'];
  await runAgentTurn('检查这些运行', {
    tools: [getWorkflowRun(local, noEvidence)],
    async *stream(messages) {
      if (messages.length === 1)
        for (const id of ids)
          yield { type: 'tool', name: 'get_workflow_run', id, arguments: JSON.stringify({ run_id: id }) };
      else yield { type: 'text', text: 'ok' };
      yield { type: 'done' };
    },
    signal: new AbortController().signal,
    current: () => true,
    emit: event => {
      if (event.type === 'tool' && event.state !== 'running')
        results.push(event.state === 'done' ? event.result : event.error);
    },
  });
  assert.deepEqual(results, [[], [], [], [], [], 'failed']);
  assert.deepEqual(requests, ['missing', 'unverified', 'foreign', 'wrong', 'offline']);
});

test('sensitive run labels stay out of model history and displayed results', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ runs: [{ ...record, label: 'demo token=hiddendata' }] }),
  );
  assert.doesNotMatch(JSON.stringify(await query(local)), /hiddendata/);
});
