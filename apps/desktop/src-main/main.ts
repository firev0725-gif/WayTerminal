import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type Event
} from 'electron';

import { registerTerminalIpcHandlers } from './ipc/terminal-ipc';
import { ShutdownCoordinator } from './lifecycle/shutdown-coordinator';
import {
  consoleStructuredLogSink,
  serializeError
} from './observability/structured-logger';
import { PtyManager } from './pty/pty-manager';
import { createMainWindow } from './window/create-main-window';

const ptyManager = new PtyManager();
let mainWindow: BrowserWindow | null = null;
let unregisterTerminalIpc: (() => void) | null = null;
const shutdownCoordinator = new ShutdownCoordinator({
  getActiveRunCount: () => ptyManager.activeRunCount,
  confirm: showShutdownConfirmation,
  shutdownAll: shutdownPtys,
  quit: () => {
    app.quit();
  },
  reportFailure: reportShutdownFailure
});

void app.whenReady().then(() => {
  unregisterTerminalIpc = registerTerminalIpcHandlers({
    ipcMain,
    ptyManager,
    workingDirectory: process.cwd()
  });
  mainWindow = createMainWindow();
  installWindowCloseGuard(mainWindow);
});

app.on('before-quit', (event) => {
  if (
    shutdownCoordinator.isComplete ||
    ptyManager.activeRunCount === 0
  ) {
    return;
  }

  event.preventDefault();
  void shutdownCoordinator.request('app-quit');
});

app.on('window-all-closed', () => {
  if (ptyManager.activeRunCount === 0) {
    app.quit();
    return;
  }

  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'warn',
    component: 'app-lifecycle',
    event: 'app.window_all_closed.with_active_runs',
    runId: undefined,
    durationMs: undefined,
    context: {
      activeRunCount: ptyManager.activeRunCount
    },
    error: undefined
  });
  void shutdownCoordinator.request('window-all-closed', true);
});

app.on('will-quit', () => {
  unregisterTerminalIpc?.();
  unregisterTerminalIpc = null;
});

function installWindowCloseGuard(window: BrowserWindow): void {
  window.on('close', (event: Event) => {
    if (
      shutdownCoordinator.isComplete ||
      ptyManager.activeRunCount === 0
    ) {
      return;
    }

    event.preventDefault();
    void shutdownCoordinator.request('window-close');
  });
}

async function showShutdownConfirmation(): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    title: 'Stop the active terminal?',
    message: 'A PowerShell process is still running.',
    detail:
      'WayTerminal will stop the complete process tree before exiting.',
    buttons: ['Stop and exit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  };
  const parent =
    mainWindow !== null && !mainWindow.isDestroyed()
      ? mainWindow
      : null;
  const result =
    parent === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(parent, options);

  return result.response === 0;
}

async function shutdownPtys(reason: string): Promise<void> {
  const startedAt = performance.now();
  await ptyManager.shutdownAll(reason);
  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'info',
    component: 'app-lifecycle',
    event: 'app.shutdown.succeeded',
    runId: undefined,
    durationMs: performance.now() - startedAt,
    context: {
      reason
    },
    error: undefined
  });
}

function reportShutdownFailure(
  reason: string,
  cause: unknown
): void {
  const error =
    cause instanceof Error
      ? cause
      : new Error(`Non-error shutdown failure: ${String(cause)}`);
  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'app-lifecycle',
    event: 'app.shutdown.failed',
    runId: undefined,
    durationMs: undefined,
    context: {
      reason,
      activeRunCount: ptyManager.activeRunCount
    },
    error: serializeError(error)
  });
  dialog.showErrorBox(
    'WayTerminal could not stop the terminal',
    `${error.message}\n\nThe application will remain open so the process can be inspected.`
  );
}
