import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { alive, terminate } from '../serviceProcess';
import { ServiceStartupError } from '../serviceStartupError';

type Role = 'launcher' | 'next' | 'agent';
const commands = {
  launcher: /(?:^|\/)context-insight(?:\.mjs)?(?:\s|$)/,
  next: /(?:^|[ /])next(?:-server| start)(?:\s|$)/,
  agent: /(?:^|[ /])server\.py(?:\s|$)/,
};

function matches(pid: number, role: Role, home: string, port: number): boolean {
  try {
    const keys = [`CONTEXT_INSIGHT_HOME=${home}`, `CONTEXT_INSIGHT_PORT=${port}`];
    if (process.platform === 'linux') {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
      return commands[role].test(cmd) && keys.every(key => env.includes(key));
    }
    if (process.platform === 'win32') {
      const script =
        '$p=Get-CimInstance Win32_Process -Filter "ProcessId=' +
        pid +
        '"; ' +
        'if ($null -eq $p) { exit 1 }; $p.CommandLine | ConvertTo-Json -Compress';
      const command = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return commands[role].test(JSON.parse(command));
    }
    if (process.platform !== 'darwin') return false;
    const ps = (flags: string) =>
      execFileSync('/bin/ps', [flags, '-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        timeout: 1000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    const command = ps('ww');
    if (!commands[role].test(command)) return false;
    // Next.js rewrites the process title, which can hide its environment from macOS ps.
    if (role === 'next') {
      const files = execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-Fn'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).split('\n');
      return files.includes('n' + realpathSync(join(home, 'insight.db'))) && files.includes('n127.0.0.1:' + port);
    }
    const withEnv = ps('eww');
    return keys.every(key => (' ' + withEnv + ' ').includes(' ' + key + ' '));
  } catch {
    return false;
  }
}

export function recordedInsights(home = process.env.CONTEXT_INSIGHT_HOME) {
  if (!home) return [];
  const directory = join(home, 'instances');
  let names: string[] = [];
  try {
    names = readdirSync(directory).filter(name => /^\d+\.json$/.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const records = names.map(name => readRecord(home, join(directory, name), Number.parseInt(name, 10)));
  records.push(readRecord(home, join(home, 'insight.pid')));
  return records.filter(record => record !== undefined);
}

function readRecord(home: string, file: string, expectedPort?: number) {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const fail = (detail: string) => new ServiceStartupError('launch-error', `${file} · ${detail}`);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw fail('Invalid JSON');
  }
  const { port, launcher, next, agents = [] } = data ?? {};
  const valid = (pid: number) => Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (expectedPort !== undefined && (port !== expectedPort || data.product !== 'context-insight')) ||
    !valid(launcher) ||
    (next !== undefined && !valid(next)) ||
    !Array.isArray(agents) ||
    !agents.every(valid)
  ) {
    throw fail('Invalid Insight port or PID');
  }
  const members: [number, Role][] = [[launcher, 'launcher']];
  if (next) members.push([next, 'next']);
  for (const pid of agents) members.push([pid, 'agent']);
  const verify = (pid: number, role: Role) => matches(pid, role, home, port);
  return {
    port: Number(port),
    launcher: Number(launcher),
    async verifyIdentity(url: string) {
      if (expectedPort === undefined) return;
      const response = await fetch(url + '/api/instance/identity', {
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
      });
      const identity = (await response.json()) as { product?: string; home?: string; pid?: number };
      if (
        !response.ok ||
        identity?.product !== 'context-insight' ||
        identity.pid !== next ||
        identity.home !== realpathSync(home)
      )
        throw fail('Insight identity mismatch');
    },
    async cleanup() {
      for (const [pid, role] of members) {
        if (alive(pid) && !verify(pid, role) && alive(pid)) throw fail(`Unverified ${role} PID ${pid}`);
      }
      if (readFileSync(file, 'utf8') !== raw) throw fail('Instance changed');
      await Promise.all(members.map(([pid, role]) => terminate(pid, () => verify(pid, role))));
      try {
        if (readFileSync(file, 'utf8') !== raw) throw fail('Instance changed');
        unlinkSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
  };
}
