import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { alive, terminate } from '../serviceProcess';
import { ServiceStartupError } from '../serviceStartupError';

type Role = 'launcher' | 'next' | 'agent';
const commands = {
  launcher: /(?:^|\/)context-insight(?:\.mjs)?(?:\s|$)/,
  next: /(?:^|[ /])next(?:-server| start)(?:\s|$)/,
  agent: /(?:^|\/)server\.py(?:\s|$)/,
};

function matches(pid: number, role: Role, home: string, port: number): boolean {
  try {
    const keys = [`CONTEXT_INSIGHT_HOME=${home}`, `CONTEXT_INSIGHT_PORT=${port}`];
    if (process.platform === 'linux') {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
      return commands[role].test(cmd) && keys.every(key => env.includes(key));
    }
    if (process.platform !== 'darwin') return false;
    const ps = (flags: string) =>
      execFileSync('/bin/ps', [flags, '-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        timeout: 1000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    const command = ps('ww');
    const withEnv = ps('eww');
    return commands[role].test(command) && keys.every(key => (' ' + withEnv + ' ').includes(' ' + key + ' '));
  } catch {
    return false;
  }
}

export function recordedInsight(home = process.env.CONTEXT_INSIGHT_HOME) {
  if (!home) return;
  const file = join(home, 'insight.pid');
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
