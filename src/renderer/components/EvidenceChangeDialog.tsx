import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { EvidenceFileChange } from '../../shared/runEvidence';
import type { Messages } from '../i18n';

type Labels = Messages['evidence'];
type Line = { number: number; text: string; noNewline?: boolean };
type Row = { before?: Line; after?: Line; changed?: boolean };

// Existing reports store a unified patch, with context around changed lines.
function comparisonRows(diff: string): Row[] {
  const rows: Row[] = [];
  let before = 0;
  let after = 0;
  let inHunk = false;
  let removed: Line[] = [];
  let added: Line[] = [];
  let previousLines: Line[] = [];
  const appendChanges = (): void => {
    for (let index = 0; index < Math.max(removed.length, added.length); index += 1) {
      rows.push({ before: removed[index], after: added[index], changed: true });
    }
    removed = [];
    added = [];
  };

  for (const line of diff.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      appendChanges();
      before = Number(header[1]);
      after = Number(header[2]);
      inHunk = true;
    } else if (inHunk) {
      const text = line.slice(1).replace(/\r$/, '');
      switch (line[0]) {
        case '-':
          previousLines = [{ number: before++, text }];
          removed.push(previousLines[0]);
          break;
        case '+':
          previousLines = [{ number: after++, text }];
          added.push(previousLines[0]);
          break;
        case ' ':
          appendChanges();
          previousLines = [
            { number: before++, text },
            { number: after++, text },
          ];
          rows.push({ before: previousLines[0], after: previousLines[1] });
          break;
        case '\\':
          for (const previous of previousLines) previous.noNewline = true;
          break;
      }
    }
  }
  appendChanges();
  return rows;
}

// A normal modification patch may omit unchanged lines. Only format complete sides.
function jsonPreview(change: EvidenceFileChange, rows: Row[]) {
  if (!change.diff || !/\.json$/i.test(change.path) || change.diff.length > 256 * 1024) return;
  if (change.kind === 'modified' && !change.fullContext) return;
  const sides =
    change.kind === 'added'
      ? (['after'] as const)
      : change.kind === 'deleted'
        ? (['before'] as const)
        : (['before', 'after'] as const);
  try {
    return sides.map(side => {
      const source = rows.flatMap(row => row[side]?.text ?? []).join('\n');
      return JSON.stringify(JSON.parse(source), null, 2);
    });
  } catch {
    return;
  }
}

function LineCell({
  line,
  tone,
  noNewline,
}: {
  line?: Line;
  tone?: 'removed' | 'added';
  noNewline: string;
}): JSX.Element {
  return (
    <td className={line && tone ? 'change-line change-line-' + tone : 'change-line'}>
      {line && (
        <>
          <span className="change-line-number" aria-hidden="true">
            {line.number}
          </span>
          <code>{line.text}</code>
          {line.noNewline && <span className="change-line-note">{noNewline}</span>}
        </>
      )}
    </td>
  );
}

export function EvidenceChangeDialog({
  change,
  labels,
  onClose,
}: {
  change: EvidenceFileChange;
  labels: Labels;
  onClose: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [limit, setLimit] = useState(500);
  const rows = useMemo(() => (change.diff ? comparisonRows(change.diff) : []), [change.diff]);
  const json = useMemo(() => jsonPreview(change, rows), [change, rows]);
  const hasBefore = change.kind !== 'added';
  const hasAfter = change.kind !== 'deleted';

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog className="workbench-dialog change-dialog" ref={dialog} aria-labelledby={heading} onClose={onClose}>
      <header className="change-dialog-header">
        <div>
          <p>{labels.fileChange[change.kind]}</p>
          <h2 id={heading}>{change.path}</h2>
        </div>
        <form method="dialog">
          <button type="submit" className="secondary-button">
            {labels.isolationHelpClose}
          </button>
        </form>
      </header>
      {json && (
        <details className="json-preview">
          <summary>{labels.jsonPreview}</summary>
          <div>
            {json.map((text, i) => (
              <section key={i}>
                <strong>{hasBefore && !i ? labels.changeBefore : labels.changeAfter}</strong>
                <pre>{text}</pre>
              </section>
            ))}
          </div>
        </details>
      )}
      {change.modeChanged && <p className="change-dialog-note">{labels.modeChanged}</p>}
      {rows.length ? (
        <>
          {hasBefore && hasAfter && <p className="change-dialog-note">{labels.changeContext}</p>}
          <div className="change-dialog-scroll" tabIndex={0} role="region" aria-label={labels.changePreview}>
            <table className="change-table">
              <thead>
                <tr>
                  {hasBefore && <th scope="col">{labels.changeBefore}</th>}
                  {hasAfter && <th scope="col">{labels.changeAfter}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((row, index) => (
                  <tr key={index}>
                    {hasBefore && (
                      <LineCell
                        line={row.before}
                        tone={row.changed ? 'removed' : undefined}
                        noNewline={labels.noNewline}
                      />
                    )}
                    {hasAfter && (
                      <LineCell
                        line={row.after}
                        tone={row.changed ? 'added' : undefined}
                        noNewline={labels.noNewline}
                      />
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {limit < rows.length && (
              <button className="secondary-button change-more" type="button" onClick={() => setLimit(limit + 500)}>
                {labels.moreChangeLines}
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="change-dialog-note">
          {change.omitted
            ? labels.omitted[change.omitted]
            : change.diff
              ? labels.changeUnavailable
              : labels.emptyDiff}
        </p>
      )}
    </dialog>
  );
}
