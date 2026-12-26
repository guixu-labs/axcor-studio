import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:net';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { temporaryWorkspace } from './collaboration-fixtures';

export function identity(home: string, ...args: string[]): string {
  return execFileSync('python3', ['-IB', 'remote/collaboration_identity.py', '--home', home, ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
}

export async function listen(server: Server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing TCP port');
  return address.port;
}

export async function pairedAgents() {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'axcor-identity-'));
  const workspace = await temporaryWorkspace();
  const alice = path.join(root, 'alice');
  const bob = path.join(root, 'bob');
  const socket = createServer();
  const port = await listen(socket);
  socket.close();
  const endpoint = 'https://127.0.0.1:' + port;
  const aliceId = identity(alice, 'init', '--user', 'alice', '--agent', 'author', '--project', 'orders');
  const bobId = identity(
    bob,
    'init',
    '--user',
    'bob',
    '--agent',
    'reviewer',
    '--project',
    'checkout',
    '--endpoint',
    endpoint,
  );
  identity(alice, 'connect', bob + '/identity.json', '--pin', bobId);
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId);
  return {
    root,
    workspace,
    alice,
    aliceId,
    bob,
    bobId,
    port,
    endpoint,
    directory: new PeerDirectory(workspace, alice),
    async cleanup() {
      await rm(root, { recursive: true, force: true });
      await rm(workspace, { recursive: true, force: true });
    },
  };
}
