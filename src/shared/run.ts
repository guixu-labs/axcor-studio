import type { Run, RunEvent } from './protocol';

export const isTerminalRun = (run: Run): boolean => ['failed', 'completed', 'cancelled'].includes(run.status);

export const runEventKey = (event: RunEvent): string => `${event.source ?? ''}:${event.id}`;

// Controller 1.2.1 logs Python prompt[:200], which counts Unicode code points, not UTF-16 units.
export function isQueryPreview(text: unknown): text is string {
  return typeof text === 'string' && text.length >= 200 && text.length <= 400 && [...text].length === 200;
}

const subagentTools = new Set(['agent', 'task', 'spawn_agent']);

export const isSubagentTool = (name: unknown): boolean =>
  typeof name === 'string' && subagentTools.has(name.toLowerCase());

export function eventPayloadRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function toolArgumentRecord(input: unknown, argument: unknown): Record<string, unknown> | undefined {
  const fields = eventPayloadRecord(input) ?? eventPayloadRecord(argument);
  if (fields) return fields;
  const serialized = typeof input === 'string' ? input : argument;
  if (typeof serialized !== 'string' || !serialized.trimStart().startsWith('{')) return undefined;
  try {
    return eventPayloadRecord(JSON.parse(serialized));
  } catch {
    return undefined;
  }
}
