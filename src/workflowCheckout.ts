import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkspaceCommitResult, WorkspaceVersions } from './shared/workspace';
import type { WorkflowVersion } from './shared/protocol';

const execFileAsync = promisify(execFile);
export const RUN_EVIDENCE_WORKTREES = path.join(os.tmpdir(), 'axcor-run-evidence');

async function git(cwd: string, args: string[], env = process.env): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env, windowsHide: true, timeout: 60_000 });
  return stdout.replace(/\r?\n$/, '');
}

export async function tagsForCommit(root: string, commit: string): Promise<string[]> {
  const tags = await git(root, ['tag', '--sort=refname', '--points-at=' + commit]);
  return tags ? tags.split(/\r?\n/) : [];
}

async function hasGitWorktree(root: string): Promise<boolean> {
  let insideWorktree: string;
  try {
    insideWorktree = await git(root, ['rev-parse', '--is-inside-work-tree'], { ...process.env, LC_ALL: 'C' });
  } catch (error) {
    const { code, stderr } = error as { code?: number | string; stderr?: string };
    if (code !== 128 || !stderr?.startsWith('fatal: not a git repository (or any ')) throw error;
    const marker = await lstat(path.join(root, '.git')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (marker) throw new Error('The .git entry in this workspace is invalid.');
    return false;
  }
  if (insideWorktree !== 'true') throw new Error('The selected directory is not a Git working tree.');
  return true;
}

export async function initWorkspaceGit(root: string): Promise<void> {
  if (!(await hasGitWorktree(root))) await git(root, ['init']);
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

const experimentRef = (key: string): string => 'refs/axcor/experiments/' + key;

export async function retainExperimentTree(worktree: GitWorktree, key: string): Promise<void> {
  const root = await realpath(await git(worktree.directory, ['rev-parse', '--show-toplevel']));
  if (root !== worktree.directory) throw new Error('The experiment directory is no longer an isolated Git worktree.');
  const gitDir = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const [source, checkout] = await Promise.all([
    git(worktree.repository, gitDir).then(directory => realpath(directory)),
    git(worktree.directory, gitDir).then(directory => realpath(directory)),
  ]);
  if (source !== checkout) throw new Error('The experiment worktree belongs to a different repository.');

  await git(worktree.directory, ['add', '--all', '--', '.']);
  const tree = await git(worktree.directory, ['write-tree']);
  await git(worktree.repository, ['update-ref', experimentRef(key), tree, '']);
}

export async function createExperimentCommit(
  repository: string,
  key: string,
  baseCommit: string,
  runId: string,
  createdAt: string,
  message: string,
): Promise<{ branch: string; commit: string }> {
  if (
    typeof message !== 'string' ||
    !message.trim() ||
    message.includes('\0') ||
    Buffer.byteLength(message) > 16_384
  ) {
    throw new Error('Enter a commit message up to 16 KiB.');
  }
  const name = runId.replace(/[^a-z0-9_-]/gi, '-').slice(0, 48) || 'run';
  const branch = `experiments/${name}-${key.slice(0, 12)}`;
  const ref = 'refs/heads/' + branch;
  const tree = await git(repository, ['rev-parse', '--verify', experimentRef(key) + '^{tree}']);
  const marker = 'Axcor-Experiment: ' + key;
  const existing = await git(repository, ['rev-parse', '--verify', '--quiet', ref]).catch(
    (error: { code?: number }) => {
      if (error.code === 1) return undefined;
      throw error;
    },
  );
  if (existing) {
    const record = await git(repository, ['show', '-s', '--format=%T%n%P%n%B', existing]);
    const [existingTree, parent] = record.split('\n', 2);
    if (existingTree !== tree || parent !== baseCommit || !record.trimEnd().endsWith('\n' + marker)) {
      throw new Error('The experiment branch already points to a different commit.');
    }
    return { branch, commit: existing };
  }

  const commit = await git(repository, [
    'commit-tree',
    tree,
    '-p',
    baseCommit,
    '-m',
    message.trim(),
    '-m',
    `Run: ${JSON.stringify(runId)}\nRun created: ${JSON.stringify(createdAt)}\n${marker}`,
  ]);
  await git(repository, ['update-ref', '--create-reflog', ref, commit, '']);
  return { branch, commit };
}

export async function releaseExperimentTree(repository: string, key: string): Promise<void> {
  await git(repository, ['update-ref', '-d', experimentRef(key)]);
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

  const [remote, tags] = await Promise.all([
    git(repo, ['config', '--get', 'remote.origin.url']).catch(() => ''),
    tagsForCommit(repo, commit),
  ]);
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
        tags,
        sourceDirectory: programRelative ? path.dirname(path.join(root, programRelative)) : undefined,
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

export async function listWorkspaceVersions(root: string): Promise<WorkspaceVersions | null> {
  if (!(await hasGitWorktree(root))) return null;
  const [commit, branch, refs, status, prefix] = await Promise.all([
    git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error: { code?: number | string }) => {
      if (error.code === 1) return null;
      throw error;
    }),
    git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
    git(root, ['show-ref', '--heads', '--tags', '--dereference']).catch((error: { code?: number | string }) => {
      if (error.code === 1) return '';
      throw error;
    }),
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
    git(root, ['rev-parse', '--show-prefix']),
  ]);
  const commits = await git(root, ['log', '-n', '100', '--all', '--format=%H%x00%s', ...(commit ? [commit] : [])]);
  const refsByName = new Map(
    refs
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [object, name] = line.split(' ', 2);
        return [name, object];
      }),
  );
  return {
    commit,
    ...(branch && { branch }),
    changes: status
      .split('\0')
      .filter(Boolean)
      .map(entry => ({
        path: entry.slice(3),
        staged: entry[0] !== ' ' && entry[0] !== '?',
        unstaged: entry[1] !== ' ',
        inWorkspace: entry.slice(3).startsWith(prefix),
      })),
    refs: [...refsByName.keys()]
      .filter(ref => !ref.endsWith('^{}'))
      .map(ref =>
        ref.startsWith('refs/heads/')
          ? { kind: 'branch', name: ref.slice(11) }
          : { kind: 'tag', name: ref.slice(10), commit: refsByName.get(ref + '^{}') ?? refsByName.get(ref) },
      ),
    commits: commits
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [commit, subject] = line.split('\0', 2);
        return { commit, subject };
      }),
  };
}

export async function stageWorkspaceChanges(root: string): Promise<void> {
  await git(root, ['add', '--all', '--', '.']);
}

export async function commitWorkspaceVersion(
  root: string,
  message: string,
  branch?: string,
  tag?: string,
): Promise<WorkspaceCommitResult> {
  if (
    typeof message !== 'string' ||
    !message.trim() ||
    message.includes('\0') ||
    Buffer.byteLength(message) > 16_384
  ) {
    throw new Error('Enter a commit message up to 16 KiB.');
  }
  if (!(await git(root, ['diff', '--cached', '--name-only', '-z']))) throw new Error('There are no staged changes.');
  if (tag !== undefined) {
    if (typeof tag !== 'string' || !tag || tag.startsWith('-') || tag.includes('\0')) {
      throw new Error('Enter a valid Git tag name.');
    }
    const ref = 'refs/tags/' + tag;
    await git(root, ['check-ref-format', ref]).catch(() => {
      throw new Error('Enter a valid Git tag name.');
    });
    const exists = await git(root, ['show-ref', '--verify', '--quiet', ref]).then(
      () => true,
      (error: { code?: number | string }) => {
        if (error.code === 1) return false;
        throw error;
      },
    );
    if (exists) throw new Error('A Git tag named ' + tag + ' already exists.');
  }
  const currentBranch = await git(root, ['symbolic-ref', '--quiet', 'HEAD']).catch(
    (error: { code?: number | string }) => {
      if (error.code === 1) return '';
      throw error;
    },
  );
  if (currentBranch && branch) throw new Error('The current branch changed. Refresh the version list and try again.');
  if (!currentBranch) {
    if (
      typeof branch !== 'string' ||
      !branch ||
      branch.startsWith('-') ||
      /[\r\n\0]/.test(branch) ||
      (await git(root, ['check-ref-format', '--branch', branch])) !== branch
    ) {
      throw new Error('Enter a valid branch name for this commit.');
    }
    await git(root, [
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      'switch',
      '--no-overwrite-ignore',
      '-c',
      branch,
    ]);
  }
  await git(root, ['commit', '--message=' + message.trim()]);
  if (tag !== undefined) {
    try {
      const commit = await git(root, ['rev-parse', '--verify', currentBranch || 'refs/heads/' + branch]);
      await git(root, ['tag', '--no-sign', '--', tag, commit]);
    } catch (error) {
      return { tagError: error instanceof Error ? error.message : String(error) };
    }
  }
  return {};
}

export async function checkoutWorkspaceVersion(
  root: string,
  kind: string,
  name: string,
  storage: string,
): Promise<string> {
  if (!name || name.startsWith('-') || /[\r\n\0]/.test(name)) throw new Error('Invalid Git version.');
  if (kind !== 'branch' && kind !== 'tag' && (kind !== 'commit' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(name))) {
    throw new Error('Invalid Git version.');
  }
  const workspace = await realpath(root);
  const repo = await realpath(await git(workspace, ['rev-parse', '--show-toplevel']));
  const commonDir = await realpath(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const prefix = relativeWithin(repo, workspace);
  const ref = kind === 'tag' ? 'refs/tags/' + name : kind === 'branch' ? 'refs/heads/' + name : name;
  if (kind !== 'commit') await git(repo, ['show-ref', '--verify', ref]);
  const commit = await git(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']);
  const treePath = prefix.split(path.sep).join('/');
  if (prefix && (await git(repo, ['cat-file', '-t', commit + ':' + treePath]).catch(() => '')) !== 'tree') {
    throw new Error('The selected version does not contain this workspace directory.');
  }
  const evidenceRoot = await realpath(RUN_EVIDENCE_WORKTREES).catch(() => RUN_EVIDENCE_WORKTREES);
  const workspaceAt = async (directory: string): Promise<string | undefined> => {
    const dir = await realpath(directory);
    if (dir === evidenceRoot || dir.startsWith(evidenceRoot + path.sep)) return undefined;
    const target = path.join(dir, prefix);
    if ((await realpath(target)) !== target || !(await lstat(target)).isDirectory()) return undefined;
    const actualRepo = await realpath(await git(target, ['rev-parse', '--show-toplevel']));
    const actualCommon = await realpath(
      await git(target, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    );
    if (actualRepo !== dir || actualCommon !== commonDir) return undefined;
    if (kind === 'branch') {
      if ((await git(target, ['symbolic-ref', '--quiet', 'HEAD'])) !== ref) return undefined;
    } else if ((await git(target, ['rev-parse', '--verify', 'HEAD'])) !== commit) {
      return undefined;
    }
    return target;
  };
  const findExisting = async (): Promise<string | undefined> => {
    const entries = (await git(repo, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0');
    const candidates = entries
      .map(entry => entry.split('\0'))
      .filter(
        ([first, ...fields]) =>
          first.startsWith('worktree ') &&
          !fields.some(field => field === 'bare' || field.startsWith('prunable')) &&
          (kind === 'branch' ? fields.includes('branch ' + ref) : fields.includes('HEAD ' + commit)),
      )
      .sort((a, b) => Number(b.includes('detached')) - Number(a.includes('detached')));
    for (const [entry] of candidates) {
      const target = await workspaceAt(entry.slice('worktree '.length)).catch(() => undefined);
      if (target) return target;
    }
  };
  const existing = await findExisting();
  if (existing) return existing;
  const storageRelative = path.relative(repo, path.resolve(storage));
  const storageInRepo =
    !path.isAbsolute(storageRelative) && storageRelative !== '..' && !storageRelative.startsWith('..' + path.sep);
  const worktreeStorage = storageInRepo ? path.join(commonDir, 'axcor-studio-worktrees') : storage;
  await mkdir(worktreeStorage, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(path.join(await realpath(worktreeStorage), 'version-'));
  try {
    await git(repo, [
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      'worktree',
      'add',
      ...(kind === 'branch' ? ['--', directory, name] : ['--detach', '--', directory, commit]),
    ]);
    const target = await workspaceAt(directory);
    if (!target) throw new Error('The selected workspace does not exist as a directory in the Git worktree.');
    return target;
  } catch (error) {
    await git(repo, ['worktree', 'remove', '--force', '--', directory]).catch(() => {});
    await rm(directory, { recursive: true, force: true });
    const concurrent = await findExisting().catch(() => undefined);
    if (concurrent) return concurrent;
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
