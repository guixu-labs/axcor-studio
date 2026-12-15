import { Writable } from 'node:stream';
import { createWriteStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { openPromise } from 'yauzl';
import { localControllerUrl } from '../localRuntime';
import { backendRequest, getWorkflowRunDetails } from '../executionBackend/http';
import type { WorkflowProgress } from '../shared/executionBackendIpc';

interface Member {
  id: string;
  kind: string;
  startedAt?: string;
  sessionId?: string | null;
  data?: { members?: Member[]; exportDataComplete?: boolean };
}
interface MemberRef {
  session?: { taskId: string; turns: number } | null;
  memberId: string;
  kind: string;
  sessionId: string | null;
}
interface Detail {
  run: { kind: string; runId: string; import?: { sourceDir: string } };
  viewModel: {
    runId: string;
    nodes: {
      pendingMembers: MemberRef[];
      attempts: { executeMember: MemberRef; verifyMember: MemberRef | null }[];
    }[];
  };
}
interface Job {
  jobId: string;
  runId: string;
  dirPath: string;
  step: string;
  total: number;
  imported: number;
  existing: number;
  failed: number;
  missingFile: number;
  error?: string;
}
const mismatch = '工作流运行或成员清单不匹配，已阻止打开 Insight。';

function sessions(member: Member): Member[] {
  if (member.kind === 'session') return [member];
  return (member.data?.members ?? []).flatMap(sessions);
}

async function unpack(url: string, dir: string, signal: AbortSignal, transcripts: Set<string>): Promise<Member> {
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('下载运行包失败 HTTP ' + response.status);
  const file = path.join(dir, 'bundle.zip');
  await response.body.pipeTo(Writable.toWeb(createWriteStream(file)), { signal });
  const zip = await openPromise(file, { strictFileNames: true });
  try {
    // yauzl rejects absolute paths and traversal. Materialize only regular files, never links.
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      const name = entry.fileName;
      if (name !== 'workflow.json' && name !== 'workflow.schema.json' && !name.startsWith('sessions/')) continue;
      if (name.endsWith('/')) continue;
      const payload = /^sessions\/([^/]+)\/([^/]+)\.jsonl(?:\.gz|\.7z)?$/.exec(name);
      if (payload && entry.uncompressedSize && (payload[1] === payload[2] || payload[1] === payload[2] + '.native'))
        transcripts.add(payload[2]);
      const dest = path.join(dir, name);
      await mkdir(path.dirname(dest), { recursive: true });
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(dest, { flags: 'wx' }), { signal });
    }
  } finally {
    zip.close();
  }
  return JSON.parse(await readFile(path.join(dir, 'workflow.json'), 'utf8'));
}

async function insight<T>(url: string, signal: AbortSignal, dirPath?: string): Promise<T> {
  signal.throwIfAborted();
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    ...(dirPath
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dirPath }) }
      : {}),
  });
  const body = await response.json();
  if (response.status === 404 && body.reason === 'job-not-found')
    throw new Error('Insight 导入任务已失效，请再次点击「工作流评测」重试。');
  if (!response.ok) throw new Error(body.error || 'Insight HTTP ' + response.status);
  return body;
}

// Graph exports pending nodes and attempts that never created a session as synthetic members.
// Keep them in the identity check, but only real sessions can supply transcripts.
function requiresTranscript(id: string, sessionId: string | null | undefined) {
  return sessionId !== null || !/^m[a-f0-9]{24}$/.test(id);
}

function sessionRefs(detail: Detail) {
  return detail.viewModel.nodes
    .flatMap(node => [
      ...node.pendingMembers,
      ...node.attempts.flatMap(a => (a.verifyMember ? [a.executeMember, a.verifyMember] : [a.executeMember])),
    ])
    .filter(ref => ref.kind === 'session');
}

type Imported = Awaited<ReturnType<typeof importWorkflow>>;

export async function stillImported(value: Imported, url: string, workspace: AbortSignal) {
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(15000)]);
  const response = await fetch(url + '/api/observe/run/' + encodeURIComponent(value.runId), {
    signal,
    redirect: 'error',
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error('核对 Insight 导入失败 HTTP ' + response.status);
  const detail = (await response.json()) as Detail;
  signal.throwIfAborted();
  const refs = sessionRefs(detail).filter(r => requiresTranscript(r.memberId, r.sessionId));
  return (
    detail.run.runId === value.runId &&
    detail.run.kind === 'run' &&
    detail.run.import?.sourceDir === value.sourceDir &&
    detail.viewModel.runId === value.runId &&
    refs.length === value.members.length &&
    value.members.every(m =>
      refs.some(
        r =>
          r.memberId === m.memberId &&
          r.sessionId === m.sessionId &&
          r.session?.taskId === m.sessionId &&
          r.session.turns > 0,
      ),
    )
  );
}

interface Bundle {
  dir: string;
  manifest: Member;
  transcripts: string[];
}
export interface RemoteWorkflowTransfer {
  prepare(download: string): Promise<Bundle>;
  release(dir: string): Promise<void>;
}

async function prepareLocal(download: string, signal: AbortSignal): Promise<Bundle> {
  const dir = await mkdtemp(path.join(tmpdir(), 'axcor-workflow-'));
  try {
    const transcripts = new Set<string>();
    const manifest = await unpack(localControllerUrl + download, dir, signal, transcripts);
    return { dir, manifest, transcripts: [...transcripts] };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function importWorkflow(
  runId: string,
  createdAt: string,
  insightUrl: string,
  workspace: AbortSignal,
  progress: (value: WorkflowProgress) => void,
  remote?: RemoteWorkflowTransfer,
) {
  const signal = AbortSignal.any([workspace, AbortSignal.timeout(300000)]);
  const { run, sessions: roster } = await getWorkflowRunDetails(runId);
  if (
    run.run_id !== runId ||
    run.created_at !== createdAt ||
    run.kind !== 'workflow' ||
    run.format !== 'graph-yaml@1' ||
    !['completed', 'failed', 'stopped'].includes(run.status)
  )
    throw new Error(mismatch);
  const id = encodeURIComponent(runId);
  const endpoint = '/api/v1/runs/' + id + '/export';
  signal.throwIfAborted();
  const task = await backendRequest<{ task_id: string }>('POST', endpoint);
  if (!task.task_id) throw new Error('Controller 未返回导出任务 ID');
  const taskPath = endpoint + '/' + encodeURIComponent(task.task_id);
  for (;;) {
    signal.throwIfAborted();
    const state = await backendRequest<{ status: string; total: number; done: number; error?: string }>(
      'GET',
      taskPath,
    );
    if (state.status === 'done') break;
    if (state.status !== 'running') throw new Error('Controller 导出失败 · ' + (state.error || state.status));
    progress({ stage: 'export', done: state.done, total: state.total });
    await delay(400, undefined, { signal });
  }
  progress({ stage: 'transfer' });
  signal.throwIfAborted();
  const download = taskPath + '/download';
  const {
    dir,
    manifest,
    transcripts: ids,
  } = await (remote ? remote.prepare(download) : prepareLocal(download, signal));
  try {
    signal.throwIfAborted();
    const transcripts = new Set(ids);
    const members = sessions(manifest);
    // Controller 1.1.0 can return member_count=0 on detail despite a populated sessions list.
    const expected = new Set(roster.map(s => 's_' + s.session_id));
    for (const m of members) {
      if ((m.id.startsWith('s_') || m.sessionId) && !expected.delete(m.id)) throw new Error(mismatch);
    }
    if (
      manifest.id !== runId ||
      Date.parse(manifest.startedAt ?? '') !== Date.parse(createdAt) ||
      manifest.kind !== 'workflow' ||
      expected.size
    )
      throw new Error(mismatch);
    progress({ stage: 'import' });
    const ingest = insightUrl + '/api/ingest/import-bundle';
    const start = await insight<{ ok: boolean; jobId: string; runId: string }>(ingest, signal, dir);
    if (!start.ok || !start.jobId || start.runId !== runId) throw new Error(mismatch);
    let result: Job;
    for (;;) {
      const { job } = await insight<{ job: Job }>(
        ingest + '/status?jobId=' + encodeURIComponent(start.jobId),
        signal,
      );
      if (job.jobId !== start.jobId || job.runId !== runId || job.dirPath !== dir) throw new Error(mismatch);
      if (job.step === 'done') {
        result = job;
        break;
      }
      if (!['validate', 'store', 'import'].includes(job.step)) throw new Error(job.error || 'Insight 导入失败');
      progress({ stage: 'import', done: job.imported + job.existing, total: job.total });
      await delay(400, undefined, { signal });
    }
    const detail = await insight<Detail>(insightUrl + '/api/observe/run/' + id, signal);
    const refs = sessionRefs(detail);
    if (
      detail.run.runId !== runId ||
      detail.run.kind !== 'run' ||
      detail.run.import?.sourceDir !== dir ||
      detail.viewModel.runId !== runId ||
      refs.length !== members.length ||
      !members.every(m => refs.some(r => r.memberId === m.id && r.sessionId === (m.sessionId ?? null)))
    )
      throw new Error(mismatch);
    const available = refs.filter(r => r.sessionId && r.session?.taskId === r.sessionId && r.session.turns > 0);
    const required = members.filter(m => requiresTranscript(m.id, m.sessionId));
    const complete =
      manifest.data?.exportDataComplete === true &&
      required.length > 0 &&
      required.every(m => m.sessionId && transcripts.has(m.sessionId)) &&
      result.failed === 0 &&
      result.missingFile === 0 &&
      result.total === new Set(required.map(m => m.sessionId)).size &&
      result.imported + result.existing === result.total &&
      available.length === required.length;
    return {
      runId,
      run,
      sourceDir: dir,
      complete,
      members: available.map(({ memberId, sessionId }) => ({ memberId, sessionId })),
    };
  } finally {
    if (remote) await remote.release(dir);
    else await rm(dir, { recursive: true, force: true });
  }
}
