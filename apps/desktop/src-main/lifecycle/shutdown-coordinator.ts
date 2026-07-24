export type ShutdownOutcome =
  | 'cancelled'
  | 'completed'
  | 'failed';

interface ShutdownCoordinatorOptions {
  getActiveRunCount(): number;
  confirm(reason: string): Promise<boolean>;
  shutdownAll(reason: string): Promise<void>;
  quit(): void;
  reportFailure(reason: string, cause: unknown): void;
}

export class ShutdownCoordinator {
  readonly #options: ShutdownCoordinatorOptions;
  #inFlight: Promise<ShutdownOutcome> | null = null;
  #forceRequested = false;
  #completed = false;

  constructor(options: ShutdownCoordinatorOptions) {
    this.#options = options;
  }

  get isComplete(): boolean {
    return this.#completed;
  }

  request(
    reason: string,
    forceWhenNoWindow = false
  ): Promise<ShutdownOutcome> {
    if (forceWhenNoWindow) {
      this.#forceRequested = true;
    }
    if (this.#completed) {
      return Promise.resolve('completed');
    }
    if (this.#inFlight !== null) {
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

  async #run(reason: string): Promise<ShutdownOutcome> {
    try {
      if (this.#options.getActiveRunCount() === 0) {
        this.#complete();
        return 'completed';
      }

      const confirmed =
        this.#forceRequested ||
        (await this.#options.confirm(reason));
      if (!confirmed && !this.#forceRequested) {
        return 'cancelled';
      }

      await this.#options.shutdownAll(reason);
      const remaining = this.#options.getActiveRunCount();
      if (remaining !== 0) {
        throw new Error(
          `Shutdown returned with ${remaining} active PTY run(s)`
        );
      }

      this.#complete();
      return 'completed';
    } catch (cause) {
      this.#options.reportFailure(reason, cause);
      return 'failed';
    }
  }

  #complete(): void {
    this.#completed = true;
    this.#options.quit();
  }
}
