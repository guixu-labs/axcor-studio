import { launchWorkbench, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test.describe('workspace tree', () => {
  let app: ElectronApplication;
  let window: Page;
  let workspaceDir: string;

  test.beforeAll(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-e2e-ws-'));
    await fs.mkdir(path.join(workspaceDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, '.vscode'));
    await fs.mkdir(path.join(workspaceDir, 'node_modules'));
    await fs.writeFile(path.join(workspaceDir, 'Thumbs.db'), '');
    await fs.writeFile(path.join(workspaceDir, 'workflow.md'), '# E2E workflow\n\nSteps here.\n');
    await fs.writeFile(path.join(workspaceDir, 'src', 'main.ts'), 'export const value = 42;\n');
    await fs.writeFile(path.join(workspaceDir, '.vscode', 'settings.json'), '{}');
  });

  test.afterAll(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  test.beforeEach(async () => {
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      workspace: workspaceDir,
    });
    window = await workbenchPage(app);
    window.on('pageerror', error => console.error(`[renderer:error] ${error.message}`));
    await window.waitForLoadState('domcontentloaded');
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
    await window.evaluate(() => localStorage.clear());
    await window.reload();
    await expect(window.locator('.app-shell')).toBeVisible({ timeout: 10_000 });
  });

  test.afterEach(async () => {
    if (app) await app.close();
  });

  test('shows the selected workspace tree and opens non-markdown files', async () => {
    await expect(window.getByRole('button', { name: '工作台', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(window.getByRole('heading', { name: '工作区', exact: true })).toBeVisible();
    await expect(window.locator('.file-entry', { hasText: 'src' })).toBeVisible();
    await expect(window.locator('.file-entry', { hasText: 'workflow.md' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'node_modules', exact: true })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Thumbs.db', exact: true })).toHaveCount(0);
    await expect(window.getByRole('tab')).toHaveCount(0);
    await expect(window.locator('.monaco-editor')).toHaveCount(0);
    // Expand the src directory and open the TypeScript file.
    await window.getByRole('button', { name: 'src', exact: true }).click();
    await window.locator('.file-entry', { hasText: 'main.ts' }).click();
    await expect(window.locator('.view-lines', { hasText: 'export const value = 42' })).toBeVisible();
    await window.getByRole('button', { name: '.vscode', exact: true }).click();
    await window.getByRole('button', { name: 'settings.json', exact: true }).click();
    await expect(window.getByRole('tab', { name: 'settings.json' })).toBeVisible();
    await window.locator('.file-entry', { hasText: 'workflow.md' }).click();
    await expect(window.getByRole('heading', { name: 'workflow.md' })).toBeVisible();
  });
});

test('chooses a local directory before checking services or opening the workspace', async () => {
  const root = test.info().outputPath('selected-workspace');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'workflow.md'), '# Selected at startup\n');
  const app = await launchWorkbench({
    args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
  });
  try {
    const startup = await app.firstWindow();
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    const local = startup.getByRole('button', { name: '打开本地工作区' });
    await local.click();
    await expect(local).toBeEnabled();
    await expect(startup.locator('.startup-services')).toHaveCount(0);

    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, root);
    await local.click();
    const page = await workbenchPage(app, false);
    await expect(page.locator('.explorer-workspace-path')).toHaveText(root);
    await expect(page.locator('.file-list').getByRole('button', { name: 'workflow.md' })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
