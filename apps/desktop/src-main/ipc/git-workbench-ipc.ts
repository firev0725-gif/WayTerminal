import { ZodError } from 'zod';

import {
  consoleStructuredLogSink,
  type StructuredLogSink
} from '../observability/structured-logger';
import { PersistenceError } from '../persistence/persistence-gateway';
import {
  GitWorkbenchServiceError,
  type GitWorkbenchService
} from '../git/git-workbench-service';
import {
  gitCommitRequestSchema,
  gitDiffRequestSchema,
  gitRepositoriesRequestSchema,
  gitStageRequestSchema,
  gitStatusRequestSchema,
  gitUnstageRequestSchema,
  gitWorkbenchChannels,
  type GitCommitResult,
  type GitDiffResult,
  type GitWorkbenchErrorCode,
  type GitRepositoriesResult,
  type GitStageResult,
  type GitStatusResult
} from '../../src-shared/git-workbench-contract';

export interface GitWorkbenchInvokeEvent {
  readonly sender: {
    readonly id: number;
  };
}

type InvokeHandler = (
  event: GitWorkbenchInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface GitWorkbenchIpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

export interface GitWorkbenchServiceBoundary {
  listRepositories: GitWorkbenchService['listRepositories'];
  readStatus: GitWorkbenchService['readStatus'];
  readDiff: GitWorkbenchService['readDiff'];
  stage: GitWorkbenchService['stage'];
  unstage: GitWorkbenchService['unstage'];
  commit: GitWorkbenchService['commit'];
}

interface RegisterGitWorkbenchIpcOptions {
  ipcMain: GitWorkbenchIpcMainBoundary;
  service: GitWorkbenchServiceBoundary;
  logSink?: StructuredLogSink;
}

export function registerGitWorkbenchIpcHandlers({
  ipcMain,
  service,
  logSink = consoleStructuredLogSink
}: RegisterGitWorkbenchIpcOptions): () => void {
  ipcMain.handle(
    gitWorkbenchChannels.repositories,
    async (event, payload): Promise<GitRepositoriesResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      try {
        const request = gitRepositoriesRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        const value = await service.listRepositories(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.repositories_listed',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.repositories,
            senderId: event.sender.id,
            workspaceId,
            repositoryCount: value.repositories.length
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.repositories,
          event.sender.id,
          workspaceId,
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
    gitWorkbenchChannels.status,
    async (event, payload): Promise<GitStatusResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      try {
        const request = gitStatusRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        const value = await service.readStatus(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.status_read',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.status,
            senderId: event.sender.id,
            workspaceId,
            repoPath: request.repoPath,
            entryCount: value.entries.length
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.status,
          event.sender.id,
          workspaceId,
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
    gitWorkbenchChannels.diff,
    async (event, payload): Promise<GitDiffResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      try {
        const request = gitDiffRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        const value = await service.readDiff(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.diff_read',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.diff,
            senderId: event.sender.id,
            workspaceId,
            repoPath: request.repoPath,
            staged: request.staged,
            diffKind: value.diff.kind
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.diff,
          event.sender.id,
          workspaceId,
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
    gitWorkbenchChannels.stage,
    async (event, payload): Promise<GitStageResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      try {
        const request = gitStageRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        const value = await service.stage(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.paths_staged',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.stage,
            senderId: event.sender.id,
            workspaceId,
            repoPath: request.repoPath,
            pathCount: request.paths.length
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.stage,
          event.sender.id,
          workspaceId,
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
    gitWorkbenchChannels.unstage,
    async (event, payload): Promise<GitStageResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      try {
        const request = gitUnstageRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        const value = await service.unstage(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.paths_unstaged',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.unstage,
            senderId: event.sender.id,
            workspaceId,
            repoPath: request.repoPath,
            pathCount: request.paths.length
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.unstage,
          event.sender.id,
          workspaceId,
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
    gitWorkbenchChannels.commit,
    async (event, payload): Promise<GitCommitResult> => {
      const startedAt = performance.now();
      let workspaceId: string | null = null;
      let repoPath: string | null = null;
      let pathCount: number | null = null;
      try {
        const request = gitCommitRequestSchema.parse(payload);
        workspaceId = request.workspaceId;
        repoPath = request.repoPath;
        pathCount = request.expectedPaths.length;
        const value = await service.commit(request);
        logSink.write({
          timestamp: new Date().toISOString(),
          level: 'info',
          component: 'git-workbench-ipc',
          event: 'git_workbench.commit_created',
          runId: undefined,
          durationMs: performance.now() - startedAt,
          context: {
            channel: gitWorkbenchChannels.commit,
            senderId: event.sender.id,
            workspaceId,
            repoPath: request.repoPath,
            commitId: value.commitId,
            pathCount: value.pathCount
          },
          error: undefined
        });
        return { ok: true, value };
      } catch (cause) {
        const error = toGitWorkbenchError(cause);
        logFailure(
          logSink,
          gitWorkbenchChannels.commit,
          event.sender.id,
          workspaceId,
          startedAt,
          error,
          { repoPath, pathCount }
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
    ipcMain.removeHandler(gitWorkbenchChannels.repositories);
    ipcMain.removeHandler(gitWorkbenchChannels.status);
    ipcMain.removeHandler(gitWorkbenchChannels.diff);
    ipcMain.removeHandler(gitWorkbenchChannels.stage);
    ipcMain.removeHandler(gitWorkbenchChannels.unstage);
    ipcMain.removeHandler(gitWorkbenchChannels.commit);
  };
}

class GitWorkbenchIpcError extends Error {
  constructor(
    readonly code: GitWorkbenchErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'GitWorkbenchIpcError';
  }
}

function toGitWorkbenchError(cause: unknown): GitWorkbenchIpcError {
  if (cause instanceof GitWorkbenchIpcError) {
    return cause;
  }
  if (cause instanceof ZodError) {
    return new GitWorkbenchIpcError(
      'INVALID_REQUEST',
      'Invalid Git workbench request',
      { cause }
    );
  }
  if (cause instanceof GitWorkbenchServiceError) {
    return new GitWorkbenchIpcError(cause.code, cause.message, {
      cause
    });
  }
  if (
    cause instanceof PersistenceError &&
    cause.code === 'UNKNOWN_WORKSPACE'
  ) {
    return new GitWorkbenchIpcError(
      'UNKNOWN_WORKSPACE',
      cause.message,
      { cause }
    );
  }
  return new GitWorkbenchIpcError(
    'INTERNAL_ERROR',
    `Unhandled Git workbench failure: ${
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
  startedAt: number,
  error: GitWorkbenchIpcError,
  additionalContext: Parameters<
    StructuredLogSink['write']
  >[0]['context'] = {}
): void {
  logSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'git-workbench-ipc',
    event: 'git_workbench.request_failed',
    runId: undefined,
    durationMs: performance.now() - startedAt,
    context: {
      channel,
      senderId,
      workspaceId,
      code: error.code,
      ...additionalContext
    },
    error: {
      name: error.name,
      message: `Git workbench request failed with ${error.code}`,
      stack: undefined,
      cause: undefined
    }
  });
}
