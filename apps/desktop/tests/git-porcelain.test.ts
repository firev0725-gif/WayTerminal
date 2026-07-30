import { describe, expect, test } from 'vitest';

import {
  GitPorcelainParseError,
  parseNumstat,
  parsePorcelainStatus,
  parseUnifiedDiff
} from '../src-main/git/git-porcelain';
import { changeEntrySchema } from '../src-shared/git-workbench-contract';

/**
 * Records are NUL-terminated under `-z`, so every fixture below ends each
 * record with `\0` exactly as git writes it. Building them by hand keeps the
 * parser's format contract explicit and independent of the installed git.
 */
function porcelain(...records: string[]): string {
  return records.map((record) => `${record}\0`).join('');
}

describe('parsePorcelainStatus branch header', () => {
  test('reads the current branch', () => {
    const status = parsePorcelainStatus(
      porcelain('# branch.oid abc123', '# branch.head feat/git-workbench')
    );

    expect(status.branch).toBe('feat/git-workbench');
    expect(status.entries).toEqual([]);
  });

  test('reports a detached HEAD as no branch', () => {
    const status = parsePorcelainStatus(
      porcelain('# branch.head (detached)')
    );

    expect(status.branch).toBeNull();
  });

  test('ignores unrelated header records', () => {
    const status = parsePorcelainStatus(
      porcelain(
        '# branch.upstream origin/main',
        '# branch.ab +2 -1',
        '# branch.head main'
      )
    );

    expect(status.branch).toBe('main');
  });
});

describe('parsePorcelainStatus Staging Group split', () => {
  test('a staged-only change yields one staged entry', () => {
    const status = parsePorcelainStatus(
      porcelain('1 M. N... 100644 100644 100644 aaa bbb src/a.ts')
    );

    expect(status.entries).toEqual([
      {
        path: 'src/a.ts',
        originalPath: null,
        group: 'staged',
        changeKind: 'modified'
      }
    ]);
  });

  test('an unstaged-only change yields one unstaged entry', () => {
    const status = parsePorcelainStatus(
      porcelain('1 .M N... 100644 100644 100644 aaa bbb src/a.ts')
    );

    expect(status.entries).toEqual([
      {
        path: 'src/a.ts',
        originalPath: null,
        group: 'unstaged',
        changeKind: 'modified'
      }
    ]);
  });

  test('a partially staged file yields one entry per group', () => {
    // The first slice has no hunk staging, so this must stay visible as two
    // rows rather than collapsing into one synthetic state.
    const status = parsePorcelainStatus(
      porcelain('1 MM N... 100644 100644 100644 aaa bbb src/a.ts')
    );

    expect(status.entries).toEqual([
      {
        path: 'src/a.ts',
        originalPath: null,
        group: 'staged',
        changeKind: 'modified'
      },
      {
        path: 'src/a.ts',
        originalPath: null,
        group: 'unstaged',
        changeKind: 'modified'
      }
    ]);
  });

  test('maps every documented status character', () => {
    const status = parsePorcelainStatus(
      porcelain(
        '1 A. N... 000000 100644 100644 aaa bbb added.ts',
        '1 D. N... 100644 000000 000000 aaa bbb deleted.ts',
        '1 T. N... 100644 120000 120000 aaa bbb retyped.ts',
        '1 .D N... 100644 100644 000000 aaa bbb gone.ts'
      )
    );

    expect(
      status.entries.map((entry) => [entry.changeKind, entry.group])
    ).toEqual([
      ['added', 'staged'],
      ['deleted', 'staged'],
      ['type-changed', 'staged'],
      ['deleted', 'unstaged']
    ]);
  });

  test('rejects an entry that claims no change on either side', () => {
    expect(() =>
      parsePorcelainStatus(
        porcelain('1 .. N... 100644 100644 100644 aaa bbb src/a.ts')
      )
    ).toThrow(GitPorcelainParseError);
  });
});

describe('parsePorcelainStatus rename records', () => {
  test('consumes the extra NUL field for the rename source', () => {
    // A type-2 record spends one more NUL-delimited field on its source path.
    // Mis-counting it would make the parser read that path as the next record.
    const status = parsePorcelainStatus(
      porcelain(
        '2 R. N... 100644 100644 100644 aaa bbb R100 new/name.ts',
        'old/name.ts',
        '1 .M N... 100644 100644 100644 ccc ddd src/after.ts'
      )
    );

    expect(status.entries).toEqual([
      {
        path: 'new/name.ts',
        originalPath: 'old/name.ts',
        group: 'staged',
        changeKind: 'renamed'
      },
      {
        path: 'src/after.ts',
        originalPath: null,
        group: 'unstaged',
        changeKind: 'modified'
      }
    ]);
  });

  test('a renamed file modified again carries the source only on the staged side', () => {
    const status = parsePorcelainStatus(
      porcelain(
        '2 RM N... 100644 100644 100644 aaa bbb R100 new/name.ts',
        'old/name.ts'
      )
    );

    expect(status.entries).toEqual([
      {
        path: 'new/name.ts',
        originalPath: 'old/name.ts',
        group: 'staged',
        changeKind: 'renamed'
      },
      {
        path: 'new/name.ts',
        originalPath: null,
        group: 'unstaged',
        changeKind: 'modified'
      }
    ]);
  });

  test('rejects a rename record with no source path', () => {
    expect(() =>
      parsePorcelainStatus(
        porcelain('2 R. N... 100644 100644 100644 aaa bbb R100 new/name.ts')
      )
    ).toThrow(GitPorcelainParseError);
  });

  test('reads copy records', () => {
    const status = parsePorcelainStatus(
      porcelain(
        '2 C. N... 100644 100644 100644 aaa bbb C075 copy.ts',
        'source.ts'
      )
    );

    expect(status.entries[0]?.changeKind).toBe('copied');
    expect(status.entries[0]?.originalPath).toBe('source.ts');
  });
});

describe('parsePorcelainStatus path handling', () => {
  test('keeps paths containing spaces intact', () => {
    const status = parsePorcelainStatus(
      porcelain('1 .M N... 100644 100644 100644 aaa bbb docs/my notes.md')
    );

    expect(status.entries[0]?.path).toBe('docs/my notes.md');
  });

  test('keeps non-ASCII paths intact', () => {
    // core.quotepath=false is why these arrive raw instead of octal-escaped.
    const status = parsePorcelainStatus(
      porcelain('? 文档/设计说明.md')
    );

    expect(status.entries[0]?.path).toBe('文档/设计说明.md');
  });

  test('keeps paths containing quotes and newlines intact', () => {
    const status = parsePorcelainStatus(
      porcelain('? weird/"quoted"\nname.txt')
    );

    expect(status.entries[0]?.path).toBe('weird/"quoted"\nname.txt');
  });

  test('untracked records report the untracked group', () => {
    const status = parsePorcelainStatus(porcelain('? fresh.ts'));

    expect(status.entries).toEqual([
      {
        path: 'fresh.ts',
        originalPath: null,
        group: 'untracked',
        changeKind: 'untracked'
      }
    ]);
  });
});

describe('parsePorcelainStatus unmerged and unknown records', () => {
  test('surfaces an unmerged path instead of dropping it', () => {
    // No Merge Conflict editor ships in this slice, but hiding the file would
    // hide part of the working tree.
    const status = parsePorcelainStatus(
      porcelain(
        'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicted.ts'
      )
    );

    expect(status.entries).toEqual([
      {
        path: 'conflicted.ts',
        originalPath: null,
        group: 'unstaged',
        changeKind: 'conflicted'
      }
    ]);
  });

  test('skips ignored records', () => {
    const status = parsePorcelainStatus(
      porcelain('! build/output.js', '? kept.ts')
    );

    expect(status.entries.map((entry) => entry.path)).toEqual([
      'kept.ts'
    ]);
  });

  test('rejects an unrecognised record type rather than skipping it', () => {
    expect(() => parsePorcelainStatus(porcelain('x mystery'))).toThrow(
      GitPorcelainParseError
    );
  });

  test('rejects a truncated record', () => {
    expect(() => parsePorcelainStatus(porcelain('1 .M N...'))).toThrow(
      GitPorcelainParseError
    );
  });
});

describe('parsePorcelainStatus contract conformance', () => {
  test('every produced entry validates against the shared schema', () => {
    const status = parsePorcelainStatus(
      porcelain(
        '# branch.head main',
        '1 MM N... 100644 100644 100644 aaa bbb src/a.ts',
        '2 R. N... 100644 100644 100644 aaa bbb R100 new.ts',
        'old.ts',
        '? untracked.ts',
        'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.ts'
      )
    );

    for (const entry of status.entries) {
      expect(() => changeEntrySchema.parse(entry)).not.toThrow();
    }
    expect(status.entries).toHaveLength(5);
  });
});

describe('parseNumstat', () => {
  test('reports a text diff with its line counts', () => {
    expect(parseNumstat('12\t3\tsrc/a.ts\0')).toEqual({
      binary: false,
      addedLines: 12,
      deletedLines: 3
    });
  });

  test('reports a binary diff from the dash markers', () => {
    // Locale-independent, unlike the unified diff's "Binary files ... differ".
    expect(parseNumstat('-\t-\tassets/logo.png\0')).toEqual({
      binary: true,
      addedLines: 0,
      deletedLines: 0
    });
  });

  test('returns null when the path has no diff in this direction', () => {
    expect(parseNumstat('')).toBeNull();
  });

  test('rejects non-numeric counts', () => {
    expect(() => parseNumstat('x\ty\tsrc/a.ts\0')).toThrow(
      GitPorcelainParseError
    );
  });
});

describe('parseUnifiedDiff', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,4 +10,5 @@ function demo() {',
    ' const kept = 1;',
    '-const removed = 2;',
    '+const added = 2;',
    '+const alsoAdded = 3;',
    ' return kept;',
    ''
  ].join('\n');

  test('skips the file preamble and keeps the hunk header verbatim', () => {
    const hunks = parseUnifiedDiff(diff);

    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.header).toBe('@@ -10,4 +10,5 @@ function demo() {');
  });

  test('assigns both side line numbers so side-by-side needs no data change', () => {
    const hunks = parseUnifiedDiff(diff);

    expect(
      hunks[0]?.lines.map((line) => [
        line.kind,
        line.oldLineNumber,
        line.newLineNumber
      ])
    ).toEqual([
      ['context', 10, 10],
      ['removed', 11, null],
      ['added', null, 11],
      ['added', null, 12],
      ['context', 12, 13]
    ]);
  });

  test('strips only the marker column from the line text', () => {
    const hunks = parseUnifiedDiff(diff);

    expect(hunks[0]?.lines[1]?.text).toBe('const removed = 2;');
  });

  test('ignores the no-newline annotation', () => {
    const hunks = parseUnifiedDiff(
      [
        '@@ -1,1 +1,1 @@',
        '-old',
        '\\ No newline at end of file',
        '+new',
        ''
      ].join('\n')
    );

    expect(hunks[0]?.lines.map((line) => line.kind)).toEqual([
      'removed',
      'added'
    ]);
  });

  test('handles a single-line hunk header without counts', () => {
    const hunks = parseUnifiedDiff(
      ['@@ -5 +5 @@', '-old', '+new', ''].join('\n')
    );

    expect(hunks[0]?.lines.map((line) => line.oldLineNumber)).toEqual([
      5,
      null
    ]);
  });

  test('starts a new file section instead of reading its preamble as content', () => {
    const hunks = parseUnifiedDiff(
      [
        'diff --git a/one.ts b/one.ts',
        '@@ -1,1 +1,1 @@',
        '-one',
        '+ONE',
        'diff --git a/two.ts b/two.ts',
        'index 3333333..4444444 100644',
        '--- a/two.ts',
        '+++ b/two.ts',
        '@@ -1,1 +1,1 @@',
        '-two',
        '+TWO',
        ''
      ].join('\n')
    );

    expect(hunks).toHaveLength(2);
    expect(hunks[0]?.lines).toHaveLength(2);
    expect(hunks[1]?.lines.map((line) => line.text)).toEqual([
      'two',
      'TWO'
    ]);
  });

  test('refuses a combined diff rather than mis-rendering it', () => {
    // An unmerged path produces `@@@` hunks with per-parent marker columns.
    expect(() =>
      parseUnifiedDiff(
        ['@@@ -1,1 -1,1 +1,1 @@@', '++resolved', ''].join('\n')
      )
    ).toThrow(GitPorcelainParseError);
  });

  test('returns no hunks for a diff with only a mode change', () => {
    const hunks = parseUnifiedDiff(
      [
        'diff --git a/script.sh b/script.sh',
        'old mode 100644',
        'new mode 100755',
        ''
      ].join('\n')
    );

    expect(hunks).toEqual([]);
  });
});
