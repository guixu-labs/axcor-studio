import { summaryPrefix, type SummaryCache } from '../../src/renderer/workbench/experimentCache';
import sample from '../fixtures/workflowScore.json';
import { test, expect } from '@playwright/test';
import type { BrowserWindow } from 'electron';
import type { ElectronApplication, Page } from 'playwright';
import { chmod, mkdir, readFile, readdir, realpath, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { confirmRun, selectFileMenuItem, launchWorkbench, silentMode, workbenchPage } from './launch';

test('opens an SSH workspace, saves and runs remotely, then reconnects with its draft and log cursor', async () => {
  test.setTimeout(90_000);
  await exerciseRemoteWorkspace(false);
});

test('opens a Docker workspace with an SSH password and routes files, runs and Insight', async () => {
  test.setTimeout(90_000);
  await exerciseRemoteWorkspace(true);
});

async function checkStartupWithCache(page: Page): Promise<SummaryCache[]> {
  await expect(page.getByRole('region', { name: '最近打开' })).toBeVisible();
  await expect(page.getByText('离线实验摘要')).toHaveCount(0);
  const caches = await page.evaluate(
    prefix =>
      Object.keys(localStorage)
        .filter(key => key.startsWith(prefix))
        .map(key => JSON.parse(localStorage.getItem(key)!)),
    summaryPrefix,
  );
  expect(JSON.stringify(caches)).not.toContain('generated.txt');
  return caches;
}

async function submitRemoteWorkspace(form: Page): Promise<void> {
  try {
    await form.getByRole('button', { name: '连接', exact: true }).click();
  } catch (error) {
    // The app can close the connection form before Playwright finishes the click.
    if (
      !form.isClosed() ||
      !(error instanceof Error) ||
      !error.message.includes('Target page, context or browser has been closed')
    ) {
      throw error;
    }
  }
  await expect.poll(() => form.isClosed()).toBe(true);
}

async function exerciseRemoteWorkspace(docker: boolean): Promise<void> {
  const python = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
  test.skip(process.platform === 'win32' || python.status !== 0, 'The SSH fixture uses the Python file helper.');
  const git = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' });
  test.skip(git.status !== 0, 'The remote workspace fixture needs Git.');
  const scratch = test.info().outputPath();
  const workspace = path.join(await realpath(path.dirname(scratch)), path.basename(scratch), 'remote workspace');
  const bin = path.join(scratch, 'bin');
  const sshDir = path.join(scratch, '.ssh');
  const pidFile = path.join(scratch, 'ssh.pid');
  const dockerState = path.join(scratch, 'docker-state');
  const containerId = 'a'.repeat(64);
  const otherContainerId = 'b'.repeat(64);
  const password = "fixture 'quoted' $password \\ test";
  const insightPidFile = path.join(scratch, 'insight.pid');
  const controllerPidFile = path.join(scratch, 'controller.pid');
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(sshDir, { recursive: true }),
  ]);
  await symlink(python.stdout.trim(), path.join(bin, 'python3'));
  await symlink(git.stdout.trim(), path.join(bin, 'git'));
  if (docker) {
    await writeFile(dockerState, 'missing');
    await writeFile(
      path.join(bin, 'docker'),
      `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const state = readFileSync(${JSON.stringify(dockerState)}, 'utf8');
if (state === 'missing') { console.error('docker: command not found'); process.exit(127); }
if (state === 'denied') {
  console.error('permission denied connecting to the Docker daemon ' + '/var/run/docker.sock'.repeat(42));
  process.exit(1);
}
if (args[0] === 'ps') {
  if (!args.includes('--no-trunc') || !args.includes('status=running')) process.exit(2);
  const otherHost = process.env.FIXTURE_HOST === 'lab';
  console.log(JSON.stringify({
    ID: otherHost || state === 'replaced' ? ${JSON.stringify(otherContainerId)} : ${JSON.stringify(containerId)},
    Names: otherHost ? 'other-container' : 'dev-container',
    Image: 'axcor/test:latest',
  }));
  process.exit(0);
}
if (args[0] !== 'exec' || args[1] !== '-i' || args[2] !== ${JSON.stringify(containerId)}) process.exit(3);
if (state === 'replaced') { console.error('Error response from daemon: No such container'); process.exit(1); }
if (args[5].includes('runpy.run_path')) writeFileSync(${JSON.stringify(pidFile)}, process.env.FIXTURE_SSH_PID);
const child = spawn(args[3], args.slice(4), { stdio: 'inherit' });
child.on('exit', code => process.exit(code ?? 1));
`,
      { mode: 0o755 },
    );
  }
  const installedHelpers = path.join(scratch, '.local', 'share', 'axcor-studio', 'helpers');
  const sshConfig = path.join(sshDir, 'config');
  const originalSshConfig = 'Include team.conf\nHost *\n  ServerAliveInterval 10\n';
  await writeFile(sshConfig, originalSshConfig);
  await writeFile(path.join(sshDir, 'team.conf'), 'Host fixture\n  HostName fixture.example\n');
  const file = path.join(workspace, 'workflow.yaml');
  await writeFile(file, 'name: initial\n');
  await mkdir(path.join(workspace, 'nested'));
  await mkdir(path.join(workspace, 'folder-menu', 'child'), { recursive: true });
  await writeFile(path.join(workspace, 'folder-menu', 'child', 'leaf.txt'), 'leaf');
  await writeFile(path.join(workspace, 'nested', 'existing.txt'), 'existing');
  // Exercise the desktop SSH process boundary with the real file helper and a
  // TCP forwarder. A real host and SSH credentials are not required in CI.
  const ssh = path.join(bin, 'ssh');
  await writeFile(
    ssh,
    `#!${process.execPath}
const { spawn, spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const net = require('node:net');
const args = process.argv.slice(2);
const docker = ${docker};
const host = args[0] === '-G' ? args.at(-1) : args.at(-2);
if (!['fixture', 'lab'].includes(host)) process.exit(2);
if (args[0] === '-G') {
  console.log('user fixture-user\\nhostname ' + host + '.example');
  process.exit(0);
}
if (!args.includes('StrictHostKeyChecking=yes')) process.exit(2);
if (docker) {
  if (!args.includes('BatchMode=no') || !args.includes('PreferredAuthentications=password')
      || process.env.SSH_ASKPASS_REQUIRE !== 'force') process.exit(2);
  const secret = ${JSON.stringify(password)};
  if ([...args, ...Object.values(process.env)].some(value => value.includes(secret))) process.exit(2);
  const askpass = process.env.SSH_ASKPASS;
  const refused = spawnSync(askpass, ["fixture-user@jump.example's password: "], { encoding: 'utf8' });
  if (refused.status !== 1 || refused.stdout) process.exit(2);
  const result = spawnSync(askpass, ["fixture-user@" + host + ".example's password: "], { encoding: 'utf8' });
  if (result.status !== 0 || result.stdout !== secret + '\\n') {
    console.error('Permission denied (password).');
    process.exit(255);
  }
} else if (!args.includes('BatchMode=yes')) process.exit(2);
if (docker ? !args.at(-1).startsWith('docker ') : !args.at(-1).startsWith('python3 -c ')) process.exit(2);
const forwards = args.flatMap((arg, index) => arg === '-L' ? [args[index + 1]] : []);
const directoryRequest = args.at(-1).includes('mode, path = sys.argv');
if (forwards.length !== (docker || directoryRequest ? 0 : 2)) process.exit(3);
Promise.all(forwards.map(forward => new Promise(resolve => {
  const [localHost, localPort, remoteHost, remotePort] = forward.split(':');
  const listener = net.createServer(socket => {
    const target = net.connect(Number(remotePort), remoteHost);
    socket.pipe(target).pipe(socket);
    socket.on('error', () => target.destroy());
    target.on('error', () => socket.destroy());
    socket.on('close', () => target.destroy());
    target.on('close', () => socket.destroy());
  });
  listener.listen(Number(localPort), localHost, resolve);
}))).then(() => {
  if (!docker && !directoryRequest) writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  const helper = spawn('/bin/sh', ['-c', args.at(-1)], {
    stdio: 'inherit',
    env: {
      ...process.env, HOME: ${JSON.stringify(scratch)},
      TMPDIR: ${JSON.stringify(scratch)}, PATH: ${JSON.stringify(bin)},
      GIT_CEILING_DIRECTORIES: ${JSON.stringify(scratch)},
      XDG_DATA_HOME: ${JSON.stringify(path.join(scratch, '.local', 'share'))},
      FIXTURE_HOST: args.at(-2), FIXTURE_SSH_PID: String(process.pid),
    },
  });
  helper.on('exit', code => process.exit(code ?? 1));
});
`,
  );
  await chmod(ssh, 0o755);
  const npmPrefix = path.join(scratch, 'npm-global');
  const npmBin = path.join(npmPrefix, 'bin');
  await mkdir(npmBin, { recursive: true });
  await symlink(process.execPath, path.join(bin, 'node'));
  await writeFile(path.join(bin, 'npm'), '#!/bin/sh\nprintf "%s\\n" "$HOME/npm-global"\n', { mode: 0o755 });
  const receipt = path.join(scratch, 'bundle-path');
  const members = ['executor', 'test'].map(id => ({ id: 's_' + id, kind: 'session', sessionId: 'native-' + id }));
  const insight = path.join(npmBin, 'context-insight');
  await writeFile(
    insight,
    `#!/usr/bin/env node
const http = require('node:http');
const { writeFileSync } = require('node:fs');
const runId = 'graph-remote';
const members = ${JSON.stringify(members)};
let dirPath;
let unavailable = true;
if (process.env.CONTEXT_NO_BROWSER !== '1') process.exit(2);
http.createServer((request, response) => {
  const send = data => response.end(JSON.stringify(data));
  if (request.url === '/api/ingest/import-bundle') {
    let body = '';
    request.on('data', chunk => body += chunk);
    request.on('end', () => {
      dirPath = JSON.parse(body).dirPath;
      writeFileSync(${JSON.stringify(receipt)}, dirPath);
      const data = require('node:fs').readFileSync(dirPath + '/sessions/native-test.native/native-test.jsonl','utf8');
      send({ok:data==='tests passed', jobId:'job', runId});
    });
    return;
  }
  if (request.url === '/api/ingest/import-bundle/status?jobId=job')
    return send({job:{dirPath,jobId:'job',runId,step:'done',total:2,imported:2,existing:0,failed:0,missingFile:0}});
  if (request.url === '/api/observe/run/graph-remote') {
    const pendingMembers = members.map(m => ({...m, memberId:m.id, session:{taskId:m.sessionId, turns:2}}));
    return send({run:{runId,kind:'run',import:{sourceDir:dirPath}},
      viewModel:{runId,nodes:[{pendingMembers,attempts:[]}]}});
  }
  if (request.url === '/api/observe/run/graph-remote/score-export') {
    if (unavailable) { unavailable=false; return response.writeHead(503).end(); }
    return send(${JSON.stringify(sample).replaceAll(sample.run.runId, 'graph-remote')});
  }
  if (request.url === '/api/observe/data?pageSize=1') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ items: [] }));
    return;
  }
  if (request.method === 'GET' && request.url === '/api/observe/stats?taskId=sdk-remote') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ taskId: 'sdk-remote' }));
    return;
  }
  response.setHeader('content-type', 'text/html');
  response.end('<h1>Remote Insight</h1>');
}).listen(Number(process.env.CONTEXT_INSIGHT_PORT), '127.0.0.1', () => {
  writeFileSync(${JSON.stringify(insightPidFile)}, String(process.pid));
});
`,
  );
  await chmod(insight, 0o755);
  const insightReservation = net.createServer();
  await new Promise<void>(resolve => insightReservation.listen(0, '127.0.0.1', resolve));
  const insightPort = String((insightReservation.address() as AddressInfo).port);
  const occupied = http.createServer((_request, response) => response.writeHead(503).end());
  await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const controllerPort = String((occupied.address() as AddressInfo).port);
  await new Promise<void>(resolve => insightReservation.close(() => resolve()));
  const closeOccupied = async (): Promise<void> => {
    if (!occupied.listening) return;
    occupied.closeAllConnections();
    await new Promise<void>(resolve => occupied.close(() => resolve()));
  };
  const posts: Record<string, unknown>[] = [];
  const cursors: Array<string | null> = [];
  let stopped = false;
  let sessionStarted = false;
  const run = {
    run_id: 'graph-remote',
    kind: 'workflow',
    format: 'graph-yaml@1',
    status: 'running',
    program_ref: 'workflow.yaml',
    label: 'Remote Graph',
    work_dir: workspace,
    params: {},
    created_at: '2026-11-12T01:00:00Z',
    member_count: 1,
    running_count: 1,
  };
  const isolated = {
    ...run,
    run_id: 'isolated',
    label: 'Isolated',
    status: 'completed',
    running_count: 0,
    work_dir: '',
  };
  const session = {
    id: 'session-remote',
    native_session_id: 'sdk-remote',
    name: 'Remote session',
    project_dir: workspace,
    state: 'running',
    created_at_iso: run.created_at,
  };
  const server = http.createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    const reply = (value: unknown): void => {
      response.end(JSON.stringify(value));
    };
    const url = new URL(request.url ?? '/', 'http://fixture');
    const current = stopped ? { ...run, status: 'stopped' } : run;
    if (url.pathname === '/api/v1/runs/graph-remote/export') return reply({ task_id: 'ticket' });
    if (url.pathname === '/api/v1/runs/graph-remote/export/ticket') return reply({ status: 'done' });
    if (url.pathname === '/api/v1/runs/graph-remote/export/ticket/download') {
      const manifest = {
        id: run.run_id,
        kind: 'workflow',
        startedAt: run.created_at,
        data: { members, exportDataComplete: true },
      };
      response.end(
        execFileSync('python3', [
          '-c',
          `
import sys,zipfile
with zipfile.ZipFile(sys.stdout.buffer,'w') as z:
    z.writestr('workflow.json',sys.argv[1])
    for name in ['native-test','native-executor']:
        z.writestr('sessions/'+name+'.native/'+name+'.jsonl','tests passed')
`,
          JSON.stringify(manifest),
        ]),
      );
      return;
    }
    if (request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (url.pathname === '/api/v1/runs') {
        const input = JSON.parse(Buffer.concat(chunks).toString());
        if (input.work_dir !== workspace) {
          isolated.work_dir = input.work_dir;
          isolated.program_ref = input.program_path;
          await writeFile(path.join(input.work_dir, 'generated.txt'), 'generated');
          reply({ run_id: isolated.run_id });
          return;
        }
        posts.push(input);
        reply({ run_id: run.run_id });
        return;
      }
      if (url.pathname === '/api/v1/sessions/start') {
        posts.push(JSON.parse(Buffer.concat(chunks).toString()));
        sessionStarted = true;
        reply({ session_id: session.id });
        return;
      }
      if (url.pathname === '/api/v1/runs/graph-remote/stop') {
        stopped = true;
        reply({ accepted: true });
        return;
      }
    } else {
      if (url.pathname === '/api/v1/runs') {
        reply({ runs: [...(posts.length ? [current] : []), ...(isolated.work_dir ? [isolated] : [])] });
        return;
      }
      if (url.pathname === '/api/v1/runs/isolated') {
        reply({ run: isolated, sessions: [] });
        return;
      }
      if (url.pathname === '/api/v1/runs/isolated/events') {
        reply({ events: [], next_cursor: '', limit: 200 });
        return;
      }
      if (url.pathname === '/api/v1/runs/graph-remote') {
        reply({ run: current, sessions: [{ session_id: 'executor' }, { session_id: 'test' }] });
        return;
      }
      if (url.pathname === '/api/v1/runs/graph-remote/events') {
        const cursor = url.searchParams.get('cursor');
        cursors.push(cursor);
        reply({
          next_cursor: 'first-event',
          limit: 200,
          events: cursor
            ? []
            : [
                {
                  id: 1,
                  run_id: run.run_id,
                  timestamp: run.created_at,
                  event_type: 'process_output',
                  data: { message: 'server-log' },
                  source: 'run_events',
                },
              ],
        });
        return;
      }
      if (url.pathname === '/api/v1/sessions') {
        reply(sessionStarted ? [session] : []);
        return;
      }
      if (url.pathname === '/api/v1/sessions/session-remote') {
        reply(session);
        return;
      }
      if (url.pathname === '/api/v1/events') {
        reply({ cursor: 'session-event', events: [] });
        return;
      }
      if (url.pathname === '/api/v1/auth/status') {
        reply({ providers: [{ index: 1, status: 'active', runtime: 'claude_sdk', model: 'fixture-model' }] });
        return;
      }
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const controller = path.join(bin, 'workflow-controller');
  const healthyController = path.join(bin, 'workflow-controller-ready');
  await writeFile(
    healthyController,
    `#!${process.execPath}
const net = require('node:net');
const { writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
if (args[0] !== 'serve' || args[1] !== '--host' || args[2] !== '127.0.0.1'
    || process.env.WORKFLOW_CONTROLLER_INSIGHT_PORT !== undefined
    || args.length !== 5 || port !== ${Number(controllerPort)}) process.exit(2);
net.createServer(socket => {
  const target = net.connect(${(server.address() as AddressInfo).port}, '127.0.0.1');
  socket.pipe(target).pipe(socket);
  socket.on('error', () => target.destroy());
  target.on('error', () => socket.destroy());
  socket.on('close', () => target.destroy());
  target.on('close', () => socket.destroy());
}).listen(port, '127.0.0.1', () => writeFileSync(${JSON.stringify(controllerPidFile)}, String(process.pid)));
`,
    { mode: 0o755 },
  );
  const env = { ...process.env, HOME: scratch, PATH: bin + path.delimiter + (process.env.PATH ?? '') };
  const launch = () =>
    launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${path.join(scratch, 'profile')}`],
      executionUrl: 'http://127.0.0.1:1',
      insightPort: 1,
      env,
    });
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    const startup = await app.firstWindow();
    const remoteWindow = app.waitForEvent('window');
    await expect(startup.getByText(/SSH 主机或 Docker 容器/)).toBeVisible();
    await startup.getByRole('button', { name: '连接远程工作区' }).click();
    const form = await remoteWindow;
    await expect(form.getByRole('main', { name: '打开远程工作区' })).toBeVisible();
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
    await expect(form).toHaveTitle('打开远程工作区');
    const nativeWindow = await app.browserWindow(form);
    await expect.poll(() => nativeWindow.evaluate((child: BrowserWindow) => child.isVisible())).toBe(!silentMode());
    expect(
      await nativeWindow.evaluate((child: BrowserWindow) => ({
        hasParent: Boolean(child.getParentWindow()),
        modal: child.isModal(),
        movable: child.isMovable(),
      })),
    ).toEqual({ hasParent: true, modal: false, movable: true });
    if (process.platform === 'darwin') {
      expect(
        await nativeWindow.evaluate((child: BrowserWindow) => {
          const parent = child.getParentWindow()!;
          const parentPosition = parent.getPosition();
          const [x, y] = child.getPosition();
          child.setPosition(x + 24, y);
          return {
            offset: child.getPosition()[0] - x,
            parentMoved: parent.getPosition().some((value, index) => value !== parentPosition[index]),
          };
        }),
      ).toEqual({ offset: 24, parentMoved: false });
    }
    const fitsWindow = () => form.locator('#root').evaluate(root => root.scrollHeight <= root.clientHeight);
    await expect.poll(fitsWindow).toBe(true);
    await expect(form.getByRole('button', { name: '连接', exact: true })).toBeInViewport();
    const configuredHosts = form.getByLabel('SSH 配置中的主机');
    await expect(configuredHosts.locator('option')).toHaveText(['选择已配置的主机', 'fixture']);
    const manual = form.getByRole('button', { name: '手动输入' });
    const preset = form.getByRole('button', { name: '已有配置' });
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
    await manual.click();
    await expect(configuredHosts).toHaveCount(0);
    const hostInput = form.locator('input#remote-host');
    await hostInput.click();
    await expect(hostInput).toBeFocused();
    await form.keyboard.type('ubuntu@lab.example');
    await expect(hostInput).toHaveValue('ubuntu@lab.example');
    await form.getByLabel('SSH 端口', { exact: true }).fill('2222');
    await form.locator('summary', { hasText: '保存到 SSH 配置' }).click();
    await expect.poll(fitsWindow).toBe(true);
    await form.getByLabel('SSH 别名').fill('lab');
    await form.getByRole('button', { name: '保存到 SSH 配置' }).click();
    await expect(configuredHosts).toHaveValue('lab');
    const updatedConfig = await readFile(sshConfig, 'utf8');
    expect(updatedConfig).toContain('Host lab\n  HostName lab.example\n  User ubuntu\n  Port 2222');
    expect(updatedConfig.endsWith(originalSshConfig)).toBe(true);
    await configuredHosts.selectOption('fixture');
    await expect(hostInput).toHaveCount(0);
    await expect(form.locator('.remote-route')).toContainText('fixture');
    if (docker) {
      await form.getByRole('button', { name: 'Docker 容器', exact: true }).click();
      await manual.click();
      await form.getByLabel('SSH 宿主机').fill('ubuntu@server.example');
      await expect(form.locator('.remote-route')).toContainText('ubuntu@server.example');
      await preset.click();
      await expect(configuredHosts).toHaveValue('fixture');
      await form.getByLabel('认证方式').selectOption('password');
      const passwordField = form.getByLabel('SSH 密码', { exact: true });
      const load = form.getByRole('button', { name: '加载容器', exact: true });
      const container = form.getByLabel('Docker 容器', { exact: true });
      await expect
        .poll(async () => {
          const [buttonBounds, selectBounds] = await Promise.all([load.boundingBox(), container.boundingBox()]);
          return buttonBounds?.height === 28 && buttonBounds.height === selectBounds?.height;
        })
        .toBe(true);
      await expect(load).toBeDisabled();
      await passwordField.fill('wrong-password');
      await load.click();
      await expect(form.getByRole('alert')).toContainText('Permission denied (password).');
      await passwordField.fill(password);
      await load.click();
      await expect(form.getByRole('alert')).toContainText('docker: command not found');
      await writeFile(dockerState, 'denied');
      await load.click();
      const longError = form.getByRole('alert');
      await expect(longError).toContainText('permission denied');
      await expect(longError).not.toContainText(password);
      expect(await longError.evaluate(e => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth)).toBe(
        true,
      );
      await expect(load).toBeEnabled();
      await writeFile(dockerState, 'running');
      await load.click();
      await expect(container.locator('option').last()).toHaveText('dev-container · axcor/test:latest · aaaaaaaaaaaa');
      await container.selectOption(containerId);
      await configuredHosts.selectOption('lab');
      await expect(container).toHaveValue('');
      await expect(passwordField).toHaveValue('');
      await passwordField.fill(password);
      await load.click();
      await expect(container.locator('option').last()).toContainText('other-container');
      await configuredHosts.selectOption('fixture');
      await expect(container).toHaveValue('');
      await passwordField.fill(password);
      await load.click();
      await container.selectOption(containerId);
      await expect.poll(fitsWindow).toBe(true);
    }
    if (!docker) {
      await manual.click();
      await hostInput.fill('fixture');
    }
    await form.getByLabel(docker ? '容器内目录' : '远程目录').fill(docker ? workspace + '/missing' : workspace);
    const advanced = form.locator('summary', { hasText: '高级设置' });
    const controllerField = form.getByLabel('Controller 端口');
    const insightField = form.getByLabel('远程 Insight 端口');
    await expect(controllerField).toBeHidden();
    await advanced.click();
    await expect(controllerField).toHaveValue('18600');
    await expect(insightField).toHaveValue('21025');
    await controllerField.fill('65536');
    await advanced.click();
    await form.getByRole('button', { name: '连接', exact: true }).click();
    await expect(controllerField).toBeFocused();
    await expect(form.getByRole('alert')).toContainText('65535');
    await controllerField.fill(controllerPort);
    await insightField.fill(controllerPort);
    await form.getByRole('button', { name: '连接', exact: true }).click();
    await expect(insightField).toBeFocused();
    await expect(form.getByRole('alert')).toContainText('不同');
    await insightField.fill(insightPort);
    await advanced.click();
    await expect(advanced).toContainText('已修改服务端口');
    if (docker) {
      await form.getByRole('button', { name: '连接', exact: true }).click();
      await expect(form.getByRole('alert')).toContainText('No such file or directory');
      await expect(form.getByLabel('SSH 密码', { exact: true })).toHaveValue(password);
      await form.getByRole('button', { name: '浏览', exact: true }).click();
      await expect(form.getByRole('button', { name: 'workflow.yaml/' })).toHaveCount(0);
      await form.getByRole('button', { name: 'nested/', exact: true }).click();
      await expect(form.getByText('没有子目录')).toBeVisible();
      await form.getByRole('button', { name: '上级目录' }).click();
      await form.getByRole('button', { name: '选择此目录' }).click();
      await expect(form.getByLabel('容器内目录')).toHaveValue(workspace);
    }
    await submitRemoteWorkspace(form);
    const controllerRow = startup.locator('.startup-services li', { hasText: 'Workflow Controller' });
    const retry = controllerRow.getByRole('button', { name: '重试 Workflow Controller' });
    await expect(controllerRow).toContainText('端口已被占用 · ' + controllerPort);
    const [installedHelper] = await readdir(installedHelpers);
    const helperPath = path.join(installedHelpers, installedHelper);
    expect(await readFile(helperPath, 'utf8')).toBe(
      (await readFile('remote/axcor-workspace-helper', 'utf8')).replace(
        '# EXPERIMENTS',
        await readFile('remote/experiments.py', 'utf8'),
      ),
    );
    const helperInode = (await stat(helperPath)).ino;
    await closeOccupied();
    await retry.click();
    await expect(controllerRow).toContainText('找不到启动命令或解释器，请检查安装和 PATH · workflow-controller');

    await writeFile(controller, '#!/bin/sh\nexit 7\n', { mode: 0o755 });
    await retry.click();
    await expect(controllerRow).toContainText('进程在启动时退出');
    await expect(controllerRow).toContainText(`controller-${controllerPort}.log`);

    await rename(healthyController, controller);
    await retry.click();
    const page = await workbenchPage(app, false);
    const menu = page.locator('[aria-controls="workspace-menu"]');
    await menu.click();
    await page.getByText('切换文件夹…', { exact: true }).click();
    const picker = page.getByRole('dialog', { name: '打开远程文件夹' });
    const remotePath = picker.getByRole('textbox', { name: '远程路径' });
    await expect(remotePath).toHaveValue(workspace);
    await remotePath.fill(workspace + '/does-not-exist');
    await remotePath.press('Enter');
    await expect(picker.getByRole('alert')).toContainText('does-not-exist');
    await expect(remotePath).toHaveValue(workspace + '/does-not-exist');
    await remotePath.fill(path.dirname(workspace) + '/');
    await remotePath.press('Enter');
    await expect(remotePath).toHaveValue(path.dirname(workspace));
    await picker.getByRole('button', { name: 'remote workspace', exact: true }).click();
    await expect(remotePath).toHaveValue(workspace);
    await picker.getByText('上一级').click();
    await expect(picker.getByRole('button', { name: 'remote workspace', exact: true })).toBeVisible();
    await picker.getByText('取消').click();
    await expect(menu).toHaveAttribute('title', workspace);
    await page.getByRole('button', { name: '版本', exact: true }).click();
    const versions = page.getByRole('complementary', { name: '版本', exact: true });
    await versions.getByRole('button', { name: '初始化 Git', exact: true }).click();
    await expect(versions.getByRole('status')).toContainText('当前分支还没有提交');
    expect((await stat(path.join(workspace, '.git'))).isDirectory()).toBe(true);
    const workspaceGit = (...args: string[]) =>
      execFileSync(git.stdout.trim(), ['-C', workspace, ...args], { encoding: 'utf8' }).trim();
    workspaceGit('config', 'user.name', 'Fixture');
    workspaceGit('config', 'user.email', 'fixture@example.test');
    await versions.getByRole('button', { name: '版本历史', exact: true }).click();
    const content = page.locator('.app-content');
    await expect(content).toBeVisible();
    const historyBounds = await content.boundingBox();
    await versions.getByRole('button', { name: '变更', exact: true }).click();
    await expect(content).toBeVisible();
    expect(await content.boundingBox()).toEqual(historyBounds);
    await expect(versions.getByRole('button', { name: '保存版本', exact: true })).toBeInViewport();
    const stageFile = versions.getByRole('button', { name: '暂存文件 workflow.yaml', exact: true });
    await stageFile.click();
    await versions.getByRole('button', { name: '取消暂存文件 workflow.yaml', exact: true }).click();
    await expect(stageFile).toBeEnabled();
    expect(workspaceGit('diff', '--cached', '--name-only')).toBe('');
    expect(await readFile(file, 'utf8')).toBe('name: initial\n');
    workspaceGit('add', '.');
    workspaceGit('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'first');
    workspaceGit('tag', 'remote-release');
    workspaceGit(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '--allow-empty',
      '-qm',
      'second',
    );
    const branch = workspaceGit('symbolic-ref', '--short', 'HEAD');
    const head = workspaceGit('rev-parse', 'HEAD');
    const workbench = page.getByRole('button', { name: '文件', exact: true });
    const openVersion = async (name: string): Promise<string | undefined> => {
      await versions.getByRole('button', { name: '版本历史', exact: true }).click();
      await versions.getByRole('button', { name: '刷新版本' }).click();
      await versions.getByRole('radio', { name, exact: true }).check();
      await versions.getByRole('button', { name: '检出到编辑区' }).click();
      await expect(workbench).toHaveAttribute('aria-current', 'page');
      return page.evaluate(async () => (await window.workbench.getWorkspace())?.root);
    };
    const switchToVersions = () => page.getByRole('button', { name: '版本', exact: true }).click();
    const versionRoot = await openVersion('remote-release');
    expect(versionRoot).toBeTruthy();
    expect(versionRoot).not.toBe(workspace);
    expect(await readFile(path.join(versionRoot!, 'workflow.yaml'), 'utf8')).toBe('name: initial\n');
    expect(workspaceGit('rev-parse', 'HEAD')).toBe(head);
    await switchToVersions();
    expect(await openVersion(branch)).toBe(workspace);
    await switchToVersions();
    expect(await openVersion('remote-release')).toBe(versionRoot);
    await switchToVersions();
    expect(await openVersion(branch)).toBe(workspace);
    const explorer = page.getByRole('complementary', { name: '工作区', exact: true });
    const folder = explorer.getByRole('button', { name: 'nested', exact: true });
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('tab')).toHaveCount(0);
    await explorer.getByRole('button', { name: 'workflow.yaml', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'workflow.yaml' })).toBeVisible();
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('tab', { name: '图模式', exact: true }).click();
    const configuration = page.getByRole('button', { name: '运行配置', exact: true });
    await expect(configuration).toHaveAttribute('aria-expanded', 'true');
    const isolation = page.getByRole('radio', { name: '隔离工作区运行' });
    await expect(isolation).toBeChecked();
    await expect(page.getByRole('textbox', { name: /验收测试命令/ })).toHaveCount(0);
    await confirmRun(page);
    await expect(page.getByText('实验快照已保存', { exact: true })).toBeVisible();
    expect(isolated.program_ref).toBe(path.join(isolated.work_dir, 'workflow.yaml'));
    await expect.poll(() => workspaceGit('worktree', 'list')).not.toContain(isolated.work_dir);
    const [record] = await page.evaluate(() => window.executionBackend.listLocalExperiments());
    expect(record).toMatchObject({
      sourceCommit: head,
      executionEnvironment: docker ? 'docker' : 'ssh',
      changes: [{ path: 'generated.txt' }],
    });
    expect(record.test).toBeUndefined();
    expect(workspaceGit('show', record.snapshotTree + ':generated.txt')).toBe('generated');
    await configuration.click();
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await page.getByRole('tab', { name: 'workflow.yaml' }).click();
    await workbench.click();
    await folder.click();
    const existingFile = explorer.getByRole('button', { name: 'existing.txt' });
    await expect(existingFile).toBeVisible();
    const copied = await selectFileMenuItem(app, '复制路径', () => existingFile.click({ button: 'right' }));
    expect(copied.copied).toBe(path.posix.join(workspace, 'nested', 'existing.txt'));
    await existingFile.click();
    await expect(page.getByRole('tab', { name: 'existing.txt', exact: true })).toBeVisible();
    await selectFileMenuItem(app, '重命名', () => existingFile.click({ button: 'right' }));
    const renameField = explorer.getByRole('textbox', { name: '文件名' });
    await renameField.fill('renamed.txt');
    await renameField.press('Enter');
    await expect(renameField).toHaveCount(0);
    await expect(existingFile).toHaveCount(0);
    const renamed = explorer.getByRole('button', { name: 'renamed.txt', exact: true });
    await expect(renamed).toBeVisible();
    await expect(page.getByRole('tab', { name: 'renamed.txt', exact: true })).toBeVisible();
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('edited after rename');
    await expect(page.locator('.view-lines')).toHaveText('edited after rename');
    await expect(page.getByRole('tab', { name: 'renamed.txt', exact: true })).toHaveAttribute(
      'aria-description',
      '有未保存的修改',
    );
    await page.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(() => readFile(path.join(workspace, 'nested', 'renamed.txt'), 'utf8'))
      .toBe('edited after rename');
    await selectFileMenuItem(app, '删除', () => renamed.click({ button: 'right' }));
    const remove = page.getByRole('dialog', { name: '删除', exact: true });
    await remove.getByRole('button', { name: '删除', exact: true }).click();
    await expect(remove).toBeHidden();
    await expect(renamed).toHaveCount(0);
    await expect(stat(path.join(workspace, 'nested', 'renamed.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    const folderMenu = explorer.getByRole('button', { name: 'folder-menu', exact: true });
    const absoluteFolder = await selectFileMenuItem(app, '复制路径', () => folderMenu.click({ button: 'right' }));
    expect(absoluteFolder.copied).toBe(path.posix.join(workspace, 'folder-menu'));
    await folderMenu.click();
    await explorer.getByRole('button', { name: 'child', exact: true }).click();
    await explorer.getByRole('button', { name: 'leaf.txt', exact: true }).click();
    const leafTab = page.getByRole('tab', { name: 'leaf.txt', exact: true });
    await expect(leafTab).toBeVisible();
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('remote draft');
    await expect(leafTab).toHaveAttribute('aria-description', '有未保存的修改');
    await selectFileMenuItem(app, '重命名', () => folderMenu.click({ button: 'right' }));
    const folderName = explorer.getByRole('textbox', { name: '文件夹名称' });
    await folderName.fill('folder-moved');
    await folderName.press('Enter');
    const movedFolder = explorer.getByRole('button', { name: 'folder-moved', exact: true });
    await expect(movedFolder).toBeVisible();
    await expect(leafTab).toHaveAttribute('aria-description', '有未保存的修改');
    await expect(page.locator('.view-lines')).toHaveText('remote draft');
    const leaf = path.join(workspace, 'folder-moved', 'child', 'leaf.txt');
    expect(await readFile(leaf, 'utf8')).toBe('leaf');
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => readFile(leaf, 'utf8')).toBe('remote draft');
    await selectFileMenuItem(app, '删除文件夹', () => movedFolder.click({ button: 'right' }));
    const folderDelete = page.getByRole('dialog', { name: '删除文件夹', exact: true });
    await folderDelete.getByRole('button', { name: '删除文件夹', exact: true }).click();
    await expect(folderDelete).toBeHidden();
    await expect(movedFolder).toHaveCount(0);
    await expect(stat(path.join(workspace, 'folder-moved'))).rejects.toMatchObject({ code: 'ENOENT' });
    await page.getByRole('tab', { name: 'workflow.yaml' }).click();
    await writeFile(file, 'name: changed outside Axcor');
    await writeFile(path.join(workspace, 'new-remote.md'), '# New remote file');
    await explorer.getByRole('button', { name: '同步', exact: true }).click();
    await expect(explorer.getByRole('button', { name: 'new-remote.md' })).toBeVisible();
    await expect(page.locator('.view-lines')).toContainText('changed outside Axcor');
    const notifyFileChange = async (paths: string[], tree: boolean): Promise<void> => {
      if (process.platform === 'linux') return;
      // The fixture runs the helper on macOS too, where Linux inotify is unavailable.
      const id = await page.evaluate(async () => (await window.workbench.getWorkspace())?.id);
      const native = await app!.browserWindow(page);
      await native.evaluate(
        (window: BrowserWindow, args) => {
          window.webContents.send('workspace:files-changed', args.id, { paths: args.paths, tree: args.tree });
        },
        { id, paths, tree },
      );
    };
    await writeFile(file, 'name: updated by watcher');
    await writeFile(path.join(workspace, 'nested', 'watch-added.txt'), 'new');
    await notifyFileChange(['workflow.yaml', 'nested/watch-added.txt'], true);
    await expect(page.locator('.view-lines')).toContainText('updated by watcher');
    await expect(explorer.getByRole('button', { name: 'watch-added.txt' })).toBeVisible();
    const hidden = path.join(workspace, 'nested', '.vscode');
    await mkdir(hidden);
    await writeFile(path.join(hidden, 'settings.json'), '{}');
    await notifyFileChange(['nested/.vscode'], true);
    await explorer.getByRole('button', { name: '.vscode', exact: true }).click();
    await expect(explorer.getByRole('button', { name: 'settings.json', exact: true })).toBeVisible();
    const originalControllerPid = await readFile(controllerPidFile, 'utf8');
    const originalInsightPid = await readFile(insightPidFile, 'utf8');
    const edit = async (value: string): Promise<void> => {
      await page.locator('.monaco-editor').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.insertText(value);
      await expect(page.locator('.view-lines')).toHaveText(value);
      await expect(page.getByRole('tab', { name: 'workflow.yaml' })).toHaveAttribute(
        'aria-description',
        '有未保存的修改',
      );
    };
    await edit('name: saved before graph');
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('tab', { name: '图模式', exact: true }).click();
    await confirmRun(page);
    await expect.poll(() => posts[0]).toMatchObject({ program_path: file, work_dir: workspace });
    expect(await readFile(file, 'utf8')).toBe('name: saved before graph');
    await expect(page.locator('.run-log-panel:visible')).toContainText('server-log');
    await expect.poll(() => cursors.includes('first-event')).toBe(true);

    await page.getByRole('tab', { name: 'workflow.yaml' }).click();
    await edit('name: unsaved draft');
    await writeFile(file, 'name: external edit');
    await notifyFileChange(['workflow.yaml'], false);
    await configuration.click();
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(page);
    const startError = page.getByRole('dialog', { name: '无法启动运行' });
    await expect(startError).toHaveAccessibleDescription(/File changed on the server/);
    await startError.getByRole('button', { name: '关闭', exact: true }).click();
    expect(posts).toHaveLength(1);
    expect(await readFile(file, 'utf8')).toBe('name: external edit');
    const experiments = page.getByRole('button', { name: '实验', exact: true });
    await experiments.click();
    const synced = page.getByText(/最近成功同步/);
    await expect(synced).toBeVisible();
    const refreshCatalog = page.getByRole('button', { name: '刷新实验' });
    const beforeFailure = await synced.locator('time').getAttribute('datetime');
    await rename(workspace, workspace + '-moved');
    try {
      await refreshCatalog.click();
      const failedRefresh = page.getByRole('dialog', { name: '操作失败', exact: true });
      await expect(failedRefresh).toBeVisible();
      await failedRefresh.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(synced.locator('time')).toHaveAttribute('datetime', beforeFailure!);
      await expect(page.locator('.version-experiment-row')).toHaveCount(1);
    } finally {
      await rename(workspace + '-moved', workspace);
    }
    await refreshCatalog.click();
    await expect(synced.locator('time')).not.toHaveAttribute('datetime', beforeFailure!);
    const syncTime = await synced.textContent();
    await expect(page.locator('.version-experiment-row')).toHaveCount(1);
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    process.kill(Number(await readFile(pidFile, 'utf8')));
    await expect(page.locator('.status-bar')).toContainText('SSH 已断开');
    const disconnected = page.getByRole('dialog', { name: 'SSH 已断开', exact: true });
    await expect(disconnected).toHaveAccessibleDescription(/重新连接/);
    const direct = disconnected.getByRole('button', { name: '重新连接' });
    await expect(direct).toBeVisible();
    if (docker) {
      await writeFile(dockerState, 'replaced');
      await direct.click();
      const error = page.getByRole('dialog', { name: '操作失败', exact: true });
      await expect(error).toHaveAccessibleDescription(/Docker container is unavailable/);
      await error.getByRole('button', { name: '关闭', exact: true }).click();
      await writeFile(dockerState, 'running');
    } else {
      await disconnected.getByRole('button', { name: '关闭', exact: true }).click();
    }
    const banner = page.locator('.workspace-remote-actions');
    await expect(banner).toContainText('SSH 已断开');
    await expect(page.getByRole('button', { name: '核对运行配置', exact: true })).toBeDisabled();
    await experiments.click();
    await expect(synced).toHaveText(syncTime!);
    await expect(page.getByText(/离线，仅显示/)).toBeVisible();
    const row = page.locator('.version-experiment-row');
    await row.click();
    const details = page.getByRole('tabpanel', { name: '远程实验' });
    await expect(details).toContainText(head.slice(0, 8));
    await expect(details).not.toContainText('generated.txt');
    const previousPolls = cursors.length;
    await banner.getByRole('button', { name: '重新连接' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('.status-bar')).toContainText(
      docker ? 'SSH · fixture / dev-container:' : 'SSH · fixture',
    );
    await details.getByRole('button', { name: /运行产物/ }).click();
    await expect(details).toContainText('generated.txt');
    await expect(row).toHaveCount(1);
    await page.getByRole('button', { name: '运行配置', exact: true }).click();
    await page.getByRole('tab', { name: 'workflow.yaml' }).click();
    await expect(page.locator('.view-lines')).toHaveText('name: unsaved draft');
    await expect.poll(() => cursors.slice(previousPolls)).toContain('first-event');

    await page.getByRole('tab', { name: 'Remote Graph' }).click();
    await page.getByRole('button', { name: '停止', exact: true }).click();
    await page.getByRole('dialog', { name: '停止工作流？' }).getByRole('button', { name: '停止' }).click();
    await expect.poll(() => stopped).toBe(true);
    await page.getByRole('button', { name: '保存实验', exact: true }).click();
    await expect(page.getByText('实验已保存', { exact: true })).toBeVisible();

    const remoteInsightLoaded = async (route: string): Promise<boolean> =>
      app!.evaluate(
        ({ webContents }, target) =>
          webContents.getAllWebContents().some(web => web.getURL().endsWith(target) && !web.isLoadingMainFrame()),
        route,
      );
    const evaluate = page.getByRole('button', { name: '工作流评测' });
    await evaluate.click();
    const scoringError = page.getByRole('dialog', { name: '操作失败' });
    await expect(scoringError).toContainText('503');
    await scoringError.getByRole('button', { name: '关闭', exact: true }).click();
    const importedDir = await readFile(receipt, 'utf8');
    expect(path.dirname(importedDir)).toBe(await realpath(scratch));
    await expect(stat(importedDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await evaluate.click();
    await expect.poll(() => remoteInsightLoaded('/run/graph-remote?tab=score')).toBe(true);
    expect(await readFile(receipt, 'utf8')).toBe(importedDir);
    await page.getByRole('tab', { name: 'Remote Graph' }).click();
    await expect(page.getByRole('region', { name: '评分摘要' })).toContainText('规则评分 35');
    await page.getByRole('button', { name: '会话证据 s_test' }).click();
    await expect.poll(() => remoteInsightLoaded('/run/graph-remote?tab=turns&member=native-test')).toBe(true);
    await page.getByRole('tab', { name: 'Remote Graph' }).click();
    const config = page.getByRole('button', { name: '运行配置', exact: true });
    await expect(config).toHaveAttribute('aria-expanded', 'false');
    await config.click();
    await page.getByRole('tab', { name: '会话', exact: true }).click();
    await page.getByLabel('提示词', { exact: true }).fill('Run on the server');
    await page.getByLabel('模型', { exact: true }).selectOption('fixture-model');
    await page.getByRole('radio', { name: '当前工作区调试' }).check();
    await confirmRun(page);
    await expect.poll(() => posts[1]).toMatchObject({ project_dir: workspace, prompt: 'Run on the server' });
    await expect(page.getByRole('tab', { name: 'Remote session' })).toBeVisible();
    await page.getByRole('button', { name: '保存实验', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '实验已保存' })).toBeVisible();
    await page.getByRole('button', { name: '在 Insight 中查看' }).click();
    await expect.poll(() => remoteInsightLoaded('/run/solo:sdk-remote?tab=turns')).toBe(true);

    await page.getByRole('button', { name: '文件', exact: true }).click();
    await expect(
      page.getByRole('complementary', { name: '工作区', exact: true }).getByRole('button', { name: /打开.*工作区/ }),
    ).toHaveCount(0);
    expect(await readFile(file, 'utf8')).toBe('name: external edit');

    // A slow remote listing must not let a new score appear before its offline snapshot is saved.
    // This project has no Git remotes until the sharing step after restart.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('execution:experiment-remotes');
      ipcMain.handle('execution:experiment-remotes', async () => {
        await new Promise(resolve => setTimeout(resolve, 500));
        return [];
      });
    });
    await experiments.click();
    await expect(page.locator('.version-experiment-row').filter({ hasText: '规则评分 35' })).toBeVisible();
    await app.close();
    app = await launch();
    const restart = await app.firstWindow();
    const caches = await checkStartupWithCache(restart);
    const records = caches.filter(cache => cache.syncedAt).flatMap(cache => cache.records);
    expect(records.map(item => item.sourceCommit)).toContain(head);
    expect(records.map(item => item.scoreSnapshot?.total)).toContain(35);
    await expect(restart.locator('body')).not.toContainText(head);
    const reopenedWindow = app.waitForEvent('window');
    const recent = restart.getByRole('region', { name: '最近打开' }).getByRole('button');
    await expect(recent).toHaveCount(1);
    await expect(recent).toContainText(docker ? 'Docker' : 'SSH');
    const history = await restart.evaluate(() => window.startup.recentWorkspaces());
    expect(JSON.stringify(history)).not.toContain(JSON.stringify(password));
    await recent.click();
    const reopenedForm = await reopenedWindow;
    await expect(reopenedForm.getByLabel('SSH 配置中的主机')).toHaveValue('fixture');
    await expect(reopenedForm.getByLabel('Controller 端口')).toBeHidden();
    await reopenedForm.locator('summary', { hasText: '高级设置' }).click();
    await expect(reopenedForm.getByLabel('Controller 端口')).toHaveValue(controllerPort);
    await expect(reopenedForm.getByLabel('远程 Insight 端口')).toHaveValue(insightPort);
    if (docker) {
      await expect(reopenedForm.getByRole('button', { name: 'Docker 容器', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const passwordField = reopenedForm.getByLabel('SSH 密码', { exact: true });
      await expect(passwordField).toHaveValue('');
      const saved = await reopenedForm.evaluate(() => localStorage.getItem('workbench.remoteWorkspace'));
      expect(saved).not.toContain(password);
      await passwordField.fill(password);
      await reopenedForm.getByRole('button', { name: '加载容器', exact: true }).click();
      await expect(reopenedForm.getByLabel('Docker 容器', { exact: true })).toHaveValue(containerId);
    }
    await submitRemoteWorkspace(reopenedForm);
    const reopened = await workbenchPage(app, false);
    await reopened.getByRole('button', { name: '运行配置', exact: true }).click();
    await reopened.getByRole('option', { name: /Isolated/ }).click();
    await expect(reopened.getByText('实验快照已保存', { exact: true })).toBeVisible();
    expect(await reopened.evaluate(() => window.executionBackend.listLocalExperiments())).toEqual(
      expect.arrayContaining([record, expect.objectContaining({ runId: session.id })]),
    );
    await reopened.getByRole('option', { name: /Remote session/ }).click();
    await expect(reopened.getByRole('tab', { name: 'Remote session' })).toBeVisible();
    await reopened.getByRole('button', { name: '在 Insight 中查看' }).click();
    await expect.poll(() => remoteInsightLoaded('/run/solo:sdk-remote?tab=turns')).toBe(true);
    expect(await readFile(insightPidFile, 'utf8')).toBe(originalInsightPid);
    expect(await readFile(controllerPidFile, 'utf8')).toBe(originalControllerPid);
    expect((await stat(helperPath)).ino).toBe(helperInode);
    expect(posts).toHaveLength(2);
    await reopened.getByRole('button', { name: '实验', exact: true }).click();
    await reopened.getByRole('button', { name: '刷新实验' }).click();
    const catalog = reopened.locator('.version-experiment-row');
    await expect(catalog).toHaveCount(3);
    await catalog.filter({ hasText: '规则评分 35' }).click();
    await expect(reopened.getByRole('tabpanel', { name: '远程实验' })).toContainText('graph-remote');
    const listTab = reopened.getByRole('tab', { name: '实验列表' });
    await listTab.click();
    await expect(catalog.first()).toContainText(docker ? 'Docker' : 'SSH');
    await catalog.filter({ hasText: session.id }).click();
    const experiment = reopened.getByRole('tabpanel', { name: '远程实验' });
    await expect(experiment).toContainText(session.id);
    await expect(experiment).toContainText('实验已保存');
    await listTab.click();
    await catalog.filter({ hasText: '产物 · 1' }).click();
    await experiment.getByRole('button', { name: /运行产物/ }).click();
    await expect(experiment).toContainText('generated.txt');
    const team = path.join(scratch, 'team.git');
    workspaceGit('init', '--bare', '-q', team);
    workspaceGit('remote', 'add', 'team', team);
    workspaceGit('push', '-q', 'team', 'HEAD:refs/heads/main');
    await experiment.getByRole('button', { name: '共享实验', exact: true }).click();
    const share = experiment.getByRole('dialog', { name: '共享实验' });
    await share.getByRole('button', { name: '预览共享' }).click();
    await expect(share).toContainText('generated.txt');
    await share.getByRole('button', { name: '确认共享' }).click();
    await share.getByRole('button', { name: '完成' }).click();
    const shared = workspaceGit(
      '--git-dir',
      team,
      'show',
      'experiments/' + record.experimentId!.slice(0, 12) + ':report.json',
    );
    expect(JSON.parse(shared)).toMatchObject({
      id: record.experimentId,
      sourceCommit: head,
      executionEnvironment: docker ? 'docker' : 'ssh',
    });
    await listTab.click();
    await reopened.getByRole('button', { name: '刷新实验' }).click();
    const published = catalog.filter({ hasText: '团队实验 · team' });
    await expect(reopened.getByRole('button', { name: '刷新实验' })).toBeEnabled();
    const expand = reopened.locator('.directory-sources[title*="team"]');
    if (await expand.count()) await expand.click();
    await expect(published).toContainText(docker ? 'Docker' : 'SSH');
    const syncedTeam = reopened.getByText(/最近成功同步/).locator('time');
    const lastSuccess = await syncedTeam.getAttribute('datetime');
    await rename(team, team + '-moved');
    try {
      await reopened.getByRole('button', { name: '刷新实验' }).click();
      const failure = reopened.getByRole('dialog', { name: '操作失败' });
      await expect(failure).toContainText('fetch');
      await failure.getByRole('button', { name: '关闭' }).click();
      await expect(reopened.getByRole('button', { name: '刷新实验' })).toBeEnabled();
      await expect(syncedTeam).toHaveAttribute('datetime', lastSuccess!);
      await expect(published).toBeVisible();
    } finally {
      await rename(team + '-moved', team);
    }
    await published.click();
    await reopened.locator('.experiment-report:visible summary').filter({ hasText: 'generated.txt' }).click();
    await expect(reopened.locator('.experiment-report:visible pre')).toContainText('generated');
    await reopened.getByRole('button', { name: '打开实验快照', exact: true }).click();
    await expect(reopened.getByRole('button', { name: 'generated.txt', exact: true })).toBeVisible();
    const restored = await reopened.evaluate(async () => (await window.workbench.getWorkspace())?.root);
    expect(restored).not.toBe(workspace);
    expect(await readFile(path.join(restored!, 'generated.txt'), 'utf8')).toBe('generated');
    await reopened.locator('[aria-controls="workspace-menu"]').click();
    await reopened.getByText('切换文件夹…', { exact: true }).click();
    const switcher = reopened.getByRole('dialog', { name: '打开远程文件夹' });
    const next = path.join(path.dirname(restored!), 'next folder');
    await mkdir(next);
    await switcher.getByRole('textbox', { name: '远程路径' }).fill(next + '/');
    await switcher.getByRole('button', { name: '打开', exact: true }).click();
    await expect.poll(() => reopened.isClosed()).toBe(true);
    const switched = await workbenchPage(app, false);
    expect(await switched.evaluate(() => window.workbench.getWorkspace())).toMatchObject({
      kind: 'ssh',
      root: next,
      config: { host: 'fixture', ...(docker ? { container: { id: containerId } } : {}) },
    });
    await app.close();
    app = await launch();
    const offline = await app.firstWindow();
    const teams = (await checkStartupWithCache(offline)).flatMap(cache => cache.team ?? []);
    expect(teams).toContainEqual(
      expect.objectContaining({
        remote: 'team',
        snapshotCommit: JSON.parse(shared).snapshotCommit,
      }),
    );
  } finally {
    await app?.close();
    await closeOccupied();
    for (const pidPath of [controllerPidFile, insightPidFile]) {
      const pid = await readFile(pidPath, 'utf8').catch(() => undefined);
      if (pid) process.kill(Number(pid));
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
