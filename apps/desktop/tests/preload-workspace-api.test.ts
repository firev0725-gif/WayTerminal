import { describe, expect, test, vi } from 'vitest';

import {
  createSessionApi,
  createWorkspaceApi
} from '../src-preload/session-api';
import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import { workspaceChannels } from '../src-shared/persistence-contract';

describe('preload Workspace API', () => {
  test('accepts the interaction snapshot on Workspace bootstrap', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaces: [],
        activeWorkspace: null,
        liveRuns: [],
        interruptedRunCount: 0,
        interaction: {
          sessions: []
        }
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createWorkspaceApi(createIpcRenderer(invoke));

    await expect(api.bootstrap()).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      workspaceChannels.bootstrap,
      {}
    );
  });

  test('accepts the selected-root success variant', async () => {
    const response = {
      ok: true as const,
      value: {
        cancelled: false as const,
        path: 'D:\\Work\\WayTerminal',
        suggestedName: 'WayTerminal'
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createWorkspaceApi(createIpcRenderer(invoke));

    await expect(api.selectRoot()).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(workspaceChannels.selectRoot, {});
  });

  test('preserves selected-root INVALID_REQUEST as a typed result', async () => {
    const response = {
      ok: false as const,
      error: {
        code: 'INVALID_REQUEST' as const,
        message: 'Invalid workspace:selectRoot payload'
      }
    };
    const api = createWorkspaceApi(
      createIpcRenderer(vi.fn(async () => response))
    );

    await expect(api.selectRoot()).resolves.toEqual(response);
  });

  test('preserves persisted-layout failures from Session create and close', async () => {
    const responses = [
      {
        ok: false as const,
        error: {
          code: 'DUPLICATE_SESSION' as const,
          message: 'Persisted layout contains a duplicate Session'
        }
      },
      {
        ok: false as const,
        error: {
          code: 'SESSION_NOT_IN_LAYOUT' as const,
          message: 'Active Session is missing from the layout'
        }
      }
    ];
    const invoke = vi.fn(async () => responses.shift());
    const api = createSessionApi(createIpcRenderer(invoke));

    await expect(
      api.create({
        workspaceId: '11111111-1111-4111-8111-111111111111',
        title: 'Shell'
      })
    ).resolves.toEqual({
      ok: false,
      error: {
        code: 'DUPLICATE_SESSION',
        message: 'Persisted layout contains a duplicate Session'
      }
    });
    await expect(
      api.close({
        sessionId: '22222222-2222-4222-8222-222222222222'
      })
    ).resolves.toEqual({
      ok: false,
      error: {
        code: 'SESSION_NOT_IN_LAYOUT',
        message: 'Active Session is missing from the layout'
      }
    });
  });
});

function createIpcRenderer(
  invoke: IpcRendererBoundary['invoke']
): IpcRendererBoundary {
  return {
    invoke,
    on: () => undefined,
    removeListener: () => undefined
  };
}
