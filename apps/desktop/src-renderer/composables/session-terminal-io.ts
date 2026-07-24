import type { SessionPaneRegistry } from './session-pane-registry';
import type {
  TerminalApi,
  TerminalEmptyResult
} from '../../src-shared/terminal-contract';

type TerminalIoBoundary = Pick<TerminalApi, 'resize' | 'write'>;

/**
 * Owns renderer-to-Main terminal I/O error handling.
 * Every transport or typed command failure is attached to the owning Session
 * without discarding its live Run handle.
 */
export class SessionTerminalIo {
  constructor(
    private readonly api: TerminalIoBoundary,
    private readonly panes: SessionPaneRegistry,
    private readonly onStateChange: () => void
  ) {}

  async write(
    sessionId: string,
    runId: string,
    data: string,
    operation = 'Terminal write'
  ): Promise<boolean> {
    return await this.#invoke(sessionId, operation, async () =>
      await this.api.write({ runId, data })
    );
  }

  async resize(
    sessionId: string,
    runId: string,
    cols: number,
    rows: number
  ): Promise<boolean> {
    return await this.#invoke(sessionId, 'Terminal resize', async () =>
      await this.api.resize({ runId, cols, rows })
    );
  }

  async #invoke(
    sessionId: string,
    operation: string,
    invoke: () => Promise<TerminalEmptyResult>
  ): Promise<boolean> {
    let result: TerminalEmptyResult;
    try {
      result = await invoke();
    } catch (cause) {
      this.panes.reportOperationFailure(sessionId, {
        code: 'INTERNAL_ERROR',
        message: `${operation} transport failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`
      });
      this.onStateChange();
      return false;
    }
    if (result.ok) {
      return true;
    }
    this.panes.reportOperationFailure(sessionId, result.error);
    this.onStateChange();
    return false;
  }
}
