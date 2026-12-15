import type { ArtifactRules } from '../../shared/runEvidence';
export type { ArtifactRules };
export { readArtifactRules } from '../../shared/artifactRules';

// Match a path by segments. A single star never crosses a directory boundary.
function matches(pattern: string, path: string) {
  const parts = pattern.replace(/^\.\//, '').split('/');
  let reachable = new Set([0]);
  const names = path.split('/');
  for (const part of parts) {
    const next = new Set<number>();
    if (part === '**') {
      for (let i = Math.min(...reachable); i <= names.length; i++) next.add(i);
    } else {
      const tokens = part.split('*');
      for (const index of reachable) {
        const name = names[index];
        if (name === undefined) continue;
        const start = tokens[0],
          end = tokens.at(-1)!;
        if (
          tokens.length === 1
            ? name === part
            : name.startsWith(start) && name.endsWith(end) && name.length >= start.length + end.length
        ) {
          let offset = start.length;
          if (
            tokens.slice(1, -1).every(token => {
              const pos = name.indexOf(token, offset);
              offset = pos + token.length;
              return pos >= 0 && offset <= name.length - end.length;
            })
          )
            next.add(index + 1);
        }
      }
    }
    if (!next.size) return false;
    reachable = next;
  }
  return reachable.has(names.length);
}

export function artifactKind(file: { path: string; kind: string }, rules?: ArtifactRules) {
  const path = file.path;
  if (
    file.kind !== 'deleted' &&
    !rules?.exclude.some(rule => matches(rule, path)) &&
    (rules?.include.length
      ? rules.include.some(rule => matches(rule, path))
      : /^(outputs?|reports?|artifacts?|dist)\//i.test(path))
  )
    return 'deliverable';
  if (/^(\.workflow|\.axcor|\.git)(\/|$)/.test(path)) return 'internal';
  if (/^(\.claude|\.opencode|\.codex)(\/|$)|\.(ya?ml|json|toml|ini)$/i.test(path)) return 'config';
  return 'source';
}

export function deliverables(changes: { path: string; kind: string }[], rules?: ArtifactRules) {
  return changes.filter(file => artifactKind(file, rules) === 'deliverable').length;
}
