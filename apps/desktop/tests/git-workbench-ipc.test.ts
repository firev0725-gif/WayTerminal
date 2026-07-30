import { describe, expect, test, vi } from 'vitest';

import {
  registerGitWorkbenchIpcHandlers,
  type GitWorkbenchInvokeEvent,
  type GitWorkbenchIpcMainBoundary,
  type GitWorkbenchServiceBoundary
} from '../src-main/ipc/git-workbench-ipc';
import { GitWorkbenchServiceError } from '../src-main/git/git-workbench-service';
import type { StructuredLogSink } from '../src-main/observability/structured-logger';
import { PersistenceError } from '../src-main/persistence/persistence-gateway';
import {
  gitCommitResultSchema,
  gitDiffResultSchema,
  gitRepositoriesResultSchema,
  gitStageResultSchema,
  gitStatusResultSchema,
  gitWorkbenchChannels
} from '../src-shared/git-workbench-contract';

describe('Git workbench IPC', () => {
  test('lists Workspace Repositories through a validated correlated channel', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.listRepositories.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repositories: [
        { repoPath: 'frontend', name: 'frontend' },
        { repoPath: 'backend', name: 'backend' }
      ]
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });

    const result = gitRepositoriesResultSchema.parse(
      await ipcMain.invoke(gitWorkbenchChannels.repositories, {
        workspaceId: WORKSPACE_ID
      })
    );

    expect(result).toEqual({
      ok: true,
      value: {
        workspaceId: WORKSPACE_ID,
        repositories: [
          { repoPath: 'frontend', name: 'frontend' },
          { repoPath: 'backend', name: 'backend' }
        ]
      }
    });
    expect(service.listRepositories).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID
    });
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.repositories_listed',
      context: {
        channel: gitWorkbenchChannels.repositories,
        senderId: 7,
        workspaceId: WORKSPACE_ID,
        repositoryCount: 2
      }
    });
  });

  test('rejects an invalid repository request before invoking the service', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    await expect(
      ipcMain.invoke(gitWorkbenchChannels.repositories, {
        workspaceId: 'not-a-uuid'
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' }
    });
    expect(service.listRepositories).not.toHaveBeenCalled();
  });

  test('preserves a typed repository discovery failure from the service', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    service.listRepositories.mockRejectedValue(
      new GitWorkbenchServiceError(
        'NO_REPOSITORY_FOUND',
        'No Git repository was found below this Workspace Root'
      )
    );
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    await expect(
      ipcMain.invoke(gitWorkbenchChannels.repositories, {
        workspaceId: WORKSPACE_ID
      })
    ).resolves.toEqual({
      ok: false,
      error: {
        code: 'NO_REPOSITORY_FOUND',
        message: 'No Git repository was found below this Workspace Root'
      }
    });
  });

  test('maps an unknown Workspace from persistence without hiding it', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    service.listRepositories.mockRejectedValue(
      new PersistenceError(
        'UNKNOWN_WORKSPACE',
        `Workspace ${WORKSPACE_ID} does not exist`
      )
    );
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });

    await expect(
      ipcMain.invoke(gitWorkbenchChannels.repositories, {
        workspaceId: WORKSPACE_ID
      })
    ).resolves.toEqual({
      ok: false,
      error: {
        code: 'UNKNOWN_WORKSPACE',
        message: `Workspace ${WORKSPACE_ID} does not exist`
      }
    });
  });

  test('reads status for one explicit Workspace Repository', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.readStatus.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      branch: 'main',
      entries: [
        {
          path: 'src/app.ts',
          originalPath: null,
          group: 'unstaged',
          changeKind: 'modified'
        }
      ]
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });

    const result = gitStatusResultSchema.parse(
      await ipcMain.invoke(gitWorkbenchChannels.status, {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend'
      })
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        branch: 'main',
        entries: [
          {
            path: 'src/app.ts',
            group: 'unstaged',
            changeKind: 'modified'
          }
        ]
      }
    });
    expect(service.readStatus).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend'
    });
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.status_read',
      context: {
        channel: gitWorkbenchChannels.status,
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        entryCount: 1
      }
    });
  });

  test('reads one typed Diff without recording its content', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.readDiff.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      path: 'src/app.ts',
      staged: false,
      diff: {
        kind: 'text',
        hunks: [
          {
            header: '@@ -1 +1 @@',
            lines: [
              {
                kind: 'removed',
                text: 'private-content-before',
                oldLineNumber: 1,
                newLineNumber: null
              },
              {
                kind: 'added',
                text: 'private-content-after',
                oldLineNumber: null,
                newLineNumber: 1
              }
            ]
          }
        ]
      }
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });

    const result = gitDiffResultSchema.parse(
      await ipcMain.invoke(gitWorkbenchChannels.diff, {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        path: 'src/app.ts',
        staged: false
      })
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        path: 'src/app.ts',
        staged: false,
        diff: {
          kind: 'text',
          hunks: [
            {
              lines: [
                { kind: 'removed', text: 'private-content-before' },
                { kind: 'added', text: 'private-content-after' }
              ]
            }
          ]
        }
      }
    });
    expect(service.readDiff).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      path: 'src/app.ts',
      staged: false
    });
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.diff_read',
      context: {
        channel: gitWorkbenchChannels.diff,
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        staged: false,
        diffKind: 'text'
      }
    });
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('src/app.ts');
    expect(serializedLogs).not.toContain('private-content');
  });

  test('stages an explicit path set while logging only its count', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.stage.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      pathCount: 2
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      paths: ['private-one.ts', 'private-two.ts']
    };

    const result = gitStageResultSchema.parse(
      await ipcMain.invoke(gitWorkbenchChannels.stage, request)
    );

    expect(result).toEqual({
      ok: true,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 2
      }
    });
    expect(service.stage).toHaveBeenCalledWith(request);
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.paths_staged',
      context: {
        channel: gitWorkbenchChannels.stage,
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 2
      }
    });
    expect(JSON.stringify(logs)).not.toContain('private-one.ts');
    expect(JSON.stringify(logs)).not.toContain('private-two.ts');
  });

  test('unstages an explicit path set without returning a stale status', async () => {
    const ipcMain = new FakeIpcMain();
    const service = createService();
    service.unstage.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      pathCount: 1
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: SILENT_LOG
    });
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      paths: ['src/app.ts']
    };

    await expect(
      ipcMain.invoke(gitWorkbenchChannels.unstage, request)
    ).resolves.toEqual({
      ok: true,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 1
      }
    });
    expect(service.unstage).toHaveBeenCalledWith(request);
  });

  test('commits the confirmed Commit Set without logging user content', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.commit.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      commitId: 'abc123',
      pathCount: 1
    });
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      message: 'private commit message body',
      expectedPaths: ['private-commit-path.ts']
    };

    const result = gitCommitResultSchema.parse(
      await ipcMain.invoke(gitWorkbenchChannels.commit, request)
    );

    expect(result).toEqual({
      ok: true,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        commitId: 'abc123',
        pathCount: 1
      }
    });
    expect(service.commit).toHaveBeenCalledWith(request);
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.commit_created',
      context: {
        channel: gitWorkbenchChannels.commit,
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        commitId: 'abc123',
        pathCount: 1
      }
    });
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(
      'private commit message body'
    );
    expect(serializedLogs).not.toContain(
      'private-commit-path.ts'
    );
  });

  test('logs a failed commit with correlation but without hook output', async () => {
    const ipcMain = new FakeIpcMain();
    const logs: Parameters<StructuredLogSink['write']>[0][] = [];
    const service = createService();
    service.commit.mockRejectedValue(
      new GitWorkbenchServiceError(
        'GIT_COMMAND_FAILED',
        'commit hook echoed private commit message body'
      )
    );
    registerGitWorkbenchIpcHandlers({
      ipcMain,
      service,
      logSink: { write: (entry) => logs.push(entry) }
    });

    await expect(
      ipcMain.invoke(gitWorkbenchChannels.commit, {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        message: 'private commit message body',
        expectedPaths: ['private-commit-path.ts']
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'GIT_COMMAND_FAILED' }
    });
    expect(logs.at(-1)).toMatchObject({
      event: 'git_workbench.request_failed',
      context: {
        channel: gitWorkbenchChannels.commit,
        senderId: 7,
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 1,
        code: 'GIT_COMMAND_FAILED'
      }
    });
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(
      'private commit message body'
    );
    expect(serializedLogs).not.toContain(
      'private-commit-path.ts'
    );
  });
});

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const SILENT_LOG: StructuredLogSink = { write: () => undefined };

type Listener = (
  event: GitWorkbenchInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements GitWorkbenchIpcMainBoundary {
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
  listRepositories: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['listRepositories']>
  >;
  readStatus: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['readStatus']>
  >;
  readDiff: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['readDiff']>
  >;
  stage: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['stage']>
  >;
  unstage: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['unstage']>
  >;
  commit: ReturnType<
    typeof vi.fn<GitWorkbenchServiceBoundary['commit']>
  >;
} {
  return {
    listRepositories:
      vi.fn<GitWorkbenchServiceBoundary['listRepositories']>(),
    readStatus:
      vi.fn<GitWorkbenchServiceBoundary['readStatus']>(),
    readDiff: vi.fn<GitWorkbenchServiceBoundary['readDiff']>(),
    stage: vi.fn<GitWorkbenchServiceBoundary['stage']>(),
    unstage:
      vi.fn<GitWorkbenchServiceBoundary['unstage']>(),
    commit: vi.fn<GitWorkbenchServiceBoundary['commit']>()
  };
}
