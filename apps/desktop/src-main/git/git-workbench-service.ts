import { readdir } from 'node:fs/promises';

import { GitCommandError } from './git-command-runner';
import type { GitCommandRunner } from './git-command-runner';
import {
  GitPorcelainParseError,
  parseNumstat,
  parsePorcelainStatus,
  parseUnifiedDiff
} from './git-porcelain';
import {
  discoverWorkspaceRepositories,
  resolveDiscoveredWorkspaceRepository,
  samePath
} from './git-repository-discovery';
import type { DirectoryEntry } from './git-repository-discovery';
import {
  WorkspacePathError,
  resolveContainedPath,
  resolveLexicalPath,
  type WorkspacePathRejection
} from '../workspace-paths';
import type { WorkspaceDto } from '../../src-shared/persistence-contract';
import type {
  ChangeEntry,
  GitCommitRequest,
  GitDiffRequest,
  GitFileDiff,
  GitRepositoriesRequest,
  GitStageRequest,
  GitStatusRequest,
  GitWorkbenchErrorCode,
  WorkspaceRepository
} from '../../src-shared/git-workbench-contract';

/**
 * Refused before the diff text is read, so an enormous diff never reaches
 * memory or the Renderer.
 */
const MAX_DIFF_CHANGED_LINES = 20_000;
const DIFF_CONTEXT_LINES = 3;

/** User hooks run inside `git commit`, and a lint hook can legitimately be slow. */
const COMMIT_TIMEOUT_MS = 120_000;

export interface WorkspaceReader {
  getWorkspace(workspaceId: string): WorkspaceDto;
}

export class GitWorkbenchServiceError extends Error {
  constructor(
    readonly code: GitWorkbenchErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'GitWorkbenchServiceError';
  }
}

export interface GitRepositoriesValue {
  workspaceId: string;
  repositories: WorkspaceRepository[];
}

export interface GitStatusValue {
  workspaceId: string;
  repoPath: string;
  branch: string | null;
  entries: ChangeEntry[];
}

export interface GitDiffValue {
  workspaceId: string;
  repoPath: string;
  path: string;
  staged: boolean;
  diff: GitFileDiff;
}

export interface GitStageValue {
  workspaceId: string;
  repoPath: string;
  pathCount: number;
}

export interface GitCommitValue extends GitStageValue {
  commitId: string;
}

interface GitWorkbenchServiceOptions {
  workspaceReader: WorkspaceReader;
  runner: GitCommandRunner;
  readDirectory?: (
    directory: string
  ) => Promise<readonly DirectoryEntry[]>;
}

interface ResolvedRepository {
  canonicalRoot: string;
  absolutePath: string;
}

interface ServiceCommandOptions {
  timeoutMs?: number;
  acceptNoIndexDifferences?: true;
}

export class GitWorkbenchService {
  readonly #workspaceReader: WorkspaceReader;
  readonly #runner: GitCommandRunner;
  readonly #readDirectory: (
    directory: string
  ) => Promise<readonly DirectoryEntry[]>;

  constructor(options: GitWorkbenchServiceOptions) {
    this.#workspaceReader = options.workspaceReader;
    this.#runner = options.runner;
    this.#readDirectory = options.readDirectory ?? nodeReadDirectory;
  }

  async listRepositories(
    request: GitRepositoriesRequest
  ): Promise<GitRepositoriesValue> {
    const workspace = this.#workspaceReader.getWorkspace(
      request.workspaceId
    );
    const canonicalRoot = await this.#canonicalRoot(workspace);
    const discovery = await discoverWorkspaceRepositories({
      canonicalRoot,
      workspaceName: workspace.name,
      runner: this.#runner,
      readDirectory: this.#readDirectory
    });

    if (discovery.repositories.length === 0) {
      throw discovery.rootInsideExternalRepository
        ? new GitWorkbenchServiceError(
            'REPOSITORY_ROOT_OUTSIDE_WORKSPACE',
            'The Workspace Root is inside a repository whose root lies above it; no repository at or below the Root was found'
          )
        : new GitWorkbenchServiceError(
            'NO_REPOSITORY_FOUND',
            'No Git repository was found at the Workspace Root or in its immediate subdirectories'
          );
    }

    return {
      workspaceId: request.workspaceId,
      repositories: discovery.repositories.map((repository) => ({
        repoPath: repository.repoPath,
        name: repository.name
      }))
    };
  }

  async readStatus(
    request: GitStatusRequest
  ): Promise<GitStatusValue> {
    const repository = await this.#resolveRepository(
      request.workspaceId,
      request.repoPath
    );
    const status = await this.#readPorcelainStatus(repository);
    return {
      workspaceId: request.workspaceId,
      repoPath: request.repoPath,
      branch: status.branch,
      entries: status.entries
    };
  }

  async readDiff(request: GitDiffRequest): Promise<GitDiffValue> {
    const repository = await this.#resolveRepository(
      request.workspaceId,
      request.repoPath
    );
    await this.#assertPathspec(repository, request.path);
    const scope = request.staged ? ['--cached'] : [];

    // Measured first: numstat is locale-independent (unlike the diff's
    // "Binary files ... differ" line) and lets an oversized diff be refused
    // before its text is ever read.
    let untracked = false;
    let numstat = parseNumstat(
      await this.#stdout(repository, [
        'diff',
        ...scope,
        '--numstat',
        '-z',
        '--',
        request.path
      ])
    );
    if (numstat === null && !request.staged) {
      const status = await this.#readPorcelainStatus(repository);
      untracked = status.entries.some(
        (entry) =>
          entry.group === 'untracked' &&
          entry.path === request.path
      );
      if (untracked) {
        numstat = parseNumstat(
          await this.#stdout(
            repository,
            [
              'diff',
              '--no-index',
              '--numstat',
              '-z',
              '--',
              '/dev/null',
              request.path
            ],
            { acceptNoIndexDifferences: true }
          )
        );
      }
    }

    const diff = await this.#buildDiff(
      repository,
      request.path,
      scope,
      untracked,
      numstat
    );
    return {
      workspaceId: request.workspaceId,
      repoPath: request.repoPath,
      path: request.path,
      staged: request.staged,
      diff
    };
  }

  async stage(request: GitStageRequest): Promise<GitStageValue> {
    const repository = await this.#resolveRepository(
      request.workspaceId,
      request.repoPath
    );
    for (const pathspec of request.paths) {
      await this.#assertPathspec(repository, pathspec);
    }
    await this.#stdout(repository, [
      'add',
      '--',
      ...request.paths
    ]);
    return this.#stageValue(request);
  }

  async unstage(request: GitStageRequest): Promise<GitStageValue> {
    const repository = await this.#resolveRepository(
      request.workspaceId,
      request.repoPath
    );
    for (const pathspec of request.paths) {
      await this.#assertPathspec(repository, pathspec);
    }
    // `git reset` with a pathspec only rewrites index entries and never touches
    // the working tree, so no user edit can be lost here. It is also the only
    // unstage form that works before the first commit: verified against real
    // git, `git restore --staged` exits 128 with "could not resolve 'HEAD'" in a
    // repository with no commits, while this succeeds.
    await this.#stdout(repository, [
      'reset',
      '--quiet',
      '--',
      ...request.paths
    ]);
    return this.#stageValue(request);
  }

  async commit(request: GitCommitRequest): Promise<GitCommitValue> {
    if (request.message.trim().length === 0) {
      throw new GitWorkbenchServiceError(
        'INVALID_REQUEST',
        'A commit message is required'
      );
    }
    const repository = await this.#resolveRepository(
      request.workspaceId,
      request.repoPath
    );

    const status = await this.#readPorcelainStatus(repository);
    const actual = new Set(
      status.entries
        .filter((entry) => entry.group === 'staged')
        .map((entry) => entry.path)
    );
    if (actual.size === 0) {
      throw new GitWorkbenchServiceError(
        'EMPTY_COMMIT',
        'Nothing is staged in this repository'
      );
    }
    assertSameCommitSet(actual, new Set(request.expectedPaths));

    // Committed without a pathspec, which is what commits the index rather than
    // the working tree — `git commit -- <paths>` would bypass the index and
    // commit unstaged content. The Commit Set check above is what makes that
    // safe: the index has just been proven to equal what the user was shown.
    // Hooks are deliberately not skipped; `--no-verify` must never appear here.
    await this.#stdout(
      repository,
      ['commit', '--message', request.message],
      { timeoutMs: COMMIT_TIMEOUT_MS }
    );
    const commitId = (
      await this.#stdout(repository, ['rev-parse', 'HEAD'])
    ).trim();

    return {
      workspaceId: request.workspaceId,
      repoPath: request.repoPath,
      commitId,
      pathCount: actual.size
    };
  }

  async #buildDiff(
    repository: ResolvedRepository,
    pathspec: string,
    scope: readonly string[],
    untracked: boolean,
    numstat: ReturnType<typeof parseNumstat>
  ): Promise<GitFileDiff> {
    if (numstat === null) {
      return { kind: 'text', hunks: [] };
    }
    if (numstat.binary) {
      return { kind: 'binary' };
    }
    const changedLines = numstat.addedLines + numstat.deletedLines;
    if (changedLines > MAX_DIFF_CHANGED_LINES) {
      return { kind: 'too-large', changedLines };
    }
    const stdout = untracked
      ? await this.#stdout(
          repository,
          [
            'diff',
            '--no-index',
            `--unified=${DIFF_CONTEXT_LINES}`,
            '--no-color',
            '--',
            '/dev/null',
            pathspec
          ],
          { acceptNoIndexDifferences: true }
        )
      : await this.#stdout(repository, [
          'diff',
          ...scope,
          `--unified=${DIFF_CONTEXT_LINES}`,
          '--no-color',
          '--',
          pathspec
        ]);
    const hunks = this.#parse(() => parseUnifiedDiff(stdout));
    if (hunks.length === 0) {
      return {
        kind: 'metadata-only',
        reason: untracked ? 'new-empty-file' : 'metadata-change'
      };
    }
    return {
      kind: 'text',
      hunks
    };
  }

  async #readPorcelainStatus(
    repository: ResolvedRepository
  ): Promise<ReturnType<typeof parsePorcelainStatus>> {
    const stdout = await this.#stdout(repository, [
      'status',
      '--porcelain=v2',
      '-z',
      '--branch',
      '--untracked-files=all'
    ]);
    return this.#parse(() => parsePorcelainStatus(stdout));
  }

  #stageValue(request: GitStageRequest): GitStageValue {
    return {
      workspaceId: request.workspaceId,
      repoPath: request.repoPath,
      pathCount: request.paths.length
    };
  }

  /**
   * Rebuilds Workspace ownership per request: the Root comes from Persistence,
   * never from the Renderer, and the repository is re-proven to be a working
   * tree root inside that Root.
   */
  async #resolveRepository(
    workspaceId: string,
    repoPath: string
  ): Promise<ResolvedRepository> {
    const workspace = this.#workspaceReader.getWorkspace(workspaceId);
    let resolved: Awaited<ReturnType<typeof resolveContainedPath>>;
    try {
      resolved = await resolveContainedPath(workspace.cwd, repoPath);
    } catch (cause) {
      throw toServiceError(cause);
    }

    const discovered = await resolveDiscoveredWorkspaceRepository({
      canonicalRoot: resolved.canonicalContainer,
      workspaceName: workspace.name,
      repoPath,
      runner: this.#runner,
      readDirectory: this.#readDirectory
    });
    if (
      discovered === null ||
      !samePath(discovered.absolutePath, resolved.absolutePath)
    ) {
      throw new GitWorkbenchServiceError(
        'UNKNOWN_REPOSITORY',
        `Not a repository working-tree root: ${repoPath.length === 0 ? '.' : repoPath}`
      );
    }
    return {
      canonicalRoot: resolved.canonicalContainer,
      absolutePath: resolved.absolutePath
    };
  }

  /**
   * Existing targets must remain inside the canonical repository after links
   * are resolved. A deletion has no target left to canonicalise, so its exact
   * literal pathspec remains valid after lexical containment succeeds.
   */
  async #assertPathspec(
    repository: ResolvedRepository,
    pathspec: string
  ): Promise<void> {
    try {
      resolveLexicalPath(repository.absolutePath, pathspec);
      await resolveContainedPath(repository.absolutePath, pathspec);
    } catch (cause) {
      if (
        cause instanceof WorkspacePathError &&
        cause.rejection === 'outside-container'
      ) {
        throw new GitWorkbenchServiceError(
          'PATH_OUTSIDE_REPOSITORY',
          `Path resolves outside its Workspace Repository: ${pathspec}`,
          { cause }
        );
      }
      if (
        cause instanceof WorkspacePathError &&
        cause.rejection === 'not-found'
      ) {
        return;
      }
      throw toServiceError(cause);
    }
  }

  async #canonicalRoot(workspace: WorkspaceDto): Promise<string> {
    try {
      const { canonicalContainer } = await resolveContainedPath(
        workspace.cwd,
        ''
      );
      return canonicalContainer;
    } catch (cause) {
      throw toServiceError(cause);
    }
  }

  async #stdout(
    repository: ResolvedRepository,
    args: readonly string[],
    options?: ServiceCommandOptions
  ): Promise<string> {
    const { stdout } = await this.#run(repository, args, options);
    return stdout;
  }

  async #run(
    repository: ResolvedRepository,
    args: readonly string[],
    options?: ServiceCommandOptions
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      return await this.#runner.run({
        cwd: repository.absolutePath,
        args,
        ...(options?.timeoutMs === undefined
          ? {}
          : { timeoutMs: options.timeoutMs }),
        ...(options?.acceptNoIndexDifferences === undefined
          ? {}
          : {
              acceptNoIndexDifferences:
                options.acceptNoIndexDifferences
            })
      });
    } catch (cause) {
      throw toServiceError(cause);
    }
  }

  #parse<Value>(parse: () => Value): Value {
    try {
      return parse();
    } catch (cause) {
      throw toServiceError(cause);
    }
  }
}

/**
 * The Commit Set the user confirmed must still be exactly what is staged. An
 * Agent running in this same Workspace can change the index between display and
 * confirmation, and committing the newer set would commit content the user
 * never saw.
 */
function assertSameCommitSet(
  actual: ReadonlySet<string>,
  expected: ReadonlySet<string>
): void {
  const missing = [...expected].filter((path) => !actual.has(path));
  const unexpected = [...actual].filter((path) => !expected.has(path));
  if (missing.length === 0 && unexpected.length === 0) {
    return;
  }
  throw new GitWorkbenchServiceError(
    'COMMIT_SET_CHANGED',
    `The staged set changed since it was shown: ${unexpected.length} added, ${missing.length} no longer staged`
  );
}

function toServiceError(cause: unknown): GitWorkbenchServiceError {
  if (cause instanceof GitWorkbenchServiceError) {
    return cause;
  }
  if (cause instanceof GitCommandError) {
    return new GitWorkbenchServiceError(cause.code, cause.message, {
      cause
    });
  }
  if (cause instanceof WorkspacePathError) {
    return new GitWorkbenchServiceError(
      rejectionToCode(cause.rejection),
      cause.message,
      { cause }
    );
  }
  if (cause instanceof GitPorcelainParseError) {
    return new GitWorkbenchServiceError(
      'INTERNAL_ERROR',
      `Unsupported git output: ${cause.message}`,
      { cause }
    );
  }
  return new GitWorkbenchServiceError(
    'INTERNAL_ERROR',
    `Unhandled Git workbench failure: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function rejectionToCode(
  rejection: WorkspacePathRejection
): GitWorkbenchErrorCode {
  switch (rejection) {
    case 'invalid-path':
      return 'INVALID_REQUEST';
    case 'outside-container':
      return 'PATH_OUTSIDE_WORKSPACE';
    case 'container-unavailable':
      return 'WORKSPACE_ROOT_UNAVAILABLE';
    case 'not-found':
      // A repoPath that no longer resolves is a repository that went away, not
      // a Workspace Root problem.
      return 'UNKNOWN_REPOSITORY';
    case 'access-denied':
      return 'WORKSPACE_ROOT_UNAVAILABLE';
    case 'internal':
      return 'INTERNAL_ERROR';
  }
}

const nodeReadDirectory = async (
  directory: string
): Promise<readonly DirectoryEntry[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    isSymbolicLink: entry.isSymbolicLink()
  }));
};
