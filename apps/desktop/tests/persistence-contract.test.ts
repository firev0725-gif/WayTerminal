import { describe, expect, test } from 'vitest';

import {
  sessionStartRequestSchema,
  workspaceCatalogSnapshotSchema
} from '../src-shared/persistence-contract';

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

describe('Session start agent hint', () => {
  const startRequest = {
    sessionId: crypto.randomUUID(),
    cols: 120,
    rows: 30
  };

  test('absent hint means unobserved and stays valid', () => {
    expect(sessionStartRequestSchema.safeParse(startRequest).success).toBe(
      true
    );
  });

  test('accepts an optional first-class agent hint', () => {
    for (const kind of ['codex', 'opencode', 'pi', 'grok'] as const) {
      expect(
        sessionStartRequestSchema.safeParse({
          ...startRequest,
          agent: { kind }
        }).success
      ).toBe(true);
    }
  });

  test('rejects hints that are not adapter-addressable kinds', () => {
    for (const kind of ['generic', 'none', 'claude']) {
      expect(
        sessionStartRequestSchema.safeParse({
          ...startRequest,
          agent: { kind }
        }).success
      ).toBe(false);
    }
  });
});
