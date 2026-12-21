import { createHash } from 'node:crypto';
import { git } from './workflowCheckout';
import type { GitSelection, GitChangeRequest, GitPreview } from './shared/workspace';

async function locate(root: string, { path, staged }: GitSelection) {
  if (typeof staged !== 'boolean' || typeof path !== 'string' || path.includes('\0'))
    throw new Error('Invalid Git selection.');
  const prefix = await git(root, ['rev-parse', '--show-prefix']);
  const relative = path.slice(prefix.length);
  if (!path.startsWith(prefix) || relative.split('/').some(part => !part || part === '..' || part === '.'))
    throw new Error('Select a file within the current workspace.');
  const status = await git(root, [
    '--literal-pathspecs',
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--',
    relative,
  ]);
  if (status.slice(3) !== path + '\0' || (staged ? ' ?'.includes(status[0]) : status[1] === ' '))
    throw new Error('The file status changed. Refresh Git and try again.');
  if (/^(DD|AU|UD|UA|DU|AA|UU)/.test(status)) throw new Error('Resolve Git conflicts first.');
  return { relative, untracked: status.startsWith('??') };
}

async function patchFor(root: string, selection: GitSelection) {
  const { relative, untracked } = await locate(root, selection);
  const options = [
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--unified=3',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--no-relative',
  ];
  let patch: string;
  try {
    patch = await git(
      root,
      [
        '--literal-pathspecs',
        'diff',
        ...options,
        ...(untracked ? ['--no-index', '--', '/dev/null'] : selection.staged ? ['--cached', '--'] : ['--']),
        relative,
      ],
      { ...process.env, LC_ALL: 'C' },
      undefined,
      true,
    );
  } catch (error) {
    const { code, stdout } = error as { code?: number | string; stdout?: string };
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return null;
    if (!untracked || code !== 1 || !stdout) throw error;
    patch = stdout;
  }
  return parsePatch(patch, untracked);
}

function parsePatch(patch: string, untracked = false) {
  if (!patch || patch.includes('\uFFFD') || patch.includes('\0')) return null;
  const [header, ...hunks] = patch.split(/(?=^@@ -)/m);
  if (!hunks.length || hunks.length > 500 || patch.split('\n').length > 6000) return null;
  const partial =
    !untracked &&
    /^index [a-f0-9]+\.\.[a-f0-9]+ 100(644|755)$/m.test(header) &&
    !/^(new file|deleted file|old mode|new mode) /m.test(header);
  return { header, hunks, partial, fingerprint: createHash('sha256').update(patch).digest('hex') };
}

export async function previewGitChange(root: string, selection: GitSelection): Promise<GitPreview | null> {
  const patch = await patchFor(root, selection);
  if (!patch) return null;
  const { hunks, partial, fingerprint } = patch;
  return { hunks, partial, fingerprint };
}

export async function applyGitChange(root: string, change: GitChangeRequest): Promise<void> {
  if (change.discard && (change.hunk === undefined || change.staged)) throw new Error('Invalid discard request.');
  if (change.hunk === undefined) {
    const { relative } = await locate(root, change);
    await git(root, ['--literal-pathspecs', ...(change.staged ? ['reset', '-q'] : ['add', '-A']), '--', relative]);
    return;
  }
  // Never accept patch text from the renderer. Rebuild it from the current repository.
  const patch = await patchFor(root, change);
  if (
    !patch?.partial ||
    patch.fingerprint !== change.fingerprint ||
    !Number.isInteger(change.hunk) ||
    !patch.hunks[change.hunk]
  )
    throw new Error('The diff changed. Review the refreshed file and try again.');
  const top = await git(root, ['rev-parse', '--show-toplevel']);
  await git(
    top,
    [
      'apply',
      ...(change.discard ? [] : ['--cached']),
      '--whitespace=nowarn',
      ...(change.staged || change.discard ? ['--reverse'] : []),
      '-',
    ],
    process.env,
    patch.header + patch.hunks[change.hunk],
  );
}

const showCommit = [
  '--no-replace-objects',
  '--literal-pathspecs',
  'show',
  '--format=',
  '--root',
  '--diff-merges=first-parent',
  '--no-renames',
  '--relative',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
];

export async function commitFiles(root: string, sha: string): Promise<string[]> {
  if (
    typeof sha !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ||
    (await git(root, ['--no-replace-objects', 'cat-file', '-t', sha])) !== 'commit'
  )
    throw new Error('Select a Git commit.');
  const names = await git(root, [...showCommit, '--name-only', '-z', sha, '--', '.']);
  return names.split('\0').filter(Boolean);
}

export async function commitDiff(root: string, sha: string, file: string): Promise<string[] | null> {
  if (!(await commitFiles(root, sha)).includes(file)) throw new Error('Select a changed workspace file.');
  try {
    const patch = await git(root, [...showCommit, '--patch', '--unified=3', sha, '--', file]);
    return parsePatch(patch)?.hunks ?? null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return null;
    throw error;
  }
}
