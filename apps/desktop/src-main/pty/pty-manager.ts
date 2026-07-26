import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { spawn, type IPty } from 'node-pty';

import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';

const execFileAsync = promisify(execFile);
const PROCESS_EXIT_TIMEOUT_MS = 5_000;

export interface StartPtyRequest {
  /** Optional stable id so persistence Run rows share the PTY id. */
  id?: string;
  executable: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env?: Record<string, string>;
}

export interface PtyRun {
  id: string;
  pid: number;
  unsubscribeData(): void;
  unsubscribeExit(): void;
}

export interface PtyExitEvent {
  runId: string;
  exitCode: number;
  signal: number | undefined;
}

export type PtyManagerErrorCode =
  | 'INVALID_DIMENSIONS'
  | 'PROCESS_TREE_KILL_FAILED'
  | 'PROCESS_EXIT_TIMEOUT'
  | 'PTY_RESIZE_FAILED'
  | 'PTY_SPAWN_FAILED'
  | 'PTY_WRITE_FAILED'
  | 'UNKNOWN_RUN';

export class PtyManagerError extends Error {
  constructor(
    readonly code: PtyManagerErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'PtyManagerError';
  }
}

export type DataListener = (chunk: string) => void;
export type ExitListener = (event: PtyExitEvent) => void;

export interface StartPtyListeners {
  onData?: DataListener;
  onExit?: ExitListener;
}

interface ActivePty {
  process: IPty;
  dataListeners: Set<DataListener>;
  exitListeners: Set<ExitListener>;
  exitPromise: Promise<void>;
  resolveExit: () => void;
  startedAt: number;
  exited: boolean;
}

export class PtyManager {
  readonly #activePtys = new Map<string, ActivePty>();

  constructor(
    private readonly logSink: StructuredLogSink = consoleStructuredLogSink
  ) {}

  get activeRunCount(): number {
    return this.#activePtys.size;
  }

  /** Main-owned live PTY ids for full three-way Run reconciliation. */
  listActiveRunIds(): string[] {
    return [...this.#activePtys.keys()];
  }

  hasActiveRun(runId: string): boolean {
    return this.#activePtys.has(runId);
  }

  start(
    request: StartPtyRequest,
    listeners: StartPtyListeners = {}
  ): PtyRun {
    const id = request.id ?? randomUUID();
    const startedAt = performance.now();
    try {
      validateDimensions(request.cols, request.rows);
    } catch (cause) {
      this.#logFailure(
        'pty.start.failed',
        id,
        startedAt,
        {
          executable: request.executable,
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows
        },
        cause
      );
      throw cause;
    }

    const dataListeners = new Set<DataListener>(
      listeners.onData === undefined ? [] : [listeners.onData]
    );
    const exitListeners = new Set<ExitListener>(
      listeners.onExit === undefined ? [] : [listeners.onExit]
    );
    let resolveExit: () => void = () => undefined;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    let process: IPty;
    try {
      process = spawn(request.executable, request.args, {
        name: 'xterm-256color',
        cwd: request.cwd,
        cols: request.cols,
        rows: request.rows,
        env: mergeProcessEnv(request.env)
      });
    } catch (cause) {
      const error = new PtyManagerError(
        'PTY_SPAWN_FAILED',
        `Failed to start PTY executable ${request.executable} in ${request.cwd}: ${describeError(cause)}`,
        { cause }
      );
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'pty-manager',
        event: 'pty.start.failed',
        runId: id,
        durationMs: performance.now() - startedAt,
        context: {
          executable: request.executable,
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows
        },
        error: serializeError(error)
      });
      throw error;
    }

    const activePty: ActivePty = {
      process,
      dataListeners,
      exitListeners,
      exitPromise,
      resolveExit,
      startedAt,
      exited: false
    };

    this.#activePtys.set(id, activePty);
    process.onData((chunk) => {
      for (const listener of dataListeners) {
        try {
          listener(chunk);
        } catch (cause) {
          this.#logFailure(
            'pty.listener.failed',
            id,
            performance.now(),
            { listenerType: 'data' },
            cause
          );
        }
      }
    });

    process.onExit(({ exitCode, signal }) => {
      if (activePty.exited) {
        return;
      }
      activePty.exited = true;
      const event: PtyExitEvent = {
        runId: id,
        exitCode,
        signal
      };
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.exit.observed',
        runId: id,
        durationMs: performance.now() - activePty.startedAt,
        context: {
          pid: activePty.process.pid,
          exitCode,
          signal: signal ?? null
        },
        error: undefined
      });
      for (const listener of exitListeners) {
        try {
          listener(event);
        } catch (cause) {
          this.#logFailure(
            'pty.listener.failed',
            id,
            performance.now(),
            { listenerType: 'exit' },
            cause
          );
        }
      }
      this.#activePtys.delete(id);
      dataListeners.clear();
      exitListeners.clear();
      resolveExit();
    });

    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'pty-manager',
      event: 'pty.start.succeeded',
      runId: id,
      durationMs: performance.now() - startedAt,
      context: {
        executable: request.executable,
        cwd: request.cwd,
        cols: request.cols,
        rows: request.rows,
        pid: process.pid
      },
      error: undefined
    });

    return {
      id,
      pid: process.pid,
      unsubscribeData: () => {
        if (listeners.onData !== undefined) {
          dataListeners.delete(listeners.onData);
        }
      },
      unsubscribeExit: () => {
        if (listeners.onExit !== undefined) {
          exitListeners.delete(listeners.onExit);
        }
      }
    };
  }

  write(runId: string, data: string): void {
    const startedAt = performance.now();
    try {
      this.#getActivePty(runId).process.write(data);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.write.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          byteLength: Buffer.byteLength(data, 'utf8')
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PTY_WRITE_FAILED',
              `Failed to write to PTY run ${runId}: ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.write.failed',
        runId,
        startedAt,
        {
          byteLength: Buffer.byteLength(data, 'utf8')
        },
        error
      );
      throw error;
    }
  }

  resize(runId: string, cols: number, rows: number): void {
    const startedAt = performance.now();
    try {
      validateDimensions(cols, rows);
      this.#getActivePty(runId).process.resize(cols, rows);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.resize.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          cols,
          rows
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PTY_RESIZE_FAILED',
              `Failed to resize PTY run ${runId} to ${cols}x${rows}: ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.resize.failed',
        runId,
        startedAt,
        {
          cols,
          rows
        },
        error
      );
      throw error;
    }
  }

  onData(runId: string, listener: DataListener): () => void {
    const { dataListeners } = this.#getActivePty(runId);
    dataListeners.add(listener);

    return () => {
      dataListeners.delete(listener);
    };
  }

  onExit(runId: string, listener: ExitListener): () => void {
    const { exitListeners } = this.#getActivePty(runId);
    exitListeners.add(listener);

    return () => {
      exitListeners.delete(listener);
    };
  }

  async shutdownAll(reason: string): Promise<void> {
    const runIds = [...this.#activePtys.keys()];
    await Promise.all(runIds.map((runId) => this.stop(runId, reason)));
  }

  async stop(runId: string, reason: string): Promise<void> {
    const startedAt = performance.now();
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'pty-manager',
      event: 'pty.stop.started',
      runId,
      durationMs: 0,
      context: {
        reason
      },
      error: undefined
    });
    try {
      await this.#stop(runId, reason);
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'pty-manager',
        event: 'pty.stop.succeeded',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          reason
        },
        error: undefined
      });
    } catch (cause) {
      const error =
        cause instanceof PtyManagerError
          ? cause
          : new PtyManagerError(
              'PROCESS_TREE_KILL_FAILED',
              `Failed to stop PTY run ${runId} (${reason}): ${describeError(cause)}`,
              { cause }
            );
      this.#logFailure(
        'pty.stop.failed',
        runId,
        startedAt,
        {
          reason
        },
        error
      );
      throw error;
    }
  }

  #getActivePty(runId: string): ActivePty {
    const activePty = this.#activePtys.get(runId);
    if (activePty === undefined) {
      throw new PtyManagerError(
        'UNKNOWN_RUN',
        `Unknown or inactive PTY run: ${runId}`
      );
    }

    return activePty;
  }

  async #stop(runId: string, reason: string): Promise<void> {
    const activePty = this.#getActivePty(runId);

    if (globalThis.process.platform === 'win32') {
      try {
        await execFileAsync(
          'taskkill.exe',
          ['/PID', String(activePty.process.pid), '/T', '/F'],
          { windowsHide: true }
        );
      } catch (error) {
        if (isProcessAlive(activePty.process.pid)) {
          throw new PtyManagerError(
            'PROCESS_TREE_KILL_FAILED',
            `Failed to terminate PTY process tree for run ${runId} (${reason}): ${describeError(error)}`
          );
        }
      }
    } else {
      activePty.process.kill();
    }

    await withTimeout(
      activePty.exitPromise,
      PROCESS_EXIT_TIMEOUT_MS,
      () =>
        new PtyManagerError(
          'PROCESS_EXIT_TIMEOUT',
          `PTY run ${runId} did not exit within ${PROCESS_EXIT_TIMEOUT_MS}ms after ${reason}`
        )
    );
  }

  #logFailure(
    event: string,
    runId: string,
    startedAt: number,
    context: Record<string, string | number | boolean | null>,
    error: unknown
  ): void {
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'pty-manager',
      event,
      runId,
      durationMs: performance.now() - startedAt,
      context,
      error: serializeError(error)
    });
  }
}

function validateDimensions(cols: number, rows: number): void {
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1
  ) {
    throw new PtyManagerError(
      'INVALID_DIMENSIONS',
      `Terminal dimensions must be positive integers; received cols=${cols}, rows=${rows}`
    );
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    globalThis.process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ESRCH'
    ) {
      return false;
    }

    throw error;
  }
}

function mergeProcessEnv(
  overrides?: Record<string, string>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(globalThis.process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  if (overrides !== undefined) {
    Object.assign(env, overrides);
  }
  return env;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  createError: () => Error
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(createError());
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}
