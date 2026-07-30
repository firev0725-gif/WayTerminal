import type { IDisposable, Terminal } from '@xterm/xterm';

const CURSOR_VISIBILITY_MODE = 25;
const SHOW_CURSOR = '\u001b[?25h';
const DEFAULT_SETTLE_MS = 50;
const DEFAULT_INPUT_GRACE_MS = 400;

export type TerminalCursorDiagnosticEvent =
  | 'terminal.cursor_show.deferred'
  | 'terminal.cursor_show.settled'
  | 'terminal.cursor_show.cancelled';

export interface TerminalCursorDiagnostic {
  event: TerminalCursorDiagnosticEvent;
  settleMs: number;
  /** How long the deferred show had been pending when it settled or died. */
  pendingMs: number;
}

type TerminalCursorTarget = Pick<
  Terminal,
  'onData' | 'parser' | 'write'
>;

/**
 * Opaque on purpose: this module only hands a handle back to the `cancel` that
 * produced it, and the renderer, tests, and Node type the timer differently.
 */
type TimerHandle = unknown;

export interface TerminalCursorSettlingOptions {
  /**
   * How long the PTY stream must stay quiet before a cursor-show is painted.
   * Measured against ConPTY: its per-redraw parks live 9–20 ms, while a real
   * settled frame stays put far longer.
   */
  settleMs?: number;
  /**
   * How long after the user's own keystroke cursor-shows stay immediate. While
   * the user drives the cursor, the emulator must never lag it.
   */
  inputGraceMs?: number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => TimerHandle;
  cancel?: (handle: TimerHandle) => void;
  onDiagnostic?: (diagnostic: TerminalCursorDiagnostic) => void;
}

export interface TerminalCursorSettlingController {
  /** Marks user input so the next cursor-show is painted without delay. */
  noteUserInput: () => void;
  dispose: () => void;
}

/**
 * Paints only a settled cursor while an application repaints a pane on its own.
 *
 * Windows ConPTY re-renders the console buffer on its own timer, so it can
 * snapshot a frame mid-draw and end that render pass with `ESC[?25h` at the
 * cell it happened to write last instead of the application's real cursor.
 * Measured against Codex v0.146.0 through node-pty: 15 of 132 redraws parked a
 * visible cursor at the end of the status row, each for 9–20 ms, which reads as
 * a cursor blinking in the middle of the agent's status line.
 *
 * The stray shows are indistinguishable from real ones inside the stream, so
 * this defers a show until the stream stops changing its mind. Deferring
 * unconditionally would cost a real cursor while the user types — measured at
 * 70 ms per character, a flat delay raised hidden-cursor frames from 14% to
 * 43% — so a show that follows the user's own input stays immediate.
 *
 * A sequence that carries any mode other than DECTCEM is always passed through
 * untouched: this owns cursor visibility, not DEC private modes in general.
 */
export function attachTerminalCursorSettling(
  terminal: TerminalCursorTarget,
  options: TerminalCursorSettlingOptions = {},
): TerminalCursorSettlingController {
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const inputGraceMs = options.inputGraceMs ?? DEFAULT_INPUT_GRACE_MS;
  const now = options.now ?? (() => Date.now());
  const schedule =
    options.schedule ??
    ((callback: () => void, delayMs: number): TimerHandle =>
      setTimeout(callback, delayMs));
  const cancel =
    options.cancel ??
    ((handle: TimerHandle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });

  let pendingHandle: TimerHandle | null = null;
  let pendingSince = 0;
  let lastInputAt: number | null = null;
  /** True only while this module's own replayed show is being parsed. */
  let replayingShow = false;

  const cancelPending = (
    event: TerminalCursorDiagnosticEvent | null,
  ): void => {
    if (pendingHandle === null) {
      return;
    }
    cancel(pendingHandle);
    const pendingMs = now() - pendingSince;
    pendingHandle = null;
    if (event !== null) {
      options.onDiagnostic?.({ event, settleMs, pendingMs });
    }
  };

  const inputDisposable = terminal.onData(() => {
    lastInputAt = now();
  });

  const showDisposable = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'h' },
    (params) => {
      if (replayingShow || !isCursorVisibilityOnly(params)) {
        return false;
      }
      if (
        lastInputAt !== null &&
        now() - lastInputAt <= inputGraceMs
      ) {
        cancelPending(null);
        return false;
      }

      cancelPending(null);
      pendingSince = now();
      pendingHandle = schedule(() => {
        const pendingMs = now() - pendingSince;
        pendingHandle = null;
        replayingShow = true;
        terminal.write(SHOW_CURSOR, () => {
          replayingShow = false;
        });
        options.onDiagnostic?.({
          event: 'terminal.cursor_show.settled',
          settleMs,
          pendingMs,
        });
      }, settleMs);
      options.onDiagnostic?.({
        event: 'terminal.cursor_show.deferred',
        settleMs,
        pendingMs: 0,
      });
      return true;
    },
  );

  const hideDisposable = terminal.parser.registerCsiHandler(
    { prefix: '?', final: 'l' },
    (params) => {
      if (isCursorVisibilityOnly(params)) {
        cancelPending('terminal.cursor_show.cancelled');
      }
      return false;
    },
  );

  return {
    noteUserInput: () => {
      lastInputAt = now();
    },
    dispose: () => {
      cancelPending(null);
      disposeAll([inputDisposable, showDisposable, hideDisposable]);
    },
  };
}

/**
 * DECSET/DECRST may carry several modes at once. Only a sequence that is
 * exactly DECTCEM may be deferred; anything else keeps xterm's own semantics.
 */
function isCursorVisibilityOnly(
  params: (number | number[])[],
): boolean {
  return (
    params.length === 1 && params[0] === CURSOR_VISIBILITY_MODE
  );
}

function disposeAll(disposables: readonly IDisposable[]): void {
  for (const disposable of disposables) {
    disposable.dispose();
  }
}
