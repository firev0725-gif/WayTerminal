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
 */
export class LayoutRatioPersistence {
  readonly #inFlight = new Set<number>();
  #pending: LayoutSetRatioRequest | null = null;
  #generation = 0;
  #batchBaseline: WorkspaceLayout | null = null;
  #bestSuccess: SuccessfulWrite | null = null;

  constructor(
    private readonly options: LayoutRatioPersistenceOptions
  ) {}

  stage(request: LayoutSetRatioRequest): void {
    if (!this.#hasActiveBatch()) {
      this.#batchBaseline = this.options.readConfirmedLayout();
      this.#bestSuccess = null;
    }
    this.#pending = {
      path: [...request.path],
      ratio: request.ratio
    };
  }

  /**
   * Dispatches synchronously up to the transport's first await. It never waits
   * behind an older write, so the newest ratio cannot remain queued only in a
   * Renderer that is about to be destroyed.
   */
  flush(): Promise<void> | null {
    const request = this.#pending;
    if (request === null) {
      return null;
    }
    this.#pending = null;
    const generation = ++this.#generation;
    this.#inFlight.add(generation);
    return this.#write(generation, request);
  }

  #hasActiveBatch(): boolean {
    return this.#pending !== null || this.#inFlight.size > 0;
  }

  async #write(
    generation: number,
    request: LayoutSetRatioRequest
  ): Promise<void> {
    try {
      const result = await this.options.write(request);
      if (!result.ok) {
        this.options.reportFailure(result.error);
        return;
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
      this.options.reportFailure({
        code: 'INTERNAL_ERROR',
        message: `Layout setRatio failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`
      });
    } finally {
      this.#inFlight.delete(generation);
      this.#reconcileSettledBatch();
    }
  }

  #reconcileSettledBatch(): void {
    if (this.#pending !== null || this.#inFlight.size > 0) {
      return;
    }

    if (this.#bestSuccess !== null) {
      this.options.confirm(this.#bestSuccess.layout);
    } else if (this.#batchBaseline !== null) {
      this.options.rollback(this.#batchBaseline);
    }
    this.#batchBaseline = null;
    this.#bestSuccess = null;
  }
}
