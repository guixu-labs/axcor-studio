import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readInitialUserMessage } from '../src/observability/insightService';
import { submittedSessionPrompt, rememberRun } from '../src/renderer/workbench/replay';
import type { Run } from '../src/shared/protocol';
import { isQueryPreview } from '../src/shared/run';

const preview = '📁'.repeat(200);
const content = preview + '\n\n最后一段';

test('matches the Controller preview length in Unicode code points', () => {
  assert.ok(isQueryPreview(preview));
  assert.ok(!isQueryPreview('📁'.repeat(100)));
  assert.ok(!isQueryPreview('中'.repeat(199)));
  assert.ok(!isQueryPreview(content));
});

test('uses only the submitted prompt for the same workspace, session and creation time', () => {
  const run: Run = {
    id: 'session',
    workflowId: 'example',
    runtimeId: 'session',
    createdAt: '2026-12-31T01:00:00Z',
    updatedAt: '2026-12-31T01:00:01Z',
    status: 'running',
  };
  rememberRun(run, { workspaceId: 'ws', workflowId: 'example', runtime: 'session', prompt: content + '\n' });
  assert.equal(submittedSessionPrompt('ws', run), content);
  assert.equal(submittedSessionPrompt('other', run), undefined);
  assert.equal(submittedSessionPrompt('ws', { ...run, id: 'different' }), undefined);
  assert.equal(submittedSessionPrompt('ws', { ...run, createdAt: run.updatedAt }), undefined);
});

test('only restores matching main-user text from the requested Insight session and turn', async t => {
  const taskId = 'native-id';
  const first = { turnId: 'turn-1', role: 'user', isSubagent: false, member: { taskId } };
  const detail = { ...first, taskId, content };
  let result = detail;
  const calls = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/api/observe/run/solo:native-id/turns') {
      assert.equal(url.searchParams.get('member'), taskId);
      return Response.json({ items: [first] });
    }
    assert.equal(url.pathname, '/api/observe/turn/turn-1');
    return Response.json(result);
  });
  const read = () => readInitialUserMessage('http://localhost', taskId, preview, new AbortController().signal);
  assert.equal(await read(), content);
  for (const mismatch of [
    { taskId: 'other' },
    { turnId: 'other' },
    { role: 'assistant' },
    { isSubagent: true },
    { content: '不同的前缀' + content },
  ]) {
    result = { ...detail, ...mismatch };
    assert.equal(await read(), undefined);
  }
  first.member.taskId = 'different-session';
  const before = calls.mock.callCount();
  assert.equal(await read(), undefined);
  assert.equal(calls.mock.callCount(), before + 1);
});
