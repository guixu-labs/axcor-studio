import os from 'node:os';
import path from 'node:path';

export const isWindows = process.platform === 'win32';

export function executableName(command: string): string {
  if (!isWindows || path.extname(command)) return command;
  return command === 'context-insight' ? command + '.cmd' : command + '.exe';
}

export function bundledServiceArchive(resources: string): string {
  return path.join(resources, isWindows ? 'services.zip' : 'services.tar.gz');
}

export function bundledServiceCommands(): string[] {
  return isWindows
    ? ['workflow-controller.exe', 'context-insight.cmd', 'node.exe', 'python.exe']
    : ['workflow-controller', 'context-insight', 'node', 'python3'];
}

export function localToolDirectories(home = os.homedir()): string[] {
  if (isWindows) {
    return [path.join(home, 'AppData', 'Roaming', 'npm'), path.join(home, 'AppData', 'Local', 'Programs')];
  }
  return [path.join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
}

export function bundledResourceNames(): string[] {
  return isWindows ? ['services.zip', 'services.sha256'] : ['services.tar.gz', 'services.sha256'];
}
