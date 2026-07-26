import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type Event
} from 'electron';

import { registerTerminalIpcHandlers } from './ipc/terminal-ipc';
import { registerUiIpcHandlers } from './ipc/ui-ipc';
import { registerWorkspaceSessionIpcHandlers } from './ipc/workspace-session-ipc';
import {
  configureApplicationProfile,
  type ApplicationProfile,
  WAYTERMINAL_APP_ID
} from './lifecycle/application-profile';
import { reportPersistenceStartupFailure } from './lifecycle/persistence-startup-failure';
import { ShutdownCoordinator } from './lifecycle/shutdown-coordinator';
import {
  consoleStructuredLogSink,
  serializeError
} from './observability/structured-logger';
import { PersistenceGateway } from './persistence/persistence-gateway';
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
let unregisterUiIpc: (() => void) | null = null;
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

startApplication();

function startApplication(): void {
  let applicationProfile: ApplicationProfile;
  try {
    applicationProfile = configureApplicationProfile(app);
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'app-lifecycle',
      event: 'app.profile.configured',
      runId: undefined,
      durationMs: undefined,
      context: {
        runtime: applicationProfile.runtime,
        dataProfile: applicationProfile.dataProfile,
        userDataPath: applicationProfile.userDataPath,
        sessionDataPath: applicationProfile.sessionDataPath,
        logsPath: applicationProfile.logsPath,
        databasePath: applicationProfile.databasePath
      },
      error: undefined
    });
  } catch (cause) {
    const error = serializeError(cause);
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.profile.configuration_failed',
      runId: undefined,
      durationMs: undefined,
      context: {},
      error
    });
    dialog.showErrorBox(
      'WayTerminal could not configure its data profile',
      error.message
    );
    app.quit();
    return;
  }

  const hasSingleInstanceLock = app.requestSingleInstanceLock({
    dataProfile: applicationProfile.dataProfile,
    userDataPath: applicationProfile.userDataPath
  });
  if (!hasSingleInstanceLock) {
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'app-lifecycle',
      event: 'app.single_instance.lock_denied',
      runId: undefined,
      durationMs: undefined,
      context: {
        dataProfile: applicationProfile.dataProfile,
        userDataPath: applicationProfile.userDataPath
      },
      error: undefined
    });
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'app-lifecycle',
      event: 'app.single_instance.second_instance_received',
      runId: undefined,
      durationMs: undefined,
      context: {
        dataProfile: applicationProfile.dataProfile,
        windowAvailable:
          mainWindow !== null && !mainWindow.isDestroyed()
      },
      error: undefined
    });
    focusMainWindow();
  });

  installApplicationLifecycle(applicationProfile);
}

function installApplicationLifecycle(
  applicationProfile: ApplicationProfile
): void {
  void app.whenReady().then(() => {
    app.setAppUserModelId(WAYTERMINAL_APP_ID);
    try {
      persistence = new PersistenceGateway({
        databasePath: applicationProfile.databasePath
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
          workspaceCount: snapshot.workspaces.length,
          activeWorkspaceId:
            snapshot.activeWorkspace?.workspace.id ?? null,
          sessionCount:
            snapshot.activeWorkspace?.sessions.length ?? 0,
          interruptedRunCount: snapshot.interruptedRunCount
        },
        error: undefined
      });
    } catch (cause) {
      reportPersistenceStartupFailure(cause, dialog);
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
    unregisterWorkspaceSessionIpc =
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime,
        directoryPicker: {
          async pickDirectory() {
            const options = {
              properties: ['openDirectory' as const],
              title: 'Select Workspace Root'
            };
            const result =
              mainWindow === null
                ? await dialog.showOpenDialog(options)
                : await dialog.showOpenDialog(
                    mainWindow,
                    options
                  );
            if (
              result.canceled ||
              result.filePaths[0] === undefined
            ) {
              return null;
            }
            return result.filePaths[0];
          }
        }
      });
    unregisterUiIpc = registerUiIpcHandlers({
      ipcMain,
      getWindow: () => mainWindow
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
    unregisterUiIpc?.();
    unregisterUiIpc = null;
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
}

function focusMainWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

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
