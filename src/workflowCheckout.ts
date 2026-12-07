import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkflowVersion } from './shared/protocol';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true, timeout: 60_000 });
  return stdout.replace(/\r?\n$/, '');
}

function relativeWithin(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
    throw new Error('The workflow path is outside the selected workspace.');
  }
  return relative;
}

function safeRemote(remote: string): string | undefined {
  try {
    const url = new URL(remote);
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol) || !url.hostname) return undefined;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    const ssh = /^(?:[^@/:\s]+@)?([a-z0-9.-]+):([^\s?#]+)$/i.exec(remote);
    return ssh ? `ssh://${ssh[1]}/${ssh[2].replace(/^\/+/, '')}` : undefined;
  }
}

export interface GitWorktree {
  repository: string;
  directory: string;
  allocation: string;
}

export async function removeGitWorktree(worktree: GitWorktree): Promise<void> {
  await git(worktree.repository, ['worktree', 'remove', '--force', '--', worktree.directory]);
  await rm(worktree.allocation, { recursive: true, force: true });
}

export async function prepareGitCheckout(
  workspaceRoot: string,
  programPath: string | undefined,
  ref: string,
  storageRoot: string,
): Promise<{ workspacePath: string; programPath?: string; version: WorkflowVersion; worktree: GitWorktree }> {
  const revision = ref.trim();
  if (!revision || revision.startsWith('-') || /[\r\n\0]/.test(revision)) {
    throw new Error('Enter a valid Git commit or tag.');
  }
  if (
    programPath !== undefined &&
    (!programPath || programPath.includes('\0') || programPath.split(/[\\/]/).includes('..'))
  ) {
    throw new Error('Enter a workflow file inside the selected workspace.');
  }

  const root = await realpath(workspaceRoot);
  const repo = await realpath(await git(root, ['rev-parse', '--show-toplevel']));
  const workspacePrefix = relativeWithin(repo, root);
  const programRelative = programPath && relativeWithin(workspaceRoot, path.resolve(workspaceRoot, programPath));
  const sourcePath = programRelative && path.join(workspacePrefix, programRelative).split(path.sep).join('/');
  const commit = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).catch(() => {
    throw new Error(`Git could not resolve the specified commit or tag: ${revision}`);
  });
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('Git returned an invalid commit ID.');
  let blob: string | undefined;
  if (programPath !== undefined) {
    if (!sourcePath) throw new Error('Enter a workflow file inside the selected workspace.');
    const treeEntry = await git(repo, ['ls-tree', '-z', '--full-tree', commit, '--', `:(literal)${sourcePath}`]);
    blob = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(treeEntry)?.[1];
    if (!blob) throw new Error('The workflow is not a regular file in the selected Git commit.');
  }

  const remote = await git(repo, ['config', '--get', 'remote.origin.url']).catch(() => '');
  const repository =
    safeRemote(remote) ?? (await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  await mkdir(storageRoot, { recursive: true, mode: 0o700 });
  const allocation = await mkdtemp(path.join(await realpath(storageRoot), 'workflow-'));
  const checkout = path.join(allocation, 'checkout');
  const hooks = path.join(allocation, 'hooks');
  try {
    await mkdir(hooks);
    await git(repo, ['-c', `core.hooksPath=${hooks}`, 'worktree', 'add', '--detach', '--', checkout, commit]);
    const executionWorkspace = path.join(checkout, workspacePrefix);
    if (
      !(await lstat(executionWorkspace)).isDirectory() ||
      (await realpath(executionWorkspace)) !== executionWorkspace
    ) {
      throw new Error('The selected workspace does not exist as a directory in the Git checkout.');
    }
    const executionProgram = programRelative ? path.join(executionWorkspace, programRelative) : undefined;
    if (executionProgram) {
      if (!(await lstat(executionProgram)).isFile() || (await realpath(executionProgram)) !== executionProgram) {
        throw new Error('The selected workflow checkout contains an invalid source path.');
      }
      const checkedOutBlob = await git(checkout, ['hash-object', '--no-filters', '--', executionProgram]);
      if (checkedOutBlob !== blob) {
        throw new Error('Git checkout changed the workflow file bytes. Check the repository attributes and filters.');
      }
    }
    return {
      workspacePath: executionWorkspace,
      programPath: executionProgram,
      version: {
        kind: 'commit',
        repository,
        path: sourcePath || undefined,
        commit,
        executionDirectory: executionWorkspace,
      },
      worktree: { repository: repo, directory: checkout, allocation },
    };
  } catch (error) {
    await git(repo, ['worktree', 'remove', '--force', '--', checkout]).catch(() => {});
    await rm(allocation, { recursive: true, force: true });
    throw error;
  }
}

export async function assertCleanWorkspace(
  root: string,
  message = 'Commit or stash workspace changes before continuing.',
): Promise<void> {
  if (await git(root, ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error(message);
  }
}
