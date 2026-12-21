import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { InputSnapshot } from '../shared/protocol';
import { git } from '../workflowCheckout';

const sensitive =
  /(^|\/)(\.env(\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|credentials(\..*)?|id_rsa|id_ed25519|.*\.(pem|key|p12|pfx))(\/|$)/i;

export async function freezeInput(root: string, input: InputSnapshot): Promise<string> {
  const { base, paths } = input;
  const changed = new Error('Workspace changed. Review the input files again.');
  const prefix = await git(root, ['rev-parse', '--show-prefix']);
  const check = async () => {
    if (base !== (await git(root, ['rev-parse', '--verify', 'HEAD']))) throw changed;
    const status = await git(root, [
      '--no-optional-locks',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--',
      '.',
    ]);
    const entries = status.split('\0').filter(Boolean);
    if (entries.length > 256) throw new Error('Input snapshot exceeds 256 changed files.');
    if (
      entries.length !== paths.length ||
      entries.some(line => /U|AA|DD/.test(line.slice(0, 2))) ||
      JSON.stringify(entries.map(line => line.slice(3)).sort()) !== JSON.stringify([...paths].sort())
    )
      throw changed;
  };
  await check();
  if (!paths.length) return base;
  let bytes = 0;
  for (const name of paths) {
    if (!name.startsWith(prefix) || sensitive.test(name) || [...name].some(c => c.charCodeAt(0) < 32))
      throw new Error('Unsupported or sensitive input path: ' + name);
    const file = await lstat(path.join(root, name.slice(prefix.length))).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (file && !file.isFile()) throw new Error('Only regular files can be included: ' + name);
    bytes += file?.size ?? 0;
    if (bytes > 128 * 1024 * 1024) throw new Error('Input changes exceed 128 MiB.');
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'axcor-input-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(directory, 'index') };
    const run = (...args: string[]) => git(root, ['-c', 'core.hooksPath=' + directory, ...args], env);
    await run('read-tree', base);
    await run('--literal-pathspecs', 'add', '--all', '--', ...paths.map(name => name.slice(prefix.length)));
    const tree = await run('write-tree');
    const names = await run('diff', '--no-renames', '--name-only', '-z', base, tree, '--');
    if (names.split('\0').some(name => name && !paths.includes(name))) throw changed;
    await check();
    if (tree === (await run('rev-parse', base + '^{tree}'))) return base;
    return await run(
      '-c',
      'user.name=Axcor Studio',
      '-c',
      'user.email=studio@axcor.invalid',
      'commit-tree',
      tree,
      '-p',
      base,
      '-m',
      'Axcor Studio input snapshot',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
