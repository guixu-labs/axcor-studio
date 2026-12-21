import { flowKey, resolveWorkflow, type FrozenBaseline } from '../../shared/personalBaseline';
export { flowKey, resolveWorkflow };

interface RowKey {
  key: string;
  id: string;
  workflow: string;
  timestamp: number;
}
export interface Baseline extends FrozenBaseline {
  name: string;
}
export interface Preferences {
  sequences: Record<string, number>;
  numbers: Record<string, number>;
  favorites: string[];
  archived: string[];
  aliases: Record<string, string>;
  baselines: Record<string, Baseline>;
  history: Record<string, Baseline[]>;
}
export function defaults(): Preferences {
  return { sequences: {}, numbers: {}, favorites: [], archived: [], aliases: {}, baselines: {}, history: {} };
}
export function numberRows(prefs: Preferences, rows: RowKey[]) {
  const sequences = { ...prefs.sequences },
    numbers = { ...prefs.numbers };
  let changed = false;
  for (const row of [...rows].sort((a, b) => a.timestamp - b.timestamp || a.key.localeCompare(b.key))) {
    const k = flowKey(resolveWorkflow(prefs, row.workflow));
    const id = flowKey(row.id);
    if (!numbers[id]) {
      numbers[id] = (sequences[k] ?? 0) + 1;
      changed = true;
    }
    if (numbers[id] > (sequences[k] ?? 0)) {
      sequences[k] = numbers[id];
      changed = true;
    }
  }
  return changed ? { ...prefs, sequences, numbers } : prefs;
}
export function replaceBaseline(prefs: Preferences, path: string, next?: Baseline) {
  const k = flowKey(path);
  const { baselines, history } = prefs;
  const previous = baselines[k];
  const updated = { ...baselines };
  if (next) updated[k] = next;
  else delete updated[k];
  return {
    ...prefs,
    baselines: updated,
    history: previous ? { ...history, [k]: [...(history[k] ?? []), previous] } : history,
  };
}

export function linkWorkflow(prefs: Preferences, from: string, to: string) {
  const aliases = { ...prefs.aliases };
  const source = resolveWorkflow(prefs, from);
  if (to === from) delete aliases[flowKey(from)];
  else aliases[flowKey(from)] = resolveWorkflow(prefs, to);
  if (source === from && to !== from) {
    for (const [key, value] of Object.entries(aliases)) if (value === from) aliases[key] = aliases[flowKey(from)];
  }
  return { ...prefs, aliases };
}

export function median(values: number[]) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
