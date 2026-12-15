import type { ExperimentDiffRequest, ExperimentDiffResult, ExperimentDiffSide } from './shared/experimentDiff';
import type { LocalExperiment, EvidenceFileChange } from './shared/runEvidence';
import { git, type GitRoot } from './workflowCheckout';
import { getFetchedSharedExperiment } from './sharedExperiments';

const gitFlags = ['--no-replace-objects', '--literal-pathspecs'];
const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const mismatch = 'Experiment not available or changed. Refresh the project experiments.';

async function resolve(root: GitRoot, side: ExperimentDiffSide, personal: LocalExperiment[]) {
  if (!/^[a-f0-9]{64}$/.test(side.id)) throw new Error(mismatch);
  const shared = side.shared;
  const record = shared
    ? (await getFetchedSharedExperiment(root, shared.remote, side.id, shared.tip)).report
    : personal.find(item => item.experimentId === side.id);
  if (!record || record.runId !== side.runId || record.runCreatedAt !== side.createdAt) throw new Error(mismatch);
  const source = record.sourceCommit;
  const snapshot =
    'snapshotCommit' in record
      ? record.snapshotCommit
      : (record.snapshotTree ?? (record.experiment?.state === 'committed' ? record.experiment.commit : undefined));
  if (
    !source ||
    !hash.test(source) ||
    source !== side.source ||
    (snapshot && !hash.test(snapshot)) ||
    snapshot !== side.snapshot
  )
    throw new Error(mismatch);
  return { source, snapshot };
}

async function changes(root: GitRoot, a: string, b: string) {
  const result = new Map<string, { change: EvidenceFileChange; modes: string[]; blobs: string[] }>();
  if (a === b) return result;
  const raw = await git(root, [
    ...gitFlags,
    'diff-tree',
    '--relative',
    '--raw',
    '--no-abbrev',
    '--no-commit-id',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '-r',
    '-z',
    a,
    b,
    '--',
    '.',
  ]);
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length - 1; i += 2) {
    const [before, after, left, right, status] = parts[i].slice(1).split(' ');
    const path = parts[i + 1];
    if (!path || path.includes('\uFFFD') || !hash.test(left) || !hash.test(right)) throw new Error(mismatch);
    const kind = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
    result.set(path, {
      change: { path, kind, modeChanged: kind === 'modified' && before !== after },
      modes: [before, after],
      blobs: [left, right],
    });
  }
  return result;
}

// Resolve both records in the active project on every request. The renderer never chooses a Git object.
export async function experimentDiff(
  root: GitRoot,
  request: ExperimentDiffRequest,
  local: () => Promise<LocalExperiment[]>,
): Promise<ExperimentDiffResult> {
  const { a, b, target, file } = request;
  if (target !== 'workflow' && target !== 'artifacts') throw new Error(mismatch);
  const personal = a.shared && b.shared ? [] : await local();
  const [left, right] = await Promise.all([resolve(root, a, personal), resolve(root, b, personal)]);
  const start = target === 'workflow' ? left.source : left.snapshot;
  const end = target === 'workflow' ? right.source : right.snapshot;
  if (!start || !end) throw new Error('Missing experiment snapshot');
  const diff = await changes(root, start, end);
  const equal: string[] = [];
  if (target === 'artifacts') {
    const [before, after] = await Promise.all([changes(root, left.source, start), changes(root, right.source, end)]);
    // Exclude unrelated version changes from the artifact comparison.
    for (const path of diff.keys()) if (!before.has(path) && !after.has(path)) diff.delete(path);
    for (const path of new Set([...before.keys(), ...after.keys()])) if (!diff.has(path)) equal.push(path);
  }
  if (file === undefined) return { files: [...diff.values()].map(entry => entry.change), equal };
  const entry = diff.get(file);
  if (!entry) throw new Error(mismatch);
  const { change, modes, blobs } = entry;
  for (const [index, mode] of modes.entries()) {
    if (mode === '000000') continue;
    if (!['100644', '100755'].includes(mode)) {
      change.omitted = 'binary';
      break;
    }
    const size = Number(await git(root, [...gitFlags, 'cat-file', '-s', blobs[index]]));
    if (!Number.isSafeInteger(size) || size > 64 * 1024) {
      change.omitted = 'limit';
      break;
    }
  }
  if (!change.omitted) {
    const patch = await git(root, [
      ...gitFlags,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--relative',
      /\.json$/i.test(file) ? '--unified=65536' : '--unified=3',
      start,
      end,
      '--',
      file,
    ]);
    if (patch.includes('\uFFFD') || /^Binary files /m.test(patch)) change.omitted = 'binary';
    else {
      change.diff = patch;
      if (/\.json$/i.test(file)) change.fullContext = true;
    }
  }
  return { files: [change], equal: [] };
}
