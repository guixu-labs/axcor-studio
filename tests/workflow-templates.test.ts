import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { definition, workflowFile } from '../src/renderer/components/workflowTemplates';

test('new workflows keep a single suffix and reject blank names or path components', () => {
  assert.deepEqual(workflowFile('  示例_1 ', 'yaml', false), { file: '示例_1.workflow.yaml', title: '示例_1' });
  assert.equal(workflowFile('try.YML', 'yaml', true).file, 'try.YML');
  assert.equal(workflowFile('verify.workflow.md', 'text', false).file, 'verify.workflow.md');
  assert.equal(workflowFile('calculate', 'py', false).file, 'calculate.workflow.py');
  for (const name of [' ', '.yaml', '../x', 'a/b', 'dir\\x', 'verify.py', 'a:b']) {
    assert.throws(() => workflowFile(name, 'yaml', false), /请输入文件名/);
  }
});

test('the Graph example preserves YAML keywords as names and contains one side-effect-free node', () => {
  for (const title of ['true', 'null', '001', '最小验证']) {
    const spec = parse(definition('yaml', title, false, true, ''));
    assert.equal(spec.workflow, title);
    assert.deepEqual(spec.nodes, [{ id: 'verify', task_type: 'bash', command: 'echo graph-ok', depends_on: [] }]);
  }
});

test('free text and Python workflows only use explicitly supplied content for the chosen format', () => {
  assert.equal(definition('text', 'task', false, false, '测试目标'), '# task\n\n测试目标\n');
  assert.match(definition('text', 'task', false, true, '测试目标'), /FP16/);
  assert.match(definition('py', 'task', true, true, '测试目标'), /def summarize/);
  assert.doesNotMatch(definition('py', 'task', true, false, '测试目标'), /测试目标/);
});
