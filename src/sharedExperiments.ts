import type { ScoreSnapshot } from './shared/workflowScore';
import { createHash } from 'node:crypto';
import type { RunEvidence } from './shared/runEvidence';
import type {
  ExperimentShareConfirmation,
  ExperimentSharePreview,
  SharedExperiment,
  SharedExperimentReport,
  SharedExperimentInsight,
} from './shared/sharedExperiment';
import {
  type GitRoot,
  assertProjectGitRemote,
  fetchProjectGitRemote,
  git,
  gitNetwork,
  listFetchedProjectGitRefs,
} from './workflowCheckout';

const branchPrefix = 'experiments/';
const reportFile = 'report.json';
const insightFile = 'insight.json';
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const experimentId = /^[a-f0-9]{64}$/;
const shortIdLength = 12;
const shortExperimentId = new RegExp('^[a-f0-9]{' + shortIdLength + '}$');

function experimentBranches(id: string): string[] {
  requireReport(experimentId.test(id));
  return [branchPrefix + id, branchPrefix + id.slice(0, shortIdLength)];
}

function fetchedExperiment(refs: Awaited<ReturnType<typeof listFetchedProjectGitRefs>>, id: string) {
  for (const name of experimentBranches(id)) {
    const match = refs.find(item => item.kind === 'remote-branch' && item.name === name);
    if (match) return match;
  }
  return undefined;
}

async function advertisedExperiment(root: GitRoot, remote: string, id: string) {
  const names = experimentBranches(id);
  const refs = names.map(name => 'refs/heads/' + name);
  const raw = await gitNetwork(root, ['ls-remote', '--refs', '--', remote, ...refs]);
  if (!raw) return undefined;
  const tips = new Map<string, string>();
  for (const line of raw.split('\n')) {
    const [tip, ref] = line.split('\t');
    requireReport(refs.includes(ref) && sha.test(tip) && !tips.has(ref));
    tips.set(ref, tip);
  }
  // Prefer a pre-existing full-length branch when both names are present.
  for (const name of names) {
    const tip = tips.get('refs/heads/' + name);
    if (tip) return { name, tip };
  }
  return undefined;
}

export const experimentLogLimit = 64 * 1024;
const reportLimit = 512 * 1024;

export function isExperimentLog(file: string): boolean {
  return /(?:^|\/)logs?\//i.test(file) || /\.log(?:\.\d+)?$/i.test(file);
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 4096 &&
    !/[\0\r\n]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..')
  );
}

function textWithin(value: unknown, limit: number): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= limit;
}

function requireReport(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid shared experiment report.');
}

const testStartupCode = /(?:^| )(EACCES|EAGAIN|EINVAL|EIO|EISDIR|EMFILE|ENFILE|ENOENT|ENOMEM|ENOTDIR|EPERM)$/;

// The report crosses a Git trust boundary. Rebuild the public fields on both export and import.
function publicScore(value: ScoreSnapshot, runId: string, runCreatedAt: string): ScoreSnapshot {
  requireReport(
    value?.coverage === undefined || (Number.isFinite(value.coverage) && value.coverage >= 0 && value.coverage <= 1),
  );
  requireReport(value?.vetoed === undefined || typeof value.vetoed === 'boolean');
  const percent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
  const label = (s: unknown) => textWithin(s, 512) && !/[\r\n\0]/.test(s);
  requireReport(value?.runId === runId && value.runCreatedAt === runCreatedAt && percent(value.total));
  const { total, scoredAt, review, reviewer, totalTokens, durationMs, inputHash, models, config } = value;
  requireReport(textWithin(scoredAt, 128) && Number.isFinite(Date.parse(scoredAt)));
  requireReport(['none', 'completed', 'partial'].includes(review));
  for (const n of [totalTokens, durationMs, config?.ruleItemVersion]) {
    requireReport(n === undefined || (Number.isSafeInteger(n) && n >= 0));
  }
  requireReport(models === undefined || (Array.isArray(models) && models.every(label)));
  requireReport(Array.isArray(value.dimensions) && value.dimensions.length === 6);
  const dimensions = value.dimensions.map((item, index) => {
    requireReport(item?.id === 'D' + (index + 1) && (item.score === null || percent(item.score)));
    requireReport(typeof item.status === 'string' && /^[a-z-]{1,40}$/.test(item.status));
    return { id: item.id, score: item.score, status: item.status };
  });
  requireReport(
    config?.memberCount === undefined || (Number.isSafeInteger(config.memberCount) && config.memberCount > 0),
  );
  requireReport(config && label(config.insightVersion) && label(config.scorerVersion));
  const { insightVersion, scorerVersion, ruleItemVersion, profile, weights, definitionsHash, promptVersion } = config;
  for (const hash of [inputHash, definitionsHash]) {
    requireReport(hash === undefined || (typeof hash === 'string' && experimentId.test(hash)));
  }
  requireReport([reviewer, promptVersion].every(s => s === undefined || label(s)));
  requireReport(profile === undefined || profile === null || (label(profile.id) && label(profile.name)));
  requireReport(weights && typeof weights === 'object' && !Array.isArray(weights));
  requireReport(Object.entries(weights).every(([id, n]) => /^D[1-9]\d*$/.test(id) && Number.isFinite(n) && n >= 0));
  return {
    runId,
    runCreatedAt,
    total,
    coverage: value.coverage,
    vetoed: value.vetoed,
    scoredAt,
    dimensions,
    review,
    reviewer,
    totalTokens,
    durationMs,
    inputHash,
    models,
    config: {
      memberCount: config.memberCount,
      insightVersion,
      scorerVersion,
      ruleItemVersion,
      profile: profile && { id: profile.id, name: profile.name },
      weights,
      definitionsHash,
      promptVersion,
    },
  };
}

function readReport(raw: string, expectedId: string): SharedExperimentReport {
  const data = JSON.parse(raw) as SharedExperimentReport;
  requireReport(data?.schemaVersion === 1 && typeof data.id === 'string' && experimentId.test(data.id));
  const id = data.id;
  const { executionEnvironment } = data;
  const notes = data.publicNotes;
  const rules = data.artifacts;
  if (notes !== undefined) {
    requireReport(
      notes && textWithin(notes.name, 2048) && textWithin(notes.purpose, 8192) && textWithin(notes.explanation, 8192),
    );
    requireReport(['pending', 'recommend', 'improve', 'reject'].includes(notes.conclusion));
    requireReport(Array.isArray(notes.tags) && notes.tags.length <= 100 && notes.tags.every(t => textWithin(t, 512)));
  }
  if (rules !== undefined) {
    requireReport(
      rules &&
        [rules.include, rules.exclude].every(
          a => Array.isArray(a) && a.length <= 64 && a.every(s => textWithin(s, 1024)),
        ),
    );
  }
  requireReport(executionEnvironment === undefined || ['local', 'ssh', 'docker'].includes(executionEnvironment));
  requireReport(id === expectedId || id.slice(0, shortIdLength) === expectedId);
  const { snapshotCommit, sourceCommit, workflowPath, runId, runCreatedAt, outcome, test, standaloneLogs } = data;
  requireReport(typeof snapshotCommit === 'string' && sha.test(snapshotCommit));
  requireReport(typeof sourceCommit === 'string' && sha.test(sourceCommit));
  requireReport(workflowPath === undefined || validPath(workflowPath));
  requireReport(textWithin(runId, 1024) && runId.length > 0 && !/[\r\n\0]/.test(runId));
  requireReport(textWithin(runCreatedAt, 128) && Number.isFinite(Date.parse(runCreatedAt)));
  requireReport(['completed', 'failed', 'cancelled'].includes(outcome));
  requireReport(test && ['not-run', 'passed', 'failed', 'interrupted'].includes(test.status));
  if (test.status === 'not-run') {
    requireReport(['unconfigured', 'run-not-completed', 'capture-failed', 'start-failed'].includes(test.reason));
  } else {
    requireReport(textWithin(test.command, experimentLogLimit) && textWithin(test.output, experimentLogLimit + 3));
    requireReport(test.exitCode === null || Number.isSafeInteger(test.exitCode));
    requireReport(test.signal === null || textWithin(test.signal, 64));
    requireReport(typeof test.truncated === 'boolean' && typeof test.timedOut === 'boolean');
  }
  requireReport(Array.isArray(standaloneLogs) && standaloneLogs.length <= 16);
  // Older evidence can contain the shell or working-directory path in its raw spawn error.
  const detail =
    test.status === 'not-run' && test.reason === 'start-failed' && typeof test.detail === 'string'
      ? testStartupCode.exec(test.detail)?.[1]
      : undefined;
  const seen = new Set<string>();
  for (const log of standaloneLogs) {
    requireReport(
      log && validPath(log.path) && isExperimentLog(log.path) && textWithin(log.content, experimentLogLimit),
    );
    requireReport(!seen.has(log.path));
    seen.add(log.path);
  }
  return {
    schemaVersion: 1,
    id,
    snapshotCommit,
    sourceCommit,
    ...(notes && {
      publicNotes: {
        name: notes.name,
        purpose: notes.purpose,
        conclusion: notes.conclusion,
        explanation: notes.explanation,
        tags: notes.tags,
      },
    }),
    ...(rules && { artifacts: { include: rules.include, exclude: rules.exclude } }),
    ...(executionEnvironment && { executionEnvironment }),
    ...(workflowPath !== undefined && { workflowPath }),
    runId,
    runCreatedAt,
    outcome,
    ...(data.scoreSnapshot !== undefined && { scoreSnapshot: publicScore(data.scoreSnapshot, runId, runCreatedAt) }),
    test:
      test.status === 'not-run'
        ? { status: test.status, reason: test.reason, ...(detail && { detail }) }
        : {
            status: test.status,
            command: test.command,
            output: test.output,
            exitCode: test.exitCode,
            signal: test.signal,
            truncated: test.truncated,
            timedOut: test.timedOut,
          },
    standaloneLogs: standaloneLogs.map(({ path, content }) => ({ path, content })),
  };
}

async function parents(root: GitRoot, commit: string): Promise<string[]> {
  // Read the object directly so shallow boundaries and grafts cannot alter the recorded parents.
  const object = await git(root, ['--no-replace-objects', 'cat-file', 'commit', commit]);
  return object
    .split('\n\n', 1)[0]
    .split('\n')
    .filter(line => line.startsWith('parent '))
    .map(line => line.slice(7));
}

async function regularBlob(root: GitRoot, commit: string, file: string): Promise<string | undefined> {
  if (!validPath(file)) return;
  const entry = await git(root, [
    '--no-replace-objects',
    '--literal-pathspecs',
    'ls-tree',
    '--full-tree',
    '-r',
    '-z',
    commit,
    '--',
    file,
  ]);
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry);
  return match && entry.slice(match[0].length) === file + '\0' ? match[1] : undefined;
}

async function experimentContents(root: GitRoot, report: SharedExperimentReport) {
  const { sourceCommit, snapshotCommit, workflowPath } = report;
  const sourceParent = await parents(root, snapshotCommit);
  requireReport(sourceParent.length === 1 && sourceParent[0] === sourceCommit);
  requireReport((await git(root, ['--no-replace-objects', 'cat-file', '-t', sourceCommit])) === 'commit');
  if (workflowPath !== undefined) requireReport(await regularBlob(root, sourceCommit, workflowPath));
  const diff = await git(root, [
    '--no-replace-objects',
    'diff-tree',
    '--no-commit-id',
    '--name-status',
    '-z',
    '-r',
    '--no-renames',
    sourceCommit,
    snapshotCommit,
  ]);
  const fields = diff.split('\0');
  const changes: SharedExperiment['changes'] = [];
  const entries = await git(root, ['--no-replace-objects', 'ls-tree', '--full-tree', '-r', '-z', snapshotCommit]);
  const snapshotLogs = entries
    .split('\0')
    .filter(Boolean)
    .map(row => row.slice(row.indexOf('\t') + 1))
    .filter(isExperimentLog);
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]];
    const kind = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
    changes.push({ kind, path });
  }
  return { changes, snapshotLogs };
}

export async function readSharedExperiment(root: GitRoot, id: string, tip: string): Promise<SharedExperiment> {
  requireReport((experimentId.test(id) || shortExperimentId.test(id)) && sha.test(tip));
  const tree = await git(root, ['--no-replace-objects', 'ls-tree', '--full-tree', '-z', tip]);
  const entries = tree.split('\0').filter(Boolean);
  const reportEntry = entries.find(entry => entry.slice(entry.indexOf('\t') + 1) === reportFile);
  const referenceEntry = entries.find(entry => entry.slice(entry.indexOf('\t') + 1) === insightFile);
  requireReport(entries.length === (referenceEntry ? 2 : 1));
  const blob = /^100644 blob ([0-9a-f]{40}|[0-9a-f]{64})\t/.exec(reportEntry ?? '')?.[1];
  requireReport(blob);
  const size = Number(await git(root, ['--no-replace-objects', 'cat-file', '-s', blob]));
  requireReport(size > 0 && size <= reportLimit);
  const report = readReport(await git(root, ['--no-replace-objects', 'cat-file', 'blob', blob]), id);
  const metadataParents = await parents(root, tip);
  requireReport(metadataParents.length === 1 && metadataParents[0] === report.snapshotCommit);
  const reference = /^100644 blob ([0-9a-f]{40}|[0-9a-f]{64})\t/.exec(referenceEntry ?? '')?.[1];
  let insight: SharedExperimentInsight | undefined;
  if (reference && Number(await git(root, ['--no-replace-objects', 'cat-file', '-s', reference])) <= 4096) {
    try {
      insight = readInsightReference(
        JSON.parse(await git(root, ['--no-replace-objects', 'cat-file', 'blob', reference])),
      );
    } catch {
      // The optional session must not hide the report or snapshot if the reference is unreadable.
    }
  }
  return {
    report,
    tip,
    ...(insight && { insight }),
    ...(referenceEntry && !insight && { insightUnreadable: true as const }),
    ...(await experimentContents(root, report)),
  };
}

function readInsightReference(value: unknown): SharedExperimentInsight | undefined {
  if (!value || typeof value !== 'object') return;
  const { schemaVersion, lakeIdentity, sid, recording } = value as Partial<SharedExperimentInsight>;
  if (
    schemaVersion !== 1 ||
    typeof lakeIdentity !== 'string' ||
    !experimentId.test(lakeIdentity) ||
    !textWithin(sid, 1024) ||
    !sid ||
    !/^[\w.-]+$/.test(sid) ||
    sid === '.' ||
    sid === '..' ||
    (recording !== 'native' && recording !== 'capture')
  )
    return;
  return { schemaVersion, lakeIdentity, sid, recording };
}

const insightConflict =
  'AXCOR_EXPERIMENT_CONFLICT: The remote experiment has a different snapshot, report or Insight reference.';

export async function assertLiveSharedExperiment(
  root: GitRoot,
  remote: string,
  expected: SharedExperiment,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  if ((await sharingDestination(root, remote)) !== destination) throw new Error(insightConflict);
  const advertised = await advertisedExperiment(root, remote, expected.report.id);
  signal.throwIfAborted();
  if (advertised?.tip !== expected.tip || (await sharingDestination(root, remote)) !== destination) {
    throw new Error(insightConflict);
  }
}

function pushExperimentTip(root: GitRoot, remote: string, ref: string, tip: string, expected = ''): Promise<string> {
  return gitNetwork(root, [
    '-c',
    'remote.' + remote + '.mirror=false',
    '-c',
    'push.pushOption=',
    'push',
    '--porcelain',
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--force-with-lease=' + ref + ':' + expected,
    '--',
    remote,
    tip + ':' + ref,
  ]);
}

export async function updateSharedExperimentInsight(
  root: GitRoot,
  remote: string,
  expected: SharedExperiment,
  reference: SharedExperimentInsight,
  signal: AbortSignal,
  confirmedDestination?: string,
): Promise<SharedExperiment> {
  const insight = readInsightReference(reference);
  if (!insight) throw new Error('Invalid experiment Insight reference.');
  const { id, snapshotCommit } = expected.report;
  const destination = confirmedDestination ?? (await sharingDestination(root, remote));
  const originalReport = await regularBlob(root, expected.tip, reportFile);
  const latest = async () => {
    if ((await sharingDestination(root, remote)) !== destination) throw new Error(insightConflict);
    await fetchProjectGitRemote(root, remote);
    signal.throwIfAborted();
    const refs = await listFetchedProjectGitRefs(root, remote);
    const branch = fetchedExperiment(refs, id);
    if (!branch) throw new Error(insightConflict);
    const record = await readSharedExperiment(root, id, branch.commit);
    const report = await regularBlob(root, record.tip, reportFile);
    if (!report || report !== originalReport || record.report.snapshotCommit !== snapshotCommit) {
      throw new Error(insightConflict);
    }
    if (record.insight) {
      if (JSON.stringify(record.insight) !== JSON.stringify(insight)) throw new Error(insightConflict);
    } else if (record.insightUnreadable || record.tip !== expected.tip) {
      throw new Error(insightConflict);
    }
    return { record, report, ref: 'refs/heads/' + branch.name };
  };
  const { record, report, ref } = await latest();
  if (record.insight) return record;
  const blob = await git(root, ['hash-object', '-w', '--stdin'], process.env, JSON.stringify(insight));
  const entries = `100644 blob ${report}\t${reportFile}\n100644 blob ${blob}\t${insightFile}\n`;
  const tree = await git(root, ['mktree'], process.env, entries);
  const tip = await git(root, ['commit-tree', tree, '-p', snapshotCommit, '-m', 'Link Insight to experiment ' + id]);
  signal.throwIfAborted();
  try {
    await pushExperimentTip(root, remote, ref, tip, record.tip);
  } catch (error) {
    const reconciled = await latest();
    if (reconciled.record.insight) return reconciled.record;
    throw error;
  }
  return (await latest()).record;
}

export async function listSharedExperiments(root: GitRoot, remote: string) {
  await assertProjectGitRemote(root, remote);
  const refs = await listFetchedProjectGitRefs(root, remote);
  const records: SharedExperiment[] = [];
  const unreadable: { id: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (ref.kind !== 'remote-branch' || !ref.name.startsWith(branchPrefix)) continue;
    const id = ref.name.slice(branchPrefix.length);
    if (!experimentId.test(id) && !shortExperimentId.test(id)) continue;
    try {
      const record = await readSharedExperiment(root, id, ref.commit);
      if (!seen.has(record.tip)) records.push(record);
      seen.add(record.tip);
    } catch (error) {
      const reason =
        error instanceof SyntaxError
          ? 'Invalid report JSON.'
          : error instanceof Error && error.message === 'Invalid shared experiment report.'
            ? error.message
            : 'Unable to read Git objects for this report.';
      unreadable.push({ id, reason });
    }
  }
  return { records, unreadable };
}

export async function getFetchedSharedExperiment(root: GitRoot, remote: string, id: string, tip: string) {
  await assertProjectGitRemote(root, remote);
  const refs = await listFetchedProjectGitRefs(root, remote);
  const names = experimentBranches(id);
  if (!refs.some(ref => ref.kind === 'remote-branch' && names.includes(ref.name) && ref.commit === tip)) {
    throw new Error('The shared experiment changed. Refresh remote updates and open it again.');
  }
  return readSharedExperiment(root, id, tip);
}

export async function readSharedExperimentFile(
  root: GitRoot,
  remote: string,
  id: string,
  tip: string,
  file: string,
): Promise<string | undefined> {
  const record = await getFetchedSharedExperiment(root, remote, id, tip);
  if (
    !record.changes.some(change => change.kind !== 'deleted' && change.path === file) &&
    !record.snapshotLogs.includes(file)
  )
    throw new Error('Choose a published file from the experiment.');
  const blob = await regularBlob(root, record.report.snapshotCommit, file);
  if (!blob || Number(await git(root, ['--no-replace-objects', 'cat-file', '-s', blob])) > experimentLogLimit) {
    return;
  }
  const content = await git(root, ['--no-replace-objects', 'cat-file', 'blob', blob]);
  return content.includes('\0') ? undefined : content;
}

export async function sharingDestination(root: GitRoot, remote: string): Promise<string> {
  await assertProjectGitRemote(root, remote);
  const fetchUrl = await git(root, ['remote', 'get-url', '--', remote]);
  const pushUrl = await git(root, ['remote', 'get-url', '--push', '--all', '--', remote]);
  if (fetchUrl !== pushUrl) throw new Error('Choose a Git remote with the same fetch and push destination.');
  return createHash('sha256').update(fetchUrl).digest('hex');
}

async function assertSourcePublished(
  root: GitRoot,
  refs: Awaited<ReturnType<typeof listFetchedProjectGitRefs>>,
  sourceCommit: string,
): Promise<void> {
  for (const ref of refs) {
    if (ref.kind === 'remote-branch' && ref.name.startsWith(branchPrefix)) continue;
    try {
      await git(root, ['--no-replace-objects', 'merge-base', '--is-ancestor', sourceCommit, ref.commit]);
      return;
    } catch (error) {
      if ((error as { code?: number }).code !== 1) throw error;
    }
  }
  throw new Error(
    'AXCOR_EXPERIMENT_SOURCE_UNPUBLISHED: Push the source workflow branch or version tag to this remote first.',
  );
}

export async function previewSharedExperiment(
  root: GitRoot,
  remote: string,
  evidence: RunEvidence,
  id: string,
  workflowPath?: string,
  confirmation?: ExperimentShareConfirmation,
): Promise<ExperimentSharePreview> {
  if (evidence.experiment?.state !== 'committed' || !evidence.outcome) {
    throw new Error('Save the local experiment before sharing it.');
  }
  const snapshotCommit = evidence.experiment.commit;
  requireReport(sha.test(snapshotCommit) && experimentId.test(id));
  const [sourceCommit] = await parents(root, snapshotCommit);
  const marker = await git(root, ['--no-replace-objects', 'show', '-s', '--format=%B', snapshotCommit]);
  requireReport(marker.trimEnd().endsWith('\nAxcor-Experiment: ' + id));
  const report = readReport(
    JSON.stringify({
      schemaVersion: 1,
      id,
      snapshotCommit,
      sourceCommit,
      workflowPath,
      executionEnvironment: evidence.executionEnvironment ?? 'local',
      runId: evidence.runId,
      runCreatedAt: evidence.runCreatedAt,
      outcome: evidence.outcome,
      scoreSnapshot: evidence.scoreSnapshot,
      test: { status: 'not-run', reason: 'unconfigured' },
      standaloneLogs: [],
    }),
    id,
  );
  const content = await experimentContents(root, report);
  const optionalLogs = evidence.standaloneLogs ?? [];
  const destination = await sharingDestination(root, remote);
  if (!confirmation) {
    await fetchProjectGitRemote(root, remote);
    const refs = await listFetchedProjectGitRefs(root, remote);
    if (!fetchedExperiment(refs, id)) {
      await assertSourcePublished(root, refs, sourceCommit);
    }
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([destination, report, optionalLogs]))
    .digest('hex');
  return { report, ...content, optionalLogs, fingerprint };
}

export async function writeSharedExperimentTip(root: GitRoot, report: SharedExperimentReport): Promise<string> {
  const raw = JSON.stringify(readReport(JSON.stringify(report), report.id));
  requireReport(Buffer.byteLength(raw) <= reportLimit);
  const blob = await git(root, ['hash-object', '-w', '--stdin'], process.env, raw);
  const tree = await git(root, ['mktree'], process.env, `100644 blob ${blob}\t${reportFile}\n`);
  return git(root, ['commit-tree', tree, '-p', report.snapshotCommit, '-m', 'Axcor shared experiment ' + report.id]);
}

export async function confirmSharedExperiment(
  root: GitRoot,
  remote: string,
  preview: ExperimentSharePreview,
  confirmation: ExperimentShareConfirmation | undefined,
  currentWorkspace: () => boolean,
  commit: () => Promise<RunEvidence>,
) {
  if (!currentWorkspace()) throw new Error('The active workspace changed.');
  if (!confirmation) return preview;
  if (confirmation.fingerprint !== preview.fingerprint) throw new Error('Review the updated sharing preview.');
  const saved = await commit();
  if (saved.experiment?.state !== 'committed' || saved.experiment.commit !== preview.report.snapshotCommit)
    throw new Error('The experiment changed during sharing.');
  if (!currentWorkspace()) throw new Error('The active workspace changed.');
  return publishSharedExperiment(root, remote, preview, confirmation);
}

export async function publishSharedExperiment(
  root: GitRoot,
  remote: string,
  preview: ExperimentSharePreview,
  confirmation: ExperimentShareConfirmation,
): Promise<'published' | 'already-shared'> {
  if (confirmation?.fingerprint !== preview.fingerprint || !Array.isArray(confirmation.logs)) {
    throw new Error('The sharing preview changed. Review it again before publishing.');
  }
  const standaloneLogs = preview.optionalLogs.filter(log => confirmation.logs.includes(log.path));
  if (standaloneLogs.length !== confirmation.logs.length) throw new Error('Invalid selection of standalone logs.');
  const report = readReport(
    JSON.stringify({
      ...preview.report,
      standaloneLogs,
      publicNotes: confirmation.publicNotes,
      artifacts: confirmation.artifacts,
    }),
    preview.report.id,
  );
  const ref = 'refs/heads/' + branchPrefix + report.id.slice(0, shortIdLength);
  const reconcile = async (): Promise<boolean> => {
    let tip: string;
    let branchId: string;
    try {
      const advertised = await advertisedExperiment(root, remote, report.id);
      if (!advertised) return false;
      tip = advertised.tip;
      branchId = advertised.name.slice(branchPrefix.length);
      await fetchProjectGitRemote(root, remote);
      const fetched = fetchedExperiment(await listFetchedProjectGitRefs(root, remote), report.id);
      if (fetched?.name !== advertised.name || fetched.commit !== tip)
        throw new Error('The remote experiment changed during verification.');
    } catch (error) {
      throw new Error('AXCOR_EXPERIMENT_UNVERIFIED: ' + (error as Error).message);
    }
    const existing = await readSharedExperiment(root, branchId, tip).catch(() => {
      throw new Error('AXCOR_EXPERIMENT_UNREADABLE: The remote experiment report could not be verified.');
    });
    // Reports published before environment support stay immutable on retry.
    const comparable = existing.report.executionEnvironment ? report : { ...report, executionEnvironment: undefined };
    if (JSON.stringify(existing.report) !== JSON.stringify(comparable)) {
      throw new Error('AXCOR_EXPERIMENT_CONFLICT: The remote experiment has a different snapshot or report.');
    }
    return true;
  };
  if (await reconcile()) return 'already-shared';
  await fetchProjectGitRemote(root, remote);
  await assertSourcePublished(root, await listFetchedProjectGitRefs(root, remote), report.sourceCommit);
  const tip = await writeSharedExperimentTip(root, report);
  try {
    await pushExperimentTip(root, remote, ref, tip);
  } catch (error) {
    if (await reconcile()) return 'already-shared';
    throw new Error('AXCOR_EXPERIMENT_RETRY: ' + (error as Error).message);
  }
  return 'published';
}
