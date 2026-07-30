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

export type GitDiffLayout = 'inline' | 'side-by-side';
export type GitDiffReviewDirection = 'previous' | 'next';
export type ActiveGitDiffReviewPhase =
  | 'loading'
  | 'ready'
  | 'mutating'
  | 'failed'
  | 'stale';

export interface ActiveGitDiffReviewView {
  phase: ActiveGitDiffReviewPhase;
  entry: ChangeEntry;
  position: number;
  total: number;
  value: GitFileDiff | null;
}

export interface CompleteGitDiffReviewView {
  phase: 'complete';
  entry: null;
  position: 0;
  total: 0;
  value: null;
}

export type GitDiffReviewView =
  | ActiveGitDiffReviewView
  | CompleteGitDiffReviewView;

export interface GitWorkbenchViewState {
  workspaceId: string | null;
  repositories: WorkspaceRepository[];
  selectedRepoPath: string | null;
  branch: string | null;
  entries: ChangeEntry[];
  loadingRepositories: boolean;
  loadingStatus: boolean;
  review: GitDiffReviewView | null;
  diffLayout: GitDiffLayout;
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
  openReview(entry?: ChangeEntry): Promise<boolean>;
  moveReview(direction: GitDiffReviewDirection): Promise<boolean>;
  refreshReview(): Promise<boolean>;
  applyCurrentReviewAction(): Promise<boolean>;
  setDiffLayout(layout: GitDiffLayout): void;
  closeReview(): void;
  setEntrySelected(entry: ChangeEntry, selected: boolean): void;
  stageSelected(): Promise<boolean>;
  unstageSelected(): Promise<boolean>;
  setCommitMessage(message: string): void;
  commit(): Promise<boolean>;
  clearError(): void;
}

interface LoadedStatus {
  branch: string | null;
  entries: ChangeEntry[];
}

type ControllerRequestResult<Value> =
  | { ok: true; value: Value }
  | { ok: false; error: GitWorkbenchControllerError };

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
  review: null,
  diffLayout: 'inline',
  selection: EMPTY_SELECTION,
  mutating: false,
  commitMessage: '',
  lastCommit: null,
  error: null
};

const STAGING_GROUP_ORDER: Record<StagingGroup, number> = {
  untracked: 0,
  unstaged: 1,
  staged: 2
};

export function createGitWorkbenchController(
  api: GitWorkbenchApi
): GitWorkbenchController {
  const state = shallowRef<GitWorkbenchViewState>({ ...EMPTY_STATE });
  let generation = 0;
  let reviewGeneration = 0;
  let reviewQueue: ChangeEntry[] = [];
  let reviewCursor = -1;

  function resetReview(): void {
    reviewGeneration += 1;
    reviewQueue = [];
    reviewCursor = -1;
  }

  function setWorkspace(workspaceId: string | null): void {
    generation += 1;
    resetReview();
    state.value = {
      ...EMPTY_STATE,
      workspaceId,
      diffLayout: state.value.diffLayout,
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
    resetReview();
    state.value = {
      ...state.value,
      branch: null,
      entries: [],
      loadingRepositories: true,
      loadingStatus: false,
      review: null,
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
    resetReview();
    state.value = {
      ...state.value,
      selectedRepoPath: repoPath,
      branch: null,
      entries: [],
      loadingStatus: true,
      review: null,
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

  async function requestStatus(
    workspaceId: string,
    repoPath: string
  ): Promise<ControllerRequestResult<LoadedStatus>> {
    let result;
    try {
      result = await api.status({ workspaceId, repoPath });
    } catch (cause) {
      return {
        ok: false,
        error: transportError('status', cause)
      };
    }
    if (!result.ok) {
      return {
        ok: false,
        error: {
          ...result.error,
          operation: 'status'
        }
      };
    }
    if (
      result.value.workspaceId !== workspaceId ||
      result.value.repoPath !== repoPath
    ) {
      return {
        ok: false,
        error: correlationError(
          'status',
          `${workspaceId}/${repoPath}`,
          `${result.value.workspaceId}/${result.value.repoPath}`
        )
      };
    }
    return {
      ok: true,
      value: {
        branch: result.value.branch,
        entries: result.value.entries.map((entry) => ({ ...entry }))
      }
    };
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
    const result = await requestStatus(workspaceId, repoPath);
    if (requestGeneration !== generation) {
      return false;
    }
    if (!result.ok) {
      state.value = {
        ...state.value,
        loadingStatus: false,
        ...(finishMutation ? { mutating: false } : {}),
        error: result.error
      };
      return false;
    }
    state.value = {
      ...state.value,
      branch: result.value.branch,
      entries: result.value.entries,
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

  async function requestDiff(
    workspaceId: string,
    repoPath: string,
    entry: ChangeEntry
  ): Promise<ControllerRequestResult<GitFileDiff>> {
    const staged = entry.group === 'staged';
    let result;
    try {
      result = await api.diff({
        workspaceId,
        repoPath,
        path: entry.path,
        staged
      });
    } catch (cause) {
      return {
        ok: false,
        error: transportError('diff', cause)
      };
    }
    if (!result.ok) {
      return {
        ok: false,
        error: {
          ...result.error,
          operation: 'diff'
        }
      };
    }
    if (
      result.value.workspaceId !== workspaceId ||
      result.value.repoPath !== repoPath ||
      result.value.path !== entry.path ||
      result.value.staged !== staged
    ) {
      return {
        ok: false,
        error: correlationError(
          'diff',
          `${workspaceId}/${repoPath}/${entry.group}/${entry.path}`,
          `${result.value.workspaceId}/${result.value.repoPath}/${
            result.value.staged ? 'staged' : 'working-tree'
          }/${result.value.path}`
        )
      };
    }
    return { ok: true, value: result.value.diff };
  }

  async function openReview(entry?: ChangeEntry): Promise<boolean> {
    const { workspaceId, selectedRepoPath, review } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      state.value.mutating ||
      review?.phase === 'loading' ||
      review?.phase === 'mutating' ||
      review?.phase === 'stale'
    ) {
      return false;
    }

    const queue = buildReviewQueue(state.value.entries);
    if (queue.length === 0) {
      reviewQueue = [];
      reviewCursor = -1;
      reviewGeneration += 1;
      state.value = {
        ...state.value,
        review: completeReview(),
        error: null
      };
      return true;
    }

    const cursor =
      entry === undefined
        ? 0
        : queue.findIndex((candidate) => sameEntry(candidate, entry));
    if (cursor < 0) {
      return false;
    }
    reviewQueue = queue;
    reviewCursor = cursor;
    return await loadReviewEntry(cursor, workspaceId, selectedRepoPath);
  }

  async function loadReviewEntry(
    cursor: number,
    workspaceId: string,
    repoPath: string
  ): Promise<boolean> {
    const entry = reviewQueue[cursor];
    if (entry === undefined) {
      return false;
    }
    const requestGeneration = generation;
    const requestReviewGeneration = ++reviewGeneration;
    reviewCursor = cursor;
    state.value = {
      ...state.value,
      review: activeReview(
        'loading',
        entry,
        cursor,
        reviewQueue.length,
        null
      ),
      error: null
    };

    const result = await requestDiff(workspaceId, repoPath, entry);
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!result.ok) {
      state.value = {
        ...state.value,
        review: activeReview(
          'failed',
          entry,
          cursor,
          reviewQueue.length,
          null
        ),
        error: result.error
      };
      return false;
    }
    state.value = {
      ...state.value,
      review: activeReview(
        'ready',
        entry,
        cursor,
        reviewQueue.length,
        result.value
      ),
      error: null
    };
    return true;
  }

  async function moveReview(
    direction: GitDiffReviewDirection
  ): Promise<boolean> {
    const { workspaceId, selectedRepoPath, review } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      review === null ||
      review.phase === 'complete' ||
      review.phase === 'loading' ||
      review.phase === 'mutating' ||
      review.phase === 'stale'
    ) {
      return false;
    }
    const nextCursor =
      reviewCursor + (direction === 'next' ? 1 : -1);
    if (nextCursor < 0 || nextCursor >= reviewQueue.length) {
      return false;
    }
    return await loadReviewEntry(
      nextCursor,
      workspaceId,
      selectedRepoPath
    );
  }

  async function refreshReview(): Promise<boolean> {
    const { workspaceId, selectedRepoPath, review } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      review === null ||
      state.value.mutating ||
      review.phase === 'loading' ||
      review.phase === 'mutating'
    ) {
      return false;
    }

    const previousReview = review;
    const previousQueue = reviewQueue;
    const previousCursor = reviewCursor;
    const requestGeneration = generation;
    const requestReviewGeneration = ++reviewGeneration;
    state.value = {
      ...state.value,
      loadingStatus: true,
      review:
        previousReview.phase === 'complete'
          ? previousReview
          : {
              ...previousReview,
              phase: 'loading'
            },
      error: null
    };

    const statusResult = await requestStatus(
      workspaceId,
      selectedRepoPath
    );
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!statusResult.ok) {
      reviewQueue = previousQueue;
      reviewCursor = previousCursor;
      state.value = {
        ...state.value,
        loadingStatus: false,
        review: failedReview(previousReview),
        error: statusResult.error
      };
      return false;
    }

    const nextQueue = buildReviewQueue(statusResult.value.entries);
    if (nextQueue.length === 0) {
      reviewQueue = [];
      reviewCursor = -1;
      state.value = {
        ...state.value,
        branch: statusResult.value.branch,
        entries: statusResult.value.entries,
        loadingStatus: false,
        review: completeReview(),
        selection: { ...EMPTY_SELECTION },
        error: null
      };
      return true;
    }

    const exactCursor =
      previousReview.phase === 'complete'
        ? -1
        : nextQueue.findIndex((entry) =>
            sameEntry(entry, previousReview.entry)
          );
    const nextCursor =
      exactCursor >= 0
        ? exactCursor
        : Math.min(
            previousReview.phase === 'complete'
              ? 0
              : previousReview.position - 1,
            nextQueue.length - 1
          );
    const nextEntry = nextQueue[nextCursor];
    if (nextEntry === undefined) {
      return false;
    }
    const diffResult = await requestDiff(
      workspaceId,
      selectedRepoPath,
      nextEntry
    );
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!diffResult.ok) {
      reviewQueue = previousQueue;
      reviewCursor = previousCursor;
      state.value = {
        ...state.value,
        loadingStatus: false,
        review: failedReview(previousReview),
        error: diffResult.error
      };
      return false;
    }

    reviewQueue = nextQueue;
    reviewCursor = nextCursor;
    state.value = {
      ...state.value,
      branch: statusResult.value.branch,
      entries: statusResult.value.entries,
      loadingStatus: false,
      review: activeReview(
        'ready',
        nextEntry,
        nextCursor,
        nextQueue.length,
        diffResult.value
      ),
      selection: { ...EMPTY_SELECTION },
      error: null
    };
    return true;
  }

  async function applyCurrentReviewAction(): Promise<boolean> {
    const { workspaceId, selectedRepoPath, review } = state.value;
    if (
      workspaceId === null ||
      selectedRepoPath === null ||
      review === null ||
      review.phase !== 'ready' ||
      state.value.mutating
    ) {
      return false;
    }

    const operation =
      review.entry.group === 'staged' ? 'unstage' : 'stage';
    const invoke =
      operation === 'stage' ? api.stage.bind(api) : api.unstage.bind(api);
    const paths = pathspecsForEntry(review.entry);
    const previousReview = review;
    const previousQueue = reviewQueue;
    const previousCursor = reviewCursor;
    const requestGeneration = generation;
    const requestReviewGeneration = ++reviewGeneration;
    state.value = {
      ...state.value,
      mutating: true,
      review: {
        ...review,
        phase: 'mutating'
      },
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
      if (
        requestGeneration === generation &&
        requestReviewGeneration === reviewGeneration
      ) {
        markReviewStale(
          previousReview,
          prefixError(
            transportError(operation, cause),
            `Git ${operation} result was not accepted; review state may be stale`
          )
        );
      }
      return false;
    }
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!mutationResult.ok) {
      markReviewStale(
        previousReview,
        prefixError(
          {
            ...mutationResult.error,
            operation
          },
          `Git ${operation} failed; refresh before continuing review`
        )
      );
      return false;
    }
    if (
      mutationResult.value.workspaceId !== workspaceId ||
      mutationResult.value.repoPath !== selectedRepoPath
    ) {
      markReviewStale(
        previousReview,
        prefixError(
          correlationError(
            operation,
            `${workspaceId}/${selectedRepoPath}`,
            `${mutationResult.value.workspaceId}/${mutationResult.value.repoPath}`
          ),
          `Git ${operation} response was not accepted; review state may be stale`
        )
      );
      return false;
    }

    const statusResult = await requestStatus(
      workspaceId,
      selectedRepoPath
    );
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!statusResult.ok) {
      markReviewStale(
        previousReview,
        prefixError(
          statusResult.error,
          `Git ${operation} succeeded, but status refresh failed`
        )
      );
      return false;
    }

    const freshByIdentity = new Map(
      statusResult.value.entries.map((entry) => [
        entryIdentity(entry),
        entry
      ])
    );
    const currentIdentity = entryIdentity(previousReview.entry);
    const reconciledQueue = previousQueue.flatMap((entry) => {
      if (entryIdentity(entry) === currentIdentity) {
        return [];
      }
      const freshEntry = freshByIdentity.get(entryIdentity(entry));
      return freshEntry === undefined ? [] : [{ ...freshEntry }];
    });
    const successorIdentities = new Set(
      previousQueue
        .slice(previousCursor + 1)
        .map((entry) => entryIdentity(entry))
    );
    const successorCursor = reconciledQueue.findIndex((entry) =>
      successorIdentities.has(entryIdentity(entry))
    );

    if (successorCursor < 0) {
      reviewQueue = [];
      reviewCursor = -1;
      state.value = {
        ...state.value,
        branch: statusResult.value.branch,
        entries: statusResult.value.entries,
        mutating: false,
        review: completeReview(),
        selection: { ...EMPTY_SELECTION },
        error: null
      };
      return true;
    }

    const successor = reconciledQueue[successorCursor];
    if (successor === undefined) {
      return false;
    }
    const diffResult = await requestDiff(
      workspaceId,
      selectedRepoPath,
      successor
    );
    if (
      requestGeneration !== generation ||
      requestReviewGeneration !== reviewGeneration
    ) {
      return false;
    }
    if (!diffResult.ok) {
      markReviewStale(
        previousReview,
        prefixError(
          diffResult.error,
          `Git ${operation} succeeded, but the next Diff failed to load`
        )
      );
      return false;
    }

    reviewQueue = reconciledQueue;
    reviewCursor = successorCursor;
    state.value = {
      ...state.value,
      branch: statusResult.value.branch,
      entries: statusResult.value.entries,
      mutating: false,
      review: activeReview(
        'ready',
        successor,
        successorCursor,
        reconciledQueue.length,
        diffResult.value
      ),
      selection: { ...EMPTY_SELECTION },
      error: null
    };
    return true;
  }

  function markReviewStale(
    previousReview: ActiveGitDiffReviewView,
    error: GitWorkbenchControllerError
  ): void {
    state.value = {
      ...state.value,
      loadingStatus: false,
      mutating: false,
      review: {
        ...previousReview,
        phase: 'stale'
      },
      error
    };
  }

  function setDiffLayout(layout: GitDiffLayout): void {
    if (state.value.diffLayout === layout) {
      return;
    }
    state.value = {
      ...state.value,
      diffLayout: layout
    };
  }

  function closeReview(): void {
    if (state.value.review === null || state.value.mutating) {
      return;
    }
    resetReview();
    state.value = {
      ...state.value,
      loadingStatus: false,
      review: null,
      error: null
    };
  }

  function setEntrySelected(
    entry: ChangeEntry,
    selected: boolean
  ): void {
    if (
      !state.value.entries.some((candidate) =>
        sameEntry(candidate, entry)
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
      for (const pathspec of pathspecsForEntry(entry)) {
        selected.add(pathspec);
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
    resetReview();
    state.value = {
      ...state.value,
      mutating: true,
      review: null,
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
    resetReview();
    state.value = {
      ...state.value,
      mutating: true,
      review: null,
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
    if (
      state.value.error === null ||
      state.value.review !== null
    ) {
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
    openReview,
    moveReview,
    refreshReview,
    applyCurrentReviewAction,
    setDiffLayout,
    closeReview,
    setEntrySelected,
    stageSelected,
    unstageSelected,
    setCommitMessage,
    commit,
    clearError
  };
}

function buildReviewQueue(entries: readonly ChangeEntry[]): ChangeEntry[] {
  return entries
    .map((entry) => ({ ...entry }))
    .sort((left, right) => {
      const groupOrder =
        STAGING_GROUP_ORDER[left.group] -
        STAGING_GROUP_ORDER[right.group];
      if (groupOrder !== 0) {
        return groupOrder;
      }
      if (left.path < right.path) {
        return -1;
      }
      if (left.path > right.path) {
        return 1;
      }
      return 0;
    });
}

function sameEntry(left: ChangeEntry, right: ChangeEntry): boolean {
  return left.group === right.group && left.path === right.path;
}

function entryIdentity(entry: ChangeEntry): string {
  return `${entry.group}\0${entry.path}`;
}

function pathspecsForEntry(entry: ChangeEntry): string[] {
  if (
    entry.changeKind === 'renamed' &&
    entry.originalPath !== null
  ) {
    return [entry.path, entry.originalPath];
  }
  return [entry.path];
}

function activeReview(
  phase: ActiveGitDiffReviewPhase,
  entry: ChangeEntry,
  cursor: number,
  total: number,
  value: GitFileDiff | null
): ActiveGitDiffReviewView {
  return {
    phase,
    entry: { ...entry },
    position: cursor + 1,
    total,
    value
  };
}

function completeReview(): CompleteGitDiffReviewView {
  return {
    phase: 'complete',
    entry: null,
    position: 0,
    total: 0,
    value: null
  };
}

function failedReview(
  review: GitDiffReviewView
): GitDiffReviewView {
  return review.phase === 'complete' || review.phase === 'stale'
    ? review
    : {
        ...review,
        phase: 'failed'
      };
}

function prefixError(
  error: GitWorkbenchControllerError,
  prefix: string
): GitWorkbenchControllerError {
  return {
    ...error,
    message: `${prefix}: ${error.message}`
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
