import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path, { join } from 'node:path';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import { ServiceStartupError } from './serviceStartupError';
import { bundledServiceArchive, bundledServiceCommands, isWindows } from './platform';

const commands = bundledServiceCommands();

async function check(directory: string) {
  await Promise.all(
    commands.map(name => access(join(directory, 'bin', name), isWindows ? constants.F_OK : constants.X_OK)),
  );
}

async function unzip(archive: string, destination: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    yauzl.open(archive, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('Unable to open bundled services ZIP'));
      const fail = (reason: unknown) => {
        zip.close();
        reject(reason);
      };
      zip.readEntry();
      zip.on('entry', entry => {
        const target = join(destination, entry.fileName);
        if (!target.startsWith(destination + path.sep) && target !== destination)
          return fail(new Error('Invalid ZIP path'));
        if (/\/$/.test(entry.fileName)) {
          mkdir(target, { recursive: true }).then(() => zip.readEntry(), fail);
          return;
        }
        mkdir(path.dirname(target), { recursive: true }).then(() => {
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) return fail(streamError ?? new Error('Unable to read bundled services ZIP'));
            const output = createWriteStream(target);
            stream.on('error', fail).pipe(output);
            output.on('finish', () => zip.readEntry());
            output.on('error', fail);
          });
        }, fail);
      });
      zip.on('end', resolve);
      zip.on('error', fail);
    });
  });
}

export async function unpackServices(resources: string, root: string) {
  const archive = bundledServiceArchive(resources);
  const checksum = join(resources, 'services.sha256');
  const id = await readFile(checksum, 'utf8')
    .then(value => value.trim())
    .catch(async error => {
      if (!isWindows || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return createHash('sha256')
        .update(await readFile(archive))
        .digest('hex');
    });
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid bundled services identifier');
  const target = join(root, id);
  await mkdir(root, { recursive: true });
  try {
    await check(target);
  } catch {
    // Publish only complete installations, even if two Studio processes start together.
    const staging = await mkdtemp(join(root, '.install-'));
    try {
      if (isWindows) await unzip(archive, staging);
      else await promisify(execFile)('/usr/bin/tar', ['-xzf', archive, '-C', staging]);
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
