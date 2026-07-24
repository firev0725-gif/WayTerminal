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
  resolveShellLaunch,
  ShellResolveError
} from '../shell/resolve-shell';
import {
  terminalChannels,
  terminalListShellProfilesRequestSchema,
  terminalResizeRequestSchema,
  terminalStartRequestSchema,
  terminalStopRequestSchema,
  terminalWriteRequestSchema,
  type TerminalEmptyResult,
  type TerminalErrorCode,
  type TerminalListShellProfilesResult,
  type TerminalStartResult
} from '../../src-shared/terminal-contract';

export interface WebContentsBoundary {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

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
  logSink?: StructuredLogSink;
}

interface RunOwner {
  sender: WebContentsBoundary;
  unsubscribeData: () => void;
  unsubscribeExit: () => void;
}

type TerminalFailureResult = Extract<
  TerminalEmptyResult,
  { ok: false }
>;

export function registerTerminalIpcHandlers({
  ipcMain,
  ptyManager,
  workingDirectory,
  logSink = consoleStructuredLogSink
}: RegisterTerminalIpcOptions): () => void {
  const owners = new Map<string, RunOwner>();
  const channels = [
    terminalChannels.start,
    terminalChannels.write,
    terminalChannels.resize,
    terminalChannels.stop,
    terminalChannels.listShellProfiles
  ];

  ipcMain.handle(
    terminalChannels.start,
    async (event, payload): Promise<TerminalStartResult> =>
      await handleRequest(
        terminalChannels.start,
        event,
        payload,
        terminalStartRequestSchema,
        logSink,
        async (request) => {
          const launch = await resolveShellLaunch({
            profileId: request.shellProfileId,
            cwd: request.cwd,
            defaultCwd: workingDirectory
          });

          const run = ptyManager.start({
            executable: launch.executablePath,
            args: launch.args,
            cwd: launch.cwd,
            cols: request.cols,
            rows: request.rows,
            env: launch.env
          });

          const unsubscribeData = ptyManager.onData(
            run.id,
            (data) => {
              sendEvent(
                event.sender,
                terminalChannels.data,
                {
                  runId: run.id,
                  data
                },
                run.id,
                logSink
              );
            }
          );
          const unsubscribeExit = ptyManager.onExit(
            run.id,
            ({ exitCode, signal }) => {
              sendEvent(
                event.sender,
                terminalChannels.exit,
                {
                  runId: run.id,
                  exitCode,
                  signal
                },
                run.id,
                logSink
              );
              const owner = owners.get(run.id);
              owner?.unsubscribeData();
              owner?.unsubscribeExit();
              owners.delete(run.id);
            }
          );
          owners.set(run.id, {
            sender: event.sender,
            unsubscribeData,
            unsubscribeExit
          });

          logSink.write({
            timestamp: new Date().toISOString(),
            level: 'info',
            component: 'terminal-ipc',
            event: 'ipc.shell.started',
            runId: run.id,
            durationMs: undefined,
            context: {
              shellProfileId: launch.profile.id,
              executable: launch.executablePath,
              cwd: launch.cwd,
              cols: request.cols,
              rows: request.rows
            },
            error: undefined
          });

          return {
            ok: true,
            value: {
              runId: run.id,
              pid: run.pid
            }
          };
        }
      )
  );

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
          assertRunOwner(owners, request.runId, event.sender);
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
          assertRunOwner(owners, request.runId, event.sender);
          ptyManager.resize(request.runId, request.cols, request.rows);
          return { ok: true };
        }
      )
  );

  ipcMain.handle(
    terminalChannels.stop,
    async (event, payload): Promise<TerminalEmptyResult> =>
      await handleRequest(
        terminalChannels.stop,
        event,
        payload,
        terminalStopRequestSchema,
        logSink,
        async (request) => {
          assertRunOwner(owners, request.runId, event.sender);
          await ptyManager.stop(request.runId, 'renderer-request');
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
    for (const owner of owners.values()) {
      owner.unsubscribeData();
      owner.unsubscribeExit();
    }
    owners.clear();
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
  owners: Map<string, RunOwner>,
  runId: string,
  sender: WebContentsBoundary
): void {
  const owner = owners.get(runId);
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

function sendEvent(
  sender: WebContentsBoundary,
  channel: string,
  payload: unknown,
  runId: string,
  logSink: StructuredLogSink
): void {
  if (sender.isDestroyed()) {
    return;
  }

  try {
    sender.send(channel, payload);
  } catch (cause) {
    const error = new TerminalIpcError(
      'INTERNAL_ERROR',
      `Failed to publish ${channel} for PTY run ${runId}: ${describeError(cause)}`,
      { cause }
    );
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'terminal-ipc',
      event: 'ipc.event.failed',
      runId,
      durationMs: undefined,
      context: {
        channel,
        senderId: sender.id
      },
      error: serializeError(error)
    });
    throw error;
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
