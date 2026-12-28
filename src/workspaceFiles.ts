import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { isMap, isSeq, parseDocument } from 'yaml';
import type { Stats } from 'node:fs';
import path from 'node:path';
import type { WorkspaceEntry } from './shared/workspace';

export interface WorkspaceNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
}

// VS Code desktop files.exclude defaults apply to files and directories at every level.
const ignoreCase = process.platform === 'darwin' || process.platform === 'win32';
const excludedNames = new Set(
  ['.git', '.svn', '.hg', '.jj', '.DS_Store', 'Thumbs.db'].map(name => (ignoreCase ? name.toLowerCase() : name)),
);

export async function listWorkspaceDirectory(root: string, directory = ''): Promise<WorkspaceNode[]> {
  try {
    return await readDirectory(await fs.realpath(root), directory);
  } catch {
    return [];
  }
}

async function readDirectory(realRoot: string, directory: string): Promise<WorkspaceNode[]> {
  const prefix = directory ? directory + '/' : '';
  const target = path.join(realRoot, directory);
  if (directory && (await fs.realpath(target)) !== target) return [];
  const entries = await fs.readdir(target, { withFileTypes: true });
  return entries
    .filter(
      entry =>
        (entry.isDirectory() || entry.isFile()) &&
        (ignoreCase ? (prefix + entry.name).toLowerCase() : prefix + entry.name) !== '.axcor/collaboration' &&
        !excludedNames.has(ignoreCase ? entry.name.toLowerCase() : entry.name),
    )
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map(entry => ({ name: entry.name, path: prefix + entry.name, type: entry.isDirectory() ? 'dir' : 'file' }));
}

// Dependencies remain browsable in the explorer but are not workflow suggestions.
const dependencyFolders = new Set(['node_modules', '.venv', '.tox', '__pycache__', '.claude']);
const workflowSuffix = /(?:\.ya?ml|\.workflow\.(?:md|py))$/i;

const explicitWorkflow = /\.workflow\.(?:ya?ml|md|py)$/i;

async function readCandidate(root: string, file: string) {
  const target = path.join(root, file);
  if ((await fs.realpath(target)) !== target) return '';
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return '';
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

// Match the Graph envelope only. Leave node semantics and execution checks to the Controller.
function graphYaml(text: string) {
  if (!text.includes('workflow') || !text.includes('nodes')) return false;
  const doc = parseDocument(text, { prettyErrors: false, logLevel: 'silent' });
  if (doc.errors.length || !isMap(doc.contents)) return false;
  const name: unknown = doc.contents.get('workflow');
  const nodes = doc.contents.get('nodes');
  if (typeof name !== 'string' || !name.trim() || !isSeq(nodes) || !nodes.items.length) return false;
  return nodes.items.every(node => {
    if (!isMap(node)) return false;
    const id: unknown = node.get('id');
    return typeof id === 'string' && id.trim().length > 0;
  });
}

export async function identifyWorkflows(files: string[], read: (file: string) => Promise<string>) {
  const paths: string[] = [];
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const file = files[next++];
      if (explicitWorkflow.test(file)) paths.push(file);
      else if (/\.ya?ml$/i.test(file) && !/(?:^|\/)workflow-controller\.ya?ml$/i.test(file)) {
        try {
          if (graphYaml(await read(file))) paths.push(file);
        } catch {
          // A single inaccessible or malformed candidate must not hide its siblings.
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
  return paths.sort();
}

export async function listWorkflowFiles(root: string): Promise<string[]> {
  const realRoot = await fs.realpath(root);
  const scan = async (directory: string) => {
    try {
      return await readDirectory(realRoot, directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (directory && (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM')) return [];
      throw error;
    }
  };
  const directories = [''];
  const paths: string[] = [];
  // Reuse the explorer's exclusions and symlink checks without opening every file.
  while (directories.length) {
    const batch = directories.splice(-8);
    const groups = await Promise.all(batch.map(scan));
    for (const entries of groups) {
      for (const entry of entries) {
        if (entry.type === 'dir') {
          if (!dependencyFolders.has(ignoreCase ? entry.name.toLowerCase() : entry.name))
            directories.push(entry.path);
        } else if (workflowSuffix.test(entry.name)) paths.push(entry.path);
      }
    }
  }
  return identifyWorkflows(paths, file => readCandidate(realRoot, file));
}

export function checkWorkflowContent(content: string): void {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024)
    throw new Error('Expected a UTF-8 text file of at most 2 MiB.');
}

export async function createWorkflowFile(root: string, file: string, content: string) {
  checkWorkflowContent(content);
  const parts = file.split('/');
  if (
    !workflowSuffix.test(file) ||
    /[\\:\0]/.test(file) ||
    parts.some(
      part => !part || part === '.' || part === '..' || excludedNames.has(ignoreCase ? part.toLowerCase() : part),
    )
  )
    throw new Error('Invalid workflow file path.');
  const target = path.join(await fs.realpath(root), ...parts);
  const parent = path.dirname(target);
  if ((await fs.realpath(parent)) !== parent) throw new Error('Symbolic links are not allowed.');
  // Exclusive open rejects existing files and dangling symlinks without a stat/write race.
  const handle = await fs.open(target, 'wx', 0o600).catch(error => {
    if (error.code === 'EEXIST') throw new Error('File already exists: ' + file);
    throw error;
  });
  try {
    const [opened, entry] = await Promise.all([handle.stat(), fs.lstat(target)]);
    if (opened.ino !== entry.ino || opened.dev !== entry.dev || (await fs.realpath(parent)) !== parent)
      throw new Error('Workspace directory changed. Retry the operation.');
    await handle.writeFile(content, 'utf8');
    return { content };
  } finally {
    await handle.close();
  }
}

export async function createLocalWorkspaceEntry(root: string, entry: WorkspaceEntry): Promise<void> {
  const parts = entry.path.split('/');
  if (
    parts.some(
      part =>
        !part.trim() ||
        part === '.' ||
        part === '..' ||
        /[\\\0]/.test(part) ||
        (process.platform === 'win32' && /[<>:"|?*]|[. ]$/.test(part)),
    )
  ) {
    throw new Error('Invalid workspace entry path.');
  }
  const realRoot = await fs.realpath(root);
  const target = path.join(realRoot, entry.path);
  const parent = path.dirname(target);
  if ((await fs.realpath(parent)) !== parent) throw new Error('Symbolic links are not allowed.');
  try {
    if (entry.type === 'dir') await fs.mkdir(target);
    else await fs.writeFile(target, '', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('A file or folder with that name already exists.');
    throw error;
  }
}

function sameFile(first: Stats, second: Stats): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

export async function mutateLocalWorkspaceEntry(
  root: string,
  entry: WorkspaceEntry,
  newName?: string,
): Promise<void> {
  const realRoot = await fs.realpath(root);
  const source = path.join(realRoot, entry.path);
  const relative = path.relative(realRoot, source);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('The selected entry is outside the workspace.');
  }
  const parent = path.dirname(source);
  if ((await fs.realpath(parent)) !== parent) throw new Error('Symbolic links are not allowed.');
  const original = await fs.lstat(source);
  const folder = entry.type === 'dir';
  if (folder ? !original.isDirectory() : !original.isFile()) {
    throw new Error(
      folder ? 'The selected folder is no longer available.' : 'Only regular files can be renamed or deleted.',
    );
  }
  if (newName === undefined) {
    if (folder) await fs.rm(source, { recursive: true });
    else await fs.unlink(source);
    return;
  }
  if (newName === path.basename(source)) return;
  const destination = path.join(parent, newName);
  if (folder && process.platform === 'win32') {
    // Windows refuses to rename a directory over an existing directory.
    const existing = await fs.lstat(destination).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
    if (existing && (!sameFile(original, existing) || (await fs.readdir(parent)).includes(newName))) {
      throw new Error('A file or folder with that name already exists.');
    }
    await fs.rename(source, destination);
    return;
  }
  try {
    // Reserve the new name without overwriting any existing entry.
    if (folder) await fs.mkdir(destination, { mode: 0o700 });
    else await fs.link(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const entries = await fs.readdir(parent);
    if (!entries.includes(newName) && sameFile(original, await fs.lstat(destination))) {
      // A case-only rename can address the original entry on a case-insensitive filesystem.
      await fs.rename(source, destination);
      return;
    }
    throw new Error('A file or folder with that name already exists.');
  }
  const reserved = folder ? await fs.lstat(destination) : original;
  try {
    if (!sameFile(original, await fs.lstat(source))) throw new Error('The selected entry changed during rename.');
    if (folder) {
      if (!sameFile(reserved, await fs.lstat(destination))) throw new Error('The destination changed during rename.');
      await fs.rename(source, destination);
    } else {
      await fs.unlink(source);
    }
  } catch (error) {
    try {
      if (sameFile(reserved, await fs.lstat(destination))) {
        if (folder) await fs.rmdir(destination);
        else await fs.unlink(destination);
      }
    } catch (rollbackError) {
      if ((rollbackError as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error('Could not complete the rename or remove the new directory entry.', { cause: error });
      }
    }
    throw error;
  }
}
