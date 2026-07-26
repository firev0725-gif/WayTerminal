import { describe, expect, test } from 'vitest';

import { workspaceCatalogSnapshotSchema } from '../src-shared/persistence-contract';

const firstWorkspace = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'First',
  cwd: 'D:\\First',
  defaultShellProfileId: 'powershell-7' as const,
  defaultAgentType: 'none' as const,
  createdAt: '2026-07-26T00:00:00.000Z',
  updatedAt: '2026-07-26T00:00:00.000Z'
};

const secondWorkspace = {
  ...firstWorkspace,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Second',
  cwd: 'D:\\Second'
};

describe('Workspace catalog contract', () => {
  test('rejects an Active Workspace that is absent from the catalog', () => {
    const result = workspaceCatalogSnapshotSchema.safeParse({
      workspaces: [
        {
          workspace: firstWorkspace,
          rootHealth: { state: 'available' },
          activeRunCount: 0
        }
      ],
      activeWorkspace: {
        workspace: secondWorkspace,
        sessions: [],
        layout: null
      },
      liveRuns: [],
      interruptedRunCount: 0
    });

    expect(result.success).toBe(false);
  });

  test('rejects aggregate live Run counts that disagree with liveRuns', () => {
    const result = workspaceCatalogSnapshotSchema.safeParse({
      workspaces: [
        {
          workspace: firstWorkspace,
          rootHealth: { state: 'available' },
          activeRunCount: 1
        }
      ],
      activeWorkspace: {
        workspace: firstWorkspace,
        sessions: [],
        layout: null
      },
      liveRuns: [],
      interruptedRunCount: 0
    });

    expect(result.success).toBe(false);
  });
});
