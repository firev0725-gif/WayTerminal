import type {
  LayoutMutationResult,
  LayoutSetRatioRequest
} from '../../src-shared/layout-contract';
import type { WorkspaceLayout } from '../../src-shared/layout-tree';

export interface LayoutRatioPersistenceFailure {
  code: string;
  message: string;
}

interface LayoutRatioPersistenceOptions {
  write(
    request: LayoutSetRatioRequest
  ): Promise<LayoutMutationResult>;
  readConfirmedLayout(): WorkspaceLayout | null;
  confirm(layout: WorkspaceLayout): void;
  rollback(layout: WorkspaceLayout): void;
  reportFailure(failure: LayoutRatioPersistenceFailure): void;
}

interface SuccessfulWrite {
  generation: number;
  layout: WorkspaceLayout;
}

/**
 * Sends every flushed ratio immediately, including a final unmount flush.
 * Responses may settle out of order; the highest successfully dispatched
 * generation is the only one allowed to become authoritative.
 *
 * `flush()` always waits for **all** in-flight writes (not only the newest)
 * and rejects when any write fails, so Workspace switches can abort visibly.
 */
export class LayoutRatioPersistence {
  readonly #inFlight = new Set<number>();
  readonly #writePromises = new Map<number, Promise<void>>();
  #pending: LayoutSetRatioRequest | null = null;
  #generation = 0;
  #batchBaseline: WorkspaceLayout | null = null;
  #bestSuccess: SuccessfulWrite | null = null;
  #batchFailure: LayoutRatioPersistenceFailure | null = null;
  /** Bumped to drop late confirm/rollback after a successful Workspace switch. */
  #epoch = 0;
  #batchEpoch = 0;

  constructor(
    private readonly options: LayoutRatioPersistenceOptions
  ) {}

  stage(request: LayoutSetRatioRequest): void {
    if (!this.#hasActiveBatch()) {
      this.#batchBaseline = this.options.readConfirmedLayout();
      this.#bestSuccess = null;
      this.#batchFailure = null;
      this.#batchEpoch = this.#epoch;
    }
    this.#pending = {
      workspaceId: request.workspaceId,
      path: [...request.path],
      ratio: request.ratio
    };
  }

  /**
   * Dispatch any staged write, then wait until every in-flight write settles.
   * Returns null when idle. Rejects if any write failed so callers (e.g.
   * Workspace switch) can abort without applying a new Active Workspace.
   */
  flush(): Promise<void> | null {
    if (this.#pending !== null) {
      const request = this.#pending;
      this.#pending = null;
      const generation = ++this.#generation;
      this.#inFlight.add(generation);
      const writePromise = this.#write(generation, request);
      this.#writePromises.set(generation, writePromise);
    }
    if (this.#writePromises.size === 0) {
      return null;
    }
    return this.#awaitAllInFlight();
  }

  /**
   * After a successful Workspace open, ignore late confirm/rollback from
   * batches that belonged to the previous visible Workspace.
   */
  invalidatePendingAuthoritativeUpdates(): void {
    this.#epoch += 1;
  }

  #hasActiveBatch(): boolean {
    return this.#pending !== null || this.#inFlight.size > 0;
  }

  async #awaitAllInFlight(): Promise<void> {
    // Drain until empty: a concurrent stage+flush during await is rare; we
    // re-check so switch-before-open still observes the full batch.
    while (this.#writePromises.size > 0 || this.#pending !== null) {
      if (this.#pending !== null) {
        const request = this.#pending;
        this.#pending = null;
        const generation = ++this.#generation;
        this.#inFlight.add(generation);
        const writePromise = this.#write(generation, request);
        this.#writePromises.set(generation, writePromise);
      }
      const pending = [...this.#writePromises.values()];
      if (pending.length === 0) {
        break;
      }
      const results = await Promise.allSettled(pending);
      const rejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected'
      );
      if (rejected !== undefined) {
        throw rejected.reason instanceof Error
          ? rejected.reason
          : new Error(String(rejected.reason));
      }
    }
    if (this.#batchFailure !== null) {
      throw new Error(this.#batchFailure.message);
    }
  }

  async #write(
    generation: number,
    request: LayoutSetRatioRequest
  ): Promise<void> {
    try {
      const result = await this.options.write(request);
      if (!result.ok) {
        this.#batchFailure = result.error;
        this.options.reportFailure(result.error);
        throw new Error(result.error.message);
      }
      if (
        this.#bestSuccess === null ||
        generation > this.#bestSuccess.generation
      ) {
        this.#bestSuccess = {
          generation,
          layout: result.value
        };
      }
    } catch (cause) {
      if (this.#batchFailure === null) {
        const failure: LayoutRatioPersistenceFailure = {
          code: 'INTERNAL_ERROR',
          message: `Layout setRatio failed: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
        };
        this.#batchFailure = failure;
        this.options.reportFailure(failure);
      }
      throw cause instanceof Error ? cause : new Error(String(cause));
    } finally {
      this.#inFlight.delete(generation);
      this.#writePromises.delete(generation);
      this.#reconcileSettledBatch();
    }
  }

  #reconcileSettledBatch(): void {
    if (this.#pending !== null || this.#inFlight.size > 0) {
      return;
    }

    // Drop authoritative UI updates from batches that were superseded by a
    // Workspace switch (or other invalidate).
    if (this.#batchEpoch !== this.#epoch) {
      this.#batchBaseline = null;
      this.#bestSuccess = null;
      this.#batchFailure = null;
      return;
    }

    // Any failure in the batch rolls back; do not confirm a partial success.
    if (this.#batchFailure !== null) {
      if (this.#batchBaseline !== null) {
        this.options.rollback(this.#batchBaseline);
      }
    } else if (this.#bestSuccess !== null) {
      this.options.confirm(this.#bestSuccess.layout);
    }
    this.#batchBaseline = null;
    this.#bestSuccess = null;
    // Keep #batchFailure until awaiters observe it; clear on next stage().
  }
}
