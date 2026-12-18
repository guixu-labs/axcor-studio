import { launchWorkbench, workbenchPage } from './launch';
import { test, expect } from '@playwright/test';
import { type ElectronApplication, type Page } from 'playwright';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

test.describe('provider settings', () => {
  let app: ElectronApplication;
  let window: Page;
  let executionBackendUrl: string;
  let backendServer: http.Server;
  let captured: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  let finishCandidateTest: ((result: { success: boolean; error?: string }) => void) | undefined;
  let savedProviderError: string | undefined;
  let failReads = false;
  let savedRows: Array<Record<string, unknown>> = [];

  function respondToCandidateTest(result: { success: boolean; error?: string }): void {
    finishCandidateTest?.(result);
    finishCandidateTest = undefined;
  }

  test.beforeAll(async () => {
    backendServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      let raw = '';
      req.on('data', chunk => {
        raw += chunk;
      });
      req.on('end', () => {
        let body: Record<string, unknown> = {};
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          /* keep empty */
        }
        const record = (): void => {
          captured.push({ method: req.method ?? '', url: req.url ?? '', body });
        };
        if (req.method === 'GET' && req.url === '/api/v1/auth/keys') {
          if (failReads) {
            res.statusCode = 404;
            res.end(JSON.stringify({ detail: 'internal failure sk-example-do-not-print' }));
            return;
          }
          if (savedRows.length) {
            res.end(
              JSON.stringify({
                keys: savedRows.map((row, index) => ({ ...row, provider_index: index, masked: 'sk-***' })),
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              keys: [
                {
                  key: 'sk-abc123',
                  masked: 'sk-a*****3',
                  provider_index: 0,
                  model: 'claude-sonnet-4-6',
                  base_url: 'https://api.example.com',
                  runtime: 'claude_sdk',
                  worker_validation: {
                    capability: 'worker/claude_sdk',
                    status: 'valid',
                    checked_at: '2026-11-04T20:00:00',
                    error: '',
                  },
                },
              ],
            }),
          );
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/auth/status') {
          res.end(JSON.stringify({ providers: [] }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/auth/keys') {
          savedRows = body.keys as Array<Record<string, unknown>>;
          record();
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === 'DELETE' && req.url?.startsWith('/api/v1/auth/keys/')) {
          record();
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/auth/activate') {
          record();
          res.end(JSON.stringify({ ok: true, active_index: 0 }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/auth/test-key') {
          record();
          finishCandidateTest = result => res.end(JSON.stringify(result));
          return;
        }
        if (req.method === 'POST' && req.url?.startsWith('/api/v1/auth/keys/') && req.url.endsWith('/test')) {
          record();
          res.end(JSON.stringify({ success: !savedProviderError, error: savedProviderError }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/runs') {
          res.end(JSON.stringify({ runs: [] }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/sessions') {
          res.end(JSON.stringify([]));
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

  test.afterAll(() => {
    backendServer.close();
  });

  test.beforeEach(async () => {
    captured = [];
    failReads = false;
    savedRows = [];
    finishCandidateTest = undefined;
    savedProviderError = undefined;
    app = await launchWorkbench({
      args: ['--no-sandbox', `--user-data-dir=${test.info().outputPath('profile')}`],
      executionUrl: executionBackendUrl,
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
    respondToCandidateTest({ success: false });
    if (app) await app.close();
  });

  test('keeps settings navigation available and guards unsaved provider changes', async () => {
    await window.locator('.rail-settings').click();
    const nav = window.locator('.settings-nav');
    const providers = nav.getByRole('button', { name: '模型供应商' });
    const general = nav.getByRole('button', { name: '常规' });
    await providers.click();
    await expect(providers).toHaveAttribute('aria-current', 'page');
    await expect(window.locator('.settings-content-header')).toHaveCount(0);
    await expect(window.locator('.pv-foot')).toHaveCount(0);
    await general.click();
    await expect(window.locator('.settings-content-header')).toHaveText('常规');
    await expect(general).toHaveAttribute('aria-current', 'page');
    await providers.click();
    const name = window.locator('.providers-form').getByLabel('显示名称');
    await name.fill('draft');
    await window.keyboard.press('Escape');
    const confirm = window.getByRole('dialog', { name: '放弃供应商修改？' });
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(name).toHaveValue('draft');
    await general.click();
    await confirm.getByRole('button', { name: '放弃修改' }).click();
    await expect(general).toHaveAttribute('aria-current', 'page');
  });

  test('lists, adds, activates and deletes providers from settings', async () => {
    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '模型供应商' }).click();
    const cardHead = window.locator('.pv-item').first();
    const card = window.locator('.pv-detail');
    await expect(cardHead).toContainText('claude-sonnet-4-6');
    await expect(cardHead).toContainText('Claude SDK');
    await expect(cardHead).not.toContainText('sk-a*****3');
    await cardHead.click();
    await expect(card).toContainText('校验通过');
    await expect(card).toContainText('https://api.example.com');
    await expect(card).toContainText('sk-a*****3');
    await card.getByRole('button', { name: '编辑' }).click();
    await expect(card.getByLabel('API 密钥')).toHaveValue('');
    await card.getByLabel('显示名称').fill('常用供应商');
    await card.getByRole('button', { name: '保存', exact: true }).click();
    await expect(cardHead).toContainText('常用供应商');
    expect(captured).toHaveLength(0);
    await window.reload();
    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '模型供应商' }).click();
    await expect(cardHead).toContainText('常用供应商');
    // Test the candidate form.
    const runtime = window.locator('.providers-form').getByRole('button', { name: '运行时', exact: true });
    await expect(window.getByLabel('地址')).toHaveAttribute('placeholder', 'https://api.anthropic.com');
    await expect(window.getByLabel('API 密钥')).toHaveAttribute('required', '');
    await runtime.click();
    await expect(window.getByRole('option', { name: 'Claude SDK', selected: true })).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(runtime).toBeFocused();
    await expect(window.getByRole('listbox', { name: '运行时' })).toBeHidden();
    await window.keyboard.press('ArrowDown');
    await expect(window.getByRole('option', { name: 'Claude SDK', selected: true })).toBeFocused();
    await window.keyboard.press('ArrowDown');
    await window.keyboard.press('Enter');
    await expect(runtime).toHaveText(/Claude CLI/);
    await expect(window.getByLabel('地址')).toHaveAttribute('placeholder', 'https://gateway.example.com/anthropic');
    await expect(window.getByRole('textbox', { name: '模型', exact: true })).toHaveAttribute(
      'placeholder',
      'claude-opus-4-6',
    );
    await window.getByLabel('API 密钥').fill('sk-new-key');
    await window.getByRole('textbox', { name: '模型', exact: true }).fill('claude-opus-4-6');
    await window.getByLabel('地址').fill('https://other.example.com');
    const form = window.locator('.providers-form');
    const candidateButtons = form.locator('.pv-actions').getByRole('button');
    const buttonRow = () =>
      candidateButtons.evaluateAll(buttons =>
        buttons.map(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          const form = button.closest('.providers-form')!.getBoundingClientRect();
          return { x: x - form.x, y: y - form.y, width, height };
        }),
      );
    const originalButtonRow = await buttonRow();
    const originalCardY = (await cardHead.boundingBox())?.y;
    await form.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(form.getByRole('button', { name: '测试中…' })).toBeDisabled();
    await expect(form.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
    expect(await buttonRow()).toEqual(originalButtonRow);
    await expect.poll(() => Boolean(finishCandidateTest)).toBe(true);
    const longError = 'Controller connection timed out. ' + 'diagnostic'.repeat(200);
    respondToCandidateTest({ success: false, error: longError + ' sk-new-key' });
    const error = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(error).toHaveAccessibleDescription('测试失败：' + longError + ' ••••');
    await expect(error).not.toContainText('sk-new-key');
    const message = error.locator('p');
    expect(await message.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    expect(await message.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true);
    const close = error.getByRole('button', { name: '关闭', exact: true });
    await expect(close).toBeFocused();
    await close.click();
    expect(await form.evaluate(element => element.scrollWidth)).toBe(
      await form.evaluate(element => element.clientWidth),
    );
    expect(await buttonRow()).toEqual(originalButtonRow);
    await form.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect.poll(() => Boolean(finishCandidateTest)).toBe(true);
    respondToCandidateTest({ success: true });
    const candidateStatus = form.getByRole('status');
    await expect(candidateStatus).toContainText('测试通过');
    await expect(candidateStatus).toContainText('尚未保存');
    expect(captured.every(r => r.url === '/api/v1/auth/test-key')).toBe(true);
    const [testBox, addBox, statusBox] = await Promise.all([
      form.getByRole('button', { name: '测试连接', exact: true }).boundingBox(),
      form.getByRole('button', { name: '添加', exact: true }).boundingBox(),
      candidateStatus.boundingBox(),
    ]);
    expect(testBox!.x).toBeLessThan(addBox!.x);
    expect(addBox!.y).toBeLessThan(statusBox!.y);
    expect((await cardHead.boundingBox())?.y).toBe(originalCardY);
    // Add and save the provider list.
    await window.getByRole('button', { name: '添加', exact: true }).click();
    await expect
      .poll(() => captured.some(request => request.method === 'POST' && request.url === '/api/v1/auth/keys'))
      .toBe(true);
    const save = captured.find(request => request.method === 'POST' && request.url === '/api/v1/auth/keys');
    expect((save?.body.keys as Array<Record<string, unknown>>).length).toBe(2);
    expect((save?.body.keys as Array<Record<string, unknown>>)[1].key).toBe('sk-new-key');
    expect((save?.body.keys as Array<Record<string, unknown>>)[1].runtime).toBe('claude_cli');
    await expect(card.getByRole('status')).toContainText('供应商已保存');
    expect((await cardHead.boundingBox())?.y).toBe(originalCardY);
    // Expand the first card and activate the provider.
    await cardHead.click();
    const cardBeforeTest = await card.boundingBox();
    const cardActions = card.locator('.pv-actions').getByRole('button');
    const buttonSizes = await cardActions.evaluateAll(buttons =>
      buttons.map(button => {
        const { width, height } = button.getBoundingClientRect();
        return { width, height };
      }),
    );
    expect(buttonSizes.slice(1)).toEqual([buttonSizes[1], buttonSizes[1]]);
    await card.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(card.getByRole('status')).toContainText('测试通过');
    expect(await card.boundingBox()).toEqual(cardBeforeTest);
    await card.getByRole('button', { name: '使用' }).click();
    await expect.poll(() => captured.some(request => request.url === '/api/v1/auth/activate')).toBe(true);
    expect(captured.find(request => request.url === '/api/v1/auth/activate')?.body.index).toBe(0);
    await expect(cardHead).toContainText('当前');
    await expect(card.getByRole('status')).toBeEmpty();
    // Delete the first provider.
    await card.getByRole('button', { name: '删除', exact: true }).click();
    await window.getByRole('dialog', { name: '删除供应商？' }).getByRole('button', { name: '删除' }).click();
    await expect.poll(() => captured.some(request => request.method === 'DELETE')).toBe(true);
  });

  test('shows the full saved provider test error in a modal', async () => {
    savedProviderError =
      "Error invoking remote method 'execution:test-provider': ExecutionBackendApiError: " +
      '等待 Workflow Controller 响应超时（30 秒）。';
    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '模型供应商' }).click();
    const card = window.locator('.pv-detail');
    await window.locator('.pv-item').first().click();
    await card.getByRole('button', { name: '测试连接', exact: true }).click();
    const error = window.getByRole('dialog', { name: '操作失败', exact: true });
    await expect(error).toHaveAccessibleDescription('测试失败：' + savedProviderError);
    const close = error.getByRole('button', { name: '关闭', exact: true });
    const nativeWindow = await app.browserWindow(window);
    for (const width of [1024, 1440]) {
      await nativeWindow.evaluate((current, width) => current.setSize(width, 760), width);
      await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBe(width);
      await expect(error).toBeInViewport({ ratio: 1 });
      await expect(close).toBeInViewport({ ratio: 1 });
    }
    await window.keyboard.press('Escape');
    await expect(error).toBeHidden();
    await expect(card.getByRole('button', { name: '测试连接', exact: true })).toBeEnabled();
  });

  test('preserves the draft when loading providers fails and returns to the session', async () => {
    failReads = true;
    await window.getByRole('button', { name: '运行配置', exact: true }).first().click();
    await window.getByRole('tab', { name: /Controller Session/ }).click();
    const prompt = window.getByLabel('提示词', { exact: true });
    await prompt.fill('session draft');
    await window.getByRole('button', { name: '模型供应商' }).click();
    const problem = window.getByRole('dialog', { name: '无法读取模型供应商' });
    await expect(problem).toContainText('404');
    await expect(problem).not.toContainText('sk-example');
    await expect(problem.getByRole('button', { name: '复制详情' })).toBeVisible();
    await problem.getByRole('button', { name: '关闭' }).click();
    const form = window.locator('.providers-form');
    await form.getByLabel('显示名称').fill('draft');
    await form.getByLabel('API 密钥').fill('sk-retry-key');
    await expect(form.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
    await window.locator('.pv-stale').getByRole('button', { name: '重试' }).click();
    await expect(problem).toBeVisible();
    failReads = false;
    await problem.getByRole('button', { name: '重试' }).click();
    await expect(form.getByLabel('显示名称')).toHaveValue('draft');
    await expect(form.getByLabel('API 密钥')).toHaveValue('sk-retry-key');
    await form.getByRole('button', { name: '添加', exact: true }).click();
    await expect(window.locator('.pv-feedback')).toContainText('供应商已保存');
    expect(captured.filter(r => r.url === '/api/v1/auth/keys')).toHaveLength(1);
    expect(savedRows).toHaveLength(2);
    await window.getByRole('button', { name: '返回运行配置' }).click();
    await expect(prompt).toHaveValue('session draft');
  });

  test('copies masked credentials only within the original endpoint', async () => {
    await window.locator('.rail-settings').click();
    await window.getByRole('button', { name: '模型供应商' }).click();
    await window.locator('.pv-item').first().click();
    await window.getByRole('button', { name: '复制', exact: true }).click();
    const form = window.locator('.providers-form');
    await expect(form.getByLabel('API 密钥')).toHaveValue('');
    await form.getByLabel('地址').fill('https://other.example.com');
    await form.getByRole('button', { name: '测试连接' }).click();
    const problem = window.getByRole('dialog', { name: '操作失败' });
    await expect(problem).toContainText('请填写 API 密钥');
    await problem.getByRole('button', { name: '关闭' }).click();
    expect(captured).toHaveLength(0);
    await form.getByLabel('地址').fill('https://api.example.com');
    await form.getByLabel('模型', { exact: true }).fill('another');
    await form.getByRole('button', { name: '添加', exact: true }).click();
    await expect.poll(() => savedRows.length).toBe(2);
    expect(savedRows[1]).toMatchObject({ model: 'another', key: 'sk-abc123' });
    expect(savedRows[0].model).toBe('claude-sonnet-4-6');
  });
});
