import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readAgentFile, saveAgentFile } from '../src/main/ideAgentFile';

const settings = { endpoint: 'https://example.com', model: 'fixture', apiKey: 'test-key' };

test('Agent settings are private on creation and replacement', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent settings '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ide-agent.json');
  assert.deepEqual(readAgentFile(file), { endpoint: '', model: '' });
  for (const apiKey of ['first', 'second']) {
    const saved = { ...settings, apiKey };
    saveAgentFile(file, saved);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), saved);
    if (process.platform === 'win32') {
      const acl = execFileSync('icacls.exe', [file], { encoding: 'utf8' });
      assert.doesNotMatch(acl, /\(I\)/);
      assert.match(acl, /\(F\)/);
    } else {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      chmodSync(file, 0o644);
      assert.equal(readAgentFile(file).apiKey, apiKey);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
  }
  saveAgentFile(file, { ...settings, apiKey: '' });
  assert.equal('apiKey' in JSON.parse(readFileSync(file, 'utf8')), false);
  assert.deepEqual(readdirSync(dir), ['ide-agent.json']);
});

test('Agent rejects conflicting key formats and cleans up a failed replacement', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ide-agent.json');
  writeFileSync(file, JSON.stringify({ ...settings, encrypted: 'old' }));
  assert.throws(() => readAgentFile(file));
  const target = path.join(dir, 'target');
  mkdirSync(target);
  assert.throws(() => saveAgentFile(target, settings));
  assert.deepEqual(readdirSync(dir).sort(), ['ide-agent.json', 'target']);
  if (process.platform !== 'win32') {
    const link = path.join(dir, 'link');
    symlinkSync(file, link);
    assert.throws(() => readAgentFile(link));
  }
});
