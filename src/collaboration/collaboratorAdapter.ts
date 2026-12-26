import type {
  CollaboratorAgentConfig,
  CollaboratorRequest,
  CollaboratorResponse,
  CollaborationConclusion,
  EvidenceRef,
} from '../shared/collaboration';

export interface CollaboratorAdapter {
  send(request: CollaboratorRequest, signal?: AbortSignal): Promise<CollaboratorResponse>;
}

export function collaboratorEndpoint(base: string): string {
  const url = new URL(base);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('Use HTTPS or a local HTTP collaborator endpoint.');
  if (url.username || url.password || /[?#]/.test(url.href))
    throw new Error('Collaborator endpoint must not include credentials, query or fragment.');
  return url.href.replace(/\/$/, '');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isConclusion(value: unknown): value is CollaborationConclusion {
  if (!isObject(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.type === 'string' &&
    ['fact', 'inference', 'recommendation', 'conflict', 'pending_human', 'blocked'].includes(value.type) &&
    typeof value.statement === 'string' &&
    typeof value.sourceAgent === 'string' &&
    Array.isArray(value.evidenceIds) &&
    value.evidenceIds.every(item => typeof item === 'string') &&
    typeof value.createdAt === 'string'
  );
}

function isEvidence(value: unknown): value is EvidenceRef {
  if (!isObject(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.sourceKind === 'string' &&
    ['file', 'commit', 'workflow_version', 'run', 'test', 'issue', 'review', 'adr', 'snapshot'].includes(
      value.sourceKind,
    ) &&
    typeof value.sourceId === 'string' &&
    typeof value.summary === 'string' &&
    (value.locator === undefined || typeof value.locator === 'string') &&
    (value.versionRef === undefined || typeof value.versionRef === 'string') &&
    (value.projectId === undefined || typeof value.projectId === 'string') &&
    typeof value.dataClass === 'string' &&
    typeof value.capturedAt === 'string'
  );
}

export class HttpCollaboratorAdapter implements CollaboratorAdapter {
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: CollaboratorAgentConfig) {
    this.endpoint = collaboratorEndpoint(config.endpoint) + '/v1/collaboration/tasks';
    this.timeoutMs = Math.max(1000, Math.min(config.timeoutMs ?? 30_000, 5 * 60_000));
  }

  async send(request: CollaboratorRequest, signal?: AbortSignal): Promise<CollaboratorResponse> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: combined,
      });
    } catch (error) {
      if (combined.aborted) throw new Error('Collaborator request timed out.');
      throw new Error('Collaborator request failed: ' + (error instanceof Error ? error.message : String(error)));
    }
    const body = await response.text();
    if (body.length > 4 * 1024 * 1024) throw new Error('Collaborator response is too large.');
    let payload: unknown;
    try {
      payload = JSON.parse(body) as unknown;
    } catch {
      throw new Error('Collaborator response is not valid JSON.');
    }
    if (!response.ok) {
      const detail = isObject(payload) && typeof payload.error === 'string' ? payload.error : response.statusText;
      throw new Error('Collaborator returned HTTP ' + response.status + ': ' + detail);
    }
    return parseResult(payload, request.protocolVersion, this.config.id);
  }
}

export function parseResult(payload: unknown, version: number, agentId: string): CollaboratorResponse {
  if (!isObject(payload) || payload.protocolVersion !== version) {
    throw new Error('Collaborator returned an unsupported protocol version.');
  }
  if (
    typeof payload.status !== 'string' ||
    !['completed', 'waiting_human', 'blocked', 'failed'].includes(payload.status)
  ) {
    throw new Error('Collaborator returned an invalid task status.');
  }
  if (
    !Array.isArray(payload.conclusions) ||
    !payload.conclusions.every(isConclusion) ||
    !Array.isArray(payload.evidence) ||
    !payload.evidence.every(isEvidence)
  ) {
    throw new Error('Collaborator response is missing conclusions or evidence.');
  }
  const evidenceIds = new Set(payload.evidence.map(item => item.id));
  if (
    evidenceIds.size !== payload.evidence.length ||
    new Set(payload.conclusions.map(item => item.id)).size !== payload.conclusions.length ||
    payload.conclusions.some(
      item =>
        item.sourceAgent !== agentId ||
        (item.type === 'fact' && !item.evidenceIds.length) ||
        item.evidenceIds.some((id: string) => !evidenceIds.has(id)),
    )
  ) {
    throw new Error('Collaborator identity or evidence references do not match the task.');
  }
  return {
    protocolVersion: version,
    status: payload.status as CollaboratorResponse['status'],
    conclusions: payload.conclusions as CollaboratorResponse['conclusions'],
    evidence: payload.evidence as CollaboratorResponse['evidence'],
    error: typeof payload.error === 'string' ? payload.error : undefined,
  };
}
