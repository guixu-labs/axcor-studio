export type Line = { number: number; text: string; noNewline?: boolean };
export type Row = { before?: Line; after?: Line; changed?: boolean };

// Existing reports store a unified patch, with context around changed lines.
export function comparisonRows(diff: string): Row[] {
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
