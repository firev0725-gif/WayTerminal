import { ZodError } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import { PersistenceError } from '../persistence/persistence-gateway';
import { WorkspaceFileServiceError } from '../workspace-files/workspace-file-service';
import type { WorkspaceFileService } from '../workspace-files/workspace-file-service';
import {
  workspaceFilesChannels,
  workspaceFilesListRequestSchema,
  workspaceFilesOpenRequestSchema,
  type WorkspaceFilesErrorCode,
  type WorkspaceFilesListResult,
  type WorkspaceFilesOpenResult
} from '../../src-shared/workspace-files-contract';

export interface WorkspaceFilesInvokeEvent {
  readonly sender: {
    readonly id: number;
  };
}

type InvokeHandler = (
  event: WorkspaceFilesInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface WorkspaceFilesIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterWorkspaceFilesIpcOptions {
  ipcMain: WorkspaceFilesIpcMainBoundary;
  service: WorkspaceFilesServiceBoundary;
  logSink?: StructuredLogSink;
}

export interface WorkspaceFilesServiceBoundary {
  listDirectory: WorkspaceFileService['listDirectory'];
  openFile: WorkspaceFileService['openFile'];
}

export function registerWorkspaceFilesIpcHandlers({
  ipcMain,
  service,
  logSink = consoleStructuredLogSink
}: RegisterWorkspaceFilesIpcOptions): () => void {
  ipcMain.handle(
    workspaceFilesChannels.listDirectory,
    async (event, payload): Promise<WorkspaceFilesListResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      let relativePath: string | null = null;
      try {
        const request =
          workspaceFilesListRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        relativePath = request.relativePath;
        const value = await service.listDirectory(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'workspace-files-ipc',
          event: 'workspace_files.directory_listed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: workspaceFilesChannels.listDirectory,
            senderId: event.sender.id,
            workspaceId,
            relativePath,
            entryCount: value.entries.length
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toWorkspaceFilesError(cause);
        logFailure(
          logSink,
          workspaceFilesChannels.listDirectory,
          event.sender.id,
          workspaceId,
          relativePath,
          startedAt,
          error
        );
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message
          }
        };
      }
    }
  );

  ipcMain.handle(
    workspaceFilesChannels.openFile,
    async (event, payload): Promise<WorkspaceFilesOpenResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      let relativePath: string | null = null;
      try {
        const request =
          workspaceFilesOpenRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        relativePath = request.relativePath;
        await service.openFile(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'workspace-files-ipc',
          event: 'workspace_files.file_opened',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: workspaceFilesChannels.openFile,
            senderId: event.sender.id,
            workspaceId,
            relativePath
          },
          error: undefined
        });
        return { ok: true };
      } catch (cause) {
        const error = toWorkspaceFilesError(cause);
        logFailure(
          logSink,
          workspaceFilesChannels.openFile,
          event.sender.id,
          workspaceId,
          relativePath,
          startedAt,
          error
        );
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message
          }
        };
      }
    }
  );

  return () => {
    ipcMain.removeHandler(workspaceFilesChannels.listDirectory);
    ipcMain.removeHandler(workspaceFilesChannels.openFile);
  };
}

class WorkspaceFilesIpcError extends Error {
  constructor(
    readonly code: WorkspaceFilesErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'WorkspaceFilesIpcError';
  }
}

function toWorkspaceFilesError(
  cause: unknown
): WorkspaceFilesIpcError {
  if (cause instanceof WorkspaceFilesIpcError) {
    return cause;
  }
  if (cause instanceof WorkspaceFileServiceError) {
    return new WorkspaceFilesIpcError(
      cause.code,
      cause.message,
      { cause }
    );
  }
  if (
    cause instanceof PersistenceError &&
    cause.code === 'UNKNOWN_WORKSPACE'
  ) {
    return new WorkspaceFilesIpcError(
      'UNKNOWN_WORKSPACE',
      cause.message,
      { cause }
    );
  }
  if (cause instanceof ZodError) {
    return new WorkspaceFilesIpcError(
      'INVALID_REQUEST',
      `Invalid Workspace files request: ${cause.message}`,
      { cause }
    );
  }
  return new WorkspaceFilesIpcError(
    'INTERNAL_ERROR',
    `Unhandled Workspace files failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function logFailure(
  logSink: StructuredLogSink,
  channel: string,
  senderId: number,
  workspaceId: string | null,
  relativePath: string | null,
  startedAt: number,
  error: WorkspaceFilesIpcError
): void {
  logSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'workspace-files-ipc',
    event: 'workspace_files.request_failed',
    runId: undefined,
    durationMs: performance.now() - startedAt,
    context: {
      channel,
      senderId,
      workspaceId,
      relativePath,
      code: error.code
    },
    error: serializeError(error)
  });
}
