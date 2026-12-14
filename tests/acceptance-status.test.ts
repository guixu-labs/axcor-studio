import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptanceStatus } from '../src/renderer/components/EvidenceTests';
import { messages } from '../src/renderer/i18n';

test('separates missing acceptance commands from tests that could not run', () => {
  const labels = messages['zh-CN'].evidence;
  assert.equal(acceptanceStatus({ status: 'not-run', reason: 'unconfigured' }, labels), '未配置');
  for (const reason of ['run-not-completed', 'capture-failed', 'start-failed'] as const) {
    assert.equal(acceptanceStatus({ status: 'not-run', reason }, labels), '未执行');
  }
});
