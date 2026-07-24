import type { PtyManager } from '../pty/pty-manager';
import { PtyManagerError } from '../pty/pty-manager';
import type { PersistenceGateway } from '../persistence/persistence-gateway';
import { PersistenceError } from '../persistence/persistence-gateway';
import {
  resolveShellLaunch,
  ShellResolveError
} from '../shell/resolve-shell';
import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import { terminalChannels } from '../../src-shared/terminal-contract';

import type {
  RunOwnershipRegistry,
  WebContentsBoundary
} from './run-ownership';

export class SessionRuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'SessionRuntimeError';
  }
}

export class SessionRuntime {
  constructor(
    private readonly persistence: PersistenceGateway,
    private readonly ptyManager: PtyManager,
    private readonly ownership: RunOwnershipRegistry,
    private readonly logSink: StructuredLogSink = consoleStructuredLogSink
  ) {}

  async startSession(input: {
    sessionId: string;
    cols: number;
    rows: number;
    sender: WebContentsBoundary;
  }): Promise<{ runId: string; pid: number; sessionId: string }> {
    const session = this.persistence.getSession(input.sessionId);
    const run = this.persistence.beginRun(session.id);

    try {
      const launch = await resolveShellLaunch({
        profileId: session.shellProfileId,
        cwd: session.cwd,
        defaultCwd: session.cwd
      });

      const pty = this.ptyManager.start({
        id: run.id,
        executable: launch.executablePath,
        args: launch.args,
        cwd: launch.cwd,
        cols: input.cols,
        rows: input.rows,
        env: launch.env
      });

      this.persistence.markRunRunning(run.id, pty.pid);

      const unsubscribeData = this.ptyManager.onData(pty.id, (data) => {
        sendEvent(
          input.sender,
          terminalChannels.data,
          { runId: pty.id, data },
          pty.id,
          this.logSink
        );
      });
      const unsubscribeExit = this.ptyManager.onExit(
        pty.id,
        ({ exitCode, signal }) => {
          this.persistence.markRunTerminal(run.id, {
            status: 'exited',
            exitCode,
            signal: signal ?? null,
            stopReason: 'process-exit'
          });
          sendEvent(
            input.sender,
            terminalChannels.exit,
            { runId: pty.id, exitCode, signal },
            pty.id,
            this.logSink
          );
          const owner = this.ownership.getByRunId(pty.id);
          owner?.unsubscribeData();
          owner?.unsubscribeExit();
          this.ownership.delete(pty.id);
        }
      );

      this.ownership.set(pty.id, {
        sessionId: session.id,
        sender: input.sender,
        unsubscribeData,
        unsubscribeExit
      });

      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'session-runtime',
        event: 'session.run.started',
        runId: pty.id,
        durationMs: undefined,
        context: {
          sessionId: session.id,
          shellProfileId: session.shellProfileId,
          cwd: launch.cwd,
          pid: pty.pid
        },
        error: undefined
      });

      return {
        runId: pty.id,
        pid: pty.pid,
        sessionId: session.id
      };
    } catch (cause) {
      this.persistence.markRunTerminal(run.id, {
        status: 'failed',
        stopReason: 'start-failed',
        exitCode: null,
        signal: null
      });
      throw toSessionRuntimeError(cause);
    }
  }

  async stopSession(sessionId: string): Promise<void> {
    this.persistence.getSession(sessionId);
    const runId = this.ownership.getRunIdForSession(sessionId);
    const active = this.persistence.findActiveRun(sessionId);

    if (runId === undefined && active === null) {
      throw new SessionRuntimeError(
        'NO_ACTIVE_RUN',
        `Session ${sessionId} has no active run`
      );
    }

    if (active !== null) {
      this.persistence.markRunStopping(active.id, 'renderer-request');
    }

    if (runId !== undefined) {
      await this.ptyManager.stop(runId, 'renderer-request');
      return;
    }

    if (active !== null) {
      this.persistence.markRunTerminal(active.id, {
        status: 'interrupted',
        stopReason: 'orphaned-active-run',
        exitCode: null,
        signal: null
      });
    }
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
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'session-runtime',
      event: 'session.event.failed',
      runId,
      durationMs: undefined,
      context: { channel },
      error: serializeError(cause)
    });
  }
}

function toSessionRuntimeError(cause: unknown): SessionRuntimeError {
  if (cause instanceof SessionRuntimeError) {
    return cause;
  }
  if (cause instanceof PersistenceError) {
    return new SessionRuntimeError(cause.code, cause.message, { cause });
  }
  if (cause instanceof ShellResolveError) {
    return new SessionRuntimeError(cause.code, cause.message, { cause });
  }
  if (cause instanceof PtyManagerError) {
    return new SessionRuntimeError(cause.code, cause.message, { cause });
  }
  return new SessionRuntimeError(
    'INTERNAL_ERROR',
    `Session start failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause }
  );
}
