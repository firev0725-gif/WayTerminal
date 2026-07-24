import { z } from 'zod';

import {
  DEFAULT_SHELL_PROFILE_ID,
  shellProfileIds,
  type ShellProfileId as CatalogShellProfileId
} from './shell-profiles';

export type { CatalogShellProfileId as ShellProfileId };

export const terminalChannels = {
  start: 'terminal:start',
  write: 'terminal:write',
  resize: 'terminal:resize',
  stop: 'terminal:stop',
  listShellProfiles: 'terminal:listShellProfiles',
  data: 'terminal:data',
  exit: 'terminal:exit'
} as const;

const terminalDimensionSchema = z.number().int().min(1).max(1_000);
const runIdSchema = z.uuid();

/** Known profile ids used by list summaries (always from the shared catalog). */
export const shellProfileIdSchema = z.enum(shellProfileIds);

/**
 * Start accepts any non-empty string so unknown ids reach domain resolution
 * and surface as UNKNOWN_SHELL_PROFILE instead of being masked as INVALID_REQUEST.
 */
export const terminalStartRequestSchema = z
  .object({
    cols: terminalDimensionSchema,
    rows: terminalDimensionSchema,
    shellProfileId: z
      .string()
      .min(1)
      .max(128)
      .default(DEFAULT_SHELL_PROFILE_ID),
    cwd: z.string().min(1).max(4_096).optional()
  })
  .strict();

/** Caller payload; `shellProfileId` defaults to PowerShell 7 during parse. */
export type TerminalStartRequest = z.input<
  typeof terminalStartRequestSchema
>;

export const terminalResizeRequestSchema = z
  .object({
    runId: runIdSchema,
    cols: terminalDimensionSchema,
    rows: terminalDimensionSchema
  })
  .strict();

export type TerminalResizeRequest = z.infer<
  typeof terminalResizeRequestSchema
>;

export const terminalWriteRequestSchema = z
  .object({
    runId: runIdSchema,
    data: z.string().min(1).max(1_048_576)
  })
  .strict();

export type TerminalWriteRequest = z.infer<
  typeof terminalWriteRequestSchema
>;

export const terminalStopRequestSchema = z
  .object({
    runId: runIdSchema
  })
  .strict();

export type TerminalStopRequest = z.infer<
  typeof terminalStopRequestSchema
>;

export const terminalListShellProfilesRequestSchema = z
  .object({})
  .strict();

export type TerminalListShellProfilesRequest = z.infer<
  typeof terminalListShellProfilesRequestSchema
>;

export const shellProfileSummarySchema = z
  .object({
    id: shellProfileIdSchema,
    name: z.string().min(1),
    available: z.boolean(),
    detail: z.string().min(1).optional()
  })
  .strict();

export type ShellProfileSummary = z.infer<
  typeof shellProfileSummarySchema
>;

export const terminalRunSchema = z
  .object({
    runId: runIdSchema,
    pid: z.number().int().positive()
  })
  .strict();

export type TerminalRun = z.infer<typeof terminalRunSchema>;

export const terminalErrorCodeSchema = z.enum([
  'INVALID_REQUEST',
  'INVALID_DIMENSIONS',
  'INVALID_CWD',
  'UNKNOWN_SHELL_PROFILE',
  'SHELL_NOT_FOUND',
  'SHELL_LOOKUP_FAILED',
  'PROCESS_TREE_KILL_FAILED',
  'PROCESS_EXIT_TIMEOUT',
  'PTY_RESIZE_FAILED',
  'PTY_SPAWN_FAILED',
  'PTY_WRITE_FAILED',
  'UNKNOWN_RUN',
  'INTERNAL_ERROR'
]);

export type TerminalErrorCode = z.infer<typeof terminalErrorCodeSchema>;

export const terminalCommandErrorSchema = z
  .object({
    code: terminalErrorCodeSchema,
    message: z.string().min(1)
  })
  .strict();

export type TerminalCommandError = z.infer<
  typeof terminalCommandErrorSchema
>;

const terminalFailureResultSchema = z
  .object({
    ok: z.literal(false),
    error: terminalCommandErrorSchema
  })
  .strict();

export const terminalStartResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: terminalRunSchema
    })
    .strict(),
  terminalFailureResultSchema
]);

export type TerminalStartResult = z.infer<
  typeof terminalStartResultSchema
>;

export const terminalEmptyResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true)
    })
    .strict(),
  terminalFailureResultSchema
]);

export type TerminalEmptyResult = z.infer<
  typeof terminalEmptyResultSchema
>;

export const terminalListShellProfilesResultSchema = z.discriminatedUnion(
  'ok',
  [
    z
      .object({
        ok: z.literal(true),
        value: z
          .object({
            profiles: z.array(shellProfileSummarySchema).min(1)
          })
          .strict()
      })
      .strict(),
    terminalFailureResultSchema
  ]
);

export type TerminalListShellProfilesResult = z.infer<
  typeof terminalListShellProfilesResultSchema
>;

export const terminalDataEventSchema = z
  .object({
    runId: runIdSchema,
    data: z.string()
  })
  .strict();

export type TerminalDataEvent = z.infer<typeof terminalDataEventSchema>;

export const terminalExitEventSchema = z
  .object({
    runId: runIdSchema,
    exitCode: z.number().int(),
    signal: z.number().int().optional()
  })
  .strict();

export type TerminalExitEvent = z.infer<typeof terminalExitEventSchema>;

export interface TerminalApi {
  start(request: TerminalStartRequest): Promise<TerminalStartResult>;
  write(request: TerminalWriteRequest): Promise<TerminalEmptyResult>;
  resize(request: TerminalResizeRequest): Promise<TerminalEmptyResult>;
  stop(request: TerminalStopRequest): Promise<TerminalEmptyResult>;
  listShellProfiles(
    request?: TerminalListShellProfilesRequest
  ): Promise<TerminalListShellProfilesResult>;
  onData(listener: (event: TerminalDataEvent) => void): () => void;
  onExit(listener: (event: TerminalExitEvent) => void): () => void;
}
