import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { CollaborationTaskStore } from '../../src/collaboration/taskStore';
import { listen } from '../collaboration-identity-fixture';
import { startPair } from '../collaboration-server-fixture';
import { launchWorkbench, workbenchPage } from './launch';

test.skip(process.platform === 'win32', 'Receiver fixture requires POSIX file isolation');

async function open(workspace: string, home: string) {
  const app = await launchWorkbench({
    workspace,
    env: { ...process.env, AXCOR_COLLABORATION_HOME: home },
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.setSize(1024, 720)));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const panel = page.getByRole('region', { name: 'Agent 协作' });
    const show = async () => {
      await button('文件').click();
      await button('build.yaml').click();
      await button('Agent').click();
      await button('Agent 协作').click();
      await expect(panel.getByLabel('已配对的协作 Agent')).toBeVisible();
      await expect(panel.getByLabel('远程协作 Agent 地址')).toHaveCount(0);
    };
    const review = async (question: string) => {
      await panel.getByRole('textbox', { name: '问题' }).fill(question);
      await button('创建协作任务').click();
      await button('生成受控证据快照').click();
      await expect(panel).toContainText('文件路径和正文保留在本机');
      await expect(panel).toContainText('alice / author → bob / reviewer');
      await expect(panel).toContainText('orders → checkout');
    };
    return { app, page, button, panel, show, review };
  } catch (error) {
    await app.close();
    throw error;
  }
}

test('an owner sees pending decisions without a workflow and can recover after cancellation', async () => {
  const pair = await startPair();
  const submit = async () => {
    const id = 'collab_' + randomUUID();
    const payload = pair.body(id);
    Object.assign(payload.task, { interaction: 'confirm_compatibility', question: '移除 submit_task() 的参数' });
    expect((await pair.exchange('POST', id, JSON.stringify(payload))).code).toBe(202);
    await pair.status(id, 'waiting_human');
    return id;
  };
  const cancelled = await submit();
  const { app, page, panel, button } = await open(pair.project, pair.bob);
  try {
    await expect(button('Agent')).toHaveAttribute('data-pending', '1');
    await button('Agent').click();
    await expect(button('Agent 协作')).toHaveAttribute('data-unread', 'true');
    await button('Agent 协作').click();
    await expect(panel).toContainText('alice');
    await expect(panel).toContainText('checkout');
    await expect(panel).toContainText('submit_task');
    await expect(panel).toContainText('consumer.py:1');
    await expect(panel).not.toContainText('never-share');
    await expect(button('发送决定')).toBeDisabled();
    await button('保留兼容').click();
    await expect(button('发送决定')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('receiver.png'), animations: 'disabled', scale: 'css' });
    await pair.exchange('DELETE', cancelled);
    await button('发送决定').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('待办');
    await dialog.getByRole('button').last().click();
    await expect(panel).toContainText('暂无待确认的接口变更');
    const active = await submit();
    await button('刷新收件箱').click();
    await button('协同迁移').click();
    await panel.getByLabel('给发起人的说明').fill('下周先切换结账项目');
    await button('发送决定').click();
    await expect(panel).toContainText('已回复 alice');
    await expect(button('Agent')).not.toHaveAttribute('data-pending', '1');
    const result = await pair.get(active);
    expect(result.status).toBe('completed');
    expect(result.followUps[0].answer).toMatchObject({ choice: 'migrate', text: '下周先切换结账项目' });
    expect(await new CollaborationTaskStore(pair.project).list()).toEqual([]);
  } finally {
    await app.close();
    await pair.cleanup();
  }
});

test('paired agents enforce receiver scope, deliver in the background and display the verified result', async () => {
  const docker = process.env.AXCOR_E2E_PEER_HOME;
  const pair =
    docker && process.env.AXCOR_E2E_PEER_WORKSPACE
      ? { alice: docker, workspace: process.env.AXCOR_E2E_PEER_WORKSPACE, cleanup: async () => {} }
      : await startPair();
  const { app, page, panel, button, review, show } = await open(pair.workspace, pair.alice);
  try {
    await show();
    await expect(panel.getByRole('combobox')).toContainText('bob · reviewer / checkout');
    await panel.getByRole('checkbox').check();
    await review('权限核对 submit_task()');
    await button('一次确认并发送').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('协作方未授权');
    await dialog.getByRole('button').last().click();
    await expect(panel.getByRole('status')).toHaveText('受阻');
    await button('新建任务').click();
    await expect(panel.getByRole('checkbox')).not.toBeChecked();
    await review('修改 submit_task() 会影响哪些调用方？');
    await panel.getByText('核对身份指纹').click();
    await expect(panel.locator('.collaboration-recipient details')).toContainText(/[a-f0-9]{64}/);
    expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await panel.getByText('核对身份指纹').click();
    await expect(button('一次确认并发送')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('review.png') });
    await button('一次确认并发送').click();
    await expect(panel.getByRole('status')).toHaveText('已排队');
    await panel.getByRole('button', { name: '关闭', exact: true }).click();
    const store = new CollaborationTaskStore(pair.workspace);
    await expect.poll(async () => (await store.list())[0].status, { timeout: 12000 }).toBe('completed');
    await expect(button('Agent 协作')).toHaveAttribute('title', '有新的协作结果');
    await button('Agent 协作').click();
    await panel
      .getByRole('button', { name: /修改 submit_task/ })
      .first()
      .click();
    await expect(panel.getByRole('status')).toHaveText('已完成');
    await expect(panel.getByRole('region', { name: '调用位置' })).toContainText(
      docker ? 'checkout.py:5' : 'consumer.py:1',
    );
    await expect(panel).not.toContainText('never-share');
    await page.screenshot({ path: test.info().outputPath('completed.png') });
  } finally {
    await app.close();
    await pair.cleanup();
  }
});

test('manual refresh and cancellation work while the receiving agent is waiting for a model', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  const model = createServer(async (_request, response) => {
    await pending;
    response.end(JSON.stringify({ choices: [{ message: { content: 'Late advice' } }] }));
  });
  const port = await listen(model);
  const pair = await startPair({
    COLLABORATOR_MODEL: 'mock',
    COLLABORATOR_MODEL_BASE_URL: 'http://127.0.0.1:' + port,
  });
  const { app, panel, button, show, review } = await open(pair.workspace, pair.alice);
  try {
    await show();
    await review('检查 submit_task()');
    await button('一次确认并发送').click();
    await button('刷新状态').click();
    await expect(panel.getByRole('status')).toHaveText('分析中');
    await button('取消任务').click();
    await expect(panel.getByRole('status')).toHaveText('已取消');
    await expect(button('刷新状态')).toHaveCount(0);
    const [task] = await new CollaborationTaskStore(pair.workspace).list();
    expect((await pair.get(task.id)).status).toBe('cancelled');
  } finally {
    release();
    model.close();
    await app.close();
    await pair.cleanup();
  }
});

test('reopening the workspace reconciles an offline dispatch without reopening the sidebar', async () => {
  const pair = await startPair();
  const first = await open(pair.workspace, pair.alice);
  let app = first.app;
  try {
    await pair.stop();
    await first.show();
    await first.review('离线提交 submit_task()');
    await first.button('一次确认并发送').click();
    const dialog = first.page.getByRole('dialog');
    await expect(dialog).toContainText('可信连接');
    await dialog.getByRole('button').last().click();
    await expect(first.panel.getByRole('status')).toHaveText('等待重连');
    await app.close();
    await pair.restart();
    app = (await open(pair.workspace, pair.alice)).app;
    const store = new CollaborationTaskStore(pair.workspace);
    await expect.poll(async () => (await store.list())[0].status, { timeout: 15000 }).toBe('completed');
    const [task] = await store.list();
    expect(task.delivery?.revision).toBe(3);
    expect(task.evidence.map(item => item.sourceKind)).toEqual(['snapshot', 'file']);
  } finally {
    await app.close();
    await pair.cleanup();
  }
});
