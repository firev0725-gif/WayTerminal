import { describe, expect, test } from 'vitest';

import {
  gitChangeKindMarker,
  gitChangeMatchesFilter,
  presentGitChangePath
} from '../src-renderer/git/git-change-presentation';
import type { ChangeEntry } from '../src-shared/git-workbench-contract';

describe('Git change-list presentation', () => {
  test('puts a deeply nested filename before its parent path', () => {
    expect(
      presentGitChangePath(
        'src/main/java/com/example/orders/application/OrderService.java'
      )
    ).toEqual({
      name: 'OrderService.java',
      directory: 'src/main/java/com/example/orders/application'
    });
  });

  test('labels repository-root files without repeating their filename', () => {
    expect(presentGitChangePath('AGENTS.md')).toEqual({
      name: 'AGENTS.md',
      directory: 'Workspace Root'
    });
  });

  test('accepts Windows separators defensively at the Renderer boundary', () => {
    expect(
      presentGitChangePath('src\\renderer\\App.vue')
    ).toEqual({
      name: 'App.vue',
      directory: 'src\\renderer'
    });
  });

  test('filters current and original rename paths case-insensitively', () => {
    const entry: ChangeEntry = {
      path: 'src/new/OrderService.java',
      originalPath: 'src/legacy/LegacyOrder.java',
      group: 'unstaged',
      changeKind: 'renamed'
    };

    expect(gitChangeMatchesFilter(entry, 'orderservice')).toBe(true);
    expect(gitChangeMatchesFilter(entry, 'LEGACY')).toBe(true);
    expect(gitChangeMatchesFilter(entry, 'controller')).toBe(false);
    expect(gitChangeMatchesFilter(entry, '   ')).toBe(true);
  });

  test('maps every typed change kind to a compact, legible marker', () => {
    expect(
      [
        'added',
        'modified',
        'deleted',
        'renamed',
        'copied',
        'type-changed',
        'untracked',
        'conflicted'
      ].map((kind) =>
        gitChangeKindMarker(kind as ChangeEntry['changeKind'])
      )
    ).toEqual(['A', 'M', 'D', 'R', 'C', 'T', 'U', '!']);
  });
});
