import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';

import type { AppTheme } from '../../src-shared/ui-contract';
import {
  DEFAULT_TERMINAL_APPEARANCE,
  type TerminalAppearance
} from '../../src-shared/persistence-contract';
import { clampToAvailableTheme } from './app-theme';
import {
  attachTerminalTuiWheelHandler,
  type TerminalWheelDiagnostic
} from '../terminal/terminal-tui-wheel';
import {
  attachTerminalCursorSettling,
  type TerminalCursorDiagnostic,
  type TerminalCursorSettlingController
} from '../terminal/terminal-cursor-settling';

import type {
  TerminalCommandError,
  TerminalRun
} from '../../src-shared/terminal-contract';

export type PaneStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed';

export interface SessionPane {
  sessionId: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  status: PaneStatus;
  run: TerminalRun | null;
  error: TerminalCommandError | null;
  exitCode: number | null;
  lastDimensions: string;
  opened: boolean;
  inputBound: boolean;
  /** Persisted per-Session palette pin; `follow-app` tracks the app theme. */
  terminalAppearance: TerminalAppearance;
  /** Owns the pane's deferred cursor-show timer; disposed with the pane. */
  cursorSettling: TerminalCursorSettlingController;
}

/**
 * xterm palettes mirror the CSS surface tokens: the terminal background is
 * always the theme's --paper so panes stay flush with their card.
 */
const terminalThemes: Record<AppTheme, ITheme> = {
  light: {
    background: '#f7f8f9',
    foreground: '#252b30',
    cursor: '#2a9a62',
    cursorAccent: '#f7f8f9',
    selectionBackground: '#79c9e84d',
    black: '#202321',
    brightBlack: '#7f827d',
    green: '#267a57',
    brightGreen: '#35976f',
    cyan: '#2195bd',
    brightCyan: '#42b6d7',
    blue: '#3e7fb2',
    brightBlue: '#61a4cf',
    red: '#b54c57',
    brightRed: '#d36a74',
    yellow: '#a96a22',
    brightYellow: '#ca8737',
    magenta: '#7b5fa6',
    brightMagenta: '#987bc0',
    white: '#d6d6d0',
    brightWhite: '#ffffff'
  },
  dark: {
    background: '#2e2e2e',
    foreground: '#dcdcdc',
    cursor: '#45b87f',
    cursorAccent: '#2e2e2e',
    selectionBackground: '#5cc4ea4d',
    black: '#1f1f1f',
    brightBlack: '#6f6f6f',
    green: '#4cb585',
    brightGreen: '#66c99c',
    cyan: '#4fb3d3',
    brightCyan: '#71c8e2',
    blue: '#6fa8d6',
    brightBlue: '#8cc0e4',
    red: '#d9707a',
    brightRed: '#e58a93',
    yellow: '#d29a45',
    brightYellow: '#e0b268',
    magenta: '#a98fd0',
    brightMagenta: '#bfa6de',
    white: '#cacaca',
    brightWhite: '#f2f2f2'
  }
};

/**
 * Application chrome and terminal presentation are separate decisions. The
 * pearl-white prototype ships one shell, while Sessions retain both concrete
 * pane palettes for Agent compatibility and explicit user control.
 */
export const AVAILABLE_TERMINAL_PALETTES: readonly AppTheme[] = [
  'light',
  'dark'
];

/**
 * Emulator-side legibility floor, WCAG AA. An Agent that hardcodes one half of
 * a colour pair strands the other half on the terminal default: measured on
 * Codex v0.146.0, composer glyphs carry no foreground SGR while the band is a
 * hardcoded `48;2;41;41;41`, so on the light palette the pane's own `#252b30`
 * default lands at 1.02:1 against `#292929` — typed input is invisible.
 *
 * xterm resolves this per cell at render time (`ensureContrastRatio` over the
 * cell's actual resolved background, truecolor included) and only touches
 * pairs that already fail the floor. The buffer keeps the attributes the
 * application wrote; nothing inspects, parses, or rewrites PTY bytes, and no
 * palette is inferred from Agent type. It does mean a rendered foreground may
 * differ from the requested one — a deliberate, documented concession, see
 * docs/implementation/fullscreen-glass-shell-handoff.md.
 */
export const TERMINAL_MINIMUM_CONTRAST_RATIO = 4.5;

/** Exported so palette regressions are asserted against the shipped values. */
export const TERMINAL_PALETTES: Readonly<Record<AppTheme, ITheme>> =
  terminalThemes;

/**
 * Resolves the concrete xterm palette for one pane. Shell theme selection does
 * not remove a concrete pane palette; the optional `available` list exists for
 * focused tests and future palette packaging.
 */
export function resolvePanePalette(
  theme: AppTheme,
  appearance: TerminalAppearance,
  available: readonly AppTheme[] = AVAILABLE_TERMINAL_PALETTES
): AppTheme {
  return clampToAvailableTheme(
    appearance === 'follow-app' ? theme : appearance,
    available
  );
}

/** One xterm + lifecycle state per Session so multiple Runs can stay alive. */
export class SessionPaneRegistry {
  readonly #panes = new Map<string, SessionPane>();
  readonly #runToSession = new Map<string, string>();
  readonly #earlyExits = new Map<
    string,
    { sessionId: string; exitCode: number }
  >();
  readonly #confirmedStops = new Map<string, string>();
  readonly #appearances = new Map<string, TerminalAppearance>();
  #theme: AppTheme = clampToAvailableTheme(
    'light',
    AVAILABLE_TERMINAL_PALETTES
  );

  ensure(sessionId: string): SessionPane {
    const existing = this.#panes.get(sessionId);
    if (existing !== undefined) {
      return existing;
    }

    const appearance =
      this.#appearances.get(sessionId) ?? DEFAULT_TERMINAL_APPEARANCE;
    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      // An unfocused pane owns no cursor. ConPTY parks a visible cursor at the
      // cell it wrote last during an application repaint, and xterm's default
      // `outline` paints that park as a hollow block in an unfocused pane.
      cursorInactiveStyle: 'none',
      fontFamily:
        '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, monospace',
      fontSize: 15,
      lineHeight: 1.28,
      minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST_RATIO,
      scrollback: 10_000,
      theme: {
        ...terminalThemes[resolvePanePalette(this.#theme, appearance)]
      }
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    const wheelDiagnosticSink =
      createTerminalWheelDiagnosticSink(sessionId);
    attachTerminalTuiWheelHandler(terminal, {
      onDiagnostic: wheelDiagnosticSink
    });
    const cursorSettling = attachTerminalCursorSettling(terminal, {
      onDiagnostic: createTerminalCursorDiagnosticSink(sessionId)
    });

    const pane: SessionPane = {
      sessionId,
      terminal,
      fitAddon,
      status: 'idle',
      run: null,
      error: null,
      exitCode: null,
      lastDimensions: '',
      opened: false,
      inputBound: false,
      terminalAppearance: appearance,
      cursorSettling
    };
    this.#panes.set(sessionId, pane);
    return pane;
  }

  get(sessionId: string): SessionPane | undefined {
    return this.#panes.get(sessionId);
  }

  /** Hot-switches every open xterm and the palette future panes inherit. */
  setTheme(theme: AppTheme): void {
    this.#theme = theme;
    for (const pane of this.#panes.values()) {
      this.#applyPalette(pane);
    }
  }

  /**
   * Pins this Session's pane palette. Applied to the live xterm immediately so
   * an agent that hardcodes its own colours stops fighting the app theme
   * without interrupting its Run.
   */
  setTerminalAppearance(
    sessionId: string,
    appearance: TerminalAppearance
  ): void {
    this.#appearances.set(sessionId, appearance);
    const pane = this.#panes.get(sessionId);
    if (pane === undefined) {
      // Hydration runs for every Session in the Workspace; a pane that has not
      // been mounted yet must not be forced into existence just to be styled.
      return;
    }
    pane.terminalAppearance = appearance;
    this.#applyPalette(pane);
  }

  #applyPalette(pane: SessionPane): void {
    const palette =
      terminalThemes[
        resolvePanePalette(this.#theme, pane.terminalAppearance)
      ];
    pane.terminal.options.theme = { ...palette };
    this.#syncViewportChrome(pane, palette.background);
  }

  /**
   * xterm's bundled CSS hardcodes `.xterm-viewport { background: #000 }` and
   * theme updates never reach it, while v6 themes only the
   * `.xterm-scrollable-element` inside it. The viewport is a few pixels
   * taller than the grid, so that slack paints a black strip below the
   * terminal — visible on any pane whose palette is not near-black. Keep the
   * scroll gutter on the pane's own palette background.
   */
  #syncViewportChrome(pane: SessionPane, background: string | undefined): void {
    if (background === undefined) {
      return;
    }
    const viewport = pane.terminal.element?.querySelector('.xterm-viewport');
    if (viewport instanceof HTMLElement) {
      viewport.style.backgroundColor = background;
    }
  }

  /**
   * Mount or re-parent the xterm instance onto `host`.
   * Layout tree recycles DOM nodes on split/close; xterm may only `open()` once,
   * so subsequent hosts receive the existing terminal element via re-parenting.
   */
  openIfNeeded(sessionId: string, host: HTMLElement): SessionPane {
    const pane = this.ensure(sessionId);
    this.#evictForeignTerminals(sessionId, host);
    if (!pane.opened) {
      pane.terminal.open(host);
      pane.opened = true;
      // The viewport element exists only after open(); restyle its gutter.
      this.#applyPalette(pane);
      return pane;
    }

    const element = pane.terminal.element;
    if (element === null || element === undefined) {
      throw new Error(
        `Session ${sessionId} terminal is marked open but has no element to reattach`
      );
    }
    if (element.parentElement !== host) {
      host.appendChild(element);
    }
    return pane;
  }

  #evictForeignTerminals(
    sessionId: string,
    host: HTMLElement
  ): void {
    for (const [candidateSessionId, candidatePane] of this.#panes) {
      if (
        candidateSessionId === sessionId ||
        !candidatePane.opened
      ) {
        continue;
      }
      const candidateElement = candidatePane.terminal.element;
      if (candidateElement === null || candidateElement === undefined) {
        throw new Error(
          `Session ${candidateSessionId} terminal is marked open but has no element`
        );
      }
      if (candidateElement.parentElement === host) {
        host.removeChild(candidateElement);
      }
    }
  }

  fit(sessionId: string): { cols: number; rows: number } | null {
    const pane = this.#panes.get(sessionId);
    if (pane === undefined || !pane.opened) {
      return null;
    }
    pane.fitAddon.fit();
    return { cols: pane.terminal.cols, rows: pane.terminal.rows };
  }

  /**
   * Fits this pane to its host and reports the resize that still has to reach
   * Main, or null when there is nothing to deliver.
   *
   * `lastDimensions` records the geometry Main was told about for the current
   * Run, so it may only advance when a resize is actually deliverable. Fitting
   * resizes the xterm grid immediately; recording a geometry the PTY was never
   * given would make every later fit dedupe against a size Main never saw, and
   * a TUI that repaints differentially (verified: Codex v0.145.0 paints with
   * absolute CUP plus erase-in-line and never clears except on resize) would
   * keep painting to the stale row count until an unrelated size change
   * happened to break the tie.
   */
  fitForDelivery(
    sessionId: string
  ): { runId: string; cols: number; rows: number } | null {
    const dims = this.fit(sessionId);
    if (dims === null) {
      return null;
    }
    const pane = this.#panes.get(sessionId);
    if (pane === undefined) {
      return null;
    }
    if (pane.status !== 'running' || pane.run === null) {
      // No Run to deliver to, so nothing may stay recorded as delivered.
      pane.lastDimensions = '';
      return null;
    }
    const dimensions = `${dims.cols}x${dims.rows}`;
    if (dimensions === pane.lastDimensions) {
      return null;
    }
    pane.lastDimensions = dimensions;
    return { runId: pane.run.runId, cols: dims.cols, rows: dims.rows };
  }

  /** Drops the delivered-geometry record after a resize failed to reach Main. */
  forgetDeliveredDimensions(sessionId: string): void {
    const pane = this.#panes.get(sessionId);
    if (pane !== undefined) {
      pane.lastDimensions = '';
    }
  }

  markStarting(sessionId: string): void {
    const pane = this.ensure(sessionId);
    if (
      pane.status === 'starting' ||
      pane.status === 'running' ||
      pane.status === 'stopping' ||
      pane.run !== null
    ) {
      throw new Error(
        `Cannot start Session ${sessionId} while pane status is ${pane.status}`
      );
    }
    pane.status = 'starting';
    pane.error = null;
    pane.exitCode = null;
  }

  markRunning(sessionId: string, run: TerminalRun): boolean {
    const pane = this.ensure(sessionId);
    const earlyExit = this.#earlyExits.get(run.runId);
    if (earlyExit !== undefined) {
      this.#earlyExits.delete(run.runId);
      if (earlyExit.sessionId !== sessionId) {
        throw new Error(
          `Run ${run.runId} exited for Session ${earlyExit.sessionId}, not ${sessionId}`
        );
      }
      pane.status = 'exited';
      pane.run = null;
      pane.exitCode = earlyExit.exitCode;
      return false;
    }
    if (pane.status !== 'starting' || pane.run !== null) {
      throw new Error(
        `Cannot mark Session ${sessionId} running while pane status is ${pane.status}`
      );
    }
    pane.status = 'running';
    pane.run = run;
    pane.error = null;
    this.#bindRun(sessionId, run.runId);
    return true;
  }

  hydrateActive(
    sessionId: string,
    run: TerminalRun,
    status: 'running' | 'stopping'
  ): void {
    const pane = this.ensure(sessionId);
    // Idempotent re-hydration for the same live Run (bootstrap/switch may
    // overlay catalog liveRuns and active Session summaries).
    if (
      pane.run?.runId === run.runId &&
      (pane.status === 'running' || pane.status === 'stopping')
    ) {
      pane.status = status;
      pane.run = run;
      pane.error = null;
      return;
    }
    if (pane.status !== 'idle' || pane.run !== null) {
      throw new Error(
        `Cannot hydrate Session ${sessionId} while pane status is ${pane.status}`
      );
    }
    pane.status = status;
    pane.run = run;
    pane.error = null;
    pane.exitCode = null;
    this.#bindRun(sessionId, run.runId);
  }

  markStopping(sessionId: string): void {
    const pane = this.ensure(sessionId);
    if (pane.status !== 'running' || pane.run === null) {
      throw new Error(
        `Cannot stop Session ${sessionId} while pane status is ${pane.status}`
      );
    }
    pane.status = 'stopping';
  }

  confirmStopped(sessionId: string, runId: string): void {
    const pane = this.ensure(sessionId);
    if (pane.status === 'exited' && pane.run === null) {
      return;
    }
    if (
      pane.status !== 'stopping' ||
      pane.run?.runId !== runId
    ) {
      throw new Error(
        `Cannot confirm Run ${runId} stopped for Session ${sessionId} while pane status is ${pane.status}`
      );
    }
    this.#unbindRun(runId);
    pane.status = 'exited';
    pane.run = null;
    this.#confirmedStops.set(runId, sessionId);
  }

  reportOperationFailure(
    sessionId: string,
    error: TerminalCommandError
  ): void {
    const pane = this.ensure(sessionId);
    pane.error = error;
    if (pane.run !== null) {
      if (pane.status === 'stopping') {
        pane.status = 'running';
      } else if (pane.status !== 'running') {
        throw new Error(
          `Session ${sessionId} has Run ${pane.run.runId} while pane status is ${pane.status}`
        );
      }
      return;
    }
    if (
      pane.status !== 'exited' &&
      pane.status !== 'starting'
    ) {
      pane.status = 'failed';
    }
  }

  reportStartFailure(
    sessionId: string,
    error: TerminalCommandError
  ): void {
    const pane = this.ensure(sessionId);
    if (pane.status === 'starting' && pane.run === null) {
      pane.status = 'failed';
      pane.error = error;
      return;
    }
    this.reportOperationFailure(sessionId, error);
  }

  resetIdle(sessionId: string): void {
    const pane = this.ensure(sessionId);
    if (
      pane.status === 'running' ||
      pane.status === 'starting' ||
      pane.status === 'stopping'
    ) {
      throw new Error(
        `Cannot reset Session ${sessionId} while pane status is ${pane.status}`
      );
    }
    if (pane.run !== null) {
      this.#unbindRun(pane.run.runId);
    }
    pane.status = 'idle';
    pane.run = null;
    pane.error = null;
    pane.exitCode = null;
    pane.terminal.reset();
  }

  writeOutput(
    sessionId: string,
    runId: string,
    data: string
  ): void {
    const pane = this.#requirePane(sessionId);
    const mappedSessionId = this.#runToSession.get(runId);
    if (
      mappedSessionId !== undefined &&
      mappedSessionId !== sessionId
    ) {
      throw new Error(
        `Run ${runId} output was correlated to Session ${sessionId}, but it is bound to ${mappedSessionId}`
      );
    }
    if (pane.run !== null && pane.run.runId !== runId) {
      throw new Error(
        `Session ${sessionId} received output for stale Run ${runId}; active Run is ${pane.run.runId}`
      );
    }
    const confirmedStop =
      this.#confirmedStops.get(runId) === sessionId;
    if (
      pane.run === null &&
      pane.status !== 'starting' &&
      !confirmedStop
    ) {
      throw new Error(
        `Session ${sessionId} received output for Run ${runId} while pane status is ${pane.status}`
      );
    }
    if (!confirmedStop) {
      this.#bindRun(sessionId, runId);
    }
    pane.terminal.write(data);
  }

  handleExit(
    sessionId: string,
    runId: string,
    exitCode: number
  ): void {
    const pane = this.#requirePane(sessionId);
    const mappedSessionId = this.#runToSession.get(runId);
    if (
      mappedSessionId !== undefined &&
      mappedSessionId !== sessionId
    ) {
      throw new Error(
        `Run ${runId} exit was correlated to Session ${sessionId}, but it is bound to ${mappedSessionId}`
      );
    }
    const confirmedSessionId = this.#confirmedStops.get(runId);
    if (confirmedSessionId !== undefined) {
      this.#confirmedStops.delete(runId);
      if (confirmedSessionId !== sessionId) {
        throw new Error(
          `Run ${runId} stop was confirmed for Session ${confirmedSessionId}, not ${sessionId}`
        );
      }
      pane.exitCode = exitCode;
      pane.status = 'exited';
      pane.run = null;
      return;
    }
    this.#unbindRun(runId);
    if (pane.run?.runId === runId) {
      pane.run = null;
      pane.exitCode = exitCode;
      pane.status = 'exited';
      this.#confirmedStops.delete(runId);
      return;
    }
    if (pane.run === null && pane.status === 'starting') {
      this.#earlyExits.set(runId, { sessionId, exitCode });
      pane.exitCode = exitCode;
      pane.status = 'exited';
    }
  }

  dispose(sessionId: string): void {
    const pane = this.#panes.get(sessionId);
    if (pane === undefined) {
      return;
    }
    if (pane.run !== null) {
      this.#unbindRun(pane.run.runId);
    }
    for (const [runId, earlyExit] of this.#earlyExits) {
      if (earlyExit.sessionId === sessionId) {
        this.#earlyExits.delete(runId);
      }
    }
    for (const [runId, mappedSessionId] of this.#runToSession) {
      if (mappedSessionId === sessionId) {
        this.#runToSession.delete(runId);
      }
    }
    for (const [runId, confirmedSessionId] of this.#confirmedStops) {
      if (confirmedSessionId === sessionId) {
        this.#confirmedStops.delete(runId);
      }
    }
    // Cancel any deferred cursor-show before the terminal goes away, so no
    // settle timer can write into a disposed pane.
    pane.cursorSettling.dispose();
    pane.terminal.dispose();
    this.#panes.delete(sessionId);
  }

  disposeAll(): void {
    for (const sessionId of [...this.#panes.keys()]) {
      this.dispose(sessionId);
    }
  }

  snapshot(
    sessionId: string
  ): Pick<
    SessionPane,
    'status' | 'run' | 'error' | 'exitCode'
  > | null {
    const pane = this.#panes.get(sessionId);
    if (pane === undefined) {
      return null;
    }
    return {
      status: pane.status,
      run: pane.run,
      error: pane.error,
      exitCode: pane.exitCode
    };
  }

  isRunning(sessionId: string): boolean {
    return this.#panes.get(sessionId)?.status === 'running';
  }

  isBusy(sessionId: string): boolean {
    const status = this.#panes.get(sessionId)?.status;
    return status === 'starting' || status === 'stopping';
  }

  #bindRun(sessionId: string, runId: string): void {
    const existingSessionId = this.#runToSession.get(runId);
    if (
      existingSessionId !== undefined &&
      existingSessionId !== sessionId
    ) {
      throw new Error(
        `Run ${runId} is already bound to Session ${existingSessionId}`
      );
    }
    this.#runToSession.set(runId, sessionId);
  }

  #unbindRun(runId: string): void {
    this.#runToSession.delete(runId);
  }

  #requirePane(sessionId: string): SessionPane {
    const pane = this.#panes.get(sessionId);
    if (pane === undefined) {
      throw new Error(`Unknown Session pane: ${sessionId}`);
    }
    return pane;
  }
}

/**
 * Cursor-show deferrals happen once per application redraw, so raw logging
 * would drown the console during an animating TUI. One sampled line per second
 * keeps the settle interval, the deferral rate, and the honoured/cancelled
 * split reconstructable without touching PTY content.
 */
function createTerminalCursorDiagnosticSink(
  sessionId: string
): (diagnostic: TerminalCursorDiagnostic) => void {
  const sampleIntervalMs = 1_000;
  let lastLoggedAt = Number.NEGATIVE_INFINITY;
  let deferred = 0;
  let settled = 0;
  let cancelled = 0;

  return (diagnostic) => {
    if (diagnostic.event === 'terminal.cursor_show.deferred') {
      deferred += 1;
    } else if (diagnostic.event === 'terminal.cursor_show.settled') {
      settled += 1;
    } else {
      cancelled += 1;
    }

    const now = performance.now();
    if (now - lastLoggedAt < sampleIntervalMs) {
      return;
    }

    console.info(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'renderer-terminal',
        event: diagnostic.event,
        sessionId,
        context: {
          settleMs: diagnostic.settleMs,
          pendingMs: Math.round(diagnostic.pendingMs),
          sampledDeferred: deferred,
          sampledSettled: settled,
          sampledCancelled: cancelled
        }
      })
    );
    lastLoggedAt = now;
    deferred = 0;
    settled = 0;
    cancelled = 0;
  };
}

function createTerminalWheelDiagnosticSink(
  sessionId: string
): (diagnostic: TerminalWheelDiagnostic) => void {
  const sampleIntervalMs = 1_000;
  let lastLoggedAt = Number.NEGATIVE_INFINITY;
  let sampledEvents = 0;
  let sampledReports = 0;

  return (diagnostic) => {
    sampledEvents += 1;
    sampledReports += Math.abs(diagnostic.reportCount);
    const now = performance.now();
    if (
      diagnostic.event !== 'terminal.tui_wheel.cancelled' &&
      now - lastLoggedAt < sampleIntervalMs
    ) {
      return;
    }

    console.info(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        component: 'renderer-terminal',
        event: diagnostic.event,
        sessionId,
        context: {
          mouseTrackingMode: diagnostic.mouseTrackingMode,
          reportCount: diagnostic.reportCount,
          sampledEvents,
          sampledReports,
          deltaMode: diagnostic.deltaMode,
          bufferType: diagnostic.bufferType,
          viewportY: diagnostic.viewportY,
          baseY: diagnostic.baseY
        }
      })
    );
    lastLoggedAt = now;
    sampledEvents = 0;
    sampledReports = 0;
  };
}
