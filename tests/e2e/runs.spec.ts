import { launchWorkbench, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const runRecord = {
  run_id: 'run-a',
  kind: 'workflow',
  format: 'markdown',
  status: 'running',
  program_ref: 'workflow.md',
  params: {},
  label: 'workflow.md',
  work_dir: '/tmp/ws',
  max_parallel: null,
  pause_reason: null,
  created_at: '2026-11-03T10:00:00+00:00',
  finished_at: null,
  reopened_at: null,
  error: null,
  member_count: 1,
  running_count: 1,
};

const sessionRecord = {
  id: 'session-a',
  name: '会话日志示例',
  state: 'idle',
  stop_reason: 'max_iterations',
  created_at_iso: '2026-11-03T10:00:00+00:00',
  model: 'fixture-model',
  provider_index: 0,
  current_iteration: 2,
  max_iterations: 2,
  elapsed_seconds: 65,
};

const assistantEvent = {
  rowid: 0,
  session_id: sessionRecord.id,
  iteration: 2,
  timestamp: '2026-11-03T10:00:01+00:00',
  event_type: 'assistant_message',
  data: {
    content: [
      { type: 'thinking', thinking: '先检查入口文件。' },
      { type: 'text', text: '已读完工作区文件。' },
    ],
  },
};

const historicalPrompt = '第一步，检查入口。\n' + '核对路径和版本。'.repeat(27) + '\n\n第二步，汇总所有检查结果。';
const echoedPrompt = '接着检查配置。'.repeat(31) + '回显结束。';
const unmatchedPreview = '未找到原文'.repeat(40);

function startFixtureBackend(): Promise<{ url: string; close: () => void }> {
  let eventCursorSeen = false;
  const interactive = {
    ...sessionRecord,
    id: 'session-interactive',
    role: 'worker',
    runtime: 'claude_cli',
    name: '人工交互会话',
    state: 'running',
    stop_reason: null as string | null,
  };
  let enabled = false;
  let pending = false;
  const replies: string[] = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/observe/data?pageSize=1') return res.end(JSON.stringify({ items: [] }));
    if (req.url === '/api/v1/sessions/session-a/transcript-source') {
      return res.end(JSON.stringify({ ok: true, source: 'claude-jsonl', sessionId: 'ses_fixture', filePath: '/a' }));
    }
    if (req.url === '/api/ingest/import-file') {
      return res.end(JSON.stringify({ imported: true, taskId: 'ses_fixture' }));
    }
    const turn = { turnId: 'turn-1', role: 'user', isSubagent: false, turnIndex: 0 };
    if (req.url?.startsWith('/api/observe/run/solo:ses_fixture/turns?')) {
      return res.end(JSON.stringify({ items: [{ ...turn, member: { taskId: 'ses_fixture' } }] }));
    }
    if (req.url === '/api/observe/turn/turn-1') {
      return res.end(JSON.stringify({ ...turn, taskId: 'ses_fixture', content: historicalPrompt }));
    }
    if (req.method === 'GET' && req.url === '/api/v1/auth/status') {
      res.end(
        JSON.stringify({
          providers: [
            { index: 1, model: 'fixture-model', runtime: 'codex_cli' },
            { index: 0, model: 'fixture-model', runtime: 'opencode' },
          ],
        }),
      );
      return;
    }
    if (req.url === '/api/v1/plugins') {
      return res.end(
        JSON.stringify({
          plugins: [
            { name: 'breather', enabled },
            { name: 'agent_traceback', enabled: true },
          ],
        }),
      );
    }
    const session = '/api/sessions/session-a';
    if (req.url === session + '/traceback/runtime') return res.end(JSON.stringify({ runtime: 'opencode' }));
    if (req.url === session + '/checkpoints') {
      const checkpoint = {
        session_id: sessionRecord.id,
        trigger: 'session_complete',
        status: 'ok',
        checkpoint_id: 'final',
        git_ref: 'abc',
        iteration: 2,
        created_at: sessionRecord.created_at_iso,
      };
      return res.end(
        JSON.stringify({
          checkpoints: [{ ...checkpoint, checkpoint_id: 'skipped', status: 'error', git_ref: null }, checkpoint],
        }),
      );
    }
    if (req.url === session + '/checkpoints/final/files') {
      return res.end(JSON.stringify({ entries: [{ name: 'large.log', path: 'large.log', is_dir: false }] }));
    }
    if (req.url === session + '/checkpoints/final/file?path=large.log') {
      return res.end(JSON.stringify({ path: 'large.log', content: '', truncated: true }));
    }
    if (req.method === 'POST' && req.url === session + '/traceback') {
      const error = 'OpenCode transcript not found in ' + '/long-directory-name'.repeat(25) + '/opencode.db';
      return res.end(JSON.stringify({ ok: false, error }));
    }
    if (req.method === 'POST' && req.url === '/api/v1/plugins/breather/toggle') {
      enabled = !enabled;
      return res.end(JSON.stringify({ enabled }));
    }
    if (req.url === '/api/v1/sessions/agent-id') {
      return res.end(
        JSON.stringify({ ...sessionRecord, id: 'agent-id', role: 'handoff_agent', name: 'abcdef12-handoff-1' }),
      );
    }
    if (req.url === '/api/v1/sessions/session-a/chain') {
      return res.end(
        JSON.stringify({
          predecessors: [],
          successors: [{ to_session_id: 'agent-id' }, { to_session_id: 'session-interactive' }],
        }),
      );
    }
    if (req.url === '/api/v1/sessions/session-interactive/chain') {
      return res.end(
        JSON.stringify({
          predecessors: [{ from_session_id: 'session-a' }, { from_session_id: 'agent-id' }],
          successors: [],
        }),
      );
    }
    if (enabled && req.url === '/api/breather/state?session_id=session-interactive') {
      return res.end(JSON.stringify({ force_pending: pending }));
    }
    if (
      enabled &&
      req.method === 'POST' &&
      ['/api/breather/handoff', '/api/breather/cancel'].includes(req.url ?? '')
    ) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (body.session_id !== interactive.id) return res.end('{}');
      if (req.url === '/api/breather/cancel') {
        pending = false;
        return res.end(JSON.stringify({ ok: true }));
      }
      pending = body.force === true;
      return res.end(JSON.stringify({ handoff_triggered: pending, context: { percentage: 35.2 } }));
    }
    if (req.method === 'GET' && req.url === '/api/v1/sessions') {
      res.end(JSON.stringify([sessionRecord, interactive]));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/sessions/session-interactive') {
      res.end(JSON.stringify(interactive));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/v1/events?session_id=session-interactive')) {
      const cursor = Number(new URL(req.url, 'http://localhost').searchParams.get('cursor'));
      const events = replies.slice(cursor).map(prompt => ({
        timestamp: new Date().toISOString(),
        event_type: 'log_manual',
        data: { prompt },
      }));
      res.end(JSON.stringify({ cursor: String(replies.length), events }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v1/sessions/session-interactive/send') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { text } = JSON.parse(Buffer.concat(chunks).toString());
      if (text === '保留未发送的回复') {
        res.statusCode = 409;
        res.end(JSON.stringify({ detail: '暂时无法发送' }));
        return;
      }
      replies.push(text);
      const resumed = interactive.state === 'idle';
      interactive.state = 'running';
      interactive.stop_reason = null;
      res.end(JSON.stringify({ ok: true, resumed }));
      return;
    }
    if (
      req.method === 'POST' &&
      (req.url === '/api/v1/sessions/session-interactive/pause' ||
        req.url === '/api/v1/sessions/session-interactive/resume')
    ) {
      const paused = req.url.endsWith('/pause');
      interactive.state = paused ? 'idle' : 'running';
      interactive.stop_reason = paused ? 'user_pause' : null;
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v1/sessions/session-interactive/stop') {
      interactive.state = 'stopped';
      interactive.stop_reason = 'user_pause';
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/sessions/session-a') {
      res.end(JSON.stringify({ ...sessionRecord, native_session_id: 'ses_fixture' }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/v1/events?session_id=session-a')) {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const cursor = params.get('cursor');
      const events =
        cursor === null
          ? [
              {
                ...assistantEvent,
                event_type: 'log_query',
                iteration: 1,
                data: { prompt: historicalPrompt.slice(0, 200), iteration: 1 },
              },
              {
                ...assistantEvent,
                event_type: 'log_query',
                data: { prompt: echoedPrompt.slice(0, 200), iteration: 2 },
              },
              {
                ...assistantEvent,
                event_type: 'user_message',
                data: { content: [{ type: 'text', text: echoedPrompt }] },
              },
              { ...assistantEvent, event_type: 'log_query', data: { prompt: '检查依赖' } },
              { ...assistantEvent, event_type: 'user_message', data: { content: '检查依赖' } },
              { ...assistantEvent, event_type: 'log_query', data: { prompt: unmatchedPreview, iteration: 3 } },
              assistantEvent,
              { ...assistantEvent, data: { content: [{ type: 'thinking', thinking: '下一步检查配置。' }] } },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: { subtype: 'thinking_tokens', estimated_tokens_delta: 1 },
              },
              { ...assistantEvent, event_type: 'session_activated', data: { state: 'running' } },
              { ...assistantEvent, event_type: 'iteration_start', data: { iteration: 2 } },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: { subtype: 'commands_changed', commands: ['fixture-command'] },
              },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: { subtype: 'task_notification', summary: '后台任务完成', status: 'completed' },
              },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: { subtype: 'task_summary', detail: '已检查任务。' },
              },
              {
                ...assistantEvent,
                event_type: 'tool_use',
                data: { name: 'Read', id: 'tool-a', input: { file_path: 'workflow.md' } },
              },
              {
                ...assistantEvent,
                event_type: 'tool_call',
                data: { name: 'Read', arg: 'workflow.md', tool_use_id: 'tool-a' },
              },
              {
                ...assistantEvent,
                event_type: 'user_message',
                data: {
                  content: [
                    { type: 'text', text: '继续检查。' },
                    { type: 'tool_result', tool_use_id: 'tool-a', content: '内嵌工具结果' },
                  ],
                },
              },
              {
                ...assistantEvent,
                event_type: 'tool_result',
                data: { tool_use_id: 'tool-a', content: '读取到工作流定义。' },
              },
              {
                ...assistantEvent,
                event_type: 'tool_result',
                data: { tool_use_id: 'unmatched-tool', content: '未关联的工具结果。' },
              },
              {
                ...assistantEvent,
                event_type: 'tool_call',
                data: { name: 'WebSearch', arg: JSON.stringify({ query: '检查示例'.repeat(40) }), is_error: true },
              },
              { ...assistantEvent, event_type: 'tool_call', data: { name: 'Glob', arg: '*.md' } },
              { ...assistantEvent, event_type: 'tool_call', data: { name: 'Agent', arg: '检查工作区' } },
              {
                ...assistantEvent,
                event_type: 'subagent_start',
                data: { agent_id: 'agent-a', agent_type: 'Explore' },
              },
              {
                ...assistantEvent,
                event_type: 'subagent_progress',
                data: { agent_id: 'agent-a', messages: [{ type: 'text', text: '正在检查工作区。' }] },
              },
              {
                ...assistantEvent,
                event_type: 'subagent_stop',
                data: { agent_id: 'agent-a', content: '检查完成。' },
              },
              {
                ...assistantEvent,
                event_type: 'subagent_start',
                data: { agent_id: 'nested-agent', agent_type: 'Verifier', parent_agent_id: 'agent-a' },
              },
              {
                ...assistantEvent,
                event_type: 'tool_use',
                data: {
                  id: 'call-beijing',
                  name: 'Agent',
                  input: { description: '查询北京天气', prompt: '查明天的气温', subagent_type: 'general-purpose' },
                },
              },
              { ...assistantEvent, event_type: 'tool_call', data: { tool_use_id: 'call-beijing', name: 'Agent' } },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: {
                  subtype: 'task_started',
                  task_type: 'local_agent',
                  task_id: 'task-beijing',
                  tool_use_id: 'call-beijing',
                },
              },
              {
                ...assistantEvent,
                event_type: 'user_message',
                data: { content: [{ type: 'text', text: '查明天的气温' }] },
              },
              { ...assistantEvent, event_type: 'log_manual', data: { text: '查明天的气温' } },
              {
                ...assistantEvent,
                event_type: 'user_message',
                data: { parent_tool_use_id: 'call-beijing', content: '补充天气信息' },
              },
              {
                ...assistantEvent,
                event_type: 'tool_call',
                data: { tool_use_id: 'call-shanghai', name: 'Agent', arg: '{"description":"查询上海天气"}' },
              },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: {
                  subtype: 'task_started',
                  task_type: 'local_agent',
                  task_id: 'task-shanghai',
                  tool_use_id: 'call-shanghai',
                },
              },
              {
                ...assistantEvent,
                event_type: 'subagent_start',
                data: { agent_id: 'task-shanghai', agent_type: 'general-purpose' },
              },
              {
                ...assistantEvent,
                event_type: 'notification',
                data: {
                  subtype: 'task_started',
                  task_type: 'local_bash',
                  task_id: 'background-shell',
                  description: '后台命令',
                },
              },
              {
                ...assistantEvent,
                event_type: 'step_finish',
                data: { modelUsage: { 'fixture-model': { contextWindow: 200000 } } },
              },
              ...Array.from({ length: 90 }, (_, index) => ({
                ...assistantEvent,
                event_type: 'process_output',
                data: { line: `工作区检查输出 ${index + 1}` },
              })),
            ]
          : cursor === '1'
            ? [
                assistantEvent,
                {
                  ...assistantEvent,
                  timestamp: '2026-11-03T10:00:02+00:00',
                  event_type: 'context_usage',
                  data: {
                    context_usage: {
                      input_tokens: 1200,
                      output_tokens: 60,
                      cache_read_input_tokens: 800,
                      cache_creation_input_tokens: 40,
                    },
                  },
                },
                {
                  ...assistantEvent,
                  timestamp: '2026-11-03T10:00:02+00:00',
                  event_type: 'notification',
                  data: {
                    subtype: 'task_notification',
                    task_id: 'task-beijing',
                    tool_use_id: 'call-beijing',
                    status: 'completed',
                  },
                },
              ]
            : [];
      res.end(JSON.stringify({ cursor: cursor === null ? '1' : '2', events }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/runs') {
      res.end(
        JSON.stringify({
          runs: [
            runRecord,
            ...[1, 2].map(n => ({
              ...runRecord,
              run_id: 'old-' + n,
              label: 'older-' + n,
              created_at: '2026-11-01T10:00:00+00:00',
              status: 'completed',
            })),
          ],
        }),
      );
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/runs/run-a') {
      res.end(JSON.stringify({ run: runRecord, sessions: [] }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/v1/runs/run-a/events')) {
      const events = eventCursorSeen
        ? []
        : [
            {
              id: 1,
              run_id: 'run-a',
              session_id: null,
              iteration: null,
              timestamp: '2026-11-03T10:00:01+00:00',
              event_type: 'session_state_changed',
              data: JSON.stringify({ state: 'running' }),
              source: 'run_events',
            },
            {
              id: 1,
              run_id: 'run-a',
              session_id: null,
              iteration: null,
              timestamp: '2026-11-03T10:00:02+00:00',
              event_type: 'process_output',
              data: JSON.stringify({ line: 'workflow output line' }),
              source: 'events',
            },
          ];
      eventCursorSeen = true;
      res.end(JSON.stringify({ events, next_cursor: 'cursor-1', limit: 200 }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ detail: `unexpected ${req.method} ${req.url}` }));
  });
  server.listen(0, '127.0.0.1');
  return new Promise(resolve => {
    server.once('listening', () => {
      const address = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${address.port}`, close: () => server.close() });
    });
  });
}

test.describe('execution runs', () => {
  let app: ElectronApplication;
  let window: Page;
  let fixture: { url: string; close: () => void };

  test.beforeEach(async () => {
    fixture = await startFixtureBackend();
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      executionUrl: fixture.url,
      insightPort: Number(new URL(fixture.url).port),
    });
    window = await workbenchPage(app);
    window.on('console', message => console.log(`[renderer:${message.type()}] ${message.text()}`));
    window.on('pageerror', error => console.error(`[renderer:error] ${error.message}`));
    await window.waitForLoadState('domcontentloaded');
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
    await window.evaluate(() => localStorage.clear());
    await window.reload();
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
  });

  test.afterEach(async () => {
    if (app) await app.close();
    fixture.close();
  });

  test('keeps four recent runs accessible from compact navigation without reordering on open', async () => {
    const entries = window.locator('.runs-panel').getByRole('option');
    await expect(entries).toHaveCount(4);
    await window.emulateMedia({ reducedMotion: 'no-preference' });
    const spinner = entries.filter({ hasText: 'workflow.md' }).locator('svg');
    await expect(spinner).toHaveCSS('animation-iteration-count', 'infinite');
    const transform = () => spinner.evaluate(icon => getComputedStyle(icon).transform);
    const initialTransform = await transform();
    await expect.poll(transform).not.toBe(initialTransform);
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await expect(spinner).toHaveCSS('animation-name', 'none');
    await window.emulateMedia({ reducedMotion: 'no-preference' });
    const order = await entries.allTextContents();
    await window.getByRole('button', { name: '运行记录', exact: true }).click();
    await expect(window.locator('.history-entry')).toHaveCount(5);
    await expect(entries).toHaveCount(4);
    const rail = window.locator('.navigation-rail');
    const label = rail.getByRole('button', { name: '文件', exact: true }).locator('span');
    const toggle = rail.getByRole('button', { name: '切换侧边栏' });
    const search = window.getByLabel('搜索运行');
    await search.hover();
    await search.fill('workflow.md');
    await expect(toggle).toHaveCSS('opacity', '1');
    await window.locator('.history-entry').click();
    await expect(window.locator('.run-detail')).toContainText('run-a');
    await window.getByRole('button', { name: /返回运行记录/ }).click();
    await expect(window.getByLabel('搜索运行')).toHaveValue('workflow.md');
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(entries).toHaveCount(4);
    await window.getByRole('button', { name: '文件', exact: true }).click();
    for (const name of ['版本', '实验', '首页', '文件']) {
      await expect(label).toBeVisible();
      await rail.getByRole('button', { name, exact: true }).click();
    }
    await expect(label).toBeVisible();
    await toggle.click();
    for (const name of ['首页', '工作流', '版本', '实验', '文件']) {
      await rail.getByRole('button', { name, exact: true }).click();
      await expect(label).toBeHidden();
    }
    const recent = window.getByRole('button', { name: '最近运行', exact: true });
    await recent.click();
    await expect(entries).toHaveText(order);
    await window.getByRole('option', { name: /workflow\.md/ }).click();
    await expect(window.locator('.run-detail')).toContainText('run-a');
    await expect(entries).toHaveCount(0);
    await recent.click();
    await expect(entries).toHaveText(order);
    await window.keyboard.press('Escape');
    await expect(entries).toHaveCount(0);
    await window.getByRole('button', { name: '版本', exact: true }).click();
    await expect(window.locator('.run-detail')).toBeHidden();
    await recent.click();
    await window.getByRole('option', { name: /workflow\.md/ }).click();
    await expect(window.locator('.run-detail')).toBeVisible();
    await toggle.click();
    await expect(label).toBeVisible();
    await rail.getByRole('button', { name: '首页', exact: true }).click();
    await expect(entries).toHaveText(order);
  });

  test('lists runs and streams events for the selected run', async () => {
    await expect(window.getByRole('heading', { name: '最近运行', exact: true })).toBeVisible();
    const entry = window.getByRole('option', { name: /workflow\.md/ });
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(window.locator('.run-detail')).toContainText('run-a');
    await expect(window.getByRole('log')).toContainText('workflow output line');
    await expect(window.getByRole('log')).not.toContainText('session_state_changed');
    await expect(window.getByText('运行产物', { exact: true })).toHaveCount(0);
    await expect(window.locator('.run-overview')).toContainText('成员会话');
    await expect(window.locator('.run-detail-title .status-badge')).toHaveText('运行中');
    await expect(window.getByLabel('人工回复')).toHaveCount(0);
    const elapsed = window.locator('.run-detail-title .run-elapsed');
    await expect(elapsed).toHaveAttribute('datetime', /^PT\d+S$/);
    const initial = Number((await elapsed.getAttribute('datetime'))?.slice(2, -1));
    await expect(elapsed).toHaveAttribute('datetime', `PT${initial + 1}S`);
    await expect(elapsed).toHaveAttribute('datetime', `PT${initial + 2}S`);

    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '常规' }).click();
    await window.getByLabel('语言').click();
    await window.getByRole('option', { name: 'English' }).click();
    await window.locator('.modal-close').click();
    await expect(window.locator('.run-detail-title .status-badge')).toHaveText('Running');
  });

  test('shows session output and measured context usage in separate panes', async () => {
    await window.getByRole('option', { name: /会话日志示例/ }).click();
    const log = window.getByRole('log', { name: '运行日志' });
    const overview = window.locator('.run-overview');
    await expect(log.locator('.session-user').filter({ hasText: '检查入口' })).toHaveCount(1);
    await expect(log.locator('.session-user > div').first()).toHaveText(historicalPrompt);
    await expect(log.locator('.session-user > div').filter({ hasText: '接着检查配置' })).toHaveText([echoedPrompt]);
    await expect(log.locator('.session-user > div').filter({ hasText: '检查依赖' })).toHaveCount(1);
    const preview = log.locator('.session-user').filter({ hasText: '可能仅显示前 200 个字符' });
    await expect(preview.locator('div')).toHaveText([unmatchedPreview]);
    const assistant = log.locator('.session-answer').filter({ hasText: '已读完工作区文件。' });
    for (const icon of [assistant.locator('.pv-icon'), overview.locator('.session-members .pv-icon')]) {
      await expect(icon).toHaveAttribute('data-runtime', 'opencode');
      expect(await icon.evaluate(el => getComputedStyle(el, '::before').maskImage)).not.toBe('none');
    }
    await expect(assistant.locator('.agent-markdown')).toBeVisible();
    await expect(assistant.locator('summary')).toHaveText('思考');
    await expect(assistant.locator('.event-thinking')).toBeHidden();
    await assistant.locator('summary').click();
    await expect(assistant.locator('.event-thinking')).toBeVisible();
    await expect(assistant.locator('.event-thinking')).toContainText('先检查入口文件。');
    await assistant.locator('summary').press('Enter');
    await expect(assistant.locator('.event-thinking')).toBeHidden();
    const thinking = log
      .locator(':scope > .session-activity')
      .filter({ has: window.locator('.event-preview', { hasText: /^思考$/ }) });
    await expect(thinking.locator('summary')).toHaveText('思考');
    await expect(thinking.getByText('下一步检查配置。')).toBeHidden();
    await thinking.locator('summary').click();
    await expect(thinking.getByText('下一步检查配置。')).toBeVisible();
    const tool = log
      .locator('.session-activity')
      .filter({ has: window.locator('.event-preview', { hasText: /^Read$/ }) });
    await expect(tool).toHaveCount(1);
    await expect(tool.locator('summary code')).toHaveText('workflow.md');
    await expect(tool.locator('.event-state')).toHaveAttribute('aria-label', '已返回');
    await expect(tool.locator('.event-content')).toBeHidden();
    await tool.locator('summary').click();
    await expect(tool.locator('.event-block')).toHaveText([/参数.*workflow\.md/s, /结果.*读取到工作流定义。/s]);
    await tool.locator('summary').click();
    await expect(tool.locator('.event-content')).toBeHidden();
    const failedTool = log
      .locator('.session-activity')
      .filter({ has: window.locator('.event-preview', { hasText: /^WebSearch$/ }) });
    await expect(failedTool.locator('.event-state')).toHaveAttribute('aria-label', '失败');
    await expect(failedTool.getByText(/检查示例/)).toBeHidden();
    const gap = await failedTool.evaluate(node => {
      const preview = node.querySelector('.event-preview')!;
      const status = node.querySelector('.event-state')!;
      return status.getBoundingClientRect().left - preview.getBoundingClientRect().right;
    });
    expect(gap).toBeGreaterThanOrEqual(8);
    await failedTool.locator('summary').click();
    await expect(failedTool.getByText(/检查示例/)).toBeVisible();
    const dispatch = log
      .locator('.session-activity')
      .filter({ has: window.locator('.event-content', { hasText: '查询北京天气' }) });
    await expect(dispatch.locator('.event-kind')).toHaveText('子代理调用');
    await expect(dispatch.locator('summary')).toContainText('Agent');
    await expect(dispatch.locator('.event-content')).toBeHidden();
    const glob = log
      .locator('.session-activity')
      .filter({ has: window.locator('.event-preview', { hasText: /^Glob$/ }) });
    await expect(glob.locator('summary code')).toHaveText('*.md');
    await expect(glob.locator('.event-content')).toBeHidden();
    await glob.locator('summary').click();
    await expect(glob.locator('.event-content').getByText('*.md', { exact: true })).toBeVisible();
    const result = log
      .locator('.session-activity')
      .filter({ has: window.locator('.event-preview', { hasText: /^结果$/ }) });
    await expect(result.getByText('未关联的工具结果。')).toBeHidden();
    await result.locator('summary').click();
    await expect(result.getByText('未关联的工具结果。')).toBeVisible();
    await expect(log.locator('.session-user').filter({ hasText: '继续检查。' })).toBeVisible();
    await expect(log.getByText('已检查任务。', { exact: true })).toBeVisible();
    await expect(log).toContainText('后台任务完成');
    await expect(log).not.toContainText(
      /thinking_tokens|session_activated|session_state_changed|iteration_start|context_usage|commands_changed|内嵌工具结果/,
    );
    await expect(window.locator('.run-detail-title .status-badge')).toHaveText('已完成');
    await expect(window.locator('.run-detail-title .run-elapsed')).toHaveText('00:01:05');
    await expect(overview).toContainText('fixture-model');
    await expect(overview).toContainText('2 / 2');
    await expect(overview).toContainText('2,100 / 200,000 tokens');
    await expect(overview.locator('.run-context-percent')).toHaveText('1.1%');
    await expect(overview.locator('.run-context-legend')).toContainText('剩余用量');
    await expect(log.locator('.session-user').filter({ hasText: '查明天的气温' })).toHaveCount(1);
    await expect(log.locator('.session-activity').filter({ hasText: '查明天的气温' })).toHaveCount(1);
    await expect(log.locator('summary').filter({ hasText: '补充天气信息' })).toContainText('子代理输入');
    await expect(log).toContainText('子代理调用');
    await expect(log).toContainText('子代理启动');
    await expect(log).toContainText('正在检查工作区。');
    await expect(log).toContainText('检查完成。');
    const topology = overview.getByRole('region', { name: '子代理 4' });
    const context = overview.locator('.run-context');
    for (const section of [context, topology]) {
      await expect(section).toHaveCSS('border-top-width', '1px');
      await expect(section).toHaveCSS('border-left-width', '0px');
    }
    expect((await context.boundingBox())!.y).toBeLessThan((await topology.boundingBox())!.y);
    await expect(overview.getByText('主代理', { exact: true })).toHaveCount(1);
    await expect(topology.locator('.run-agent-tree > ul > li')).toHaveCount(3);
    const explore = topology.locator('.run-agent-tree > ul > li').filter({ hasText: 'Explore' });
    await expect(explore.locator('ul')).toContainText('Verifier');
    await expect(topology.locator('.run-agent-node', { hasText: '查询北京天气' })).toContainText('已完成');
    const shanghai = topology.locator('.run-agent-node', { hasText: '查询上海天气' });
    await expect(shanghai).toHaveCount(1);
    await expect(shanghai).toContainText('运行中');
    await expect(topology).not.toContainText('后台命令');
    await expect(assistant).toHaveCount(1);
    const logBounds = await log.boundingBox();
    const overviewBounds = await overview.boundingBox();
    expect(logBounds!.x + logBounds!.width).toBeLessThan(overviewBounds!.x);
    await log.evaluate(node => {
      node.scrollTop = 0;
    });
    await log.hover();
    await window.mouse.wheel(0, 450);
    await expect.poll(() => log.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    expect((await overview.boundingBox())?.y).toBe(overviewBounds!.y);

    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '外观', exact: true }).click();
    await window.getByLabel('主题', { exact: true }).click();
    await window.getByRole('option', { name: 'GitHub Light' }).click();
    await window.locator('.modal-close').click();
    await expect(overview).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    const track = await context.locator('.run-context-bar').evaluate(node => getComputedStyle(node).backgroundColor);
    expect(track).not.toBe('rgb(255, 255, 255)');
    await expect(context.locator('.run-context-free')).toHaveCSS('background-color', track);
  });

  test('Agent Traceback handles unavailable checkpoints and recovers after a replay error', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await window.getByRole('option', { name: /会话日志示例/ }).click();
    await window.getByRole('button', { name: '会话回滚' }).click();
    const panel = window.getByRole('dialog', { name: '会话回滚' });
    const submit = panel.getByRole('button', { name: '确认回滚并启动新会话' });
    await panel.getByRole('combobox').selectOption('skipped');
    await expect(panel).toContainText('没有可用的文件快照');
    await expect(submit).toBeDisabled();
    await panel.getByRole('combobox').selectOption('final');
    await panel.getByRole('button', { name: 'large.log' }).click();
    await expect(panel.locator('pre')).toHaveText('文件过大，无法预览');
    await expect(panel).toContainText('OpenCode');
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await submit.click();
    const error = window.getByRole('dialog', { name: '操作失败' });
    await expect(error).toHaveAccessibleDescription(/OpenCode transcript not found.*opencode.db/);
    await error.getByRole('button', { name: '关闭' }).click();
    await expect(submit).toBeEnabled();
    await panel.getByRole('button', { name: '关闭' }).click();
    await expect(panel).toBeHidden();
    await window.getByRole('button', { name: '会话回滚' }).click();
    await expect(panel.getByRole('combobox')).toHaveValue('final');
    await window.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });

  test('manages Breather, requests and cancels handoff, and navigates by session role', async () => {
    await window.getByRole('option', { name: /人工交互会话/ }).click();
    const panel = window.locator('.session-handoff');
    await expect(panel).toHaveCount(0);
    await window.locator('.handoff-summary').click();
    await expect(panel).toContainText('交接会话');
    await expect(panel).not.toContainText(/agent-id|session-a|abcdef12|人工交互会话|前序|后序/);
    const settings = window.locator('.settings-modal');
    await panel.getByText('管理 Breather').click();
    await settings.getByText('启用 Breather').click();
    await expect(settings.getByText('禁用 Breather')).toBeVisible();
    await settings.locator('.modal-close').click();
    await panel.getByText('按阈值交接').click();
    const error = window.getByRole('dialog', { name: '操作失败' });
    await expect(error).toHaveAccessibleDescription(/35\.2%，未超过交接阈值/);
    await error.getByRole('button', { name: '关闭' }).click();
    await panel.getByText(/强制交接/).click();
    await expect(panel.getByText('等待交接')).toBeVisible();
    await panel.getByText('取消待处理交接').click();
    await expect(panel.getByText('按阈值交接')).toBeVisible();
    const nativeWindow = await app.browserWindow(window);
    await nativeWindow.evaluate(current => current.setSize(1024, 640));
    await expect(panel.getByText('交接会话')).toBeInViewport();
    await window.screenshot({ path: test.info().outputPath('handoff-panel.png'), scale: 'css' });
    await panel.getByText('管理 Breather').click();
    await settings.getByText('禁用 Breather').click();
    await expect(settings.getByText('启用 Breather')).toBeVisible();
    await settings.locator('.modal-close').click();
    await panel.getByText('原会话 · 会话日志示例').click();
    await expect(window.locator('.run-detail:visible .run-detail-title')).toContainText('会话日志示例');
    const detail = window.locator('.run-detail:visible');
    await detail.getByRole('button', { name: '会话交接', exact: true }).click();
    await expect(detail.locator('.session-handoff li button')).toHaveText(['交接会话', '后续会话']);
    await expect(detail.locator('.handoff-notice button')).toHaveText('后续会话');
    await expect(detail.locator('.session-answer').first()).toBeVisible();
    await window.screenshot({ path: test.info().outputPath('handoff-history.png'), scale: 'css' });
    await detail.locator('.handoff-notice button').click();
    await expect(window.locator('.run-detail:visible .run-detail-title')).toContainText('人工交互会话');
  });

  test('controls a session from the reply bar and confirms before stopping', async () => {
    await window.getByRole('option', { name: /人工交互会话/ }).click();
    const detail = window.locator('.run-detail');
    await expect(detail.locator('.session-members .pv-icon')).toHaveAttribute('data-runtime', 'claude_cli');
    const pause = detail.getByRole('button', { name: '暂停', exact: true });
    const resume = detail.getByRole('button', { name: '继续', exact: true });
    const status = detail.locator('.run-detail-title .status-badge');
    const reply = detail.getByRole('textbox', { name: '人工回复' });
    const send = detail.getByRole('button', { name: '发送', exact: true });
    const stop = detail.locator('.run-actions').getByRole('button', { name: '停止', exact: true });
    await expect(detail.locator('.session-reply-actions button')).toHaveText(['暂停', '发送']);
    await expect(reply).toHaveAttribute('rows', '2');
    await expect(send).toHaveCSS('height', '34px');
    await expect(reply).toHaveCSS('font-size', '15px');
    await expect(send).toHaveCSS('font-size', '13px');
    await expect(send).toBeDisabled();
    await expect(send).toHaveCSS('cursor', 'not-allowed');
    await expect(send).toHaveCSS('box-shadow', 'none');
    const disabledBackground = await send.evaluate(button => getComputedStyle(button).backgroundColor);
    await expect(pause).toBeEnabled();
    await expect(stop).toBeEnabled();
    await expect(stop).not.toHaveCSS(
      'background-color',
      await pause.evaluate(button => getComputedStyle(button).backgroundColor),
    );
    await pause.click();
    await expect(status).toHaveText('已暂停');
    await resume.click();
    await expect(status).toHaveText('运行中');
    await reply.fill('保留未发送的回复');
    await expect(send).toBeEnabled();
    await expect(send).not.toHaveCSS('background-color', disabledBackground);
    await send.click();
    const error = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(error).toHaveAccessibleDescription(/暂时无法发送/);
    await error.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(reply).toHaveValue('保留未发送的回复');
    await pause.click();
    await expect(status).toHaveText('已暂停');
    await reply.fill('请按这个方向继续。');
    await reply.press('End');
    await reply.press('Shift+Enter');
    await expect(reply).toHaveValue('请按这个方向继续。\n');
    await expect(status).toHaveText('已暂停');
    await expect(detail.getByRole('log')).not.toContainText('请按这个方向继续。');
    await reply.press('Enter');
    await expect(reply).toHaveValue('');
    await expect(detail.getByRole('log')).toContainText('请按这个方向继续。');
    await expect(status).toHaveText('运行中');
    await stop.click();
    const dialog = detail.getByRole('dialog', { name: '停止会话？' });
    await expect(dialog).toContainText('停止后，无法再向此会话发送回复。');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(status).toHaveText('运行中');
    await stop.click();
    await dialog.getByRole('button', { name: '停止', exact: true }).click();
    await expect(status).toHaveText('已停止');
    await expect(reply).toHaveCount(0);
    await expect(detail.getByRole('log')).toContainText('请按这个方向继续。');
  });

  test('keeps the workspace chosen at startup fixed inside the workbench', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    const explorer = window.getByRole('complementary', { name: '工作区', exact: true });
    await expect(explorer.locator('.explorer-workspace-path')).toContainText('axcor-e2e-workspace-');
    await expect(explorer.getByRole('button', { name: /打开.*工作区/ })).toHaveCount(0);
    const path = await explorer.locator('.explorer-workspace-path').innerText();
    await expect(window.locator('.status-live')).toHaveText('本地 · ' + path);
  });

  test('ignores auto-saved Graph mode and remembers an explicit choice', async () => {
    await window.evaluate(() => localStorage.setItem('workbench.runtime', JSON.stringify('workflow')));
    const config = window.getByRole('button', { name: '运行配置', exact: true });
    const graph = window.getByRole('tab', { name: '图模式', exact: true });
    await window.reload();
    await config.click();
    await expect(window.getByRole('tab', { name: '会话', exact: true })).toHaveAttribute('aria-selected', 'true');
    await graph.click();
    await window.reload();
    await config.click();
    await expect(graph).toHaveAttribute('aria-selected', 'true');
  });

  test('restores session mode from legacy settings', async () => {
    await window.evaluate(() => {
      localStorage.setItem('workbench.runtime', JSON.stringify('opsbot-session'));
    });
    await window.reload();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(window.getByRole('tab', { name: '会话', exact: true })).toHaveAttribute('aria-selected', 'true');
  });
});
