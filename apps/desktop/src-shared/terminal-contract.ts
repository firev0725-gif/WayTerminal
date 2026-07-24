import { z } from 'zod';

export const terminalChannels = {
  start: 'terminal:start',
  write: 'terminal:write',
  resize: 'terminal:resize',
  stop: 'terminal:stop',
  data: 'terminal:data',
  exit: 'terminal:exit'
} as const;

const terminalDimensionSchema = z.number().int().min(1).max(1_000);
const runIdSchema = z.uuid();

export const terminalStartRequestSchema = z
  .object({
    cols: terminalDimensionSchema,
    rows: terminalDimensionSchema
  })
  .strict();

export type TerminalStartRequest = z.infer<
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
  onData(listener: (event: TerminalDataEvent) => void): () => void;
  onExit(listener: (event: TerminalExitEvent) => void): () => void;
}
