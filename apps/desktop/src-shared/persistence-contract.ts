import { z } from 'zod';

import { workspaceLayoutSchema } from './layout-tree';
import { DEFAULT_SHELL_PROFILE_ID, shellProfileIds } from './shell-profiles';

export const workspaceChannels = {
  bootstrap: 'workspace:bootstrap'
} as const;

export const sessionChannels = {
  create: 'session:create',
  start: 'session:start',
  stop: 'session:stop',
  close: 'session:close',
  updateShellProfile: 'session:updateShellProfile'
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

export const persistenceErrorCodes = [
  'UNKNOWN_SESSION',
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
    cwd: z.string().min(1),
    defaultShellProfileId: z.enum(shellProfileIds).nullable(),
    defaultAgentType: agentTypeSchema.nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();

export type WorkspaceDto = z.infer<typeof workspaceSchema>;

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

export const workspaceBootstrapResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: z
        .object({
          workspace: workspaceSchema,
          sessions: z.array(sessionSummarySchema),
          /** Null only when the workspace has zero Sessions. */
          layout: workspaceLayoutSchema.nullable(),
          interruptedRunCount: z.number().int().nonnegative()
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
            'MIGRATION_FAILED',
            'DATABASE_OPEN_FAILED',
            'INVALID_LAYOUT',
            'INTERNAL_ERROR'
          ]),
          message: z.string().min(1)
        })
        .strict()
    })
    .strict()
]);

export type WorkspaceBootstrapResult = z.infer<
  typeof workspaceBootstrapResultSchema
>;

export const sessionCreateRequestSchema = z
  .object({
    title: z.string().min(1).max(200),
    shellProfileId: z.enum(shellProfileIds).default(DEFAULT_SHELL_PROFILE_ID),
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
            'INVALID_CWD',
            'INVALID_LAYOUT',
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
    rows: z.number().int().min(1).max(1_000)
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
            'INVALID_LAYOUT',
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

export interface WorkspaceApi {
  bootstrap(): Promise<WorkspaceBootstrapResult>;
}

export interface SessionApi {
  create(request: SessionCreateRequest): Promise<SessionCreateResult>;
  start(request: SessionStartRequest): Promise<SessionStartResult>;
  stop(request: SessionStopRequest): Promise<SessionStopResult>;
  /** Removes the Session and its Run history. Fails if a Run is still active. */
  close(request: SessionCloseRequest): Promise<SessionCloseResult>;
  updateShellProfile(
    request: SessionUpdateShellProfileRequest
  ): Promise<SessionUpdateShellProfileResult>;
}
