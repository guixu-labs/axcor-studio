import { setRemoteBackend } from '../src/executionBackend/http';
import { realpathSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runAgentTurn } from '../src/main/ideAgentTurn';
import { listWorkflowRuns } from '../src/main/ideAgentRuns';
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
  assert.deepEqual(JSON.parse(result.result!), [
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
    assert.equal(JSON.parse(result.result!).length, docker ? 0 : 1);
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
    JSON.parse(result.result!).map((item: { id: string }) => item.id),
    ['r11', 'r10', 'r9', 'r8', 'r7', 'r6', 'r5', 'r4', 'r3', 'r2'],
  );
});
