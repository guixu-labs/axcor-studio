import sample from '../fixtures/workflowScore.json';
import { launchWorkbench, silentMode, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const runRecord = {
  run_id: 'run-a',
  kind: 'workflow',
  format: 'markdown',
  status: 'completed',
  program_ref: 'workflow.md',
  params: {},
  label: 'workflow.md',
  work_dir: '/tmp/ws',
  max_parallel: null,
  pause_reason: null,
  created_at: '2026-11-03T10:00:00+00:00',
  finished_at: '2026-11-03T10:05:00+00:00',
  reopened_at: null,
  error: null,
  member_count: 1,
  running_count: 0,
};
const otherRunRecord = { ...runRecord, run_id: 'run-b', label: 'Second run' };
const sessionRecord = {
  session_id: 'sess-1',
  role: 'executor',
  context: null,
  state: 'completed',
  stop_reason: null,
  in_flight: false,
};

function startFixtureBackend(
  isReady = () => true,
  isTranscriptReady = () => true,
  graph?: {
    workspace?: string;
    mismatch?: boolean;
    reviewed?: boolean;
    missing?: boolean;
    empty?: boolean;
    exportFailure?: boolean;
    expired?: boolean;
    reviewError?: boolean;
    legacy?: boolean;
  },
): Promise<{ url: string; close: () => void }> {
  const record = graph
    ? { ...runRecord, work_dir: graph.workspace ?? runRecord.work_dir, format: 'graph-yaml@1', member_count: 2 }
    : runRecord;
  const sessions = graph
    ? [{ ...sessionRecord, role: 'tester', session_id: 'test' }, sessionRecord]
    : [sessionRecord];
  const activeMembers = sessions.map(s => ({
    kind: 'session',
    id: 's_' + s.session_id,
    sessionId: 'native-' + s.session_id,
  }));
  const members = [
    ...activeMembers,
    { id: 'm111111111111111111111111', kind: 'session', sessionId: null, location: null, executionState: 'finished' },
    { id: 'm222222222222222222222222', kind: 'session', sessionId: null, location: null, executionState: 'pending' },
  ];
  const manifest = {
    startedAt: record.created_at,
    id: 'run-a',
    kind: 'workflow',
    data: { members, exportDataComplete: true },
  };
  let dirPath: string;
  let exporting = false;
  let importing = 0;
  const server = http.createServer((req, res) => {
    if (graph) {
      const send = (value: unknown) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(value));
      if (req.url === '/api/v1/runs/run-a/export' && req.method === 'POST') {
        exporting = true;
        return send({ task_id: 't' });
      }
      if (req.url === '/api/v1/runs/run-a/export/t') {
        if (graph.exportFailure)
          return send({
            status: 'failed',
            error: 'Bundle export failed: ' + 'transcript source unavailable '.repeat(500),
          });
        const status = exporting ? 'running' : 'done';
        exporting = false;
        return send({ status, done: status === 'running' ? 1 : 2, total: 2 });
      }
      if (req.url === '/api/v1/runs/run-a/export/t/download') {
        res.end(
          execFileSync('python3', [
            '-c',
            `import sys, zipfile
with zipfile.ZipFile(sys.stdout.buffer,'w') as z:
  z.writestr("workflow.json",sys.argv[1])
  z.writestr("sessions/native-test.native/native-test.jsonl","tests passed")
  z.writestr("sessions/native-sess-1.native/native-sess-1.jsonl","main")`,
            JSON.stringify(graph.mismatch ? { ...manifest, startedAt: '2023-01-01T00:00:00Z' } : manifest),
          ]),
        );
        return;
      }
      if (req.url === '/api/ingest/import-bundle' && req.method === 'POST') {
        let body = '';
        req
          .on('data', chunk => (body += chunk))
          .on('end', () => {
            dirPath = JSON.parse(body).dirPath;
            expect(JSON.parse(readFileSync(path.join(dirPath, 'workflow.json'), 'utf8')).data).toEqual(manifest.data);
            importing = 3;
            send({ ok: true, jobId: 'job', runId: 'run-a' });
          });
        return;
      }
      if (req.url === '/api/ingest/import-bundle/status?jobId=job') {
        if (graph.expired) {
          res.statusCode = 404;
          return send({ error: 'Job not found: job', reason: 'job-not-found' });
        }
        expect(readFileSync(path.join(dirPath, 'sessions/native-test.native/native-test.jsonl'), 'utf8')).toBe(
          'tests passed',
        );
        const step = importing ? 'import' : 'done';
        importing--;
        return send({
          job: {
            dirPath,
            jobId: 'job',
            step,
            runId: 'run-a',
            total: 2,
            imported: step === 'done' && !graph.missing ? 2 : 1,
            existing: 0,
            failed: 0,
            missingFile: graph.missing ? 1 : 0,
          },
        });
      }
      if (req.url === '/api/observe/run/run-a/score-export' && req.method === 'GET') {
        if (graph.reviewError)
          return send({
            ...sample,
            run: { ...sample.run, runId: 'run-a' },
            scorecard: null,
            scorecardError: 'Model review failed',
          });
        if (graph.empty)
          return send({
            ...sample,
            run: { ...sample.run, runId: 'run-a' },
            scorecard: null,
            scorecardError: 'empty card',
          });
        const card = sample.scorecard;
        if (graph.legacy)
          return send({
            schema: 'insight-score-export@1',
            version: 1,
            source: { insightVersion: '1.0.9', scorerVersion: 'v2.0', scorecardSchema: 'workflow-scorecard@2' },
            dimensions: sample.dimensions,
            run: { runId: 'run-a', kind: 'workflow', memberCount: 2 },
            members: activeMembers.map((m, i) => ({
              taskId: m.sessionId,
              sessionId: 'row' + i,
              scorecard: {
                schemaVersion: 'workflow-scorecard@2',
                sessionId: 'row' + i,
                computedAt: card.computedAt,
                status: 'completed',
                framework: { ...card.framework, totalScore: i ? 0.6 : 0.8 },
                dimensions: card.dimensions,
                meta: { semanticUsed: false, scorerVersion: 'v2.0' },
              },
            })),
          });
        return send({
          ...sample,
          run: { ...sample.run, runId: 'run-a' },
          scorecard: {
            ...card,
            subject: { kind: 'run', id: 'run-a' },
            framework: { ...card.framework, totalScore: graph.reviewed ? 0.84 : graph.workspace ? 0.78 : 0.35 },
            review: graph.reviewed ? { reviewer: 'llm', completedAt: card.computedAt, outcome: 'completed' } : null,
          },
        });
      }
      if (req.url === '/run/run-a?tab=turns&member=native-test') return res.end('tests passed');
      if (req.url === '/run/run-a?tab=score') return res.end('scorecard');
      if (req.url === '/api/observe/run/run-a')
        return send({
          run: { runId: 'run-a', kind: 'run', import: { sourceDir: dirPath } },
          viewModel: {
            runId: 'run-a',
            nodes: members.map(m => {
              const ref = {
                memberId: m.id,
                kind: m.kind,
                sessionId: m.sessionId,
                session:
                  !m.sessionId || (graph.missing && m.id !== 's_test') ? null : { taskId: m.sessionId, turns: 2 },
              };
              return 'executionState' in m && m.executionState === 'pending'
                ? { pendingMembers: [ref], attempts: [] }
                : { pendingMembers: [], attempts: [{ executeMember: ref, verifyMember: null }] };
            }),
          },
        });
      if (req.url === '/api/ingest/import-file') return send({ imported: true, taskId: 'sdk-session' });
      if (req.url === '/run/solo:sdk-session?tab=turns') return res.end('executor');
      if (req.url === '/run/run-a') return res.end('all members');
    }
    if (req.method === 'GET' && req.url === '/api/v1/auth/status') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ providers: [] }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/sessions') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify([]));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/runs') {
      res.setHeader('Content-Type', 'application/json');
      if (!isReady()) {
        res.writeHead(503).end();
        return;
      }
      res.end(JSON.stringify({ runs: [record, otherRunRecord] }));
      return;
    }
    if (req.url === '/api/observe/data?pageSize=1') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    if (req.method === 'GET' && (req.url === '/api/v1/runs/run-a' || req.url === '/api/v1/runs/run-b')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ run: req.url.endsWith('run-b') ? otherRunRecord : record, sessions }));
      return;
    }
    if (req.method === 'GET' && req.url?.match(/^\/api\/v1\/runs\/run-[ab]\/events/)) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ events: [], next_cursor: 'cursor-1', limit: 200 }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/sessions/sess-1/transcript-source') {
      res.setHeader('Content-Type', 'application/json');
      if (!isTranscriptReady()) {
        res.end(JSON.stringify({ ok: false, error: 'Workflow Controller 尚未生成转录。' }));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          source: 'claude-jsonl',
          sessionId: 'sdk-session',
          filePath: '/local/session.jsonl',
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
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

async function insightLoaded(app: ElectronApplication, url: string): Promise<boolean> {
  return app.evaluate(
    ({ webContents }, target) =>
      webContents.getAllWebContents().some(web => web.getURL() === target && !web.isLoadingMainFrame()),
    url,
  );
}

test('ignores old service preferences when reopening the workbench', async () => {
  const backend = await startFixtureBackend();
  const port = Number(new URL(backend.url).port);
  const args = ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`];
  let app: ElectronApplication | undefined;
  try {
    app = await launchWorkbench({ args, executionUrl: backend.url, insightPort: port });
    const workbench = await workbenchPage(app);
    await workbench.evaluate(() => {
      localStorage.setItem('workbench.executionBackendUrl', JSON.stringify('http://127.0.0.1:1'));
      localStorage.setItem(
        'workbench.serviceStartupSettings',
        JSON.stringify({
          insightPort: 1,
          executionAutoStart: false,
          insightAutoStart: false,
        }),
      );
    });
    await app.close();

    app = await launchWorkbench({ args, executionUrl: backend.url, insightPort: port });
    const reopened = await workbenchPage(app);
    expect(await reopened.evaluate(() => window.executionBackend.insightStatus())).toEqual({ running: true, port });
    expect((await reopened.evaluate(() => window.executionBackend.listRuns())).some(run => run.id === 'run-a')).toBe(
      true,
    );
  } finally {
    await app?.close();
    backend.close();
  }
});

test.describe('insight observability view', () => {
  let app: ElectronApplication;
  let page: Page;
  let fixture: { url: string; close: () => void };
  let insightOrigin: string;

  test.beforeAll(async () => {
    fixture = await startFixtureBackend();
  });

  test.afterAll(() => {
    fixture.close();
  });

  async function launch(backendUrl: string, delayInsight = false): Promise<string> {
    const reservation = http.createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const { port } = reservation.address() as AddressInfo;
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    insightOrigin = `http://127.0.0.1:${port}`;

    const binDir = test.info().outputPath('bin');
    await mkdir(binDir, { recursive: true });
    const home = test.info().outputPath('home');
    const nvmDir = path.join(home, '.nvm');
    const useNvm = delayInsight && process.platform !== 'win32';
    const insightBin = useNvm ? path.join(nvmDir, 'versions', 'node', 'v22.10.0', 'bin') : binDir;
    if (useNvm) {
      await mkdir(insightBin, { recursive: true });
      await symlink(process.execPath, path.join(insightBin, 'node'));
    }
    const readyFile = path.join(binDir, 'insight-ready');
    if (!delayInsight) await writeFile(readyFile, '');
    const script = `#!/usr/bin/env node
const http = require('node:http');
const { existsSync } = require('node:fs');
if (process.argv.length !== 2 || process.env.CONTEXT_NO_BROWSER !== '1') process.exit(1);
http.createServer((req, res) => {
  if (req.url === '/api/observe/data?pageSize=1') {
    if (!existsSync(${JSON.stringify(readyFile)})) {
      res.writeHead(503).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/ingest/import-file') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const { source, sessionId, filePath } = JSON.parse(body);
      if (source !== 'claude-jsonl' || sessionId !== 'sdk-session' || filePath !== '/local/session.jsonl') {
        res.writeHead(422).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ imported: true, sessionId: 'insight-row', taskId: sessionId }));
    });
    return;
  }
  if (req.url === '/' || req.url === '/run/solo:sdk-session?tab=turns') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><h1>CONTEXT INSIGHT FIXTURE</h1>');
    return;
  }
  res.writeHead(404).end();
}).listen(Number(process.env.CONTEXT_INSIGHT_PORT), '127.0.0.1');
`;
    await writeFile(path.join(insightBin, 'context-insight'), script, { mode: 0o755 });
    const diagnostic = [
      'Configuration error',
      '  at load_config (/tmp/controller/config.py:123)'.repeat(65),
      'Invalid hook port',
    ].join('\n');
    await writeFile(
      path.join(binDir, 'workflow-controller'),
      `#!/bin/sh
echo '${diagnostic}' >&2
exit 1
`,
      { mode: 0o755 },
    );
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      executionUrl: backendUrl,
      insightPort: port,
      env: {
        ...process.env,
        ...(useNvm ? { HOME: home, NVM_DIR: nvmDir } : {}),
        PATH: useNvm
          ? [binDir, '/usr/bin', '/bin'].join(path.delimiter)
          : [binDir, process.env.PATH].join(path.delimiter),
      },
    });
    return readyFile;
  }

  test.afterEach(async () => {
    if (app) {
      await app.close();
      await expect
        .poll(() =>
          fetch(insightOrigin).then(
            () => true,
            () => false,
          ),
        )
        .toBe(false);
    }
  });

  test('opens the insight session view for a completed run', async () => {
    await launch(fixture.url);
    page = await workbenchPage(app);
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('option', { name: /Second run/ }).click();
    await page.getByRole('option', { name: /workflow\.md/ }).click();
    await page.getByRole('button', { name: '在 Insight 中查看' }).click();
    await expect.poll(() => insightLoaded(app, insightOrigin + '/run/solo:sdk-session?tab=turns')).toBe(true);
    await expect(page.locator('.insight-pane')).toBeVisible();
    const tabs = page.getByRole('tablist', { name: '已打开的标签页', exact: true });
    await expect(tabs.getByRole('tab')).toHaveCount(4);
    await tabs.getByRole('tab', { name: 'workflow.md', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: 'workflow.md' })).toBeVisible();
    await tabs.getByRole('tab', { name: 'Second run', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: 'Second run' })).toBeVisible();
    const insight = page.getByRole('button', { name: '观测', exact: true });
    await insight.click();
    await expect(page.locator('.insight-pane')).toBeVisible();
    await insight.click();
    await expect(page.locator('.insight-pane')).toBeHidden();
    await expect(page.getByRole('tabpanel', { name: 'Second run' })).toBeVisible();
    await expect(tabs.getByRole('tab', { name: '观测', exact: true })).toBeVisible();
    await insight.click();
    await expect(tabs.getByRole('tab')).toHaveCount(4);
    await expect.poll(() => insightLoaded(app, insightOrigin + '/run/solo:sdk-session?tab=turns')).toBe(true);
    await tabs.getByRole('button', { name: '关闭 观测', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: 'workflow.md' })).toBeVisible();
  });

  test('shows an import error dialog and retries when the transcript is ready', async () => {
    let transcriptReady = false;
    const backend = await startFixtureBackend(undefined, () => transcriptReady);
    try {
      await launch(backend.url);
      page = await workbenchPage(app);
      await page.getByRole('button', { name: '运行配置', exact: true }).click();
      await page.getByRole('option', { name: /workflow\.md/ }).click();
      const run = page.getByRole('tabpanel', { name: 'workflow.md' });
      const button = run.getByRole('button', { name: '在 Insight 中查看' });
      await button.click();
      const error = page.getByRole('dialog', { name: '操作失败', exact: true });
      await expect(error).toHaveAccessibleDescription('Workflow Controller 尚未生成转录。');
      await error.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(button).toBeEnabled();

      transcriptReady = true;
      await button.click();
      await expect.poll(() => insightLoaded(app, insightOrigin + '/run/solo:sdk-session?tab=turns')).toBe(true);
      await expect(error).toBeHidden();
    } finally {
      backend.close();
    }
  });

  test('shows progress and keeps the workbench hidden until Insight is ready', async () => {
    const readyFile = await launch(fixture.url, true);
    page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '连接远程工作区' })).toBeVisible();
    await expect(page.locator('.startup-services')).toHaveCount(0);
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()))
      .toBe(!silentMode());
    const chooserHeight = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds().height,
    );
    await page.getByRole('button', { name: '打开本地工作区' }).click();
    await expect(page.getByRole('heading', { name: 'Axcor Studio', exact: true })).toBeVisible();
    await expect(page.locator('.startup-services li', { hasText: 'Workflow Controller' })).toHaveAttribute(
      'data-phase',
      'ready',
    );
    await expect(page.locator('.startup-services li', { hasText: 'Context Insight' })).toHaveAttribute(
      'data-phase',
      'starting',
    );
    await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');
    await expect(page.locator('.app-shell')).toHaveCount(0);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(window => ({
          visible: window.isVisible(),
          width: window.getContentBounds().width,
          height: window.getContentBounds().height,
        })),
      ),
    ).toEqual([{ visible: !silentMode(), width: 640, height: chooserHeight }]);
    await writeFile(readyFile, '');
    const splash = page;
    page = await workbenchPage(app);
    await expect.poll(() => splash.isClosed()).toBe(true);
    await expect(page.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
    expect(await insightLoaded(app, insightOrigin + '/')).toBe(false);
    await page.locator('.rail-item', { hasText: '观测' }).click();
    await expect.poll(() => insightLoaded(app, insightOrigin + '/')).toBe(true);
    const status = await page.evaluate(() => window.executionBackend.insightStatus());
    expect(status).toEqual({ running: true, port: Number(new URL(insightOrigin).port) });
  });

  test('retries probing and starting services from the startup screen', async () => {
    let ready = false;
    const backend = await startFixtureBackend(() => ready);
    try {
      await launch(backend.url);
      page = await app.firstWindow();
      const initialHeight = await page.evaluate(() => innerHeight);
      await page.getByRole('button', { name: '打开本地工作区' }).click();
      const failedService = page.locator('.startup-services li', { hasText: 'Workflow Controller' });
      await expect(failedService).toHaveAttribute('data-phase', 'failed');
      await expect(failedService).toContainText('进程在启动时退出 · exit 1');
      const details = failedService.locator('small');
      await expect(details).toContainText('Configuration error');
      await expect(details).toContainText('Invalid hook port');
      expect(await details.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect(page.locator('.startup-services li', { hasText: 'Context Insight' })).toHaveAttribute(
        'data-phase',
        'ready',
      );
      await expect(page.locator('.app-shell')).toHaveCount(0);
      await expect(page.locator('.startup-body').getByRole('button')).toHaveText(['重试']);
      await expect(page.locator('input')).toHaveCount(0);
      await expect
        .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds().height))
        .toBe(initialHeight);
      ready = true;
      await failedService.getByRole('button', { name: '重试 Workflow Controller' }).click();
      page = await workbenchPage(app);
      await expect(page.locator('.app-shell')).toBeVisible();
    } finally {
      backend.close();
    }
  });

  test('closes the startup window and stops its local service after a startup failure', async () => {
    const backend = await startFixtureBackend(() => false);
    try {
      await launch(backend.url);
      page = await app.firstWindow();
      await page.getByRole('button', { name: '打开本地工作区' }).click();
      await expect(page.locator('.startup-services li', { hasText: 'Workflow Controller' })).toHaveAttribute(
        'data-phase',
        'failed',
      );
      await expect(page.locator('.startup-services li', { hasText: 'Context Insight' })).toHaveAttribute(
        'data-phase',
        'ready',
      );
      const processExited = new Promise(resolve => app.process().once('exit', resolve));
      await page.getByRole('button', { name: '关闭启动窗口' }).click();
      expect(await processExited).toBe(0);
      await expect
        .poll(() =>
          fetch(insightOrigin).then(
            () => true,
            () => false,
          ),
        )
        .toBe(false);
    } finally {
      backend.close();
    }
  });
});

test('imports both Graph members and opens the full Insight run', async () => {
  const graph = {
    mismatch: true,
    reviewed: false,
    missing: true,
    empty: true,
    exportFailure: false,
    expired: true,
    reviewError: false,
  };
  const backend = await startFixtureBackend(undefined, undefined, graph);
  const app = await launchWorkbench({
    executionUrl: backend.url,
    insightPort: Number(new URL(backend.url).port),
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    await app.evaluate(({ ipcMain }, createdAt) => {
      ipcMain.removeHandler('execution:get-run-evidence');
      ipcMain.handle('execution:get-run-evidence', () => ({
        runId: 'run-a',
        runCreatedAt: createdAt,
        workspaceRoot: '/tmp/ws',
        state: 'ready',
        outcome: 'completed',
        test: {
          status: 'failed',
          command: 'npm test',
          output: 'failure',
          exitCode: 1,
          signal: null,
          timedOut: false,
          truncated: false,
        },
      }));
    }, runRecord.created_at);
    const page = await workbenchPage(app);
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('option', { name: /workflow\.md/ }).click();
    const button = page.getByRole('button', { name: '工作流评测' });
    await expect(button).toBeVisible();
    await page.getByRole('button', { name: '在 Insight 中查看' }).click();
    await expect.poll(() => insightLoaded(app, backend.url + '/run/solo:sdk-session?tab=turns')).toBe(true);
    await page.getByRole('tab', { name: 'workflow.md', exact: true }).click();
    await button.click();
    const error = page.getByRole('dialog');
    await expect(error).toContainText('不匹配');
    expect(await insightLoaded(app, backend.url + '/run/run-a')).toBe(false);
    await error.getByRole('button').click();
    graph.exportFailure = true;
    await button.click();
    await expect(error).toContainText('Bundle export failed');
    expect(
      await error
        .locator('p')
        .evaluate(p => p.scrollHeight > p.clientHeight && getComputedStyle(p).overflowY === 'auto'),
    ).toBe(true);
    await error.getByRole('button').click();
    graph.exportFailure = false;
    graph.mismatch = false;
    await button.click();
    await expect(error).toContainText('Insight 导入任务已失效');
    await error.getByRole('button').click();
    graph.expired = false;
    await button.click();
    await expect(error).toContainText('评测证据不完整');
    await error.getByRole('button').click();
    await expect(page.getByText('评测证据不完整', { exact: true })).toBeVisible();
    await expect(page.getByText('总分 35')).toHaveCount(0);
    await page.getByRole('button', { name: '会话证据 s_test' }).click();
    await expect.poll(() => insightLoaded(app, backend.url + '/run/run-a?tab=turns&member=native-test')).toBe(true);
    await page.getByRole('tab', { name: 'workflow.md', exact: true }).click();
    graph.missing = false;
    await button.click();
    await expect(page.getByRole('button', { name: 'Controller 导出中 1/2' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Insight 导入中 1/2' })).toBeDisabled();
    await expect(error).toContainText('empty card');
    await error.getByRole('button').click();
    graph.empty = false;
    graph.exportFailure = true;
    await button.click();
    await expect.poll(() => insightLoaded(app, backend.url + '/run/run-a?tab=score')).toBe(true);
    const back = page.getByRole('tab', { name: 'workflow.md', exact: true });
    await back.click();
    const summary = page.getByRole('region', { name: '评分摘要' });
    for (const value of ['规则评分 35', '模型评审 未发起', '完成度 无法判定', '行为可信 100', '质量 这类任务'])
      await expect(summary).toContainText(value);
    const breakdown = summary.getByText('评分依据 · 覆盖度 35%');
    await breakdown.click();
    await expect(summary.getByText('100 × 35% ≈ 35')).toBeVisible();
    await expect(summary.getByRole('row').filter({ hasText: '行为可信' })).toContainText('17.5');
    await breakdown.click();
    await summary.getByRole('button', { name: '完整评分卡' }).click();
    await expect(page.locator('.insight-pane')).toBeVisible();
    graph.reviewError = true;
    await back.click();
    await expect(error).toContainText('Model review failed');
    await error.getByRole('button').click();
    await expect(summary).not.toContainText('验收');
    await expect(summary).toContainText('规则评分 35');
    graph.reviewError = false;
    await summary.getByRole('button', { name: '完整评分卡' }).click();
    await expect(page.locator('.insight-pane')).toBeVisible();
    graph.reviewed = true;
    await back.click();
    await expect(summary).toContainText('总分 84');
    await expect(summary).toContainText('模型评审 已完成');
    await expect(summary).toContainText('规则评分 35');
    await summary.getByRole('button', { name: '会话证据 s_test' }).click();
    await expect.poll(() => insightLoaded(app, backend.url + '/run/run-a?tab=turns&member=native-test')).toBe(true);
  } finally {
    await app.close();
    backend.close();
  }
});

test('experiment keeps 78 after review until a successful explicit update', async () => {
  const workspace = test.info().outputPath('workspace');
  await mkdir(workspace, { recursive: true });
  const graph = { workspace, reviewed: false, reviewError: false, legacy: false };
  const backend = await startFixtureBackend(undefined, undefined, graph);
  const app = await launchWorkbench({
    workspace,
    executionUrl: backend.url,
    insightPort: Number(new URL(backend.url).port),
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('运行配置').click();
    await page.getByRole('option', { name: /workflow\.md/ }).click();

    await button('工作流评测').click();
    await expect.poll(() => insightLoaded(app, backend.url + '/run/run-a?tab=score')).toBe(true);
    graph.reviewed = true;
    await page.getByRole('tab', { name: 'workflow.md', exact: true }).click();
    await expect(page.getByRole('region', { name: '评分摘要' })).toContainText('总分 84');
    const experiments = await page.evaluate(() => window.executionBackend.listLocalExperiments());
    expect(experiments).toHaveLength(1);
    expect(experiments[0].scoreSnapshot?.total).toBe(78);
    await button('实验').click();
    const row = page.locator('.version-experiment-row');
    await expect(row).toBeVisible();
    await page.getByText('列设置', { exact: true }).click();
    await page.getByRole('checkbox', { name: '评测状态' }).check();
    await page.getByText('列设置', { exact: true }).click();
    await button('筛选评测状态').click();
    const filter = page.getByRole('dialog');
    await filter.getByRole('checkbox', { name: '规则评分' }).check();
    await button('应用').click();
    await expect(row).toContainText('规则评分 78');
    await row.click();
    const report = page.locator('.experiment-report:visible');
    await expect(report).toContainText('规则评分 78');
    await button('查看当前评分卡').click();
    await expect(page.locator('.insight-pane')).toBeVisible();
    await page.getByRole('tab', { name: '实验列表' }).click();
    await row.click();
    graph.reviewError = true;
    await button('更新评分快照').click();
    const error = page.getByRole('dialog');
    await expect(error).toContainText('Model review failed');
    await error.getByRole('button').click();
    await expect(report).toContainText('规则评分 78');
    graph.reviewError = false;
    await button('更新评分快照').click();
    await expect(report).toContainText('总分 84');
    await page.getByRole('tab', { name: '实验列表' }).click();
    await expect(row).toHaveCount(0);
    await button('评测状态 规则评分').click();
    await filter.getByRole('checkbox', { name: '模型评审 · 已完成' }).check();
    await button('应用').click();
    await expect(row).toContainText('总分 84');
    graph.legacy = true;
    await row.click();
    await button('更新评分快照').click();
    await expect(report).toContainText('成员均分 70');
    await page.getByRole('tab', { name: '实验列表' }).click();
    await expect(row).toContainText('成员均分 70');
  } finally {
    await app.close();
    backend.close();
  }
});
