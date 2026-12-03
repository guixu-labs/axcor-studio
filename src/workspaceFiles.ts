import fs from 'node:fs/promises';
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
  const prefix = directory ? directory + '/' : '';
  let entries;
  try {
    const realRoot = await fs.realpath(root);
    const target = path.join(realRoot, directory);
    if (directory && (await fs.realpath(target)) !== target) return [];
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter(
      entry =>
        (entry.isDirectory() || entry.isFile()) &&
        !excludedNames.has(ignoreCase ? entry.name.toLowerCase() : entry.name),
    )
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map(entry => ({ name: entry.name, path: prefix + entry.name, type: entry.isDirectory() ? 'dir' : 'file' }));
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
