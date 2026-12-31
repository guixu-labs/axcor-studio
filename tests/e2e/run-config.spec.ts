import { confirmRun, launchWorkbench, silentMode, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Locator, type Page } from 'playwright';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const invalidWorkflowError = `工作流文件缺少节点定义：packages/${'generated-workflow-definitions-'.repeat(6)}.yaml`;

async function fillWorkflowFile(input: Locator) {
  // On macOS a matching datalist suggestion can crash Electron when its window is hidden.
  // Reconnect the list only after focus leaves the field so it won't open a native popup.
  const listId = process.platform === 'darwin' && silentMode() ? await input.getAttribute('list') : null;
  if (listId) await input.evaluate(field => field.removeAttribute('list'));
  try {
    await input.fill('workflow.yaml');
    if (listId) await input.blur();
  } finally {
    if (listId) await input.evaluate((field, id) => field.setAttribute('list', id), listId);
  }
}

test.describe('run configuration', () => {
  let app: ElectronApplication;
  let window: Page;
  let workspaceDir: string;
  let executionBackendUrl: string;
  let backendServer: http.Server;
  let capturedBodies: Record<string, unknown>[] = [];
  let graphPassed = false;
  let reviewerAvailable = true;
  let lockSnapshot = false;
  let checkUpdated = false;
  let postedLabel = 'workflow.yaml';
  let postedSessionPrompt = 'session-prompt';
  let sessionState: 'running' | 'idle' | 'stopped';
  let sessionReplies: string[];
  let sessionStops: number;
  let fullCommit: string;
  let originalBranch: string;
  let uploadedSession: string | undefined;
  let lakeReadDenied: boolean;
  let lakeImports: number;

  test.beforeAll(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-run-params-'));
    await fs.writeFile(
      path.join(workspaceDir, 'workflow.yaml'),
      [
        'workflow: run-smoke',
        'nodes:',
        '  - id: smoke',
        '    task_type: bash',
        '    command: echo run-ok',
        '    depends_on: []',
        '',
      ].join('\n'),
    );
    await fs.writeFile(path.join(workspaceDir, 'invalid.yml'), 'nodes: []\n');
    await fs.writeFile(path.join(workspaceDir, 'notes.md'), '# Not a workflow\n');
    await fs.writeFile(path.join(workspaceDir, '.gitignore'), 'standalone.log\n');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    await fs.mkdir(path.join(workspaceDir, 'historical'));
    await fs.writeFile(path.join(workspaceDir, 'historical/流程.yaml'), 'workflow: historical-release\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'first commit');
    fullCommit = git('rev-parse', 'HEAD');
    originalBranch = git('symbolic-ref', '--short', 'HEAD');
    git('tag', 'release-v1');
    git('rm', '--', 'historical/流程.yaml');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-qm',
      'remove historical entry',
    );
    backendServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      let raw = '';
      req.on('data', chunk => {
        raw += chunk;
      });
      req.on('end', async () => {
        let body: Record<string, unknown> = {};
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          /* keep empty */
        }
        const fixtureReply = (value: unknown) => res.end(JSON.stringify(value));
        if (req.url === '/api/v1/runs/run-params-1/driver/op') {
          fixtureReply({ operation_id: 'op', phase: 'failed', error: 'Checkpoint no longer available' });
          return;
        }
        if (req.url === '/api/observe/data?pageSize=1') {
          fixtureReply({ items: [] });
          return;
        }
        if (req.url === '/api/observe/run/old-b') {
          res.statusCode = 403;
          fixtureReply({});
          return;
        }
        if (req.url === '/api/settings/lake-config') {
          fixtureReply({ configured: true, address: 'https://lake.example.test/context', branch: 'main' });
          return;
        }
        if (req.url === '/api/v1/sessions/sess-exec/transcript-source') {
          fixtureReply({
            ok: true,
            source: 'claude-jsonl',
            sessionId: 'portable-session',
            filePath: '/author-only/run.jsonl',
          });
          return;
        }
        if (req.url === '/api/ingest/import-file') {
          fixtureReply({ imported: true, taskId: body.sessionId, framework: 'claude-code' });
          return;
        }
        if (req.url === '/api/ingest/lake') {
          if (body.action === 'upload') {
            uploadedSession = String(body.taskId);
            fixtureReply({ sid: uploadedSession, folder: uploadedSession + '.native/' });
            return;
          }
          if (body.action === 'test') {
            fixtureReply(
              lakeReadDenied ? { success: false, message: 'fatal: Authentication failed' } : { success: true },
            );
            return;
          }
          if (body.action === 'list') {
            fixtureReply({ sessions: uploadedSession ? [{ sid: uploadedSession, recording: 'native' }] : [] });
            return;
          }
          if (body.action === 'import') {
            lakeImports += 1;
            fixtureReply({
              result: { query: 'Fixture prompt' },
              insightUrl: '/run/solo:' + uploadedSession + '?framework=claude-code',
            });
            return;
          }
        }
        if (req.url === '/run/solo:portable-session?framework=claude-code') {
          res.setHeader('Content-Type', 'text/html');
          res.end('<h1>Shared Insight fixture</h1>');
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/runs') {
          capturedBodies.push(body);
          if (body['program_path'] === path.join(workspaceDir, 'invalid.yml')) {
            res.statusCode = 422;
            res.end(JSON.stringify({ detail: invalidWorkflowError }));
            return;
          }
          if (typeof body['label'] === 'string') postedLabel = body['label'];
          const isolated = String(body.work_dir).includes('/axcor-run-evidence/');
          if (isolated) await fs.writeFile(path.join(String(body.work_dir), 'notes.md'), '# Workflow output\n');
          if (isolated && lockSnapshot) {
            const dir = execFileSync('git', ['-C', String(body.work_dir), 'rev-parse', '--absolute-git-dir'], {
              encoding: 'utf8',
            }).trim();
            await fs.writeFile(path.join(dir, 'index.lock'), '');
            lockSnapshot = false;
          }
          if (isolated && postedLabel?.startsWith('share-')) {
            const directory = String(body.work_dir);
            await fs.writeFile(path.join(directory, 'output.log'), 'artifact');
            await fs.writeFile(path.join(directory, 'added.txt'), 'new');
            await fs.writeFile(path.join(directory, 'standalone.log'), 'optional-content');
            await fs.unlink(path.join(directory, 'workflow.yaml'));
          }
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              run_id: 'run-params-1',
              status: isolated || postedLabel === 'manual-save' ? 'completed' : 'running',
              format: 'graph-yaml@1',
              kind: 'workflow',
            }),
          );
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/runs') {
          res.end(JSON.stringify({ runs: [] }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/auth/status') {
          res.end(
            JSON.stringify({
              providers: [
                { index: 0, runtime: 'opencode', model: 'glm-4.7', status: 'active', is_active: true },
                { index: 1, runtime: 'claude_sdk', model: 'claude-sonnet-4-6', status: 'unused' },
                { index: 2, runtime: 'opencode', model: 'glm-4.7', status: 'unused' },
                { index: 3, runtime: 'opencode', model: 'exhausted-model', status: 'exhausted' },
                {
                  index: 4,
                  runtime: 'opencode',
                  model: 'invalid-model',
                  status: 'unused',
                  worker_validation: { status: 'invalid' },
                },
                {
                  index: 5,
                  runtime: 'claude_sdk',
                  model: 'reviewer-model',
                  status: 'unused',
                  worker_validation: { status: 'invalid' },
                  reviewer_validation: {
                    status: reviewerAvailable ? 'valid' : 'invalid',
                    thinking_modes: ['disabled', 'enabled', 'adaptive'],
                  },
                },
              ],
            }),
          );
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/sessions/start') {
          capturedBodies.push(body);
          if (typeof body['prompt'] === 'string') postedSessionPrompt = body['prompt'];
          const isolated = String(body.project_dir).includes('/axcor-run-evidence/');
          sessionState = isolated ? 'idle' : 'running';
          if (isolated) await fs.writeFile(path.join(String(body.project_dir), 'first.txt'), 'first turn\n');
          res.statusCode = 201;
          res.end(JSON.stringify({ session_id: 'sess-new' }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/sessions') {
          res.end(JSON.stringify([]));
          return;
        }
        if (req.method === 'GET' && req.url?.startsWith('/api/v1/events?session_id=sess-new')) {
          const events = req.url.includes('cursor=')
            ? []
            : [
                {
                  timestamp: '2026-11-03T12:10:01+00:00',
                  event_type: 'log_query',
                  data: { prompt: [...postedSessionPrompt].slice(0, 200).join(''), iteration: 1 },
                },
              ];
          fixtureReply({ cursor: '1', events });
          return;
        }
        const sessionDir = capturedBodies.find(entry => typeof entry.project_dir === 'string')?.project_dir;
        if (req.method === 'POST' && req.url === '/api/v1/sessions/sess-new/send') {
          sessionReplies.push(String(body.text));
          await fs.writeFile(path.join(String(sessionDir), 'second.txt'), 'second turn\n');
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/sessions/sess-new/stop') {
          sessionStops += 1;
          sessionState = 'stopped';
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/sessions/sess-new') {
          res.end(
            JSON.stringify({
              id: 'sess-new',
              name: postedSessionPrompt.slice(0, 20),
              role: 'worker',
              state: sessionState,
              created_at: '2026-11-03T12:10:00+00:00',
              project_dir: sessionDir,
              stop_reason: sessionState === 'idle' ? 'max_iterations' : null,
              loop_status: sessionState === 'running' ? 'yes' : 'no',
            }),
          );
          return;
        }
        if (req.method === 'GET' && req.url?.startsWith('/api/v1/runs/run-params-1')) {
          const workDir = capturedBodies.find(body => typeof body.work_dir === 'string')?.work_dir ?? workspaceDir;
          const isolated = String(workDir).includes('/axcor-run-evidence/');
          const record = {
            run_id: 'run-params-1',
            kind: 'workflow',
            format: 'graph-yaml@1',
            status: isolated || postedLabel === 'manual-save' ? 'completed' : 'running',
            workflow_version:
              postedLabel === 'manual-save'
                ? {
                    kind: 'commit',
                    path: 'workflow.yaml',
                    repository: 'fixture',
                    commit: '1'.repeat(40),
                  }
                : undefined,
            program_ref:
              capturedBodies.find(body => typeof body.program_path === 'string')?.program_path ?? 'workflow.yaml',
            params: {},
            label: postedLabel,
            work_dir: workDir,
            max_parallel: null,
            pause_reason: null,
            created_at:
              (
                {
                  'share-with-logs': '2026-11-03T12:00:10+00:00',
                  'share-without-logs': '2026-11-03T12:00:20+00:00',
                  'saved-draft': '2026-11-03T12:00:30+00:00',
                } as Record<string, string>
              )[postedLabel ?? ''] ?? '2026-11-03T12:00:00+00:00',
            finished_at: isolated ? '2026-11-03T12:01:00+00:00' : null,
            reopened_at: null,
            error: null,
            member_count: 0,
            running_count: 0,
          };
          if (req.url.endsWith('/state') && postedLabel === 'release-check') {
            res.end(
              JSON.stringify({
                sessions: [{ session_id: 'exec', context: 'node=check' }],
                driver: {
                  nodes: [
                    {
                      id: 'prepare',
                      status: graphPassed ? 'passed' : 'running',
                      attempts: 1,
                      output: 'prepare output',
                    },
                    { id: 'build', status: 'passed', depends_on: ['prepare'], task_type: 'bash' },
                    { id: 'unit-test', status: 'failed', depends_on: ['prepare'], task_type: 'bash' },
                    { id: 'integration-test', status: 'running', depends_on: ['prepare'], task_type: 'agent' },
                    {
                      id: 'deploy',
                      status: 'pending',
                      depends_on: ['build', 'unit-test', 'integration-test', 'check'],
                    },
                    {
                      id: 'check',
                      task_type: 'agent',
                      status: graphPassed ? 'running' : 'pending',
                      depends_on: ['prepare'],
                    },
                  ],
                },
              }),
            );
          } else if (req.url.includes('/events')) {
            const events =
              postedLabel === 'release-check' && !req.url.includes('cursor=')
                ? [
                    { event_type: 'process_output', context: 'node=prepare', data: { line: 'prepare line' } },
                    { event_type: 'assistant_message', session_id: 'exec', data: { content: 'check progress' } },
                    { event_type: 'process_output', context: 'node=prepare/verify', data: { line: 'verify line' } },
                    { event_type: 'assistant_message', session_id: 'old', data: { content: 'previous attempt' } },
                    {
                      event_type: 'node_history',
                      data: {
                        node_id: 'check',
                        workflow_controller_session_id: 'old',
                        attempt: 1,
                        status: 'failed',
                        failure_reason: 'reviewer unavailable',
                      },
                    },
                    {
                      event_type: 'node_history',
                      data: {
                        node_id: 'check',
                        status: 'running',
                        attempt: 2,
                        checkpoint: { ref: 'check-w2:scope_start:e1' },
                      },
                    },
                    { event_type: 'process_output', context: 'prep:agents', data: { line: 'setup line' } },
                  ].map((event, index) => ({
                    ...event,
                    id: index + 1,
                    run_id: 'run-params-1',
                    source: event.session_id ? 'events' : 'run_events',
                    timestamp: new Date(1000 * index).toISOString(),
                  }))
                : [];
            if (postedLabel === 'release-check' && checkUpdated && req.url.includes('cursor=c')) {
              res.end(
                JSON.stringify({
                  events: [
                    {
                      id: 8,
                      run_id: 'run-params-1',
                      source: 'events',
                      session_id: 'exec',
                      event_type: 'assistant_message',
                      timestamp: new Date(7000).toISOString(),
                      data: { content: 'live check update' },
                    },
                  ],
                  next_cursor: 'done',
                  limit: 200,
                }),
              );
              return;
            }
            res.end(JSON.stringify({ events, next_cursor: checkUpdated ? 'done' : 'c', limit: 200 }));
          } else {
            res.end(
              JSON.stringify({
                run: record,
                sessions:
                  isolated && postedLabel !== 'share-without-logs'
                    ? []
                    : [
                        {
                          session_id: 'sess-exec',
                          role: 'executor',
                          context: null,
                          state: isolated ? 'stopped' : 'running',
                          stop_reason: null,
                          in_flight: !isolated,
                        },
                      ],
              }),
            );
          }
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ detail: `unexpected ${req.method} ${req.url}` }));
      });
    });
    await new Promise<void>(resolve => {
      backendServer.listen(0, '127.0.0.1', () => resolve());
    });
    executionBackendUrl = `http://127.0.0.1:${(backendServer.address() as AddressInfo).port}`;
  });

  test.afterAll(async () => {
    backendServer.close();
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  test.beforeEach(async () => {
    execFileSync('git', ['-C', workspaceDir, 'switch', '--quiet', '--', originalBranch]);
    postedLabel = 'workflow.yaml';
    capturedBodies = [];
    reviewerAvailable = true;
    sessionState = 'running';
    sessionReplies = [];
    sessionStops = 0;
    uploadedSession = undefined;
    lakeReadDenied = false;
    lakeImports = 0;
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      workspace: workspaceDir,
      executionUrl: executionBackendUrl,
      insightPort: Number(new URL(executionBackendUrl).port),
    });
    window = await workbenchPage(app);
    window.on('pageerror', error => console.error(`[renderer:error] ${error.message}`));
    await window.waitForLoadState('domcontentloaded');
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
  });

  test.afterEach(async () => {
    await fs.rm(path.join(workspaceDir, 'workflow-controller.yaml'), { force: true });
    if (!app) return;
    // Keep a stalled quit from consuming both the hook and worker teardown timeouts.
    const child = app.process();
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 10_000);
    try {
      await app.close();
    } finally {
      clearTimeout(watchdog);
    }
    expect(child.signalCode, 'Electron did not exit cleanly').not.toBe('SIGKILL');
  });

  test('keeps the Graph target and actions in view and only submits after confirmation', async () => {
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const setup = window.getByRole('tabpanel', { name: '运行配置' });
    const target = setup.locator('.run-target');
    const program = setup.getByLabel('运行文件', { exact: true });
    const label = setup.getByLabel('运行名称', { exact: true });
    const file = path.join(workspaceDir, 'nested-directory/'.repeat(8), 'workflow.yaml');
    await program.fill(file);
    await label.fill('draft-check');
    await expect(window.locator('.runs-panel').getByRole('listbox')).toBeVisible();
    await expect(target.locator('strong')).toHaveText('workflow.yaml');
    await expect(target).toHaveAttribute('title', file);
    await expect(setup.locator('.cfg-path')).toContainText(file);
    // macOS CI can clamp native window sizes to the display's available work area.
    for (const [width, height] of [
      [1280, 800],
      [1440, 900],
    ]) {
      await window.setViewportSize({ width, height });
      await expect.poll(() => window.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await expect(target.locator('strong')).toBeInViewport({ ratio: 1 });
      await expect(setup.getByRole('radio', { name: '隔离工作区运行' })).toBeInViewport({ ratio: 1 });
      await expect(setup.getByRole('button', { name: '核对运行配置' })).toBeInViewport({ ratio: 1 });
    }
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await label.press('ControlOrMeta+Enter');
    const review = window.getByRole('dialog', { name: '确认启动', exact: true });
    await expect(review.getByRole('definition')).toContainText(['draft-check', file, workspaceDir]);
    await expect(review.getByRole('term')).toContainText([
      '运行名称',
      '运行文件',
      '执行位置',
      'Agent 运行时',
      '模型',
    ]);
    const summary = review.locator('dl');
    expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(review.getByRole('button', { name: '确认启动' })).toBeInViewport({ ratio: 1 });
    await expect(review).toContainText('当前工作区调试');
    await review.getByRole('button', { name: '取消', exact: true }).click();
    await expect(review).toBeHidden();
    await expect(program).toHaveValue(file);
    await expect(label).toHaveValue('draft-check');
    expect(capturedBodies).toHaveLength(0);
    await fillWorkflowFile(program);
    await setup.getByRole('button', { name: '核对运行配置' }).click();
    await expect(review).toContainText(path.join(workspaceDir, 'workflow.yaml'));
    await review.getByRole('button', { name: '确认启动', exact: true }).dblclick();
    await expect(window.getByRole('tab', { name: 'draft-check' })).toHaveAttribute('aria-selected', 'true');
    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0]).toMatchObject({ label: 'draft-check', program_path: 'workflow.yaml' });
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
  });

  test('explains unsaved and uncommitted changes before starting an isolated run', async () => {
    const workflow = path.join(workspaceDir, 'workflow.yaml');
    const original = await fs.readFile(workflow, 'utf8');
    try {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
      await window.getByRole('button', { name: '文件', exact: true }).click();
      await window.locator('.file-list').getByRole('button', { name: 'workflow.yaml', exact: true }).click();
      await window.locator('.monaco-editor').click();
      await window.keyboard.press('ControlOrMeta+a');
      await window.keyboard.insertText('workflow: isolated-draft');
      await window.getByRole('button', { name: '运行配置', exact: true }).click();
      await window.getByRole('tab', { name: '图模式', exact: true }).click();
      await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
      const run = window.getByRole('button', { name: '核对运行配置', exact: true });
      const warning = window.getByRole('dialog', { name: '无法启动隔离运行' });
      await run.click();
      await expect(warning).toContainText('编辑器中有未保存的改动');
      await expect(warning).toBeInViewport();
      await expect(warning.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
      expect(capturedBodies).toHaveLength(0);
      expect(await fs.readFile(workflow, 'utf8')).toBe(original);
      await window.keyboard.press('Escape');
      await expect(warning).toBeHidden();
      await expect(run).toBeFocused();

      await window.getByRole('tab', { name: 'workflow.yaml' }).click();
      await window.locator('.monaco-editor').click();
      await window.keyboard.press('ControlOrMeta+s');
      await expect.poll(() => fs.readFile(workflow, 'utf8')).toContain('workflow: isolated-draft');
      await window.getByRole('tab', { name: '运行配置' }).click();
      await window.getByLabel('运行名称', { exact: true }).fill('saved-draft');
      await run.click();
      const review = window.getByRole('dialog', { name: '确认启动', exact: true });
      await expect(review).toContainText('输入快照');
      await expect(review.getByRole('listitem')).toHaveText('workflow.yaml');
      await review.getByRole('button', { name: '取消', exact: true }).click();
      expect(capturedBodies).toHaveLength(0);
      await confirmRun(window);
      await expect(window.getByText('实验快照已保存', { exact: true })).toBeVisible();
      const [saved] = await window.evaluate(() => globalThis.window.executionBackend.listLocalExperiments());
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' }).trim();
      expect(saved.inputBaseCommit).toBe(git('rev-parse', 'HEAD'));
      expect(git('show', saved.sourceCommit + ':workflow.yaml')).toContain('workflow: isolated-draft');
      expect(saved.changes?.map(change => change.path)).toEqual(['notes.md']);
      expect(await fs.readFile(workflow, 'utf8')).toContain('workflow: isolated-draft');
    } finally {
      await fs.writeFile(workflow, original);
    }
  });

  test('opens the experiment and artifacts from a recovered isolated run', async () => {
    const experiments = window.getByRole('button', { name: '实验', exact: true });
    await experiments.click();
    await expect(window.getByText(/暂无实验/)).toBeVisible();
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window
      .locator('.file-list')
      .getByRole('button', { name: /workflow\.yaml/ })
      .click();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const nativeWindow = await app.browserWindow(window);
    await nativeWindow.evaluate(current => current.setSize(1024, 640));
    await expect.poll(() => window.evaluate(() => [outerWidth, outerHeight])).toEqual([1024, 640]);
    const isolation = window.getByRole('radio', { name: '隔离工作区运行' });
    const help = window.getByRole('button', { name: '隔离工作区运行说明' });
    const isolationHelp = window.getByRole('dialog', { name: '隔离工作区运行说明' });
    await expect(isolationHelp).toBeHidden();
    await help.focus();
    await help.press('Enter');
    await expect(isolationHelp).toBeInViewport();
    await expect(isolationHelp).toContainText('绝对路径会原样使用');
    await expect(isolationHelp).toContainText('相对路径从检出的项目目录解析');
    await expect(isolationHelp).toContainText('启动时纳入已核对路径的磁盘内容');
    await window.keyboard.press('Escape');
    await expect(isolationHelp).toBeHidden();
    await expect(help).toBeFocused();
    await help.click();
    await expect(isolationHelp).toBeVisible();
    await isolationHelp.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(isolationHelp).toBeHidden();
    await expect(isolation).toBeChecked();
    await expect(window.getByRole('textbox', { name: /验收测试命令/ })).toHaveCount(0);
    lockSnapshot = true;
    await confirmRun(window);

    const actions = window.locator('.run-actions');
    const failedSave = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(failedSave).toHaveAccessibleDescription(/index.lock/, { timeout: 5000 });
    await failedSave.getByRole('button', { name: '关闭', exact: true }).click();
    const gitDir = execFileSync(
      'git',
      ['-C', String(capturedBodies[0].work_dir), 'rev-parse', '--absolute-git-dir'],
      { encoding: 'utf8' },
    ).trim();
    await fs.unlink(path.join(gitDir, 'index.lock'));
    await expect(actions).toContainText('index.lock');
    await actions.getByRole('button', { name: '重试保存实验' }).click();
    await expect(window.getByText('实验快照已保存', { exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: '重试保存实验' })).toHaveCount(0);
    expect(capturedBodies[0].work_dir).not.toBe(workspaceDir);
    expect(path.dirname(String(capturedBodies[0].program_path))).toBe(capturedBodies[0].work_dir);
    expect(await fs.readFile(path.join(workspaceDir, 'notes.md'), 'utf8')).toBe('# Not a workflow\n');

    const overview = window.locator('.run-overview .run-overview-stats').first();
    const field = (label: string) => overview.getByText(label, { exact: true }).locator('..').locator('dd');
    const commit = execFileSync('git', ['-C', workspaceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    await expect(field('运行 ID')).toHaveText('run-params-1');
    await expect(field('创建时间')).not.toBeEmpty();
    await expect(field('运行结果')).toHaveText('成功');
    await expect(overview.getByText('源工作区', { exact: true })).toHaveCount(0);
    await expect(field('工作流版本').locator('code')).toHaveText(commit.slice(0, 12));
    await expect(field('工作流目录')).toHaveText(await fs.realpath(workspaceDir));
    await expect(field('运行源文件')).toHaveText('workflow.yaml');
    const executionDirectory = field('运行目录');
    await expect(executionDirectory).toHaveText(String(capturedBodies[0].work_dir));
    await expect(executionDirectory).toBeVisible();
    const pathFields = ['工作流目录', '运行源文件', '运行目录'];
    const rightColumn = await field(pathFields[0]).boundingBox();
    for (const label of pathFields) {
      const term = await overview.getByText(label, { exact: true }).boundingBox();
      const value = await field(label).boundingBox();
      expect(term && value && value.x > term.x + term.width).toBe(true);
      expect(term && value && Math.abs(term.y - value.y)).toBeLessThan(4);
      expect(value?.x).toBe(rightColumn?.x);
    }
    const runPath = executionDirectory.locator('code');
    await expect(runPath).toHaveAttribute('title', String(capturedBodies[0].work_dir));
    expect(await runPath.locator('wbr').count()).toBeGreaterThan(0);
    expect(await executionDirectory.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(
      await executionDirectory.evaluate(node => node.clientWidth),
    );
    const copy = overview.getByRole('button', { name: '复制提交 SHA' });
    await copy.click();
    await expect(overview.getByRole('button', { name: '已复制提交 SHA' })).toBeVisible();

    const versionDir = await app.evaluate(({ app }) => app.getPath('userData'));
    const recordDir = path.join(versionDir, 'workflow-versions');
    const [recordName] = await fs.readdir(recordDir);
    const recordPath = path.join(recordDir, recordName);
    const legacyVersion = JSON.parse(await fs.readFile(recordPath, 'utf8'));
    delete legacyVersion.sourceDirectory;
    await fs.writeFile(recordPath, JSON.stringify(legacyVersion));
    const legacyRun = await window.evaluate(() => globalThis.window.executionBackend.getRun('run-params-1'));
    expect(legacyRun.workflowVersion?.sourceDirectory).toBe(await fs.realpath(workspaceDir));

    await expect(window.getByRole('log')).toBeInViewport();
    await window.getByRole('button', { name: /运行产物 · / }).click();
    const details = window.getByRole('tabpanel', { name: '本地实验' });
    await expect(details).not.toContainText('验收');
    const change = details.getByRole('listitem').filter({ hasText: 'notes.md' });
    const viewChange = change.getByRole('button', { name: /notes\.md/ });
    await viewChange.click();
    const preview = window.getByRole('dialog', { name: 'notes.md' });
    await expect(preview).toBeInViewport();
    await expect(preview.getByRole('columnheader')).toHaveText(['运行前', '运行后']);
    const changedLine = preview.getByRole('row').filter({ hasText: '# Workflow output' });
    await expect(changedLine.getByRole('cell').nth(0)).toContainText('# Not a workflow');
    await expect(changedLine.getByRole('cell').nth(1)).toContainText('# Workflow output');
    expect((await preview.boundingBox())?.width).toBeGreaterThan(800);
    await window.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(viewChange).toBeFocused();
    await window.getByRole('button', { name: '打开原运行' }).click();
    await experiments.click();
    const local = window.getByRole('button', { name: /workflow.yaml.*本地.*评分 · 未记录/ });
    await expect(local).toBeInViewport();
    await local.click();

    await details.getByRole('button', { name: '编辑实验' }).click();
    await details.getByLabel('实验名称').fill('workflow.yaml · 第一轮');
    await details.getByRole('button', { name: '保存', exact: true }).click();
    await expect(details).toContainText('第一轮');
    await expect(details).toContainText(commit.slice(0, 12));
    await details.getByRole('button', { name: /运行产物/ }).click();
    await details.getByRole('button', { name: /notes.md/ }).click();
    await expect(preview).toContainText('# Workflow output');
    await window.keyboard.press('Escape');
    await details.getByRole('button', { name: '打开原运行' }).click();
    await expect(overview).toBeVisible();
    await window.getByRole('button', { name: '查看实验', exact: true }).click();
    await expect(details.getByRole('button', { name: '共享实验' })).toBeVisible();
    const notes = path.join(workspaceDir, 'notes.md');
    const original = await fs.readFile(notes);
    try {
      await fs.writeFile(path.join(workspaceDir, 'invalid.yml'), 'nodes: []\n');
      await fs.writeFile(path.join(workspaceDir, 'notes.md'), 'draft');
      await details.getByRole('button', { name: '打开实验快照' }).click();
      await expect(window.getByRole('button', { name: '文件', exact: true })).toHaveAttribute('aria-current', 'page');
      const root = await window.evaluate(async () => (await globalThis.window.workbench.getWorkspace())?.root);
      expect(await fs.readFile(path.join(root!, 'notes.md'), 'utf8')).toBe('# Workflow output\n');
      expect(await fs.readFile(path.join(workspaceDir, 'notes.md'), 'utf8')).toBe('draft');
      await window.locator('.topbar-navigation button').click();
      const closed = window.waitForEvent('close');
      await window.getByRole('button', { name: '返回工作区 · ' + path.basename(workspaceDir) }).click();
      await closed;
      window = await workbenchPage(app, false);
      await expect(window.locator('.topbar-navigation button')).toHaveAttribute('title', workspaceDir);
      expect(await fs.readFile(notes, 'utf8')).toBe('draft');
      expect(await fs.readFile(path.join(root!, 'notes.md'), 'utf8')).toBe('# Workflow output\n');
    } finally {
      await fs.writeFile(notes, original);
    }
  });

  for (const sharing of ['with-logs', 'without-logs'] as const) {
    test(`shares a ${sharing} experiment with a second clone`, async () => {
      // This scenario drives two Electron instances and two Git workspaces on the same runner.
      test.setTimeout(60_000);
      const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'axcor-shared-'));
      const bare = path.join(fixture, 'project.git');
      const clone = path.join(fixture, 'reviewer');
      const git = (root: string, ...args: string[]) =>
        execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
      let reviewer: ElectronApplication | undefined;
      try {
        const branches = git(workspaceDir, 'branch', '--list', 'experiments/*');
        git(fixture, 'init', '--bare', '-q', bare);
        git(workspaceDir, 'remote', 'add', 'sharing', bare);
        git(workspaceDir, 'push', 'sharing', fullCommit + ':refs/heads/candidate');
        git(fixture, 'clone', '-q', '-b', 'candidate', bare, clone);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
        await window.getByRole('button', { name: '运行配置', exact: true }).click();
        await window.getByRole('tab', { name: '图模式', exact: true }).click();
        await fillWorkflowFile(window.getByLabel('运行文件', { exact: true }));
        await window.getByLabel('运行名称').fill('share-' + sharing);
        await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
        await confirmRun(window);
        const panel = window.getByRole('tabpanel', { name: '本地实验' });
        await window.getByRole('button', { name: '查看实验' }).click();
        await panel.getByRole('button', { name: '编辑实验' }).click();
        await panel.getByLabel('实验目的').fill('验证共享范围');
        await panel.getByLabel('备注').fill('私人说明不得发布');
        await panel.getByRole('button', { name: '保存', exact: true }).click();
        await panel.getByRole('button', { name: '共享实验', exact: true }).click();
        const share = window.getByRole('dialog', { name: '共享实验' });
        await share.getByRole('button', { name: '预览共享' }).click();
        await expect(share.getByRole('alert')).toContainText('请先将来源工作流分支或版本标签推送到此远端');
        git(workspaceDir, 'push', 'sharing', 'HEAD:refs/heads/candidate');
        await share.getByRole('button', { name: '预览共享' }).click();
        await expect(share).not.toContainText('验收测试');
        await expect(share).toContainText('output.log');
        await expect(share).toContainText('added.txt');
        await expect(share).toContainText('workflow.yaml');
        const optionalLog = share.getByRole('checkbox', { name: 'standalone.log' });
        await expect(optionalLog).not.toBeChecked();
        if (sharing === 'with-logs') await optionalLog.check();
        expect(git(workspaceDir, 'branch', '--list', 'experiments/*')).toBe(branches);
        expect(git(bare, 'branch', '--list', 'experiments/*')).toBe('');
        if (sharing === 'with-logs') {
          const hook = path.join(bare, 'hooks', 'pre-receive');
          const reason = 'fixture-policy-violation-'.repeat(32);
          await fs.writeFile(hook, '#!/bin/sh\nprintf "%s\\n" "' + reason + '" >&2\nexit 1\n', { mode: 0o755 });
          await share.getByRole('button', { name: '确认共享' }).click();
          await expect(share.getByRole('alert')).toContainText('远端尚无此实验');
          await expect(share.getByRole('alert')).toContainText(reason);
          await expect(share.getByRole('button', { name: '确认共享' })).toBeInViewport();
          expect(await share.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(
            (await share.boundingBox())!.width,
          );
          expect(git(bare, 'branch', '--list', 'experiments/*')).toBe('');
          await fs.unlink(hook);
        }
        const confirm = share.getByRole('button', { name: '确认共享' });
        if (sharing === 'with-logs') {
          // Let Git update the real remote before discarding its successful response.
          const bin = path.join(fixture, 'bin');
          const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
          await fs.mkdir(bin);
          await fs.writeFile(
            path.join(bin, 'git'),
            [
              '#!/bin/sh',
              'for arg do',
              '  case "$arg" in',
              '    --force-with-lease=refs/heads/experiments/*)',
              '      "$AXCOR_TEST_REAL_GIT" "$@" >/dev/null 2>&1 || exit $?',
              '      echo "Fixture lost the push response" >&2',
              '      exit 1 ;;',
              '  esac',
              'done',
              'exec "$AXCOR_TEST_REAL_GIT" "$@"',
              '',
            ].join('\n'),
            { mode: 0o755 },
          );
          const gitPath = await app.evaluate(
            (_electron, { bin, realGit }) => {
              const previous = process.env.PATH;
              process.env.AXCOR_TEST_REAL_GIT = realGit;
              process.env.PATH = bin + ':' + previous;
              return previous;
            },
            { bin, realGit },
          );
          try {
            await confirm.click();
            await expect(share.getByRole('status')).toHaveText('该实验已共享');
          } finally {
            await app.evaluate((_electron, gitPath) => {
              process.env.PATH = gitPath;
              delete process.env.AXCOR_TEST_REAL_GIT;
            }, gitPath);
          }

          const [ref] = git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/experiments/').split('\n');
          expect(ref).toMatch(/^refs\/heads\/experiments\/[a-f0-9]{12}$/);
          const tip = git(bare, 'rev-parse', ref);
          const published = git(bare, 'show', tip + ':report.json');
          expect(published).not.toContain('私人说明不得发布');
          expect(JSON.parse(published).publicNotes.purpose).toBe('验证共享范围');
          const reportId = JSON.parse(published).id;
          expect(reportId).toMatch(/^[a-f0-9]{64}$/);
          expect(ref).toBe('refs/heads/experiments/' + reportId.slice(0, 12));
          const localBranch = 'experiments/run-params-1-' + reportId.slice(0, 12);
          const localSnapshot = git(workspaceDir, 'rev-parse', localBranch);
          git(bare, 'update-ref', '-d', 'refs/heads/candidate');
          await share.getByRole('button', { name: '完成' }).click();
          await panel.getByRole('button', { name: '共享实验', exact: true }).click();
          await share.getByRole('button', { name: '预览共享' }).click();
          await expect(optionalLog).not.toBeChecked();
          await confirm.click();
          await expect(share.getByRole('alert')).toContainText('共享冲突');
          await optionalLog.check();
          await confirm.click();
          await expect(share.getByRole('status')).toHaveText('该实验已共享');
          expect(git(bare, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/experiments/')).toBe(
            ref + ' ' + tip,
          );
          expect(git(workspaceDir, 'rev-parse', localBranch)).toBe(localSnapshot);
          git(workspaceDir, 'push', 'sharing', 'HEAD:refs/heads/candidate');
        } else {
          await confirm.click();
          await expect(share.getByRole('status')).toContainText('实验已共享');
        }
        expect(git(workspaceDir, 'status', '--porcelain')).toBe('');

        reviewer = await launchWorkbench({
          args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('reviewer-profile')}`],
          workspace: sharing === 'with-logs' ? clone : path.join(clone, 'historical'),
          executionUrl: executionBackendUrl,
          insightPort: Number(new URL(executionBackendUrl).port),
        });
        const page = await workbenchPage(reviewer);
        await page.getByRole('button', { name: '版本', exact: true }).click();
        await page.getByRole('button', { name: '团队实验', exact: true }).click();
        await expect(page.getByText('此远端没有已获取的团队实验。')).toBeVisible();
        if (sharing === 'with-logs') {
          const missingRemote = path.join(fixture, 'missing-project.git');
          git(clone, 'remote', 'set-url', 'origin', missingRemote);
          await page.getByRole('button', { name: '获取远端更新' }).click();
          const error = page.getByRole('dialog', { name: '获取失败。' });
          await expect(error).toContainText(missingRemote);
          await error.getByRole('button', { name: '关闭' }).click();
          await expect(error).toBeHidden();
          git(clone, 'remote', 'set-url', 'origin', bare);
        }
        await page.getByRole('button', { name: '获取远端更新' }).click();
        await expect(page.getByRole('button', { name: 'run-params-1', exact: true })).toBeVisible();
        await page.getByRole('button', { name: '实验', exact: true }).click();
        await page.getByRole('button', { name: /origin.*评分 · 未记录/ }).click();
        await expect(page.getByRole('tabpanel', { name: '共享实验' })).toContainText('added.txt');
        await page.getByRole('button', { name: '版本', exact: true }).click();
        await page.getByRole('button', { name: '团队实验', exact: true }).click();
        const openReview = async (): Promise<void> => {
          await page.getByRole('button', { name: 'run-params-1', exact: true }).click();
          await page.getByRole('button', { name: '查看详情', exact: true }).click();
        };
        await openReview();
        const report = page.getByRole('tabpanel', { name: '共享实验' });
        await expect(page.getByRole('tab', { name: '实验 · run-params-1' })).toHaveAttribute('aria-selected', 'true');
        const row = page.locator('aside .version-experiment-row').filter({ hasText: 'run-params-1' });
        await expect(row.locator('strong')).toHaveCSS('font-size', '13px');
        await expect(row.locator('.experiment-row-status')).toHaveCSS('font-size', '13px');
        await expect(row).not.toContainText('验收测试');
        await expect(report.locator('dt')).toHaveText([
          '运行 ID',
          '运行创建时间',
          '工作流文件',
          '运行时的工作流版本',
          '实验快照',
        ]);
        await expect(report.locator('.experiment-sha')).toHaveCount(2);
        await expect(report.locator('.experiment-overview')).toBeInViewport();
        await expect(report).not.toContainText('验收测试');
        await expect(report).toContainText('added.txt');
        await report.getByText('notes.md', { exact: true }).click();
        await expect(report.getByText('# Workflow output', { exact: true })).toBeVisible();
        if (sharing === 'with-logs') {
          await report.getByText('standalone.log', { exact: true }).click();
          await expect(report.getByText('optional-content', { exact: true })).toBeVisible();
        } else {
          await expect(report.getByText('standalone.log', { exact: true })).toHaveCount(0);
          await expect(report.getByText('尚未上传', { exact: true })).toBeVisible();
          await expect(report.getByRole('button', { name: '补传 Insight 会话' })).toHaveCount(0);
          await page.getByRole('button', { name: '关闭 实验 · run-params-1', exact: true }).click();

          const ref = git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/experiments');
          const reportBlob = git(bare, 'rev-parse', ref + ':report.json');
          const snapshot = git(bare, 'rev-parse', ref + '^');
          await share.getByRole('button', { name: '完成', exact: true }).click();
          await window.getByRole('button', { name: '实验', exact: true }).click();
          const refresh = window.getByRole('button', { name: '刷新实验' });
          await refresh.click();
          const saved = window.getByRole('row').filter({ hasText: '本地记录' });
          await expect(saved.locator('.directory-sources')).toHaveAttribute('title', /sharing/);
          const teamTip = git(bare, 'rev-parse', ref);
          git(bare, 'update-ref', '-d', ref);
          await refresh.click();
          await expect(refresh).toBeEnabled();
          await expect(saved).toHaveCount(1);
          await expect(saved.locator('.directory-sources')).toHaveCount(0);
          git(bare, 'update-ref', ref, teamTip);
          await window.getByRole('button', { name: '版本', exact: true }).click();
          await window.getByRole('button', { name: '获取远端更新' }).click();
          await window.getByRole('button', { name: '团队实验', exact: true }).click();
          await window.getByRole('button', { name: 'run-params-1', exact: true }).click();
          await window.getByRole('button', { name: '查看详情', exact: true }).click();
          const authorReport = window.getByRole('tabpanel', { name: '共享实验' });
          await authorReport.getByRole('button', { name: '补传 Insight 会话' }).click();
          await expect(authorReport.getByText('sess-exec', { exact: true })).toBeVisible();
          await expect(authorReport.getByRole('textbox', { name: '提交人' })).toHaveValue('Fixture');
          const upload = authorReport.getByRole('button', { name: '确认上传会话' });
          const unlinkedTip = git(bare, 'rev-parse', ref);
          git(bare, 'update-ref', '-d', ref);
          await upload.click();
          await expect(authorReport.getByRole('alert')).toContainText('远端实验的报告、快照或会话引用已变更');
          expect(uploadedSession).toBeUndefined();
          git(bare, 'update-ref', ref, unlinkedTip);
          await upload.click();
          await expect(authorReport.getByText('可打开', { exact: true })).toBeVisible();
          expect(uploadedSession).toBe('portable-session');
          expect(git(bare, 'rev-parse', ref + ':report.json')).toBe(reportBlob);
          expect(git(bare, 'rev-parse', ref + '^')).toBe(snapshot);

          await page.getByRole('button', { name: '版本', exact: true }).click();
          await page.getByRole('button', { name: '获取远端更新' }).click();
          await page.getByRole('button', { name: '团队实验', exact: true }).click();
          await openReview();
          await expect(report.getByRole('button', { name: '在 Insight 中打开' })).toBeVisible();
          lakeReadDenied = true;
          await report.getByRole('button', { name: '在 Insight 中打开' }).click();
          await expect(report.getByText('已上传，当前账号无权访问')).toBeVisible();
          await expect(report.getByText('added.txt', { exact: true })).toBeVisible();
          await expect(report.getByRole('button', { name: '打开实验快照' })).toBeEnabled();
          expect(lakeImports).toBe(0);

          lakeReadDenied = false;
          await report.getByRole('button', { name: '重新检查会话' }).click();
          await report.getByRole('button', { name: '在 Insight 中打开' }).click();
          await expect(page.locator('.insight-pane')).toBeVisible();
          expect(lakeImports).toBe(1);
          await expect
            .poll(() =>
              reviewer?.evaluate(({ webContents }) =>
                webContents
                  .getAllWebContents()
                  .some(contents => contents.getURL().endsWith('/run/solo:portable-session?framework=claude-code')),
              ),
            )
            .toBe(true);
          await openReview();
        }
        await report.getByRole('button', { name: '打开实验快照' }).click();
        await expect(page.getByRole('button', { name: '文件', exact: true })).toHaveAttribute('aria-current', 'page');
        const root = await page.evaluate(async () => (await globalThis.window.workbench.getWorkspace())?.root);
        expect(root).toBeTruthy();
        expect(root).not.toBe(await fs.realpath(clone));
        expect(await fs.readFile(path.join(root!, 'added.txt'), 'utf8')).toBe('new');
        expect(await fs.readFile(path.join(root!, 'output.log'), 'utf8')).toBe('artifact');
        expect(await fs.readFile(path.join(root!, 'notes.md'), 'utf8')).toBe('# Workflow output\n');
        await expect(fs.access(path.join(root!, 'workflow.yaml'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(fs.access(path.join(root!, 'standalone.log'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(git(clone, 'status', '--porcelain')).toBe('');
        if (sharing === 'with-logs') {
          const ref = git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/experiments/');
          const snapshot = git(root!, 'rev-parse', 'HEAD');
          await fs.writeFile(path.join(root!, 'added.txt'), 'reviewer changes');
          git(workspaceDir, 'push', 'sharing', ':' + ref);
          await page.getByRole('button', { name: '版本', exact: true }).click();
          await page.getByRole('button', { name: '团队实验', exact: true }).click();
          const experiment = page.getByRole('button', { name: 'run-params-1', exact: true });
          await expect(experiment).toBeVisible();
          await page.getByRole('button', { name: '获取远端更新' }).click();
          await expect(experiment).toHaveCount(0);
          await expect(page.getByText('此远端没有已获取的团队实验。')).toBeVisible();
          expect(git(root!, 'rev-parse', 'HEAD')).toBe(snapshot);
          expect(await fs.readFile(path.join(root!, 'added.txt'), 'utf8')).toBe('reviewer changes');
          expect(await page.evaluate(async () => (await globalThis.window.workbench.getWorkspace())?.root)).toBe(
            root,
          );
        }
      } finally {
        await reviewer?.close();
        git(workspaceDir, 'remote', 'remove', 'sharing');
        await fs.rm(fixture, { recursive: true, force: true });
      }
    });
  }

  test('browses historical team reports by time in a compact window', async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), 'history-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' }).trim();
    const workflowPath = 'long-workflow-'.repeat(12) + '.yaml';
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    await fs.writeFile(path.join(project, workflowPath), 'workflow: long');
    git('add', '.');
    git('commit', '-qm', 'source');
    const sourceCommit = git('rev-parse', 'HEAD');
    git('rm', workflowPath);
    git('commit', '-qm', 'snapshot');
    const snapshotCommit = git('rev-parse', 'HEAD');
    for (const [key, year] of [
      ['a', '2020'],
      ['b', '2021'],
    ]) {
      const id = key.repeat(64);
      git('switch', '-q', '-c', 'experiments/' + id, snapshotCommit);
      await fs.writeFile(
        path.join(project, 'report.json'),
        JSON.stringify({
          schemaVersion: 1,
          id,
          sourceCommit,
          snapshotCommit,
          workflowPath: key === 'b' ? workflowPath : undefined,
          runId: 'old-' + key,
          runCreatedAt: year + '-01-01T00:00:00Z',
          outcome: 'completed',
          test: { status: 'not-run', reason: 'unconfigured' },
          standaloneLogs: [],
        }),
      );
      git('add', 'report.json');
      git('commit', '-qm', 'report');
    }
    const remote = (...args: string[]) => execFileSync('git', ['-C', workspaceDir, 'remote', ...args]);
    git('branch', 'experiments/cccccccccccc', sourceCommit);
    git('branch', 'experiments/dddddddddddd', sourceCommit);
    remote('add', 'archive', project);
    try {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
      await window.getByRole('button', { name: '实验', exact: true }).click();
      await window.getByRole('button', { name: '刷新实验' }).click();
      const warning = window.getByRole('dialog', { name: '操作失败' });
      await expect(warning).toContainText('archive · cccccccccccc · Invalid shared experiment report');
      await expect(warning).toContainText('archive · dddddddddddd');
      await warning.getByRole('button', { name: '关闭' }).click();
      git('branch', '-D', 'experiments/cccccccccccc', 'experiments/dddddddddddd');
      const list = window.getByRole('tab', { name: '实验列表', exact: true });
      const rows = window.getByRole('button', { name: /archive.*评分 · 未记录/ });
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText(workflowPath);
      await expect(window.locator('.directory-scroll time').first()).toBeInViewport();
      const selection = window.locator('.directory-scroll tbody input[type=checkbox]').first();
      await selection.check();
      const actions = window.locator('.directory-actions');
      await expect(actions.getByRole('button', { name: '更多' })).toHaveCount(0);
      await actions.getByRole('button', { name: '关联工作流' }).click();
      const linkDialog = window.getByRole('dialog', { name: '关联工作流' });
      await expect(linkDialog).toBeVisible();
      await linkDialog.getByRole('button', { name: '取消' }).click();
      await selection.uncheck();
      await rows.first().click();
      const details = window.getByRole('tabpanel', { name: '共享实验' });
      await expect(details).toContainText(workflowPath);
      expect(await details.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await details.getByRole('button', { name: '编辑实验' }).click();
      const title = details.getByLabel('实验名称');
      await expect(title).toHaveValue(/long-workflow-.*2021/);
      await title.fill('  ');
      await details.getByLabel('备注').fill('Review baseline');
      await details.getByLabel('标签（逗号分隔）').fill('nightly，release, nightly');
      const save = details.getByRole('button', { name: '保存', exact: true });
      await save.click();
      const error = window.getByRole('dialog');
      await expect(error).toContainText('请输入实验名称');
      await error.getByRole('button').click();
      await title.fill('Baseline');
      await save.click();
      await list.click();
      await expect(rows.first()).toContainText('Baseline');
      await window.getByText('列设置', { exact: true }).click();
      await window
        .locator('.directory-columns label')
        .filter({ hasText: '实验标签' })
        .locator('[type=checkbox]')
        .check();
      await window.getByText('列设置', { exact: true }).click();
      const tags = window.locator('td[data-column=tags]').first();
      await expect(tags).toHaveText('#nightly #release');
      await window.getByRole('button', { name: '版本', exact: true }).click();
      await window.getByRole('button', { name: '实验', exact: true }).click();
      await expect(rows.first()).toContainText('Baseline');
      await rows.last().click();
      await expect(details).toContainText('此记录未保存该信息');
      await list.click();
      await rows.first().click();
      await expect(details).toContainText('Review baseline');
      await expect(details).toContainText('old-b');
      await expect(details).toContainText(snapshotCommit.slice(0, 12));
      await details.getByRole('button', { name: '编辑实验' }).click();
      await details.getByLabel('标签（逗号分隔）').fill('release');
      await save.click();
      await list.click();
      await expect(tags).toHaveText('#release');
      const search = window.getByRole('searchbox', { name: '搜索实验名称' });
      await expect(search).toBeInViewport();
      await window.getByText('列设置', { exact: true }).click();
      for (const name of ['评测状态', '工作流', '来源']) {
        const box = window.getByRole('checkbox', { name, exact: true });
        if (!(await box.isChecked())) await box.check();
      }
      await window.getByText('列设置', { exact: true }).click();
      const choose = async (name: string, label: string) => {
        await window.getByRole('button', { name: '筛选' + name, exact: true }).click();
        const menu = window.getByRole('dialog');
        await menu.getByRole('searchbox').fill(label);
        await menu.getByRole('checkbox', { name: label, exact: true }).check();
        await menu.getByRole('button', { name: '应用' }).click();
      };
      await window.getByRole('button', { name: '按创建时间排序' }).click();
      await expect(rows.first()).toContainText('old-a');
      await rows.first().click();
      await list.click();
      await window.getByRole('button', { name: '按工作流分组' }).click();
      await expect(window.getByRole('heading', { name: workflowPath })).toBeVisible();
      await choose('实验标签', 'release');
      await expect(rows).toHaveCount(1);
      await choose('工作流', workflowPath);
      await choose('来源', 'archive');
      await expect(window.getByLabel('验收状态')).toHaveCount(0);
      await choose('评测状态', '未记录');
      await search.fill('BASE');
      await expect(rows).toHaveCount(1);
      await rows.first().click();
      await expect(details).toContainText('old-b');
      await list.click();
      await search.fill('unmatched');
      await expect(window.getByText('没有符合条件的实验。')).toBeVisible();
      await window.getByRole('button', { name: '清空筛选' }).click();
      await expect(window.getByRole('button', { name: '按工作流分组' })).toHaveAttribute('aria-pressed', 'true');
      await window.getByRole('button', { name: '按工作流分组' }).click();
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText('old-a');
      await expect(search).toHaveValue('');
      execFileSync('git', ['-C', workspaceDir, 'config', 'remote.archive.uploadpack', 'sleep 1 && git-upload-pack']);
      await search.fill('base');
      await window.getByRole('button', { name: '刷新实验' }).click();
      await expect(window.getByRole('button', { name: '正在加载…' })).toBeDisabled();
      await expect(search).toBeInViewport();
      await expect(window.getByRole('button', { name: '刷新实验' })).toBeEnabled();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('Baseline');
      expect(
        await search.evaluate(
          node => node.closest('[role=tabpanel]')!.scrollWidth <= node.closest('[role=tabpanel]')!.clientWidth,
        ),
      ).toBe(true);
      const report = JSON.parse(git('show', 'HEAD:report.json'));
      git('switch', '-q', '-c', 'experiments/' + report.id.slice(0, 12), sourceCommit);
      git('commit', '--allow-empty', '-qm', 'alternative snapshot');
      report.snapshotCommit = git('rev-parse', 'HEAD');
      report.scoreSnapshot = {
        runId: report.runId,
        runCreatedAt: report.runCreatedAt,
        total: 78,
        scoredAt: '2021-01-02T00:00:00Z',
        review: 'none',
        dimensions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'].map(id => ({ id, score: 78, status: 'scored' })),
        config: { insightVersion: '1.0.10', scorerVersion: 'v3.0', weights: { D2: 1 } },
      };
      git('rm', workflowPath);
      await fs.writeFile(path.join(project, 'report.json'), JSON.stringify(report));
      git('add', 'report.json');
      git('commit', '-qm', 'alternative report');
      await search.fill('');
      await window.getByRole('button', { name: '刷新实验' }).click();
      await expect(rows).toHaveCount(2);
      const alternative = window
        .getByRole('button', { name: /archive.*规则评分 78/ })
        .filter({ hasText: report.snapshotCommit.slice(0, 12) });
      await expect(alternative).not.toContainText('Baseline');
      await alternative.click();
      await expect(details).toContainText(report.snapshotCommit.slice(0, 12));
      await expect(details).not.toContainText('Review baseline');
      await details.getByRole('button', { name: '评分详情' }).click();
      await expect(details.locator('.experiment-score time')).toHaveAttribute(
        'datetime',
        report.scoreSnapshot.scoredAt,
      );
      await details.getByRole('button', { name: '查看整次运行评分卡' }).click();
      await expect(error).toContainText('无权访问');
      await error.getByRole('button').click();
      await expect(details).toContainText('规则评分 78');
      await list.click();
      await expect(window.getByText(/同一实验的版本或快照不一致/)).toHaveCount(2);
    } finally {
      remote('remove', 'archive');
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  async function checkoutVersion(name: string): Promise<string> {
    await window.getByRole('button', { name: '版本', exact: true }).click();
    await window.getByRole('button', { name: '版本历史', exact: true }).click();
    await window.getByRole('radio', { name, exact: true }).check();
    await window.getByRole('button', { name: '检出到编辑区' }).click();
    await expect(window.getByRole('button', { name: '文件', exact: true })).toHaveAttribute('aria-current', 'page');
    const root = await window.evaluate(async () => (await globalThis.window.workbench.getWorkspace())?.root);
    expect(root).toBeTruthy();
    return root!;
  }

  test('checks out a historical version from navigation and runs the workspace file', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
    const versionRoot = await checkoutVersion('release-v1');
    expect(versionRoot).not.toBe(await fs.realpath(workspaceDir));
    expect(execFileSync('git', ['-C', versionRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(
      fullCommit,
    );
    await window.getByRole('button', { name: 'historical', exact: true }).click();
    await window.getByRole('button', { name: '流程.yaml', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'historical/流程.yaml', exact: true })).toBeVisible();
    await window.locator('.monaco-editor').click();
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.insertText('workflow: edited-in-current-workspace');
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    await expect(window.getByRole('textbox', { name: 'Git 提交或标签' })).toHaveCount(0);
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(window);
    await expect.poll(() => capturedBodies.length).toBe(1);
    expect(capturedBodies[0]).toMatchObject({
      program_path: path.join(versionRoot, 'historical/流程.yaml'),
      work_dir: versionRoot,
    });
    expect(capturedBodies[0]).not.toHaveProperty('workflow_source');
    expect(await fs.readFile(path.join(versionRoot, 'historical/流程.yaml'), 'utf8')).toContain(
      'workflow: edited-in-current-workspace',
    );
    expect(await checkoutVersion(originalBranch)).toBe(await fs.realpath(workspaceDir));
    await expect(fs.access(path.join(workspaceDir, 'historical/流程.yaml'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await checkoutVersion('release-v1')).toBe(versionRoot);
    await fs.writeFile(path.join(versionRoot, 'historical/流程.yaml'), 'workflow: historical-release\n');
  });

  for (const runtime of ['workflow', 'session']) {
    test(`saves ordinary ${runtime} only on demand and reopens without a file snapshot`, async () => {
      await window.getByRole('button', { name: '运行配置', exact: true }).click();
      if (runtime === 'session') {
        await window.getByLabel('提示词', { exact: true }).fill('普通调试');
        await window.getByLabel('模型', { exact: true }).selectOption('claude-sonnet-4-6');
      } else {
        await window.getByRole('tab', { name: '图模式', exact: true }).click();
        await fillWorkflowFile(window.getByLabel('运行文件', { exact: true }));
        await window.getByLabel('运行名称').fill('manual-save');
      }
      await window.getByRole('radio', { name: '当前工作区调试' }).check();
      await confirmRun(window);
      const save = window.getByRole('button', { name: '保存实验', exact: true });
      await expect(save).toBeVisible();
      expect(await window.evaluate(() => globalThis.window.executionBackend.listLocalExperiments())).toEqual([]);
      if (runtime === 'session') {
        const original = capturedBodies[0].project_dir;
        capturedBodies[0].project_dir = os.tmpdir();
        await save.click();
        const error = window.getByRole('dialog', { name: '操作失败', exact: true });
        await expect(error).toContainText('does not belong');
        await error.getByRole('button', { name: '关闭', exact: true }).click();
        capturedBodies[0].project_dir = original;
      }
      await save.click();
      await expect(window.getByText('实验已保存', { exact: true })).toBeVisible();
      const original = await window.evaluate(async () => {
        const backend = globalThis.window.executionBackend;
        const [saved] = await backend.listLocalExperiments();
        const again = await backend.saveExperiment(saved.runId, saved.runCreatedAt);
        return [saved.experimentId, again.experimentId];
      });
      expect(original[0]).toBeTruthy();
      expect(original[1]).toBe(original[0]);
      const switched = await checkoutVersion('release-v1');
      await app.close();
      app = await launchWorkbench({
        args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
        workspace: switched,
        executionUrl: executionBackendUrl,
        insightPort: Number(new URL(executionBackendUrl).port),
      });
      window = await workbenchPage(app);
      await window.getByRole('button', { name: '实验', exact: true }).click();
      await window.locator('.version-experiment-row').click();
      const details = window.getByRole('tabpanel', { name: '本地实验' });
      await expect(details).toContainText(runtime === 'session' ? 'sess-new' : 'run-params-1');
      await expect(details).toContainText('评分 · 未记录');
      await expect(details).toContainText('普通调试未采集隔离文件快照');
      if (runtime === 'workflow') await expect(details.getByTitle('1'.repeat(40))).toBeVisible();
      await expect(details.getByRole('button', { name: '打开实验快照' })).toHaveCount(0);
    });
  }

  test('collects evidence from the current checked-out workspace HEAD', async () => {
    await checkoutVersion('release-v1');
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    await expect(window.locator('.home-surface')).toHaveCount(0);
    await window.getByLabel('运行文件', { exact: true }).fill('historical/流程.yaml');
    await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
    await confirmRun(window);
    const overview = window.locator('.run-overview');
    await expect(overview.getByText('release-v1', { exact: true })).toHaveAttribute('title', fullCommit);
    await expect(overview.getByText('historical/流程.yaml', { exact: true })).toBeVisible();
    await window.getByRole('button', { name: /运行产物 · / }).click();
    await expect(window.getByRole('tabpanel', { name: '本地实验' })).toContainText('notes.md');
    await window.getByRole('button', { name: '基于此实验运行' }).click();
    await expect(window.getByLabel('运行文件', { exact: true })).toHaveValue('historical/流程.yaml');
    await expect(window.locator('.replay-notice')).toContainText('当前版本');
    await window.getByRole('tab', { name: /本地实验 · / }).click();
    await window.getByRole('button', { name: '复现实验', exact: true }).click();
    await expect(window.locator('.replay-notice')).toContainText(fullCommit.slice(0, 12));
    await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
    expect(capturedBodies).toHaveLength(1);
  });

  test('starts Graph with fixed parameters, variables and max parallel', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window
      .locator('.file-list')
      .getByRole('button', { name: /workflow\.yaml/ })
      .click();
    await expect(window.getByRole('heading', { name: 'workflow.yaml', exact: true })).toBeVisible();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    const modes = window.locator('.cfg-modes').getByRole('tab');
    await expect(modes).toHaveText(['会话', '图模式']);
    await expect(modes.first()).toHaveAttribute('aria-selected', 'true');
    await modes.last().click();
    await expect(modes.last()).toHaveAttribute('aria-selected', 'true');
    await expect(window.getByLabel('运行文件', { exact: true })).toHaveValue('');
    await expect(window.getByLabel('运行文件', { exact: true })).toHaveAttribute(
      'placeholder',
      path.join(workspaceDir, 'workflow.yaml'),
    );
    await window.getByLabel('运行名称').fill('release-check');
    await window.getByText('工作流参数', { exact: true }).click();
    await window.getByRole('button', { name: '添加变量' }).click();
    const rows = window.locator('.run-param-row');
    await rows.first().getByPlaceholder('键').fill('dataset');
    await rows.first().getByPlaceholder('值').fill('core');
    await window.getByLabel('最大并行数').fill('4');
    const modelGroup = window.locator('.cfg-groups summary').filter({ hasText: '模型与提示词' });
    await expect(window.getByLabel('提示词', { exact: true })).toBeHidden();
    await modelGroup.click();
    await window.getByLabel('提示词', { exact: true }).fill('按计划推进发布准备');
    await window.getByLabel('Agent 运行时', { exact: true }).selectOption('opencode');
    await window.getByLabel('模型', { exact: true }).selectOption('glm-4.7');
    await window.getByLabel('系统提示词').fill('保持输出简洁');
    await modelGroup.click();
    await expect(modelGroup).toContainText('glm-4.7');
    await expect(modelGroup).toContainText('自定义提示词');
    await window.getByText('执行策略', { exact: true }).click();
    await window.getByLabel('最大迭代').fill('3');
    await window.locator('.cfg-groups summary').filter({ hasText: 'Reviewer' }).click();
    await window.getByLabel('Reviewer', { exact: true }).selectOption('false');
    await window.getByLabel('评估器', { exact: true }).fill('max_iteration');
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await window.getByRole('button', { name: '核对运行配置' }).click();
    const confirmation = window.getByRole('dialog', { name: '确认启动', exact: true });
    for (const value of ['按计划推进发布准备', '保持输出简洁', 'dataset', 'core', 'max_iteration']) {
      await expect(confirmation).toContainText(value);
    }
    await confirmation.getByRole('button', { name: '确认启动', exact: true }).click();
    await expect(window.getByRole('option', { name: /release-check/ })).toBeVisible();
    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0]['program_path']).toBe(path.join(workspaceDir, 'workflow.yaml'));
    expect(capturedBodies[0]['format']).toBe('graph-yaml@1');
    expect(capturedBodies[0]['label']).toBe('release-check');
    expect(capturedBodies[0]['params']).toEqual({
      variables: '{"dataset":"core"}',
      starting_prompt: '按计划推进发布准备',
      runtime: 'opencode',
      model: 'glm-4.7',
      provider_index: 0,
      system_prompt: '保持输出简洁',
      max_iterations: 3,
      reviewer_enabled: false,
      evaluator: 'max_iteration',
    });
    expect(capturedBodies[0]['max_parallel']).toBe(4);
    const prepare = window.locator('.graph-node').filter({ hasText: 'prepare' });
    await expect(prepare).toContainText('运行中');
    await expect(window.locator('.graph-canvas svg g')).toHaveCount(8);
    await expect(window.getByRole('button', { name: '运行配置', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(window.locator('.run-overview')).toBeHidden();
    await window.getByRole('button', { name: '概览', exact: true }).click();
    await expect(window.locator('.run-overview')).toBeVisible();
    await window.getByRole('button', { name: '收起概览' }).click();
    const canvas = window.locator('.graph-scroll');
    const fitted = () =>
      canvas.evaluate(
        element => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1,
      );
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await expect.poll(fitted).toBe(true);
    await window.getByRole('button', { name: '放大', exact: true }).click();
    await expect.poll(fitted).toBe(false);
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Graph is hidden');
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + 6;
    await window.mouse.move(x, y);
    const previousWidth = await canvas.evaluate(el => el.scrollWidth);
    await window.mouse.wheel(0, -160);
    await expect.poll(() => canvas.evaluate(el => el.scrollWidth)).toBeGreaterThan(previousWidth);
    const offset = await canvas.evaluate(el => el.scrollLeft);
    await window.mouse.down();
    await window.mouse.move(x - 50, y, { steps: 5 });
    await window.mouse.up();
    await expect.poll(() => canvas.evaluate(el => el.scrollLeft)).toBeGreaterThan(offset);
    await window.getByRole('button', { name: '适应画布' }).click();
    await expect.poll(fitted).toBe(true);
    await window.locator('.graph-toolbar').getByRole('button', { name: '最大化' }).click();
    await expect(window.locator('.graph-monitor')).toHaveAttribute('data-maximized', 'true');
    await window.keyboard.press('Escape');
    await window.locator('.graph-counts button[data-status=failed]').click();
    await expect(window.getByRole('log')).toHaveAccessibleName('运行日志 · unit-test');
    const splitter = window.locator('.graph-split');
    await splitter.press('ArrowUp');
    await expect(splitter).toHaveAttribute('aria-valuenow', '43');
    await splitter.dblclick();
    await expect(splitter).toHaveAttribute('aria-valuenow', '38');
    await window.locator('.graph-log-slot').getByRole('button', { name: '最大化' }).click();
    await expect(canvas).toBeHidden();
    await window.keyboard.press('Escape');
    await expect(canvas).toBeVisible();
    await prepare.click();
    const nodeLog = window.getByRole('log');
    await expect(nodeLog).toHaveAccessibleName('运行日志 · prepare');
    await expect(nodeLog.locator('.event-preview')).toHaveText(['prepare line', 'verify line']);
    await window.locator('.graph-detail summary').click();
    await expect(window.locator('.graph-detail div')).toHaveText('prepare output');
    graphPassed = true;
    await expect(prepare).toContainText('已完成');
    await expect(window.locator('.graph-node').filter({ hasText: 'check' })).toContainText('运行中');
    const check = window.locator('.graph-node').filter({ hasText: 'check' });
    await check.click();
    await expect(nodeLog).toHaveAccessibleName('运行日志 · check');
    await expect(nodeLog).toContainText('reviewer unavailable');
    checkUpdated = true;
    await expect(nodeLog).toContainText('live check update');
    for (const size of [1024, 1280]) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, w === 1024 ? 640 : 800),
        size,
      );
      await expect.poll(fitted).toBe(true);
      await window.screenshot({ path: test.info().outputPath('graph-' + size + '.png'), scale: 'css' });
    }
    await window.getByRole('button', { name: '回滚节点' }).click();
    await window.getByRole('button', { name: '确认回滚' }).click();
    const error = window.getByRole('dialog').filter({ hasText: 'Checkpoint no longer available' });
    await error.getByRole('button', { name: '关闭' }).click();
    await expect(window.getByRole('button', { name: '回滚节点' })).toBeEnabled();
    await expect(nodeLog).not.toContainText('prepare line');
    await expect(nodeLog).not.toContainText('setup line');
    await check.click();
    await expect(nodeLog).toHaveCount(0);
    await prepare.click();
    await window.getByRole('button', { name: '收起日志' }).click();
    await expect(nodeLog).toHaveCount(0);
    await window.getByRole('button', { name: '运行日志' }).click();
    await expect(window.getByRole('log')).toBeVisible();
    const groups = window.getByRole('log').locator('.node-log');
    await expect(groups.locator(':scope > summary')).toHaveText(['prepare · 2', 'check · 5', '其他日志 · 1']);
    await expect(groups.nth(0).locator('.event-preview')).toHaveText(['prepare line', 'verify line']);
    await expect(groups.nth(1)).toContainText('check progress');
    await expect(groups.nth(1)).toContainText('previous attempt');
    await expect(groups.nth(1)).toContainText('reviewer unavailable');
    await expect(groups.nth(2)).toContainText('setup line');
    await groups.first().locator(':scope > summary').click();
    await expect(groups.first().locator('.event').first()).toBeHidden();
    await expect(groups.nth(1).locator('.event').first()).toBeVisible();
    await window.getByRole('button', { name: '运行图' }).click();
    await expect(prepare).toBeVisible();
  });

  test('completes the selected file with Tab and sends the edited path with the Graph format', async () => {
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window.locator('.file-list').getByRole('button', { name: 'workflow.yaml', exact: true }).click();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const programPath = window.getByLabel('运行文件', { exact: true });
    const suggestion = path.join(workspaceDir, 'workflow.yaml');
    await expect(programPath).toHaveAttribute('placeholder', suggestion);
    await programPath.focus();
    await window.keyboard.press('Tab');
    await expect(programPath).toHaveValue(suggestion);
    await expect(window.getByLabel('运行名称', { exact: true })).toBeFocused();
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window.getByRole('button', { name: /^关闭 .*\.yaml$/ }).click();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(programPath).toHaveAttribute('placeholder', '');
    await programPath.fill('other/workflow.yaml');
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(window);
    await expect.poll(() => capturedBodies.length).toBe(1);
    expect(capturedBodies[0]['program_path']).toBe('other/workflow.yaml');
    expect(capturedBodies[0]['format']).toBe('graph-yaml@1');
    expect(capturedBodies[0]['label']).toBe('workflow.yaml');
    expect(await fs.readFile(path.join(workspaceDir, 'notes.md'), 'utf8')).toBe('# Not a workflow\n');
  });

  test('shows how to choose a workflow file when no file is open', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const programPath = window.getByLabel('运行文件', { exact: true });
    await expect(programPath).toHaveAttribute('placeholder', '');
    await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
    const run = window.getByRole('button', { name: '核对运行配置', exact: true });
    await expect(run).toBeDisabled();
    await expect(window.locator('.run-target')).toContainText('请先选择工作流文件');
    await programPath.press('ControlOrMeta+Enter');
    await expect(window.getByRole('dialog')).toHaveCount(0);
    expect(capturedBodies).toHaveLength(0);
    await fillWorkflowFile(programPath);
    expect(await programPath.evaluate((input: HTMLInputElement) => input.list !== null)).toBe(true);
    await expect(run).toBeEnabled();
    await confirmRun(window);
    await expect.poll(() => capturedBodies.length).toBe(1);
  });

  test('displays the backend error for a file that is not a workflow', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 640));
    await window.getByRole('button', { name: '文件', exact: true }).click();
    await window
      .locator('.file-list')
      .getByRole('button', { name: /invalid\.yml/ })
      .click();
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const label = window.getByLabel('运行名称', { exact: true });
    await label.fill('retry-run');
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(window);
    const error = window.getByRole('dialog', { name: '无法启动运行' });
    await expect(error).toHaveAccessibleDescription(new RegExp(invalidWorkflowError));
    const message = error.locator('p');
    expect(await message.evaluate(element => element.scrollWidth)).toBe(await message.evaluate(el => el.clientWidth));
    await expect(error.getByRole('button', { name: '关闭', exact: true })).toBeInViewport({ ratio: 1 });
    expect(capturedBodies[0]['program_path']).toBe(path.join(workspaceDir, 'invalid.yml'));
    await error.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(label).toHaveValue('retry-run');
    await fillWorkflowFile(window.getByLabel('运行文件', { exact: true }));
    await confirmRun(window);
    await expect(window.getByRole('tab', { name: 'retry-run' })).toHaveAttribute('aria-selected', 'true');
    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[1]).toMatchObject({ label: 'retry-run', program_path: 'workflow.yaml' });
  });

  test('captures all session turns once the user confirms End session', async () => {
    const nativeWindow = await app.browserWindow(window);
    await nativeWindow.evaluate(current => current.setSize(1024, 640));
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByRole('tab', { name: '会话', exact: true }).click();
    await window.getByLabel('提示词', { exact: true }).fill('采集两轮会话的最终证据');
    await window.getByLabel('模型', { exact: true }).selectOption('claude-sonnet-4-6');
    await expect(window.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
    await confirmRun(window);

    const actions = window.locator('.run-actions');
    await expect(actions.getByRole('button', { name: '结束会话' })).toHaveAttribute(
      'title',
      /结束会话后生成一份最终报告/,
    );
    await expect(window.locator('.evidence-panel')).toHaveCount(0);
    const end = window.getByRole('button', { name: '结束会话', exact: true });
    await end.click();
    const dialog = window.getByRole('dialog', { name: '结束会话并生成报告？' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    expect(sessionStops).toBe(0);

    const reply = window.getByRole('textbox', { name: '人工回复' });
    await reply.fill('继续第二轮');
    await window.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => sessionReplies).toEqual(['继续第二轮']);
    await expect(actions.getByRole('button', { name: '结束会话' })).toHaveAttribute(
      'title',
      /结束会话后生成一份最终报告/,
    );
    await end.click();
    await dialog.getByRole('button', { name: '结束会话', exact: true }).click();

    await expect(actions.getByRole('button', { name: /运行产物 · / })).toBeVisible();
    const overview = window.locator('.run-overview');
    await expect(window.locator('.run-detail-title h1')).toHaveText('采集两轮会话的最终证据');
    await expect(overview).not.toContainText('sess-new');
    await expect(overview).toContainText('源工作区');
    await expect(overview.getByText('运行结果', { exact: true }).locator('..').locator('dd')).toHaveText('成功');
    await window.getByRole('button', { name: /运行产物 · / }).click();
    const details = window.getByRole('tabpanel', { name: '本地实验' });
    await expect(details).toContainText('second.txt');
    await details.getByRole('button', { name: /first\.txt/ }).click();
    const addedFile = window.getByRole('dialog', { name: 'first.txt' });
    await expect(addedFile.getByRole('columnheader')).toHaveText(['运行后']);
    await expect(addedFile.getByRole('cell')).toContainText('first turn');
    await addedFile.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(addedFile).toBeHidden();
    await expect(reply).toHaveCount(0);
    await expect(end).toHaveCount(0);
    expect(sessionStops).toBe(1);
    expect(capturedBodies[0].project_dir).not.toBe(workspaceDir);
    await expect(fs.stat(path.join(workspaceDir, 'second.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('can recover from a malformed session configuration', async () => {
    const file = path.join(workspaceDir, 'workflow-controller.yaml');
    await fs.writeFile(file, 'model: [broken');
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    const session = window.getByRole('tab', { name: '会话', exact: true });
    const error = window.getByRole('dialog', { name: '无法读取 workflow-controller.yaml' });
    await expect(error).toBeVisible();
    await error.getByRole('button', { name: '关闭' }).click();
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    await fs.writeFile(file, 'starting_prompt: 修复后的配置');
    await session.click();
    await expect(window.getByLabel('提示词', { exact: true })).toHaveValue('修复后的配置');
  });

  test('fills a session from saved project YAML and preserves manual overrides', async () => {
    const file = path.join(workspaceDir, 'workflow-controller.yaml');
    const yaml = `runtime: opencode
context_threshold_pct: 68
model: glm-4.7
starting_prompt: 分析代码
system_prompt: 简洁回答
cli_wrapper: cpx
loop:
  evaluator: feedback
  max_iterations: 12
reviewer:
  enabled: true
  model: reviewer-model
  thinking_mode: enabled
  thinking_budget_tokens: 4096
  task_goal: 检查结果
`;
    await fs.writeFile(file, yaml);
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    const session = window.getByRole('tab', { name: '会话', exact: true });
    const field = (name: string) => window.getByLabel(name, { exact: true });
    await expect(field('Agent 运行时')).toHaveValue('opencode');
    await expect(field('模型')).toHaveValue('glm-4.7');
    await expect(field('提示词')).toHaveValue('分析代码');
    await expect(field('系统提示词')).toHaveValue('简洁回答');
    await window.locator('.cfg-groups summary').filter({ hasText: 'Reviewer' }).click();
    await expect(field('Reviewer')).toHaveValue('true');
    await expect(field('Reviewer 模型')).toHaveValue('5');
    await expect(field('Reviewer 思考')).toHaveValue('enabled');
    await expect(field('Reviewer 思考预算')).toHaveValue('4096');
    await expect(field('Reviewer 目标')).toHaveValue('检查结果');
    await window.getByText('执行策略', { exact: true }).click();
    await expect(window.locator('.handoff-threshold')).toContainText('68%');
    await expect(field('评估器')).toHaveValue('feedback');
    await expect(field('最大迭代')).toHaveValue('12');
    await expect(field('通过 cpx 捕获')).toHaveValue('cpx');
    await expect(window.getByText('使用项目配置', { exact: true })).toHaveCount(0);
    await field('系统提示词').fill('使用中文');
    await field('通过 cpx 捕获').selectOption('');
    await window.getByRole('tab', { name: '图模式', exact: true }).click();
    const updated = yaml.replace('max_iterations: 12', 'max_iterations: 24');
    await fs.writeFile(file, updated);
    await session.click();
    await expect(field('最大迭代')).toHaveValue('24');
    await expect(field('系统提示词')).toHaveValue('使用中文');
    await expect(field('通过 cpx 捕获')).toHaveValue('');
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(window);
    await expect
      .poll(() => capturedBodies[0])
      .toMatchObject({
        runtime: 'opencode',
        model: 'glm-4.7',
        prompt: '分析代码',
        system_prompt: '使用中文',
        cli_wrapper: '',
        evaluator: 'feedback',
        max_iterations: 24,
        reviewer_enabled: true,
        reviewer_model: 'reviewer-model',
        reviewer_provider_index: 5,
        reviewer_thinking_mode: 'enabled',
        reviewer_thinking_budget_tokens: 4096,
        reviewer_task_goal: '检查结果',
      });
    expect(await fs.readFile(file, 'utf8')).toBe(updated);
  });

  test('shows the submitted multiline prompt beyond the Controller preview while running', async () => {
    const prompt = '整理项目目录 📁\n' + '先核对路径和版本。'.repeat(26) + '\n\n最后列出缺失的文件。';
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await window.getByLabel('提示词', { exact: true }).fill(prompt);
    await window.getByLabel('模型', { exact: true }).selectOption('claude-sonnet-4-6');
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(window);
    const bubble = window.getByRole('log', { name: '运行日志' }).locator('.session-user > div');
    await expect(bubble).toHaveCount(1);
    expect(await bubble.textContent()).toBe(prompt);
    await expect(bubble).toHaveCSS('white-space', 'pre-wrap');
    expect(await window.evaluate(() => JSON.stringify(localStorage))).not.toContain('最后列出缺失的文件');
  });

  test('starts a session with cpx and advanced agent options in a compact window', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await window.getByRole('button', { name: '运行配置', exact: true }).click();
    await expect(window.getByRole('heading', { name: '会话任务' })).toBeVisible();
    await expect(window.getByText('模型与提示词', { exact: true })).toHaveCount(0);
    await window.getByLabel('提示词', { exact: true }).fill('整理当前项目结构');
    const agentRuntime = window.getByLabel('Agent 运行时');
    const model = window.getByLabel('模型', { exact: true });
    const run = window.getByRole('button', { name: '核对运行配置', exact: true });
    await expect(model.locator('option:not([disabled])')).toHaveText(['claude-sonnet-4-6']);
    await expect(model).toHaveValue('');
    await model.selectOption('claude-sonnet-4-6');
    await agentRuntime.selectOption('codex_cli');
    await expect(model.locator('option')).toHaveText(['该运行时没有可用模型']);
    await expect(model).toBeDisabled();
    await expect(run).toBeDisabled();
    expect(capturedBodies).toHaveLength(0);
    await agentRuntime.selectOption('opencode');
    await expect(model.locator('option:not([disabled])')).toHaveText(['glm-4.7']);
    await expect(model).toHaveValue('');
    await expect(run).toBeDisabled();
    await model.selectOption('glm-4.7');
    await window.getByText('执行策略', { exact: true }).click();
    await window.getByLabel('通过 cpx 捕获').selectOption('cpx');
    await window.locator('.cfg-groups summary').filter({ hasText: 'Reviewer' }).click();
    await window.getByLabel('系统提示词').fill('保持简洁');
    await window.getByLabel('评估器').selectOption('max_iteration');
    await window.getByLabel('最大迭代').fill('20');
    const reviewerModel = window.getByLabel('Reviewer 模型');
    const thinkingMode = window.getByLabel('Reviewer 思考', { exact: true });
    const budget = window.getByLabel('Reviewer 思考预算');
    await expect(reviewerModel).toBeDisabled();
    const reviewer = window.getByLabel('Reviewer', { exact: true });
    await expect(reviewer).toHaveValue('false');
    await reviewer.selectOption('true');
    await expect(reviewerModel).toBeEnabled();
    await expect(reviewerModel.locator('option')).toHaveText(['请选择模型', 'reviewer-model']);
    await reviewerModel.selectOption('5');
    await expect(budget).toBeDisabled();
    await expect(thinkingMode.locator('option')).toHaveText(['未设置', '禁用', '启用', '自适应']);
    await thinkingMode.selectOption('enabled');
    await budget.fill('4096');
    await window.getByLabel('Reviewer 目标').fill('校验输出结构');
    await window.locator('.cfg-groups summary').filter({ hasText: 'Reviewer' }).click();
    await expect(budget).toBeHidden();
    const reopen = async () => {
      await window.getByRole('button', { name: '关闭 运行配置' }).click();
      await window.getByRole('button', { name: '运行配置', exact: true }).click();
    };
    reviewerAvailable = false;
    await reopen();
    await run.click();
    const error = window.getByRole('dialog', { name: '无法启动运行' });
    await expect(error).toContainText('所选 Reviewer 模型或思考模式已不可用');
    await error.getByRole('button', { name: '关闭' }).click();
    expect(capturedBodies).toHaveLength(0);
    reviewerAvailable = true;
    await reopen();
    await window.getByRole('radio', { name: '当前工作区调试' }).check();
    await window.getByRole('button', { name: '核对运行配置' }).click();
    const confirmation = window.getByRole('dialog', { name: '确认启动', exact: true });
    for (const value of ['保持简洁', 'max_iteration', '4096', '校验输出结构', '通过 cpx 捕获']) {
      await expect(confirmation).toContainText(value);
    }
    await confirmation.getByRole('button', { name: '确认启动', exact: true }).click();
    await expect(window.getByRole('option', { name: /整理当前项目结构/ })).toBeVisible();
    await expect.poll(() => capturedBodies.length).toBe(1);
    expect(capturedBodies[0]['project_dir']).toBe(workspaceDir);
    expect(capturedBodies[0]['prompt']).toBe('整理当前项目结构');
    expect(capturedBodies[0]['runtime']).toBe('opencode');
    await expect(window.locator('.session-members .pv-icon')).toHaveAttribute('data-runtime', 'opencode');
    expect(capturedBodies[0]['model']).toBe('glm-4.7');
    expect(capturedBodies[0]['provider_index']).toBe(0);
    expect(capturedBodies[0]['max_iterations']).toBe(20);
    expect(capturedBodies[0]).toMatchObject({
      cli_wrapper: 'cpx',
      system_prompt: '保持简洁',
      evaluator: 'max_iteration',
      reviewer_enabled: true,
      reviewer_model: 'reviewer-model',
      reviewer_provider_index: 5,
      reviewer_thinking_mode: 'enabled',
      reviewer_thinking_budget_tokens: 4096,
      reviewer_task_goal: '校验输出结构',
    });
  });
});
