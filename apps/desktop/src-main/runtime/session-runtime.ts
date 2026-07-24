import type {
  PtyExitEvent,
  PtyManager,
  PtyRun
} from '../pty/pty-manager';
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
import type { TerminalRunRecordDto } from '../../src-shared/persistence-contract';

import type {
  OwnedRun,
  RunOwnershipRegistry,
  WebContentsBoundary
} from './run-ownership';

type SessionPersistenceBoundary = Pick<
  PersistenceGateway,
  | 'beginRun'
  | 'findActiveRun'
  | 'getRun'
  | 'getSession'
  | 'markRunRunning'
  | 'markRunStopping'
  | 'markRunTerminal'
>;

type SessionPtyBoundary = Pick<
  PtyManager,
  'activeRunCount' | 'hasActiveRun' | 'start' | 'stop'
>;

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
  readonly #exitTransitionErrors = new Map<
    string,
    SessionRuntimeError
  >();

  constructor(
    private readonly persistence: SessionPersistenceBoundary,
    private readonly ptyManager: SessionPtyBoundary,
    private readonly ownership: RunOwnershipRegistry,
    private readonly logSink: StructuredLogSink = consoleStructuredLogSink
  ) {}

  async startSession(input: {
    sessionId: string;
    cols: number;
    rows: number;
    sender: WebContentsBoundary;
  }): Promise<{ runId: string; pid: number; sessionId: string }> {
    const startedAt = performance.now();
    const session = this.persistence.getSession(input.sessionId);
    const run = this.persistence.beginRun(session.id);
    let pty: PtyRun | undefined;
    let rollingBack = false;

    try {
      const launch = await resolveShellLaunch({
        profileId: session.shellProfileId,
        cwd: session.cwd,
        defaultCwd: session.cwd
      });

      const onData = (data: string): void => {
        if (rollingBack) {
          return;
        }
        const owner = this.ownership.getByRunId(run.id);
        sendEvent(
          owner?.sender ?? input.sender,
          terminalChannels.data,
          { sessionId: session.id, runId: run.id, data },
          run.id,
          session.id,
          this.logSink
        );
      };
      const onExit = ({ exitCode, signal }: PtyExitEvent): void => {
        if (rollingBack) {
          this.#releaseOwnership(run.id);
          return;
        }

        const owner = this.ownership.getByRunId(run.id);
        const stopReason = owner?.stopReason ?? 'process-exit';
        try {
          this.persistence.markRunTerminal(run.id, {
            status: 'exited',
            exitCode,
            signal: signal ?? null,
            stopReason
          });
        } catch (cause) {
          const error = toSessionRuntimeError(
            cause,
            'Run exit persistence transition'
          );
          if (
            owner !== undefined &&
            owner.stopReason !== null
          ) {
            this.#exitTransitionErrors.set(run.id, error);
          }
          this.logSink.write({
            timestamp: new Date().toISOString(),
            level: 'error',
            component: 'session-runtime',
            event: 'session.run.exit_persistence.failed',
            runId: run.id,
            durationMs: undefined,
            context: {
              sessionId: session.id,
              exitCode,
              signal: signal ?? null,
              stopReason
            },
            error: serializeError(error)
          });
        }

        sendEvent(
          owner?.sender ?? input.sender,
          terminalChannels.exit,
          {
            sessionId: session.id,
            runId: run.id,
            exitCode,
            signal
          },
          run.id,
          session.id,
          this.logSink
        );
        this.#releaseOwnership(run.id);
      };

      pty = this.ptyManager.start(
        {
          id: run.id,
          executable: launch.executablePath,
          args: launch.args,
          cwd: launch.cwd,
          cols: input.cols,
          rows: input.rows,
          env: launch.env
        },
        {
          onData,
          onExit
        }
      );

      const activeAtStartReturn =
        this.ptyManager.hasActiveRun(pty.id);
      if (activeAtStartReturn) {
        this.ownership.set(pty.id, {
          sessionId: session.id,
          sender: input.sender,
          stopReason: null,
          unsubscribeData: pty.unsubscribeData,
          unsubscribeExit: pty.unsubscribeExit
        });
        this.persistence.markRunRunning(run.id, pty.pid);
      } else {
        const completedRun = this.persistence.getRun(run.id);
        if (
          completedRun === null ||
          completedRun.status === 'starting' ||
          completedRun.status === 'running' ||
          completedRun.status === 'stopping'
        ) {
          throw new SessionRuntimeError(
            'INTERNAL_ERROR',
            `PTY Run ${pty.id} was inactive when start returned but persistence did not record a terminal state`
          );
        }
      }

      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'session-runtime',
        event: 'session.run.started',
        runId: pty.id,
        durationMs: performance.now() - startedAt,
        context: {
          sessionId: session.id,
          shellProfileId: session.shellProfileId,
          cwd: launch.cwd,
          pid: pty.pid,
          activeAtStartReturn
        },
        error: undefined
      });

      return {
        runId: pty.id,
        pid: pty.pid,
        sessionId: session.id
      };
    } catch (cause) {
      const startError = toSessionRuntimeError(
        cause,
        'Session start'
      );
      rollingBack = true;

      if (
        pty !== undefined &&
        this.ptyManager.hasActiveRun(pty.id)
      ) {
        try {
          await this.ptyManager.stop(pty.id, 'start-rollback');
        } catch (rollbackCause) {
          const rollbackError = new SessionRuntimeError(
            'INTERNAL_ERROR',
            `Session ${session.id} failed to start and PTY run ${pty.id} could not be rolled back`,
            {
              cause: new AggregateError(
                [startError, rollbackCause],
                'Session start and rollback both failed'
              )
            }
          );
          this.logSink.write({
            timestamp: new Date().toISOString(),
            level: 'error',
            component: 'session-runtime',
            event: 'session.run.start_rollback.failed',
            runId: pty.id,
            durationMs: performance.now() - startedAt,
            context: {
              sessionId: session.id,
              activeRunCount: this.ptyManager.activeRunCount
            },
            error: serializeError(rollbackError)
          });
          throw rollbackError;
        }
      }

      this.#releaseOwnership(run.id);
      try {
        this.persistence.markRunTerminal(run.id, {
          status: 'failed',
          stopReason: 'start-failed',
          exitCode: null,
          signal: null
        });
      } catch (terminalCause) {
        const persistenceError = new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${session.id} failed to start and Run ${run.id} could not be terminalized`,
          {
            cause: new AggregateError(
              [startError, terminalCause],
              'Session start and persistence cleanup both failed'
            )
          }
        );
        this.logSink.write({
          timestamp: new Date().toISOString(),
          level: 'error',
          component: 'session-runtime',
          event: 'session.run.start_persistence_cleanup.failed',
          runId: run.id,
          durationMs: performance.now() - startedAt,
          context: {
            sessionId: session.id
          },
          error: serializeError(persistenceError)
        });
        throw persistenceError;
      }

      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.start.failed',
        runId: run.id,
        durationMs: performance.now() - startedAt,
        context: {
          sessionId: session.id
        },
        error: serializeError(startError)
      });
      throw startError;
    }
  }

  attachRenderer(
    sessionId: string,
    sender: WebContentsBoundary
  ): TerminalRunRecordDto | null {
    const activeState = this.#findReconciledActiveRun(sessionId);
    if (activeState === null) {
      return null;
    }
    const { run, owner } = activeState;
    if (
      run.status !== 'running' &&
      run.status !== 'stopping'
    ) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} cannot attach Renderer to Run ${run.id} while status is ${run.status}`
      );
    }
    if (run.processId === null) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} active Run ${run.id} has no process id`
      );
    }

    const previousSenderId = owner.sender.id;
    owner.sender = sender;
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.renderer_attached',
      runId: run.id,
      durationMs: undefined,
      context: {
        sessionId,
        previousSenderId,
        senderId: sender.id,
        status: run.status,
        pid: run.processId
      },
      error: undefined
    });
    return run;
  }

  async stopSession(
    sessionId: string,
    reason = 'renderer-request'
  ): Promise<void> {
    const startedAt = performance.now();
    const activeState = this.#findReconciledActiveRun(sessionId);
    if (activeState === null) {
      throw new SessionRuntimeError(
        'NO_ACTIVE_RUN',
        `Session ${sessionId} has no active run`
      );
    }
    const { run: active, owner } = activeState;
    const runId = active.id;
    if (active.status === 'stopping') {
      if (active.stopReason !== reason) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Run ${runId} is already stopping for ${active.stopReason ?? 'an unknown reason'}, not ${reason}`
        );
      }
    } else {
      this.persistence.markRunStopping(active.id, reason);
    }
    owner.stopReason = reason;

    try {
      await this.ptyManager.stop(runId, reason);
      const exitTransitionError =
        this.#exitTransitionErrors.get(runId);
      if (exitTransitionError !== undefined) {
        this.#exitTransitionErrors.delete(runId);
        throw exitTransitionError;
      }
    } catch (cause) {
      const error = toSessionRuntimeError(cause, 'Session stop');
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.stop.failed',
        runId,
        durationMs: performance.now() - startedAt,
        context: {
          sessionId,
          reason,
          activeRunCount: this.ptyManager.activeRunCount
        },
        error: serializeError(error)
      });
      throw error;
    }

    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.stop.succeeded',
      runId,
      durationMs: performance.now() - startedAt,
      context: {
        sessionId,
        reason
      },
      error: undefined
    });
  }

  async shutdownAll(reason: string): Promise<void> {
    const ownedRuns = this.ownership.entries();
    await Promise.all(
      ownedRuns.map(
        async ([, owner]) =>
          await this.stopSession(
            owner.sessionId,
            owner.stopReason ?? reason
          )
      )
    );
    if (this.ptyManager.activeRunCount !== 0) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `${this.ptyManager.activeRunCount} PTY run(s) remain after Session shutdown`
      );
    }
  }

  #findReconciledActiveRun(
    sessionId: string
  ): { run: TerminalRunRecordDto; owner: OwnedRun } | null {
    this.persistence.getSession(sessionId);
    const runId = this.ownership.getRunIdForSession(sessionId);
    const active = this.persistence.findActiveRun(sessionId);

    if (runId === undefined && active === null) {
      return null;
    }
    if (runId === undefined && active !== null) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} has persisted active Run ${active.id} but no owned PTY`
      );
    }
    if (runId !== undefined && active === null) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} owns PTY ${runId} but has no persisted active Run`
      );
    }
    if (runId === undefined || active === null) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} active Run state could not be reconciled`
      );
    }
    if (active.id !== runId) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} owns PTY ${runId} but persistence reports active Run ${active.id}`
      );
    }
    const owner = this.ownership.getByRunId(runId);
    if (owner === undefined) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} Run ${runId} lost its PTY ownership record`
      );
    }
    if (!this.ptyManager.hasActiveRun(runId)) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Session ${sessionId} owns PTY ${runId} but PtyManager reports no active Run`
      );
    }
    return { run: active, owner };
  }

  #releaseOwnership(runId: string): void {
    const owner = this.ownership.getByRunId(runId);
    if (owner === undefined) {
      return;
    }

    let cleanupCause: unknown;
    try {
      owner.unsubscribeData();
    } catch (cause) {
      cleanupCause = cause;
    }
    try {
      owner.unsubscribeExit();
    } catch (cause) {
      cleanupCause ??= cause;
    } finally {
      this.ownership.delete(runId);
    }

    if (cleanupCause !== undefined) {
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.listener_cleanup.failed',
        runId,
        durationMs: undefined,
        context: {
          sessionId: owner.sessionId
        },
        error: serializeError(cleanupCause)
      });
    }
  }
}

function sendEvent(
  sender: WebContentsBoundary,
  channel: string,
  payload: unknown,
  runId: string,
  sessionId: string,
  logSink: StructuredLogSink
): void {
  if (sender.isDestroyed()) {
    logSink.write({
      timestamp: new Date().toISOString(),
      level: 'warn',
      component: 'session-runtime',
      event: 'session.event.skipped',
      runId,
      durationMs: undefined,
      context: {
        sessionId,
        channel,
        reason: 'renderer-destroyed'
      },
      error: undefined
    });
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
      context: {
        sessionId,
        channel,
        senderId: sender.id
      },
      error: serializeError(cause)
    });
  }
}

function toSessionRuntimeError(
  cause: unknown,
  operation: string
): SessionRuntimeError {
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
    `${operation} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause }
  );
}
