import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { git } from './workflowCheckout';

// A linked checkout can disappear or its path can be reused by an unrelated clone.
export async function projectIdentity(root: string) {
  const common = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => undefined);
  if (!common) return;
  const prefix = await git(root, ['rev-parse', '--show-prefix']);
  const marker = path.join(common, 'axcor-studio-project-id');
  if (!(await fs.stat(marker).catch(() => undefined))) {
    const temp = marker + '.' + randomUUID();
    await fs.writeFile(temp, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    try {
      await fs.link(temp, marker).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  const stat = await fs.lstat(marker);
  if (!stat.isFile() || stat.size !== 64) throw new Error('Invalid project identity.');
  const nonce = await fs.readFile(marker, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(nonce)) throw new Error('Invalid project identity.');
  return createHash('sha256')
    .update(JSON.stringify([nonce, prefix]))
    .digest('hex');
}
