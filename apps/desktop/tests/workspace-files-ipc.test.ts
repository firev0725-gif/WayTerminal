import { describe, expect, test, vi } from 'vitest';

import {
  registerWorkspaceFilesIpcHandlers,
  type WorkspaceFilesInvokeEvent,
  type WorkspaceFilesIpcMainBoundary,
  type WorkspaceFilesServiceBoundary
} from '../src-main/ipc/workspace-files-ipc';
import { WorkspaceFileServiceError } from '../src-main/workspace-files/workspace-file-service';
import type { StructuredLogSink } from '../src-main/observability/structured-logger';
import {
  workspaceFilesChannels,
  workspaceFilesListResultSchema,
  workspaceFilesOpenResultSchema
} from '../src-shared/workspace-files-contract';

describe('Workspace files IPC', () => {
  test('lists a validated Workspace directory and records correlation', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.listDirectory.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      directory: '',
      entries: [
        {
          name: 'package.json',
          relativePath: 'package.json',
          kind: 'file',
          isSymbolicLink: false
        }
      ]
    });
    registerWorkspaceFilesIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });

    const result = workspaceFilesListResultSchema.parse(
      await ipcMain.invoke(workspaceFilesChannels.listDirectory, {
        workspaceId: WORKSPACE_ID,
        relativePath: ''
      })
    );

    expect(result.ok).toBe(true);
    expect(service.listDirectory).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      relativePath: ''
    });
    expect(logs.at(-1)).toMatchObject({
      event: 'workspace_files.directory_listed',
      context: {
        workspaceId: WORKSPACE_ID,
        relativePath: '',
        entryCount: 1
      }
    });
  });

  test('opens one validated file and unregisters both channels', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    const unregister = registerWorkspaceFilesIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    expect(
      workspaceFilesOpenResultSchema.parse(
        await ipcMain.invoke(workspaceFilesChannels.openFile, {
          workspaceId: WORKSPACE_ID,
          relativePath: 'README.md'
        })
      )
    ).toEqual({ ok: true });
    expect(service.openFile).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      relativePath: 'README.md'
    });

    unregister();
    await expect(
      ipcMain.invoke(workspaceFilesChannels.openFile, {
        workspaceId: WORKSPACE_ID,
        relativePath: 'README.md'
      })
    ).rejects.toThrow(/No handler/);
  });

  test('rejects invalid requests before invoking the service', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    registerWorkspaceFilesIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    expect(
      await ipcMain.invoke(workspaceFilesChannels.listDirectory, {
        workspaceId: 'not-a-uuid',
        relativePath: ''
      })
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' }
    });
    expect(service.listDirectory).not.toHaveBeenCalled();
  });

  test('preserves a typed containment failure from the service', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    service.listDirectory.mockRejectedValue(
      new WorkspaceFileServiceError(
        'PATH_OUTSIDE_WORKSPACE',
        'Path escaped the Workspace Root'
      )
    );
    registerWorkspaceFilesIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    expect(
      await ipcMain.invoke(workspaceFilesChannels.listDirectory, {
        workspaceId: WORKSPACE_ID,
        relativePath: 'linked-folder'
      })
    ).toEqual({
      ok: false,
      error: {
        code: 'PATH_OUTSIDE_WORKSPACE',
        message: 'Path escaped the Workspace Root'
      }
    });
  });
});

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const SILENT_LOG: StructuredLogSink = { write: () => undefined };

type Listener = (
  event: WorkspaceFilesInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements WorkspaceFilesIpcMainBoundary {
  readonly #listeners = new Map<string, Listener>();

  handle(channel: string, listener: Listener): void {
    this.#listeners.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#listeners.delete(channel);
  }

  async invoke(channel: string, payload: unknown): Promise<unknown> {
    const listener = this.#listeners.get(channel);
    if (listener === undefined) {
      throw new Error(`No handler registered for ${channel}`);
    }
    return await listener({ sender: { id: 7 } }, payload);
  }
}

function createService(): {
  listDirectory: ReturnType<typeof vi.fn<WorkspaceFilesServiceBoundary['listDirectory']>>;
  openFile: ReturnType<typeof vi.fn<WorkspaceFilesServiceBoundary['openFile']>>;
} {
  return {
    listDirectory: vi.fn<WorkspaceFilesServiceBoundary['listDirectory']>(),
    openFile: vi.fn<WorkspaceFilesServiceBoundary['openFile']>()
  };
}
