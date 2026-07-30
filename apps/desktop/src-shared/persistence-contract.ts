import { z } from 'zod';

import { workspaceLayoutSchema } from './layout-tree';
import { agentKindSchema } from './adapter-contract';
import { DEFAULT_SHELL_PROFILE_ID, shellProfileIds } from './shell-profiles';

export const workspaceChannels = {
  bootstrap: 'workspace:bootstrap',
  create: 'workspace:create',
  rename: 'workspace:rename',
  open: 'workspace:open',
  selectRoot: 'workspace:selectRoot'
} as const;

export const sessionChannels = {
  create: 'session:create',
  start: 'session:start',
  stop: 'session:stop',
  close: 'session:close',
  updateShellProfile: 'session:updateShellProfile',
  updateTerminalAppearance: 'session:updateTerminalAppearance'
} as const;

export const runStatusSchema = z.enum([
  'starting',
  'running',
  'stopping',
  'exited',
  'failed',
  'interrupted'
]);

export type RunStatus = z.infer<typeof runStatusSchema>;

export const agentTypeSchema = z.enum([
  'codex',
  'opencode',
  'pi',
  'grok',
  'generic',
  'none'
]);

export type AgentType = z.infer<typeof agentTypeSchema>;

/**
 * Palette a Session's terminal pane renders with.
 *
 * `follow-app` tracks the application theme. The explicit values exist because
 * some agent CLIs hardcode their own palette and ignore the OSC 10/11 colour
 * the terminal reports — Codex is the verified case: it queries both and paints
 * `48;2;41;41;41` regardless of the answer. Nothing WayTerminal reports back
 * can change that, so the Session gets to pin a matching pane palette instead.
 */
export const terminalAppearanceSchema = z.enum([
  'follow-app',
  'dark',
  'light'
]);

export type TerminalAppearance = z.infer<typeof terminalAppearanceSchema>;

export const DEFAULT_TERMINAL_APPEARANCE: TerminalAppearance = 'follow-app';

export const persistenceErrorCodes = [
  'UNKNOWN_SESSION',
  'UNKNOWN_WORKSPACE',
  'INVALID_WORKSPACE_NAME',
  'INVALID_WORKSPACE_ROOT',
  'WORKSPACE_PATH_EXISTS',
  'INVALID_ACTIVE_WORKSPACE',
  'WORKSPACE_SCOPE_MISMATCH',
  'ACTIVE_RUN_EXISTS',
  'NO_ACTIVE_RUN',
  'INVALID_CWD',
  'INVALID_LAYOUT',
  'UNKNOWN_PANE',
  'DUPLICATE_SESSION',
  'SESSION_NOT_IN_LAYOUT',
  'SESSION_ALREADY_IN_LAYOUT',
  'LAST_PANE',
  'INVALID_RATIO',
  'INTERNAL_ERROR'
] as const;

export type PersistenceErrorCode =
  (typeof persistenceErrorCodes)[number];

export const workspaceSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    /** User-facing absolute Workspace Root path (immutable after create). */
    cwd: z.string().min(1),
    defaultShellProfileId: z.enum(shellProfileIds).nullable(),
    defaultAgentType: agentTypeSchema.nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();

export type WorkspaceDto = z.infer<typeof workspaceSchema>;

export const rootHealthSchema = z.discriminatedUnion('state', [
  z
    .object({
      state: z.literal('available')
    })
    .strict(),
  z
    .object({
      state: z.literal('unavailable'),
      detail: z.string().min(1)
    })
    .strict()
]);

export type RootHealth = z.infer<typeof rootHealthSchema>;

export const sessionSchema = z
  .object({
    id: z.uuid(),
    workspaceId: z.uuid(),
    title: z.string().min(1),
    cwd: z.string().min(1),
    shellProfileId: z.enum(shellProfileIds),
    command: z.string().nullable(),
    args: z.array(z.string()).nullable(),
    agentType: agentTypeSchema,
    terminalAppearance: terminalAppearanceSchema,
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();

export type SessionDto = z.infer<typeof sessionSchema>;

export const terminalRunRecordSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.uuid(),
    status: runStatusSchema,
    processId: z.number().int().positive().nullable(),
    startedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
    exitCode: z.number().int().nullable(),
    signal: z.number().int().nullable(),
    stopReason: z.string().nullable(),
    createdAt: z.string().min(1)
  })
  .strict();

export type TerminalRunRecordDto = z.infer<typeof terminalRunRecordSchema>;

export const sessionSummarySchema = z
  .object({
    session: sessionSchema,
    /** Latest run metadata if any; never implies a live process after bootstrap. */
    latestRun: terminalRunRecordSchema.nullable(),
    /**
     * True only when this Main process still owns and verifies the PTY.
     * A fresh app launch remains false after ADR-0008 startup interruption.
     */
    hasActiveRun: z.boolean()
  })
  .strict();

export type SessionSummaryDto = z.infer<typeof sessionSummarySchema>;

export const workspaceSnapshotSchema = z
  .object({
    workspace: workspaceSchema,
    sessions: z.array(sessionSummarySchema),
    /** Null only when the workspace has zero Sessions. */
    layout: workspaceLayoutSchema.nullable()
  })
  .strict();

export type WorkspaceSnapshotDto = z.infer<typeof workspaceSnapshotSchema>;

export const workspaceSummarySchema = z
  .object({
    workspace: workspaceSchema,
    rootHealth: rootHealthSchema,
    activeRunCount: z.number().int().nonnegative()
  })
  .strict();

export type WorkspaceSummaryDto = z.infer<typeof workspaceSummarySchema>;

export const liveRunHydrationSchema = z
  .object({
    sessionId: z.uuid(),
    workspaceId: z.uuid(),
    run: terminalRunRecordSchema
  })
  .strict();

export type LiveRunHydrationDto = z.infer<typeof liveRunHydrationSchema>;

export const workspaceCatalogSnapshotSchema = z
  .object({
    workspaces: z.array(workspaceSummarySchema),
    activeWorkspace: workspaceSnapshotSchema.nullable(),
    liveRuns: z.array(liveRunHydrationSchema),
    interruptedRunCount: z.number().int().nonnegative()
  })
  .strict()
  .superRefine((snapshot, context) => {
    const workspaceIds = new Set<string>();
    for (const [index, summary] of snapshot.workspaces.entries()) {
      if (workspaceIds.has(summary.workspace.id)) {
        context.addIssue({
          code: 'custom',
          path: ['workspaces', index, 'workspace', 'id'],
          message: `Workspace ${summary.workspace.id} appears more than once in the catalog`
        });
      }
      workspaceIds.add(summary.workspace.id);
    }

    if (
      snapshot.workspaces.length === 0 &&
      snapshot.activeWorkspace !== null
    ) {
      context.addIssue({
        code: 'custom',
        path: ['activeWorkspace'],
        message: 'An empty Workspace catalog cannot have an Active Workspace'
      });
    }
    if (
      snapshot.workspaces.length > 0 &&
      snapshot.activeWorkspace === null
    ) {
      context.addIssue({
        code: 'custom',
        path: ['activeWorkspace'],
        message: 'A non-empty Workspace catalog must have an Active Workspace'
      });
    }
    if (
      snapshot.activeWorkspace !== null &&
      !workspaceIds.has(snapshot.activeWorkspace.workspace.id)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['activeWorkspace', 'workspace', 'id'],
        message: `Active Workspace ${snapshot.activeWorkspace.workspace.id} is absent from the catalog`
      });
    }
    if (snapshot.activeWorkspace !== null) {
      for (const [index, summary] of snapshot.activeWorkspace.sessions.entries()) {
        if (
          summary.session.workspaceId !==
          snapshot.activeWorkspace.workspace.id
        ) {
          context.addIssue({
            code: 'custom',
            path: [
              'activeWorkspace',
              'sessions',
              index,
              'session',
              'workspaceId'
            ],
            message: `Session ${summary.session.id} belongs to Workspace ${summary.session.workspaceId}, not Active Workspace ${snapshot.activeWorkspace.workspace.id}`
          });
        }
      }
    }

    const liveRunCounts = new Map<string, number>();
    const liveRunIds = new Set<string>();
    for (const [index, live] of snapshot.liveRuns.entries()) {
      if (!workspaceIds.has(live.workspaceId)) {
        context.addIssue({
          code: 'custom',
          path: ['liveRuns', index, 'workspaceId'],
          message: `Live Run ${live.run.id} references unknown Workspace ${live.workspaceId}`
        });
      }
      if (live.run.sessionId !== live.sessionId) {
        context.addIssue({
          code: 'custom',
          path: ['liveRuns', index, 'run', 'sessionId'],
          message: `Live Run ${live.run.id} Session correlation does not match ${live.sessionId}`
        });
      }
      if (liveRunIds.has(live.run.id)) {
        context.addIssue({
          code: 'custom',
          path: ['liveRuns', index, 'run', 'id'],
          message: `Live Run ${live.run.id} appears more than once in the catalog`
        });
      }
      liveRunIds.add(live.run.id);
      liveRunCounts.set(
        live.workspaceId,
        (liveRunCounts.get(live.workspaceId) ?? 0) + 1
      );
    }
    for (const [index, summary] of snapshot.workspaces.entries()) {
      const expected = liveRunCounts.get(summary.workspace.id) ?? 0;
      if (summary.activeRunCount !== expected) {
        context.addIssue({
          code: 'custom',
          path: ['workspaces', index, 'activeRunCount'],
          message: `Workspace ${summary.workspace.id} activeRunCount ${summary.activeRunCount} does not match ${expected} live Run(s)`
        });
      }
    }
  });

export type WorkspaceCatalogSnapshot = z.infer<
  typeof workspaceCatalogSnapshotSchema
>;

/**
 * Catalog/bootstrap/create/open/rename may surface persistence, migration,
 * layout, and SessionRuntime failure codes. Preload must accept every code
 * Main can put on the wire — never subset-filter and re-parse-fail.
 */
const workspaceCatalogErrorCodeSchema = z.enum([
  ...persistenceErrorCodes,
  'MIGRATION_FAILED',
  'DATABASE_OPEN_FAILED',
  'INVALID_REQUEST'
]);

const workspaceCatalogFailureSchema = z
  .object({
    ok: z.literal(false),
    error: z
      .object({
        code: workspaceCatalogErrorCodeSchema,
        message: z.string().min(1)
      })
      .strict()
  })
  .strict();

const workspaceCatalogSuccessSchema = z
  .object({
    ok: z.literal(true),
    value: workspaceCatalogSnapshotSchema
  })
  .strict();

export const workspaceCatalogResultSchema = z.discriminatedUnion('ok', [
  workspaceCatalogSuccessSchema,
  workspaceCatalogFailureSchema
]);

export type WorkspaceCatalogResult = z.infer<
  typeof workspaceCatalogResultSchema
>;

/** @deprecated Use WorkspaceCatalogResult; kept alias during WP4.5 transition. */
export type WorkspaceBootstrapResult = WorkspaceCatalogResult;
export const workspaceBootstrapResultSchema = workspaceCatalogResultSchema;

export const workspaceCreateRequestSchema = z
  .object({
    name: z.string().min(1).max(200),
    rootPath: z.string().min(1).max(4_096)
  })
  .strict();

export type WorkspaceCreateRequest = z.infer<
  typeof workspaceCreateRequestSchema
>;

export const workspaceRenameRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    name: z.string().min(1).max(200)
  })
  .strict();

export type WorkspaceRenameRequest = z.infer<
  typeof workspaceRenameRequestSchema
>;

export const workspaceOpenRequestSchema = z
  .object({
    workspaceId: z.uuid()
  })
  .strict();

export type WorkspaceOpenRequest = z.infer<typeof workspaceOpenRequestSchema>;

const workspaceSelectRootValueSchema = z.discriminatedUnion('cancelled', [
  z
    .object({
      cancelled: z.literal(true)
    })
    .strict(),
  z
    .object({
      cancelled: z.literal(false),
      path: z.string().min(1),
      suggestedName: z.string().min(1)
    })
    .strict()
]);

export const workspaceSelectRootResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: workspaceSelectRootValueSchema
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z
        .object({
          code: z.enum(['INVALID_REQUEST', 'INTERNAL_ERROR']),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type WorkspaceSelectRootResult = z.infer<
  typeof workspaceSelectRootResultSchema
>;

export const sessionCreateRequestSchema = z
  .object({
    workspaceId: z.uuid(),
    title: z.string().min(1).max(200),
    shellProfileId: z.enum(shellProfileIds).default(DEFAULT_SHELL_PROFILE_ID),
    /** Optional override; defaults to the owning Workspace Root. */
    cwd: z.string().min(1).max(4_096).optional()
  })
  .strict();

export type SessionCreateRequest = z.input<typeof sessionCreateRequestSchema>;

export const sessionCreateResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: z
        .object({
          session: sessionSchema,
          /**
           * Layout after create. When the workspace had no layout (e.g. all
           * Sessions were closed), Main seeds a single-pane tree for the new Session.
           */
          layout: workspaceLayoutSchema
        })
        .strict()
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z
        .object({
          code: z.enum([
            'INVALID_REQUEST',
            'UNKNOWN_WORKSPACE',
            'INVALID_CWD',
            'INVALID_WORKSPACE_ROOT',
            'INVALID_LAYOUT',
            'UNKNOWN_SESSION',
            'DUPLICATE_SESSION',
            'SESSION_NOT_IN_LAYOUT',
            'INVALID_RATIO',
            'INTERNAL_ERROR'
          ]),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type SessionCreateResult = z.infer<typeof sessionCreateResultSchema>;

export const sessionStartRequestSchema = z
  .object({
    sessionId: z.uuid(),
    cols: z.number().int().min(1).max(1_000),
    rows: z.number().int().min(1).max(1_000),
    /**
     * Optional first-class Agent observation hint (WP6). Absent means
     * unobserved; the kind uses the Adapter-addressable vocabulary, which
     * is the first-class subset of the Session's persisted `AgentType`.
     */
    agent: z
      .object({
        kind: agentKindSchema
      })
      .strict()
      .optional()
  })
  .strict();

export type SessionStartRequest = z.infer<typeof sessionStartRequestSchema>;

export const sessionStartResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: z
        .object({
          runId: z.uuid(),
          pid: z.number().int().positive(),
          sessionId: z.uuid()
        })
        .strict()
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z
        .object({
          code: z.enum([
            'INVALID_REQUEST',
            'UNKNOWN_SESSION',
            'ACTIVE_RUN_EXISTS',
            'INVALID_CWD',
            'INVALID_WORKSPACE_ROOT',
            'UNKNOWN_SHELL_PROFILE',
            'SHELL_NOT_FOUND',
            'SHELL_LOOKUP_FAILED',
            'INVALID_DIMENSIONS',
            'PTY_SPAWN_FAILED',
            'INTERNAL_ERROR'
          ]),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type SessionStartResult = z.infer<typeof sessionStartResultSchema>;

export const sessionStopRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type SessionStopRequest = z.infer<typeof sessionStopRequestSchema>;

export const sessionStopResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true)
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z
        .object({
          code: z.enum([
            'INVALID_REQUEST',
            'UNKNOWN_SESSION',
            'NO_ACTIVE_RUN',
            'PROCESS_TREE_KILL_FAILED',
            'PROCESS_EXIT_TIMEOUT',
            'INTERNAL_ERROR'
          ]),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type SessionStopResult = z.infer<typeof sessionStopResultSchema>;

export const sessionCloseRequestSchema = z
  .object({
    sessionId: z.uuid()
  })
  .strict();

export type SessionCloseRequest = z.infer<typeof sessionCloseRequestSchema>;

export const sessionCloseResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: z
        .object({
          /** Authoritative layout after close; null when no Sessions remain. */
          layout: workspaceLayoutSchema.nullable()
        })
        .strict()
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z
        .object({
          code: z.enum([
            'INVALID_REQUEST',
            'UNKNOWN_SESSION',
            'ACTIVE_RUN_EXISTS',
            'NO_ACTIVE_RUN',
            'PROCESS_TREE_KILL_FAILED',
            'PROCESS_EXIT_TIMEOUT',
            'INVALID_LAYOUT',
            'UNKNOWN_PANE',
            'DUPLICATE_SESSION',
            'SESSION_NOT_IN_LAYOUT',
            'SESSION_ALREADY_IN_LAYOUT',
            'LAST_PANE',
            'INVALID_RATIO',
            'INTERNAL_ERROR'
          ]),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type SessionCloseResult = z.infer<typeof sessionCloseResultSchema>;

export const sessionUpdateShellProfileRequestSchema = z
  .object({
    sessionId: z.uuid(),
    shellProfileId: z.enum(shellProfileIds)
  })
  .strict();

export type SessionUpdateShellProfileRequest = z.infer<
  typeof sessionUpdateShellProfileRequestSchema
>;

export const sessionUpdateShellProfileResultSchema = z.discriminatedUnion(
  'ok',
  [
    z
      .object({
        ok: z.literal(true),
        value: sessionSchema
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: z.enum([
              'INVALID_REQUEST',
              'UNKNOWN_SESSION',
              'ACTIVE_RUN_EXISTS',
              'INTERNAL_ERROR'
            ]),
            message: z.string().min(1)
          })
          .strict()
      })
      .strict()
  ]
);

export type SessionUpdateShellProfileResult = z.infer<
  typeof sessionUpdateShellProfileResultSchema
>;

export const sessionUpdateTerminalAppearanceRequestSchema = z
  .object({
    sessionId: z.uuid(),
    terminalAppearance: terminalAppearanceSchema
  })
  .strict();

export type SessionUpdateTerminalAppearanceRequest = z.infer<
  typeof sessionUpdateTerminalAppearanceRequestSchema
>;

/**
 * Unlike the shell profile, the pane palette is presentation-only and takes
 * effect on the live xterm, so an active Run is not a reason to refuse.
 */
export const sessionUpdateTerminalAppearanceResultSchema =
  z.discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        value: sessionSchema
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: z
          .object({
            code: z.enum([
              'INVALID_REQUEST',
              'UNKNOWN_SESSION',
              'INTERNAL_ERROR'
            ]),
            message: z.string().min(1)
          })
          .strict()
      })
      .strict()
  ]);

export type SessionUpdateTerminalAppearanceResult = z.infer<
  typeof sessionUpdateTerminalAppearanceResultSchema
>;

export interface WorkspaceApi {
  bootstrap(): Promise<WorkspaceCatalogResult>;
  create(request: WorkspaceCreateRequest): Promise<WorkspaceCatalogResult>;
  rename(request: WorkspaceRenameRequest): Promise<WorkspaceCatalogResult>;
  open(request: WorkspaceOpenRequest): Promise<WorkspaceCatalogResult>;
  selectRoot(): Promise<WorkspaceSelectRootResult>;
}

export interface SessionApi {
  create(request: SessionCreateRequest): Promise<SessionCreateResult>;
  start(request: SessionStartRequest): Promise<SessionStartResult>;
  stop(request: SessionStopRequest): Promise<SessionStopResult>;
  /** Stops any active Run, verifies cleanup, then removes Session-scoped state. */
  close(request: SessionCloseRequest): Promise<SessionCloseResult>;
  updateShellProfile(
    request: SessionUpdateShellProfileRequest
  ): Promise<SessionUpdateShellProfileResult>;
  /** Pins (or unpins) the pane palette for this Session. Safe during a Run. */
  updateTerminalAppearance(
    request: SessionUpdateTerminalAppearanceRequest
  ): Promise<SessionUpdateTerminalAppearanceResult>;
}
