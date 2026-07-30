import type {
  ChangeEntry,
  ChangeKind,
  GitDiffHunk,
  GitDiffLine
} from '../../src-shared/git-workbench-contract';

/**
 * Raised when git's machine-readable output does not match what this parser
 * understands. It is never recoverable by guessing: an unparsed record would
 * mean silently hiding part of the working tree from the user.
 */
export class GitPorcelainParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitPorcelainParseError';
  }
}

export interface PorcelainStatus {
  /** Null when HEAD is detached or the repository has no commits yet. */
  branch: string | null;
  entries: ChangeEntry[];
}

const BRANCH_HEAD_PREFIX = '# branch.head ';
const DETACHED_HEAD = '(detached)';

/**
 * Parses `git status --porcelain=v2 -z --branch --untracked-files=all`.
 *
 * `-z` matters for correctness, not just convenience: LF-terminated porcelain
 * is ambiguous for paths containing newlines, and v2 quotes such paths only
 * when `core.quotepath` is on — which this codebase turns off to keep non-ASCII
 * paths readable. NUL termination removes the ambiguity entirely.
 */
export function parsePorcelainStatus(stdout: string): PorcelainStatus {
  const fields = stdout.split('\0');
  const entries: ChangeEntry[] = [];
  let branch: string | null = null;
  let index = 0;

  while (index < fields.length) {
    const record = fields[index];
    index += 1;
    if (record === undefined || record.length === 0) {
      continue;
    }

    if (record.startsWith('#')) {
      if (record.startsWith(BRANCH_HEAD_PREFIX)) {
        const head = record.slice(BRANCH_HEAD_PREFIX.length);
        branch = head === DETACHED_HEAD ? null : head;
      }
      continue;
    }

    const marker = record[0];
    if (marker === '1') {
      entries.push(...parseOrdinaryEntry(record, null));
      continue;
    }
    if (marker === '2') {
      // A type-2 record spends one extra NUL-delimited field on its rename
      // or copy source, so the cursor must advance past it here.
      const originalPath = fields[index];
      index += 1;
      if (originalPath === undefined || originalPath.length === 0) {
        throw new GitPorcelainParseError(
          'Renamed porcelain entry is missing its source path'
        );
      }
      entries.push(...parseRenamedEntry(record, originalPath));
      continue;
    }
    if (marker === 'u') {
      entries.push(parseUnmergedEntry(record));
      continue;
    }
    if (marker === '?') {
      entries.push({
        path: fieldRest(record, 1, '?'),
        originalPath: null,
        group: 'untracked',
        changeKind: 'untracked'
      });
      continue;
    }
    if (marker === '!') {
      // Ignored paths are only reported with --ignored, which is never passed.
      continue;
    }
    throw new GitPorcelainParseError(
      `Unrecognised porcelain v2 record type: ${marker ?? '(empty)'}`
    );
  }

  return { branch, entries };
}

/**
 * `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>`
 *
 * X is the index status and Y the working-tree status, so one file can produce
 * one entry per Staging Group. That is deliberate: without hunk staging, a
 * partially staged file must not be collapsed into a single synthetic state.
 */
function parseOrdinaryEntry(
  record: string,
  originalPath: string | null
): ChangeEntry[] {
  const { tokens, rest } = splitFixedTokens(record, 8, '1');
  return stagedAndUnstaged(tokens[1], rest, originalPath);
}

/** `2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>` */
function parseRenamedEntry(
  record: string,
  originalPath: string
): ChangeEntry[] {
  const { tokens, rest } = splitFixedTokens(record, 9, '2');
  return stagedAndUnstaged(tokens[1], rest, originalPath);
}

/** `u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>` */
function parseUnmergedEntry(record: string): ChangeEntry {
  const { rest } = splitFixedTokens(record, 10, 'u');
  return {
    path: rest,
    originalPath: null,
    group: 'unstaged',
    changeKind: 'conflicted'
  };
}

function stagedAndUnstaged(
  xy: string | undefined,
  path: string,
  originalPath: string | null
): ChangeEntry[] {
  if (xy === undefined || xy.length !== 2) {
    throw new GitPorcelainParseError(
      `Porcelain entry has a malformed status field: ${String(xy)}`
    );
  }
  const indexStatus = xy[0];
  const worktreeStatus = xy[1];
  const entries: ChangeEntry[] = [];

  if (indexStatus !== undefined && indexStatus !== '.') {
    entries.push({
      path,
      // The rename is recorded in the index, so only the staged entry carries
      // a source path; the working-tree side describes the new path alone.
      originalPath,
      group: 'staged',
      changeKind: toChangeKind(indexStatus)
    });
  }
  if (worktreeStatus !== undefined && worktreeStatus !== '.') {
    entries.push({
      path,
      originalPath: null,
      group: 'unstaged',
      changeKind: toChangeKind(worktreeStatus)
    });
  }
  if (entries.length === 0) {
    throw new GitPorcelainParseError(
      `Porcelain entry reports no change on either side: ${xy}`
    );
  }
  return entries;
}

function toChangeKind(status: string): ChangeKind {
  switch (status) {
    case 'M':
      return 'modified';
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'T':
      return 'type-changed';
    case 'U':
      return 'conflicted';
    default:
      throw new GitPorcelainParseError(
        `Unrecognised porcelain status character: ${status}`
      );
  }
}

/**
 * Splits the leading fixed-width tokens off a porcelain record and returns the
 * remainder verbatim. Paths may contain spaces, so the tail is never tokenised.
 */
function splitFixedTokens(
  record: string,
  tokenCount: number,
  recordType: string
): { tokens: string[]; rest: string } {
  const tokens: string[] = [];
  let cursor = 0;
  for (let taken = 0; taken < tokenCount; taken += 1) {
    const next = record.indexOf(' ', cursor);
    if (next === -1) {
      throw new GitPorcelainParseError(
        `Porcelain type-${recordType} record ended after ${taken} of ${tokenCount} fields`
      );
    }
    tokens.push(record.slice(cursor, next));
    cursor = next + 1;
  }
  const rest = record.slice(cursor);
  if (rest.length === 0) {
    throw new GitPorcelainParseError(
      `Porcelain type-${recordType} record has an empty path`
    );
  }
  return { tokens, rest };
}

function fieldRest(
  record: string,
  tokenCount: number,
  recordType: string
): string {
  return splitFixedTokens(record, tokenCount, recordType).rest;
}

export interface NumstatSummary {
  binary: boolean;
  addedLines: number;
  deletedLines: number;
}

/**
 * Parses the first record of `git diff --numstat -z`.
 *
 * Binary detection goes through numstat rather than the unified diff because
 * the diff's "Binary files ... differ" line is localised, while numstat's `-`
 * markers are not. It also runs before the full diff is read, so an oversized
 * diff can be refused without ever loading it into memory.
 *
 * Returns null when the path has no diff in the requested direction.
 */
export function parseNumstat(stdout: string): NumstatSummary | null {
  const fields = stdout.split('\0');
  const record = fields.find((field) => field.length > 0);
  if (record === undefined) {
    return null;
  }
  const parts = record.split('\t');
  const added = parts[0];
  const deleted = parts[1];
  if (added === undefined || deleted === undefined) {
    throw new GitPorcelainParseError(
      `Malformed numstat record: ${record}`
    );
  }
  if (added === '-' && deleted === '-') {
    return { binary: true, addedLines: 0, deletedLines: 0 };
  }
  const addedLines = Number.parseInt(added, 10);
  const deletedLines = Number.parseInt(deleted, 10);
  if (Number.isNaN(addedLines) || Number.isNaN(deletedLines)) {
    throw new GitPorcelainParseError(
      `Numstat record has non-numeric counts: ${record}`
    );
  }
  return { binary: false, addedLines, deletedLines };
}

const HUNK_HEADER =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/u;
const COMBINED_HUNK_HEADER = /^@@@+ /u;

/**
 * Parses unified `git diff` output for a single path into hunks.
 *
 * Every line carries both side line numbers even though the first slice renders
 * one inline column, so a later side-by-side toggle is a rendering change only.
 */
export function parseUnifiedDiff(stdout: string): GitDiffHunk[] {
  const hunks: GitDiffHunk[] = [];
  let current: GitDiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of stdout.split('\n')) {
    if (COMBINED_HUNK_HEADER.test(raw)) {
      // An unmerged path produces a combined diff (`@@@`) whose per-parent
      // two-character markers are a different format. The first slice has no
      // Merge Conflict editor, so refuse explicitly rather than mis-render it.
      throw new GitPorcelainParseError(
        'Combined diffs for unmerged paths are not supported'
      );
    }
    if (raw.startsWith('diff --git ')) {
      // Start of another file section: rename detection can emit more than one
      // even for a single pathspec. Close the current hunk instead of reading
      // the next preamble as diff content.
      current = null;
      continue;
    }
    const header = HUNK_HEADER.exec(raw);
    if (header !== null) {
      current = { header: raw, lines: [] };
      hunks.push(current);
      oldLine = Number.parseInt(header.groups?.oldStart ?? '0', 10);
      newLine = Number.parseInt(header.groups?.newStart ?? '0', 10);
      continue;
    }
    if (current === null) {
      // Everything before the first hunk is file-level preamble
      // (`diff --git`, `index`, `---`, `+++`, mode changes).
      continue;
    }
    // "\ No newline at end of file" annotates the preceding line rather than
    // adding one, and an empty trailing element is an artefact of the split.
    if (raw.startsWith('\\') || raw.length === 0) {
      continue;
    }

    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === '+') {
      current.lines.push(diffLine('added', text, null, newLine));
      newLine += 1;
      continue;
    }
    if (marker === '-') {
      current.lines.push(diffLine('removed', text, oldLine, null));
      oldLine += 1;
      continue;
    }
    if (marker === ' ') {
      current.lines.push(diffLine('context', text, oldLine, newLine));
      oldLine += 1;
      newLine += 1;
      continue;
    }
    throw new GitPorcelainParseError(
      `Unrecognised unified diff line marker: ${JSON.stringify(marker)}`
    );
  }

  return hunks;
}

function diffLine(
  kind: GitDiffLine['kind'],
  text: string,
  oldLineNumber: number | null,
  newLineNumber: number | null
): GitDiffLine {
  return { kind, text, oldLineNumber, newLineNumber };
}
