import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startProjectAgent } from '../collaboration-agent-fixture';
import { launchWorkbench, workbenchPage } from './launch';

test('review belongs to one recipient and task and sends only the saved manifest', async () => {
  const workspace = test.info().outputPath('project');
  await mkdir(workspace, { recursive: true });
  await writeFile(workspace + '/build.yaml', 'name: private-workflow\napiKey: private-value\n');
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    requests.push(body);
    response.end(JSON.stringify({ protocolVersion: 1, status: 'completed', conclusions: [], evidence: [] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const endpoint = 'http://127.0.0.1:' + address.port;
  const app = await launchWorkbench({
    workspace,
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.setSize(1024, 720)));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('文件').click();
    await button('build.yaml').click();
    await button('Agent').click();
    await button('Agent 协作').click();
    const panel = page.getByRole('region', { name: 'Agent 协作' });
    const question = panel.getByRole('textbox', { name: '问题' });
    const recipient = panel.getByLabel('远程协作 Agent 地址');
    await question.fill('Who calls submitTask?');
    await recipient.fill('http://outside.invalid');
    await button('创建协作任务').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('HTTPS');
    await dialog.getByRole('button').last().click();
    await recipient.fill(endpoint);
    await panel.getByLabel('协作 Agent ID').fill('project-b');
    await panel.getByRole('checkbox').check();
    await button('创建协作任务').click();
    await button('生成受控证据快照').click();
    await expect(panel).toContainText('search / read');
    await expect(panel).toContainText('已脱敏');
    await panel.getByText('查看清单').click();
    await expect(panel.locator('pre')).toContainText('build.yaml');
    await expect(panel).not.toContainText('private-value');
    await button('新建任务').click();
    await question.fill('Other task');
    await recipient.fill('http://127.0.0.1:8711');
    await button('创建协作任务').click();
    await expect(button('一次确认并发送')).toHaveCount(0);
    await button('新建任务').click();
    await panel.getByRole('button', { name: /Who calls/ }).click();
    await expect(panel).toContainText('project-b');
    await expect(panel).toContainText(endpoint);
    await expect(button('一次确认并发送')).toHaveCount(0);
    await button('生成受控证据快照').click();
    await expect(button('一次确认并发送')).toBeEnabled();
    expect(requests).toHaveLength(0);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button('一次确认并发送').click();
    await expect(panel).toContainText('completed');
    await expect(button('一次确认并发送')).toHaveCount(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toMatch(/private-value|private-workflow|workspaceId|127\.0\.0\.1/);
    expect(JSON.parse(requests[0]).task.collaborator).toEqual({ agentId: 'project-b' });
  } finally {
    server.close();
    await app.close();
  }
});

test('open a workflow and inspect call sites in the other agent’s project', async () => {
  const workspace = test.info().outputPath('project');
  await mkdir(workspace, { recursive: true });
  await writeFile(workspace + '/build.yaml', 'name: requester\n');
  const port = process.env.AXCOR_E2E_COLLABORATION_PORT;
  const agent = port
    ? { endpoint: 'http://127.0.0.1:' + Number(port), close: async () => {} }
    : await startProjectAgent(
        path.resolve('examples/collaboration/example'),
        ['src/checkout.py', 'tests/test_checkout.py'],
        { COLLABORATOR_AGENT_ID: 'collaborator-agent' },
      );
  const app = await launchWorkbench({
    workspace,
    args: ['--no-sandbox', '--user-data-dir=' + test.info().outputPath('profile')],
  });
  try {
    const page = await workbenchPage(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.setSize(1024, 720)));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('文件').click();
    await button('build.yaml').click();
    await button('Agent').click();
    await button('Agent 协作').click();
    const panel = page.getByRole('region', { name: 'Agent 协作' });
    await panel.getByLabel('远程协作 Agent 地址').fill(agent.endpoint);
    const ask = async (question: string) => {
      await panel.getByRole('textbox', { name: '问题' }).fill(question);
      await button('创建协作任务').click();
      await button('生成受控证据快照').click();
      await button('一次确认并发送').click();
    };
    await ask('Which interface?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('明确一个 Python 接口名');
    await dialog.getByRole('button').last().click();
    await button('新建任务').click();
    await panel.getByRole('checkbox').check();
    await ask('修改 submit_task() 会影响哪些调用方？');
    await expect(panel).toContainText('completed', { timeout: 20000 });
    await expect(panel).toContainText('检索结果');
    await expect(panel).toContainText('建议');
    const evidence = panel.getByRole('region', { name: '调用位置' });
    await expect(evidence.locator('details')).toHaveCount(2);
    await evidence.getByText('src/checkout.py:5').click();
    await expect(evidence).toContainText('位置参数 1，关键字参数 1');
    await expect(evidence).toContainText('sha256:');
    await expect(evidence.getByText('tests/test_checkout.py:5')).toBeVisible();
    await expect(evidence).not.toContainText('fixture-order');
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button('新建任务').click();
    await panel.getByRole('button', { name: /修改 submit_task/ }).click();
    await expect(evidence.locator('details')).toHaveCount(2);
    await expect(button('一次确认并发送')).toHaveCount(0);
  } finally {
    await app.close();
    await agent.close();
  }
});
