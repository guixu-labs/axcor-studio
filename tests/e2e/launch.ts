import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';

// Electron launches outside Playwright's browser fixture. Honor the same --headed override.
export function silentMode(): boolean {
  return test.info().project.use.headless === true;
}

// Git can remove .git/worktrees while another Git process is enumerating its entries.
export async function expectEvidenceCleanup(list: () => string) {
  await expect(() => {
    expect(list()).not.toContain('axcor-run-evidence');
  }).toPass({ timeout: 5000 });
}

export async function workbenchPage(app: ElectronApplication, chooseLocal = true): Promise<Page> {
  if (chooseLocal) {
    const startup = await app.firstWindow();
    const local = startup.getByRole('button', { name: '打开本地工作区', exact: true });
    await startup.waitForLoadState('domcontentloaded').catch(() => {});
    if (!startup.isClosed() && new URL(startup.url()).searchParams.has('startup')) {
      await startup
        .locator('.startup-heading')
        .waitFor({ state: 'visible' })
        .catch(() => {});
      if (!startup.isClosed() && (await startup.getByRole('heading', { name: '打开工作区' }).isVisible()))
        await local.click();
    }
  }
  let page: Page | undefined;
  await expect
    .poll(
      async () => {
        // Avoid a main-process inspector call while Electron is creating the new window and closing the chooser.
        const pages = app.windows().filter(candidate => !candidate.isClosed());
        if (
          !pages.length ||
          pages.some(candidate => !candidate.url() || new URL(candidate.url()).searchParams.has('startup'))
        )
          return false;
        const url = await app.evaluate(({ BrowserWindow }, silent) => {
          const windows = BrowserWindow.getAllWindows();
          if (windows.length !== 1 || windows[0].isVisible() === silent) return undefined;
          const current = windows[0].webContents.getURL();
          return new URL(current).searchParams.has('startup') ? undefined : current;
        }, silentMode());
        page = url ? pages.find(candidate => !candidate.isClosed() && candidate.url() === url) : undefined;
        return Boolean(page);
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  if (!page) throw new Error('Workbench page did not open');
  return page;
}

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]> & {
  executionUrl?: string;
  insightPort?: number;
  workspace?: string;
};

export async function launchWorkbench({
  executionUrl,
  insightPort,
  workspace,
  args = [],
  ...options
}: LaunchOptions = {}): Promise<ElectronApplication> {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/v1/runs') response.end(JSON.stringify({ runs: [] }));
    else if (request.url === '/api/v1/auth/status') response.end(JSON.stringify({ providers: [] }));
    else if (request.url === '/api/v1/auth/keys') response.end(JSON.stringify({ keys: [] }));
    else if (request.url === '/api/v1/sessions') response.end(JSON.stringify([]));
    else if (request.url === '/api/observe/data?pageSize=1') response.end(JSON.stringify({ items: [] }));
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  let temporaryWorkspace: string | undefined;
  let app: ElectronApplication | undefined;
  const close = (): void => {
    server.close();
    if (temporaryWorkspace) void rm(temporaryWorkspace, { recursive: true, force: true });
  };
  try {
    const directory = workspace ?? (temporaryWorkspace = await mkdtemp(path.join(tmpdir(), 'axcor-e2e-workspace-')));
    app = await electron.launch({
      ...options,
      args: [
        ...args,
        path.resolve('dist/e2e/build/main.js'),
        ...(silentMode() ? ['--axcor-silent'] : []),
        `--fixture-controller-port=${executionUrl ? new URL(executionUrl).port : port}`,
        `--fixture-insight-port=${insightPort ?? port}`,
      ],
    });
    app.process().once('exit', close);
    await app.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, directory);
    return app;
  } catch (error) {
    await app?.close();
    close();
    throw error;
  }
}

export async function confirmRun(page: Page): Promise<void> {
  await page.getByRole('button', { name: '核对运行配置', exact: true }).click();
  const review = page.getByRole('dialog', { name: '确认启动', exact: true });
  await review.getByRole('button', { name: '确认启动', exact: true }).click();
}

interface FileMenuResult {
  labels: string[];
  copied?: string;
}

/** Select an Electron menu item at the native popup boundary and capture clipboard writes. */
export async function selectFileMenuItem(
  app: ElectronApplication,
  label: string,
  trigger: () => Promise<void>,
): Promise<FileMenuResult> {
  await app.evaluate(({ Menu, clipboard }, selectedLabel) => {
    const fixture = process as typeof process & { fileMenuResult?: FileMenuResult };
    delete fixture.fileMenuResult;
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup;
      const result: FileMenuResult = {
        labels: this.items.filter(item => item.type !== 'separator').map(item => item.label),
      };
      const writeText = clipboard.writeText;
      clipboard.writeText = text => {
        result.copied = text;
      };
      try {
        this.items.find(item => item.label === selectedLabel)?.click({}, options?.window);
      } finally {
        clipboard.writeText = writeText;
        fixture.fileMenuResult = result;
        options?.callback?.();
      }
    };
  }, label);
  await trigger();
  const readResult = () =>
    app.evaluate(() => (process as typeof process & { fileMenuResult?: FileMenuResult }).fileMenuResult);
  await expect.poll(readResult).toBeDefined();
  const result = await readResult();
  if (!result) throw new Error('The file menu did not open.');
  return result;
}
