import { eventPayloadRecord as record } from './run';

export interface GraphSnapshot {
  nodes: GraphNode[];
  sessions: [string, string][];
}

export function contextNode(context?: string | null): string | undefined {
  return context?.startsWith('node=') ? context.slice(5).replace(/\/(verify|report|verdict)$/, '') : undefined;
}

export function readGraphSnapshot(state: unknown): GraphSnapshot {
  const data = record(state);
  const driver = record(data?.driver);
  const sessions = new Map<string, string>();
  for (const item of array(driver?.nodes)) {
    const node = record(item);
    if (typeof node?.workflow_controller_session_id === 'string' && typeof node.id === 'string') {
      sessions.set(node.workflow_controller_session_id, node.id);
    }
  }
  for (const item of array(data?.sessions)) {
    const session = record(item);
    const id = typeof session?.context === 'string' && contextNode(session.context);
    if (id && typeof session?.session_id === 'string') sessions.set(session.session_id, id);
  }
  return { nodes: readGraph(driver), sessions: [...sessions] };
}

export interface GraphNode {
  id: string;
  status: string;
  type: string;
  attempts: number;
  elapsed?: string;
  detail: string;
  dependencies: string[];
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function readGraph(value: unknown): GraphNode[] {
  const graph = record(value);
  const nodes = new Map<string, GraphNode>();
  for (const item of array(graph?.nodes)) {
    const node = record(item);
    if (!node || typeof node.id !== 'string' || !node.id) continue;
    const type = node.display_type ?? node.task_type;
    const detail = [node.task_description, node.failure_reason, node.output]
      .filter(part => typeof part === 'string' && part)
      .join('\n');
    const start = typeof node.started_at === 'string' ? Date.parse(node.started_at) : NaN;
    const end =
      typeof node.finished_at === 'string'
        ? Date.parse(node.finished_at)
        : node.status === 'running'
          ? Date.now()
          : NaN;
    const seconds = Math.floor((end - start) / 1000);
    const elapsed =
      seconds >= 0
        ? [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
        : undefined;
    nodes.set(node.id, {
      elapsed,
      id: node.id,
      type: typeof type === 'string' ? type : '',
      status: typeof node.status === 'string' ? node.status : 'pending',
      attempts: typeof node.attempts === 'number' ? node.attempts : 0,
      detail,
      dependencies: array(node.depends_on).filter((id): id is string => typeof id === 'string'),
    });
  }
  for (const item of array(graph?.edges)) {
    const edge = record(item);
    if (typeof edge?.from === 'string' && typeof edge.to === 'string') {
      nodes.get(edge.to)?.dependencies.push(edge.from);
    }
  }
  for (const node of nodes.values()) {
    node.dependencies = [...new Set(node.dependencies)].filter(id => nodes.has(id) && id !== node.id);
  }
  return [...nodes.values()];
}
