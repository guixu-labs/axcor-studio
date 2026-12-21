import { once } from 'node:events';
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { git } from '../../src/workflowCheckout';
import { launchWorkbench, workbenchPage } from './launch';

test('Agent reviews related edits, protects drafts and stale files, and supports undo before saving', async () => {
  const root = test.info().outputPath('profile');
  await mkdir(root + '/project', { recursive: true });
  const workspace = await realpath(root + '/project');
  await git(workspace, ['init', '-q']);
  const graph = 'workflow: smoke\nnodes: [{ id: build, task_type: bash, command: python3 build.py }]';
  const path = workspace + '/build.py';
  const original = "print(1)\npassword='hidden-value'\n";
  await writeFile(workspace + '/a.yaml', graph);
  await writeFile(path, original);
  let round = 0;
  const replies: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    if (last.role === 'tool') replies.push(last.content);

    if (last.role === 'user') round = 0;
    const calls: [string, object][] = [
      ['get_current_workflow', {}],
      ['read_workspace_file', { path: 'build.py', start_line: '1' }],
      [
        'propose_related_file_patch',
        {
          path: 'build.py',
          start_line: '1',
          end_line: '1',
          lines: JSON.stringify([last.content.includes('print(2)') ? 'print(3)' : 'print(2)']),
        },
      ],
      ['propose_workflow_patch', { changes: '[{"op":"remove","id":"build"}]' }],
    ];
    const call = input.tool_choice ? ['ping', {}] : calls[round++];
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'call' + replies.length,
              function: { name: call[0], arguments: JSON.stringify(call[1]) },
            },
          ],
        }
      : { content: '请核对修改' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const app = await launchWorkbench({ workspace, env: { ...process.env, AXCOR_STUDIO_USER_DATA: root } });
  try {
    const page = await workbenchPage(app);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Agent').click();
    await button('配置模型').click();
    await page.getByLabel('地址', { exact: true }).fill('http://127.0.0.1:' + address.port + '/v1');
    await page.getByLabel('模型', { exact: true }).fill('fixture');
    await button('测试并保存').click();
    await expect(page.getByText('连接成功，已保存。')).toBeVisible();
    await page.locator('.modal-close').click();
    await button('文件').click();
    await button('a.yaml').click();

    const log = page.getByRole('log', { name: 'Agent' });
    const code = page.locator('.monaco-editor .view-lines');
    const preview = async (value = 2) => {
      await page.getByLabel('询问 Agent').fill('把 build.py 的输出改成 ' + value);
      await button('发送').click();
      await button('发送片段').click();
      await expect(log.getByLabel('关联文件差异')).toContainText('+print(' + value + ')');
      await expect(log).not.toContainText('hidden-value');
      expect(replies.at(-1)).toContain('already exists');
      expect(replies.join('')).not.toContain('hidden-value');
    };
    await preview();
    await button('放弃修改').click();
    await expect(code).toContainText('smoke');
    await preview();
    await writeFile(path, 'external edit');
    await button('应用到草稿').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('关联文件已变化');
    await dialog.getByRole('button').click();
    expect(await readFile(path, 'utf8')).toBe('external edit');
    await writeFile(path, original);
    await preview();
    await button('应用到草稿').click();
    await expect(code).toContainText('print(2)');
    expect(await readFile(path, 'utf8')).toBe(original);
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(code).toContainText('print(1)');
    await page.getByRole('tab', { name: 'a.yaml' }).click();
    await preview();
    await button('应用到草稿').click();
    await expect(code).toContainText('print(2)');
    await button('保存 · build.py').click();
    const saved = original.replace('print(1)', 'print(2)');
    await expect.poll(() => readFile(path, 'utf8')).toBe(saved);
    await page.locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('my draft');
    await page.getByRole('tab', { name: 'a.yaml' }).click();
    await preview(3);
    await button('应用到草稿').click();
    await expect(dialog).toContainText('未保存');
    await dialog.getByRole('button').click();
    await page.getByRole('tab', { name: /build.py/ }).click();
    await expect(code).toContainText('my draft');
    expect(await readFile(path, 'utf8')).toBe(saved);
    expect(await readFile(workspace + '/a.yaml', 'utf8')).toBe(graph);
  } finally {
    server.close();
    await app.close();
  }
});
