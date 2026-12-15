import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';

const [, , base = 'origin/main', head] = process.argv;
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd();
}

function category(path) {
  if (/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|uv\.lock)$/.test(path)) return '忽略';
  if (/(^|\/)(dist|out|\.vite|generated|__generated__)\/|\.generated\./.test(path)) return '忽略';
  if (/^(tests?|__tests__)\/|\.(spec|test)\./.test(path)) return '测试';
  if (/^docs\/|\.mdx?$/i.test(path)) return '文档';
  return '实现';
}

const start = git('merge-base', '--', base, head ?? 'HEAD');
function diff(flag) {
  return git('diff', '-M', '-z', ...flag, start, ...(head ? [head] : []), '--').split('\0');
}

const added = new Set(diff(['--diff-filter=A', '--name-only']));
const records = diff(['--numstat']);
const totals = Object.fromEntries(['实现', '测试', '文档', '忽略'].map(key => [key, { files: 0, lines: 0 }]));
let largeFiles = 0;
for (let i = 0; i < records.length - 1; i++) {
  const [plus, minus, ...name] = records[i].split('\t');
  // Renames have an empty name followed by the old and new paths.
  const path = name.join('\t') || records[(i += 2)];
  const key = plus === '-' ? '忽略' : category(path);
  const lines = Number(plus) + Number(minus) || 0;
  totals[key].files++;
  totals[key].lines += lines;
  if (key === '实现' && added.has(path) && lines > 500) largeFiles++;
}

const { files, lines } = totals.实现;
const size = lines <= 200 ? 'S' : lines <= 400 ? 'M' : lines <= 600 ? 'L' : lines <= 1000 ? 'XL' : 'XXL';
const warnings = [];
if (lines > 1000) warnings.push('实现改动超过 1000 行，建议拆成可独立验收的 PR。');
else if (lines > 600) warnings.push('实现改动超过 600 行，请说明拆分计划或保留在同一 PR 的原因。');
else if (lines > 400) warnings.push('实现改动超过 400 行，请检查是否包含多个目的。');
if (files > 25) warnings.push('实现文件超过 25 个，建议按职责拆分。');
else if (files > 15) warnings.push('实现文件超过 15 个，请检查变更范围。');
if (largeFiles) warnings.push(`有 ${largeFiles} 个新增实现文件超过 500 行，请检查文件职责。`);

const report = [
  `## PR 规模 · ${size}（仅提醒）`,
  '',
  '| 类别 | 文件数 | 增删行数 |',
  '| --- | ---: | ---: |',
  ...Object.entries(totals).map(([key, row]) => `| ${key} | ${row.files} | ${row.lines} |`),
  '',
  ...warnings.map(message => `- ${message}`),
  '',
].join('\n');
process.stdout.write(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
if (process.env.GITHUB_ACTIONS) {
  for (const message of warnings) process.stdout.write(`::warning title=PR 规模::${message}\n`);
}
