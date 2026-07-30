import { describe, expect, test } from 'vitest';

import { buildSideBySideHunks } from '../src-renderer/git/git-diff-presentation';
import type { GitDiffHunk } from '../src-shared/git-workbench-contract';

describe('Git Diff side-by-side presentation', () => {
  test('places context on both sides and pairs replacement blocks by ordinal', () => {
    const hunks: GitDiffHunk[] = [
      {
        header: '@@ -1,4 +1,5 @@',
        lines: [
          line('context', 'before', 1, 1),
          line('removed', 'old one', 2, null),
          line('removed', 'old two', 3, null),
          line('added', 'new one', null, 2),
          line('added', 'new two', null, 3),
          line('added', 'new three', null, 4),
          line('context', 'after', 4, 5)
        ]
      }
    ];

    expect(buildSideBySideHunks(hunks)).toEqual([
      {
        header: '@@ -1,4 +1,5 @@',
        rows: [
          {
            kind: 'context',
            old: {
              kind: 'context',
              lineNumber: 1,
              text: 'before'
            },
            next: {
              kind: 'context',
              lineNumber: 1,
              text: 'before'
            }
          },
          {
            kind: 'change',
            old: {
              kind: 'removed',
              lineNumber: 2,
              text: 'old one'
            },
            next: {
              kind: 'added',
              lineNumber: 2,
              text: 'new one'
            }
          },
          {
            kind: 'change',
            old: {
              kind: 'removed',
              lineNumber: 3,
              text: 'old two'
            },
            next: {
              kind: 'added',
              lineNumber: 3,
              text: 'new two'
            }
          },
          {
            kind: 'change',
            old: null,
            next: {
              kind: 'added',
              lineNumber: 4,
              text: 'new three'
            }
          },
          {
            kind: 'context',
            old: {
              kind: 'context',
              lineNumber: 4,
              text: 'after'
            },
            next: {
              kind: 'context',
              lineNumber: 5,
              text: 'after'
            }
          }
        ]
      }
    ]);
  });

  test('keeps removed-only and added-only blocks on their owning side', () => {
    const hunks: GitDiffHunk[] = [
      {
        header: '@@ -1,2 +1,2 @@',
        lines: [
          line('removed', 'gone', 1, null),
          line('context', 'middle', 2, 1),
          line('added', 'arrived', null, 2)
        ]
      }
    ];

    expect(buildSideBySideHunks(hunks)[0]?.rows).toEqual([
      {
        kind: 'change',
        old: {
          kind: 'removed',
          lineNumber: 1,
          text: 'gone'
        },
        next: null
      },
      {
        kind: 'context',
        old: {
          kind: 'context',
          lineNumber: 2,
          text: 'middle'
        },
        next: {
          kind: 'context',
          lineNumber: 1,
          text: 'middle'
        }
      },
      {
        kind: 'change',
        old: null,
        next: {
          kind: 'added',
          lineNumber: 2,
          text: 'arrived'
        }
      }
    ]);
  });

  test('preserves input line order and content without mutating the typed Diff', () => {
    const hunk: GitDiffHunk = {
      header: '@@ -1 +1 @@',
      lines: [
        line('added', 'new first', null, 1),
        line('removed', 'old second', 1, null)
      ]
    };
    const snapshot = structuredClone(hunk);

    expect(buildSideBySideHunks([hunk])[0]?.rows).toEqual([
      {
        kind: 'change',
        old: {
          kind: 'removed',
          lineNumber: 1,
          text: 'old second'
        },
        next: {
          kind: 'added',
          lineNumber: 1,
          text: 'new first'
        }
      }
    ]);
    expect(hunk).toEqual(snapshot);
  });

  test('returns an empty row list for an empty typed hunk', () => {
    expect(
      buildSideBySideHunks([
        { header: '@@ -0,0 +0,0 @@', lines: [] }
      ])
    ).toEqual([
      { header: '@@ -0,0 +0,0 @@', rows: [] }
    ]);
  });
});

function line(
  kind: 'context' | 'added' | 'removed',
  text: string,
  oldLineNumber: number | null,
  newLineNumber: number | null
) {
  return { kind, text, oldLineNumber, newLineNumber };
}
