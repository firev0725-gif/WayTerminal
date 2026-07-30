import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { WorkspaceFileService } from '../src-main/workspace-files/workspace-file-service';
import type { WorkspaceFileServiceError } from '../src-main/workspace-files/workspace-file-service';
import type { WorkspaceDto } from '../src-shared/persistence-contract';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map(async (root) => {
      await rm(root, { recursive: true, force: true });
    })
  );
});

describe('WorkspaceFileService', () => {
  test('lists the exact Workspace directory with folders first', async () => {
    const root = await createRoot();
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'zeta.txt'), 'zeta');
    await writeFile(path.join(root, 'Alpha.md'), 'alpha');
    const { service } = createService(root);

    await expect(
      service.listDirectory({ workspaceId: WORKSPACE_ID, relativePath: '' })
    ).resolves.toEqual({
      workspaceId: WORKSPACE_ID,
      directory: '',
      entries: [
        {
          name: 'docs',
          relativePath: 'docs',
          kind: 'directory',
          isSymbolicLink: false
        },
        {
          name: 'Alpha.md',
          relativePath: 'Alpha.md',
          kind: 'file',
          isSymbolicLink: false
        },
        {
          name: 'zeta.txt',
          relativePath: 'zeta.txt',
          kind: 'file',
          isSymbolicLink: false
        }
      ]
    });
  });

  test('opens an in-root file through the injected default application', async () => {
    const root = await createRoot();
    await mkdir(path.join(root, 'nested'));
    await writeFile(path.join(root, 'nested', 'note.txt'), 'note');
    const { service, openedPaths } = createService(root);

    await expect(
      service.openFile({
        workspaceId: WORKSPACE_ID,
        relativePath: 'nested/note.txt'
      })
    ).resolves.toBeUndefined();
    expect(openedPaths).toEqual([
      await realpath(path.join(root, 'nested', 'note.txt'))
    ]);
  });

  test.each(['../outside.txt', 'nested/../outside.txt'])(
    'rejects non-canonical traversal path %s',
    async (relativePath) => {
      const root = await createRoot();
      const { service } = createService(root);

      await expect(
        service.listDirectory({
          workspaceId: WORKSPACE_ID,
          relativePath
        })
      ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKSPACE' });
    }
  );

  test('rejects absolute paths even when they point inside the Workspace', async () => {
    const root = await createRoot();
    const { service } = createService(root);

    await expect(
      service.listDirectory({
        workspaceId: WORKSPACE_ID,
        relativePath: root
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKSPACE' });
  });

  test('rejects a canonical target reached through an escaping directory link', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await writeFile(path.join(outside, 'secret.txt'), 'outside');
    await symlink(
      outside,
      path.join(root, 'escaped'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const { service } = createService(root);

    await expect(
      service.listDirectory({
        workspaceId: WORKSPACE_ID,
        relativePath: 'escaped'
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKSPACE' });
    await expect(
      service.openFile({
        workspaceId: WORKSPACE_ID,
        relativePath: 'escaped/secret.txt'
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKSPACE' });
  });

  test('rejects opening a directory as a file', async () => {
    const root = await createRoot();
    await mkdir(path.join(root, 'docs'));
    const { service } = createService(root);

    await expect(
      service.openFile({
        workspaceId: WORKSPACE_ID,
        relativePath: 'docs'
      })
    ).rejects.toMatchObject({ code: 'PATH_NOT_FILE' });
  });

  test('surfaces the default application error string', async () => {
    const root = await createRoot();
    await writeFile(path.join(root, 'note.txt'), 'note');
    const service = new WorkspaceFileService({
      workspaceReader: createWorkspaceReader(root),
      opener: {
        async openPath() {
          return 'No application is associated with this file';
        }
      }
    });

    await expect(
      service.openFile({
        workspaceId: WORKSPACE_ID,
        relativePath: 'note.txt'
      })
    ).rejects.toEqual(
      expect.objectContaining<Partial<WorkspaceFileServiceError>>({
        code: 'OPEN_FAILED',
        message: expect.stringContaining('No application is associated')
      })
    );
  });
});

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

async function createRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'wayterminal-files-'));
  temporaryRoots.push(root);
  return root;
}

function createService(root: string): {
  service: WorkspaceFileService;
  openedPaths: string[];
} {
  const openedPaths: string[] = [];
  return {
    openedPaths,
    service: new WorkspaceFileService({
      workspaceReader: createWorkspaceReader(root),
      opener: {
        async openPath(absolutePath) {
          openedPaths.push(absolutePath);
          return '';
        }
      }
    })
  };
}

function createWorkspaceReader(root: string): {
  getWorkspace(workspaceId: string): WorkspaceDto;
} {
  return {
    getWorkspace(workspaceId) {
      if (workspaceId !== WORKSPACE_ID) {
        throw new Error(`Unexpected Workspace ${workspaceId}`);
      }
      return {
        id: WORKSPACE_ID,
        name: 'Test Workspace',
        cwd: root,
        defaultShellProfileId: null,
        defaultAgentType: null,
        createdAt: '2026-07-30T00:00:00.000Z',
        updatedAt: '2026-07-30T00:00:00.000Z'
      };
    }
  };
}
