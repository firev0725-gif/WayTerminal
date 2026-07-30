import type {
  DiffLineKind,
  GitDiffHunk,
  GitDiffLine
} from '../../src-shared/git-workbench-contract';

export interface GitDiffSideBySideCell {
  kind: DiffLineKind;
  lineNumber: number | null;
  text: string;
}

export interface GitDiffSideBySideRow {
  kind: 'context' | 'change';
  old: GitDiffSideBySideCell | null;
  next: GitDiffSideBySideCell | null;
}

export interface GitDiffSideBySideHunk {
  header: string;
  rows: GitDiffSideBySideRow[];
}

export function buildSideBySideHunks(
  hunks: readonly GitDiffHunk[]
): GitDiffSideBySideHunk[] {
  return hunks.map((hunk) => ({
    header: hunk.header,
    rows: buildSideBySideRows(hunk.lines)
  }));
}

function buildSideBySideRows(
  lines: readonly GitDiffLine[]
): GitDiffSideBySideRow[] {
  const rows: GitDiffSideBySideRow[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line === undefined) {
      break;
    }
    if (line.kind === 'context') {
      rows.push({
        kind: 'context',
        old: toCell(line, line.oldLineNumber),
        next: toCell(line, line.newLineNumber)
      });
      cursor += 1;
      continue;
    }

    const block: GitDiffLine[] = [];
    while (
      cursor < lines.length &&
      lines[cursor]?.kind !== 'context'
    ) {
      const changedLine = lines[cursor];
      if (changedLine !== undefined) {
        block.push(changedLine);
      }
      cursor += 1;
    }
    const removed = block.filter((item) => item.kind === 'removed');
    const added = block.filter((item) => item.kind === 'added');
    const rowCount = Math.max(removed.length, added.length);
    for (let index = 0; index < rowCount; index += 1) {
      const oldLine = removed[index];
      const nextLine = added[index];
      rows.push({
        kind: 'change',
        old:
          oldLine === undefined
            ? null
            : toCell(oldLine, oldLine.oldLineNumber),
        next:
          nextLine === undefined
            ? null
            : toCell(nextLine, nextLine.newLineNumber)
      });
    }
  }

  return rows;
}

function toCell(
  line: GitDiffLine,
  lineNumber: number | null
): GitDiffSideBySideCell {
  return {
    kind: line.kind,
    lineNumber,
    text: line.text
  };
}
