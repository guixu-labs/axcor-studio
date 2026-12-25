import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledServiceArchive, bundledServiceCommands, executableName, isWindows } from '../src/platform';

test('uses platform-specific bundled service names', () => {
  assert.equal(executableName('workflow-controller'), isWindows ? 'workflow-controller.exe' : 'workflow-controller');
  assert.equal(executableName('context-insight'), isWindows ? 'context-insight.cmd' : 'context-insight');
  assert.deepEqual(
    bundledServiceCommands(),
    isWindows
      ? ['workflow-controller.exe', 'context-insight.cmd', 'node.exe', 'python.exe']
      : ['workflow-controller', 'context-insight', 'node', 'python3'],
  );
  assert.equal(bundledServiceArchive('resources').endsWith(isWindows ? 'services.zip' : 'services.tar.gz'), true);
});
