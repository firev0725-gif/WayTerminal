import path from 'node:path';

import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type Event
} from 'electron';

import { registerTerminalIpcHandlers } from './ipc/terminal-ipc';
import { registerWorkspaceSessionIpcHandlers } from './ipc/workspace-session-ipc';
import { ShutdownCoordinator } from './lifecycle/shutdown-coordinator';
import {
  consoleStructuredLogSink,
  serializeError
} from './observability/structured-logger';
import { DatabaseError } from './persistence/database';
import {
  PersistenceError,
  PersistenceGateway
} from './persistence/persistence-gateway';
import { PtyManager } from './pty/pty-manager';
import { RunOwnershipRegistry } from './runtime/run-ownership';
import { SessionRuntime } from './runtime/session-runtime';
import { createMainWindow } from './window/create-main-window';

const ptyManager = new PtyManager();
const ownership = new RunOwnershipRegistry();
let mainWindow: BrowserWindow | null = null;
let persistence: PersistenceGateway | null = null;
let sessionRuntime: SessionRuntime | null = null;
let unregisterTerminalIpc: (() => void) | null = null;
let unregisterWorkspaceSessionIpc: (() => void) | null = null;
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
  try {
    persistence = new PersistenceGateway({
      databasePath: path.join(app.getPath('userData'), 'wayterminal.sqlite'),
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: path.basename(process.cwd()) || 'Workspace'
    });
    const snapshot = persistence.initialize();
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'app-lifecycle',
      event: 'app.persistence.initialized',
      runId: undefined,
      durationMs: undefined,
      context: {
        workspaceId: snapshot.workspace.id,
        sessionCount: snapshot.sessions.length,
        interruptedRunCount: snapshot.interruptedRunCount
      },
      error: undefined
    });
  } catch (cause) {
    reportPersistenceStartupFailure(cause);
    app.quit();
    return;
  }

  sessionRuntime = new SessionRuntime(
    persistence,
    ptyManager,
    ownership
  );

  unregisterTerminalIpc = registerTerminalIpcHandlers({
    ipcMain,
    ptyManager,
    workingDirectory: process.cwd(),
    ownership
  });
  unregisterWorkspaceSessionIpc = registerWorkspaceSessionIpcHandlers({
    ipcMain,
    persistence,
    sessionRuntime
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
  unregisterWorkspaceSessionIpc?.();
  unregisterWorkspaceSessionIpc = null;
  try {
    persistence?.close();
  } catch (cause) {
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.database.close.failed',
      runId: undefined,
      durationMs: undefined,
      context: {},
      error: serializeError(cause)
    });
  }
  persistence = null;
  sessionRuntime = null;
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
    message: 'A terminal process is still running.',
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
  if (sessionRuntime === null) {
    throw new Error(
      `Cannot shut down ${ptyManager.activeRunCount} PTY run(s): SessionRuntime is unavailable`
    );
  }
  await sessionRuntime.shutdownAll(reason);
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

function reportPersistenceStartupFailure(cause: unknown): void {
  const error =
    cause instanceof DatabaseError || cause instanceof PersistenceError
      ? cause
      : new Error(
          `Failed to initialize persistence: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
        );
  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'app-lifecycle',
    event: 'app.persistence.startup.failed',
    runId: undefined,
    durationMs: undefined,
    context: {
      code:
        cause instanceof DatabaseError || cause instanceof PersistenceError
          ? cause.code
          : 'DATABASE_OPEN_FAILED'
    },
    error: serializeError(error)
  });
  dialog.showErrorBox(
    'WayTerminal could not initialize persistence',
    `${error.message}\n\nThe application will exit. The database file was not wiped or rebuilt.`
  );
}
