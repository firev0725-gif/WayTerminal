import type { Terminal } from '@xterm/xterm';

const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;
const LEGACY_WHEEL_NOTCH = 120;
const LEGACY_WHEEL_THRESHOLD = 100;
const DISCRETE_PIXEL_THRESHOLD = 50;
const DEFAULT_CELL_HEIGHT = 16;
const DEFAULT_ROWS = 24;

export interface TerminalTuiWheelInput {
  deltaY: number;
  deltaMode?: number;
  wheelDelta?: number;
  wheelDeltaY?: number;
}

export interface TerminalTuiWheelGeometry {
  cellHeight?: number;
  rows?: number;
}

export interface TerminalTuiWheelDistanceState {
  pendingDirection: -1 | 0 | 1;
  pendingRows: number;
}

export type TerminalWheelDiagnosticEvent =
  | 'terminal.tui_wheel.replayed'
  | 'terminal.tui_wheel.cancelled'
  | 'terminal.host_scrollback.scrolled';

export interface TerminalWheelDiagnostic {
  event: TerminalWheelDiagnosticEvent;
  mouseTrackingMode: Terminal['modes']['mouseTrackingMode'];
  reportCount: number;
  deltaMode: number;
  bufferType: Terminal['buffer']['active']['type'];
  viewportY: number;
  baseY: number;
}

type TerminalWheelTarget = Pick<
  Terminal,
  | 'attachCustomWheelEventHandler'
  | 'buffer'
  | 'element'
  | 'modes'
  | 'rows'
  | 'scrollLines'
>;

interface TerminalTuiWheelHandlerOptions {
  onDiagnostic?: (diagnostic: TerminalWheelDiagnostic) => void;
}

interface TerminalTuiWheelReplayState {
  direction: -1 | 0 | 1;
  pendingReports: number;
  pendingEvent: WheelEvent | null;
  pendingTarget: EventTarget | null;
  drainScheduled: boolean;
}

export function createTerminalTuiWheelDistanceState(): TerminalTuiWheelDistanceState {
  return {
    pendingDirection: 0,
    pendingRows: 0,
  };
}

/**
 * Converts browser wheel distance to terminal rows without xterm's small-pixel
 * damping. The sign matches `deltaY`: negative is up, positive is down.
 */
export function resolveTerminalTuiWheelReportCount(
  event: TerminalTuiWheelInput,
  geometry: TerminalTuiWheelGeometry,
  state: TerminalTuiWheelDistanceState,
): number {
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) {
    return 0;
  }

  const direction = event.deltaY < 0 ? -1 : 1;
  if (
    state.pendingDirection !== 0 &&
    state.pendingDirection !== direction
  ) {
    state.pendingRows = 0;
  }
  state.pendingDirection = direction;

  const rows = normalizeRows(geometry.rows);
  const distance = Math.min(
    rows,
    resolveAbsoluteRowDistance(event, geometry),
  );

  if (isDiscreteWheelEvent(event)) {
    const totalRows = state.pendingRows + direction * distance;
    const reportCount = Math.trunc(totalRows);
    state.pendingRows = totalRows - reportCount;
    return reportCount === 0 ? direction : reportCount;
  }

  const totalRows = state.pendingRows + direction * distance;
  const reportCount = Math.trunc(totalRows);
  state.pendingRows = totalRows - reportCount;
  return reportCount === 0 ? 0 : reportCount;
}

/**
 * While a fullscreen TUI owns mouse tracking, replay one line-mode wheel event
 * per resolved terminal row. xterm then keeps ownership of mouse protocol and
 * coordinate encoding; WayTerminal only fixes the lost physical distance.
 *
 * Shift+wheel is reserved as an explicit host-scrollback escape hatch.
 */
export function attachTerminalTuiWheelHandler(
  terminal: TerminalWheelTarget,
  options: TerminalTuiWheelHandlerOptions = {},
): void {
  const replayedEvents = new WeakSet<WheelEvent>();
  const distanceState = createTerminalTuiWheelDistanceState();
  const replayState: TerminalTuiWheelReplayState = {
    direction: 0,
    pendingReports: 0,
    pendingEvent: null,
    pendingTarget: null,
    drainScheduled: false,
  };

  terminal.attachCustomWheelEventHandler((event) => {
    if (replayedEvents.has(event)) {
      return true;
    }
    if (
      !usesTuiWheelInput(terminal) ||
      event.deltaY === 0
    ) {
      return true;
    }

    const reportCount = resolveTerminalTuiWheelReportCount(
      readWheelInput(event),
      {
        cellHeight: resolveTerminalCellHeight(terminal),
        rows: terminal.rows,
      },
      distanceState,
    );

    if (event.shiftKey) {
      if (reportCount !== 0) {
        terminal.scrollLines(reportCount);
        options.onDiagnostic?.(
          createDiagnostic(
            terminal,
            'terminal.host_scrollback.scrolled',
            reportCount,
            event.deltaMode,
          ),
        );
      }
      return false;
    }

    if (reportCount === 0) {
      return false;
    }

    const target = resolveWheelTarget(event, terminal.element);
    queueWheelReports(
      terminal,
      replayedEvents,
      replayState,
      target,
      event,
      reportCount,
      options.onDiagnostic,
    );
    return false;
  });
}

function readWheelInput(event: WheelEvent): TerminalTuiWheelInput {
  const legacyEvent = event as WheelEvent & {
    wheelDelta?: number;
    wheelDeltaY?: number;
  };
  return {
    deltaY: event.deltaY,
    deltaMode: event.deltaMode,
    wheelDelta: legacyEvent.wheelDelta,
    wheelDeltaY: legacyEvent.wheelDeltaY,
  };
}

function resolveAbsoluteRowDistance(
  event: TerminalTuiWheelInput,
  geometry: TerminalTuiWheelGeometry,
): number {
  const deltaMode = event.deltaMode ?? DOM_DELTA_PIXEL;
  const absoluteDelta = Math.abs(event.deltaY);
  let rowsFromCurrentDelta: number;
  if (deltaMode === DOM_DELTA_LINE) {
    rowsFromCurrentDelta = absoluteDelta;
  } else if (deltaMode === DOM_DELTA_PAGE) {
    rowsFromCurrentDelta = absoluteDelta * normalizeRows(geometry.rows);
  } else {
    rowsFromCurrentDelta =
      absoluteDelta / normalizeCellHeight(geometry.cellHeight);
  }

  const legacyDelta = readLegacyWheelDelta(event);
  const rowsFromLegacy =
    legacyDelta === null
      ? 0
      : Math.abs(legacyDelta) / LEGACY_WHEEL_NOTCH;
  const distance = Math.max(rowsFromCurrentDelta, rowsFromLegacy);

  return isDiscreteWheelEvent(event)
    ? Math.max(1, distance)
    : distance;
}

function readLegacyWheelDelta(
  event: TerminalTuiWheelInput,
): number | null {
  if (
    typeof event.wheelDeltaY === 'number' &&
    Number.isFinite(event.wheelDeltaY)
  ) {
    return event.wheelDeltaY;
  }
  if (
    typeof event.wheelDelta === 'number' &&
    Number.isFinite(event.wheelDelta)
  ) {
    return event.wheelDelta;
  }
  return null;
}

function isDiscreteWheelEvent(event: TerminalTuiWheelInput): boolean {
  const deltaMode = event.deltaMode ?? DOM_DELTA_PIXEL;
  if (deltaMode !== DOM_DELTA_PIXEL) {
    return true;
  }
  if (Math.abs(event.deltaY) >= DISCRETE_PIXEL_THRESHOLD) {
    return true;
  }
  const legacyDelta = readLegacyWheelDelta(event);
  return (
    legacyDelta !== null &&
    Math.abs(legacyDelta) >= LEGACY_WHEEL_THRESHOLD
  );
}

function normalizeCellHeight(cellHeight: number | undefined): number {
  return typeof cellHeight === 'number' &&
    Number.isFinite(cellHeight) &&
    cellHeight > 0
    ? cellHeight
    : DEFAULT_CELL_HEIGHT;
}

function normalizeRows(rows: number | undefined): number {
  return typeof rows === 'number' &&
    Number.isFinite(rows) &&
    rows > 0
    ? Math.max(1, Math.trunc(rows))
    : DEFAULT_ROWS;
}

function resolveTerminalCellHeight(
  terminal: Pick<TerminalWheelTarget, 'element' | 'rows'>,
): number | undefined {
  const screen = terminal.element?.querySelector<HTMLElement>(
    '.xterm-screen',
  );
  const height = screen?.getBoundingClientRect().height;
  if (
    height === undefined ||
    !Number.isFinite(height) ||
    height <= 0 ||
    terminal.rows <= 0
  ) {
    return undefined;
  }
  return height / terminal.rows;
}

function resolveWheelTarget(
  event: WheelEvent,
  terminalElement: HTMLElement | null | undefined,
): EventTarget {
  if (
    event.currentTarget !== null &&
    typeof event.currentTarget.dispatchEvent === 'function'
  ) {
    return event.currentTarget;
  }
  if (terminalElement !== null && terminalElement !== undefined) {
    return terminalElement;
  }
  throw new Error(
    'TUI wheel event has neither a current target nor a terminal element',
  );
}

function queueWheelReports(
  terminal: TerminalWheelTarget,
  replayedEvents: WeakSet<WheelEvent>,
  state: TerminalTuiWheelReplayState,
  target: EventTarget,
  event: WheelEvent,
  reportCount: number,
  onDiagnostic:
    | ((diagnostic: TerminalWheelDiagnostic) => void)
    | undefined,
): void {
  const direction = reportCount < 0 ? -1 : 1;
  if (state.direction !== 0 && state.direction !== direction) {
    state.pendingReports = 0;
  }
  state.direction = direction;
  state.pendingReports += Math.abs(reportCount);
  state.pendingEvent = event;
  state.pendingTarget = target;

  if (state.drainScheduled) {
    return;
  }
  state.drainScheduled = true;

  queueMicrotask(() => {
    drainWheelReports(
      terminal,
      replayedEvents,
      state,
      onDiagnostic,
    );
  });
}

function drainWheelReports(
  terminal: TerminalWheelTarget,
  replayedEvents: WeakSet<WheelEvent>,
  state: TerminalTuiWheelReplayState,
  onDiagnostic:
    | ((diagnostic: TerminalWheelDiagnostic) => void)
    | undefined,
): void {
  const event = state.pendingEvent;
  const target = state.pendingTarget;
  const reportCount = state.pendingReports;
  const direction = state.direction;

  resetReplayState(state);

  if (event === null || target === null || reportCount === 0) {
    return;
  }
  if (direction === 0) {
    throw new Error(
      'TUI wheel replay has pending reports without a direction',
    );
  }
  if (!usesTuiWheelInput(terminal)) {
    onDiagnostic?.(
      createDiagnostic(
        terminal,
        'terminal.tui_wheel.cancelled',
        direction * reportCount,
        event.deltaMode,
      ),
    );
    return;
  }

  for (let index = 0; index < reportCount; index += 1) {
    const replay = cloneLineWheelEvent(event, direction);
    replayedEvents.add(replay);
    target.dispatchEvent(replay);
  }

  onDiagnostic?.(
    createDiagnostic(
      terminal,
      'terminal.tui_wheel.replayed',
      direction * reportCount,
      event.deltaMode,
    ),
  );
}

function usesTuiWheelInput(
  terminal: Pick<TerminalWheelTarget, 'buffer' | 'modes'>,
): boolean {
  if (terminal.buffer.active.type === 'alternate') {
    return true;
  }
  return (
    terminal.modes.mouseTrackingMode === 'vt200' ||
    terminal.modes.mouseTrackingMode === 'drag' ||
    terminal.modes.mouseTrackingMode === 'any'
  );
}

function resetReplayState(state: TerminalTuiWheelReplayState): void {
  state.direction = 0;
  state.pendingReports = 0;
  state.pendingEvent = null;
  state.pendingTarget = null;
  state.drainScheduled = false;
}

function cloneLineWheelEvent(
  event: WheelEvent,
  direction: -1 | 1,
): WheelEvent {
  return new WheelEvent('wheel', {
    bubbles: event.bubbles,
    cancelable: event.cancelable,
    composed: event.composed,
    view: event.view,
    detail: event.detail,
    screenX: event.screenX,
    screenY: event.screenY,
    clientX: event.clientX,
    clientY: event.clientY,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: false,
    metaKey: event.metaKey,
    button: event.button,
    buttons: event.buttons,
    relatedTarget: event.relatedTarget,
    deltaX: 0,
    deltaY: direction,
    deltaZ: 0,
    deltaMode: DOM_DELTA_LINE,
  });
}

function createDiagnostic(
  terminal: Pick<TerminalWheelTarget, 'buffer' | 'modes'>,
  event: TerminalWheelDiagnosticEvent,
  reportCount: number,
  deltaMode: number,
): TerminalWheelDiagnostic {
  const buffer = terminal.buffer.active;
  return {
    event,
    mouseTrackingMode: terminal.modes.mouseTrackingMode,
    reportCount,
    deltaMode,
    bufferType: buffer.type,
    viewportY: buffer.viewportY,
    baseY: buffer.baseY,
  };
}
