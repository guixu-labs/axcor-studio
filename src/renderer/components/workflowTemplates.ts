import type { WorkflowItem } from './workflowItems';

export type Kind = WorkflowItem['kind'];
export const kinds: Kind[] = ['yaml', 'text', 'py'];
const extensions = { yaml: '.workflow.yaml', text: '.workflow.md', py: '.workflow.py' };
export const examples = { yaml: 'verify', text: 'precision', py: 'summarize' };

export function formatOf(kind: Kind, english: boolean) {
  if (kind === 'yaml') return 'YAML';
  if (kind === 'py') return 'Python';
  return english ? 'Natural language' : '自然语言';
}

export function suffixFor(name: string, kind: Kind) {
  const value = name.trim().toLowerCase();
  return value.endsWith(extensions[kind]) || (kind === 'yaml' && /\.ya?ml$/.test(value)) ? '' : extensions[kind];
}

export function workflowFile(name: string, kind: Kind, english: boolean) {
  const file = name.trim() + suffixFor(name, kind);
  const title = file.replace(kind === 'yaml' ? /(?:\.workflow)?\.ya?ml$/i : /\.workflow\.(md|py)$/i, '');
  if (!/^[\p{L}\p{N}_-]+$/u.test(title)) {
    throw new Error(
      english
        ? 'Enter a filename using letters, numbers, underscores or hyphens.'
        : '请输入文件名，可用中英文、数字、下划线或短横线。',
    );
  }
  return { title, file };
}

export function definition(kind: Kind, title: string, english: boolean, template: boolean, prompt: string) {
  if (kind === 'yaml') {
    return [
      'workflow: ' + JSON.stringify(title),
      'nodes:',
      '  - id: verify',
      '    task_type: bash',
      '    command: echo graph-ok',
      '    depends_on: []',
      '',
    ].join('\n');
  }
  if (kind === 'py') {
    return template
      ? [
          '"""' + (english ? 'Summarize test results' : '汇总测试结果') + '"""',
          '',
          '',
          'def summarize(cases):',
          '    passed = sum(case["passed"] for case in cases)',
          '    return {"passed": passed, "total": len(cases)}',
          '',
        ].join('\n')
      : '"""' + title + '"""\n\n\ndef run(inputs):\n    return inputs\n';
  }
  if (template) {
    return english
      ? [
          '# Precision check',
          'Compare FP16 and FP32 results.',
          '## Inputs',
          '12 matrices including boundary sizes.',
          '## Acceptance',
          'List cases with error above 0.001, the maximum error and input shape.\n',
        ].join('\n\n')
      : [
          '# 精度检查',
          '对比 FP16 与 FP32 的执行结果。',
          '## 输入',
          '12 组矩阵，覆盖边界尺寸。',
          '## 验收要求',
          '列出误差大于 0.001 的用例，附上最大误差和输入形状。\n',
        ].join('\n\n');
  }
  const skeleton = english ? '## Goal\n\n## Inputs\n\n## Acceptance' : '## 目标\n\n## 输入\n\n## 验收要求';
  return '# ' + title + '\n\n' + (prompt.trim() || skeleton) + '\n';
}
