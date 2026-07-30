import { shallowRef, type ShallowRef } from 'vue';

import type {
  ChangeEntry,
  GitFileDiff,
  GitWorkbenchApi,
  GitWorkbenchErrorCode,
  StagingGroup,
  WorkspaceRepository
} from '../../src-shared/git-workbench-contract';

export interface GitWorkbenchControllerError {
  code: GitWorkbenchErrorCode;
  message: string;
  operation:
    | 'repositories'
    | 'status'
    | 'diff'
    | 'stage'
    | 'unstage'
    | 'commit';
}

export interface GitWorkbenchDiffView {
  path: string;
  staged: boolean;
  value: GitFileDiff | null;
}

export interface GitWorkbenchViewState {
  workspaceId: string | null;
  repositories: WorkspaceRepository[];
  selectedRepoPath: string | null;
  branch: string | null;
  entries: ChangeEntry[];
  loadingRepositories: boolean;
  loadingStatus: boolean;
  loadingDiff: boolean;
  diff: GitWorkbenchDiffView | null;
  selection: Record<StagingGroup, string[]>;
  mutating: boolean;
  commitMessage: string;
  lastCommit: { commitId: string; pathCount: number } | null;
  error: GitWorkbenchControllerError | null;
}

export interface GitWorkbenchController {
  readonly state: ShallowRef<GitWorkbenchViewState>;
  setWorkspace(workspaceId: string | null): void;
  open(): Promise<boolean>;
  selectRepository(repoPath: string): Promise<boolean>;
  followWorkspaceFile(relativePath: string): Promise<boolean>;
  openDiff(entry: ChangeEntry): Promise<boolean>;
  closeDiff(): void;
  setEntrySelected(entry: ChangeEntry, selected: boolean): void;
  stageSelected(): Promise<boolean>;
  unstageSelected(): Promise<boolean>;
  setCommitMessage(message: string): void;
  commit(): Promise<boolean>;
  clearError(): void;
}

const EMPTY_SELECTION: Record<StagingGroup, string[]> = {
  untracked: [],
  unstaged: [],
  staged: []
};

const EMPTY_STATE: GitWorkbenchViewState = {
  workspaceId: null,
  repositories: [],
  selectedRepoPath: null,
  branch: null,
  entries: [],
  loadingRepositories: false,
  loadingStatus: false,
  loadingDiff: false,
  diff: null,
  selection: EMPTY_SELECTION,
  mutating: false,
  commitMessage: '',
  lastCommit: null,
  error: null
};

export function createGitWorkbenchController(
  api: GitWorkbenchApi
): GitWorkbenchController {
  const state = shallowRef<GitWorkbenchViewState>({ ...EMPTY_STATE });
  let generation = 0;
  let diffGeneration = 0;

  function setWorkspace(workspaceId: string | null): void {
    generation += 1;
    diffGeneration += 1;
    state.value = {
      ...EMPTY_STATE,
      workspaceId,
      selection: { ...EMPTY_SELECTION }
    };
  }

  async function open(): Promise<boolean> {
    const workspaceId = state.value.workspaceId;
    if (workspaceId === null || state.value.mutating) {
      return false;
    }
    const previousRepoPath = state.value.selectedRepoPath;
    const requestGeneration = ++generation;
    diffGeneration += 1;
    state.value = {
      ...state.value,
      branch: null,
      entries: [],
      loadingRepositories: true,
      loadingStatus: false,
      loadingDiff: false,
      diff: null,
      selection: { ...EMPTY_SELECTION },
      mutating: false,
      error: null
    };

    let repositoriesResult;
    try {
      repositoriesResult = await api.repositories({ workspaceId });
    } catch (cause) {
      if (requestGeneration === generation) {
        state.value = {
          ...state.value,
          loadingRepositories: false,
          error: transportError('repositories', cause)
        };
      }
      return false;
    }
    if (requestGeneration !== generation) {
      return false;
    }
    if (!repositoriesResult.ok) {
      state.value = {
        ...state.value,
        loadingRepositories: false,
        error: {
          ...repositoriesResult.error,
          operation: 'repositories'
        }
      };
      return false;
    }
    if (repositoriesResult.value.workspaceId !== workspaceId) {
      state.value = {
        ...state.value,
        loadingRepositories: false,
        error: correlationError(
          'repositories',
          workspaceId,
          repositoriesResult.value.workspaceId
        )
      };
      return false;
    }

    const repositories = [...repositoriesResult.value.repositories];
    const selectedRepository =
      repositories.find(
        (repository) => repository.repoPath === previousRepoPath
      ) ?? repositories[0];
    state.value = {
      ...state.value,
      repositories,
      selectedRepoPath: selectedRepository?.repoPath ?? null,
      loadingRepositories: false,
      loadingStatus: selectedRepository !== undefined,
      error: null
    };
    if (selectedRepository === undefined) {
      return true;
    }

    return await loadStatus({
      requestGeneration,
      workspaceId,
      repoPath: selectedRepository.repoPath,
      finishMutation: false
    });
  }

  async function selectRepository(repoPath: string): Promise<boolean> {
    const workspaceId = state.value.workspaceId;
    if (
      workspaceId === null ||
      state.value.mutating ||
      !state.value.repositories.some(
        (repository) => repository.repoPath === repoPath
      )
    ) {
      return false;
    }
    if (state.value.selectedRepoPath === repoPath) {
      return true;
    }

    const requestGeneration = ++generation;
    diffGeneration += 1;
    state.value = {
      ...state.value,
      selectedRepoPath: repoPath,
      branch: null,
      entries: [],
      loadingStatus: true,
      loadingDiff: false,
      diff: null,
      selection: { ...EMPTY_SELECTION },
      error: null
    };
    return await loadStatus({
      requestGeneration,
      workspaceId,
      repoPath,
      finishMutation: false
    });
  }

  async function loadStatus(options: {
    requestGeneration: number;
    workspaceId: string;
    repoPath: string;
    finishMutation: boolean;
  }): Promise<boolean> {
    const {
      requestGeneration,
      workspaceId,
      repoPath,
      finishMutation
    } = options;
    let result;
    try {
      result = await api.status({ workspaceId, repoPath });
    } catch (cause) {
      if (requestGeneration === generation) {
        state.value = {
          ...state.value,
          loadingStatus: false,
          ...(finishMutation ? { mutating: false } : {}),
          error: transportError('status', cause)
        };
      }
      return false;
    }
    if (requestGeneration !== generation) {
      return false;
    }
    if (!result.ok) {
      state.value = {
        ...state.value,
        loadingStatus: false,
        ...(finishMutation ? { mutating: false } : {}),
        error: {
          ...result.error,
          operation: 'status'
        }
      };
      return false;
    }
    if (
      result.value.workspaceId !== workspaceId ||
      result.value.repoPath !== repoPath
    ) {
      state.value = {
        ...state.value,
        loadingStatus: false,
        ...(finishMutation ? { mutating: false } : {}),
        error: correlationError(
          'status',
          `${workspaceId}/${repoPath}`,
          `${result.value.workspaceId}/${result.value.repoPath}`
        )
      };
      return false;
    }
    state.value = {
      ...state.value,
      branch: result.value.branch,
      entries: [...result.value.entries],
      loadingStatus: false,
      ...(finishMutation ? { mutating: false } : {}),
      selection: { ...EMPTY_SELECTION },
      error: null
    };
    return true;
  }

  async function followWorkspaceFile(
    relativePath: string
  ): Promise<boolean> {
    const normalizedPath = relativePath.replaceAll('\\', '/');
    const repository = [...state.value.repositories]
      .sort((left, right) => right.repoPath.length - left.repoPath.length)
      .find(
        (candidate) =>
          candidate.repoPath === '' ||
          normalizedPath === candidate.repoPath ||
          normalizedPath.startsWith(`${candidate.repoPath}/`)
      );
    if (repository === undefined) {
      return false;
    }
    return await selectRepository(repository.repoPath);
  }

  async function openDiff(entry: ChangeEntry): Promise<boolean> {
    const { workspaceId, selectedRepoPath } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      state.value.mutating ||
      !state.value.entries.some(
        (candidate) =>
          candidate.path === entry.path &&
          candidate.group === entry.group
      )
    ) {
      return false;
    }

    const requestGeneration = generation;
    const requestDiffGeneration = ++diffGeneration;
    const staged = entry.group === 'staged';
    state.value = {
      ...state.value,
      loadingDiff: true,
      diff: {
        path: entry.path,
        staged,
        value: null
      },
      error: null
    };
    let result;
    try {
      result = await api.diff({
        workspaceId,
        repoPath: selectedRepoPath,
        path: entry.path,
        staged
      });
    } catch (cause) {
      if (
        requestGeneration === generation &&
        requestDiffGeneration === diffGeneration
      ) {
        state.value = {
          ...state.value,
          loadingDiff: false,
          error: transportError('diff', cause)
        };
      }
      return false;
    }
    if (
      requestGeneration !== generation ||
      requestDiffGeneration !== diffGeneration
    ) {
      return false;
    }
    if (!result.ok) {
      state.value = {
        ...state.value,
        loadingDiff: false,
        error: {
          ...result.error,
          operation: 'diff'
        }
      };
      return false;
    }
    if (
      result.value.workspaceId !== workspaceId ||
      result.value.repoPath !== selectedRepoPath ||
      result.value.path !== entry.path ||
      result.value.staged !== staged
    ) {
      state.value = {
        ...state.value,
        loadingDiff: false,
        error: correlationError(
          'diff',
          `${workspaceId}/${selectedRepoPath}/${entry.path}/${staged}`,
          `${result.value.workspaceId}/${result.value.repoPath}/${result.value.path}/${result.value.staged}`
        )
      };
      return false;
    }
    state.value = {
      ...state.value,
      loadingDiff: false,
      diff: {
        path: result.value.path,
        staged: result.value.staged,
        value: result.value.diff
      },
      error: null
    };
    return true;
  }

  function closeDiff(): void {
    diffGeneration += 1;
    state.value = {
      ...state.value,
      loadingDiff: false,
      diff: null,
      error:
        state.value.error?.operation === 'diff'
          ? null
          : state.value.error
    };
  }

  function setEntrySelected(
    entry: ChangeEntry,
    selected: boolean
  ): void {
    if (
      !state.value.entries.some(
        (candidate) =>
          candidate.path === entry.path &&
          candidate.group === entry.group
      )
    ) {
      return;
    }
    const paths = new Set(state.value.selection[entry.group]);
    if (selected) {
      paths.add(entry.path);
    } else {
      paths.delete(entry.path);
    }
    state.value = {
      ...state.value,
      selection: {
        ...state.value.selection,
        [entry.group]: [...paths]
      }
    };
  }

  async function stageSelected(): Promise<boolean> {
    const paths = selectedPathspecs(['untracked', 'unstaged']);
    return await mutateSelected(
      'stage',
      paths,
      async (request) => await api.stage(request)
    );
  }

  async function unstageSelected(): Promise<boolean> {
    return await mutateSelected(
      'unstage',
      selectedPathspecs(['staged']),
      async (request) => await api.unstage(request)
    );
  }

  function selectedPathspecs(
    groups: readonly StagingGroup[]
  ): string[] {
    const selected = new Set<string>();
    for (const entry of state.value.entries) {
      if (
        !groups.includes(entry.group) ||
        !state.value.selection[entry.group].includes(entry.path)
      ) {
        continue;
      }
      selected.add(entry.path);
      if (
        entry.changeKind === 'renamed' &&
        entry.originalPath !== null
      ) {
        selected.add(entry.originalPath);
      }
    }
    return [...selected];
  }

  async function mutateSelected(
    operation: 'stage' | 'unstage',
    paths: string[],
    invoke: GitWorkbenchApi['stage']
  ): Promise<boolean> {
    const { workspaceId, selectedRepoPath } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      paths.length === 0 ||
      state.value.mutating
    ) {
      return false;
    }

    const requestGeneration = generation;
    diffGeneration += 1;
    state.value = {
      ...state.value,
      mutating: true,
      loadingDiff: false,
      diff: null,
      error: null
    };
    let mutationResult;
    try {
      mutationResult = await invoke({
        workspaceId,
        repoPath: selectedRepoPath,
        paths
      });
    } catch (cause) {
      if (requestGeneration === generation) {
        state.value = {
          ...state.value,
          mutating: false,
          error: transportError(operation, cause)
        };
      }
      return false;
    }
    if (requestGeneration !== generation) {
      return false;
    }
    if (!mutationResult.ok) {
      state.value = {
        ...state.value,
        mutating: false,
        error: {
          ...mutationResult.error,
          operation
        }
      };
      return false;
    }
    if (
      mutationResult.value.workspaceId !== workspaceId ||
      mutationResult.value.repoPath !== selectedRepoPath
    ) {
      state.value = {
        ...state.value,
        mutating: false,
        error: correlationError(
          operation,
          `${workspaceId}/${selectedRepoPath}`,
          `${mutationResult.value.workspaceId}/${mutationResult.value.repoPath}`
        )
      };
      return false;
    }

    state.value = {
      ...state.value,
      selection: { ...EMPTY_SELECTION },
      loadingStatus: true
    };
    return await loadStatus({
      requestGeneration,
      workspaceId,
      repoPath: selectedRepoPath,
      finishMutation: true
    });
  }

  function setCommitMessage(message: string): void {
    state.value = {
      ...state.value,
      commitMessage: message,
      lastCommit: null,
      error:
        state.value.error?.operation === 'commit'
          ? null
          : state.value.error
    };
  }

  async function commit(): Promise<boolean> {
    const { workspaceId, selectedRepoPath, commitMessage } =
      state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      state.value.mutating
    ) {
      return false;
    }
    if (commitMessage.trim().length === 0) {
      state.value = {
        ...state.value,
        error: {
          code: 'INVALID_REQUEST',
          message: 'A commit message is required',
          operation: 'commit'
        }
      };
      return false;
    }
    const expectedPaths = [
      ...new Set(
        state.value.entries
          .filter((entry) => entry.group === 'staged')
          .map((entry) => entry.path)
      )
    ];
    if (expectedPaths.length === 0) {
      state.value = {
        ...state.value,
        error: {
          code: 'EMPTY_COMMIT',
          message: 'Nothing is staged in this repository',
          operation: 'commit'
        }
      };
      return false;
    }

    const requestGeneration = generation;
    diffGeneration += 1;
    state.value = {
      ...state.value,
      mutating: true,
      loadingDiff: false,
      diff: null,
      lastCommit: null,
      error: null
    };
    let commitResult;
    try {
      commitResult = await api.commit({
        workspaceId,
        repoPath: selectedRepoPath,
        message: commitMessage,
        expectedPaths
      });
    } catch (cause) {
      if (requestGeneration === generation) {
        state.value = {
          ...state.value,
          mutating: false,
          error: transportError('commit', cause)
        };
      }
      return false;
    }
    if (requestGeneration !== generation) {
      return false;
    }
    if (!commitResult.ok) {
      state.value = {
        ...state.value,
        mutating: false,
        error: {
          ...commitResult.error,
          operation: 'commit'
        }
      };
      return false;
    }
    if (
      commitResult.value.workspaceId !== workspaceId ||
      commitResult.value.repoPath !== selectedRepoPath
    ) {
      state.value = {
        ...state.value,
        mutating: false,
        error: correlationError(
          'commit',
          `${workspaceId}/${selectedRepoPath}`,
          `${commitResult.value.workspaceId}/${commitResult.value.repoPath}`
        )
      };
      return false;
    }

    state.value = {
      ...state.value,
      commitMessage: '',
      lastCommit: {
        commitId: commitResult.value.commitId,
        pathCount: commitResult.value.pathCount
      },
      selection: { ...EMPTY_SELECTION },
      loadingStatus: true
    };
    await loadStatus({
      requestGeneration,
      workspaceId,
      repoPath: selectedRepoPath,
      finishMutation: true
    });
    return true;
  }

  function clearError(): void {
    if (state.value.error === null) {
      return;
    }
    state.value = {
      ...state.value,
      error: null
    };
  }

  return {
    state,
    setWorkspace,
    open,
    selectRepository,
    followWorkspaceFile,
    openDiff,
    closeDiff,
    setEntrySelected,
    stageSelected,
    unstageSelected,
    setCommitMessage,
    commit,
    clearError
  };
}

function transportError(
  operation: GitWorkbenchControllerError['operation'],
  cause: unknown
): GitWorkbenchControllerError {
  return {
    code: 'INTERNAL_ERROR',
    message: `Git ${operation} request failed: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    operation
  };
}

function correlationError(
  operation: GitWorkbenchControllerError['operation'],
  expected: string,
  actual: string
): GitWorkbenchControllerError {
  return {
    code: 'INTERNAL_ERROR',
    message: `Git ${operation} response correlation mismatch: expected ${expected}, received ${actual}`,
    operation
  };
}
