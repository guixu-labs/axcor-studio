import fs from 'node:fs/promises';
import path from 'node:path';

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
