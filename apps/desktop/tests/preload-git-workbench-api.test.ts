import { describe, expect, test, vi } from 'vitest';

import { createGitWorkbenchApi } from '../src-preload/git-workbench-api';
import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import { gitWorkbenchChannels } from '../src-shared/git-workbench-contract';

describe('preload Git workbench API', () => {
  test('lists Workspace Repositories through a validated narrow channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repositories: [
          { repoPath: 'frontend', name: 'frontend' }
        ]
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));

    await expect(
      api.repositories({ workspaceId: WORKSPACE_ID })
    ).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.repositories,
      { workspaceId: WORKSPACE_ID }
    );
  });

  test('reads status for one explicit Workspace Repository', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        branch: 'main',
        entries: []
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));

    await expect(
      api.status({
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend'
      })
    ).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.status,
      {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend'
      }
    );
  });

  test('reads a staged or unstaged Diff through the typed channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        path: 'src/app.ts',
        staged: true,
        diff: { kind: 'binary' as const }
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      path: 'src/app.ts',
      staged: true
    };

    await expect(api.diff(request)).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.diff,
      request
    );
  });

  test('stages an explicit path set through the typed channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 2
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      paths: ['src/app.ts', 'src/router.ts']
    };

    await expect(api.stage(request)).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.stage,
      request
    );
  });

  test('unstages an explicit path set through its own channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        pathCount: 1
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      paths: ['src/app.ts']
    };

    await expect(api.unstage(request)).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.unstage,
      request
    );
  });

  test('submits one confirmed Commit Set through the commit channel', async () => {
    const response = {
      ok: true as const,
      value: {
        workspaceId: WORKSPACE_ID,
        repoPath: 'frontend',
        commitId: 'abc123',
        pathCount: 1
      }
    };
    const invoke = vi.fn(async () => response);
    const api = createGitWorkbenchApi(createIpcRenderer(invoke));
    const request = {
      workspaceId: WORKSPACE_ID,
      repoPath: 'frontend',
      message: 'feat: update app',
      expectedPaths: ['src/app.ts']
    };

    await expect(api.commit(request)).resolves.toEqual(response);
    expect(invoke).toHaveBeenCalledWith(
      gitWorkbenchChannels.commit,
      request
    );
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
