import { createHash, createHmac, X509Certificate } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import type { AgentIdentity, CollaborationPeer } from '../shared/collaboration';

const PIN = /^[a-f0-9]{64}$/;
const ROUTE = '/v2/collaboration/tasks';
const INBOX = '/v2/collaboration/inbox';
export const TASK_ID = /^collab_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
type IdentityCard = Awaited<ReturnType<typeof readIdentity>>;

async function readPrivate(home: string, name: string): Promise<Buffer> {
  const file = path.join(home, name);
  const info = await lstat(file);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 16384 ||
    (await realpath(file)) !== file ||
    (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
  )
    throw Error('Check collaboration identity file permissions.');
  return readFile(file);
}

async function readIdentity(home: string, pin?: string) {
  const file = pin ? 'contacts/' + pin + '.json' : 'identity.json';
  const { principalId, agentId, projectId, endpoint, certificate, authority } = JSON.parse(
    (await readPrivate(home, file)).toString('utf8'),
  );
  const ids = [principalId, agentId, projectId];
  if (
    ids.some(id => typeof id !== 'string' || !/^[\w-][\w.-]{0,63}$/.test(id)) ||
    typeof endpoint !== 'string' ||
    typeof certificate !== 'string' ||
    typeof authority !== 'string' ||
    ((pin || endpoint) && (!/^https:\/\/[a-zA-Z0-9.[\]:-]+$/.test(endpoint) || !new URL(endpoint).hostname))
  )
    throw Error('Invalid collaboration identity.');
  const cert = new X509Certificate(certificate);
  const issuer = new X509Certificate(authority);
  const fingerprint = createHash('sha256')
    .update([...ids, endpoint, certificate, authority].join('\n'))
    .digest('hex');
  if ((pin && pin !== fingerprint) || cert.toString().trim() !== certificate.trim())
    throw Error('Collaboration identity changed. Pair again.');
  const identity: AgentIdentity = { principalId, agentId, projectId, fingerprint };
  return { identity, endpoint: endpoint as string, cert, issuer };
}

export class PeerDirectory {
  constructor(
    private readonly workspace: string,
    private readonly home = process.env.AXCOR_COLLABORATION_HOME,
  ) {}

  get configured() {
    return this.home !== undefined;
  }

  private async directory() {
    if (!this.home || !path.isAbsolute(this.home)) throw Error('Set an absolute collaboration identity directory.');
    const home = await realpath(this.home);
    const relative = path.relative(await realpath(this.workspace), home);
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
      throw Error('Keep the collaboration identity outside the workspace.');
    if (process.platform !== 'win32' && (await lstat(home)).mode & 0o077)
      throw Error('Keep the collaboration identity directory private.');
    return home;
  }

  async localId() {
    if (this.configured) return (await readIdentity(await this.directory())).identity.fingerprint;
  }

  async list(): Promise<CollaborationPeer[]> {
    if (!this.configured) return [];
    const home = await this.directory();
    const entries = await readdir(path.join(home, 'contacts'));
    const pins = entries.filter(file => file.endsWith('.json')).map(file => file.slice(0, -5));
    return Promise.all(pins.sort().map(async pin => (await this.resolve(pin)).peer));
  }

  private async resolve(pin: string) {
    if (typeof pin !== 'string' || !PIN.test(pin)) throw Error('Invalid collaboration contact.');
    const home = await this.directory();
    const local = await readIdentity(home);
    const remote = await readIdentity(home, pin);
    if (local.cert.fingerprint256 === remote.cert.fingerprint256) throw Error('Select a different identity.');
    const peer: CollaborationPeer = {
      requester: local.identity,
      collaborator: remote.identity,
      endpoint: remote.endpoint,
    };
    return { home, peer, local, remote };
  }

  private async signer(home: string) {
    const approval = await readPrivate(home, 'approval.key');
    if (approval.length !== 32) throw Error('Invalid collaboration approval key.');
    return (body: string) =>
      createHmac('sha256', approval)
        .update(JSON.stringify([this.workspace, body]))
        .digest('hex');
  }

  async localApproval() {
    return { receipt: await this.signer(await this.directory()) };
  }

  async connect(pin: string) {
    const { home, peer, local, remote } = await this.resolve(pin);
    const send = await transport(home, local, remote);
    return {
      peer,
      receipt: await this.signer(home),
      exchange: (method: 'POST' | 'GET' | 'DELETE' | 'ANSWER', taskId: string, body?: string) => {
        if (!TASK_ID.test(taskId)) throw Error('Invalid collaboration task ID.');
        const route = method === 'POST' ? ROUTE : ROUTE + '/' + taskId + (method === 'ANSWER' ? '/answers' : '');
        return send(method === 'ANSWER' ? 'POST' : method, route, body);
      },
    };
  }

  async receiver() {
    if (!this.configured) return;
    const home = await this.directory();
    const local = await readIdentity(home);
    if (!local.endpoint) return;
    // Receiver operations never use an outbound contact or an address provided by the renderer.
    const send = await transport(home, local, local);
    return {
      identity: local.identity,
      read: () => send('GET', INBOX),
      decide: (id: string, body: string) => {
        if (!TASK_ID.test(id)) throw Error('Invalid collaboration task ID.');
        return send('POST', INBOX + '/' + id + '/answers', body);
      },
    };
  }
}

async function transport(home: string, local: IdentityCard, remote: IdentityCard) {
  const key = await readPrivate(home, 'identity.key');
  return (method: 'GET' | 'POST' | 'DELETE', route: string, body?: string) => {
    // Up to 64 inbox items, each with three 240-code-point locators.
    const limit = route === INBOX ? 512 * 1024 : 256 * 1024;
    return new Promise<{ code: number; body: string }>((resolve, reject) => {
      const signal = AbortSignal.timeout(8000);
      const req = request(
        remote.endpoint + route,
        {
          method,
          signal,
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          cert: local.cert.toString(),
          key,
          ca: remote.issuer.toString(),
          checkServerIdentity(host, cert) {
            if (cert.fingerprint256 !== remote.cert.fingerprint256) return Error('Peer certificate changed.');
            return checkServerIdentity(host, cert);
          },
          headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
        },
        res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) res.destroy(Error('Collaboration response is too large.'));
            else chunks.push(chunk);
          });
          res.on('error', () => reject(Error('Incomplete collaboration response.')));
          res.on('end', () => resolve({ code: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        },
      );
      req.on('error', () =>
        reject(
          Error(
            signal.aborted
              ? 'Collaboration timed out.'
              : 'Cannot establish a trusted connection. Check the agent address, certificates and project grants.',
          ),
        ),
      );
      req.end(body);
    });
  };
}
