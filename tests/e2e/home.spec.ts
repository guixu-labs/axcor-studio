import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchWorkbench, workbenchPage } from './launch';

async function visit(run: (page: Page, root: string) => Promise<void>, files: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'axcor-home-'));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const app = await launchWorkbench({
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
    workspace: root,
  });
  try {
    const page = await workbenchPage(app);
    page.setDefaultTimeout(5000);
    await expect(page.getByRole('heading', { name: '想构建什么工作流？' })).toBeVisible();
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
    await expect(page.getByRole('tab', { name: 'verify.yaml' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '想构建什么工作流？' })).toBeHidden();
    expect(await readdir(root)).toEqual(['verify.yaml']);
    const text = await readFile(path.join(root, 'verify.yaml'), 'utf8');
    expect(text).toMatch(/workflow:.*verify/);
    expect(text).toContain('id: verify');
    await button(page, '关闭 verify.yaml').click();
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
    expect(await readFile(path.join(root, 'verify.yaml'), 'utf8')).toBe(text);
    await expect(page.getByLabel('工作流文件名')).toHaveValue('verify');
    await page.keyboard.press('Escape');
    await button(page, '运行记录').click();
    await expect(page.getByRole('heading', { name: '暂无运行记录' })).toBeVisible();
    await button(page, '配置 Graph').click();
    await expect(page.getByRole('tab', { name: 'Graph', exact: true })).toHaveAttribute('aria-selected', 'true');
    await button(page, '首页').click();
    await expect(button(page, '新建工作流')).toBeVisible();
    await expect(page.locator('.home-wrap').getByText('发起独立会话')).toHaveCount(0);
    await button(page, '当前任务').click();
    await expect(page.getByText('当前没有进行中的任务')).toBeVisible();
    await expect(page.locator('.home-wrap').getByText('发起独立会话')).toHaveCount(0);
    await button(page, '运行记录').click();
    await button(page, '发起独立会话').click();
    await expect(page.getByRole('tab', { name: /Controller Session/ })).toHaveAttribute('aria-selected', 'true');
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
      await expect(page.getByRole('tab', { name: 'train-copy.yaml' })).toBeVisible();
      expect(await readFile(path.join(root, 'train-copy.yaml'), 'utf8')).toBe('workflow: Train');
      await page.reload();
      await button(page, '工作流').click();
      await expect(library.getByTitle('取消收藏 nested/train.yml')).toBeVisible();
    },
    {
      'nested/train.yml': 'workflow: Train',
      'report.workflow.py': 'print(1)',
      'read.workflow.md': '# text',
      'README.md': '# ignored',
      'run.py': 'pass',
    },
  );
});
test('home and Agent share one draft, opening settings never sends it, artwork follows appearance', async () => {
  await visit(async page => {
    const task = page.getByRole('textbox', { name: '描述任务' });
    await task.fill('刚刚的任务');
    await task.press('Enter');
    await expect(page.getByLabel('地址', { exact: true })).toBeVisible();
    await page.locator('.modal-close').click();
    await expect(task).toHaveValue('刚刚的任务');
    await button(page, 'Agent').click();
    await expect(task).toHaveCount(0);
    const agent = page.getByRole('textbox', { name: '询问 Agent' });
    await expect(agent).toHaveValue('刚刚的任务');
    await agent.fill('修改草稿');
    await button(page, '收起 Agent').click();
    await expect(task).toHaveValue('修改草稿');
    for (const name of ['工业像素', '苹果风', '赛博朋克', 'Linear']) {
      await page.locator('.rail-settings').click();
      await page.getByLabel('首页风格', { exact: true }).click();
      await page.getByRole('option', { name, exact: true }).click();
      await page.locator('.modal-close').click();
      if (name === 'Linear') await expect(page.locator('.home-logo')).toBeVisible();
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
    { 'a.yaml': 'workflow: A', 'b.yml': 'workflow: B' },
  );
});
test('Graph excludes text and Python workflows even for typed paths', async () => {
  await visit(
    async page => {
      await button(page, '文件').click();
      await button(page, 'x.workflow.py').click();
      await button(page, '运行配置').click();
      const program = page.getByLabel('运行文件', { exact: true });
      await expect(program).toHaveAttribute('placeholder', '');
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
