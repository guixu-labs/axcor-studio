import type { Run } from '../../shared/protocol';
export interface WorkflowItem {
  f: string;
  title: string;
  kind: 'yaml' | 'text' | 'py';
  run?: Run;
  seen: number;
  dirty: boolean;
  star: boolean;
}
export interface WorkflowDialogState {
  kind: 'open' | 'templates' | 'new' | 'example' | 'copy';
  source?: WorkflowItem;
}
export interface WorkflowPreferences {
  stars: string[];
  recent: Record<string, number>;
}
export function workflowItems(
  files: string[],
  prefs: WorkflowPreferences,
  runs: Run[],
  root: string,
  isDirty: (f: string) => boolean,
  source: (run: Run) => string | undefined,
): WorkflowItem[] {
  const latest = new Map<string, Run>();
  const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  for (const run of runs) {
    if (run.runtimeId === 'session') continue;
    const path = (source(run) || run.workflowVersion?.path)?.replaceAll('\\', '/');
    if (!path) continue;
    const f = path.startsWith(prefix) ? path.slice(prefix.length) : path.replace(/^\.\//, '');
    const other = latest.get(f);
    if (!other || Date.parse(run.createdAt) > Date.parse(other.createdAt)) latest.set(f, run);
  }
  const stars = new Set(prefs.stars);
  return files
    .map((f): WorkflowItem => {
      const run = latest.get(f);
      return {
        f,
        title:
          f
            .split('/')
            .at(-1)!
            .replace(/(?:\.workflow\.(?:md|py)|\.ya?ml)$/i, '') || f,
        kind: /\.md$/i.test(f) ? 'text' : /\.py$/i.test(f) ? 'py' : 'yaml',
        dirty: isDirty(f),
        star: stars.has(f),
        run,
        seen: Math.max(prefs.recent[f] || 0, run ? Date.parse(run.createdAt) || 0 : 0),
      };
    })
    .sort((a, b) => b.seen - a.seen || a.f.localeCompare(b.f));
}
