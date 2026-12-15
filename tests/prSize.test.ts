import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('PR size uses the common ancestor and warns without blocking large changes', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-size-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd });
  const write = (name: string, lines: number) => writeFileSync(join(cwd, name), 'x\n'.repeat(lines));
  git('init', '-q', '-b', 'base');
  git('commit', '-qm', 'initial', '--allow-empty');
  git('branch', 'topic');
  write('unrelated.ts', 700);
  git('add', '.');
  git('commit', '-qm', 'base advanced');
  git('checkout', '-q', 'topic');
  write('feature.ts', 400);
  write('feature.test.ts', 200);
  write('README.md', 300);
  write('package-lock.json', 500);
  git('add', '.');
  const check = (...refs: string[]) =>
    execFileSync(process.execPath, [resolve('scripts/check-pr-size.mjs'), 'base', ...refs], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: join(cwd, 'summary') },
    });
  const small = check();
  assert.match(small, /规模 · M/);
  assert.doesNotMatch(small, /::warning/);
  assert.match(small, /实现 \| 1 \| 400/);
  assert.match(small, /测试 \| 1 \| 200/);
  assert.match(small, /文档 \| 1 \| 300/);
  assert.match(small, /忽略 \| 1 \| 500/);
  write('feature.ts', 1001);
  git('commit', '-qam', 'topic changes');
  const large = check('HEAD');
  assert.match(large, /规模 · XXL/);
  assert.match(large, /::warning .*超过 1000 行/);
  assert.match(large, /新增实现文件超过 500 行/);
});
