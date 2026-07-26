import {
  consoleStructuredLogSink,
  serializeError,
  type StructuredLogEntry,
  type StructuredLogSink
} from '../observability/structured-logger';

export type ShutdownOutcome =
  | 'cancelled'
  | 'completed'
  | 'failed';

export type ShutdownTrigger =
  | 'window-close'
  | 'app-quit'
  | 'window-all-closed'
  | 'retry';

export type ShutdownState =
  | 'idle'
  | 'confirming'
  | 'shutting-down'
  | 'tearing-down'
  | 'blocked'
  | 'complete';

type FallibleShutdownPhase = 'shutdown' | 'teardown';

interface ApplicationShutdownCoordinatorOptions {
  getActiveRunCount(): number;
  confirm(reason: ShutdownTrigger): Promise<boolean>;
  closeRunStartGate(): void;
  shutdownAll(reason: ShutdownTrigger): Promise<void>;
  teardown(): Promise<void>;
  terminate(): void;
  reportFailure(reason: ShutdownTrigger, cause: unknown): void;
  logSink?: StructuredLogSink;
}

export class ApplicationShutdownCoordinator {
  readonly #options: ApplicationShutdownCoordinatorOptions;
  #inFlight: Promise<ShutdownOutcome> | null = null;
  #forceRequested = false;
  #runStartGateClosed = false;
  #state: ShutdownState = 'idle';
  #activePhase: FallibleShutdownPhase | null = null;
  #blockedPhase: FallibleShutdownPhase | null = null;
  readonly #logSink: StructuredLogSink;

  constructor(options: ApplicationShutdownCoordinatorOptions) {
    this.#options = options;
    this.#logSink =
      options.logSink ?? consoleStructuredLogSink;
  }

  get isComplete(): boolean {
    return this.#state === 'complete';
  }

  get state(): ShutdownState {
    return this.#state;
  }

  request(reason: ShutdownTrigger): Promise<ShutdownOutcome> {
    this.#log('app.shutdown.requested', {
      trigger: reason,
      state: this.#state
    });
    if (
      reason === 'window-all-closed' ||
      reason === 'retry'
    ) {
      this.#forceRequested = true;
    }
    if (this.isComplete) {
      return Promise.resolve('completed');
    }
    if (this.#inFlight !== null) {
      this.#log('app.shutdown.request.coalesced', {
        trigger: reason,
        state: this.#state
      });
      return this.#inFlight;
    }

    const operation = this.#run(reason).finally(() => {
      if (this.#inFlight === operation) {
        this.#inFlight = null;
      }
    });
    this.#inFlight = operation;
    return operation;
  }

  async #run(reason: ShutdownTrigger): Promise<ShutdownOutcome> {
    let observedActiveRunCount: number | 'unavailable' =
      'unavailable';
    try {
      const retryingBlockedShutdown =
        this.#state === 'blocked' &&
        this.#blockedPhase === 'shutdown';
      const retryingBlockedTeardown =
        this.#state === 'blocked' &&
        this.#blockedPhase === 'teardown';
      if (retryingBlockedTeardown) {
        await this.#teardownAndComplete();
        return 'completed';
      }

      const activeRunCount =
        this.#options.getActiveRunCount();
      observedActiveRunCount = activeRunCount;
      if (activeRunCount !== 0) {
        this.#state = 'confirming';
        let confirmed: boolean;
        if (retryingBlockedShutdown || this.#forceRequested) {
          confirmed = true;
          this.#log('app.shutdown.confirmation.bypassed', {
            trigger: reason,
            retryingBlockedShutdown,
            forceRequested: this.#forceRequested
          });
        } else {
          this.#log('app.shutdown.confirmation.started', {
            trigger: reason,
            activeRunCount
          });
          confirmed = await this.#options.confirm(reason);
        }
        if (!confirmed && !this.#forceRequested) {
          this.#state = 'idle';
          this.#log('app.shutdown.confirmation.cancelled', {
            trigger: reason
          });
          return 'cancelled';
        }
        if (
          !retryingBlockedShutdown &&
          !this.#forceRequested
        ) {
          this.#log('app.shutdown.confirmation.confirmed', {
            trigger: reason
          });
        }
      }

      this.#state = 'shutting-down';
      this.#closeRunStartGate();
      this.#activePhase = 'shutdown';
      this.#log('app.shutdown.runs.started', {
        trigger: reason,
        activeRunCount: this.#options.getActiveRunCount()
      });
      await this.#options.shutdownAll(reason);
      const remaining = this.#options.getActiveRunCount();
      observedActiveRunCount = remaining;
      if (remaining !== 0) {
        throw new Error(
          `Shutdown returned with ${remaining} active PTY run(s)`
        );
      }
      this.#log('app.shutdown.runs.succeeded', {
        trigger: reason,
        activeRunCount: remaining
      });

      await this.#teardownAndComplete();
      return 'completed';
    } catch (cause) {
      this.#blockedPhase = this.#activePhase;
      this.#state = 'blocked';
      this.#log(
        'app.shutdown.failed',
        {
          trigger: reason,
          phase: this.#blockedPhase ?? 'coordination',
          activeRunCount: observedActiveRunCount
        },
        'error',
        cause
      );
      this.#options.reportFailure(reason, cause);
      return 'failed';
    }
  }

  #closeRunStartGate(): void {
    if (this.#runStartGateClosed) {
      return;
    }
    this.#options.closeRunStartGate();
    this.#runStartGateClosed = true;
    this.#log('app.shutdown.run_start_gate.closed', {
      activeRunCount: this.#options.getActiveRunCount()
    });
  }

  async #teardownAndComplete(): Promise<void> {
    this.#state = 'tearing-down';
    this.#activePhase = 'teardown';
    this.#log('app.shutdown.teardown.started', {});
    await this.#options.teardown();
    this.#log('app.shutdown.teardown.succeeded', {});
    this.#complete();
  }

  #complete(): void {
    this.#activePhase = null;
    this.#blockedPhase = null;
    this.#state = 'complete';
    this.#log('app.shutdown.completed', {});
    this.#options.terminate();
  }

  #log(
    event: string,
    context: StructuredLogEntry['context'],
    level: StructuredLogEntry['level'] = 'info',
    error?: unknown
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level,
      component: 'application-shutdown',
      event,
      runId: undefined,
      durationMs: undefined,
      context,
      error:
        error === undefined ? undefined : serializeError(error)
    });
  }
}
