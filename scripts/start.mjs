import { spawn } from 'node:child_process';
import console from 'node:console';
import { constants, existsSync } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

function reservePort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, '.runtime');
const env = { ...process.env };

// Only a completed preparation opts this checkout into the isolated runtime.
if (existsSync(path.join(runtime, 'ready'))) {
  const insightBin = path.join(runtime, 'insight', 'bin');
  const controllerBin = path.join(runtime, 'controller', 'bin');
  await access(path.join(insightBin, 'context-insight'), constants.X_OK);
  await access(path.join(controllerBin, 'workflow-controller'), constants.X_OK);

  const home = path.join(runtime, 'home');
  const userData = path.join(runtime, 'studio');
  delete env.INSIGHT_DIST_DIR;
  await Promise.all([mkdir(home, { recursive: true }), mkdir(userData, { recursive: true })]);
  const servers = [];
  try {
    for (let index = 0; index < 3; index++) servers.push(await reservePort());
    const [controller, insight, hook] = servers.map(server => String(server.address().port));
    Object.assign(env, {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      XDG_STATE_HOME: path.join(home, '.local', 'state'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      CONTEXT_INSIGHT_HOME: path.join(home, '.context-insight'),
      CONTEXT_PROXY_DIR: path.join(home, '.context-insight', 'proxy'),
      AXCOR_STUDIO_USER_DATA: userData,
      AXCOR_STUDIO_GIT_HOME: homedir(),
      AXCOR_STUDIO_GIT_XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      AXCOR_STUDIO_CONTROLLER_PORT: controller,
      AXCOR_STUDIO_CONTROLLER_HOOK_PORT: hook,
      AXCOR_STUDIO_INSIGHT_PORT: insight,
      PATH: [insightBin, controllerBin, process.env.PATH].filter(Boolean).join(path.delimiter),
    });
  } finally {
    for (const server of servers) server.close();
  }
}

const forge = fileURLToPath(import.meta.resolve('@electron-forge/cli/dist/electron-forge.js'));
const child = spawn(process.execPath, [forge, 'start', ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('error', error => {
  console.error(error);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
