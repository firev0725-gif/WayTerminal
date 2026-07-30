import type {
  ProcessTreeFailure,
  PtyExitEvent,
  PtyManager,
  PtyRun,
  PtyRunShutdownReport,
  PtyShutdownReport,
  PtyShutdownStageFailure
} from '../pty/pty-manager';
import { PtyManagerError } from '../pty/pty-manager';
import type { PersistenceGateway } from '../persistence/persistence-gateway';
import { PersistenceError } from '../persistence/persistence-gateway';
import {
  resolveShellLaunch,
  ShellResolveError
} from '../shell/resolve-shell';
import type { ResolvedShellLaunch } from '../shell/resolve-shell';
import type {
  AgentLaunchSeam,
  AgentRunStartInput
} from '../agent-status/agent-launch-coordinator';
import type { AgentKind } from '../../src-shared/adapter-contract';
import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogSink
} from '../observability/structured-logger';
import type {
  InteractionEvent
} from '../interaction/session-interaction-model';
import { interactionChannels } from '../../src-shared/interaction-contract';
import type { SessionInteractionUpdate } from '../../src-shared/interaction-contract';
import { terminalChannels } from '../../src-shared/terminal-contract';
import type {
  LiveRunHydrationDto,
  SessionDto,
  WorkspaceDto,
  TerminalRunRecordDto
} from '../../src-shared/persistence-contract';

import type {
  OwnedRun,
  RunOwnershipRegistry,
  WebContentsBoundary
} from './run-ownership';

type SessionPersistenceBoundary = Pick<
  PersistenceGateway,
  | 'assertWorkspaceRootAvailableForSession'
  | 'beginRun'
  | 'findActiveRun'
  | 'getRun'
  | 'getSession'
  | 'getWorkspace'
  | 'listAllActiveRuns'
  | 'listAllSessionSummaries'
  | 'markRunRunning'
  | 'markRunStopping'
  | 'markRunsStopping'
  | 'markRunTerminal'
>;

type SessionPtyBoundary = Pick<
  PtyManager,
  | 'activeRunCount'
  | 'hasActiveRun'
  | 'listActiveRunIds'
  | 'shutdownAll'
  | 'start'
  | 'stop'
>;

interface SessionInteractionObserver {
  observe(
    event: InteractionEvent
  ): SessionInteractionUpdate | null;
}

export interface SessionShutdownRequest {
  reason: 'app-shutdown';
  gracefulDeadlineMs: number;
}

export interface RunShutdownReport {
  reason: 'app-shutdown';
  gracefulDeadlineMs: number;
  runs: Array<{
    runId: string;
    sessionId: string;
    rootPid: number;
    outcome: 'graceful' | 'forced';
    exitCode: number | null;
    signal: number | null;
    survivingPids: number[];
  }>;
}

export class SessionRuntimeError extends Error {
  readonly processTreeFailures: ProcessTreeFailure[];
  readonly shutdownStageFailures: PtyShutdownStageFailure[];

  constructor(
    readonly code: string,
    message: string,
    options: ErrorOptions & {
      processTreeFailures?: readonly ProcessTreeFailure[];
      shutdownStageFailures?: readonly PtyShutdownStageFailure[];
    } = {}
  ) {
    super(message, options);
    this.name = 'SessionRuntimeError';
    this.processTreeFailures =
      options.processTreeFailures?.map((failure) => ({
        ...failure,
        survivingPids: [...failure.survivingPids]
      })) ?? [];
    this.shutdownStageFailures =
      options.shutdownStageFailures?.map((failure) => ({
        ...failure
      })) ?? [];
  }
}

export class SessionRuntime {
  readonly #exitTransitionErrors = new Map<
    string,
    SessionRuntimeError
  >();
  readonly #pendingShutdownSessionIds = new Map<
    string,
    string
  >();
  readonly #pendingTerminalReports = new Map<
    string,
    PtyRunShutdownReport
  >();
  readonly #inFlightRunStarts = new Map<
    string,
    Promise<void>
  >();
  readonly #inFlightSessionStarts = new Map<
    string,
    Promise<void>
  >();
  readonly #inFlightAgentTeardowns = new Map<
    string,
    Promise<void>
  >();
  #acceptingRunStarts = true;

  constructor(
    private readonly persistence: SessionPersistenceBoundary,
    private readonly ptyManager: SessionPtyBoundary,
    private readonly ownership: RunOwnershipRegistry,
    private readonly logSink: StructuredLogSink = consoleStructuredLogSink,
    private readonly interactionObserver?: SessionInteractionObserver,
    private readonly agentLaunchSeam?: AgentLaunchSeam
  ) {}

  /**
   * Offers the resolved launch to the Agent layer, if one is wired. An
   * Adapter may replace the launch; it may never stop a Run, so any failure
   * here is reported and the original launch proceeds untouched. Without a
   * seam this is a single undefined check, which is what keeps an
   * Adapter-less WayTerminal bit-identical.
   */
  async #offerLaunchToAgentLayer(
    input: AgentRunStartInput,
    fallback: ResolvedShellLaunch
  ): Promise<ResolvedShellLaunch> {
    if (this.agentLaunchSeam === undefined) {
      return fallback;
    }
    try {
      const replacement = await this.agentLaunchSeam.runStarting(input);
      if (replacement === null) {
        return fallback;
      }
      return {
        ...fallback,
        executablePath: replacement.executablePath,
        args: [...replacement.args],
        cwd: replacement.cwd,
        env: { ...replacement.env }
      };
    } catch (error) {
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.agent_launch.failed',
        runId: input.runId,
        durationMs: undefined,
        context: {
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          agentKind: input.agentKind
        },
        error: serializeError(error)
      });
      return fallback;
    }
  }

  /**
   * Tells the Agent layer a Run is over. Guarded for the same reason as the
   * launch offer: teardown of an observation must never break Run shutdown.
   * The returned Promise is tracked even when the caller is a synchronous
   * PTY exit callback, so application shutdown can drain every teardown
   * before Main reaches its termination boundary.
   */
  #notifyAgentLayerRunFinished(
    sessionId: string,
    runId: string
  ): Promise<void> {
    const existing = this.#inFlightAgentTeardowns.get(runId);
    if (existing !== undefined) {
      return existing;
    }
    if (this.agentLaunchSeam === undefined) {
      return Promise.resolve();
    }

    let teardown: Promise<void>;
    try {
      teardown = Promise.resolve(
        this.agentLaunchSeam.runFinished({ sessionId, runId })
      );
    } catch (error) {
      this.#logAgentTeardownFailure(sessionId, runId, error);
      return Promise.resolve();
    }

    const guarded = teardown.catch((error: unknown) => {
      this.#logAgentTeardownFailure(sessionId, runId, error);
    });
    const tracked = guarded.then(() => {
      this.#inFlightAgentTeardowns.delete(runId);
    });
    this.#inFlightAgentTeardowns.set(runId, tracked);
    return tracked;
  }

  #logAgentTeardownFailure(
    sessionId: string,
    runId: string,
    error: unknown
  ): void {
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'session-runtime',
      event: 'session.run.agent_teardown.failed',
      runId,
      durationMs: undefined,
      context: { sessionId },
      error: serializeError(error)
    });
  }

  async #waitForAgentTeardown(runId: string): Promise<void> {
    const teardown = this.#inFlightAgentTeardowns.get(runId);
    if (teardown !== undefined) {
      await teardown;
    }
  }

  async #waitForInFlightAgentTeardowns(): Promise<void> {
    const pending = [...this.#inFlightAgentTeardowns.entries()];
    if (pending.length === 0) {
      return;
    }
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.agent_teardown_drain.started',
      runId: undefined,
      durationMs: undefined,
      context: {
        runCount: pending.length,
        runIds: pending.map(([runId]) => runId).join(',')
      },
      error: undefined
    });
    await Promise.all(pending.map(([, teardown]) => teardown));
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.agent_teardown_drain.succeeded',
      runId: undefined,
      durationMs: undefined,
      context: {
        runCount: pending.length,
        runIds: pending.map(([runId]) => runId).join(',')
      },
      error: undefined
    });
  }

  async startSession(input: {
    sessionId: string;
    cols: number;
    rows: number;
    sender: WebContentsBoundary;
    /**
     * The request's Agent observation hint. Absent means unobserved — the
     * contract makes this the selector, not the Session's persisted
     * `agentType`, so an omitted hint can never quietly enable observation.
     */
    agent?: { kind: AgentKind } | undefined;
  }): Promise<{ runId: string; pid: number; sessionId: string }> {
    const startedAt = performance.now();
    if (!this.#acceptingRunStarts) {
      const error = new SessionRuntimeError(
        'APP_SHUTTING_DOWN',
        `Cannot start Session ${input.sessionId}: application shutdown has begun`
      );
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.start.rejected',
        runId: undefined,
        durationMs: performance.now() - startedAt,
        context: {
          sessionId: input.sessionId,
          reason: 'app-shutting-down'
        },
        error: serializeError(error)
      });
      throw error;
    }
    let session: SessionDto | undefined;
    let workspace: WorkspaceDto | undefined;
    try {
      session = this.persistence.getSession(input.sessionId);
      workspace = this.persistence.getWorkspace(session.workspaceId);
      // Workspace Root health is independent of Session launch cwd: a missing
      // root must fail start even when the Session still points elsewhere.
      this.persistence.assertWorkspaceRootAvailableForSession(session.id);
    } catch (cause) {
      const startError = toSessionRuntimeError(
        cause,
        'Session start preflight'
      );
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.run.start.failed',
        runId: undefined,
        durationMs: performance.now() - startedAt,
        context: {
          workspaceId: workspace?.id ?? session?.workspaceId ?? null,
          sessionId: input.sessionId,
          rootPath: workspace?.cwd ?? null,
          sessionCwd: session?.cwd ?? null,
          phase: 'preflight'
        },
        error: serializeError(startError)
      });
      throw startError;
    }
    const run = this.persistence.beginRun(session.id);
    const startCompletion = createCompletion();
    this.#inFlightRunStarts.set(
      run.id,
      startCompletion.promise
    );
    this.#inFlightSessionStarts.set(
      session.id,
      startCompletion.promise
    );
    let pty: PtyRun | undefined;
    let rollingBack = false;

    try {
      const resolvedLaunch = await resolveShellLaunch({
        profileId: session.shellProfileId,
        cwd: session.cwd,
        defaultCwd: session.cwd
      });
      // The one Agent seam on the start path: the Adapter layer may replace
      // the launch, and the returned launch is the only one that starts.
      const launch = await this.#offerLaunchToAgentLayer(
        {
          sessionId: session.id,
          runId: run.id,
          workspaceId: workspace.id,
          workspaceRoot: workspace.cwd,
          agentKind: input.agent?.kind ?? null,
          launch: {
            executablePath: resolvedLaunch.executablePath,
            args: resolvedLaunch.args,
            cwd: resolvedLaunch.cwd,
            // The seam always sees a concrete env, so an Adapter never has to
            // guess whether "no overrides" means inherit or empty.
            env: resolvedLaunch.env ?? {}
          }
        },
        resolvedLaunch
      );

      const onData = (data: string): void => {
        if (rollingBack) {
          return;
        }
        const owner = this.ownership.getByRunId(run.id);
        const sender = owner?.sender ?? input.sender;
        this.#publishInteraction(
          {
            type: 'pty-output',
            sessionId: session.id,
            runId: run.id
          },
          sender
        );
        sendEvent(
          sender,
          terminalChannels.data,
          { sessionId: session.id, runId: run.id, data },
          run.id,
          session.id,
          this.logSink
        );
      };
      const onExit = ({ exitCode, signal }: PtyExitEvent): void => {
        // The Agent seam's other half. It runs before any of the exit
        // bookkeeping so a Snapshot can never outlive its Run, and it is
        // guarded so teardown cannot break Run shutdown.
        void this.#notifyAgentLayerRunFinished(session.id, run.id);
        if (rollingBack) {
          this.#releaseOwnership(run.id);
          return;
        }

        const owner = this.ownership.getByRunId(run.id);
        const stopReason = owner?.stopReason ?? 'process-exit';
        let terminalPersisted = false;
        try {
          this.persistence.markRunTerminal(run.id, {
            status: 'exited',
            exitCode,
            signal: signal ?? null,
            stopReason
          });
          terminalPersisted = true;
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
        if (terminalPersisted) {
          let interactionCause: unknown;
          try {
            this.#publishInteraction(
              {
                type: 'run-transition',
                sessionId: session.id,
                runId: run.id
              },
              owner?.sender ?? input.sender
            );
          } catch (cause) {
            interactionCause = cause;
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
          if (interactionCause !== undefined) {
            throw interactionCause;
          }
          return;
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
        this.#publishInteraction(
          {
            type: 'run-transition',
            sessionId: session.id,
            runId: run.id
          },
          input.sender
        );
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
        await this.#waitForAgentTeardown(run.id);
      }

      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'session-runtime',
        event: 'session.run.started',
        runId: pty.id,
        durationMs: performance.now() - startedAt,
        context: {
          workspaceId: workspace.id,
          sessionId: session.id,
          shellProfileId: session.shellProfileId,
          rootPath: workspace.cwd,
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
      const ptyStillRunning =
        pty !== undefined && this.ptyManager.hasActiveRun(pty.id);
      if (!ptyStillRunning) {
        // No process survives, so the observation can be torn down now. This
        // is the path a throwing `ptyManager.start` takes: it never reaches
        // `onExit`, which would otherwise leave the bridge, its pipeline, and
        // the model's Run alive for the lifetime of the process.
        await this.#notifyAgentLayerRunFinished(session.id, run.id);
      }

      if (ptyStillRunning && pty !== undefined) {
        try {
          await this.ptyManager.stop(pty.id, 'start-rollback');
          // Rollback terminated the process, so any observation of it can go.
          // `runFinished` is idempotent, so an exit callback that already
          // fired makes this a no-op.
          await this.#notifyAgentLayerRunFinished(session.id, run.id);
        } catch (rollbackCause) {
          // The PTY is still alive. Tearing the observation down here would
          // detach a surviving Agent process from its own per-Run bridge
          // permanently, so it stays attached and the rollback failure is
          // surfaced instead.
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
        this.#publishInteraction(
          {
            type: 'run-transition',
            sessionId: session.id,
            runId: run.id
          },
          input.sender
        );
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
            workspaceId: workspace.id,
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
          workspaceId: workspace.id,
          sessionId: session.id
        },
        error: serializeError(startError)
      });
      throw startError;
    } finally {
      this.#inFlightRunStarts.delete(run.id);
      if (
        this.#inFlightSessionStarts.get(session.id) ===
        startCompletion.promise
      ) {
        this.#inFlightSessionStarts.delete(session.id);
      }
      startCompletion.resolve();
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
    const session = this.persistence.getSession(sessionId);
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
        workspaceId: session.workspaceId,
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

  /**
   * Reconcile every Main-owned live Run across all Workspaces, then attach
   * the Renderer. Fail-fast on any persistence / ownership / PtyManager
   * mismatch, orphan ownership, orphan PTY, or count drift. Does not mutate
   * Active Workspace selection.
   */
  reconcileAndAttachAll(
    sender: WebContentsBoundary
  ): LiveRunHydrationDto[] {
    const startedAt = performance.now();
    const sessions = this.persistence.listAllSessionSummaries();
    const knownSessionIds = new Set(
      sessions.map((item) => item.session.id)
    );
    const activeRuns = this.persistence.listAllActiveRuns();
    const activeByRunId = new Map(
      activeRuns.map((run) => [run.id, run] as const)
    );
    const activeBySessionId = new Map<string, TerminalRunRecordDto>();
    const ownershipEntries = this.ownership.entries();
    const ownershipByRunId = new Map(ownershipEntries);
    const ptyRunIds = this.ptyManager.listActiveRunIds();
    const ptyRunIdSet = new Set(ptyRunIds);

    if (activeByRunId.size !== activeRuns.length) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        'Persistence returned duplicate active Run IDs during reconciliation'
      );
    }
    if (ptyRunIdSet.size !== ptyRunIds.length) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        'PtyManager returned duplicate active Run IDs during reconciliation'
      );
    }

    for (const run of activeRuns) {
      if (activeBySessionId.has(run.sessionId)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${run.sessionId} has more than one persisted active Run`
        );
      }
      activeBySessionId.set(run.sessionId, run);
      if (!knownSessionIds.has(run.sessionId)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Persisted active Run ${run.id} references unknown Session ${run.sessionId}`
        );
      }
      if (run.status !== 'running' && run.status !== 'stopping') {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Persisted active Run ${run.id} cannot attach while status is ${run.status}`
        );
      }
      if (run.processId === null) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Persisted active Run ${run.id} has no process id`
        );
      }
      const owner = ownershipByRunId.get(run.id);
      if (owner === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${run.sessionId} has persisted active Run ${run.id} but no owned PTY`
        );
      }
      if (owner.sessionId !== run.sessionId) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Ownership Run ${run.id} references Session ${owner.sessionId}, but persistence references ${run.sessionId}`
        );
      }
      if (this.ownership.getRunIdForSession(run.sessionId) !== run.id) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${run.sessionId} ownership index does not reference active Run ${run.id}`
        );
      }
      if (!ptyRunIdSet.has(run.id)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${run.sessionId} owns Run ${run.id}, but PtyManager reports no active Run`
        );
      }
    }

    for (const [runId, owner] of ownershipEntries) {
      const active = activeByRunId.get(runId);
      if (active === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Ownership has orphan Run ${runId} for Session ${owner.sessionId} with no persisted active Run`
        );
      }
      if (!knownSessionIds.has(owner.sessionId)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Ownership Run ${runId} references unknown Session ${owner.sessionId}`
        );
      }
    }

    for (const runId of ptyRunIds) {
      if (!activeByRunId.has(runId) || !ownershipByRunId.has(runId)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `PtyManager has orphan active Run ${runId} with no ownership/persistence reconciliation`
        );
      }
    }

    if (
      activeRuns.length !== ownershipEntries.length ||
      activeRuns.length !== ptyRunIds.length ||
      activeRuns.length !== this.ptyManager.activeRunCount
    ) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Active Run count mismatch: persistence=${activeRuns.length}, ownership=${ownershipEntries.length}, PtyManager IDs=${ptyRunIds.length}, PtyManager count=${this.ptyManager.activeRunCount}`
      );
    }

    const validatedRuns: Array<{
      hydration: LiveRunHydrationDto;
      owner: OwnedRun;
    }> = [];
    for (const summary of sessions) {
      const liveRun = activeBySessionId.get(summary.session.id);
      if (liveRun === undefined) {
        continue;
      }
      if (summary.latestRun?.id !== liveRun.id) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${summary.session.id} latest Run ${summary.latestRun?.id ?? 'is missing'}, but Main owns active Run ${liveRun.id}`
        );
      }
      const owner = ownershipByRunId.get(liveRun.id);
      if (owner === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Validated active Run ${liveRun.id} lost its ownership entry`
        );
      }
      validatedRuns.push({
        hydration: {
          sessionId: summary.session.id,
          workspaceId: summary.session.workspaceId,
          run: liveRun
        },
        owner
      });
    }

    // No sender may change until every per-Session latest-Run check above has
    // also passed. Reattachment is an all-or-nothing global operation.
    for (const { hydration, owner } of validatedRuns) {
      this.#attachValidatedRenderer(
        hydration.run,
        hydration.workspaceId,
        owner,
        sender
      );
    }
    const liveRuns = validatedRuns.map(({ hydration }) => hydration);

    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.reconcile_all.succeeded',
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {
        senderId: sender.id,
        liveRunCount: liveRuns.length,
        sessionCount: sessions.length
      },
      error: undefined
    });
    return liveRuns;
  }

  #attachValidatedRenderer(
    run: TerminalRunRecordDto,
    workspaceId: string,
    owner: OwnedRun,
    sender: WebContentsBoundary
  ): void {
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
        workspaceId,
        sessionId: run.sessionId,
        previousSenderId,
        senderId: sender.id,
        status: run.status,
        pid: run.processId
      },
      error: undefined
    });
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
    this.#publishInteraction(
      {
        type: 'run-transition',
        sessionId,
        runId
      },
      owner.sender
    );

    try {
      await this.ptyManager.stop(runId, reason);
      await this.#waitForAgentTeardown(runId);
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

  /**
   * Close owns process cleanup. If the Renderer closes while automatic start
   * is still resolving, wait for that exact start boundary before looking up
   * and stopping the Run; deleting the Session while start is in flight would
   * orphan either persistence or the PTY.
   */
  async stopSessionForClose(sessionId: string): Promise<string | null> {
    this.persistence.getSession(sessionId);
    const pendingStart = this.#inFlightSessionStarts.get(sessionId);
    if (pendingStart !== undefined) {
      await pendingStart;
    }

    const active = this.persistence.findActiveRun(sessionId);
    if (active === null) {
      return null;
    }
    const reason =
      active.status === 'stopping' && active.stopReason !== null
        ? active.stopReason
        : 'session-close';
    try {
      await this.stopSession(sessionId, reason);
    } catch (cause) {
      if (
        cause instanceof SessionRuntimeError &&
        cause.code === 'NO_ACTIVE_RUN' &&
        this.persistence.findActiveRun(sessionId) === null
      ) {
        return active.id;
      }
      throw cause;
    }
    return active.id;
  }

  async shutdownAll(
    request: SessionShutdownRequest
  ): Promise<RunShutdownReport> {
    this.closeRunStartGate();
    await this.#waitForInFlightRunStarts();
    const recoveredPtyRuns =
      this.#recoverPendingTerminalTransitions();
    this.#assertActiveRunOwnershipReconciled();
    const ownedRuns = this.ownership.entries();
    const sessionIdsByRunId = new Map(
      this.#pendingShutdownSessionIds
    );
    const stoppingTransitions: Array<{
      runId: string;
      stopReason: string;
    }> = [];
    for (const [runId, owner] of ownedRuns) {
      const activeState = this.#findReconciledActiveRun(
        owner.sessionId
      );
      if (activeState === null || activeState.run.id !== runId) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Shutdown snapshot Run ${runId} could not be reconciled for Session ${owner.sessionId}`
        );
      }
      stoppingTransitions.push({
        runId,
        stopReason: request.reason
      });
      sessionIdsByRunId.set(runId, owner.sessionId);
    }
    this.persistence.markRunsStopping(stoppingTransitions);
    for (const [runId, owner] of ownedRuns) {
      owner.stopReason = request.reason;
      this.#pendingShutdownSessionIds.set(
        runId,
        owner.sessionId
      );
      this.#publishInteraction(
        {
          type: 'run-transition',
          sessionId: owner.sessionId,
          runId
        },
        owner.sender
      );
    }

    let ptyReport: PtyShutdownReport;
    try {
      ptyReport = await this.ptyManager.shutdownAll(request);
    } catch (cause) {
      throw toSessionRuntimeError(cause, 'Application shutdown');
    }
    for (const runReport of ptyReport.runs) {
      this.#pendingTerminalReports.set(
        runReport.runId,
        runReport
      );
    }

    if (this.ptyManager.activeRunCount !== 0) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `${this.ptyManager.activeRunCount} PTY run(s) remain after Session shutdown`
      );
    }

    const allPtyRuns = [
      ...recoveredPtyRuns,
      ...ptyReport.runs
    ];
    const reportedRunIds = new Set(
      allPtyRuns.map(({ runId }) => runId)
    );
    if (reportedRunIds.size !== allPtyRuns.length) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        'Shutdown report contains duplicate Run IDs'
      );
    }
    if (allPtyRuns.length !== sessionIdsByRunId.size) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Shutdown report count mismatch: expected=${sessionIdsByRunId.size}, recovered=${recoveredPtyRuns.length}, PtyManager=${ptyReport.runs.length}`
      );
    }
    for (const runId of sessionIdsByRunId.keys()) {
      if (!reportedRunIds.has(runId)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Shutdown report omitted Run ${runId}`
        );
      }
    }

    const runs = allPtyRuns.map((runReport) => {
      const sessionId = sessionIdsByRunId.get(runReport.runId);
      if (sessionId === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `PtyManager shutdown reported unknown Run ${runReport.runId}`
        );
      }
      const exitTransitionError = this.#exitTransitionErrors.get(
        runReport.runId
      );
      if (exitTransitionError !== undefined) {
        throw exitTransitionError;
      }
      const persisted = this.persistence.getRun(runReport.runId);
      if (
        persisted === null ||
        persisted.status === 'starting' ||
        persisted.status === 'running' ||
        persisted.status === 'stopping'
      ) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Run ${runReport.runId} is not terminal after PTY shutdown`
        );
      }
      if (runReport.survivingPids.length !== 0) {
        throw new SessionRuntimeError(
          'PROCESS_TREE_KILL_FAILED',
          `Run ${runReport.runId} has surviving PIDs: ${runReport.survivingPids.join(', ')}`
        );
      }
      return {
        ...runReport,
        sessionId
      };
    });
    for (const { runId } of runs) {
      this.#pendingShutdownSessionIds.delete(runId);
      this.#pendingTerminalReports.delete(runId);
      this.#exitTransitionErrors.delete(runId);
    }
    await this.#waitForInFlightAgentTeardowns();

    return {
      reason: request.reason,
      gracefulDeadlineMs: request.gracefulDeadlineMs,
      runs
    };
  }

  closeRunStartGate(): void {
    if (!this.#acceptingRunStarts) {
      return;
    }
    this.#acceptingRunStarts = false;
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.start_gate.closed',
      runId: undefined,
      durationMs: undefined,
      context: {
        activeRunCount: this.ptyManager.activeRunCount
      },
      error: undefined
    });
  }

  get shutdownRunCount(): number {
    const runIds = new Set(
      this.persistence
        .listAllActiveRuns()
        .map(({ id }) => id)
    );
    for (const runId of this.ptyManager.listActiveRunIds()) {
      runIds.add(runId);
    }
    for (const runId of this.#inFlightRunStarts.keys()) {
      runIds.add(runId);
    }
    return runIds.size;
  }

  isVerifiedActiveRun(input: {
    runId: string;
    sessionId: string;
  }): boolean {
    const run = this.persistence.getRun(input.runId);
    const owner = this.ownership.getByRunId(input.runId);
    const ownedRunId = this.ownership.getRunIdForSession(
      input.sessionId
    );
    const ptyActive = this.ptyManager.hasActiveRun(input.runId);
    const persistedActive =
      run !== null &&
      run.sessionId === input.sessionId &&
      (run.status === 'starting' ||
        run.status === 'running' ||
        run.status === 'stopping');

    if (
      !persistedActive &&
      owner === undefined &&
      ownedRunId === undefined &&
      !ptyActive
    ) {
      return false;
    }
    if (
      persistedActive &&
      owner?.sessionId === input.sessionId &&
      ownedRunId === input.runId &&
      ptyActive
    ) {
      return true;
    }
    throw new SessionRuntimeError(
      'INTERNAL_ERROR',
      `Run liveness mismatch for Run ${input.runId} / Session ${input.sessionId}: persistedActive=${persistedActive}, ownerSession=${owner?.sessionId ?? 'none'}, sessionOwnedRun=${ownedRunId ?? 'none'}, ptyActive=${ptyActive}`
    );
  }

  #assertActiveRunOwnershipReconciled(): void {
    const activeRuns = this.persistence.listAllActiveRuns();
    const ownershipEntries = this.ownership.entries();
    const ptyRunIds = this.ptyManager.listActiveRunIds();
    if (
      activeRuns.length !== ownershipEntries.length ||
      activeRuns.length !== ptyRunIds.length ||
      activeRuns.length !== this.ptyManager.activeRunCount
    ) {
      throw new SessionRuntimeError(
        'INTERNAL_ERROR',
        `Shutdown reconciliation count mismatch: persistence=${activeRuns.length}, ownership=${ownershipEntries.length}, PtyManager IDs=${ptyRunIds.length}, PtyManager count=${this.ptyManager.activeRunCount}`
      );
    }

    const activeByRunId = new Map(
      activeRuns.map((run) => [run.id, run])
    );
    const ownershipByRunId = new Map(ownershipEntries);
    const ptyRunIdSet = new Set(ptyRunIds);
    for (const run of activeRuns) {
      const owner = ownershipByRunId.get(run.id);
      if (owner === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Persisted active Run ${run.id} has no Main ownership during shutdown`
        );
      }
      if (owner.sessionId !== run.sessionId) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Run ${run.id} shutdown ownership references Session ${owner.sessionId}, not ${run.sessionId}`
        );
      }
      if (
        this.ownership.getRunIdForSession(run.sessionId) !==
        run.id
      ) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Session ${run.sessionId} ownership index does not reference Run ${run.id} during shutdown`
        );
      }
      if (!ptyRunIdSet.has(run.id)) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Persisted active Run ${run.id} has no PtyManager process during shutdown`
        );
      }
    }
    for (const [runId, owner] of ownershipEntries) {
      const run = activeByRunId.get(runId);
      if (run === undefined) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Owned Run ${runId} for Session ${owner.sessionId} has no active persistence row during shutdown`
        );
      }
    }
    for (const runId of ptyRunIds) {
      if (
        !activeByRunId.has(runId) ||
        !ownershipByRunId.has(runId)
      ) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `PtyManager Run ${runId} is not reconciled with persistence and ownership during shutdown`
        );
      }
    }
  }

  async #waitForInFlightRunStarts(): Promise<void> {
    const pending = [...this.#inFlightRunStarts.entries()];
    if (pending.length === 0) {
      return;
    }
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.start_drain.started',
      runId: undefined,
      durationMs: undefined,
      context: {
        runCount: pending.length,
        runIds: pending.map(([runId]) => runId).join(',')
      },
      error: undefined
    });
    await Promise.all(
      pending.map(([, completion]) => completion)
    );
    this.logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'session-runtime',
      event: 'session.run.start_drain.succeeded',
      runId: undefined,
      durationMs: undefined,
      context: {
        runCount: pending.length,
        runIds: pending.map(([runId]) => runId).join(',')
      },
      error: undefined
    });
  }

  #recoverPendingTerminalTransitions(): PtyRunShutdownReport[] {
    const pending = [...this.#pendingTerminalReports.values()];
    for (const runReport of pending) {
      const run = this.persistence.getRun(runReport.runId);
      if (run === null) {
        throw new SessionRuntimeError(
          'INTERNAL_ERROR',
          `Pending terminal report references unknown Run ${runReport.runId}`
        );
      }
      if (
        run.status === 'starting' ||
        run.status === 'running' ||
        run.status === 'stopping'
      ) {
        this.persistence.markRunTerminal(run.id, {
          status: 'exited',
          exitCode: runReport.exitCode,
          signal: runReport.signal,
          stopReason: run.stopReason ?? 'app-shutdown'
        });
      }
      this.#exitTransitionErrors.delete(runReport.runId);
    }
    return pending;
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

  #publishInteraction(
    event: InteractionEvent,
    sender: WebContentsBoundary
  ): void {
    if (this.interactionObserver === undefined) {
      return;
    }
    try {
      const update = this.interactionObserver.observe(event);
      if (update === null) {
        return;
      }
      sendEvent(
        sender,
        interactionChannels.changed,
        update,
        'runId' in event ? event.runId : '',
        'sessionId' in event ? event.sessionId : '',
        this.logSink
      );
    } catch (cause) {
      this.logSink.write({
        timestamp: new Date().toISOString(),
        level: 'error',
        component: 'session-runtime',
        event: 'session.interaction.observe.failed',
        runId: 'runId' in event ? event.runId : undefined,
        durationMs: undefined,
        context: {
          eventType: event.type,
          sessionId:
            'sessionId' in event ? event.sessionId : null
        },
        error: serializeError(cause)
      });
      const error = toSessionRuntimeError(
        cause,
        'Session interaction transition'
      );
      if (
        event.type === 'run-transition' ||
        event.type === 'pty-output'
      ) {
        sendEvent(
          sender,
          interactionChannels.failure,
          {
            code: 'INTERNAL_ERROR',
            message: error.message,
            eventType: event.type,
            sessionId: event.sessionId,
            runId: event.runId
          },
          event.runId,
          event.sessionId,
          this.logSink
        );
      }
      throw error;
    }
  }
}

function createCompletion(): {
  promise: Promise<void>;
  resolve(): void;
} {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: resolvePromise
  };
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
    return new SessionRuntimeError(cause.code, cause.message, {
      cause,
      processTreeFailures: cause.processTreeFailures,
      shutdownStageFailures: cause.shutdownStageFailures
    });
  }
  return new SessionRuntimeError(
    'INTERNAL_ERROR',
    `${operation} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause }
  );
}
