import { parse } from 'yaml';
import type { ArtifactRules } from './runEvidence';

export function readArtifactRules(text: string): ArtifactRules | undefined {
  try {
    const rules = parse(text, { maxAliasCount: 20 })?.artifacts;
    if (!rules || typeof rules !== 'object') return;
    const list = (items: unknown) =>
      Array.isArray(items)
        ? items.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 256).slice(0, 64)
        : [];
    return { include: list(rules.include), exclude: list(rules.exclude) };
  } catch {
    return;
  }
}

export function customRunName(label?: string | null, program?: string | null) {
  const name = label?.trim();
  if (!name || name === program || name === program?.split(/[\\/]/).pop()) return;
  return name;
}
