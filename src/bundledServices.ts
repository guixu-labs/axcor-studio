import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ServiceStartupError } from './serviceStartupError';

const commands = ['workflow-controller', 'context-insight', 'node', 'python3'];

async function check(directory: string) {
  await Promise.all(commands.map(name => access(join(directory, 'bin', name), constants.X_OK)));
}

export async function unpackServices(resources: string, root: string) {
  const id = (await readFile(join(resources, 'services.sha256'), 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid bundled services identifier');
  const target = join(root, id);
  await mkdir(root, { recursive: true });
  try {
    await check(target);
  } catch {
    // Publish only complete installations, even if two Studio processes start together.
    const staging = await mkdtemp(join(root, '.install-'));
    try {
      await promisify(execFile)('/usr/bin/tar', ['-xzf', join(resources, 'services.tar.gz'), '-C', staging]);
      await check(staging);
      try {
        await rename(staging, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
        await check(target);
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return join(target, 'bin');
}

let prepare: (() => Promise<string>) | undefined;

export function configureBundledServices(resources: string, userData: string) {
  let pending: Promise<string> | undefined;
  prepare = () => {
    pending ??= unpackServices(resources, join(userData, 'services')).catch(error => {
      pending = undefined;
      throw new ServiceStartupError('launch-error', String(error));
    });
    return pending;
  };
}

export function bundledBin() {
  return prepare?.();
}
