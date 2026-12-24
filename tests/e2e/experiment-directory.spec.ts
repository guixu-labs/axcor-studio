import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../../src/workflowCheckout';
import { launchWorkbench, workbenchPage } from './launch';

test('organizes experiments and keeps the selected baseline after a new score', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'directory-')));
  const workspace = path.join(root, 'project');
  const reports = path.join(root, 'run-evidence');
  await fs.mkdir(workspace);
  await fs.mkdir(reports);
  const save = async (index: number, total: number, outcome = 'completed', input = 'b') => {
    const runId = 'run-' + index;
    const runCreatedAt = '2026-01-0' + index + 'T00:00:00Z';
    const id = createHash('sha256')
      .update(JSON.stringify([workspace, runId, runCreatedAt]))
      .digest('hex');
    const scoreSnapshot = {
      runId,
      runCreatedAt,
      total,
      scoredAt: runCreatedAt,
      review: 'none',
      inputHash: input.repeat(64),
      models: ['demo'],
      durationMs: 2000,
      totalTokens: 100,
      dimensions: [],
      config: {
        insightVersion: '1',
        scorerVersion: '2',
        ruleItemVersion: 3,
        definitionsHash: 'c'.repeat(64),
        weights: { D2: 1 },
      },
    };
    const record = {
      runId,
      runCreatedAt,
      workspaceRoot: workspace,
      workflowPath: 'workflow.yml',
      baselineAt: runCreatedAt,
      state: 'ready',
      outcome,
      sourceCommit: 'a'.repeat(40),
      changes: [],
      scoreSnapshot,
    };
    await fs.writeFile(path.join(reports, id + '.json'), JSON.stringify(record));
  };
  await save(1, 78);
  await save(2, 84);
  const app = await launchWorkbench({ workspace, env: { ...process.env, AXCOR_STUDIO_USER_DATA: root } });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const sidebar = page.locator('.left-workbench');
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'true');
    await button('实验').click();
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'false');
    await button('文件').click();
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'true');
    await button('实验').click();
    const rows = page.locator('.directory-scroll tbody tr');
    const row = (n: number) => rows.filter({ hasText: '#00' + n });
    const pick = (n: number) => row(n).getByRole('checkbox');
    await expect(rows).toHaveCount(2);
    await expect(row(1).locator('[data-column=name] strong')).toHaveText('workflow.yml');
    await expect(row(1).locator('[data-column=name] small')).toHaveCount(0);
    await expect(row(1).locator('[data-column=score]')).toHaveText('78');
    await expect(row(1).locator('[data-column=delta]')).toHaveCount(0);
    const toolbar = page.locator('.directory-toolbar');
    await expect(toolbar.getByRole('button', { name: '按工作流分组' })).toHaveText('分组');
    await expect(toolbar.getByRole('button', { name: '效果趋势' })).toBeInViewport();
    const positions = await toolbar
      .locator(':scope > input, :scope > button, :scope > details > summary')
      .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
    expect(positions).toHaveLength(5);
    expect(new Set(positions).size).toBe(1);
    await expect(button('筛选')).toHaveCount(0);
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'false');
    const views = page.locator('.directory-views');
    await expect(views.getByRole('button', { name: '全部' })).toContainText('2');
    await expect(page.getByRole('button', { name: /^对比实验/ })).toHaveCount(0);
    await page.getByRole('searchbox').fill('missing workflow');
    await expect(page.getByText('没有符合条件的实验。')).toBeVisible();
    await expect(button('配置隔离运行')).toHaveCount(0);
    await button('清除条件').click();
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect(rows).toHaveCount(2);
    await page.getByRole('searchbox').fill('#001');
    await expect(button('全部')).toContainText('1');
    await page.getByRole('searchbox').clear();
    await expect(page.getByRole('combobox', { name: '排序', exact: true })).toHaveCount(0);
    const time = button('按创建时间排序');
    await expect(time).toContainText('↓');
    await time.click();
    await expect(time).toContainText('↑');
    await expect(rows.first()).toContainText('#001');
    const firstTop = () => rows.first().evaluate(node => node.getBoundingClientRect().top);
    const top = await firstTop();
    const scoreFilter = button('筛选评分');
    await scoreFilter.click();
    const menu = page.getByRole('dialog');
    await menu.getByLabel('筛选值').fill('80');
    await button('应用').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('#002');
    await expect(scoreFilter).toHaveAttribute('data-active', 'true');
    expect(await firstTop()).toBe(top);
    const columns = page.getByText('列设置', { exact: true });
    await columns.click();
    await page.getByRole('checkbox', { name: '评分', exact: true }).uncheck();
    const columnPanel = page.locator('.directory-columns > div');
    await expect(columnPanel).toBeVisible();
    await toolbar.click({ position: { x: 100, y: 15 } });
    await expect(columnPanel).toBeHidden();
    await expect(scoreFilter).toHaveCount(0);
    await views.getByRole('button', { name: '评分 ≥ 80' }).click();
    await menu.getByLabel('条件').selectOption('range');
    await menu.getByLabel('起始值').fill('78');
    await menu.getByLabel('结束值').fill('78');
    await button('应用').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('#001');
    await button('移除评分筛选').click();
    await expect(rows).toHaveCount(2);
    await columns.click();
    await page.getByRole('checkbox', { name: '评分', exact: true }).check();
    await page.keyboard.press('Escape');
    await expect(columnPanel).toBeHidden();
    await expect(columns).toBeFocused();
    await button('筛选创建时间').click();
    await menu.getByLabel('条件').selectOption('dates');
    const day = await row(1)
      .locator('time')
      .evaluate(node => {
        const date = new Date(node.getAttribute('datetime')!);
        return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      });
    await menu.getByLabel('起始值').fill(day);
    await menu.getByLabel('结束值').fill(day);
    await button('应用').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('#001');
    await button('筛选评分').click();
    await menu.getByLabel('筛选值').fill('80');
    await page.keyboard.press('Escape');
    await expect(rows).toHaveCount(1);
    await button('清空筛选').click();
    await button('筛选编号').click();
    await menu.getByLabel('筛选值').fill('#002');
    await button('应用').click();
    await page.getByRole('searchbox').fill('#002');
    await button('清空筛选').click();
    await expect(rows.first()).toContainText('#001');
    await expect(page.locator('.directory-conditions')).toHaveCount(0);
    await time.click();
    await expect(time).toContainText('↓');
    await expect(rows.first()).toContainText('#002');
    const handle = page.getByRole('separator', { name: '实验名称列宽' });
    const nameCell = row(1).locator('[data-column=name]');
    const scoreCell = row(1).locator('[data-column=score]');
    const width = await nameCell.evaluate(el => el.clientWidth);
    const other = await scoreCell.evaluate(el => el.clientWidth);
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 54, box.y + 10, { steps: 5 });
    await page.mouse.up();
    await expect(handle).toHaveAttribute('aria-valuenow', String(width + 50));
    expect(await nameCell.evaluate(el => el.clientWidth)).toBe(width + 50);
    expect(await scoreCell.evaluate(el => el.clientWidth)).toBe(other);
    await expect(rows.first()).toContainText('#002');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuenow', String(width + 42));
    await handle.dblclick();
    await expect(handle).toHaveAttribute('aria-valuenow', String(width));
    await pick(1).check();
    expect(await firstTop()).toBe(top);
    await button('设为基线').click();
    await button('更多').click();
    await expect(button('删除本地实验')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(row(2)).toContainText('+6');
    await save(1, 95);
    await button('刷新实验').click();
    await expect(button('更新基线')).toBeVisible();
    await expect(row(2)).toContainText('+6');
    await button('更新基线').click();
    await expect(row(2)).toContainText('-11');
    await button('基线历史').click();
    const history = page.getByRole('dialog', { name: '基线历史' });
    await history.getByRole('radio').check();
    await expect(history).toContainText('同一实验的不同评分快照');
    await expect(history.getByRole('cell', { name: '-17', exact: true })).toBeVisible();
    await expect(row(2)).toContainText('-11');
    await button('确认恢复基线').click();
    await expect(row(2)).toContainText('+6');
    await button('更新基线').click();
    await expect(row(2)).toContainText('-11');
    await button('效果趋势').click();
    const trends = page.getByRole('region', { name: '效果趋势' });
    expect(await firstTop()).toBe(top);
    const splitter = page.getByRole('separator', { name: '调整效果趋势面板高度' });
    const boxBefore = (await splitter.boundingBox())!;
    await page.mouse.move(boxBefore.x + 100, boxBefore.y + 6);
    await page.mouse.down();
    await page.mouse.move(boxBefore.x + 100, boxBefore.y - 18, { steps: 4 });
    await page.mouse.up();
    expect((await splitter.boundingBox())!.y).toBeCloseTo(boxBefore.y - 24, 0);
    expect(await firstTop()).toBe(top);
    await button('最大化效果趋势面板').click();
    await expect(page.locator('.directory-actions')).toBeHidden();
    await button('还原效果趋势面板').click();
    await button('关闭效果趋势面板').click();
    await button('效果趋势').click();
    await expect.poll(async () => (await splitter.boundingBox())?.y).toBe(boxBefore.y - 24);
    await splitter.press('Home');
    expect(await firstTop()).toBe(top);
    await expect(trends.locator('.trend-point')).toHaveCount(2);
    await expect(trends.locator('.trend-label').first()).toBeInViewport({ ratio: 1 });
    await expect(trends).not.toContainText('失败或中止');
    await expect(trends.getByLabel('实验范围')).toHaveValue('matched');
    await trends.getByRole('button', { name: '耗时' }).click();
    await expect(trends.locator('.trend-point').first()).toContainText('2 s');
    await trends.getByRole('button', { name: '评分', exact: true }).click();
    await trends.getByRole('button', { name: '基线 95' }).click();
    await expect(trends.locator('.trend-reference')).toHaveCount(0);
    await trends.getByLabel('汇总方式').selectOption('median');
    await expect(trends.locator('.trend-single')).toContainText('89.5');
    await trends.locator('.trend-single button').click();
    await expect(trends.locator('.trend-samples button')).toHaveCount(2);
    await button('效果趋势').click();
    await pick(2).check();
    await button('添加标签').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('nightly');
    await dialog.getByRole('button', { name: '添加标签' }).click();
    await page.getByText('列设置', { exact: true }).click();
    await expect(page.locator('.directory-columns input[type=range]')).toHaveCount(0);
    await page.locator('.directory-columns label').filter({ hasText: '实验标签' }).locator('[type=checkbox]').check();
    await page.getByText('列设置', { exact: true }).click();
    await expect(row(1).locator('[data-column=tags]')).toHaveText('#nightly');
    await expect(row(2)).toContainText('#nightly');
    await pick(2).check();
    await button('归档').click();
    await expect(rows).toHaveCount(1);
    await expect(button('已归档')).toContainText('1');
    await button('已归档').click();
    await pick(2).check();
    await button('恢复').click();
    await button('全部').click();
    await expect(row(2)).toBeVisible();
    await pick(2).check();
    await button('更多').click();
    await button('删除本地实验').click();
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(row(2)).toBeVisible();
    await button('更多').click();
    await button('删除本地实验').click();
    await dialog.getByRole('button', { name: '删除本地实验' }).click();
    await expect(rows).toHaveCount(1);
    await expect(row(1)).toContainText('基线 95');
    await save(3, 60, 'failed');
    await save(4, 70, 'completed', 'c');
    await button('刷新实验').click();
    await expect(rows).toHaveCount(3);
    await button('效果趋势').click();
    await expect(trends).toContainText('1 次失败或中止');
    await expect(trends).toContainText('已排除 1 次');
    await trends.getByRole('button', { name: '查看全部数据' }).click();
    await expect(trends.locator('.trend-point')).toHaveCount(2);
    await expect(trends).toContainText('数值仅供参考');
    await button('关闭 实验列表').click();
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'true');
    await button('文件').click();
    await button('实验').click();
    await button('关闭 实验列表').click();
    await expect(sidebar).toHaveAttribute('data-sidebar-open', 'false');
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('links cached Docker summaries only on request in an empty Git project', async () => {
  const workspace = test.info().outputPath('workspace');
  await fs.mkdir(workspace, { recursive: true });
  await git(workspace, ['init', '-q']);
  await git(workspace, [
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--allow-empty',
    '-qm',
    'start',
  ]);
  const app = await launchWorkbench({ workspace, args: ['--user-data-dir=' + test.info().outputPath('profile')] });
  try {
    const page = await workbenchPage(app);
    await page.evaluate(() => {
      const time = '2026-01-10T10:00:00Z';
      localStorage.setItem(
        'experiment-summaries:v1:docker-test',
        JSON.stringify({
          syncedAt: time,
          label: 'Docker fixture',
          records: [
            {
              runId: 'remote-graph',
              runCreatedAt: time,
              baselineAt: time,
              projectIdentity: 'docker-test',
              workspaceRoot: '',
              state: 'ready',
              experimentId: 'd'.repeat(64),
              executionEnvironment: 'docker',
              workflowPath: 'cached.yaml',
              summary: { artifacts: 2 },
            },
          ],
        }),
      );
    });
    await page.getByRole('button', { name: '实验', exact: true }).click();
    await page.getByText('关联环境', { exact: true }).click();
    const source = page.getByRole('checkbox', { name: 'Docker fixture', exact: true });
    const row = page.locator('.version-experiment-row');
    await expect(row).toHaveCount(0);
    await expect(page.getByText('暂无实验', { exact: true })).toBeVisible();
    await source.check();
    await expect(page.getByRole('button', { name: '按工作流分组' })).toBeEnabled();
    await expect(page.getByRole('button', { name: '效果趋势' })).toBeEnabled();
    await expect(page.getByRole('button', { name: '配置隔离运行' })).toHaveCount(0);
    await expect(row).toContainText('cached.yaml');
    await row.click();
    await expect(page.locator('.experiment-report:visible')).toContainText('remote-graph');
    await expect(page.getByRole('button', { name: '复现实验' })).toHaveCount(0);
    await page.getByRole('tab', { name: '实验列表' }).click();
    await source.uncheck();
    await expect(row).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('offers isolated setup without starting a run and retries a failed experiment fetch', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'empty-experiments-'));
  const remote = test.info().outputPath('team.git');
  const app = await launchWorkbench({ workspace, args: ['--user-data-dir=' + test.info().outputPath('profile')] });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('实验').click();
    const fetch = button('获取远端更新');
    const configure = button('配置隔离运行');
    await expect(configure).toBeInViewport();
    await expect(page.getByText(/当前工作区还没有 Git 仓库/)).toBeVisible();
    await expect(page.getByText('请先为项目配置 Git 远端。')).toBeVisible();
    await expect(fetch).toBeDisabled();
    await expect(button('效果趋势')).toBeDisabled();
    await configure.click();
    await expect(page.getByRole('tab', { name: '工作流 · Graph', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('radio', { name: '隔离工作区运行' })).toBeChecked();
    await expect(button('核对运行配置')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.run-detail')).toHaveCount(0);

    await git(workspace, ['init', '-q']);
    await git(workspace, ['remote', 'add', 'origin', remote]);
    await page.getByRole('tab', { name: '实验列表' }).click();
    await expect(fetch).toBeEnabled();
    await expect(page.getByText('请先在「版本」中创建首次提交。')).toBeVisible();
    await fetch.click();
    const failure = page.getByRole('dialog', { name: '操作失败' });
    await expect(failure).toContainText('team.git');
    await failure.getByRole('button', { name: '关闭' }).click();
    await expect(page.getByText('暂无实验', { exact: true })).toHaveCount(0);
    await git(workspace, ['init', '--bare', '-q', remote]);
    await button('重新获取').click();
    await expect(page.getByText('已获取远端更新。')).toBeVisible();
    await expect(configure).toBeVisible();
    await expect(fetch).toBeEnabled();
  } finally {
    await app.close();
    await fs.rm(workspace, { recursive: true, force: true });
  }
});
