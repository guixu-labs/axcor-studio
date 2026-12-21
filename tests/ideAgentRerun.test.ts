import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { planNodeRun } from '../src/main/ideAgentRerun';
import { workflowStart } from '../src/main/ideAgentStart';
import { runQueries } from '../src/main/ideAgentRuns';
import { git } from '../src/workflowCheckout';
import type { AgentEvent } from '../src/shared/ideAgent';

const hash = (source: string) => createHash('sha256').update(source).digest('hex');
const graph = `workflow: check
variables: {name: demo}
nodes:
  - {id: setup, task_type: bash, command: echo setup}
  - {id: unrelated}
  - {id: a, depends_on: [setup]}
  - {id: b, depends_on: [setup]}
  - {id: verify, depends_on: [a, b]}
  - {id: publish, depends_on: [verify]}
`;
const digest = hash(graph);
const signal = new AbortController().signal;

test('keeps shared upstream nodes once, preserves YAML settings and excludes unrelated work', () => {
  const plan = planNodeRun(graph, digest, 'verify');
  assert.deepEqual(plan.scope, { target: 'verify', included: ['setup', 'a', 'b', 'verify'], excluded: 2 });
  const full = parse(graph);
  assert.deepEqual(parse(plan.yaml), {
    ...full,
    nodes: full.nodes.filter((n: { id: string }) => plan.scope.included.includes(n.id)),
  });
  assert.throws(() => planNodeRun(graph, 'wrong', 'verify'));
  assert.throws(() => planNodeRun(graph, digest, 'typo'));
  for (const extra of [
    'depends_on: [setup]',
    'depends_on: [missing]',
    'task_type: generator',
    'rollback_to: publish',
    'id: a',
  ]) {
    const bad = graph.replace('task_type: bash', extra);
    assert.throws(() => planNodeRun(bad, hash(bad), 'verify'));
  }
});

test('uses an isolated input commit within a nested workspace without moving HEAD or writing the index', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'axcor-rerun-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const root = join(repo, 'nested');
  await mkdir(root);
  await writeFile(join(root, 'a.yaml'), graph);
  await git(repo, ['init']);
  await git(repo, ['add', '.']);
  await git(repo, ['-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '-m', 'base']);
  const base = await git(repo, ['rev-parse', 'HEAD']);
  const workspace = { id: 'local', kind: 'local' as const, root };
  let submitted = 0;
  for (const decision of ['decline', 'stale', 'approve']) {
    const events: AgentEvent[] = [];
    const start = workflowStart(
      workspace,
      {
        id: '1',
        prompt: 'verify',
        workflow: 'a.yaml',
        source: graph,
        start: { dirty: false, digest, label: 'a', params: {} },
      },
      event => {
        events.push(event);
        if (event.type === 'review') {
          if (decision === 'stale') start.invalidate();
          start.decide(event.token, decision === 'approve');
          start.decide(event.token, true);
        }
      },
      async (input, revision, valid, parent) => {
        assert.equal(parent, base);
        assert.equal(await valid(), true);
        assert.match(input.label!, /verify/);
        assert.notEqual(revision, base);
        assert.equal(await git(repo, ['rev-parse', revision + '^']), base);
        const source = await git(repo, ['show', revision + ':nested/a.yaml']);
        assert.doesNotMatch(source, /publish|unrelated/);
        submitted++;
        return 'new-run';
      },
    );
    const outcome = await start.rerun.execute({ node_id: 'verify' }, signal);
    assert.ok(events[0].type === 'review' && events[0].scope?.excluded === 2);
    if (decision === 'approve') assert.match(String(outcome), /new-run/);
    else assert.equal(submitted, 0);
    assert.deepEqual(await start.tool.execute({}, signal), { state: 'failed', error: 'denied' });
  }
  assert.equal(submitted, 1);
  assert.equal(await git(repo, ['rev-parse', 'HEAD']), base);
  assert.equal(await git(repo, ['status', '--porcelain']), '');
});

test('verification requires an actual passing node and completed run in this workspace', async t => {
  const root = process.cwd();
  let status = 'running',
    node = 'passed',
    work_dir = root;
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/state')) {
      reads++;
      return Response.json({ driver: { nodes: [{ id: 'build', status: node, attempts: 2 }] } });
    }
    return Response.json({
      run: { kind: 'workflow', format: 'graph-yaml@1', run_id: 'one', status, work_dir, created_at: '2026-01-01' },
    });
  });
  const tool = runQueries({ kind: 'local', id: 'x', root }, { read: async () => undefined }, ['one']).find(
    t => t.name === 'verify_workflow_node',
  )!;
  const check = async () => {
    const value = await tool.execute({ run_id: '#1', node_id: 'build' }, signal);
    return typeof value === 'object' && 'verification' in value ? value.verification : value;
  };
  assert.equal(await check(), 'pending');
  status = 'completed';
  assert.equal(await check(), 'passed');
  node = 'skipped';
  assert.equal(await check(), 'inconclusive');
  node = 'failed';
  assert.equal(await check(), 'failed');
  work_dir += '-other';
  assert.equal(await check(), 'Run not found in workspace');
  assert.equal(reads, 4);
});
