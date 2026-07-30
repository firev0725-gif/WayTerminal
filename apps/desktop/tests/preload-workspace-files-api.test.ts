import { describe, expect, test, vi } from 'vitest';

import { createWorkspaceFilesApi } from '../src-preload/workspace-files-api';
import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import { workspaceFilesChannels } from '../src-shared/workspace-files-contract';

describe('preload Workspace files API', () => {
  test('lists a directory through a validated narrow channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        directory: '',
        entries: [
          {
            name: 'src',
            relativePath: 'src',
            kind: 'directory' as const,
            isSymbolicLink: false
          }
        ]
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createWorkspaceFilesApi(createIpcRenderer(invoke));

    await expect(
      api.listDirectory({ workspaceId: WORKSPACE_ID, relativePath: '' })
    ).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      workspaceFilesChannels.listDirectory,
      { workspaceId: WORKSPACE_ID, relativePath: '' }
    );
  });

  test('opens a file through a validated narrow channel', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const }));
    const api = createWorkspaceFilesApi(createIpcRenderer(invoke));

    await expect(
      api.openFile({
        workspaceId: WORKSPACE_ID,
        relativePath: 'README.md'
      })
    ).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith(
      workspaceFilesChannels.openFile,
      { workspaceId: WORKSPACE_ID, relativePath: 'README.md' }
    );
  });

  test('rejects an empty open path before touching IPC', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const }));
    const api = createWorkspaceFilesApi(createIpcRenderer(invoke));

    await expect(
      api.openFile({ workspaceId: WORKSPACE_ID, relativePath: '' })
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
});

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

function createIpcRenderer(
  invoke: IpcRendererBoundary['invoke']
): IpcRendererBoundary {
  return {
    invoke,
    on: () => undefined,
    removeListener: () => undefined
  };
}
