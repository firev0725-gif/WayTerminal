import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';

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
}

const terminalTheme = {
  background: '#fbfbf8',
  foreground: '#303330',
  cursor: '#267a57',
  cursorAccent: '#fbfbf8',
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
} as const;

/** One xterm + lifecycle state per Session so multiple Runs can stay alive. */
export class SessionPaneRegistry {
  readonly #panes = new Map<string, SessionPane>();
  readonly #runToSession = new Map<string, string>();

  ensure(sessionId: string): SessionPane {
    const existing = this.#panes.get(sessionId);
    if (existing !== undefined) {
      return existing;
    }

    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily:
        '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, monospace',
      fontSize: 14,
      lineHeight: 1.28,
      scrollback: 10_000,
      theme: { ...terminalTheme }
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);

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
      inputBound: false
    };
    this.#panes.set(sessionId, pane);
    return pane;
  }

  get(sessionId: string): SessionPane | undefined {
    return this.#panes.get(sessionId);
  }

  getByRunId(runId: string): SessionPane | undefined {
    const sessionId = this.#runToSession.get(runId);
    if (sessionId === undefined) {
      return undefined;
    }
    return this.#panes.get(sessionId);
  }

  bindRun(sessionId: string, runId: string): void {
    this.#runToSession.set(runId, sessionId);
  }

  unbindRun(runId: string): void {
    this.#runToSession.delete(runId);
  }

  openIfNeeded(sessionId: string, host: HTMLElement): SessionPane {
    const pane = this.ensure(sessionId);
    if (!pane.opened) {
      pane.terminal.open(host);
      pane.opened = true;
    }
    return pane;
  }

  fit(sessionId: string): { cols: number; rows: number } | null {
    const pane = this.#panes.get(sessionId);
    if (pane === undefined || !pane.opened) {
      return null;
    }
    pane.fitAddon.fit();
    return { cols: pane.terminal.cols, rows: pane.terminal.rows };
  }

  setStatus(sessionId: string, status: PaneStatus): void {
    const pane = this.ensure(sessionId);
    pane.status = status;
  }

  setRun(sessionId: string, run: TerminalRun | null): void {
    const pane = this.ensure(sessionId);
    pane.run = run;
    if (run !== null) {
      this.bindRun(sessionId, run.runId);
    }
  }

  setError(
    sessionId: string,
    error: TerminalCommandError | null
  ): void {
    const pane = this.ensure(sessionId);
    pane.error = error;
  }

  setExitCode(sessionId: string, exitCode: number | null): void {
    const pane = this.ensure(sessionId);
    pane.exitCode = exitCode;
  }

  markStarting(sessionId: string): void {
    const pane = this.ensure(sessionId);
    pane.status = 'starting';
    pane.error = null;
    pane.exitCode = null;
  }

  markRunning(sessionId: string, run: TerminalRun): void {
    const pane = this.ensure(sessionId);
    pane.status = 'running';
    pane.run = run;
    pane.error = null;
    this.bindRun(sessionId, run.runId);
  }

  markStopping(sessionId: string): void {
    const pane = this.ensure(sessionId);
    pane.status = 'stopping';
  }

  markExited(sessionId: string, exitCode: number | null): void {
    const pane = this.ensure(sessionId);
    if (pane.run !== null) {
      this.unbindRun(pane.run.runId);
    }
    pane.status = 'exited';
    pane.run = null;
    pane.exitCode = exitCode;
  }

  markFailed(sessionId: string, error: TerminalCommandError): void {
    const pane = this.ensure(sessionId);
    if (pane.run !== null) {
      this.unbindRun(pane.run.runId);
    }
    pane.status = 'failed';
    pane.run = null;
    pane.error = error;
  }

  resetIdle(sessionId: string): void {
    const pane = this.ensure(sessionId);
    if (
      pane.status === 'running' ||
      pane.status === 'starting' ||
      pane.status === 'stopping'
    ) {
      return;
    }
    if (pane.run !== null) {
      this.unbindRun(pane.run.runId);
    }
    pane.status = 'idle';
    pane.run = null;
    pane.error = null;
    pane.exitCode = null;
    pane.terminal.reset();
  }

  writeOutput(runId: string, data: string): void {
    const pane = this.getByRunId(runId);
    pane?.terminal.write(data);
  }

  handleExit(runId: string, exitCode: number): void {
    const pane = this.getByRunId(runId);
    if (pane === undefined) {
      return;
    }
    this.unbindRun(runId);
    if (pane.run?.runId === runId || pane.status === 'stopping') {
      pane.run = null;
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
      this.unbindRun(pane.run.runId);
    }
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
}
