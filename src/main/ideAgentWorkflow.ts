import { relatedFiles } from './ideAgentRelated';
import { parseDocument } from 'yaml';
import { eventPayloadRecord as record } from '../shared/run';
import type { AgentRequest } from '../shared/ideAgent';
import type { AgentTool } from './ideAgentTurn';
import { display } from './ideAgentDisplay';

const name = (value: unknown) => (typeof value === 'string' && value.trim() ? value : '');
const safe = (value: unknown) => display(name(value)).slice(0, 120);

export function inspect(source: string, validate: boolean, workflow?: string) {
  const doc = parseDocument(source, { prettyErrors: false });
  if (doc.errors.length) {
    return JSON.stringify({
      errors: doc.errors.slice(0, 20).map(({ code, pos }) => ({
        code,
        line: source.slice(0, pos[0]).split('\n').length,
      })),
    });
  }
  const graph = record(doc.toJS({ maxAliasCount: 50 }));
  const errors: string[] = [];
  if (!name(graph?.workflow)) errors.push('Missing workflow name');
  const nodes = graph?.nodes;
  if (!Array.isArray(nodes) || !nodes.length)
    return JSON.stringify({ errors: [...errors, 'Expected nonempty nodes list'] });
  if (nodes.length > 2000) return 'Too many nodes to inspect (maximum 2000)';
  const edges = new Map<string, string[]>();
  const summary = nodes.map((item, index) => {
    const node = record(item);
    const id = name(node?.id);
    const at = 'nodes[' + index + ']';
    if (!id) errors.push(at + ' missing id');
    else if (edges.has(id)) errors.push(at + ' duplicate id: ' + safe(id));
    const deps = node?.depends_on;
    if (deps !== undefined && (!Array.isArray(deps) || !deps.every(name))) errors.push(at + ' invalid depends_on');
    const dependencies: string[] = Array.isArray(deps) ? deps.filter(name) : [];
    if (id) edges.set(id, dependencies);
    const files = workflow && graph && node && id && name(graph.workflow) ? relatedFiles(workflow, graph, node) : [];
    return {
      id: safe(id),
      related_files: files.length ? files : undefined,
      type: safe(node?.task_type),
      depends_on: dependencies.slice(0, 50).map(safe),
      ...(dependencies.length > 50 && { dependencyCount: dependencies.length }),
      agent: safe(node?.agent_file ?? node?.agent) || undefined,
      prompt_file: safe(node?.prompt_file) || undefined,
    };
  });
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(id: string) {
    if (done.has(id)) return;
    if (visiting.has(id)) {
      errors.push('Dependency cycle at ' + safe(id));
      return;
    }
    visiting.add(id);
    for (const dep of edges.get(id) ?? []) {
      if (!edges.has(dep)) errors.push(safe(id) + ' unknown dependency: ' + safe(dep));
      else visit(dep);
    }
    visiting.delete(id);
    done.add(id);
  }
  for (const id of edges.keys()) visit(id);
  const params = Object.keys(record(graph?.params) ?? {})
    .slice(0, 50)
    .map(safe);
  return diagnosticRows(
    { source: 'editor', workflow: safe(graph?.workflow), nodeCount: nodes.length, errorCount: errors.length },
    validate ? 'errors' : 'nodes',
    validate ? errors : summary,
    validate ? {} : { params },
  );
}

export function diagnosticRows(meta: object, key: string, rows: unknown[], extra: object = {}) {
  const base = { ...meta, ...extra, total: rows.length };
  const selected: unknown[] = [];
  let remaining = 7900 - JSON.stringify(base).length;
  for (const row of rows) {
    remaining -= JSON.stringify(row).length + 1;
    if (remaining < 0) break;
    selected.push(row);
  }
  const result = JSON.stringify({ ...base, [key]: selected, truncated: selected.length < rows.length });
  return result.length <= 8000 ? result : 'Diagnostic metadata exceeds the result limit';
}

export function workflowQueries({ workflow, source }: AgentRequest, allowed = new Set<string>()): AgentTool[] {
  return ['get_current_workflow', 'validate_workflow'].map(tool => ({
    name: tool,
    effect: 'read',
    parameters: {},
    description:
      tool === 'validate_workflow'
        ? 'Check editor Graph YAML syntax, node IDs, dependencies and cycles. Not runtime validation.'
        : 'Read current editor Graph YAML structure, unsaved edits and related_files candidates. Not a past run.',
    async execute() {
      if (!workflow || !/[.]ya?ml$/i.test(workflow)) return 'Open a Graph YAML workflow first';
      if (typeof source !== 'string' || Buffer.byteLength(source) > 2097152)
        return 'Editor source unavailable or over 2 MiB';
      try {
        if (tool === 'validate_workflow') return inspect(source, true);
        const result = inspect(source, false, workflow);
        if (result.startsWith('{')) {
          for (const node of JSON.parse(result).nodes ?? []) {
            for (const file of node.related_files ?? []) allowed.add(file);
          }
        }
        return result;
      } catch {
        return 'YAML could not be safely parsed';
      }
    },
  }));
}
