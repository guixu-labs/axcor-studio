import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mapSession } from '../src/executionBackend/api';
import { getSessionRuntime, isSessionRun, setRemoteBackend } from '../src/executionBackend/http';
import {
  getSessionTraceback,
  listCheckpointFiles,
  readCheckpointFile,
  replaySession,
  setSessionTracebackEnabled,
} from '../src/executionBackend/sessionTraceback';

const ref = { session_id: 'source', checkpoint_id: 'cp#1', git_ref: 'commit1' };
const checkpoint = { ...ref, status: 'ok', trigger: 'subagent_start' };
const session = { id: ref.session_id, state: 'idle', stop_reason: 'evaluator_complete', native_session_id: 'native' };
const plugins = { plugins: [{ name: 'agent_traceback', enabled: true }] };
const receipt = { ok: true, session_id: 'fork', origin_checkpoint_id: ref.checkpoint_id };

function controller(t: TestContext, overrides: Record<string, unknown> = {}) {
  const responses: Record<string, unknown> = {
    '/api/v1/plugins': plugins,
    '/api/v1/sessions/source': session,
    '/api/sessions/source/checkpoints': { checkpoints: [checkpoint] },
    '/api/sessions/source/traceback/runtime': { runtime: 'claude_cli' },
    '/api/sessions/source/traceback': receipt,
    ...overrides,
  };
  const requests: string[] = [];
  const writes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const { pathname, search } = new URL(url);
    const path = pathname + search;
    requests.push(path);
    if (options.method === 'POST') writes.push([path, options.body ? JSON.parse(String(options.body)) : null]);
    const result = responses[path];
    if (result instanceof Error) throw result;
    if (result instanceof Response) return result;
    if (result === undefined) throw Error('Unexpected request ' + path);
    return Response.json(result);
  });
  return { requests, writes, responses };
}

test('does not call plugin routes for a missing, disabled, or legacy Controller', async t => {
  const { responses, requests, writes } = controller(t, { '/api/v1/plugins': { plugins: [] } });
  assert.equal((await getSessionTraceback('source')).enabled, undefined);
  await assert.rejects(setSessionTracebackEnabled(true), /not found/);
  responses['/api/v1/plugins'] = new Response('', { status: 404 });
  assert.equal((await getSessionTraceback('source')).enabled, undefined);
  responses['/api/v1/plugins'] = { plugins: [{ name: 'agent_traceback', enabled: false }] };
  assert.deepEqual(await getSessionTraceback('source'), { enabled: false, checkpoints: [] });
  await assert.rejects(replaySession(ref, 'claude_cli'), /状态/);
  assert.ok(requests.every(path => path === '/api/v1/plugins'));
  assert.deepEqual(writes, []);
});

test('configuration is lazy and toggling checks current and returned plugin states', async t => {
  const toggle = '/api/v1/plugins/agent_traceback/toggle';
  const { responses, requests, writes } = controller(t, { [toggle]: { enabled: false } });
  assert.deepEqual(await getSessionTraceback(), { enabled: true, checkpoints: [] });
  assert.deepEqual(requests, ['/api/v1/plugins']);
  await setSessionTracebackEnabled(true);
  await setSessionTracebackEnabled(false);
  assert.deepEqual(writes, [[toggle, null]]);
  responses[toggle] = { enabled: true, error: 'still in use' };
  await assert.rejects(setSessionTracebackEnabled(false), /still in use/);
  assert.throws(() => setSessionTracebackEnabled(1 as unknown as boolean), /Invalid/);
});

test('allows preview but blocks replay for live, paused, unsupported or unseeded sessions', async t => {
  const { responses, writes } = controller(t);
  const key = '/api/v1/sessions/source';
  for (const state of ['creating', 'running', 'paused', 'waiting_retry']) {
    responses[key] = { ...session, state };
    const info = await getSessionTraceback('source');
    assert.equal(info.blocked, 'unfinished');
    assert.deepEqual(info.checkpoints, [checkpoint]);
    await assert.rejects(replaySession(ref, 'claude_cli'), /状态/);
  }
  responses[key] = { ...session, stop_reason: 'user_pause', loop_status: 'no' };
  assert.equal((await getSessionTraceback('source')).blocked, 'unfinished');
  responses[key] = { ...session, native_session_id: null };
  assert.equal((await getSessionTraceback('source')).blocked, 'noTranscript');
  responses[key] = session;
  responses['/api/sessions/source/traceback/runtime'] = { runtime: 'codex_cli' };
  assert.equal((await getSessionTraceback('source')).blocked, 'unsupported');
  await assert.rejects(replaySession(ref, 'codex_cli'), /状态/);
  assert.deepEqual(writes, []);
});

test('previews encoded snapshot paths and rejects stale or foreign checkpoints before reading or starting', async t => {
  const base = '/api/sessions/source/checkpoints/cp%231';
  const dir = 'a b';
  const path = 'a b/文件?#.txt';
  const entries = [{ path, name: '文件?#.txt', is_dir: false }];
  const file = { path, content: '<b>snapshot</b>', truncated: false };
  const { responses, requests, writes } = controller(t, {
    [base + '/files?path=a%20b']: { entries },
    [base + '/file?path=' + encodeURIComponent(path)]: file,
  });
  assert.deepEqual(await listCheckpointFiles(ref, dir), entries);
  assert.deepEqual(await readCheckpointFile(ref, path), file);
  await assert.rejects(readCheckpointFile(ref, '../local'), /Invalid/);
  await assert.rejects(readCheckpointFile(ref, '/etc/file'), /Invalid/);
  for (const change of [{ session_id: 'other' }, { git_ref: 'new' }, { git_ref: null }, { status: 'failed' }]) {
    responses['/api/sessions/source/checkpoints'] = { checkpoints: [{ ...checkpoint, ...change }] };
    await assert.rejects(readCheckpointFile(ref, path), /快照/);
    await assert.rejects(replaySession(ref, 'claude_cli'), /快照/);
  }
  assert.equal(requests.filter(path => path.startsWith(base)).length, 2);
  assert.deepEqual(writes, []);
});

test('decodes git-quoted filenames and never shows a different directory or file returned by the plugin', async t => {
  const base = '/api/sessions/source/checkpoints/cp%231';
  const name = '"\\350\\256\\241\\345\\210\\222 #1.txt"';
  const { responses } = controller(t, {
    [base + '/files']: { entries: [{ name, path: name, is_dir: false }] },
    [base + '/files?path=.config']: { entries: [{ name: 'example', path: 'config/example', is_dir: false }] },
    [base + '/file?path=.env']: { path: 'env', content: 'wrong file' },
  });
  assert.deepEqual(await listCheckpointFiles(ref, ''), [{ name: '计划 #1.txt', path: '计划 #1.txt', is_dir: false }]);
  await assert.rejects(listCheckpointFiles(ref, '.config'), /directory/);
  await assert.rejects(readCheckpointFile(ref, '.env'), /preview/);
  responses[base + '/file?path=.env'] = { error: 'file not found in checkpoint' };
  await assert.rejects(readCheckpointFile(ref, '.env'), /file not found/);
});

test('rechecks runtime and posts only the selected checkpoint, then routes the fork as a session', async t => {
  const { responses, writes } = controller(t);
  responses['/api/sessions/source/traceback/runtime'] = { runtime: 'opencode' };
  await assert.rejects(replaySession(ref, 'claude_cli'), /运行时/);
  assert.equal(await replaySession(ref, 'opencode'), 'fork');
  assert.deepEqual(writes, [['/api/sessions/source/traceback', { checkpoint_id: 'cp#1', runtime: 'opencode' }]]);
  assert.ok(isSessionRun('fork'));
  assert.equal(await getSessionRuntime('fork'), 'opencode');
  setRemoteBackend(false, undefined, true);
});

test('distinguishes backend refusals from unknown outcomes without retrying a submission', async t => {
  const { responses, writes } = controller(t);
  const route = '/api/sessions/source/traceback';
  responses[route] = { ok: false, error: 'missing transcript' };
  await assert.rejects(replaySession(ref, 'claude_cli'), /missing transcript/);
  for (const result of [
    { ok: true },
    { ...receipt, session_id: 'source' },
    { ...receipt, origin_checkpoint_id: 'wrong' },
    new Error('connection lost'),
    new Response('upstream timeout', { status: 504 }),
  ]) {
    responses[route] = result;
    await assert.rejects(replaySession(ref, 'claude_cli'), /先检查运行记录/);
  }
  assert.equal(writes.length, 6);
  assert.equal(isSessionRun('fork'), false);
});

test('does not submit replay to a new workspace after switching Controllers', async t => {
  const { writes } = controller(t);
  const replay = replaySession(ref, 'claude_cli');
  setRemoteBackend(false, undefined, true);
  await assert.rejects(replay);
  assert.deepEqual(writes, []);
});

test('maps terminal stop reasons and exposes fork metadata only for complete lineage', () => {
  for (const stop_reason of ['reviewer_complete', 'evaluator_complete', 'max_iterations'])
    assert.equal(mapSession({ ...session, stop_reason }).status, 'completed');
  assert.equal(mapSession({ ...session, stop_reason: 'user_pause' }).status, 'paused');
  assert.equal(mapSession(session).traceback, undefined);
  const birth = { origin_session_id: 'source', origin_checkpoint_id: 'cp#1' };
  const run = mapSession({
    id: 'fork',
    project_dir: '/tmp/fork',
    plugin_metadata: { agent_traceback: { birth_traceback: birth } },
  });
  assert.deepEqual(run.traceback, { origin: 'source', checkpoint: 'cp#1', directory: '/tmp/fork' });
});
