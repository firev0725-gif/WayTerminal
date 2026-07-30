import { z } from 'zod';

export const gitWorkbenchChannels = {
  repositories: 'git:repositories',
  status: 'git:status',
  diff: 'git:diff',
  stage: 'git:stage',
  unstage: 'git:unstage',
  commit: 'git:commit'
} as const;

const MAX_PATH_LENGTH = 4_096;
const MAX_COMMIT_MESSAGE_LENGTH = 20_000;
const MAX_PATHSPEC_COUNT = 1_000;

const noNullBytes = (value: string): boolean => !value.includes('\0');

/**
 * Identifies a Workspace Repository by its Workspace-Root-relative path.
 * The empty string means the Workspace Root itself is the working tree.
 * Deeper validation (absolute paths, `..`, containment) belongs to Main,
 * which is the only side that knows the Root — see ADR-0013.
 */
export const workspaceRepositoryPathSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .refine(noNullBytes, {
    message: 'Workspace Repository paths cannot contain null bytes'
  });

/**
 * A path inside a Workspace Repository, relative to that repository's root —
 * the exact form `git status --porcelain=v2` reports, so it round-trips back
 * to git as a pathspec without any prefix rewriting.
 */
export const repositoryRelativePathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_LENGTH)
  .refine(noNullBytes, {
    message: 'Repository-relative paths cannot contain null bytes'
  });

export const gitWorkbenchErrorCodes = [
  'INVALID_REQUEST',
  'UNKNOWN_WORKSPACE',
  'WORKSPACE_ROOT_UNAVAILABLE',
  'PATH_OUTSIDE_WORKSPACE',
  'GIT_NOT_FOUND',
  'NO_REPOSITORY_FOUND',
  'REPOSITORY_ROOT_OUTSIDE_WORKSPACE',
  'UNKNOWN_REPOSITORY',
  'PATH_OUTSIDE_REPOSITORY',
  'GIT_COMMAND_FAILED',
  'GIT_TIMEOUT',
  'OUTPUT_TOO_LARGE',
  'COMMIT_SET_CHANGED',
  'EMPTY_COMMIT',
  'INTERNAL_ERROR'
] as const;

export type GitWorkbenchErrorCode =
  (typeof gitWorkbenchErrorCodes)[number];

const gitWorkbenchErrorSchema = z
  .object({
    code: z.enum(gitWorkbenchErrorCodes),
    message: z.string().min(1)
  })
  .strict();

function okResult<Value extends z.ZodTypeAny>(value: Value) {
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value }).strict(),
    z
      .object({ ok: z.literal(false), error: gitWorkbenchErrorSchema })
      .strict()
  ]);
}

// --- Repository discovery ----------------------------------------------------

export const gitRepositoriesRequestSchema = z
  .object({ workspaceId: z.uuid() })
  .strict();

export type GitRepositoriesRequest = z.infer<
  typeof gitRepositoriesRequestSchema
>;

export const workspaceRepositorySchema = z
  .object({
    /** Workspace-Root-relative; empty string means the Root itself. */
    repoPath: workspaceRepositoryPathSchema,
    /** Display name: the directory name, or the Workspace name for the Root. */
    name: z.string().min(1)
  })
  .strict();

export type WorkspaceRepository = z.infer<
  typeof workspaceRepositorySchema
>;

export const gitRepositoriesValueSchema = z
  .object({
    workspaceId: z.uuid(),
    repositories: z.array(workspaceRepositorySchema)
  })
  .strict();

export const gitRepositoriesResultSchema = okResult(
  gitRepositoriesValueSchema
);

export type GitRepositoriesResult = z.infer<
  typeof gitRepositoriesResultSchema
>;

// --- Status -----------------------------------------------------------------

export const stagingGroups = [
  'untracked',
  'unstaged',
  'staged'
] as const;

export type StagingGroup = (typeof stagingGroups)[number];

export const changeKinds = [
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'type-changed',
  'untracked',
  /**
   * An unmerged path (porcelain `u` record). The first slice ships no Merge
   * Conflict editor, but silently dropping these files would hide part of the
   * working tree, so they are reported under the `unstaged` group and labelled
   * for what they are.
   */
  'conflicted'
] as const;

export type ChangeKind = (typeof changeKinds)[number];

/**
 * One changed file as a single Workspace Repository reported it. A partially
 * staged file yields two entries — one per Staging Group — because the first
 * slice has no hunk staging and must not hide that with a synthetic state.
 */
export const changeEntrySchema = z
  .object({
    path: repositoryRelativePathSchema,
    /** Rename/copy source; null for every other change kind. */
    originalPath: repositoryRelativePathSchema.nullable(),
    group: z.enum(stagingGroups),
    changeKind: z.enum(changeKinds)
  })
  .strict();

export type ChangeEntry = z.infer<typeof changeEntrySchema>;

export const gitStatusRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema
  })
  .strict();

export type GitStatusRequest = z.infer<typeof gitStatusRequestSchema>;

export const gitStatusValueSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    /** Current branch, or null when HEAD is detached. */
    branch: z.string().min(1).nullable(),
    entries: z.array(changeEntrySchema)
  })
  .strict();

export const gitStatusResultSchema = okResult(gitStatusValueSchema);

export type GitStatusResult = z.infer<typeof gitStatusResultSchema>;

// --- Diff -------------------------------------------------------------------

export const diffLineKinds = [
  'context',
  'added',
  'removed'
] as const;

export type DiffLineKind = (typeof diffLineKinds)[number];

/**
 * Carries both side line numbers even though the first slice renders a single
 * inline column, so adding a side-by-side toggle later needs no data change.
 */
export const gitDiffLineSchema = z
  .object({
    kind: z.enum(diffLineKinds),
    text: z.string(),
    /** Null on added lines. */
    oldLineNumber: z.number().int().positive().nullable(),
    /** Null on removed lines. */
    newLineNumber: z.number().int().positive().nullable()
  })
  .strict();

export type GitDiffLine = z.infer<typeof gitDiffLineSchema>;

export const gitDiffHunkSchema = z
  .object({
    header: z.string().min(1),
    lines: z.array(gitDiffLineSchema)
  })
  .strict();

export type GitDiffHunk = z.infer<typeof gitDiffHunkSchema>;

/**
 * Binary, metadata-only and oversized diffs are their own variants, never a
 * text diff with empty hunks — a caller cannot accidentally render them as
 * "no changes". An empty `hunks` array means exactly one thing: no diff in
 * this direction.
 */
export const gitFileDiffSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('text'),
      hunks: z.array(gitDiffHunkSchema)
    })
    .strict(),
  z.object({ kind: z.literal('binary') }).strict(),
  z
    .object({
      kind: z.literal('metadata-only'),
      reason: z.enum(['new-empty-file', 'metadata-change'])
    })
    .strict(),
  z
    .object({
      kind: z.literal('too-large'),
      /**
       * Changed-line count from `--numstat`, which is what the size gate
       * actually measures — the diff is refused before its text is read, so no
       * byte size is ever known.
       */
      changedLines: z.number().int().nonnegative()
    })
    .strict()
]);

export type GitFileDiff = z.infer<typeof gitFileDiffSchema>;

export const gitDiffRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    path: repositoryRelativePathSchema,
    /** True reads the staged diff (`--cached`), false the working-tree diff. */
    staged: z.boolean()
  })
  .strict();

export type GitDiffRequest = z.infer<typeof gitDiffRequestSchema>;

export const gitDiffValueSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    path: repositoryRelativePathSchema,
    staged: z.boolean(),
    diff: gitFileDiffSchema
  })
  .strict();

export const gitDiffResultSchema = okResult(gitDiffValueSchema);

export type GitDiffResult = z.infer<typeof gitDiffResultSchema>;

// --- Stage / unstage --------------------------------------------------------

const pathspecListSchema = z
  .array(repositoryRelativePathSchema)
  .min(1)
  .max(MAX_PATHSPEC_COUNT);

export const gitStageRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    paths: pathspecListSchema
  })
  .strict();

export type GitStageRequest = z.infer<typeof gitStageRequestSchema>;

export const gitUnstageRequestSchema = gitStageRequestSchema;

export type GitUnstageRequest = z.infer<typeof gitUnstageRequestSchema>;

/**
 * Deliberately carries no status: the caller re-reads status afterwards, so
 * there is never a second, staler source of truth for the change list.
 */
export const gitStageValueSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    pathCount: z.number().int().positive()
  })
  .strict();

export const gitStageResultSchema = okResult(gitStageValueSchema);

export type GitStageResult = z.infer<typeof gitStageResultSchema>;

// --- Commit -----------------------------------------------------------------

export const gitCommitRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    message: z
      .string()
      .min(1)
      .max(MAX_COMMIT_MESSAGE_LENGTH)
      .refine(noNullBytes, {
        message: 'Commit messages cannot contain null bytes'
      }),
    /**
     * The exact Commit Set the Renderer showed the user. Main re-reads the
     * real staged set and refuses on any difference rather than committing
     * content the user never saw — an Agent in the same Workspace can change
     * the index between display and confirmation.
     */
    expectedPaths: pathspecListSchema
  })
  .strict();

export type GitCommitRequest = z.infer<typeof gitCommitRequestSchema>;

export const gitCommitValueSchema = z
  .object({
    workspaceId: z.uuid(),
    repoPath: workspaceRepositoryPathSchema,
    commitId: z.string().min(1),
    pathCount: z.number().int().positive()
  })
  .strict();

export const gitCommitResultSchema = okResult(gitCommitValueSchema);

export type GitCommitResult = z.infer<typeof gitCommitResultSchema>;

// --- Preload surface --------------------------------------------------------

export interface GitWorkbenchApi {
  repositories(
    request: GitRepositoriesRequest
  ): Promise<GitRepositoriesResult>;
  status(request: GitStatusRequest): Promise<GitStatusResult>;
  diff(request: GitDiffRequest): Promise<GitDiffResult>;
  stage(request: GitStageRequest): Promise<GitStageResult>;
  unstage(request: GitUnstageRequest): Promise<GitStageResult>;
  commit(request: GitCommitRequest): Promise<GitCommitResult>;
}
