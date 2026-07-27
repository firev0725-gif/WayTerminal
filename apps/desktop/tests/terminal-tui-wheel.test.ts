import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';

import {
  attachTerminalTuiWheelHandler,
  createTerminalTuiWheelDistanceState,
  resolveTerminalTuiWheelReportCount,
} from '../src-renderer/terminal/terminal-tui-wheel';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('terminal TUI wheel distance', () => {
  it('turns one physical wheel notch into one immediate TUI mouse report', () => {
    const state = createTerminalTuiWheelDistanceState();

    const reportCount = resolveTerminalTuiWheelReportCount(
      {
        deltaMode: 0,
        deltaY: -4,
        wheelDeltaY: 120,
      },
      {
        cellHeight: 18,
        rows: 24,
      },
      state,
    );

    expect(reportCount).toBe(-1);
    expect(state.pendingRows).toBe(0);
  });

  it('accumulates sub-row trackpad movement without losing distance', () => {
    const state = createTerminalTuiWheelDistanceState();
    const geometry = {
      cellHeight: 18,
      rows: 24,
    };

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 0,
          deltaY: 7,
        },
        geometry,
        state,
      ),
    ).toBe(0);

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 0,
          deltaY: 11,
        },
        geometry,
        state,
      ),
    ).toBe(1);
    expect(state.pendingRows).toBe(0);
  });

  it('discards fractional distance when wheel direction changes', () => {
    const state = createTerminalTuiWheelDistanceState();
    const geometry = {
      cellHeight: 20,
      rows: 24,
    };

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 0,
          deltaY: 8,
        },
        geometry,
        state,
      ),
    ).toBe(0);

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 0,
          deltaY: -12,
        },
        geometry,
        state,
      ),
    ).toBe(0);
    expect(state.pendingRows).toBeCloseTo(-0.6);
  });

  it('preserves line-mode wheel distance and caps pathological bursts', () => {
    const state = createTerminalTuiWheelDistanceState();

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 1,
          deltaY: 3,
        },
        {
          cellHeight: 18,
          rows: 24,
        },
        state,
      ),
    ).toBe(3);

    expect(
      resolveTerminalTuiWheelReportCount(
        {
          deltaMode: 1,
          deltaY: 200,
        },
        {
          cellHeight: 18,
          rows: 24,
        },
        state,
      ),
    ).toBe(24);
  });

  it('carries fractional distance across accelerated mouse-wheel events', () => {
    const state = createTerminalTuiWheelDistanceState();
    const event = {
      deltaMode: 0,
      deltaY: 110,
      wheelDeltaY: -660,
    };
    const geometry = {
      cellHeight: 20,
      rows: 24,
    };

    expect(
      resolveTerminalTuiWheelReportCount(
        event,
        geometry,
        state,
      ),
    ).toBe(5);
    expect(
      resolveTerminalTuiWheelReportCount(
        event,
        geometry,
        state,
      ),
    ).toBe(6);
    expect(state.pendingRows).toBe(0);
  });
});

describe('terminal TUI wheel handler', () => {
  it.each([
    {
      caseName: 'mouse-reporting TUI',
      bufferType: 'normal',
      mouseTrackingMode: 'any',
    },
    {
      caseName: 'raw alternate-screen TUI',
      bufferType: 'alternate',
      mouseTrackingMode: 'none',
    },
  ] as const)(
    'replays a damped physical notch for a $caseName',
    async ({ bufferType, mouseTrackingMode }) => {
      vi.stubGlobal('WheelEvent', TestWheelEvent);

      const target = new EventTarget() as EventTarget & {
        querySelector: () => {
          getBoundingClientRect: () => { height: number };
        };
      };
      target.querySelector = () => ({
        getBoundingClientRect: () => ({ height: 432 }),
      });

      let customHandler:
        | ((event: WheelEvent) => boolean)
        | null = null;
      let forwardedReports = 0;
      target.addEventListener('wheel', (event) => {
        if (
          customHandler?.(event as WheelEvent) === true &&
          (event as TestWheelEvent).deltaMode === 1
        ) {
          forwardedReports += 1;
        }
      });

      const terminal = {
        attachCustomWheelEventHandler(
          handler: (event: WheelEvent) => boolean,
        ) {
          customHandler = handler;
        },
        buffer: {
          active: {
            type: bufferType,
            viewportY: 0,
            baseY: 0,
          },
        },
        element: target,
        modes: {
          mouseTrackingMode,
        },
        rows: 24,
        scrollLines: vi.fn(),
      } as unknown as Parameters<
        typeof attachTerminalTuiWheelHandler
      >[0];
      attachTerminalTuiWheelHandler(terminal);

      const physicalWheel = new TestWheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaMode: 0,
        deltaY: -4,
      });
      Object.defineProperty(physicalWheel, 'wheelDeltaY', {
        value: 120,
      });
      target.dispatchEvent(physicalWheel);
      await Promise.resolve();

      expect(forwardedReports).toBe(1);
    },
  );

  it('uses Shift+wheel as an explicit host-scrollback escape hatch', () => {
    let customHandler: ((event: WheelEvent) => boolean) | null =
      null;
    const scrollLines = vi.fn();
    attachTerminalTuiWheelHandler({
      attachCustomWheelEventHandler(
        handler: (event: WheelEvent) => boolean,
      ) {
        customHandler = handler;
      },
      buffer: {
        active: {
          type: 'normal',
          viewportY: 10,
          baseY: 20,
        },
      },
      element: null,
      modes: {
        mouseTrackingMode: 'any',
      },
      rows: 24,
      scrollLines,
    } as unknown as Parameters<
      typeof attachTerminalTuiWheelHandler
    >[0]);

    const continueXtermProcessing = requireWheelHandler(
      customHandler,
    )({
      deltaY: -4,
      deltaMode: 0,
      shiftKey: true,
      wheelDeltaY: 120,
    } as unknown as WheelEvent);

    expect(continueXtermProcessing).toBe(false);
    expect(scrollLines).toHaveBeenCalledExactlyOnceWith(-1);
  });

  it('leaves normal-buffer wheel input native when mouse tracking is off', () => {
    let customHandler: ((event: WheelEvent) => boolean) | null =
      null;
    const scrollLines = vi.fn();
    attachTerminalTuiWheelHandler({
      attachCustomWheelEventHandler(
        handler: (event: WheelEvent) => boolean,
      ) {
        customHandler = handler;
      },
      buffer: {
        active: {
          type: 'normal',
          viewportY: 10,
          baseY: 20,
        },
      },
      element: null,
      modes: {
        mouseTrackingMode: 'none',
      },
      rows: 24,
      scrollLines,
    } as unknown as Parameters<
      typeof attachTerminalTuiWheelHandler
    >[0]);

    const continueXtermProcessing = requireWheelHandler(
      customHandler,
    )({
      deltaY: -4,
      deltaMode: 0,
      shiftKey: false,
      wheelDeltaY: 120,
    } as unknown as WheelEvent);

    expect(continueXtermProcessing).toBe(true);
    expect(scrollLines).not.toHaveBeenCalled();
  });
});

describe('normal-buffer scroll intent', () => {
  it('keeps a reader pinned while new PTY output arrives', async () => {
    const terminal = new Terminal({
      cols: 40,
      rows: 5,
      scrollback: 100,
    });
    await writeTerminal(
      terminal,
      Array.from(
        { length: 20 },
        (_, index) => `line-${index}\r\n`,
      ).join(''),
    );

    const pinnedLine = terminal.buffer.active.baseY - 3;
    terminal.scrollToLine(pinnedLine);
    const viewportBeforeOutput =
      terminal.buffer.active.viewportY;

    await writeTerminal(terminal, 'new-output\r\n');

    expect(terminal.buffer.active.viewportY).toBe(
      viewportBeforeOutput,
    );
    expect(terminal.buffer.active.baseY).toBeGreaterThan(
      viewportBeforeOutput,
    );

    const distanceFromBottom =
      terminal.buffer.active.baseY -
      terminal.buffer.active.viewportY;
    terminal.resize(40, 8);
    expect(
      terminal.buffer.active.baseY -
        terminal.buffer.active.viewportY,
    ).toBe(distanceFromBottom);
    terminal.dispose();
  });
});

async function writeTerminal(
  terminal: Terminal,
  data: string,
): Promise<void> {
  await new Promise<void>((resolve) => {
    terminal.write(data, resolve);
  });
}

function requireWheelHandler(
  handler: ((event: WheelEvent) => boolean) | null,
): (event: WheelEvent) => boolean {
  if (handler === null) {
    throw new Error('Terminal wheel handler was not attached');
  }
  return handler;
}

class TestWheelEvent extends Event {
  readonly view = null;
  readonly detail: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly button: number;
  readonly buttons: number;
  readonly relatedTarget = null;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaZ: number;
  readonly deltaMode: number;

  constructor(type: string, init: WheelEventInit = {}) {
    super(type, init);
    this.detail = init.detail ?? 0;
    this.screenX = init.screenX ?? 0;
    this.screenY = init.screenY ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.ctrlKey = init.ctrlKey ?? false;
    this.altKey = init.altKey ?? false;
    this.shiftKey = init.shiftKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.deltaX = init.deltaX ?? 0;
    this.deltaY = init.deltaY ?? 0;
    this.deltaZ = init.deltaZ ?? 0;
    this.deltaMode = init.deltaMode ?? 0;
  }
}
