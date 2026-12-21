import type { NodeVerification } from '../shared/ideAgent';
import { mapEvent, type BackendEventPage, type BackendRun } from '../executionBackend/api';
import { backendRequest } from '../executionBackend/http';
import { eventPayloadRecord as record } from '../shared/run';
import { contextNode, readGraphSnapshot } from '../shared/runGraph';
import { GRAPH_WORKFLOW_FORMAT } from '../shared/protocol';
import { display } from './ideAgentDisplay';
import { diagnosticRows } from './ideAgentWorkflow';

function excerpt(value: unknown) {
  if (typeof value !== 'string') return undefined;
  if (/cookie|passwd|password|pwd\s*[:=]|-----BEGIN|user:.*@|(?:^|\s)\w+_KEY=/i.test(value)) return '••••';
  return display(value).slice(-600);
}

const visible = new Set(['node_history', 'process_output', 'process_exit', 'error', 'run_failed']);

export async function diagnose(run: BackendRun, input: Record<string, string>, check: () => void) {
  if (run.format !== GRAPH_WORKFLOW_FORMAT) return 'Requires a Graph YAML run';
  const url = '/api/v1/runs/' + encodeURIComponent(run.run_id);
  check();
  const state = await backendRequest<unknown>('GET', url + '/state');
  const graph = readGraphSnapshot(state);
  const raw = record(record(state)?.driver)?.nodes;
  const reasons = new Map<string, unknown>();
  if (Array.isArray(raw))
    for (const entry of raw) {
      const node = record(entry);
      if (typeof node?.id === 'string') reasons.set(node.id, node.failure_reason);
    }
  const meta = { run_id: run.run_id, status: run.status };
  if (!input.node_id) {
    const nodes = graph.nodes.map(node => ({
      id: display(node.id),
      type: display(node.type),
      status: display(node.status),
      attempts: node.attempts,
      elapsed: node.elapsed,
      dependencies: node.dependencies.map(display),
      failure: excerpt(reasons.get(node.id)),
    }));
    nodes.sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'));
    return diagnosticRows(meta, 'nodes', nodes);
  }
  const { node_id, attempt, offset } = input;
  const target = graph.nodes.find(n => n.id === node_id);
  if (!target) return 'Node not found in run';
  if (attempt === undefined) {
    const verification: NodeVerification['verification'] =
      target.status === 'failed'
        ? 'failed'
        : run.status === 'completed' && target.status === 'passed'
          ? 'passed'
          : ['pending', 'running', 'paused'].includes(run.status)
            ? 'pending'
            : 'inconclusive';
    return {
      verification,
      run_id: run.run_id,
      node_id: display(node_id).slice(0, 120),
      run_status: run.status,
      node_status: display(target.status).slice(0, 64),
      attempts: target.attempts,
      elapsed: target.elapsed,
    };
  }
  if (!/^(all|\d{1,6})$/.test(attempt) || !/^\d{1,6}$/.test(offset)) return 'Invalid attempt or offset';
  const sessions = new Map(graph.sessions);
  const rows: object[] = [];
  let cursor = '';
  let partial = true;
  for (let i = 0; i < 20; i++) {
    check();
    const params = new URLSearchParams({ limit: '200' });
    if (cursor) params.set('cursor', cursor);
    const page = await backendRequest<BackendEventPage>('GET', url + '/events?' + params);
    for (const rawEvent of page.events) {
      if (rawEvent.run_id !== run.run_id || !visible.has(rawEvent.event_type)) continue;
      const event = mapEvent(rawEvent);
      const data = record(event.payload);
      const owner = contextNode(event.context) || sessions.get(event.stepId ?? '') || data?.node_id;
      if (owner !== node_id) continue;
      const number = typeof data?.attempt === 'number' ? data.attempt : undefined;
      if (attempt !== 'all' && number !== Number(attempt)) continue;
      rows.push({
        event: event.id,
        type: event.type,
        attempt: number,
        status: excerpt(data?.status),
        exit: typeof data?.returncode === 'number' ? data.returncode : undefined,
        reason: excerpt(data?.failure_reason ?? data?.verify_reason),
        output: excerpt(data?.line ?? data?.message ?? data?.error ?? data?.output ?? event.payload),
      });
    }
    if (page.events.length < page.limit) {
      partial = false;
      break;
    }
    if (!page.next_cursor || page.next_cursor === cursor) break;
    cursor = page.next_cursor;
  }
  return diagnosticRows(
    { ...meta, node_id: display(node_id), attempt, offset: Number(offset), partial, matched: rows.length },
    'newestFirst',
    rows.reverse().slice(Number(offset)),
  );
}
