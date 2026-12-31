import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { CollaborationTaskStore } from '../../src/collaboration/taskStore';
import { listen } from '../collaboration-identity-fixture';
import { startPair } from '../collaboration-server-fixture';
import { launchWorkbench, workbenchPage } from './launch';

test.skip(process.platform === 'win32', 'Receiver fixture requires POSIX file isolation');

async function open(workspace: string, home: string, profile = 'profile') {
  const app = await launchWorkbench({
    workspace,
    env: { ...process.env, AXCOR_COLLABORATION_HOME: home },
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath(profile)],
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

test('two workbenches clarify the approved symbol and return an owner decision with its evidence', async () => {
  test.setTimeout(60_000);
  const root = process.env.AXCOR_E2E_PEERS_ROOT;
  const pair = root
    ? {
        workspace: path.join(root, 'orders'),
        project: path.join(root, 'checkout'),
        alice: path.join(root, 'alice'),
        bob: path.join(root, 'bob'),
        cleanup: async () => {},
      }
    : await startPair();
  const alice = await open(pair.workspace, pair.alice, 'author');
  const { page, button, panel, show } = alice;
  let owner: Awaited<ReturnType<typeof open>> | undefined;
  const shot = (name: string) =>
    page.screenshot({
      path: test.info().outputPath(name + '.png'),
      animations: 'disabled',
      scale: 'css',
    });
  try {
    await show();
    await panel.getByRole('textbox', { name: '问题' }).fill('我要修改 submit_task 接口，帮我和 bob 确认兼容性');
    await expect(button('负责人确认')).toHaveAttribute('aria-pressed', 'true');
    await shot('request');
    await button('创建协作任务').click();
    await alice.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 640));
    await button('生成受控证据快照').click();
    await expect(panel).toContainText('可自动补充 · submit_task');
    await expect(panel).toContainText('请 bob 确认兼容要求');
    await expect(panel.getByText(/文件路径和正文保留在本机/)).toBeInViewport({ ratio: 1 });
    await expect(button('一次确认并发送')).toBeInViewport({ ratio: 1 });
    await shot('scope');
    await panel.getByText('查看清单', { exact: true }).click();
    await panel.locator('.collaboration-snapshot-summary pre').scrollIntoViewIfNeeded();
    await expect(panel.locator('.collaboration-snapshot-summary pre')).toBeInViewport({ ratio: 1 });
    await expect(button('一次确认并发送')).toBeInViewport({ ratio: 1 });
    await button('一次确认并发送').click();
    await expect(panel.getByRole('status')).toHaveText('待 bob 确认', { timeout: 15000 });
    await expect(panel.getByRole('status')).toBeInViewport({ ratio: 1 });
    await expect(panel).toContainText('Agent 已自动补充');
    await expect(panel.getByLabel('补充接口名')).toHaveCount(0);
    await shot('waiting');
    await button('Agent').click();
    await expect(button('Agent')).not.toHaveAttribute('data-pending', '1');
    owner = await open(pair.project, pair.bob, 'reviewer');
    await expect(owner.button('Agent')).toHaveAttribute('data-pending', '1');
    await owner.button('Agent').click();
    await owner.button('Agent 协作').click();
    await owner.button('保留兼容').click();
    await owner.panel.getByLabel('给发起人的说明').fill('旧参数请保留到下一次发布');
    await owner.page.screenshot({
      path: test.info().outputPath('decision.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await owner.button('发送决定').click();
    await expect(owner.panel).toContainText('已回复 alice');
    await expect(button('Agent')).toHaveAttribute('title', '有新的协作结果', { timeout: 20000 });
    await button('Agent').click();
    await expect(button('Agent 协作')).toHaveAttribute('data-unread', 'true');
    await button('Agent 协作').click();
    await panel
      .getByRole('button', { name: /我要修改 submit_task/ })
      .first()
      .click();
    await expect(panel.getByRole('status')).toHaveText('已完成');
    await expect(button('Agent')).not.toHaveAttribute('data-unread', 'true');
    await expect(panel).toContainText('bob · 保留兼容');
    await expect(panel).toContainText('旧参数请保留到下一次发布');
    await expect(panel).toContainText('回归测试');
    await expect(panel.locator('.collaboration-evidence details')).toHaveCount(root ? 2 : 1);
    await expect(panel).not.toContainText('never-share');
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shot('result');
    const [task] = await new CollaborationTaskStore(pair.workspace).list();
    expect(task.followUps?.map(turn => turn.answer?.choice)).toEqual(['suggest', 'keep']);
  } finally {
    await owner?.app.close();
    await alice.app.close();
    await pair.cleanup();
  }
});

test('missing information is visible outside the sidebar and a person can correct a name or decline', async () => {
  test.setTimeout(60000);
  const pair = await startPair();
  const { app, panel, page, button, show, review } = await open(pair.workspace, pair.alice);
  try {
    await show();
    await review('变更会影响哪些调用方？');
    await button('一次确认并发送').click();
    await button('Agent').click();
    await expect(button('Agent')).toHaveAttribute('data-pending', '1', { timeout: 10000 });
    await button('Agent').click();
    await button('Agent 协作').click();
    await panel.getByRole('button', { name: /变更会影响/ }).click();
    await expect(panel.getByRole('status')).toHaveText('待我补充');
    const input = panel.getByLabel('补充接口名');
    await input.fill('not/a/path');
    await button('补充并继续').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('接口名');
    await dialog.getByRole('button').last().click();
    await input.fill('submit_task');
    await page.screenshot({ path: test.info().outputPath('manual.png'), animations: 'disabled', scale: 'css' });
    await button('补充并继续').click();
    await expect(panel.getByRole('status')).toHaveText('已完成', { timeout: 10000 });
    await expect(button('Agent')).not.toHaveAttribute('data-pending', '1');
    await button('新建任务').click();
    await review('删除 unknown_api() 有影响吗？');
    await button('一次确认并发送').click();
    await expect(panel.getByRole('status')).toHaveText('待我补充', { timeout: 10000 });
    await expect(panel).toContainText('未找到 unknown_api');
    await button('无法补充').click();
    await expect(panel.getByRole('status')).toHaveText('受阻');
    await expect(dialog).toHaveCount(0);
    await button('新建任务').click();
    await button('只分析').click();
    await review('请确认 submit_task() 的兼容性');
    await button('一次确认并发送').click();
    await expect(panel.getByRole('status')).toHaveText('已完成', { timeout: 10000 });
    const [legacy] = await new CollaborationTaskStore(pair.workspace).list();
    expect(legacy.interaction).toBeUndefined();
  } finally {
    await app.close();
    await pair.cleanup();
  }
});

test('restart restores a waiting question but hides an altered local answer', async () => {
  test.setTimeout(60000);
  const pair = await startPair();
  let ui = await open(pair.workspace, pair.alice);
  try {
    await ui.show();
    await ui.review('接口调用有哪些？');
    await ui.button('一次确认并发送').click();
    await expect(ui.panel.getByRole('status')).toHaveText('待我补充', { timeout: 12000 });
    await ui.button('新建任务').click();
    await ui.review('检查 submit_task 接口');
    await ui.button('一次确认并发送').click();
    await expect(ui.panel.getByRole('status')).toHaveText('已完成', { timeout: 15000 });
    await ui.app.close();
    const store = new CollaborationTaskStore(pair.workspace);
    const [done] = await store.list();
    expect(done.followUps?.[0].answer?.choice).toBe('suggest');
    await store.update(done.id, task => {
      task.followUps![0].answer!.text = 'unverified_local_answer';
      return task;
    });
    ui = await open(pair.workspace, pair.alice);
    await expect(ui.button('Agent')).toHaveAttribute('data-pending', '1');
    await ui.show();
    await ui.panel.getByRole('button', { name: /检查 submit_task/ }).click();
    const dialog = ui.page.getByRole('dialog');
    await expect(dialog).toContainText('本地协作记录校验失败');
    await dialog.getByRole('button').last().click();
    await expect(ui.panel).not.toContainText('unverified_local_answer');
    await expect(ui.panel.getByRole('region', { name: '调用位置' })).toHaveCount(0);
    await ui.button('新建任务').click();
    await ui.panel.getByRole('button', { name: /接口调用有哪些/ }).click();
    await ui.button('无法补充').click();
    await expect(ui.panel.getByRole('status')).toHaveText('受阻');
    await expect(ui.button('Agent')).not.toHaveAttribute('data-pending', '1');
  } finally {
    await ui.app.close();
    await pair.cleanup();
  }
});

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

type Studio = Awaited<ReturnType<typeof open>>;
async function chat(studio: Studio, text: string, magic = false) {
  const input = studio.page.getByRole('textbox', { name: magic ? 'Magic Bar' : '询问 Agent' });
  await input.fill(text);
  await input.press('Enter');
  await expect(input).toHaveValue('');
}
async function captureChat(studio: Studio, name: string) {
  const sidebar = studio.page.getByLabel('Axcor Agent', { exact: true });
  await expect(sidebar).toBeVisible();
  await expect(studio.panel).toHaveCount(0);
  const log = sidebar.getByRole('log');
  expect(await log.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await sidebar.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', scale: 'css' });
}

test('chat only: Alice asks from Magic Bar and Bob replies in Agent without opening the panel', async () => {
  test.setTimeout(60_000);
  const pair = await startPair();
  const alice = await open(pair.workspace, pair.alice, 'author');
  let bob: Studio | undefined;
  try {
    await alice.button('文件').click();
    await alice.button('build.yaml').click();
    const question =
      '我准备修改 submit_task 接口，把 priority 改成必须使用关键字传参，帮我和 Bob 确认一下有没有影响。';
    await chat(alice, question, true);
    const review = alice.page.getByRole('region', { name: '发送预览' });
    await expect(review).toContainText('bob · checkout / reviewer');
    await expect(review).toContainText('可自动补充 · submit_task');
    await expect(review).toContainText('仅检索');
    const store = new CollaborationTaskStore(pair.workspace);
    const [draft] = await store.list();
    expect(draft).toMatchObject({ status: 'awaiting_approval', question, scope: { tools: ['search'] } });
    expect(draft.delivery).toBeUndefined();
    await expect(alice.button('确认发送')).toBeInViewport({ ratio: 1 });
    await captureChat(alice, 'chat-review');
    await chat(alice, '确认发送');
    const task = alice.page.getByRole('region', { name: '协作任务' });
    await expect(task).toContainText('待 bob 确认', { timeout: 15000 });
    await captureChat(alice, 'chat-waiting');
    await alice.button('Agent').click();
    bob = await open(pair.project, pair.bob, 'reviewer');
    await bob.button('Agent').click();
    const incoming = bob.page.getByRole('region', { name: '待我确认' });
    await expect(incoming).toContainText('alice');
    await expect(incoming).toContainText('submit_task');
    await incoming.locator('summary').click();
    await expect(incoming).toContainText('consumer.py:1');
    await expect(incoming).not.toContainText('never-share');
    await captureChat(bob, 'chat-incoming');
    const note = '让他先保留兼容，我们下个版本再迁移。';
    await chat(bob, note);
    const preview = bob.page.getByRole('region', { name: '发送预览' });
    await expect(preview).toContainText('保留兼容');
    await expect(preview).toContainText(note);
    expect((await pair.get(draft.id)).status).toBe('waiting_human');
    await captureChat(bob, 'chat-reply');
    await chat(bob, '确认发送');
    await expect(incoming).toHaveCount(0);
    await expect(bob.page.getByRole('log', { name: 'Agent', exact: true })).toContainText('已回复 alice');
    await expect(alice.button('Agent')).toHaveAttribute('data-unread', 'true', { timeout: 20000 });
    await alice.button('Agent').click();
    await expect(task).toContainText('已完成');
    await expect(task).toContainText('bob · 保留兼容');
    await expect(task).toContainText(note);
    await expect(task).toContainText('回归测试');
    await expect(task).toContainText('consumer.py:1');
    await expect(task).not.toContainText('never-share');
    await expect(alice.button('Agent 协作')).not.toHaveAttribute('data-unread', 'true');
    await captureChat(alice, 'chat-result');
    await chat(alice, 'Bob 回复了吗？');
    await expect(task).toHaveCount(1);
    await expect(task).toContainText(note);
    await chat(alice, '生成评审摘要');
    const summary = alice.page.getByRole('region', { name: '评审摘要' });
    await summary.locator('summary').click();
    await expect(summary).toContainText(note);
    await expect(summary).toContainText('consumer.py:1');
    await expect(summary).toContainText('sha256:');
    await expect(summary).toContainText(draft.id);
    await expect(summary).not.toContainText('never-share');
    await chat(alice, '生成兼容性测试清单 #' + draft.id.slice(7, 15), true);
    const checklist = alice.page.getByRole('region', { name: '兼容性测试清单' });
    await expect(checklist).toContainText('- [ ] consumer.py:1');
    await expect(checklist).toContainText('沿用旧参数');
    await expect(checklist).toContainText('尚未运行测试');
    await captureChat(alice, 'chat-checklist');
    // Keep the host clipboard unchanged while testing the complete copy payload.
    await alice.page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    await checklist.getByRole('button', { name: '复制草稿' }).click();
    await expect(checklist).toContainText('已复制');
    const copied = await alice.page.locator('body').getAttribute('data-copied');
    expect(copied).toContain(note);
    expect(copied).toContain('consumer.py:1');
    expect(copied).not.toContain('never-share');
    const completed = await store.list();
    expect(completed).toHaveLength(1);
    expect(completed[0].followUps?.map(turn => turn.answer?.choice)).toEqual(['suggest', 'keep']);
  } finally {
    await bob?.app.close();
    await alice.app.close();
    await pair.cleanup();
  }
});

test('chat only: cancellation, unknown contacts and a missing interface stay within one conversation', async () => {
  test.setTimeout(50000);
  const pair = await startPair();
  const alice = await open(pair.workspace, pair.alice);
  try {
    await alice.button('文件').click();
    await alice.button('build.yaml').click();
    await alice.button('Agent').click();
    const log = alice.page.getByRole('log', { name: 'Agent', exact: true });
    await chat(alice, '@missing 请检查影响');
    await expect(log).toContainText('@bob/checkout');
    const store = new CollaborationTaskStore(pair.workspace);
    expect(await store.list()).toEqual([]);
    await chat(alice, '@bob 请检查 submit_task() 调用');
    await alice.button('取消预览').click();
    await expect(log).toContainText('已取消预览，未发送');
    expect((await store.list())[0].status).toBe('cancelled');
    await chat(alice, '@bob 帮我检查影响');
    await alice.button('确认发送').click();
    await expect(log).toContainText('待我补充', { timeout: 15000 });
    await chat(alice, '接口是 submit_task');
    await expect(log).toContainText('补充接口名 · submit_task');
    await chat(alice, '确认发送');
    await expect(log).toContainText('已完成', { timeout: 15000 });
    await expect(log).toContainText('consumer.py:1');
    await expect(alice.button('Agent')).not.toHaveAttribute('data-pending', '1');
    await expect(alice.panel).toHaveCount(0);
    const [done] = await store.list();
    expect(done.followUps?.[0].answer?.choice).toBe('provide');
  } finally {
    await alice.app.close();
    await pair.cleanup();
  }
});

async function configureChatModel(studio: Studio, base: string, model: string) {
  await studio.button('Agent 设置').click();
  await studio.page.getByLabel('地址', { exact: true }).fill(base);
  await studio.page.getByLabel('模型', { exact: true }).fill(model);
  await studio.button('测试并保存').click();
  await expect(studio.page.getByText('连接成功，已保存。')).toBeVisible();
  await studio.page.locator('.modal-close').click();
  await expect(studio.button(model)).toBeVisible();
}

test('chat tools propose a request and a reply without sending peer data or receiving approval authority', async () => {
  test.setTimeout(65000);
  const requests: string[] = [];
  const model = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    const owner = input.model === 'reviewer-model';
    const name = input.tool_choice ? 'ping' : owner ? 'prepare_compatibility_reply' : 'prepare_collaboration';
    const args = input.tool_choice
      ? {}
      : owner
        ? { choice: 'migrate' }
        : { recipient: 'bob', interaction: 'confirm_compatibility' };
    const advertised = input.tools.some((tool: { function: { name: string } }) => tool.function.name === name);
    if (!input.tool_choice) requests.push(body);
    const action = last.role !== 'tool' && last.content !== '解释 YAML' && advertised;
    const delta = action
      ? { tool_calls: [{ index: 0, id: 'call-1', function: { name, arguments: JSON.stringify(args) } }] }
      : { content: last.role === 'tool' ? '已拟定，请核对。' : '普通对话正常。' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(
      'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: action ? 'tool_calls' : 'stop' }] }) + '\n\n',
    );
    response.end('data: [DONE]\n\n');
  });
  const endpoint = 'http://127.0.0.1:' + (await listen(model)) + '/v1';
  const pair = await startPair();
  const alice = await open(pair.workspace, pair.alice, 'alice');
  let bob: Studio | undefined;
  try {
    await alice.button('文件').click();
    await alice.button('build.yaml').click();
    await alice.button('Agent').click();
    await configureChatModel(alice, endpoint, 'author-model');
    await chat(alice, '解释 YAML');
    const log = alice.page.getByRole('log', { name: 'Agent', exact: true });
    await expect(log).toContainText('普通对话正常');
    const question = '这次 submit_task() 变更需要征求 Bob 的意见。';
    await chat(alice, question);
    await expect(log).toContainText('拟定协作请求');
    const review = alice.page.getByRole('region', { name: '发送预览' });
    await expect(review).toContainText(question);
    const [task] = await new CollaborationTaskStore(pair.workspace).list();
    expect(task.status).toBe('awaiting_approval');
    await chat(alice, '确认发送');
    await expect(log).toContainText('待 bob 确认', { timeout: 12000 });
    bob = await open(pair.project, pair.bob, 'bob');
    await bob.button('Agent').click();
    await expect(bob.page.getByRole('region', { name: '待我确认' })).toContainText('submit_task');
    await configureChatModel(bob, endpoint, 'reviewer-model');
    const reply = '这个版本我们会配合切到新签名。';
    await chat(bob, reply);
    const decision = bob.page.getByRole('region', { name: '发送预览' });
    await expect(decision).toContainText('协同迁移');
    await expect(decision).toContainText(reply);
    expect((await pair.get(task.id)).status).toBe('waiting_human');
    await chat(bob, '确认发送');
    await expect(log).toContainText('bob · 协同迁移', { timeout: 18000 });
    await expect(log).toContainText(reply);
    expect(requests).toHaveLength(5);
    expect(requests.join('')).not.toMatch(/never-share|do-not-share|consumer\.py|确认发送/);
    expect(requests.join('')).not.toContain(pair.bobId);
    expect(requests.join('')).not.toContain(pair.endpoint);
    expect(requests.filter(body => body.includes('reviewer-model')).join('')).not.toContain('submit_task');
  } finally {
    model.close();
    await bob?.app.close();
    await alice.app.close();
    await pair.cleanup();
  }
});

test('chat decisions require a unique question and stale previews cannot answer another request', async () => {
  const pair = await startPair();
  const pending = async () => {
    const id = 'collab_' + randomUUID();
    const body = pair.body(id);
    Object.assign(body.task, { interaction: 'confirm_compatibility' });
    expect((await pair.exchange('POST', id, JSON.stringify(body))).code).toBe(202);
    const data = await pair.status(id, 'waiting_human');
    return { id, key: data.followUps[0].id.slice(0, 8) };
  };
  const first = await pending();
  const second = await pending();
  const bob = await open(pair.project, pair.bob);
  try {
    await bob.button('Agent').click();
    const items = bob.page.getByRole('region', { name: '待我确认' });
    await expect(items).toHaveCount(2);
    await chat(bob, '保留兼容');
    await expect(bob.page.getByText(/带上编号/)).toBeVisible();
    await expect(bob.button('确认发送')).toHaveCount(0);
    await chat(bob, '回复 #' + first.key + ' 保留兼容');
    await expect(bob.button('确认发送')).toBeEnabled();
    await pair.exchange('DELETE', first.id);
    await chat(bob, '确认发送');
    const dialog = bob.page.getByRole('dialog');
    await expect(dialog).toContainText('协作请求');
    await dialog.getByRole('button').last().click();
    await expect(items).toHaveCount(1);
    expect((await pair.get(second.id)).status).toBe('waiting_human');
    await chat(bob, '回复 #' + second.key + ' 暂不确认');
    await bob.button('确认发送').click();
    await expect(items).toHaveCount(0);
    expect((await pair.get(second.id)).status).toBe('blocked');
  } finally {
    await bob.app.close();
    await pair.cleanup();
  }
});

test('chat only: changing workflow invalidates a preview and confirmation cannot replay it', async () => {
  const pair = await startPair();
  await writeFile(path.join(pair.workspace, 'other.yaml'), 'name: other\n');
  const alice = await open(pair.workspace, pair.alice);
  try {
    await alice.button('文件').click();
    await alice.button('build.yaml').click();
    await alice.button('Agent').click();
    const suggestion = alice.button('请 bob 确认接口影响');
    await expect(suggestion).toBeVisible();
    await suggestion.click();
    const input = alice.page.getByLabel('询问 Agent');
    await expect(input).toBeFocused();
    await input.pressSequentially('submit_task');
    await expect(input).toHaveValue('我准备修改 submit_task 接口，帮我和 bob 确认兼容性');
    await input.press('Enter');
    const review = alice.page.getByRole('region', { name: '发送预览' });
    await expect(review).toContainText('build.yaml');
    await alice.button('other.yaml').click();
    await expect(review).toHaveCount(0);
    await chat(alice, '确认发送');
    await expect(alice.page.getByText(/没有待确认的预览/)).toBeVisible();
    const [task] = await new CollaborationTaskStore(pair.workspace).list();
    expect(task.status).toBe('awaiting_approval');
    expect(task.delivery).toBeUndefined();
    await chat(alice, '@bob 帮我检查 submit_task()');
    await expect(review).toContainText('other.yaml');
    await chat(alice, '取消');
    await expect(alice.page.getByText('已取消预览，未发送。')).toBeVisible();
  } finally {
    await alice.app.close();
    await pair.cleanup();
  }
});
