import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAlias, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { git } from '../workflowCheckout';
import { display } from './ideAgentDisplay';
import { inspect } from './ideAgentWorkflow';

type Definition = {
  id: string;
  depends_on?: string[];
  task_type?: string;
  subgraph?: unknown;
  rollback_to?: unknown;
  acceptance?: { rollback_to?: unknown };
};

export function planNodeRun(source: string, digest: string, target: string) {
  if (Buffer.byteLength(source) > 2097152 || createHash('sha256').update(source).digest('hex') !== digest)
    throw Error();
  const doc = parseDocument(source, { prettyErrors: false });
  const nodes = doc.get('nodes');
  if (doc.errors.length || doc.warnings.length || !isSeq(nodes) || doc.has('edges')) throw Error();
  visit(doc, (_, item) => {
    if (
      isAlias(item) ||
      (isScalar(item) &&
        (item.value === '<<' ||
          (typeof item.value === 'number' && Number.isInteger(item.value) && !Number.isSafeInteger(item.value))))
    )
      throw Error();
  });
  if (JSON.parse(inspect(source, true)).errorCount !== 0) throw Error();
  const graph = doc.toJS() as { nodes: Definition[] };
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const included = new Set([target]);
  for (const id of included) {
    const node = byId.get(id);
    if (
      !node ||
      !/^[-.\p{L}\p{N}_]{1,120}$/u.test(id) ||
      display(id) !== id ||
      !['agent', 'normal', 'bash'].includes(node.task_type ?? 'agent') ||
      node.subgraph
    )
      throw Error();
    for (const parent of node.depends_on ?? []) included.add(parent);
  }
  const kept = graph.nodes.filter(node => included.has(node.id));
  for (const node of kept) {
    for (const rollback of [node.rollback_to, node.acceptance?.rollback_to]) {
      if (rollback != null && rollback !== '' && (typeof rollback !== 'string' || !included.has(rollback)))
        throw Error();
    }
  }
  nodes.items = nodes.items.filter((_, i) => included.has(graph.nodes[i].id));
  const yaml = kept.length === graph.nodes.length ? source : doc.toString({ lineWidth: 0 });
  const parsed = parseDocument(yaml);
  if (
    parsed.errors.length ||
    Buffer.byteLength(yaml) > 2097152 ||
    !isDeepStrictEqual(parsed.toJS(), { ...graph, nodes: kept })
  )
    throw Error();
  return { yaml, scope: { target, included: kept.map(n => n.id), excluded: graph.nodes.length - kept.length } };
}

// Use a private index so the isolated checkout and experiment both reference the exact reduced YAML.
export async function nodeRevision(root: string, workflow: string, base: string, source: string, yaml: string) {
  const entry = await git(root, ['ls-tree', '-z', base, '--', ':(literal)' + workflow]);
  const match = /^(100(?:644|755)) blob ([0-9a-f]+)\t/.exec(entry);
  if (!match || (await git(root, ['hash-object', '--stdin'], process.env, source)) !== match[2]) throw Error();
  if (source === yaml) return base;
  const dir = await mkdtemp(join(tmpdir(), 'axcor-node-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    const run = (...args: string[]) => git(root, ['-c', 'core.hooksPath=' + dir, ...args], env);
    const file = (await run('rev-parse', '--show-prefix')) + workflow;
    const blob = await git(root, ['hash-object', '-w', '--stdin'], env, yaml);
    await run('read-tree', base);
    await run('update-index', '--cacheinfo', match[1], blob, file);
    const tree = await run('write-tree');
    if ((await run('diff', '--no-renames', '--name-only', '-z', base, tree, '--')) !== file + '\0') throw Error();
    return await run(
      '-c',
      'user.name=Axcor Studio',
      '-c',
      'user.email=studio@axcor.invalid',
      'commit-tree',
      tree,
      '-p',
      base,
      '-m',
      'Axcor Studio node verification',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
