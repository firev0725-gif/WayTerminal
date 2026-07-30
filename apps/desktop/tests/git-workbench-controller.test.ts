import { describe, expect, test, vi } from 'vitest';

import { createGitWorkbenchController } from '../src-renderer/composables/git-workbench-controller';
import type {
  ChangeEntry,
  GitDiffRequest,
  GitWorkbenchApi
} from '../src-shared/git-workbench-contract';

describe('Git workbench controller', () => {
  test('opening CHANGES discovers repositories and loads the first repository status', async () => {
    const workspaceId = crypto.randomUUID();
    const repositories = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repositories: [
          { repoPath: 'frontend', name: 'frontend' },
          { repoPath: 'backend', name: 'backend' }
        ]
      }
    }));
    const status = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'frontend',
        branch: 'feat/changes',
        entries: [
          {
            path: 'src/App.vue',
            originalPath: null,
            group: 'unstaged' as const,
            changeKind: 'modified' as const
          }
        ]
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({ repositories, status })
    );
    controller.setWorkspace(workspaceId);

    await expect(controller.open()).resolves.toBe(true);

    expect(repositories).toHaveBeenCalledExactlyOnceWith({ workspaceId });
    expect(status).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'frontend'
    });
    expect(controller.state.value).toMatchObject({
      workspaceId,
      repositories: [
        { repoPath: 'frontend', name: 'frontend' },
        { repoPath: 'backend', name: 'backend' }
      ],
      selectedRepoPath: 'frontend',
      branch: 'feat/changes',
      entries: [
        {
          path: 'src/App.vue',
          group: 'unstaged',
          changeKind: 'modified'
        }
      ],
      loadingRepositories: false,
      loadingStatus: false,
      error: null
    });
  });

  test('FILES selection follows a discovered repository and ignores paths outside every repository', async () => {
    const workspaceId = crypto.randomUUID();
    const status = vi.fn(async ({ repoPath }) => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath,
        branch: repoPath === 'frontend' ? 'main' : 'api-work',
        entries: []
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [
                { repoPath: 'frontend', name: 'frontend' },
                { repoPath: 'backend', name: 'backend' }
              ]
            }
          };
        },
        status
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();

    await expect(
      controller.followWorkspaceFile('backend/src/server.ts')
    ).resolves.toBe(true);
    await expect(
      controller.followWorkspaceFile('notes/decision.md')
    ).resolves.toBe(false);

    expect(status).toHaveBeenNthCalledWith(2, {
      workspaceId,
      repoPath: 'backend'
    });
    expect(status).toHaveBeenCalledTimes(2);
    expect(controller.state.value).toMatchObject({
      selectedRepoPath: 'backend',
      branch: 'api-work'
    });
  });

  test('opens a staged Change Entry review through the selected Workspace Repository', async () => {
    const workspaceId = crypto.randomUUID();
    const entry = {
      path: 'src/index.ts',
      originalPath: null,
      group: 'staged' as const,
      changeKind: 'modified' as const
    };
    const diff = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        path: entry.path,
        staged: true,
        diff: {
          kind: 'text' as const,
          hunks: [
            {
              header: '@@ -1 +1 @@',
              lines: [
                {
                  kind: 'added' as const,
                  text: 'const ready = true;',
                  oldLineNumber: null,
                  newLineNumber: 1
                }
              ]
            }
          ]
        }
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        async status() {
          return {
            ok: true,
            value: {
              workspaceId,
              repoPath: 'app',
              branch: 'main',
              entries: [entry]
            }
          };
        },
        diff
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();

    await expect(controller.openReview(entry)).resolves.toBe(true);

    expect(diff).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      path: 'src/index.ts',
      staged: true
    });
    expect(controller.state.value).toMatchObject({
      review: {
        phase: 'ready',
        entry: {
          path: 'src/index.ts',
          group: 'staged'
        },
        position: 1,
        total: 1,
        value: {
          kind: 'text',
          hunks: [
            {
              header: '@@ -1 +1 @@'
            }
          ]
        }
      }
    });

    controller.closeReview();

    expect(controller.state.value.review).toBeNull();
  });

  test('stages the selected whole-file Change Entries and refreshes status', async () => {
    const workspaceId = crypto.randomUUID();
    const untracked = {
      path: 'src/new.ts',
      originalPath: null,
      group: 'untracked' as const,
      changeKind: 'untracked' as const
    };
    const unstaged = {
      path: 'src/changed.ts',
      originalPath: null,
      group: 'unstaged' as const,
      changeKind: 'modified' as const
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [untracked, unstaged]
        }
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [
            {
              ...unstaged,
              group: 'staged' as const
            },
            {
              ...untracked,
              group: 'staged' as const,
              changeKind: 'added' as const
            }
          ]
        }
      });
    const stage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 2
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        status,
        stage
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    controller.setEntrySelected(untracked, true);
    controller.setEntrySelected(unstaged, true);

    await expect(controller.stageSelected()).resolves.toBe(true);

    expect(stage).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      paths: ['src/new.ts', 'src/changed.ts']
    });
    expect(status).toHaveBeenCalledTimes(2);
    expect(controller.state.value).toMatchObject({
      selection: {
        untracked: [],
        unstaged: [],
        staged: []
      },
      entries: [
        { path: 'src/changed.ts', group: 'staged' },
        { path: 'src/new.ts', group: 'staged' }
      ],
      mutating: false,
      error: null
    });
  });

  test('unstages only the selected staged Change Entries and refreshes status', async () => {
    const workspaceId = crypto.randomUUID();
    const stagedEntry = {
      path: 'src/ready.ts',
      originalPath: null,
      group: 'staged' as const,
      changeKind: 'modified' as const
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [stagedEntry]
        }
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [
            {
              ...stagedEntry,
              group: 'unstaged' as const
            }
          ]
        }
      });
    const unstage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 1
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        status,
        unstage
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    controller.setEntrySelected(stagedEntry, true);

    await expect(controller.unstageSelected()).resolves.toBe(true);

    expect(unstage).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      paths: ['src/ready.ts']
    });
    expect(status).toHaveBeenCalledTimes(2);
    expect(controller.state.value).toMatchObject({
      selection: {
        staged: []
      },
      entries: [
        { path: 'src/ready.ts', group: 'unstaged' }
      ],
      mutating: false,
      error: null
    });
  });

  test('unstages both sides of a selected rename', async () => {
    const workspaceId = crypto.randomUUID();
    const rename = {
      path: 'src/after.ts',
      originalPath: 'src/before.ts',
      group: 'staged' as const,
      changeKind: 'renamed' as const
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [rename]
        }
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: []
        }
      });
    const unstage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 2
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        status,
        unstage
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    controller.setEntrySelected(rename, true);

    await expect(controller.unstageSelected()).resolves.toBe(true);

    expect(unstage).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      paths: ['src/after.ts', 'src/before.ts']
    });
  });

  test('commits exactly the displayed Commit Set and refreshes status', async () => {
    const workspaceId = crypto.randomUUID();
    const stagedEntries = [
      {
        path: 'src/one.ts',
        originalPath: null,
        group: 'staged' as const,
        changeKind: 'modified' as const
      },
      {
        path: 'src/two.ts',
        originalPath: null,
        group: 'staged' as const,
        changeKind: 'added' as const
      }
    ];
    const remaining = {
      path: 'README.md',
      originalPath: null,
      group: 'unstaged' as const,
      changeKind: 'modified' as const
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [...stagedEntries, remaining]
        }
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [remaining]
        }
      });
    const commit = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        commitId: 'abcd1234',
        pathCount: 2
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        status,
        commit
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    controller.setCommitMessage('Ship the workbench');

    await expect(controller.commit()).resolves.toBe(true);

    expect(commit).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      message: 'Ship the workbench',
      expectedPaths: ['src/one.ts', 'src/two.ts']
    });
    expect(controller.state.value).toMatchObject({
      commitMessage: '',
      lastCommit: {
        commitId: 'abcd1234',
        pathCount: 2
      },
      entries: [{ path: 'README.md', group: 'unstaged' }],
      mutating: false,
      error: null
    });
  });

  test('surfaces a typed failure and lets the user explicitly clear it', async () => {
    const workspaceId = crypto.randomUUID();
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: false,
            error: {
              code: 'GIT_NOT_FOUND',
              message: 'Git is not installed'
            }
          };
        }
      })
    );
    controller.setWorkspace(workspaceId);

    await expect(controller.open()).resolves.toBe(false);
    expect(controller.state.value.error).toEqual({
      code: 'GIT_NOT_FOUND',
      message: 'Git is not installed',
      operation: 'repositories'
    });

    controller.clearError();

    expect(controller.state.value.error).toBeNull();
  });

  test('discards a repository response that arrives after the Active Workspace changes', async () => {
    const firstWorkspaceId = crypto.randomUUID();
    const secondWorkspaceId = crypto.randomUUID();
    const firstRepositories = deferred<
      Awaited<ReturnType<GitWorkbenchApi['repositories']>>
    >();
    const controller = createGitWorkbenchController(
      gitApi({
        repositories: vi.fn(async ({ workspaceId }) => {
          if (workspaceId === firstWorkspaceId) {
            return await firstRepositories.promise;
          }
          return {
            ok: true as const,
            value: {
              workspaceId: secondWorkspaceId,
              repositories: [
                { repoPath: 'second', name: 'second' }
              ]
            }
          };
        }),
        async status() {
          return {
            ok: true,
            value: {
              workspaceId: secondWorkspaceId,
              repoPath: 'second',
              branch: 'second-work',
              entries: []
            }
          };
        }
      })
    );
    controller.setWorkspace(firstWorkspaceId);
    const staleOpen = controller.open();
    controller.setWorkspace(secondWorkspaceId);

    await expect(controller.open()).resolves.toBe(true);
    firstRepositories.resolve({
      ok: true,
      value: {
        workspaceId: firstWorkspaceId,
        repositories: [{ repoPath: 'first', name: 'first' }]
      }
    });
    await expect(staleOpen).resolves.toBe(false);

    expect(controller.state.value).toMatchObject({
      workspaceId: secondWorkspaceId,
      repositories: [{ repoPath: 'second', name: 'second' }],
      selectedRepoPath: 'second',
      branch: 'second-work',
      loadingRepositories: false,
      loadingStatus: false
    });
  });

  test('clears repositories, Change Entries, selection, Diff, commit draft, and errors on Workspace switch', async () => {
    const firstWorkspaceId = crypto.randomUUID();
    const secondWorkspaceId = crypto.randomUUID();
    const unstaged = {
      path: 'src/dirty.ts',
      originalPath: null,
      group: 'unstaged' as const,
      changeKind: 'modified' as const
    };
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId: firstWorkspaceId,
              repositories: [{ repoPath: 'app', name: 'app' }]
            }
          };
        },
        async status() {
          return {
            ok: true,
            value: {
              workspaceId: firstWorkspaceId,
              repoPath: 'app',
              branch: 'main',
              entries: [unstaged]
            }
          };
        },
        async diff() {
          return {
            ok: false,
            error: {
              code: 'OUTPUT_TOO_LARGE',
              message: 'The diff is too large'
            }
          };
        }
      })
    );
    controller.setWorkspace(firstWorkspaceId);
    await controller.open();
    controller.setEntrySelected(unstaged, true);
    controller.setCommitMessage('Do not carry this across');
    await controller.openReview(unstaged);

    controller.setWorkspace(secondWorkspaceId);

    expect(controller.state.value).toEqual({
      workspaceId: secondWorkspaceId,
      repositories: [],
      selectedRepoPath: null,
      branch: null,
      entries: [],
      loadingRepositories: false,
      loadingStatus: false,
      review: null,
      diffLayout: 'inline',
      selection: {
        untracked: [],
        unstaged: [],
        staged: []
      },
      mutating: false,
      commitMessage: '',
      lastCommit: null,
      error: null
    });
  });

  test('explicit refresh preserves the selected Workspace Repository while it still exists', async () => {
    const workspaceId = crypto.randomUUID();
    const status = vi.fn(async ({ repoPath }) => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath,
        branch: `${repoPath}-branch`,
        entries: []
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [
                { repoPath: 'frontend', name: 'frontend' },
                { repoPath: 'backend', name: 'backend' }
              ]
            }
          };
        },
        status
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.selectRepository('backend');

    await expect(controller.open()).resolves.toBe(true);

    expect(controller.state.value).toMatchObject({
      selectedRepoPath: 'backend',
      branch: 'backend-branch'
    });
    expect(status).toHaveBeenLastCalledWith({
      workspaceId,
      repoPath: 'backend'
    });
  });

  test('does not invalidate an in-flight staging mutation with a CHANGES refresh', async () => {
    const workspaceId = crypto.randomUUID();
    const entry = {
      path: 'src/work.ts',
      originalPath: null,
      group: 'unstaged' as const,
      changeKind: 'modified' as const
    };
    const staged = {
      ...entry,
      group: 'staged' as const
    };
    const mutation = deferred<
      Awaited<ReturnType<GitWorkbenchApi['stage']>>
    >();
    const repositories = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repositories: [{ repoPath: 'app', name: 'app' }]
      }
    }));
    const status = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [entry]
        }
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          workspaceId,
          repoPath: 'app',
          branch: 'main',
          entries: [staged]
        }
      });
    const controller = createGitWorkbenchController(
      gitApi({
        repositories,
        status,
        stage: vi.fn(async () => await mutation.promise)
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    controller.setEntrySelected(entry, true);
    const staging = controller.stageSelected();

    await expect(controller.open()).resolves.toBe(false);
    mutation.resolve({
      ok: true,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 1
      }
    });
    await expect(staging).resolves.toBe(true);

    expect(repositories).toHaveBeenCalledTimes(1);
    expect(controller.state.value).toMatchObject({
      entries: [{ path: 'src/work.ts', group: 'staged' }],
      mutating: false,
      error: null
    });
  });

  test('rejects a status response correlated to a different Workspace Repository', async () => {
    const workspaceId = crypto.randomUUID();
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return {
            ok: true,
            value: {
              workspaceId,
              repositories: [
                { repoPath: 'frontend', name: 'frontend' }
              ]
            }
          };
        },
        async status() {
          return {
            ok: true,
            value: {
              workspaceId,
              repoPath: 'backend',
              branch: 'wrong-repository',
              entries: []
            }
          };
        }
      })
    );
    controller.setWorkspace(workspaceId);

    await expect(controller.open()).resolves.toBe(false);

    expect(controller.state.value).toMatchObject({
      selectedRepoPath: 'frontend',
      branch: null,
      entries: [],
      loadingStatus: false,
      error: {
        code: 'INTERNAL_ERROR',
        operation: 'status',
        message: expect.stringContaining('backend')
      }
    });
  });

  test('builds one deterministic Review Queue with distinct partially staged identities', async () => {
    const workspaceId = crypto.randomUUID();
    const entries: ChangeEntry[] = [
      changedEntry('src/shared.ts', 'staged'),
      changedEntry('src/zeta.ts', 'unstaged'),
      changedEntry('src/beta.ts', 'untracked'),
      changedEntry('src/shared.ts', 'unstaged'),
      changedEntry('src/alpha.ts', 'untracked')
    ];
    const diff = vi.fn(async (request: GitDiffRequest) =>
      successfulDiff(request)
    );
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        async status() {
          return statusResult(workspaceId, entries);
        },
        diff
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();

    await expect(controller.openReview()).resolves.toBe(true);
    expect(controller.state.value.review).toMatchObject({
      entry: { path: 'src/alpha.ts', group: 'untracked' },
      position: 1,
      total: 5
    });
    await expect(controller.moveReview('previous')).resolves.toBe(
      false
    );

    const expectedOrder = [
      ['src/beta.ts', 'untracked'],
      ['src/shared.ts', 'unstaged'],
      ['src/zeta.ts', 'unstaged'],
      ['src/shared.ts', 'staged']
    ] as const;
    for (const [path, group] of expectedOrder) {
      await expect(controller.moveReview('next')).resolves.toBe(true);
      expect(controller.state.value.review).toMatchObject({
        entry: { path, group }
      });
    }
    await expect(controller.moveReview('next')).resolves.toBe(false);
    expect(diff).toHaveBeenCalledTimes(5);
    expect(diff).toHaveBeenNthCalledWith(3, {
      workspaceId,
      repoPath: 'app',
      path: 'src/shared.ts',
      staged: false
    });
    expect(diff).toHaveBeenNthCalledWith(5, {
      workspaceId,
      repoPath: 'app',
      path: 'src/shared.ts',
      staged: true
    });
  });

  test('keeps the Diff layout for the Renderer lifetime but clears Review scope on Workspace switch', async () => {
    const firstWorkspaceId = crypto.randomUUID();
    const secondWorkspaceId = crypto.randomUUID();
    const entry = changedEntry('src/app.ts', 'unstaged');
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(firstWorkspaceId);
        },
        async status() {
          return statusResult(firstWorkspaceId, [entry]);
        },
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(firstWorkspaceId);
    await controller.open();
    controller.setDiffLayout('side-by-side');
    await controller.openReview(entry);
    controller.closeReview();

    expect(controller.state.value).toMatchObject({
      review: null,
      diffLayout: 'side-by-side'
    });

    controller.setWorkspace(secondWorkspaceId);

    expect(controller.state.value).toMatchObject({
      workspaceId: secondWorkspaceId,
      review: null,
      diffLayout: 'side-by-side'
    });
  });

  test('does not start a second hidden Diff while Review navigation is loading', async () => {
    const workspaceId = crypto.randomUUID();
    const entries = [
      changedEntry('src/a.ts', 'unstaged'),
      changedEntry('src/b.ts', 'unstaged')
    ];
    const pendingDiff = deferred<
      Awaited<ReturnType<GitWorkbenchApi['diff']>>
    >();
    const diff = vi.fn(async () => await pendingDiff.promise);
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        async status() {
          return statusResult(workspaceId, entries);
        },
        diff
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();

    const opening = controller.openReview();
    expect(controller.state.value.review?.phase).toBe('loading');
    await expect(controller.moveReview('next')).resolves.toBe(false);
    expect(diff).toHaveBeenCalledTimes(1);

    pendingDiff.resolve(
      successfulDiff({
        workspaceId,
        repoPath: 'app',
        path: 'src/a.ts',
        staged: false
      })
    );
    await expect(opening).resolves.toBe(true);
  });

  test('explicit Review refresh preserves exact identity then falls back to the prior ordinal', async () => {
    const workspaceId = crypto.randomUUID();
    const original = [
      changedEntry('src/a.ts', 'untracked'),
      changedEntry('src/b.ts', 'unstaged'),
      changedEntry('src/c.ts', 'staged')
    ];
    const withEarlierEntry = [
      changedEntry('src/0.ts', 'untracked'),
      ...original
    ];
    const withoutCurrent = [
      changedEntry('src/0.ts', 'untracked'),
      changedEntry('src/a.ts', 'untracked'),
      changedEntry('src/c.ts', 'staged')
    ];
    const status = vi
      .fn()
      .mockResolvedValueOnce(statusResult(workspaceId, original))
      .mockResolvedValueOnce(
        statusResult(workspaceId, withEarlierEntry)
      )
      .mockResolvedValueOnce(
        statusResult(workspaceId, withoutCurrent)
      );
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview(original[1]);

    await expect(controller.refreshReview()).resolves.toBe(true);
    expect(controller.state.value.review).toMatchObject({
      entry: { path: 'src/b.ts', group: 'unstaged' },
      position: 3,
      total: 4
    });

    await expect(controller.refreshReview()).resolves.toBe(true);
    expect(controller.state.value.review).toMatchObject({
      entry: { path: 'src/c.ts', group: 'staged' },
      position: 3,
      total: 3
    });
  });

  test('keeps the previous successful Review atomically when refreshed Diff loading fails', async () => {
    const workspaceId = crypto.randomUUID();
    const original = [changedEntry('src/a.ts', 'unstaged')];
    const refreshed = [
      changedEntry('src/0.ts', 'untracked'),
      ...original
    ];
    const status = vi
      .fn()
      .mockResolvedValueOnce(statusResult(workspaceId, original))
      .mockResolvedValueOnce(statusResult(workspaceId, refreshed));
    const diff = vi
      .fn()
      .mockImplementationOnce(async (request: GitDiffRequest) =>
        successfulDiff(request)
      )
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: 'GIT_COMMAND_FAILED' as const,
          message: 'Diff changed while reading'
        }
      });
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        diff
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview();
    const previousValue = controller.state.value.review?.value;

    await expect(controller.refreshReview()).resolves.toBe(false);

    expect(controller.state.value.entries).toEqual(original);
    expect(controller.state.value.review).toMatchObject({
      phase: 'failed',
      entry: { path: 'src/a.ts', group: 'unstaged' },
      position: 1,
      total: 1,
      value: previousValue
    });
    expect(controller.state.value.error).toMatchObject({
      code: 'GIT_COMMAND_FAILED',
      operation: 'diff'
    });
  });

  test('stages the exact current Review item and advances only through the original Queue', async () => {
    const workspaceId = crypto.randomUUID();
    const current = changedEntry('src/a.ts', 'untracked');
    const successor = changedEntry('src/b.ts', 'unstaged');
    const finalEntry = changedEntry('src/c.ts', 'staged');
    const external = changedEntry('src/external.ts', 'untracked');
    const newlyStaged = {
      ...current,
      group: 'staged' as const,
      changeKind: 'added' as const
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce(
        statusResult(workspaceId, [finalEntry, successor, current])
      )
      .mockResolvedValueOnce(
        statusResult(workspaceId, [
          external,
          successor,
          newlyStaged,
          finalEntry
        ])
      );
    const stage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 1
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        stage,
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview();

    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(true);

    expect(stage).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      paths: ['src/a.ts']
    });
    expect(controller.state.value.entries).toEqual([
      external,
      successor,
      newlyStaged,
      finalEntry
    ]);
    expect(controller.state.value.review).toMatchObject({
      phase: 'ready',
      entry: { path: 'src/b.ts', group: 'unstaged' },
      position: 1,
      total: 2
    });
  });

  test('uses both rename paths for the current action and completes without wrapping', async () => {
    const workspaceId = crypto.randomUUID();
    const rename: ChangeEntry = {
      path: 'src/after.ts',
      originalPath: 'src/before.ts',
      group: 'staged',
      changeKind: 'renamed'
    };
    const status = vi
      .fn()
      .mockResolvedValueOnce(statusResult(workspaceId, [rename]))
      .mockResolvedValueOnce(statusResult(workspaceId, []));
    const unstage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 2
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        unstage,
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview();

    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(true);

    expect(unstage).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      repoPath: 'app',
      paths: ['src/after.ts', 'src/before.ts']
    });
    expect(controller.state.value.review).toEqual({
      phase: 'complete',
      entry: null,
      position: 0,
      total: 0,
      value: null
    });
  });

  test('marks Review stale after an unaccepted mutation response and recovers only through Refresh', async () => {
    const workspaceId = crypto.randomUUID();
    const unstaged = changedEntry('src/a.ts', 'unstaged');
    const staged = changedEntry('src/a.ts', 'staged');
    const status = vi
      .fn()
      .mockResolvedValueOnce(statusResult(workspaceId, [unstaged]))
      .mockResolvedValueOnce(statusResult(workspaceId, [staged]));
    const stage = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: 'GIT_COMMAND_FAILED' as const,
        message: 'Result unavailable'
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        stage,
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview();

    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(false);
    expect(controller.state.value.review).toMatchObject({
      phase: 'stale',
      entry: { path: 'src/a.ts', group: 'unstaged' }
    });
    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(false);
    await expect(controller.moveReview('next')).resolves.toBe(false);
    expect(stage).toHaveBeenCalledTimes(1);

    await expect(controller.refreshReview()).resolves.toBe(true);
    expect(controller.state.value.review).toMatchObject({
      phase: 'ready',
      entry: { path: 'src/a.ts', group: 'staged' }
    });
  });

  test('does not replay a successful mutation when its status refresh fails', async () => {
    const workspaceId = crypto.randomUUID();
    const entry = changedEntry('src/a.ts', 'unstaged');
    const status = vi
      .fn()
      .mockResolvedValueOnce(statusResult(workspaceId, [entry]))
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: 'GIT_TIMEOUT' as const,
          message: 'Status timed out'
        }
      });
    const stage = vi.fn(async () => ({
      ok: true as const,
      value: {
        workspaceId,
        repoPath: 'app',
        pathCount: 1
      }
    }));
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(workspaceId);
        },
        status,
        stage,
        async diff(request) {
          return successfulDiff(request);
        }
      })
    );
    controller.setWorkspace(workspaceId);
    await controller.open();
    await controller.openReview();

    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(false);

    expect(controller.state.value.review?.phase).toBe('stale');
    expect(controller.state.value.error?.message).toContain(
      'succeeded, but status refresh failed'
    );
    await expect(
      controller.applyCurrentReviewAction()
    ).resolves.toBe(false);
    expect(stage).toHaveBeenCalledTimes(1);
  });

  test('discards a late Review Diff after the Active Workspace changes', async () => {
    const firstWorkspaceId = crypto.randomUUID();
    const secondWorkspaceId = crypto.randomUUID();
    const entry = changedEntry('src/a.ts', 'unstaged');
    const pendingDiff = deferred<
      Awaited<ReturnType<GitWorkbenchApi['diff']>>
    >();
    const controller = createGitWorkbenchController(
      gitApi({
        async repositories() {
          return repositoryResult(firstWorkspaceId);
        },
        async status() {
          return statusResult(firstWorkspaceId, [entry]);
        },
        async diff() {
          return await pendingDiff.promise;
        }
      })
    );
    controller.setWorkspace(firstWorkspaceId);
    await controller.open();
    const opening = controller.openReview();

    controller.setWorkspace(secondWorkspaceId);
    pendingDiff.resolve(
      successfulDiff({
        workspaceId: firstWorkspaceId,
        repoPath: 'app',
        path: entry.path,
        staged: false
      })
    );

    await expect(opening).resolves.toBe(false);
    expect(controller.state.value).toMatchObject({
      workspaceId: secondWorkspaceId,
      review: null,
      entries: []
    });
  });
});

function gitApi(
  overrides: Partial<GitWorkbenchApi> = {}
): GitWorkbenchApi {
  return {
    repositories: vi.fn(),
    status: vi.fn(),
    diff: vi.fn(),
    stage: vi.fn(),
    unstage: vi.fn(),
    commit: vi.fn(),
    ...overrides
  } as GitWorkbenchApi;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function changedEntry(
  path: string,
  group: ChangeEntry['group']
): ChangeEntry {
  return {
    path,
    originalPath: null,
    group,
    changeKind: group === 'untracked' ? 'untracked' : 'modified'
  };
}

function repositoryResult(workspaceId: string) {
  return {
    ok: true as const,
    value: {
      workspaceId,
      repositories: [{ repoPath: 'app', name: 'app' }]
    }
  };
}

function statusResult(
  workspaceId: string,
  entries: ChangeEntry[]
) {
  return {
    ok: true as const,
    value: {
      workspaceId,
      repoPath: 'app',
      branch: 'main',
      entries
    }
  };
}

function successfulDiff(request: GitDiffRequest) {
  return {
    ok: true as const,
    value: {
      ...request,
      diff: {
        kind: 'text' as const,
        hunks: [
          {
            header: '@@ -1 +1 @@',
            lines: [
              {
                kind: 'context' as const,
                text: request.path,
                oldLineNumber: 1,
                newLineNumber: 1
              }
            ]
          }
        ]
      }
    }
  };
}
