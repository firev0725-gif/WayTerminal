import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

import {
  attachTerminalCursorSettling,
  type TerminalCursorDiagnostic
} from '../src-renderer/terminal/terminal-cursor-settling';

/**
 * These frames are the measured shape of ConPTY's redraw of Codex v0.146.0
 * (node-pty capture, 2026-07-30). ConPTY wraps every render pass in
 * `?25l … ?25h`; in 15 of 132 passes it ended the pass at the cell it had just
 * erased on the status row instead of the application's real cursor in the
 * composer, leaving a visible cursor there for 9–20 ms at a time.
 */
const COMPOSER_ROW = 3;
const COMPOSER_COLUMN = 3;
const STATUS_ROW = 5;

const CONPTY_PARK_FRAME =
  '\u001b[?25l' +
  `\u001b[${COMPOSER_ROW};1H› Write tests for @filename` +
  `\u001b[${STATUS_ROW};1H  gpt-5.6-sol max · Context 7% used` +
  '\u001b[K' +
  '\u001b[?25h';

const CONPTY_SETTLED_FRAME =
  '\u001b[?25l' +
  `\u001b[${STATUS_ROW};1H  gpt-5.6-sol max · Context 7% used` +
  '\u001b[K' +
  `\u001b[${COMPOSER_ROW};${COMPOSER_COLUMN}H` +
  '\u001b[?25h';

/**
 * xterm exposes no public read of cursor visibility; the renderer paints from
 * this core flag, and the real Electron matrix asserts the painted result.
 */
interface CursorVisibilityProbe {
  _core: { coreService: { isCursorHidden: boolean } };
}

function isCursorHidden(terminal: Terminal): boolean {
  return (terminal as unknown as CursorVisibilityProbe)._core.coreService
    .isCursorHidden;
}

async function writeTerminal(
  terminal: Terminal,
  data: string
): Promise<void> {
  await new Promise<void>((resolve) => {
    terminal.write(data, resolve);
  });
}

/** Deterministic stand-in for the renderer's timer, driven by the test. */
function createManualClock() {
  let currentMs = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();

  return {
    now: () => currentMs,
    schedule: (callback: () => void, delayMs: number): unknown => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: currentMs + delayMs, callback });
      return id;
    },
    cancel: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    pending: (): number => timers.size,
    advance: (ms: number): void => {
      currentMs += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= currentMs) {
          timers.delete(id);
          timer.callback();
        }
      }
    }
  };
}

function createSettledTerminal(settleMs = 50) {
  const terminal = new Terminal({ cols: 60, rows: 8 });
  const clock = createManualClock();
  const diagnostics: TerminalCursorDiagnostic[] = [];
  const controller = attachTerminalCursorSettling(terminal, {
    settleMs,
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic)
  });
  return { terminal, clock, controller, diagnostics, settleMs };
}

describe('terminal cursor settling', () => {
  it('does not paint the cursor ConPTY parked on the status row', async () => {
    const { terminal, clock } = createSettledTerminal();

    await writeTerminal(terminal, CONPTY_PARK_FRAME);

    expect(isCursorHidden(terminal)).toBe(true);
    // The park is still unpainted while the stream could still change its mind.
    clock.advance(30);
    expect(isCursorHidden(terminal)).toBe(true);
    terminal.dispose();
  });

  it('paints the settled composer cursor instead of the park', async () => {
    const { terminal, clock, settleMs } = createSettledTerminal();

    await writeTerminal(terminal, CONPTY_PARK_FRAME);
    // The real capture delivers the next redraw 9–20 ms later.
    clock.advance(15);
    await writeTerminal(terminal, CONPTY_SETTLED_FRAME);
    expect(isCursorHidden(terminal)).toBe(true);

    clock.advance(settleMs);
    await writeTerminal(terminal, '');

    expect(isCursorHidden(terminal)).toBe(false);
    expect(terminal.buffer.active.cursorY).toBe(COMPOSER_ROW - 1);
    expect(terminal.buffer.active.cursorX).toBe(COMPOSER_COLUMN - 1);
    terminal.dispose();
  });

  it('honours a quiet stream by painting where it settled', async () => {
    const { terminal, clock, settleMs } = createSettledTerminal();

    await writeTerminal(terminal, CONPTY_SETTLED_FRAME);
    clock.advance(settleMs);
    await writeTerminal(terminal, '');

    expect(isCursorHidden(terminal)).toBe(false);
    expect(terminal.buffer.active.cursorY).toBe(COMPOSER_ROW - 1);
    terminal.dispose();
  });

  it('keeps the cursor immediate while the user is typing', async () => {
    const { terminal, clock } = createSettledTerminal();

    await writeTerminal(terminal, '\u001b[?25l');
    terminal.input('a');
    await writeTerminal(terminal, 'a\u001b[?25h');

    // No settle interval was consumed: typing must never lag the cursor.
    expect(isCursorHidden(terminal)).toBe(false);
    expect(clock.pending()).toBe(0);
    terminal.dispose();
  });

  it('re-arms deferral once the input grace window has passed', async () => {
    const { terminal, clock } = createSettledTerminal();

    terminal.input('a');
    clock.advance(401);
    await writeTerminal(terminal, CONPTY_PARK_FRAME);

    expect(isCursorHidden(terminal)).toBe(true);
    expect(clock.pending()).toBe(1);
    terminal.dispose();
  });

  it('cancels a deferred show when the application hides again', async () => {
    const { terminal, clock, diagnostics, settleMs } =
      createSettledTerminal();

    await writeTerminal(terminal, CONPTY_PARK_FRAME);
    await writeTerminal(terminal, '\u001b[?25l');
    clock.advance(settleMs * 2);
    await writeTerminal(terminal, '');

    expect(isCursorHidden(terminal)).toBe(true);
    expect(clock.pending()).toBe(0);
    expect(
      diagnostics.some(
        (diagnostic) =>
          diagnostic.event === 'terminal.cursor_show.cancelled'
      )
    ).toBe(true);
    terminal.dispose();
  });

  it('never defers a sequence carrying another DEC private mode', async () => {
    const { terminal, clock } = createSettledTerminal();

    await writeTerminal(terminal, '\u001b[?25l');
    await writeTerminal(terminal, '\u001b[?12;25h');

    expect(isCursorHidden(terminal)).toBe(false);
    expect(clock.pending()).toBe(0);
    terminal.dispose();
  });

  it('drops a pending show when the pane is disposed', async () => {
    const { terminal, clock, controller, settleMs } =
      createSettledTerminal();

    await writeTerminal(terminal, CONPTY_PARK_FRAME);
    controller.dispose();
    clock.advance(settleMs * 2);
    await writeTerminal(terminal, '');

    expect(isCursorHidden(terminal)).toBe(true);
    expect(clock.pending()).toBe(0);
    terminal.dispose();
  });

  it('reports deferral and settlement for structured logging', async () => {
    const { terminal, clock, diagnostics, settleMs } =
      createSettledTerminal();

    await writeTerminal(terminal, CONPTY_PARK_FRAME);
    clock.advance(settleMs);

    expect(diagnostics.map((diagnostic) => diagnostic.event)).toEqual([
      'terminal.cursor_show.deferred',
      'terminal.cursor_show.settled'
    ]);
    expect(diagnostics[1]?.settleMs).toBe(settleMs);
    expect(diagnostics[1]?.pendingMs).toBe(settleMs);
    terminal.dispose();
  });
});
