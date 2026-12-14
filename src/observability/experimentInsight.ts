import { createHash } from 'node:crypto';
import type { InsightImportResult } from '../shared/executionBackendIpc';
import type {
  ExperimentInsightOpenResult,
  ExperimentInsightStatus,
  SharedExperimentInsight,
} from '../shared/sharedExperiment';

const explicitAuthDenial = /authentication failed|access denied|permission denied|could not read username/i;
const httpAuthDenial = /returned error: (401|403)\b/i;

const configTimeout = 5_000;
const lakeReadTimeout = 65_000;
const lakeTransferTimeout = 180_000;
type LakeStatus = Exclude<ExperimentInsightStatus, 'not-uploaded'>;

class LakeApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: unknown,
  ) {
    super(`Insight Lake request failed (HTTP ${status}).`);
  }
}

async function insightRequest<T>(
  url: string,
  path: string,
  timeout: number,
  signal: AbortSignal,
  body?: object,
): Promise<T> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const response = await fetch(new URL(path, url), {
    redirect: 'error',
    signal: requestSignal,
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const result = await response.json().catch(() => undefined);
  requestSignal.throwIfAborted();
  if (!response.ok) throw new LakeApiError(response.status, result?.code);
  if (!result || typeof result !== 'object') throw new Error('Invalid response from Insight.');
  return result as T;
}

async function readLakeConfig(url: string, signal: AbortSignal) {
  const result = await insightRequest<{ configured?: boolean; address?: string; branch?: string }>(
    url,
    '/api/settings/lake-config',
    configTimeout,
    signal,
  );
  if (!result.configured || typeof result.address !== 'string' || !result.address.trim()) return;
  const address = result.address.trim();
  let canonical = address.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(address)) {
    const remote = new URL(address);
    if (remote.hostname === 'ai.gitcode.com') remote.hostname = 'gitcode.com';
    remote.username = '';
    remote.password = '';
    remote.search = '';
    remote.hash = '';
    canonical = remote.toString().replace(/\/+$/, '');
  }
  const identity = createHash('sha256')
    .update(JSON.stringify([canonical, result.branch?.trim() || 'main']))
    .digest('hex');
  return { address, identity };
}

function lakeRequest<T>(url: string, timeout: number, signal: AbortSignal, body: object): Promise<T> {
  return insightRequest(url, '/api/ingest/lake', timeout, signal, body);
}

function errorStatus(error: unknown): 'unauthorized' | 'unavailable' {
  return error instanceof LakeApiError && ['auth-failed', 'forbidden', 'no-credentials'].includes(String(error.code))
    ? 'unauthorized'
    : 'unavailable';
}

export async function uploadExperimentInsight(
  url: string,
  experimentId: string,
  author: string,
  importTranscript: () => Promise<InsightImportResult>,
  signal: AbortSignal,
  verifyProject?: () => Promise<void>,
): Promise<SharedExperimentInsight> {
  const submitter = author.trim();
  if (!submitter || submitter.length > 100 || /[\r\n\0]/.test(submitter)) {
    throw new Error('Enter a submitter name of up to 100 characters.');
  }
  const config = await readLakeConfig(url, signal);
  if (!config) throw new Error('Configure the Context repository in Insight settings first.');
  const imported = await importTranscript();
  if (!imported.ok || !imported.sessionId || !/^[a-zA-Z0-9_-]+$/.test(imported.framework ?? '')) {
    throw new Error('Insight could not read a complete session transcript. Check the source recording and retry.');
  }
  const current = await readLakeConfig(url, signal);
  if (config.identity !== current?.identity) throw new Error('The Insight Lake configuration changed. Retry upload.');
  await verifyProject?.();
  signal.throwIfAborted();
  let result: { sid?: string; folder?: string };
  try {
    result = await lakeRequest(url, lakeTransferTimeout, signal, {
      action: 'upload',
      taskId: imported.sessionId,
      framework: imported.framework,
      description: '提交人: ' + submitter + '\n内容描述: Axcor experiment ' + experimentId,
      withNative: false,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (errorStatus(error) === 'unauthorized')
      throw new Error('Insight has no write access to this Context repository.');
    if (error instanceof LakeApiError && error.status === 422) {
      throw new Error('Insight blocked this upload under its governance rules. Review the session in Insight.');
    }
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error('Insight upload response timed out. Retry this experiment to confirm the transfer.');
    }
    throw error;
  }
  const folder = typeof result.folder === 'string' ? result.folder.replace(/\/+$/, '').split('/').at(-1) : undefined;
  const sid = imported.sessionId;
  if (result.sid !== sid || (folder !== sid && folder !== sid + '.native')) {
    throw new Error('Insight did not confirm the uploaded recording.');
  }
  if ((await readLakeConfig(url, signal))?.identity !== config.identity) {
    throw new Error('The Insight Lake configuration changed during upload. Check the configuration and retry.');
  }
  return { schemaVersion: 1, lakeIdentity: config.identity, sid, recording: folder === sid ? 'capture' : 'native' };
}

export async function getExperimentInsightStatus(
  url: string,
  reference: SharedExperimentInsight,
  signal: AbortSignal,
): Promise<LakeStatus> {
  try {
    const config = await readLakeConfig(url, signal);
    if (!config) return 'unconfigured';
    if (config.identity !== reference.lakeIdentity) return 'different-lake';
    // Insight may use a warm local mirror after a failed fetch. Probe with current saved credentials first.
    const probe = await lakeRequest<{ success?: boolean; message?: string }>(url, lakeReadTimeout, signal, {
      action: 'test',
      config: { address: config.address },
    });
    if (probe.success !== true) {
      const message = probe.message ?? '';
      return explicitAuthDenial.test(message) || httpAuthDenial.test(message) ? 'unauthorized' : 'unavailable';
    }
    const result = await lakeRequest<{ sessions?: Array<{ sid?: string; recording?: string }> }>(
      url,
      lakeReadTimeout,
      signal,
      { action: 'list' },
    );
    if (!Array.isArray(result.sessions)) return 'unavailable';
    if ((await readLakeConfig(url, signal))?.identity !== config.identity) return 'different-lake';
    return result.sessions.some(item => item?.sid === reference.sid && item.recording === reference.recording)
      ? 'available'
      : 'missing';
  } catch (error) {
    signal.throwIfAborted();
    return errorStatus(error);
  }
}

export async function openExperimentInsight(
  url: string,
  reference: SharedExperimentInsight,
  signal: AbortSignal,
): Promise<{ status: LakeStatus; path?: string }> {
  const status = await getExperimentInsightStatus(url, reference, signal);
  if (status !== 'available') return { status };
  try {
    const result = await lakeRequest<{ insightUrl?: string; result?: { query?: string } }>(
      url,
      lakeTransferTimeout,
      signal,
      {
        action: 'import',
        sid: reference.sid,
        recording: reference.recording,
      },
    );
    const sessionPath = '/run/solo:' + encodeURIComponent(reference.sid);
    if (
      !result.result?.query ||
      typeof result.insightUrl !== 'string' ||
      !result.insightUrl.startsWith(sessionPath + '?framework=') ||
      !/^[a-zA-Z0-9_-]+$/.test(result.insightUrl.slice((sessionPath + '?framework=').length))
    )
      return { status: 'unavailable' };
    if ((await readLakeConfig(url, signal))?.identity !== reference.lakeIdentity) return { status: 'different-lake' };
    return { status, path: result.insightUrl };
  } catch (error) {
    signal.throwIfAborted();
    return { status: errorStatus(error) };
  }
}

// The session reference points to a solo recording. Only the run endpoint can authorize a scorecard.
export async function openExperimentScore(
  url: string,
  report: { runId: string; runCreatedAt: string },
  workspace: AbortSignal,
): Promise<ExperimentInsightOpenResult> {
  const { runId, runCreatedAt } = report;
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) return { status: 'unavailable' };
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(lakeReadTimeout)]);
  try {
    const response = await fetch(new URL('/api/observe/run/' + runId, url), { redirect: 'error', signal });
    if (response.status === 401 || response.status === 403) return { status: 'unauthorized' };
    const detail = await response.json();
    signal.throwIfAborted();
    if (response.status === 404 && detail?.reason === 'run-not-found') return { status: 'not-uploaded' };
    if (
      !response.ok ||
      detail?.run?.kind !== 'run' ||
      detail.run.runId !== runId ||
      detail.viewModel?.runId !== runId ||
      Date.parse(detail.run.startedAt) !== Date.parse(runCreatedAt)
    )
      return { status: 'unavailable' };
    return { status: 'available', path: '/run/' + runId + '?tab=score' };
  } catch {
    workspace.throwIfAborted();
    return { status: 'unavailable' };
  }
}
