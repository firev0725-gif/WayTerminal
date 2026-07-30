import { describe, expect, test } from 'vitest';

import {
  gitFileDiffSchema,
  gitWorkbenchChannels
} from '../src-shared/git-workbench-contract';

describe('Git workbench wire contract', () => {
  test('uses the six approved narrow Git IPC channels', () => {
    expect(gitWorkbenchChannels).toEqual({
      repositories: 'git:repositories',
      status: 'git:status',
      diff: 'git:diff',
      stage: 'git:stage',
      unstage: 'git:unstage',
      commit: 'git:commit'
    });
  });

  test('represents a line-free file change as metadata instead of no diff', () => {
    expect(
      gitFileDiffSchema.parse({
        kind: 'metadata-only',
        reason: 'new-empty-file'
      })
    ).toEqual({
      kind: 'metadata-only',
      reason: 'new-empty-file'
    });
  });
});
