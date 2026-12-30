import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchWorkbench, workbenchPage } from './launch';

async function visit(
  run: (page: Page, root: string) => Promise<void>,
  files: Record<string, string> = {},
  executionUrl?: string,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-home-'));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
    workspace: root,
    executionUrl,
  });
  try {
    const page = await workbenchPage(app);
    page.setDefaultTimeout(5000);
    await expect(page.locator('.home-wrap h1')).toBeVisible();
    await run(page, root);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}
function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}
test('a sample opens in the editor without running, committing or overwriting an existing file', async () => {
  await visit(async (page, root) => {
    await button(page, '打开工作流').click();
    await expect(page.getByRole('dialog', { name: '打开工作流' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /创建示例工作流/ }).click();
    await button(page, '创建并编辑').click();
    await expect(page.getByRole('tab', { name: 'verify.workflow.yaml' })).toBeVisible();
    const home = page.locator('.home-wrap h1');
    await expect(home).toBeHidden();
    expect(await readdir(root)).toEqual(['verify.workflow.yaml']);
    const text = await readFile(path.join(root, 'verify.workflow.yaml'), 'utf8');
    expect(text).toMatch(/workflow:.*verify/);
    expect(text).toContain('id: verify');
    await test.step('return home after closing the last file in the sample workspace', async () => {
      await button(page, '关闭 verify.workflow.yaml').click();
      const fileHint = page.getByText('从左侧工作区打开文件', { exact: true });
      await expect(fileHint).toBeVisible();
      await expect(home).toBeHidden();
      await button(page, '首页').click();
      await expect(home).toBeVisible();
      await expect(fileHint).toBeHidden();
    });
    await button(page, '新建工作流').click();
    const dialog = page.getByRole('dialog', { name: '新建工作流' });
    await expect(dialog.locator('button[aria-pressed]')).toHaveText(['自然语言', 'YAML', 'Python']);
    await expect(dialog.getByRole('button', { name: '取消' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '浏览模板' }).locator('..')).toHaveCSS('border-top-width', '0px');
    await dialog.getByRole('button', { name: '关闭' }).click();
    await expect(dialog).toBeHidden();
    await button(page, '新建工作流').click();
    await page.getByLabel('工作流文件名').fill('verify');
    await button(page, '创建并编辑').click();
    const error = page.getByRole('dialog', { name: '操作失败' });
    await expect(error).toContainText('重名');
    await error.getByRole('button', { name: '关闭' }).click();
    expect(await readFile(path.join(root, 'verify.workflow.yaml'), 'utf8')).toBe(text);
    await expect(page.getByLabel('工作流文件名')).toHaveValue('verify');
    await page.keyboard.press('Escape');
    await button(page, '运行记录').click();
    await expect(page.getByRole('heading', { name: '暂无运行记录' })).toBeVisible();
    await button(page, '配置 Graph').click();
    await expect(page.getByRole('tab', { name: '图模式', exact: true })).toHaveAttribute('aria-selected', 'true');
    await button(page, '首页').click();
    await expect(button(page, '新建工作流')).toBeVisible();
    await expect(page.getByRole('heading', { name: '当前任务' })).toHaveCount(0);
    await expect(page.locator('.home-wrap').getByText('发起独立会话')).toHaveCount(0);
    await button(page, '运行记录').click();
    await button(page, '发起独立会话').click();
    await expect(page.getByRole('tab', { name: '会话', exact: true })).toHaveAttribute('aria-selected', 'true');
    await button(page, '模型供应商').click();
    await expect(page.locator('.pv')).toBeVisible();
  });
});
test('library finds nested workflows, separates document formats and remembers search and favorites', async () => {
  await visit(
    async (page, root) => {
      await button(page, '打开工作流').click();
      const picker = page.getByRole('dialog', { name: '打开工作流' });
      await picker.getByRole('button', { name: /nested\/train.yml/ }).click();
      await expect(page.getByRole('tab', { name: 'train.yml' })).toBeVisible();
      await button(page, '工作流').click();
      const library = page.locator('.wl-library');
      await expect(library.locator('.wl-row')).toHaveCount(3);
      await library.getByLabel('搜索工作流').fill('nested');
      await expect(library.locator('.wl-row')).toHaveCount(1);
      await library.getByTitle('收藏 nested/train.yml').click();
      await library.getByTitle('运行配置 · nested/train.yml').click();
      await expect(page.getByLabel('运行文件', { exact: true })).toHaveValue(path.join(root, 'nested/train.yml'));
      await button(page, '工作流').click();
      await expect(library.getByLabel('搜索工作流')).toHaveValue('nested');
      await library.getByTitle('复制 nested/train.yml').click();
      await button(page, '复制并编辑').click();
      await expect(page.getByRole('tab', { name: 'train-copy.workflow.yaml' })).toBeVisible();
      expect(await readFile(path.join(root, 'train-copy.workflow.yaml'), 'utf8')).toBe(
        'workflow: Train\nnodes: [{id: train}]',
      );
      await page.reload();
      await button(page, '工作流').click();
      await expect(library.getByTitle('取消收藏 nested/train.yml')).toBeVisible();
    },
    {
      'nested/train.yml': 'workflow: Train\nnodes: [{id: train}]',
      'report.workflow.py': 'print(1)',
      'read.workflow.md': '# text',
      'README.md': '# ignored',
      'run.py': 'pass',
      'FUNDING.yml': 'github: example',
    },
  );
});
test('empty home respects artwork settings and keeps the Agent draft in the panel', async () => {
  await visit(async page => {
    await expect(page.locator('.home-diagram')).toBeVisible();
    await button(page, 'Agent').click();
    const agent = page.getByRole('textbox', { name: '询问 Agent' });
    await agent.fill('修改草稿');
    await button(page, '收起 Agent').click();
    await button(page, 'Agent').click();
    await expect(agent).toHaveValue('修改草稿');
    await button(page, '收起 Agent').click();
    for (const name of ['工业像素', '苹果风', '赛博朋克', 'Linear']) {
      await page.locator('.rail-settings').click();
      await page.getByLabel('首页风格', { exact: true }).click();
      await page.getByRole('option', { name, exact: true }).click();
      await page.locator('.modal-close').click();
      if (name === 'Linear') await expect(page.locator('.home-diagram')).toBeVisible();
      else
        await expect
          .poll(() =>
            page
              .locator('.home-clip')
              .evaluateAll(nodes => nodes.map(node => (node as HTMLVideoElement).videoWidth > 0)),
          )
          .toEqual([true]);
    }
  });
});

test('Graph and Agent follow the chosen entry even when another file was edited', async () => {
  await visit(
    async (page, root) => {
      await button(page, '文件').click();
      await button(page, 'a.yaml').click();
      await button(page, 'Agent').click();
      const context = page.locator('.agent-target');
      await expect(context).toHaveText('工作流 · a.yaml');
      await button(page, '工作流').click();
      await page.getByTitle('运行配置 · b.yml').click();
      const program = page.getByLabel('运行文件', { exact: true });
      await expect(program).toHaveValue(path.join(root, 'b.yml'));
      await expect(context).not.toContainText('a.yaml');
      await expect(button(page, '设置运行参数')).toHaveCount(0);
      await program.fill('./a.yaml');
      await expect(context).toHaveText('工作流 · a.yaml');
      await button(page, '设置运行参数').click();
      await expect(program).toHaveValue('./a.yaml');
    },
    { 'a.yaml': 'workflow: A', 'b.yml': 'workflow: B\nnodes: [{id: b}]' },
  );
});
test('Graph excludes text and Python workflows even for typed paths', async () => {
  await visit(
    async page => {
      await button(page, '文件').click();
      await button(page, 'x.workflow.py').click();
      await button(page, '运行配置').click();
      await page.getByRole('tab', { name: '图模式', exact: true }).click();
      const program = page.getByLabel('运行文件', { exact: true });
      await expect(program).toHaveAttribute('placeholder', '');
      await program.fill('verify.yaml');
      await expect(page.locator('.cfg-warning')).toContainText('还没有 Git 仓库');
      await expect(button(page, '核对运行配置')).toBeDisabled();
      await page.getByText('可能修改原文件，不自动保存快照。').click();
      await expect(page.getByRole('radio', { name: '当前工作区调试' })).toBeChecked();
      await expect(button(page, '核对运行配置')).toBeEnabled();
      for (const name of ['x.workflow.py', 'notes.workflow.md']) {
        await program.fill(name);
        await button(page, '核对运行配置').click();
        const error = page.getByRole('dialog', { name: '无法启动运行' });
        await expect(error).toContainText('请选择 YAML 文件');
        await page.keyboard.press('Escape');
        await expect(error).toBeHidden();
        await expect(program).toHaveValue(name);
      }
    },
    { 'x.workflow.py': 'print(1)', 'notes.workflow.md': 'hello' },
  );
});

test('workflow, run and provider fields share dimensions across interface sizes', async () => {
  await visit(async page => {
    await page.setViewportSize({ width: 1024, height: 760 });
    for (const size of [10, 14, 18, 21]) {
      await page.locator('.rail-settings').click();
      await page.getByLabel('界面字号').selectOption(String(size));
      await page.keyboard.press('Escape');
      const height = Math.max(32, (24 * size) / 14 + 12);
      const checkField = async (selector: string) => {
        const field = page.locator(selector).first();
        await expect(field).toBeVisible();
        const bounds = await field.boundingBox();
        expect(bounds?.height).toBeCloseTo(height, 1);
        await expect(field).toHaveCSS('border-radius', '8px');
        const font = await field.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        expect(font).toBeCloseTo(size, 2);
      };
      await button(page, '新建工作流').click();
      await checkField('.wl-name');
      await page.keyboard.press('Escape');
      await button(page, '运行配置').click();
      await page.getByRole('tab', { name: '图模式', exact: true }).click();
      const modelGroup = page.locator('.cfg-groups details').filter({ hasText: '模型与提示词' });
      if ((await modelGroup.getAttribute('open')) === null) await modelGroup.locator('summary').click();
      await checkField('.cfg-grid select');
      await checkField('.cfg-filename input');
      const overlay = page.locator('.cfg-filename span');
      expect(await overlay.evaluate(el => parseFloat(getComputedStyle(el).lineHeight))).toBeCloseTo(height, 1);
      await button(page, '模型供应商').click();
      await checkField('.pv-form input');
      await checkField('.pv-form .custom-select-trigger');
      expect(await page.locator('.pv-form').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await button(page, '首页').click();
    }
  });
});

test('home separates task actions, definition links, pins and run-specific Agent drafts', async () => {
  const files = ['matmul', 'layernorm', 'attention', 'verify'];
  const runs = ['failed', 'paused', 'running', 'completed', 'failed'].map((status, i) => ({
    run_id: String(128 - i),
    label: files[Math.min(i, 3)],
    status,
    kind: 'workflow',
    format: 'graph-yaml@1',
    workflow_version: { kind: 'unverified', path: files[Math.min(i, 3)] + '.yaml' },
    created_at: new Date(Date.now() - i * 60000).toISOString(),
  }));
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/v1/runs' ? { runs } : []));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    await visit(
      async page => {
        const home = page.locator('.home-wrap');
        const pending = home.locator('.home-pending');
        await expect(pending).toHaveCount(2);
        await expect(pending.first()).toContainText('已暂停');
        await expect(home.getByText(/已运行/)).toBeVisible();
        await expect(home.locator('.home-resume')).toHaveCount(4);
        await expect(pending.locator('button .history-status')).toHaveCount(0);
        await expect(home.locator('.home-action')).toHaveText(['查看暂停项', '查看原因']);
        await expect(home.locator('button .history-status[data-status=running]')).toBeVisible();
        await home.getByRole('button', { name: '置顶 verify.yaml' }).click();
        await page.reload();
        await expect(home.locator('.home-row:has(.home-resume) .home-name').first()).toHaveText('verify');
        await button(page, '向 Agent 提问 · 运行 #128').click();
        const draft = page.getByRole('textbox', { name: '询问 Agent' });
        await expect(draft).toHaveValue(/#128/);
        await draft.fill((await draft.inputValue()) + '检查输入');
        await button(page, '向 Agent 提问 · 运行 #127').click();
        await expect(draft).toHaveValue('请查看运行 #127。\n检查输入');
        await button(page, '收起 Agent').click();
        await home.getByRole('button', { name: 'verify', exact: true }).click();
        await expect(page.getByRole('tab', { name: 'verify.yaml' })).toBeVisible();
      },
      Object.fromEntries(files.map(f => [f + '.yaml', 'workflow: ' + f + '\nnodes: [{id: run}]'])),
      'http://127.0.0.1:' + address.port,
    );
  } finally {
    server.close();
  }
});
