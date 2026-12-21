import { randomUUID } from 'node:crypto';
import type { RelatedPatchReview, RelatedDraft } from '../shared/ideAgent';
import type { WorkspaceFile } from '../shared/workspace';
import type { AgentTool } from './ideAgentTurn';

export interface ApprovedExcerpt {
  file: string;
  snapshot: WorkspaceFile;
  start: number;
  end: number;
  excerpt: string;
}

export interface RelatedProposal {
  review: RelatedPatchReview;
  resolve(): Promise<RelatedDraft>;
}

export function relatedPatch(
  workflow: string | undefined,
  approved: ApprovedExcerpt[],
  read: (file: string) => Promise<WorkspaceFile>,
  valid: () => boolean,
  preview: (proposal: RelatedProposal) => void,
): AgentTool {
  let proposed = false;
  return {
    name: 'propose_related_file_patch',
    effect: 'read',
    parameters: {
      path: { type: 'string' },
      start_line: { type: 'string' },
      end_line: { type: 'string' },
      lines: { type: 'string' },
    },
    description:
      'Only for requested edits to a related script, prompt or config. First call get_current_workflow and ' +
      'read_workspace_file in this turn. Replace inclusive whole lines within one approved unredacted excerpt. ' +
      'Use 1-based start_line and end_line strings. lines is a JSON array encoded as a string of replacement ' +
      'lines without numbers or newlines, [] deletes. One preview per turn. Never claim applied, saved or run.',
    async execute({ path: file, start_line, end_line, lines }, signal) {
      if (proposed) return 'A preview already exists for this turn.';
      if (!workflow || !valid() || signal.aborted) return 'cancelled';
      if (file.normalize().toLowerCase() === workflow.normalize().toLowerCase())
        return 'Use propose_workflow_patch for the current workflow.';
      const start = Number(start_line),
        end = Number(end_line);
      if (![start_line, end_line].every(value => /^[1-9]\d{0,5}$/.test(value)) || end < start)
        return 'Expected an inclusive range of positive line numbers.';
      const part = [...approved].reverse().find(item => item.file === file && item.start <= start && item.end >= end);
      if (!part) return 'Read this range with read_workspace_file and obtain approval first.';
      const { snapshot } = part;
      const source = snapshot.content;
      const eol = source.includes('\r\n') ? '\r\n' : '\n';
      const rows = source.split(eol);
      if (source.startsWith('\uFEFF') || rows.some(row => /[\r\n]/.test(row)))
        return 'Unsupported BOM or inconsistent line endings.';
      const finalNewline = source.endsWith('\n');
      if (finalNewline) rows.pop();
      const original = rows.slice(start - 1, end);
      const visible = part.excerpt.split('\n');
      if (
        original.some(
          (line, i) => line.includes('••••') || visible[start - part.start + i] !== start + i + '  ' + line,
        )
      )
        return 'Redacted lines cannot be edited.';
      let edits: unknown;
      try {
        edits = JSON.parse(lines);
      } catch {
        return 'Expected a JSON array of strings.';
      }
      if (
        !Array.isArray(edits) ||
        edits.length > 60 ||
        edits.some(
          line =>
            typeof line !== 'string' ||
            /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069\uFEFF]/u.test(line.replaceAll('\t', '')) ||
            line.includes('••••') ||
            /-----BEGIN .*PRIVATE KEY-----/i.test(line),
        )
      )
        return 'Use up to 60 plain text lines without control characters or redaction markers.';
      rows.splice(start - 1, original.length, ...edits);
      const next = rows.join(eol) + (finalNewline && rows.length ? eol : '');
      if (!next.trim() || next === source || Buffer.byteLength(next) > 256 * 1024)
        return 'Expected a change leaving a nonempty file up to 256 KiB.';
      // Only show changed lines. Adjacent context can contain secrets excluded from the excerpt.
      const diff = [
        '--- a/' + file,
        '+++ b/' + file,
        `@@ -${start},${original.length} +${edits.length ? start : start - 1},${edits.length} @@`,
        ...original.map(line => '-' + line),
        ...edits.map(line => '+' + line),
      ].join('\n');
      proposed = true;
      preview({
        review: { type: 'related-patch', workflow, file, diff, token: randomUUID() },
        async resolve() {
          if (!valid()) throw Error('Stale preview');
          const latest = await read(file);
          if (!valid() || latest.content !== source || latest.version !== snapshot.version)
            throw Error('Stale preview');
          return { file, before: source, next, version: latest.version };
        },
      });
      return 'Preview prepared. User must review and apply to the editor draft after this reply.';
    },
  };
}
