import { app } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { validateRemoteConfig } from './remoteWorkspace/sshWorkspace';
import type { RecentWorkspace } from './shared/startup';
import type { Workspace } from './shared/workspace';

function historyFile(): string {
  return path.join(app.getPath('userData'), 'recent-workspaces.json');
}

function localEntry(root: string): RecentWorkspace {
  const home = homedir();
  const label = root === home || root.startsWith(home + path.sep) ? '~' + root.slice(home.length) : root;
  return { kind: 'local', root, label, name: path.basename(root) || root };
}

export function recentWorkspaces(): RecentWorkspace[] {
  try {
    const entries = JSON.parse(readFileSync(historyFile(), 'utf8'));
    if (!Array.isArray(entries)) return [];
    return entries.slice(0, 5).flatMap((entry): RecentWorkspace[] => {
      try {
        if (entry.kind === 'local' && path.isAbsolute(entry.root)) return [localEntry(entry.root)];
        if (entry.kind === 'ssh') return [{ kind: 'ssh', config: validateRemoteConfig(entry.config) }];
      } catch {
        // Ignore a malformed entry without losing other workspaces.
      }
      return [];
    });
  } catch {
    return [];
  }
}

function key(entry: RecentWorkspace): string {
  if (entry.kind === 'local') return entry.root;
  const { host, sshPort, root, container } = entry.config;
  return JSON.stringify([host, sshPort, container?.id, root]);
}

export function rememberWorkspace(workspace: Workspace): void {
  try {
    const current: RecentWorkspace =
      workspace.kind === 'local'
        ? localEntry(workspace.root)
        : { kind: 'ssh', config: validateRemoteConfig(workspace.config) };
    const previous = recentWorkspaces().filter(entry => key(entry) !== key(current));
    writeFileSync(historyFile(), JSON.stringify([current, ...previous.slice(0, 4)]), { mode: 0o600 });
  } catch {
    // History is optional. A read-only profile must not block startup.
  }
}
