import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

export async function startProjectAgent(root: string, files: string[], config: Record<string, string> = {}) {
  const child = spawn('python3', ['-IB', 'remote/collaboration_agent.py'], {
    env: {
      PATH: process.env.PATH,
      COLLABORATOR_AGENT_PORT: '0',
      COLLABORATOR_AGENT_ID: 'project-b',
      COLLABORATOR_ALLOWED_REQUESTER: 'requester-agent',
      COLLABORATOR_PROJECT_ID: 'checkout',
      COLLABORATOR_PROJECT_ROOT: root,
      COLLABORATOR_FILES: JSON.stringify(files),
      COLLABORATOR_ALLOW_READ: '1',
      ...config,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const output = createInterface({ input: child.stdout });
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'exit');
    child.kill();
    await closed;
  };
  // Cold Python startup on hosted macOS can exceed 7s. Keep the wait inside Playwright's 30s test limit.
  const startupTimeoutMs = 15_000;
  const startup = AbortSignal.timeout(startupTimeoutMs);
  try {
    const [line] = await Promise.race([
      once(output, 'line', { signal: startup }),
      once(output, 'close').then(() => ['']),
    ]);
    const match = /^Listening on (\d+)$/.exec(line);
    if (!match) throw Error('Project agent failed to start');
    return { endpoint: 'http://127.0.0.1:' + match[1], close };
  } catch (error) {
    await close();
    if (startup.aborted && error instanceof Error && error.cause === startup.reason)
      throw new Error(`Project agent did not announce its listening port within ${startupTimeoutMs} ms`, {
        cause: error,
      });
    throw error;
  } finally {
    output.close();
  }
}
