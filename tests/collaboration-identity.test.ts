import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { readFile, writeFile, stat, chmod } from 'node:fs/promises';
import { createServer } from 'node:https';
import test from 'node:test';
import { PeerDirectory } from '../src/collaboration/peerDirectory';
import { identity, listen, pairedAgents } from './collaboration-identity-fixture';

const unix = { skip: process.platform === 'win32' };

test('pairing pins user, agent, project, origin and certificate with separate inbound grants', unix, async t => {
  const { directory, cleanup, root, alice, aliceId, bob, bobId, endpoint } = await pairedAgents();
  t.after(cleanup);
  const peers = await directory.list();
  assert.deepEqual(peers, [
    {
      requester: { principalId: 'alice', agentId: 'author', projectId: 'orders', fingerprint: aliceId },
      collaborator: { principalId: 'bob', agentId: 'reviewer', projectId: 'checkout', fingerprint: bobId },
      endpoint,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(peers), /PRIVATE|CERTIFICATE|\.key|axcor-identity/);
  assert.equal((await stat(alice + '/identity.key')).mode & 0o077, 0);
  const local = JSON.parse(await readFile(alice + '/identity.json', 'utf8'));
  const leaf = new X509Certificate(local.certificate);
  const issuer = new X509Certificate(local.authority);
  assert.equal(leaf.ca, false);
  assert.equal(issuer.ca, true);
  assert.equal(leaf.verify(issuer.publicKey), true);
  assert.doesNotMatch(JSON.stringify(local), /PRIVATE KEY/);
  assert.equal(identity(alice, 'show'), aliceId);
  await assert.rejects(new PeerDirectory(root, alice).list(), /outside/);
  await assert.rejects(directory.connect('../escape'), /Invalid/);
  assert.throws(() => identity(alice, 'connect', bob + '/identity.json', '--pin', aliceId), /fingerprint/);
  const grant = bob + '/grants/' + aliceId + '.json';
  assert.equal(JSON.parse(await readFile(grant, 'utf8')).allowRead, false);
  identity(bob, 'allow', alice + '/identity.json', '--pin', aliceId, '--read');
  assert.equal(JSON.parse(await readFile(grant, 'utf8')).allowRead, true);
  identity(bob, 'revoke', '--pin', aliceId);
  await assert.rejects(stat(grant), /ENOENT/);
  assert.deepEqual(await directory.list(), peers);
  await chmod(alice + '/identity.key', 0o644);
  await assert.rejects(directory.connect(bobId), /permissions/);
  const contact = alice + '/contacts/' + bobId + '.json';
  const card = JSON.parse(await readFile(contact, 'utf8'));
  await writeFile(contact, JSON.stringify({ ...card, endpoint: 'https://other.invalid' }));
  await assert.rejects(directory.list(), /identity changed/);
  identity(alice, 'forget', '--pin', bobId);
  assert.deepEqual(await directory.list(), []);
});

test('mTLS requires the pinned peer, sends the client certificate and never follows redirects', unix, async t => {
  const { directory, cleanup, alice, bob, bobId, root, port } = await pairedAgents();
  t.after(cleanup);
  const connection = await directory.connect(bobId);
  const id = 'collab_11111111-1111-4111-8111-111111111111';
  const seen: string[] = [];
  const listenAs = async (home: string) => {
    const server = createServer(
      {
        cert: await readFile(home + '/identity.pem'),
        key: await readFile(home + '/identity.key'),
        ca: JSON.parse(await readFile(alice + '/identity.json', 'utf8')).authority,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (request, response) => {
        seen.push(request.method + ' ' + request.url);
        response.writeHead(307, { location: '/redirected' }).end();
      },
    );
    await listen(server, port);
    t.after(() => {
      server.close();
    });
    return server;
  };
  const real = await listenAs(bob);
  assert.equal((await connection.exchange('POST', id, '{}')).code, 307);
  assert.deepEqual(seen, ['POST /v2/collaboration/tasks']);
  await new Promise<void>(resolve => real.close(() => resolve()));
  identity(
    root + '/other',
    'init',
    '--user',
    'bob',
    '--agent',
    'reviewer',
    '--project',
    'checkout',
    '--endpoint',
    'https://127.0.0.1:' + port,
  );
  await listenAs(root + '/other');
  await assert.rejects(connection.exchange('GET', id), /trusted connection/);
  assert.equal(seen.length, 1);
  assert.notEqual(connection.receipt('approved'), connection.receipt('changed'));
});
