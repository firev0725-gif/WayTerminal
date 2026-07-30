import {
  app,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type Event
} from 'electron';

import { registerTerminalIpcHandlers } from './ipc/terminal-ipc';
import { registerAgentStatusIpcHandlers } from './ipc/agent-status-ipc';
import { registerGitWorkbenchIpcHandlers } from './ipc/git-workbench-ipc';
import { registerInteractionIpcHandlers } from './ipc/interaction-ipc';
import { registerPromptIpcHandlers } from './ipc/prompt-ipc';
import { registerUiIpcHandlers } from './ipc/ui-ipc';
import { registerWorkspaceFilesIpcHandlers } from './ipc/workspace-files-ipc';
import { registerWorkspaceSessionIpcHandlers } from './ipc/workspace-session-ipc';
import {
  SessionInteractionModel,
  SessionInteractionModelError
} from './interaction/session-interaction-model';
import { AgentStatusModel } from './agent-status/agent-status-model';
import { AgentLaunchCoordinator } from './agent-status/agent-launch-coordinator';
import { AdapterRegistry } from './adapters/adapter-registry';
import { createGitCommandRunner } from './git/git-command-runner';
import { GitWorkbenchService } from './git/git-workbench-service';
import {
  configureApplicationProfile,
  type ApplicationProfile,
  WAYTERMINAL_APP_ID
} from './lifecycle/application-profile';
import { terminateApplication } from './lifecycle/application-termination';
import { terminateFailedStartup } from './lifecycle/fatal-startup';
import { reportPersistenceStartupFailure } from './lifecycle/persistence-startup-failure';
import {
  ApplicationShutdownCoordinator,
  type ShutdownTrigger
} from './lifecycle/shutdown-coordinator';
import {
  consoleStructuredLogSink,
  serializeError
} from './observability/structured-logger';
import { PersistenceGateway } from './persistence/persistence-gateway';
import {
  PromptCoordinator,
  PromptCoordinatorError
} from './prompt/prompt-coordinator';
import { PtyManager } from './pty/pty-manager';
import { RunOwnershipRegistry } from './runtime/run-ownership';
import {
  SessionRuntime,
  SessionRuntimeError
} from './runtime/session-runtime';
import { createMainWindow } from './window/create-main-window';
import { WorkspaceFileService } from './workspace-files/workspace-file-service';

const ptyManager = new PtyManager();
const SHUTDOWN_GRACEFUL_DEADLINE_MS = 2_000;
const ownership = new RunOwnershipRegistry();
let mainWindow: BrowserWindow | null = null;
let persistence: PersistenceGateway | null = null;
let sessionRuntime: SessionRuntime | null = null;
let interactionModel: SessionInteractionModel | null = null;
let agentStatusModel: AgentStatusModel | null = null;
let promptCoordinator: PromptCoordinator | null = null;
let unregisterAgentStatusIpc: (() => void) | null = null;
let unregisterGitWorkbenchIpc: (() => void) | null = null;
let unregisterInteractionIpc: (() => void) | null = null;
let unregisterPromptIpc: (() => void) | null = null;
let unregisterTerminalIpc: (() => void) | null = null;
let unregisterUiIpc: (() => void) | null = null;
let unregisterWorkspaceFilesIpc: (() => void) | null = null;
let unregisterWorkspaceSessionIpc: (() => void) | null = null;
const shutdownCoordinator = new ApplicationShutdownCoordinator({
  getActiveRunCount: getShutdownRunCount,
  confirm: showShutdownConfirmation,
  closeRunStartGate: () => {
    if (sessionRuntime === null) {
      throw new Error(
        'Cannot close the Run-start gate: SessionRuntime is unavailable'
      );
    }
    sessionRuntime.closeRunStartGate();
  },
  shutdownAll: shutdownPtys,
  teardown: teardownApplication,
  terminate: () => {
    terminateApplication();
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
          interruptedRunCount: snapshot.interruptedRunCount,
          discardedSessionCount:
            snapshot.discardedSessionState.sessions,
          discardedRunCount: snapshot.discardedSessionState.runs,
          discardedLayoutCount:
            snapshot.discardedSessionState.layouts,
          discardedPromptDraftCount:
            snapshot.discardedSessionState.promptDrafts,
          discardedPromptHistoryCount:
            snapshot.discardedSessionState.promptHistoryEntries
        },
        error: undefined
      });
    } catch (cause) {
      reportPersistenceStartupFailure(cause, dialog);
      const failedPersistence = persistence;
      persistence = null;
      terminateFailedStartup({
        cleanup: () => {
          failedPersistence?.close();
        },
        terminate: terminateApplication
      });
      return;
    }

    interactionModel = new SessionInteractionModel(
      persistence,
      {
        isActiveRun(input) {
          if (sessionRuntime === null) {
            throw new Error(
              `Cannot verify Run ${input.runId}: SessionRuntime is unavailable`
            );
          }
          return sessionRuntime.isVerifiedActiveRun(input);
        }
      },
      consoleStructuredLogSink
    );
    const activeInteractionModel = interactionModel;
    // Registry → pipeline → model, behind the runtime's one Agent seam. WP6
    // registers no production Adapter, so every Session resolves to
    // unobserved and the launch path is untouched; the wiring exists so WP7
    // adds an Adapter rather than a code path.
    agentStatusModel = new AgentStatusModel(consoleStructuredLogSink);
    const agentLaunchCoordinator = new AgentLaunchCoordinator(
      new AdapterRegistry(consoleStructuredLogSink),
      agentStatusModel,
      consoleStructuredLogSink
    );
    sessionRuntime = new SessionRuntime(
      persistence,
      ptyManager,
      ownership,
      consoleStructuredLogSink,
      activeInteractionModel,
      agentLaunchCoordinator
    );
    promptCoordinator = new PromptCoordinator({
      persistence,
      targetVerifier: {
        assertWritableTarget(input) {
          try {
            activeInteractionModel.observe({
              type: 'prompt-target-check',
              senderId: input.senderId,
              sessionId: input.sessionId,
              runId: input.runId
            });
          } catch (cause) {
            if (cause instanceof SessionInteractionModelError) {
              throw new PromptCoordinatorError(
                cause.code,
                cause.message,
                { cause }
              );
            }
            throw cause;
          }
          const owner = ownership.getByRunId(input.runId);
          if (
            owner === undefined ||
            owner.sessionId !== input.sessionId
          ) {
            throw new PromptCoordinatorError(
              'STALE_RUN',
              `Run ${input.runId} is not owned by Session ${input.sessionId}`
            );
          }
          if (owner.sender.id !== input.senderId) {
            throw new PromptCoordinatorError(
              'SESSION_NOT_READABLE',
              `Renderer ${input.senderId} does not own Run ${input.runId}`
            );
          }
        }
      },
      terminalWriter: {
        write({ runId, data }) {
          ptyManager.write(runId, data);
        }
      }
    });

    unregisterTerminalIpc = registerTerminalIpcHandlers({
      ipcMain,
      ptyManager,
      workingDirectory: process.cwd(),
      ownership
    });
    unregisterAgentStatusIpc = registerAgentStatusIpcHandlers({
      ipcMain,
      persistence,
      model: agentStatusModel
    });
    unregisterInteractionIpc = registerInteractionIpcHandlers({
      ipcMain,
      interactionModel: activeInteractionModel
    });
    unregisterPromptIpc = registerPromptIpcHandlers({
      ipcMain,
      coordinator: promptCoordinator
    });
    unregisterWorkspaceSessionIpc =
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime,
        interactionModel: activeInteractionModel,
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
    unregisterWorkspaceFilesIpc =
      registerWorkspaceFilesIpcHandlers({
        ipcMain,
        service: new WorkspaceFileService({
          workspaceReader: persistence,
          opener: {
            async openPath(absolutePath) {
              return await shell.openPath(absolutePath);
            }
          }
        })
      });
    unregisterGitWorkbenchIpc =
      registerGitWorkbenchIpcHandlers({
        ipcMain,
        service: new GitWorkbenchService({
          workspaceReader: persistence,
          runner: createGitCommandRunner()
        })
      });
    unregisterUiIpc = registerUiIpcHandlers({
      ipcMain,
      getWindow: () => mainWindow
    });
    mainWindow = createMainWindow();
    installWindowCloseGuard(mainWindow);
    installInteractionWindowTracking(
      mainWindow,
      activeInteractionModel
    );
  });

  app.on('before-quit', (event) => {
    if (shutdownCoordinator.isComplete) {
      return;
    }

    event.preventDefault();
    void shutdownCoordinator.request('app-quit');
  });

  app.on('window-all-closed', () => {
    void shutdownCoordinator.request('window-all-closed');
  });

  app.on('will-quit', () => {
    if (
      shutdownCoordinator.isComplete ||
      (persistence === null &&
        unregisterAgentStatusIpc === null &&
        unregisterGitWorkbenchIpc === null &&
        unregisterInteractionIpc === null &&
        unregisterPromptIpc === null &&
        unregisterTerminalIpc === null &&
        unregisterUiIpc === null &&
        unregisterWorkspaceFilesIpc === null &&
        unregisterWorkspaceSessionIpc === null)
    ) {
      return;
    }
    const error = new Error(
      'Electron reached will-quit before coordinated application teardown completed'
    );
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.will_quit.invariant_failed',
      runId: undefined,
      durationMs: undefined,
      context: {
        shutdownState: shutdownCoordinator.state
      },
      error: serializeError(error)
    });
  });
}

async function teardownApplication(): Promise<void> {
  const startedAt = performance.now();
  let phase:
    | 'terminal-ipc-unregister'
    | 'agent-status-ipc-unregister'
    | 'git-workbench-ipc-unregister'
    | 'interaction-ipc-unregister'
    | 'prompt-ipc-unregister'
    | 'ui-ipc-unregister'
    | 'workspace-files-ipc-unregister'
    | 'workspace-ipc-unregister'
    | 'persistence-close'
    | 'runtime-release' = 'terminal-ipc-unregister';
  try {
    if (unregisterTerminalIpc !== null) {
      unregisterTerminalIpc();
      unregisterTerminalIpc = null;
    }
    phase = 'agent-status-ipc-unregister';
    if (unregisterAgentStatusIpc !== null) {
      unregisterAgentStatusIpc();
      unregisterAgentStatusIpc = null;
    }
    phase = 'git-workbench-ipc-unregister';
    if (unregisterGitWorkbenchIpc !== null) {
      unregisterGitWorkbenchIpc();
      unregisterGitWorkbenchIpc = null;
    }
    phase = 'interaction-ipc-unregister';
    if (unregisterInteractionIpc !== null) {
      unregisterInteractionIpc();
      unregisterInteractionIpc = null;
    }
    phase = 'prompt-ipc-unregister';
    if (unregisterPromptIpc !== null) {
      unregisterPromptIpc();
      unregisterPromptIpc = null;
    }
    phase = 'ui-ipc-unregister';
    if (unregisterUiIpc !== null) {
      unregisterUiIpc();
      unregisterUiIpc = null;
    }
    phase = 'workspace-files-ipc-unregister';
    if (unregisterWorkspaceFilesIpc !== null) {
      unregisterWorkspaceFilesIpc();
      unregisterWorkspaceFilesIpc = null;
    }
    phase = 'workspace-ipc-unregister';
    if (unregisterWorkspaceSessionIpc !== null) {
      unregisterWorkspaceSessionIpc();
      unregisterWorkspaceSessionIpc = null;
    }
    phase = 'persistence-close';
    if (persistence !== null) {
      persistence.close();
      persistence = null;
    }
    phase = 'runtime-release';
    sessionRuntime = null;
    interactionModel = null;
    agentStatusModel = null;
    promptCoordinator = null;
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'app-lifecycle',
      event: 'app.teardown.succeeded',
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {},
      error: undefined
    });
  } catch (cause) {
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.teardown.failed',
      runId: undefined,
      durationMs: performance.now() - startedAt,
      context: {
        phase
      },
      error: serializeError(cause)
    });
    throw cause;
  }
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
    if (shutdownCoordinator.isComplete) {
      return;
    }

    event.preventDefault();
    void shutdownCoordinator.request('window-close');
  });
}

function installInteractionWindowTracking(
  window: BrowserWindow,
  model: SessionInteractionModel
): void {
  const publishReadability = (): void => {
    model.observe({
      type: 'window-readability',
      visible: window.isVisible() && !window.isMinimized(),
      focused: window.isFocused()
    });
  };
  window.on('focus', publishReadability);
  window.on('blur', publishReadability);
  window.on('show', publishReadability);
  window.on('hide', publishReadability);
  window.on('minimize', publishReadability);
  window.on('restore', publishReadability);
  const disconnectRenderer = (): void => {
    model.disconnectRenderer(window.webContents.id);
  };
  window.webContents.on('did-start-loading', disconnectRenderer);
  window.webContents.on('render-process-gone', disconnectRenderer);
  window.on('closed', disconnectRenderer);
  publishReadability();
}

async function showShutdownConfirmation(): Promise<boolean> {
  const activeRunCount = getShutdownRunCount();
  const options = {
    type: 'warning' as const,
    title: 'Stop active terminals?',
    message: `${activeRunCount} terminal process${activeRunCount === 1 ? ' is' : 'es are'} still running.`,
    detail:
      'WayTerminal will stop every complete process tree before exiting.',
    buttons: ['Stop all and exit', 'Cancel'],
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

function getShutdownRunCount(): number {
  return (
    sessionRuntime?.shutdownRunCount ??
    ptyManager.activeRunCount
  );
}

async function shutdownPtys(
  trigger: ShutdownTrigger
): Promise<void> {
  const startedAt = performance.now();
  if (sessionRuntime === null) {
    throw new Error(
      `Cannot shut down ${ptyManager.activeRunCount} PTY run(s): SessionRuntime is unavailable`
    );
  }
  const report = await sessionRuntime.shutdownAll({
    reason: 'app-shutdown',
    gracefulDeadlineMs: SHUTDOWN_GRACEFUL_DEADLINE_MS
  });
  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'info',
    component: 'app-lifecycle',
    event: 'app.shutdown.succeeded',
    runId: undefined,
    durationMs: performance.now() - startedAt,
    context: {
      trigger,
      runCount: report.runs.length,
      gracefulRunCount: report.runs.filter(
        ({ outcome }) => outcome === 'graceful'
      ).length,
      forcedRunCount: report.runs.filter(
        ({ outcome }) => outcome === 'forced'
      ).length
    },
    error: undefined
  });
}

function reportShutdownFailure(
  reason: ShutdownTrigger,
  cause: unknown
): void {
  const error =
    cause instanceof Error
      ? cause
      : new Error(`Non-error shutdown failure: ${String(cause)}`);
  const processTreeFailures =
    cause instanceof SessionRuntimeError
      ? cause.processTreeFailures
      : [];
  const shutdownStageFailures =
    cause instanceof SessionRuntimeError
      ? cause.shutdownStageFailures
      : [];
  const failedRunIds = [
    ...new Set([
      ...processTreeFailures.map(({ runId }) => runId),
      ...shutdownStageFailures.map(({ runId }) => runId)
    ])
  ];
  consoleStructuredLogSink.write({
    timestamp: new Date().toISOString(),
    level: 'error',
    component: 'app-lifecycle',
    event: 'app.shutdown.failed',
    runId: undefined,
    durationMs: undefined,
    context: {
      reason,
      shutdownState: shutdownCoordinator.state,
      activeRunCount: ptyManager.activeRunCount,
      failedRunIds: failedRunIds.join(','),
      failedShutdownStages: shutdownStageFailures
        .map(
          ({ runId, rootPid, stage }) =>
            `${runId}:${rootPid}:${stage}`
        )
        .join(','),
      survivingPids: processTreeFailures
        .flatMap(({ survivingPids }) => survivingPids)
        .join(',')
    },
    error: serializeError(error)
  });
  void showShutdownFailureDialog(error);
}

async function showShutdownFailureDialog(
  error: Error
): Promise<void> {
  try {
    const options = {
      type: 'error' as const,
      title: 'WayTerminal could not shut down safely',
      message: error.message,
      detail:
        'The application will remain open. Retry shutdown after inspecting the failure, or keep it open.',
      buttons: ['Retry shutdown', 'Keep open'],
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
    if (
      result.response === 0 &&
      !shutdownCoordinator.isComplete
    ) {
      void shutdownCoordinator.request('retry');
    }
  } catch (cause) {
    consoleStructuredLogSink.write({
      timestamp: new Date().toISOString(),
      level: 'error',
      component: 'app-lifecycle',
      event: 'app.shutdown.failure_dialog.failed',
      runId: undefined,
      durationMs: undefined,
      context: {},
      error: serializeError(cause)
    });
  }
}
