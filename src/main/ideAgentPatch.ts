import { isDeepStrictEqual } from 'node:util';
import { isScalar, isAlias, isMap, isSeq, parseDocument, visit } from 'yaml';
import { diffText } from '../executionBackend/evidenceSnapshot';
import type { AgentRequest, PatchReview } from '../shared/ideAgent';
import { eventPayloadRecord as record } from '../shared/run';
import type { AgentTool } from './ideAgentTurn';
import { inspect } from './ideAgentWorkflow';

class InvalidGraph extends Error {}

function prerequisites(value: unknown): Set<string> {
  return new Set(Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);
}

function buildPatch(workflow: string, source: string, changes: string): PatchReview {
  const edits = JSON.parse(changes);
  if (!Array.isArray(edits) || !edits.length || edits.length > 20) throw Error();
  const doc = parseDocument(source, { prettyErrors: false });
  const nodes = doc.get('nodes');
  if (doc.errors.length || doc.warnings.length || !isSeq(nodes) || !nodes.items.every(isMap)) throw Error();
  visit(doc, (_, node) => {
    if (
      isScalar(node) &&
      typeof node.value === 'number' &&
      !Number.isSafeInteger(node.value) &&
      Number.isInteger(node.value)
    )
      throw Error();
    if (isAlias(node) || (node && typeof node === 'object' && 'anchor' in node && node.anchor)) throw Error();
  });
  const before = doc.toJS();
  const touched = new Set<string>();
  const actions: PatchReview['actions'] = [];
  for (const edit of edits) {
    const { op, id, fields } = edit;
    if (typeof id !== 'string' || !id.trim() || touched.has(id) || !['add', 'update', 'remove'].includes(op))
      throw Error();
    touched.add(id);
    const matches = nodes.items.filter(node => isMap(node) && node.get('id') === id);
    if (matches.length !== (op === 'add' ? 0 : 1)) throw Error();
    const old = prerequisites(before.nodes.find((node: { id: string }) => node.id === id)?.depends_on);
    if (op === 'remove') {
      if (fields !== undefined) throw Error();
      nodes.delete(nodes.items.indexOf(matches[0]));
    } else {
      if (
        !record(fields) ||
        !Object.keys(fields).length ||
        Object.keys(fields).some(
          k => !/^([a-z][a-z0-9_]*)$/.test(k) || ['id', 'constructor', 'prototype'].includes(k),
        )
      )
        throw Error();
      if (op === 'add') nodes.add(doc.createNode({ id, ...fields }));
      else {
        const target = matches[0];
        if (!isMap(target)) throw Error();
        for (const [key, value] of Object.entries(fields)) target.set(key, doc.createNode(value));
      }
    }
    const updated = op === 'update' && !Object.hasOwn(fields, 'depends_on') ? old : prerequisites(fields?.depends_on);
    actions.push({
      op,
      id,
      added: [...updated].filter(dep => !old.has(dep)),
      removed: [...old].filter(dep => !updated.has(dep)),
    });
  }
  const expected = doc.toJS();
  if (isDeepStrictEqual(before, expected)) throw Error();
  let next = doc.toString({ lineWidth: 0 });
  if (source.startsWith('\uFEFF')) next = '\uFEFF' + next;
  if (source.includes('\r\n')) next = next.replaceAll('\n', '\r\n');
  if (Buffer.byteLength(next) > 2097152 || !isDeepStrictEqual(expected, parseDocument(next).toJS())) throw Error();
  const validation = JSON.parse(inspect(next, true));
  if (validation.errorCount !== 0) throw new InvalidGraph(JSON.stringify(validation.errors?.slice(0, 5)));
  const diff = diffText(workflow, source, next);
  if (diff.length > 64000 || diff.split('\n').length > 1200) throw Error();
  return { type: 'patch', workflow, next, diff, actions };
}

export function workflowPatch(request: AgentRequest, preview: (patch: PatchReview) => void): AgentTool {
  let proposed = false;
  return {
    name: 'propose_workflow_patch',
    effect: 'read',
    parameters: { changes: { type: 'string' } },
    description:
      'Only for requested edits. Inspect current Graph YAML first. Preview one batch without applying it. ' +
      'changes is a JSON array encoded as a string, up to 20 distinct node ids. ' +
      'Examples: [{"op":"update","id":"test","fields":{"depends_on":["build"]}},' +
      '{"op":"add","id":"build","fields":{"task_type":"bash","command":"make"}},{"op":"remove","id":"old"}]. ' +
      'Updates replace specified fields only. Never claim saved or applied. Do not start a run.',
    async execute({ changes }) {
      if (proposed) return 'A preview already exists for this turn.';
      const { workflow, source } = request;
      if (
        !workflow ||
        !/[.]ya?ml$/i.test(workflow) ||
        typeof source !== 'string' ||
        Buffer.byteLength(source) > 2097152
      )
        return 'Open a Graph YAML editor up to 2 MiB first.';
      try {
        const patch = buildPatch(workflow, source, changes);
        proposed = true;
        preview(patch);
        return 'Preview prepared. Static checks passed. User must review and apply to the draft after this reply.';
      } catch (error) {
        if (error instanceof InvalidGraph) return 'No preview. Fix graph errors: ' + error.message.slice(0, 2000);
        return 'No preview. Check YAML, unique target IDs, fields and dependencies. Avoid aliases and large diffs.';
      }
    },
  };
}
