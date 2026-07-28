/**
 * Deliberate pane repaint for differentially repainting TUIs.
 *
 * Verified against Codex v0.145.0: it keeps the full transcript and reflows it
 * from source on every terminal resize, which is why the Prompt Composer
 * toggle (a row-count change) repairs a spliced display. This controller makes
 * that repair deliberate: the Run's PTY is bounced one row down and back
 * without touching the xterm grid, the layout, or `lastDimensions`, so the
 * application repaints from its own state while WayTerminal's delivered
 * geometry stays truthful.
 *
 * It exists for two upstream Codex defects WayTerminal cannot fix at the
 * emulator — openai/codex#27644 (xterm.js deletes region-scrolled history
 * rows) and openai/codex#30745 (inline viewport height changes drop finalized
 * rows until a resize reflow). It parses no output and rewrites no stream.
 * Evidence: docs/implementation/terminal-tui-scroll-validation.md,
 * "Codex fourth pass (2026-07-29)".
 */

export const PANE_REPAINT_RESTORE_DELAY_MS = 150;

export interface PaneRepaintGeometry {
  runId: string;
  cols: number;
  rows: number;
}

export interface PaneRepaintBounce {
  reduced: { cols: number; rows: number };
  restored: { cols: number; rows: number };
}

/**
 * Plans the one-row bounce, or null when the pane is too short to spare a row.
 * A two-row pane bounced to one row would force the application through a
 * degenerate geometry, so anything under three rows is left alone.
 */
export function planPaneRepaint(
  geometry: PaneRepaintGeometry
): PaneRepaintBounce | null {
  if (geometry.rows < 3 || geometry.cols < 1) {
    return null;
  }
  return {
    reduced: { cols: geometry.cols, rows: geometry.rows - 1 },
    restored: { cols: geometry.cols, rows: geometry.rows }
  };
}

export type PaneRepaintResult = 'started' | 'in-flight' | 'not-repaintable';

export interface PaneRepaintDeps {
  /**
   * Delivers one PTY resize. Must resolve `false` on any failure — typed or
   * transport — and never reject, matching `SessionTerminalIo.resize`.
   */
  resize: (
    sessionId: string,
    runId: string,
    cols: number,
    rows: number
  ) => Promise<boolean>;
  /**
   * Re-arms geometry delivery for the Session after a bounce leg failed,
   * because the PTY may then hold a size `lastDimensions` says was never
   * delivered. Implemented as `forgetDeliveredDimensions` + one
   * `deliverPaneGeometry`.
   */
  recoverGeometry: (sessionId: string) => void;
  /** Schedules the restore leg; `window.setTimeout` in the app. */
  scheduleRestore: (restore: () => void, delayMs: number) => void;
}

export class PaneRepaintController {
  readonly #inFlight = new Set<string>();
  readonly #resize: PaneRepaintDeps['resize'];
  readonly #recoverGeometry: PaneRepaintDeps['recoverGeometry'];
  readonly #scheduleRestore: PaneRepaintDeps['scheduleRestore'];

  constructor(deps: PaneRepaintDeps) {
    this.#resize = deps.resize;
    this.#recoverGeometry = deps.recoverGeometry;
    this.#scheduleRestore = deps.scheduleRestore;
  }

  isRepainting(sessionId: string): boolean {
    return this.#inFlight.has(sessionId);
  }

  /**
   * Starts a bounce unless one is already running for this Session or the
   * geometry cannot spare a row. A second click mid-bounce is a no-op: the
   * restore leg is already on its way to the same final repaint.
   */
  repaint(
    sessionId: string,
    geometry: PaneRepaintGeometry
  ): PaneRepaintResult {
    const bounce = planPaneRepaint(geometry);
    if (bounce === null) {
      return 'not-repaintable';
    }
    if (this.#inFlight.has(sessionId)) {
      return 'in-flight';
    }
    this.#inFlight.add(sessionId);
    void this.#bounce(sessionId, geometry.runId, bounce);
    return 'started';
  }

  async #bounce(
    sessionId: string,
    runId: string,
    bounce: PaneRepaintBounce
  ): Promise<void> {
    const reduced = await this.#resize(
      sessionId,
      runId,
      bounce.reduced.cols,
      bounce.reduced.rows
    );
    if (!reduced) {
      // Whether the resize was refused or lost in transport, the PTY's size
      // is now uncertain — make the next fit re-deliver the grid's geometry.
      this.#recoverGeometry(sessionId);
      this.#inFlight.delete(sessionId);
      return;
    }
    this.#scheduleRestore(() => {
      void (async () => {
        const restored = await this.#resize(
          sessionId,
          runId,
          bounce.restored.cols,
          bounce.restored.rows
        );
        if (!restored) {
          // The PTY is left one row short of the grid; recover before a
          // differentially repainting TUI draws to the wrong row count.
          this.#recoverGeometry(sessionId);
        }
        this.#inFlight.delete(sessionId);
      })();
    }, PANE_REPAINT_RESTORE_DELAY_MS);
  }
}
