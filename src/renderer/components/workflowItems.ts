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
  pins?: string[];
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
  for (const run of runs) {
    const f = workflowFile(run, root, source(run));
    if (!f) continue;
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
            .replace(/(?:\.workflow\.(?:md|py|ya?ml)|\.ya?ml)$/i, '') || f,
        kind: /\.md$/i.test(f) ? 'text' : /\.py$/i.test(f) ? 'py' : 'yaml',
        dirty: isDirty(f),
        star: stars.has(f),
        run,
        seen: Math.max(prefs.recent[f] || 0, run ? Date.parse(run.createdAt) || 0 : 0),
      };
    })
    .sort((a, b) => b.seen - a.seen || a.f.localeCompare(b.f));
}

export function workflowFile(run: Run, root: string, source?: string) {
  const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  if (run.runtimeId === 'session') return;
  const path = (source || run.workflowVersion?.path)?.replaceAll('\\', '/');
  if (!path) return;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path.replace(/^\.\//, '');
}
