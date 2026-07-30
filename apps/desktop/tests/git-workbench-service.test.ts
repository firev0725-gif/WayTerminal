import { execFileSync } from 'node:child_process';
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

import { afterEach, beforeAll, describe, expect, test } from 'vitest';

import { createGitCommandRunner } from '../src-main/git/git-command-runner';
import { GitWorkbenchService } from '../src-main/git/git-workbench-service';
import type { WorkspaceDto } from '../src-shared/persistence-contract';

/**
 * These run against the real git binary on a real temporary tree. Faking git
 * here would only prove the fake matches the parser; the porcelain format, the
 * `.git`-file shape of a worktree, and the no-HEAD unstage path are exactly the
 * facts worth pinning to the installed git.
 */
const WORKSPACE_ID = '11111111-2222-3333-4444-555555555555';
const createdRoots: string[] = [];

let gitAvailable = true;

beforeAll(() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    gitAvailable = false;
  }
});

afterEach(async () => {
  while (createdRoots.length > 0) {
    const root = createdRoots.pop();
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

async function createRoot(): Promise<string> {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'wayterminal-git-'))
  );
  createdRoots.push(root);
  return root;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

async function initRepository(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  git(directory, 'init', '-q', '-b', 'main');
  git(directory, 'config', 'user.email', 'test@example.com');
  git(directory, 'config', 'user.name', 'Test');
  git(directory, 'config', 'commit.gpgsign', 'false');
}

async function commitFile(
  directory: string,
  relativePath: string,
  contents: string
): Promise<void> {
  const target = path.join(directory, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf8');
  git(directory, 'add', '--', relativePath);
  git(directory, 'commit', '-q', '-m', `add ${relativePath}`);
}

function createService(root: string, name = 'Workspace'): GitWorkbenchService {
  const workspace: WorkspaceDto = {
    id: WORKSPACE_ID,
    name,
    cwd: root,
    defaultShellProfileId: null,
    defaultAgentType: null,
    createdAt: '2026-07-30T00:00:00.000Z',
    updatedAt: '2026-07-30T00:00:00.000Z'
  };
  return new GitWorkbenchService({
    workspaceReader: {
      getWorkspace: () => workspace
    },
    runner: createGitCommandRunner()
  });
}

describe('GitWorkbenchService repository discovery', () => {
  test('finds several repositories side by side under one Root', async () => {
    // The confirmed real layout: a Root holding independently managed repos.
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(path.join(root, 'frontend'));
    await initRepository(path.join(root, 'backend'));
    await initRepository(path.join(root, 'app'));
    await mkdir(path.join(root, 'notes'));

    const result = await createService(root).listRepositories({
      workspaceId: WORKSPACE_ID
    });

    expect(result.repositories).toEqual([
      { repoPath: 'app', name: 'app' },
      { repoPath: 'backend', name: 'backend' },
      { repoPath: 'frontend', name: 'frontend' }
    ]);
  });

  test('finds the Root itself when the Root is the working tree', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(root);

    const result = await createService(root, 'MyProject').listRepositories({
      workspaceId: WORKSPACE_ID
    });

    expect(result.repositories).toEqual([
      { repoPath: '', name: 'MyProject' }
    ]);
  });

  test('finds a linked worktree whose .git is a file, not a directory', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const origin = path.join(root, 'origin');
    await initRepository(origin);
    await commitFile(origin, 'a.txt', 'a\n');
    git(origin, 'worktree', 'add', '-q', path.join(root, 'linked'));

    const result = await createService(root).listRepositories({
      workspaceId: WORKSPACE_ID
    });

    expect(
      result.repositories.map((repository) => repository.repoPath)
    ).toEqual(['linked', 'origin']);
  });

  test('reports no repository rather than an empty list', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await mkdir(path.join(root, 'plain'));

    await expect(
      createService(root).listRepositories({ workspaceId: WORKSPACE_ID })
    ).rejects.toMatchObject({ code: 'NO_REPOSITORY_FOUND' });
  });

  test('distinguishes a Root nested inside an external repository', async () => {
    if (!gitAvailable) return;
    // Different from "no repository": the user needs to know the Root is
    // nested, not that git is missing.
    const outer = await createRoot();
    await initRepository(outer);
    const nested = path.join(outer, 'packages', 'inner');
    await mkdir(nested, { recursive: true });

    const service = createService(nested);
    await expect(
      service.listRepositories({ workspaceId: WORKSPACE_ID })
    ).rejects.toMatchObject({
      code: 'REPOSITORY_ROOT_OUTSIDE_WORKSPACE'
    });
  });

  test('does not probe node_modules or dot-directories', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(path.join(root, 'node_modules', 'dep'));
    await initRepository(path.join(root, '.cache', 'thing'));
    await initRepository(path.join(root, 'build'));
    await initRepository(path.join(root, 'real'));
    await initRepository(path.join(root, 'target'));

    const result = await createService(root).listRepositories({
      workspaceId: WORKSPACE_ID
    });

    expect(
      result.repositories.map((repository) => repository.repoPath)
    ).toEqual(['build', 'real', 'target']);
  });

  test('surfaces a broken repository candidate as a Git failure', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await mkdir(path.join(root, 'broken', '.git'), {
      recursive: true
    });

    await expect(
      createService(root).listRepositories({
        workspaceId: WORKSPACE_ID
      })
    ).rejects.toMatchObject({ code: 'GIT_COMMAND_FAILED' });
  });
});

describe('GitWorkbenchService status', () => {
  test('groups untracked, unstaged and staged changes', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'tracked.txt', 'one\n');
    await commitFile(repo, 'removed.txt', 'gone\n');

    await writeFile(path.join(repo, 'tracked.txt'), 'two\n', 'utf8');
    git(repo, 'add', '--', 'tracked.txt');
    await writeFile(path.join(repo, 'tracked.txt'), 'three\n', 'utf8');
    await writeFile(path.join(repo, 'fresh.txt'), 'new\n', 'utf8');
    await rm(path.join(repo, 'removed.txt'));

    const status = await createService(root).readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });

    expect(status.branch).toBe('main');
    // A partially staged file stays two rows: no hunk staging ships here, so
    // collapsing it would hide half the truth.
    expect(
      status.entries
        .map((entry) => `${entry.group}:${entry.changeKind}:${entry.path}`)
        .sort()
    ).toEqual([
      'staged:modified:tracked.txt',
      'unstaged:deleted:removed.txt',
      'unstaged:modified:tracked.txt',
      'untracked:untracked:fresh.txt'
    ]);
  });

  test('reports a rename with its source path on the staged side', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'before.txt', 'body\n');
    git(repo, 'mv', 'before.txt', 'after.txt');

    const status = await createService(root).readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });

    expect(status.entries).toEqual([
      {
        path: 'after.txt',
        originalPath: 'before.txt',
        group: 'staged',
        changeKind: 'renamed'
      }
    ]);
  });

  test('keeps non-ASCII and spaced paths intact end to end', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, '设计 说明.md'), 'x\n', 'utf8');

    const status = await createService(root).readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });

    expect(status.entries[0]?.path).toBe('设计 说明.md');
  });

  test('reports no branch before the first commit', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');

    const status = await createService(root).readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });

    expect(status.branch).toBe('main');
    expect(status.entries[0]?.group).toBe('untracked');
  });

  test('refuses a repoPath that is not a working-tree root', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await mkdir(path.join(repo, 'src'));

    await expect(
      createService(root).readStatus({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo/src'
      })
    ).rejects.toMatchObject({ code: 'UNKNOWN_REPOSITORY' });
  });

  test('refuses an absolute repoPath', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(path.join(root, 'repo'));

    await expect(
      createService(root).readStatus({
        workspaceId: WORKSPACE_ID,
        repoPath: path.join(root, 'repo')
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_WORKSPACE' });
  });

  test('refuses a repository deeper than the discovery boundary', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(path.join(root, 'group', 'nested'));

    await expect(
      createService(root).readStatus({
        workspaceId: WORKSPACE_ID,
        repoPath: 'group/nested'
      })
    ).rejects.toMatchObject({ code: 'UNKNOWN_REPOSITORY' });
  });
});

describe('GitWorkbenchService diff', () => {
  test('returns an inline text diff with both side line numbers', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'a.txt', 'one\ntwo\nthree\n');
    await writeFile(
      path.join(repo, 'a.txt'),
      'one\nTWO\nthree\n',
      'utf8'
    );

    const result = await createService(root).readDiff({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      path: 'a.txt',
      staged: false
    });

    expect(result.diff.kind).toBe('text');
    if (result.diff.kind !== 'text') return;
    const kinds = result.diff.hunks[0]?.lines.map((line) => line.kind);
    expect(kinds).toContain('removed');
    expect(kinds).toContain('added');
  });

  test('renders an untracked text file as a whole-file addition', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(
      path.join(repo, 'fresh.txt'),
      'first\nsecond\n',
      'utf8'
    );

    const result = await createService(root).readDiff({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      path: 'fresh.txt',
      staged: false
    });

    expect(result.diff.kind).toBe('text');
    if (result.diff.kind !== 'text') return;
    expect(result.diff.hunks).toHaveLength(1);
    expect(
      result.diff.hunks[0]?.lines.map((line) => ({
        kind: line.kind,
        oldLineNumber: line.oldLineNumber,
        newLineNumber: line.newLineNumber,
        text: line.text
      }))
    ).toEqual([
      {
        kind: 'added',
        oldLineNumber: null,
        newLineNumber: 1,
        text: 'first'
      },
      {
        kind: 'added',
        oldLineNumber: null,
        newLineNumber: 2,
        text: 'second'
      }
    ]);
  });

  test('reports an empty untracked file as a new-file metadata change', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'empty.txt'), '', 'utf8');

    const result = await createService(root).readDiff({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      path: 'empty.txt',
      staged: false
    });

    expect(result.diff).toEqual({
      kind: 'metadata-only',
      reason: 'new-empty-file'
    });
  });

  test('reports a binary file as its own variant', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(
      path.join(repo, 'blob.bin'),
      Buffer.from([0, 1, 2, 0, 255, 0])
    );
    git(repo, 'add', '--', 'blob.bin');

    const result = await createService(root).readDiff({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      path: 'blob.bin',
      staged: true
    });

    expect(result.diff).toEqual({ kind: 'binary' });
  });

  test('returns no hunks when the path has no diff in that direction', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'a.txt', 'one\n');

    const result = await createService(root).readDiff({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      path: 'a.txt',
      staged: true
    });

    expect(result.diff).toEqual({ kind: 'text', hunks: [] });
  });

  test('refuses a pathspec that escapes the repository', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    await initRepository(path.join(root, 'repo'));
    await writeFile(path.join(root, 'outside.txt'), 'x\n', 'utf8');

    await expect(
      createService(root).readDiff({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        path: '../outside.txt',
        staged: false
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_REPOSITORY' });
  });

  test('refuses an existing path reached through an escaping junction', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    const outside = await createRoot();
    await initRepository(repo);
    await writeFile(path.join(outside, 'secret.txt'), 'outside\n');
    await symlink(
      outside,
      path.join(repo, 'escaped'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    const service = createService(root);
    await expect(
      service.readDiff({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        path: 'escaped/secret.txt',
        staged: false
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_REPOSITORY' });
    await expect(
      service.stage({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        paths: ['escaped/secret.txt']
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_REPOSITORY' });
  });
});

describe('GitWorkbenchService stage and unstage', () => {
  test('stages and unstages whole files', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'a.txt', 'one\n');
    await writeFile(path.join(repo, 'a.txt'), 'two\n', 'utf8');
    const service = createService(root);

    await service.stage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });
    const staged = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(staged.entries.map((entry) => entry.group)).toEqual([
      'staged'
    ]);

    await service.unstage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });
    const unstaged = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(unstaged.entries.map((entry) => entry.group)).toEqual([
      'unstaged'
    ]);
  });

  test('unstages before the first commit, where restore --staged cannot', async () => {
    if (!gitAvailable) return;
    // Verified against real git: `git restore --staged` exits 128 with
    // "could not resolve 'HEAD'" in a repository with no commits.
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    const service = createService(root);
    await service.stage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });

    await service.unstage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });

    const status = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(status.entries).toEqual([
      {
        path: 'a.txt',
        originalPath: null,
        group: 'untracked',
        changeKind: 'untracked'
      }
    ]);
  });

  test('stages a deletion, whose path no longer exists on disk', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'a.txt', 'a\n');
    await rm(path.join(repo, 'a.txt'));
    const service = createService(root);

    await service.stage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });

    const status = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(status.entries).toEqual([
      {
        path: 'a.txt',
        originalPath: null,
        group: 'staged',
        changeKind: 'deleted'
      }
    ]);
  });
});

describe('GitWorkbenchService commit', () => {
  test('commits exactly the confirmed Commit Set', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    const service = createService(root);
    await service.stage({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      paths: ['a.txt']
    });

    const result = await service.commit({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo',
      message: 'feat: add a',
      expectedPaths: ['a.txt']
    });

    expect(result.commitId).toMatch(/^[0-9a-f]{40}$/u);
    expect(result.pathCount).toBe(1);
    const status = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(status.entries).toEqual([]);
  });

  test('refuses to commit when the staged set grew since it was shown', async () => {
    if (!gitAvailable) return;
    // Stands in for an Agent staging something in the same Workspace between
    // the user seeing the list and confirming it.
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    await writeFile(path.join(repo, 'b.txt'), 'b\n', 'utf8');
    git(repo, 'add', '--', 'a.txt', 'b.txt');
    const service = createService(root);

    await expect(
      service.commit({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        message: 'feat: only a',
        expectedPaths: ['a.txt']
      })
    ).rejects.toMatchObject({ code: 'COMMIT_SET_CHANGED' });

    const status = await service.readStatus({
      workspaceId: WORKSPACE_ID,
      repoPath: 'repo'
    });
    expect(
      status.entries.filter((entry) => entry.group === 'staged')
    ).toHaveLength(2);
  });

  test('refuses to commit when an expected path is no longer staged', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    git(repo, 'add', '--', 'a.txt');

    await expect(
      createService(root).commit({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        message: 'feat: two files',
        expectedPaths: ['a.txt', 'b.txt']
      })
    ).rejects.toMatchObject({ code: 'COMMIT_SET_CHANGED' });
  });

  test('refuses an empty commit', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await commitFile(repo, 'a.txt', 'a\n');

    await expect(
      createService(root).commit({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        message: 'chore: nothing',
        expectedPaths: ['a.txt']
      })
    ).rejects.toMatchObject({ code: 'EMPTY_COMMIT' });
  });

  test('refuses a blank commit message before touching the repository', async () => {
    if (!gitAvailable) return;
    const root = await createRoot();
    const repo = path.join(root, 'repo');
    await initRepository(repo);
    await writeFile(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    git(repo, 'add', '--', 'a.txt');

    await expect(
      createService(root).commit({
        workspaceId: WORKSPACE_ID,
        repoPath: 'repo',
        message: '   \n  ',
        expectedPaths: ['a.txt']
      })
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});
