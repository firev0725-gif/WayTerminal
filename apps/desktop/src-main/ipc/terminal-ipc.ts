import { ZodError, type ZodType } from 'zod';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import {
  PtyManagerError
} from '../pty/pty-manager';
import type { PtyManager } from '../pty/pty-manager';
import {
  listShellProfileAvailability,
  ShellResolveError
} from '../shell/resolve-shell';
import type {
  RunOwnershipRegistry,
  WebContentsBoundary
} from '../runtime/run-ownership';
import {
  terminalChannels,
  terminalListShellProfilesRequestSchema,
  terminalResizeRequestSchema,
  terminalWriteRequestSchema,
  type TerminalEmptyResult,
  type TerminalErrorCode,
  type TerminalListShellProfilesResult
} from '../../src-shared/terminal-contract';

export type { WebContentsBoundary };

export interface TerminalInvokeEvent {
  readonly sender: WebContentsBoundary;
}

type InvokeHandler = (
  event: TerminalInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

export interface IpcMainBoundary {
  handle(channel: string, listener: InvokeHandler): void;
  removeHandler(channel: string): void;
}

interface RegisterTerminalIpcOptions {
  ipcMain: IpcMainBoundary;
  ptyManager: PtyManager;
  workingDirectory: string;
  ownership: RunOwnershipRegistry;
  logSink?: StructuredLogSink;
}

type TerminalFailureResult = Extract<
  TerminalEmptyResult,
  { ok: false }
>;

export function registerTerminalIpcHandlers({
  ipcMain,
  ptyManager,
  workingDirectory,
  ownership,
  logSink = consoleStructuredLogSink
}: RegisterTerminalIpcOptions): () => void {
  const channels = [
    terminalChannels.write,
    terminalChannels.resize,
    terminalChannels.listShellProfiles
  ];

  ipcMain.handle(
    terminalChannels.write,
    async (event, payload): Promise<TerminalEmptyResult> =>
      await handleRequest(
        terminalChannels.write,
        event,
        payload,
        terminalWriteRequestSchema,
        logSink,
        (request) => {
          assertRunOwner(ownership, request.runId, event.sender);
          ptyManager.write(request.runId, request.data);
          return { ok: true };
        }
      )
  );

  ipcMain.handle(
    terminalChannels.resize,
    async (event, payload): Promise<TerminalEmptyResult> =>
      await handleRequest(
        terminalChannels.resize,
        event,
        payload,
        terminalResizeRequestSchema,
        logSink,
        (request) => {
          assertRunOwner(ownership, request.runId, event.sender);
          ptyManager.resize(request.runId, request.cols, request.rows);
          return { ok: true };
        }
      )
  );

  ipcMain.handle(
    terminalChannels.listShellProfiles,
    async (event, payload): Promise<TerminalListShellProfilesResult> =>
      await handleRequest(
        terminalChannels.listShellProfiles,
        event,
        payload ?? {},
        terminalListShellProfilesRequestSchema,
        logSink,
        async () => {
          const profiles = await listShellProfileAvailability({
            defaultCwd: workingDirectory,
            logSink
          });
          return {
            ok: true,
            value: { profiles }
          };
        }
      )
  );

  return () => {
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
    }
  };
}

async function handleRequest<TRequest, TResult>(
  channel: string,
  event: TerminalInvokeEvent,
  payload: unknown,
  schema: ZodType<TRequest>,
  logSink: StructuredLogSink,
  operation: (request: TRequest) => TResult | Promise<TResult>
): Promise<TResult | TerminalFailureResult> {
  const startedAt = performance.now();
  try {
    const request = schema.parse(payload);
    return await operation(request);
  } catch (cause) {
    const error = toTerminalIpcError(channel, cause);
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'terminal-ipc',
      event: 'ipc.request.failed',
      runId: readRunId(payload),
      durationMs: performance.now() - startedAt,
      context: {
        channel,
        senderId: event.sender.id
      },
      error: serializeError(error)
    });

    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message
      }
    };
  }
}

function assertRunOwner(
  ownership: RunOwnershipRegistry,
  runId: string,
  sender: WebContentsBoundary
): void {
  const owner = ownership.getByRunId(runId);
  if (owner === undefined) {
    throw new PtyManagerError(
      'UNKNOWN_RUN',
      `Unknown or inactive PTY run: ${runId}`
    );
  }
  if (owner.sender.id !== sender.id) {
    throw new TerminalIpcError(
      'INVALID_REQUEST',
      `Renderer ${sender.id} does not own PTY run ${runId}`
    );
  }
}

class TerminalIpcError extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'TerminalIpcError';
  }
}

function toTerminalIpcError(
  channel: string,
  cause: unknown
): TerminalIpcError {
  if (cause instanceof TerminalIpcError) {
    return cause;
  }
  if (cause instanceof ShellResolveError) {
    return new TerminalIpcError(cause.code, cause.message, { cause });
  }
  if (cause instanceof PtyManagerError) {
    return new TerminalIpcError(cause.code, cause.message, { cause });
  }
  if (cause instanceof ZodError) {
    return new TerminalIpcError(
      'INVALID_REQUEST',
      `Invalid ${channel} payload: ${cause.message}`,
      { cause }
    );
  }

  return new TerminalIpcError(
    'INTERNAL_ERROR',
    `Unhandled ${channel} failure: ${describeError(cause)}`,
    { cause }
  );
}

function readRunId(payload: unknown): string | undefined {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'runId' in payload &&
    typeof payload.runId === 'string'
  ) {
    return payload.runId;
  }

  return undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
