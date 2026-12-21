import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FetchedProjectGitRef, WorkspaceCommitResult, WorkspaceVersions } from './shared/workspace';
import type { WorkflowVersion } from './shared/protocol';

const execFileAsync = promisify(execFile);
export const RUN_EVIDENCE_WORKTREES = path.join(os.tmpdir(), 'axcor-run-evidence');

// Sharing can run entirely in the execution workspace. Never forward desktop environment variables.
export type GitRoot = string | { execute(args: string[], input?: string): Promise<string> };

export async function git(
  cwd: GitRoot,
  args: string[],
  env = process.env,
  input?: string,
  raw = false,
): Promise<string> {
  if (typeof cwd !== 'string') return cwd.execute(args, input);
  const gitEnv = { ...env };
  if (env.AXCOR_STUDIO_GIT_HOME) {
    // The development runtime isolates service data. Project Git uses the user's credential configuration.
    gitEnv.HOME = env.AXCOR_STUDIO_GIT_HOME;
    if (env.AXCOR_STUDIO_GIT_XDG_CONFIG_HOME) {
      gitEnv.XDG_CONFIG_HOME = env.AXCOR_STUDIO_GIT_XDG_CONFIG_HOME;
    } else {
      delete gitEnv.XDG_CONFIG_HOME;
    }
  }
  const command = execFileAsync('git', args, { cwd, env: gitEnv, windowsHide: true, timeout: 60_000 });
  if (input !== undefined) {
    command.child.stdin?.on('error', () => {});
    command.child.stdin?.end(input);
  }
  const { stdout } = await command;
  return raw ? stdout : stdout.replace(/\r?\n$/, '');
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

export async function retainExperimentTree(worktree: GitWorktree, key: string, baseCommit: string): Promise<string> {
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
  // Keep both objects reachable even if the source branch is later rewritten.
  const sourceRef = 'refs/axcor/experiment-sources/' + key;
  const transaction = `create ${experimentRef(key)} ${tree}\ncreate ${sourceRef} ${baseCommit}\n`;
  await git(worktree.repository, ['update-ref', '--stdin'], process.env, transaction).catch(async error => {
    // The previous attempt may have installed the refs before report persistence failed.
    const verify = `verify ${experimentRef(key)} ${tree}\nverify ${sourceRef} ${baseCommit}\n`;
    await git(worktree.repository, ['update-ref', '--stdin'], process.env, verify).catch(() => {
      throw error;
    });
  });
  return tree;
}

const previewRef = (key: string): string => 'refs/axcor/experiment-previews/' + key;

export async function createExperimentCommit(
  repository: string,
  key: string,
  baseCommit: string,
  runId: string,
  createdAt: string,
  message: string,
  preview = false,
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
  for (const candidate of [ref, previewRef(key)]) {
    const existing = await git(repository, ['rev-parse', '--verify', '--quiet', candidate]).catch(
      (error: { code?: number }) => {
        if (error.code === 1) return undefined;
        throw error;
      },
    );
    if (existing) {
      const record = await git(repository, ['--no-replace-objects', 'show', '-s', '--format=%T%n%P%n%B', existing]);
      const [existingTree, parent] = record.split('\n', 2);
      if (existingTree !== tree || parent !== baseCommit || !record.trimEnd().endsWith('\n' + marker)) {
        throw new Error('The experiment branch already points to a different commit.');
      }
      if (!preview && candidate !== ref) await git(repository, ['update-ref', '--create-reflog', ref, existing, '']);
      return { branch, commit: existing };
    }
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
  await git(repository, ['update-ref', '--create-reflog', preview ? previewRef(key) : ref, commit, '']);
  return { branch, commit };
}

export async function releaseExperimentTree(repository: string, key: string): Promise<void> {
  await git(repository, ['update-ref', '-d', previewRef(key)]);
  await git(repository, ['update-ref', '-d', experimentRef(key)]);
  await git(repository, ['update-ref', '-d', 'refs/axcor/experiment-sources/' + key]);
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

export async function listProjectGitRemotes(root: GitRoot): Promise<string[]> {
  const remotes = await git(root, ['remote']);
  return remotes ? remotes.split(/\r?\n/) : [];
}

export async function assertProjectGitRemote(root: GitRoot, remote: string): Promise<void> {
  if (typeof remote !== 'string' || !(await listProjectGitRemotes(root)).includes(remote)) {
    throw new Error('Choose a Git remote configured in this project.');
  }
}

function fetchedRefsRoot(remote: string): string {
  return 'refs/axcor/remotes/' + createHash('sha256').update(remote).digest('hex') + '/';
}

export async function gitNetwork(root: GitRoot, args: string[]): Promise<string> {
  try {
    return await git(root, args, { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  } catch (error) {
    const { stdout, stderr, killed } = error as { stdout?: string; stderr?: string; killed?: boolean };
    if (killed) throw new Error('Git did not finish within 60 seconds. Verify the remote and try again.');
    const detail = [stderr?.trim(), stdout?.trim()]
      .filter(Boolean)
      .join('\n')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/'"]+@/gi, '$1')
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s'"]+?)[?#][^\s'"]*/gi, '$1');
    throw new Error(detail || 'Git could not complete the remote operation.');
  }
}

export async function fetchProjectGitRemote(root: GitRoot, remote: string): Promise<void> {
  await assertProjectGitRemote(root, remote);
  const refs = fetchedRefsRoot(remote);
  // Store fetched refs separately so tags from different remotes never overwrite local tags.
  await gitNetwork(root, [
    'fetch',
    '--atomic',
    '--prune',
    '--no-prune-tags',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    '--refmap=',
    '--',
    remote,
    '+refs/heads/*:' + refs + 'heads/*',
    '+refs/tags/*:' + refs + 'tags/*',
  ]);
}

export async function pullWorkspaceBranch(root: string, remote: string, branch: string, head: string): Promise<void> {
  if (
    !branch ||
    typeof branch !== 'string' ||
    branch.startsWith('experiments/') ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)
  )
    throw new Error('Choose a local branch.');
  const verify = async () => {
    if (
      (await git(root, ['symbolic-ref', '--quiet', 'HEAD'])) !== 'refs/heads/' + branch ||
      (await git(root, ['rev-parse', '--verify', 'HEAD'])) !== head
    )
      throw new Error('The current branch changed.');
    await assertCleanWorkspace(root);
  };
  await verify();
  await fetchProjectGitRemote(root, remote);
  const target = (await listFetchedProjectGitRefs(root, remote)).find(
    r => r.kind === 'remote-branch' && r.name === branch,
  );
  if (!target) throw new Error('No matching remote branch.');
  const prefix = await git(root, ['rev-parse', '--show-prefix']);
  if (prefix && (await git(root, ['cat-file', '-t', target.commit + ':' + prefix.slice(0, -1)])) !== 'tree')
    throw new Error('The remote branch does not contain this workspace.');
  await verify();
  await git(root, [
    '--no-replace-objects',
    'merge',
    '--ff-only',
    '--no-overwrite-ignore',
    '--no-autostash',
    target.commit,
  ]);
}

export async function listFetchedProjectGitRefs(root: GitRoot, remote: string): Promise<FetchedProjectGitRef[]> {
  const prefix = fetchedRefsRoot(remote);
  const refs = await git(root, [
    'for-each-ref',
    '--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)',
    prefix,
  ]);
  const result: FetchedProjectGitRef[] = [];
  for (const row of refs.split('\n').filter(Boolean)) {
    const [ref, objectType, object, peeledType, peeled] = row.split('\0');
    const branch = ref.startsWith(prefix + 'heads/');
    const refPrefix = prefix + (branch ? 'heads/' : 'tags/');
    if (!ref.startsWith(refPrefix)) continue;
    const commit =
      objectType === 'commit'
        ? object
        : peeledType === 'commit'
          ? peeled
          : peeledType === 'tag'
            ? await git(root, ['rev-parse', '--verify', ref + '^{commit}']).catch(() => '')
            : '';
    if (commit)
      result.push({ kind: branch ? 'remote-branch' : 'remote-tag', name: ref.slice(refPrefix.length), commit });
  }
  return result;
}

export async function pushProjectGitRef(
  root: string,
  remote: string,
  kind: string,
  name: string,
  expected?: string,
): Promise<void> {
  await assertProjectGitRemote(root, remote);
  if ((kind !== 'branch' && kind !== 'tag') || !name || typeof name !== 'string') {
    throw new Error('Choose a local Git branch or tag to push.');
  }
  if (kind === 'branch' && name.startsWith('experiments/')) {
    throw new Error('Use the experiment sharing preview to publish an experiment.');
  }
  const ref = (kind === 'branch' ? 'refs/heads/' : 'refs/tags/') + name;
  await git(root, ['check-ref-format', ref]).catch(() => {
    throw new Error('Choose a valid local Git branch or tag.');
  });
  await git(root, ['show-ref', '--verify', ref]).catch(() => {
    throw new Error('The selected local branch or tag no longer exists. Refresh the version list.');
  });
  if (expected !== undefined && (kind !== 'branch' || (await git(root, ['rev-parse', '--verify', ref])) !== expected))
    throw new Error('Branch changed. Refresh and confirm the commit to push.');
  await gitNetwork(root, [
    '-c',
    'remote.' + remote + '.mirror=false',
    'push',
    '--porcelain',
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--',
    remote,
    (expected ?? ref) + ':' + ref,
  ]);
}

async function stagedSnapshot(root: string, branch: string, commit: string | null) {
  const diff = await git(root, ['diff', '--cached', '--raw', '--no-renames', '--no-abbrev', '-z']);
  return createHash('sha256')
    .update(JSON.stringify([branch, commit, diff]))
    .digest('hex');
}

export async function listWorkspaceVersions(root: string): Promise<WorkspaceVersions | null> {
  if (!(await hasGitWorktree(root))) return null;
  const [commit, branch, refs, status, prefix, remoteNames] = await Promise.all([
    git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error: { code?: number | string }) => {
      if (error.code === 1) return null;
      throw error;
    }),
    git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
    git(root, ['show-ref', '--heads', '--tags', '--dereference']).catch((error: { code?: number | string }) => {
      if (error.code === 1) return '';
      throw error;
    }),
    git(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
    git(root, ['rev-parse', '--show-prefix']),
    listProjectGitRemotes(root),
  ]);
  const remotes = await Promise.all(
    remoteNames.map(async name => {
      const refs = await listFetchedProjectGitRefs(root, name);
      const target = refs.find(r => r.kind === 'remote-branch' && r.name === branch);
      if (!commit || !target) return { name, refs };
      const counts = await git(root, [
        '--no-replace-objects',
        'rev-list',
        '--left-right',
        '--count',
        commit + '...' + target.commit,
      ]);
      const [ahead, behind] = counts.split(/\s+/).map(Number);
      return { name, refs, ahead, behind };
    }),
  );
  const commits = await git(root, [
    'log',
    '-n',
    '100',
    '--exclude=refs/axcor/remotes/*/heads/experiments/*',
    '--exclude=refs/remotes/*/experiments/*',
    '--all',
    '--format=%H%x00%cI%x00%s',
    ...(commit ? [commit] : []),
  ]);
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
    ...(remotes.length && { remotes }),
    ...(prefix && { workspacePrefix: prefix }),
    ...(status.split('\0').some(entry => entry && !' ?'.includes(entry[0])) && {
      stagedSnapshot: await stagedSnapshot(root, branch, commit),
    }),
    changes: status
      .split('\0')
      .filter(Boolean)
      .map(entry => ({
        path: entry.slice(3),
        status: entry.slice(0, 2),
        ...(/^(DD|AU|UD|UA|DU|AA|UU)/.test(entry) && { conflict: true }),
        staged: entry[0] !== ' ' && entry[0] !== '?',
        unstaged: entry[1] !== ' ',
        inWorkspace: entry.slice(3).startsWith(prefix),
      })),
    refs: [...refsByName.keys()]
      .filter(ref => !ref.endsWith('^{}'))
      .map(ref =>
        ref.startsWith('refs/heads/')
          ? { kind: 'branch', name: ref.slice(11), commit: refsByName.get(ref) }
          : { kind: 'tag', name: ref.slice(10), commit: refsByName.get(ref + '^{}') ?? refsByName.get(ref) },
      ),
    commits: commits
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [commit, committedAt, subject] = line.split('\0', 3);
        return { commit, committedAt, subject };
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
  expectedSnapshot?: string,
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
  if (expectedSnapshot !== undefined) {
    const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => null);
    const name = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
    if ((await stagedSnapshot(root, name, head)) !== expectedSnapshot)
      throw new Error('The staged changes or branch changed. Review Git and try again.');
  }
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
  remote?: string,
  expectedCommit?: string,
  independent = false,
): Promise<string> {
  const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\r\n\0]/.test(name)) {
    throw new Error('Invalid Git version.');
  }
  const creating = kind === 'new-branch';
  if (
    creating &&
    (!expectedCommit ||
      !commitPattern.test(expectedCommit) ||
      name.startsWith('experiments/') ||
      (await git(root, ['check-ref-format', '--branch', name])) !== name)
  )
    throw new Error('Invalid new branch name or base commit.');
  const remoteRef = kind === 'remote-branch' || kind === 'remote-tag';
  const remoteCommit = kind === 'remote-commit' && commitPattern.test(name);
  if (
    !creating &&
    kind !== 'branch' &&
    kind !== 'tag' &&
    !remoteRef &&
    !remoteCommit &&
    (kind !== 'commit' || !commitPattern.test(name))
  ) {
    throw new Error('Invalid Git version.');
  }
  const workspace = await realpath(root);
  const repo = await realpath(await git(workspace, ['rev-parse', '--show-toplevel']));
  const commonDir = await realpath(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const prefix = independent ? '' : relativeWithin(repo, workspace);
  let ref = creating ? 'HEAD' : name;
  if (kind === 'tag') ref = 'refs/tags/' + name;
  if (kind === 'branch') ref = 'refs/heads/' + name;
  const originalObjects = independent || remoteCommit ? ['--no-replace-objects'] : [];
  if (remoteRef || remoteCommit) {
    if (!remote || (remoteRef && (!expectedCommit || !commitPattern.test(expectedCommit)))) {
      throw new Error('Select a fetched Git version first.');
    }
    await assertProjectGitRemote(repo, remote);
    if (remoteRef) {
      ref = fetchedRefsRoot(remote) + (kind === 'remote-branch' ? 'heads/' : 'tags/') + name;
    }
  }
  if (!creating && kind !== 'commit' && !remoteCommit) await git(repo, ['show-ref', '--verify', ref]);
  const commit = await git(repo, [
    ...originalObjects,
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  ]).catch(error => {
    if (remoteCommit) throw new Error('Enter the full SHA of a commit fetched from the selected remote.');
    throw error;
  });
  if (remoteCommit && remote) {
    const refs = await listFetchedProjectGitRefs(repo, remote);
    let reachable = false;
    for (const item of refs) {
      if (item.kind === 'remote-branch' && item.name.startsWith('experiments/')) continue;
      try {
        await git(repo, ['--no-replace-objects', 'merge-base', '--is-ancestor', commit, item.commit]);
        reachable = true;
        break;
      } catch (error) {
        if ((error as { code?: number }).code !== 1) throw error;
      }
    }
    if (commit !== name || !reachable) {
      throw new Error('This commit is not in a fetched branch or version tag of the selected remote.');
    }
  }
  if (expectedCommit && expectedCommit !== commit) {
    throw new Error('The selected Git version changed. Refresh the version list and select it again.');
  }
  const treePath = prefix.split(path.sep).join('/');
  if (
    prefix &&
    (await git(repo, [...originalObjects, 'cat-file', '-t', commit + ':' + treePath]).catch(() => '')) !== 'tree'
  ) {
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
    if (kind === 'branch' || creating) {
      if ((await git(target, ['symbolic-ref', '--quiet', 'HEAD'])) !== 'refs/heads/' + name) return undefined;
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
  const existing = independent || creating ? undefined : await findExisting();
  if (existing) return existing;
  const storageRelative = path.relative(repo, path.resolve(storage));
  const storageInRepo =
    !path.isAbsolute(storageRelative) && storageRelative !== '..' && !storageRelative.startsWith('..' + path.sep);
  const worktreeStorage = storageInRepo ? path.join(commonDir, 'axcor-studio-worktrees') : storage;
  await mkdir(worktreeStorage, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(
    path.join(await realpath(worktreeStorage), independent ? 'experiment-' : 'version-'),
  );
  try {
    await git(repo, [
      ...originalObjects,
      ...(independent ? ['-c', 'core.sparseCheckout=false'] : []),
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      'worktree',
      'add',
      ...(creating
        ? ['-b', name, '--', directory, commit]
        : kind === 'branch'
          ? ['--', directory, name]
          : ['--detach', '--', directory, commit]),
    ]);
    const target = await workspaceAt(directory);
    if (!target) throw new Error('The selected workspace does not exist as a directory in the Git worktree.');
    return target;
  } catch (error) {
    await git(repo, ['worktree', 'remove', '--force', '--', directory]).catch(() => {});
    await rm(directory, { recursive: true, force: true });
    const concurrent = independent || creating ? undefined : await findExisting().catch(() => undefined);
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
