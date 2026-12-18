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
        !excludedNames.has(ignoreCase ? entry.name.toLowerCase() : entry.name),
    )
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map(entry => ({ name: entry.name, path: prefix + entry.name, type: entry.isDirectory() ? 'dir' : 'file' }));
}

// Dependencies remain browsable in the explorer but are not workflow suggestions.
const dependencyFolders = new Set(['node_modules', '.venv', '.tox', '__pycache__']);
const workflowSuffix = /(?:\.ya?ml|\.workflow\.(?:md|py))$/i;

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
  return paths.sort();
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
