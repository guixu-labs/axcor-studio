import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export interface AgentFile {
  endpoint: string;
  model: string;
  apiKey?: string;
  encrypted?: string;
}

function restrictWindowsFile(file: string) {
  // The new file is still empty. Remove inherited grants before writing any credentials.
  const system = path.join(process.env.SystemRoot!, 'System32');
  const options = { windowsHide: true, timeout: 5000, encoding: 'utf8' } as const;
  const identity = execFileSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const sid = identity.match(/"(S-1-(?:\d+-)+\d+)"\s*$/)?.[1];
  if (!sid) throw Error('Invalid Windows identity');
  execFileSync(path.join(system, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', '*' + sid + ':F'], options);
}

export function saveAgentFile(file: string, { endpoint, model, apiKey }: Omit<AgentFile, 'encrypted'>) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      if (process.platform === 'win32') restrictWindowsFile(temp);
      else fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify({ endpoint, model, apiKey: apiKey || undefined }));
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

export function readAgentFile(file: string): AgentFile {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return { endpoint: '', model: '' };
  if (!entry.isFile()) throw Error('Invalid settings file');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw Error('Invalid settings file');
    if (process.platform !== 'win32' && (info.mode & 0o7777) !== 0o600) fchmodSync(fd, 0o600);
    const { endpoint, model, apiKey, encrypted } = JSON.parse(readFileSync(fd, 'utf8'));
    if (
      typeof endpoint !== 'string' ||
      typeof model !== 'string' ||
      (apiKey !== undefined && typeof apiKey !== 'string') ||
      (encrypted !== undefined && typeof encrypted !== 'string') ||
      (apiKey !== undefined && encrypted !== undefined)
    )
      throw Error('Invalid settings');
    return { endpoint, model, apiKey, encrypted };
  } finally {
    closeSync(fd);
  }
}
