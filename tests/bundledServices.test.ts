import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { unpackServices } from '../src/bundledServices';

test(
  'installs complete services atomically, retries failures and reuses a matching build',
  { skip: process.platform !== 'darwin' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'studio runtime-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, 'install');
    const archive = join(dir, 'services.tar.gz');
    const id = 'a'.repeat(64);
    await writeFile(join(dir, 'services.sha256'), id);
    await mkdir(join(dir, 'bin'));
    const pack = () => execFileSync('/usr/bin/tar', ['-czf', archive, '-C', dir, 'bin']);
    pack();
    await assert.rejects(unpackServices(dir, root));
    assert.deepEqual(await readdir(root), []);
    for (const name of ['workflow-controller', 'context-insight', 'node', 'python3']) {
      await writeFile(join(dir, 'bin', name), '#!/bin/sh\n', { mode: 0o755 });
    }
    pack();
    const bin = join(root, id, 'bin');
    assert.deepEqual(await Promise.all([unpackServices(dir, root), unpackServices(dir, root)]), [bin, bin]);
    await unlink(archive);
    assert.equal(await unpackServices(dir, root), bin);
    await writeFile(join(dir, 'services.sha256'), 'b'.repeat(64));
    await assert.rejects(unpackServices(dir, root));
    assert.deepEqual(await readdir(root), [id]);
  },
);
