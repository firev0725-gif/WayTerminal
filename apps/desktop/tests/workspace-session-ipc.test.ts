import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  layoutChannels,
  layoutRendererInvariantResultSchema,
  layoutSplitCreateResultSchema
} from '../src-shared/layout-contract';
import {
  registerWorkspaceSessionIpcHandlers,
  type IpcMainBoundary,
  type TerminalInvokeEvent
} from '../src-main/ipc/workspace-session-ipc';
import { SessionInteractionModel } from '../src-main/interaction/session-interaction-model';
import {
  consoleStructuredLogSink,
  type StructuredLogEntry,
  type StructuredLogSink
} from '../src-main/observability/structured-logger';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import {
  PtyManager,
  PtyManagerError,
  type PtyRun,
  type StartPtyListeners,
  type StartPtyRequest
} from '../src-main/pty/pty-manager';
import { RunOwnershipRegistry } from '../src-main/runtime/run-ownership';
import { SessionRuntime } from '../src-main/runtime/session-runtime';
import {
  interactionChannels,
  interactionWorkspaceCatalogResultSchema
} from '../src-shared/interaction-contract';
import {
  sessionChannels,
  sessionCloseResultSchema,
  sessionCreateResultSchema,
  sessionStartResultSchema,
  sessionStopResultSchema,
  workspaceChannels,
  workspaceSelectRootResultSchema
} from '../src-shared/persistence-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('workspace and Session IPC handlers', () => {
  test('Workspace root picker returns the selected path and explicit cancellation', async () => {
    const persistence = createSeededPersistence();
    const { runtime, interactionModel } = createRuntimeHarness(
      persistence,
      new PtyManager(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    const selectedPath = path.join(process.cwd(), 'WayTerminal');
    let selection: string | null = selectedPath;
    let pickCount = 0;
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      interactionModel,
      directoryPicker: {
        async pickDirectory() {
          pickCount += 1;
          const result = selection;
          selection = null;
          return result;
        }
      }
    });
    const sender = new FakeWebContents(19);

    expect(
      workspaceSelectRootResultSchema.parse(
        await ipcMain.invoke(workspaceChannels.selectRoot, sender, {})
      )
    ).toEqual({
      ok: true,
      value: {
        cancelled: false,
        path: selectedPath,
        suggestedName: 'WayTerminal'
      }
    });
    expect(
      workspaceSelectRootResultSchema.parse(
        await ipcMain.invoke(workspaceChannels.selectRoot, sender, {})
      )
    ).toEqual({
      ok: true,
      value: { cancelled: true }
    });
    expect(
      workspaceSelectRootResultSchema.parse(
        await ipcMain.invoke(workspaceChannels.selectRoot, sender, null)
      )
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' }
    });
    expect(pickCount).toBe(2);
  });

  test('Renderer reload hydrates a Main-owned active Run instead of presenting an idle Session', async () => {
    const { sessionId, runtime, ipcMain } =
      createWiredPersistence(new StopTimeoutPty());
    const sender = new FakeWebContents(20);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    const result = interactionWorkspaceCatalogResultSchema.parse(
      await ipcMain.invoke(workspaceChannels.bootstrap, sender, {})
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        interruptedRunCount: 0,
        liveRuns: [
          {
            sessionId,
            run: {
              id: started.runId,
              sessionId,
              status: 'running',
              processId: started.pid
            }
          }
        ],
        interaction: {
          sessions: [
            {
              sessionId,
              revision: 0,
              latestRun: {
                id: started.runId,
                status: 'running'
              },
              hasActiveRun: true,
              unreadOutput: false
            }
          ]
        },
        activeWorkspace: {
          sessions: [
            {
              hasActiveRun: true,
              latestRun: {
                id: started.runId,
                sessionId,
                status: 'running',
                processId: started.pid
              }
            }
          ]
        }
      }
    });
  });

  test('Workspace catalog mutations return the authoritative interaction snapshot', async () => {
    const { persistence, sessionId, ipcMain } =
      createWiredPersistence(new PtyManager());
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;

    const result = interactionWorkspaceCatalogResultSchema.parse(
      await ipcMain.invoke(
        workspaceChannels.rename,
        new FakeWebContents(30),
        {
          workspaceId,
          name: 'Renamed Workspace'
        }
      )
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        activeWorkspace: {
          workspace: {
            id: workspaceId,
            name: 'Renamed Workspace'
          }
        },
        interaction: {
          sessions: [
            {
              sessionId,
              workspaceId,
              revision: 0,
              latestRun: null,
              hasActiveRun: false,
              unreadOutput: false
            }
          ]
        }
      }
    });
  });

  test('committed Active Pane selection authorizes markRead for the same Renderer', async () => {
    const {
      persistence,
      sessionId,
      interactionModel,
      ipcMain
    } = createWiredPersistence(new PtyManager());
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const sender = new FakeWebContents(31);
    await ipcMain.invoke(workspaceChannels.bootstrap, sender, {});
    interactionModel.observe({
      type: 'window-readability',
      visible: true,
      focused: true
    });

    const layoutResult = await ipcMain.invoke(
      layoutChannels.setActive,
      sender,
      { sessionId }
    );

    expect(layoutResult).toMatchObject({ ok: true });
    expect(
      interactionModel.observe({
        type: 'mark-read',
        senderId: sender.id,
        sessionId
      })
    ).toBeNull();
    expect(workspaceId).toBe(
      persistence.getSession(sessionId).workspaceId
    );
  });

  test('first committed selection broadcasts a newly discovered Session state', async () => {
    const { sessionId, ipcMain } =
      createWiredPersistence(new PtyManager());
    const sender = new FakeWebContents(32);
    await ipcMain.invoke(workspaceChannels.bootstrap, sender, {});
    const created = layoutSplitCreateResultSchema.parse(
      await ipcMain.invoke(
        layoutChannels.splitCreate,
        sender,
        {
          targetSessionId: sessionId,
          direction: 'horizontal',
          title: 'Second'
        }
      )
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    await ipcMain.invoke(layoutChannels.setActive, sender, {
      sessionId: created.value.session.id
    });

    expect(sender.sent).toContainEqual({
      channel: interactionChannels.changed,
      payload: expect.objectContaining({
        sessionId: created.value.session.id,
        revision: 0,
        latestRun: null,
        hasActiveRun: false,
        unreadOutput: false
      })
    });
  });

  test('Renderer bootstrap fails visibly when persisted and owned active Run state disagree', async () => {
    const logs: StructuredLogEntry[] = [];
    const persistence = createSeededPersistence();
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_243);
    const logSink: StructuredLogSink = {
      write(entry) {
        logs.push(entry);
      }
    };
    const { runtime, interactionModel } = createRuntimeHarness(
      persistence,
      new StopTimeoutPty(),
      new RunOwnershipRegistry(),
      logSink
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      interactionModel,
      logSink
    });

    const result = interactionWorkspaceCatalogResultSchema.parse(
      await ipcMain.invoke(
        workspaceChannels.bootstrap,
        new FakeWebContents(23),
        {}
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('no owned PTY')
      }
    });
    expect(logs.at(-1)).toMatchObject({
      level: 'error',
      component: 'workspace-session-ipc',
      event: 'ipc.request.failed',
      error: {
        name: 'WorkspaceSessionIpcError',
        cause: {
          name: 'SessionRuntimeError',
          message: expect.stringContaining('no owned PTY')
        }
      }
    });
  });

  test('Workspace rename does not commit when live-Run reconciliation fails', async () => {
    const persistence = createSeededPersistence();
    const active = persistence.bootstrap().activeWorkspace!;
    const sessionId = active.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_244);
    const { runtime, interactionModel } = createRuntimeHarness(
      persistence,
      new StopTimeoutPty(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      interactionModel
    });

    const result = interactionWorkspaceCatalogResultSchema.parse(
      await ipcMain.invoke(
        workspaceChannels.rename,
        new FakeWebContents(25),
        {
          workspaceId: active.workspace.id,
          name: 'Must not commit'
        }
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('no owned PTY')
      }
    });
    expect(persistence.getWorkspace(active.workspace.id).name).toBe(
      active.workspace.name
    );
  });

  test('typed domain failures keep their Error identity and cause in logs', async () => {
    const logs: StructuredLogEntry[] = [];
    const { sessionId, ipcMain } = createWiredPersistence(
      new PtyManager(),
      logs
    );

    const result = sessionStopResultSchema.parse(
      await ipcMain.invoke(
        sessionChannels.stop,
        new FakeWebContents(21),
        {
          sessionId
        }
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'NO_ACTIVE_RUN'
      }
    });
    expect(logs.at(-1)).toMatchObject({
      level: 'error',
      component: 'workspace-session-ipc',
      event: 'ipc.request.failed',
      error: {
        name: 'WorkspaceSessionIpcError',
        message: expect.stringContaining('has no active run'),
        stack: expect.any(String),
        cause: {
          name: 'SessionRuntimeError',
          message: expect.stringContaining('has no active run')
        }
      }
    });
  });

  test('PTY stop codes survive the SessionRuntime and IPC boundaries', async () => {
    const { sessionId, runtime, ipcMain } = createWiredPersistence(
      new StopTimeoutPty()
    );
    const sender = new FakeWebContents(22);
    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    const result = sessionStopResultSchema.parse(
      await ipcMain.invoke(sessionChannels.stop, sender, { sessionId })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'PROCESS_EXIT_TIMEOUT',
        message: 'PTY did not exit'
      }
    });
  });

  test('Session close stops and verifies an active Run before deleting the Session', async () => {
    const logs: StructuredLogEntry[] = [];
    const pty = new CloseablePty();
    const { persistence, sessionId, runtime, ipcMain } =
      createWiredPersistence(pty, logs);
    const sender = new FakeWebContents(23);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    const result = sessionCloseResultSchema.parse(
      await ipcMain.invoke(sessionChannels.close, sender, { sessionId })
    );

    expect(result).toEqual({
      ok: true,
      value: { layout: null }
    });
    expect(pty.stopRequests).toEqual([
      { runId: started.runId, reason: 'session-close' }
    ]);
    expect(() => persistence.getSession(sessionId)).toThrowError(
      /Unknown session/
    );
    expect(persistence.getRun(started.runId)).toBeNull();
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'session.close.succeeded',
        runId: started.runId,
        context: expect.objectContaining({
          sessionId,
          stoppedActiveRun: true,
          remainingLayout: 'empty'
        })
      })
    );
  });

  test('split-create INVALID_CWD survives the Main and Preload result contract', async () => {
    const { persistence, sessionId, ipcMain } = createWiredPersistence(
      new PtyManager()
    );
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;

    const result = layoutSplitCreateResultSchema.parse(
      await ipcMain.invoke(
        layoutChannels.splitCreate,
        new FakeWebContents(24),
        {
          targetSessionId: sessionId,
          direction: 'horizontal',
          title: 'Invalid cwd',
          cwd: `C:\\wayterminal-missing-${crypto.randomUUID()}`
        }
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_CWD'
      }
    });
    expect(persistence.listSessionSummaries(workspaceId)).toHaveLength(1);
  });

  test('corrupt persisted layout reaches bootstrap as typed INVALID_LAYOUT', async () => {
    const persistence = createSeededPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const ghostSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    persistence.database
      .prepare(
        'UPDATE layouts SET layout_json = ? WHERE workspace_id = ?'
      )
      .run(
        JSON.stringify({
          root: { type: 'pane', sessionId: ghostSessionId },
          activeSessionId: ghostSessionId
        }),
        workspaceId
      );
    const { runtime, interactionModel } = createRuntimeHarness(
      persistence,
      new PtyManager(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      interactionModel
    });

    const result = interactionWorkspaceCatalogResultSchema.parse(
      await ipcMain.invoke(
        workspaceChannels.bootstrap,
        new FakeWebContents(25),
        {}
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'UNKNOWN_SESSION',
        message: expect.stringContaining('unknown Session')
      }
    });
  });

  test('open persists Active Workspace only after live-Run reconciliation succeeds', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-open-order-')
    );
    try {
      const persistence = createSeededPersistence();
      const firstId =
        persistence.bootstrap().activeWorkspace!.workspace.id;
      persistence.createWorkspace({
        name: 'Other',
        rootPath: directory
      });
      // Active is the second workspace after create.
      const secondId = persistence.getActiveWorkspaceId();
      expect(secondId).not.toBe(firstId);

      // Seed a persisted active Run without ownership so reconcile fails.
      const otherSessionId =
        persistence.listSessionSummaries(firstId)[0]!.session.id;
      const run = persistence.beginRun(otherSessionId);
      persistence.markRunRunning(run.id, 9_001);

      const { runtime, interactionModel } = createRuntimeHarness(
        persistence,
        new StopTimeoutPty(),
        new RunOwnershipRegistry()
      );
      const ipcMain = new FakeIpcMain();
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime: runtime,
        interactionModel
      });

      const result = interactionWorkspaceCatalogResultSchema.parse(
        await ipcMain.invoke(
          workspaceChannels.open,
          new FakeWebContents(27),
          { workspaceId: firstId }
        )
      );

      expect(result.ok).toBe(false);
      // Fail-fast: Active Workspace must remain the second workspace.
      expect(persistence.getActiveWorkspaceId()).toBe(secondId);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('create leaves no committed Workspace when live-Run reconciliation fails', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-create-order-')
    );
    try {
      const persistence = createSeededPersistence();
      const original = persistence.bootstrap();
      const originalWorkspaceId =
        original.activeWorkspace!.workspace.id;
      const sessionId =
        original.activeWorkspace!.sessions[0]!.session.id;
      const run = persistence.beginRun(sessionId);
      persistence.markRunRunning(run.id, 9_002);

      const { runtime, interactionModel } = createRuntimeHarness(
        persistence,
        new StopTimeoutPty(),
        new RunOwnershipRegistry()
      );
      const ipcMain = new FakeIpcMain();
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime: runtime,
        interactionModel
      });

      const result = interactionWorkspaceCatalogResultSchema.parse(
        await ipcMain.invoke(
          workspaceChannels.create,
          new FakeWebContents(28),
          {
            name: 'Must roll back',
            rootPath: directory
          }
        )
      );

      expect(result.ok).toBe(false);
      expect(persistence.listWorkspaceSummaries()).toHaveLength(1);
      expect(persistence.getActiveWorkspaceId()).toBe(
        originalWorkspaceId
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('Renderer layout invariants are recorded as structured Main logs', async () => {
    const logs: StructuredLogEntry[] = [];
    const { ipcMain } = createWiredPersistence(new PtyManager(), logs);

    const result = layoutRendererInvariantResultSchema.parse(
      await ipcMain.invoke(
        layoutChannels.reportRendererInvariant,
        new FakeWebContents(26),
        {
          code: 'INVALID_SPLIT_CONTAINER_SIZE',
          message: 'Split container width is zero',
          path: ['first'],
          direction: 'horizontal',
          containerSize: 0
        }
      )
    );

    expect(result).toEqual({ ok: true });
    expect(logs.at(-1)).toMatchObject({
      level: 'error',
      component: 'renderer-layout',
      event: 'layout.renderer.invariant',
      context: {
        senderId: 26,
        code: 'INVALID_SPLIT_CONTAINER_SIZE',
        path: 'first',
        direction: 'horizontal',
        containerSize: 0
      },
      error: {
        name: 'RendererLayoutInvariantError',
        message: 'Split container width is zero'
      }
    });
  });

  test('catalog records unavailable Roots with Workspace and path context', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-root-log-')
    );
    const logs: StructuredLogEntry[] = [];
    try {
      const persistence = new PersistenceGateway({
        memory: true,
        defaultWorkspaceCwd: process.cwd()
      });
      gateways.push(persistence);
      persistence.initialize();
      const created = persistence.createWorkspace({
        name: 'Unavailable',
        rootPath: root
      });
      const workspaceId =
        created.activeWorkspace!.workspace.id;
      fs.rmSync(root, { recursive: true, force: true });
      const logSink: StructuredLogSink = {
        write(entry) {
          logs.push(entry);
        }
      };
      const { runtime, interactionModel } = createRuntimeHarness(
        persistence,
        new PtyManager(),
        new RunOwnershipRegistry(),
        logSink
      );
      const ipcMain = new FakeIpcMain();
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime: runtime,
        interactionModel,
        logSink
      });

      const result = interactionWorkspaceCatalogResultSchema.parse(
        await ipcMain.invoke(
          workspaceChannels.bootstrap,
          new FakeWebContents(29),
          {}
        )
      );

      expect(result.ok).toBe(true);
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          event: 'workspace.root.unavailable',
          context: expect.objectContaining({
            operation: 'workspace.bootstrap',
            workspaceId,
            rootPath: root
          })
        })
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('Session create records unavailable Root ownership context', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-session-root-log-')
    );
    const logs: StructuredLogEntry[] = [];
    try {
      const persistence = new PersistenceGateway({
        memory: true,
        defaultWorkspaceCwd: process.cwd()
      });
      gateways.push(persistence);
      persistence.initialize();
      const created = persistence.createWorkspace({
        name: 'Unavailable',
        rootPath: root
      });
      const workspaceId =
        created.activeWorkspace!.workspace.id;
      fs.rmSync(root, { recursive: true, force: true });
      const logSink: StructuredLogSink = {
        write(entry) {
          logs.push(entry);
        }
      };
      const { runtime, interactionModel } = createRuntimeHarness(
        persistence,
        new PtyManager(),
        new RunOwnershipRegistry(),
        logSink
      );
      const ipcMain = new FakeIpcMain();
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime: runtime,
        interactionModel,
        logSink
      });

      const result = sessionCreateResultSchema.parse(
        await ipcMain.invoke(
          sessionChannels.create,
          new FakeWebContents(30),
          {
            workspaceId,
            title: 'Blocked Session'
          }
        )
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'INVALID_WORKSPACE_ROOT' }
      });
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          event: 'workspace.root.unavailable',
          context: expect.objectContaining({
            operation: 'session.create',
            workspaceId,
            sessionId: null,
            rootPath: root
          })
        })
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('Run start records unavailable Root ownership context', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-run-root-log-')
    );
    const logs: StructuredLogEntry[] = [];
    try {
      const persistence = new PersistenceGateway({
        memory: true,
        defaultWorkspaceCwd: process.cwd()
      });
      gateways.push(persistence);
      persistence.initialize();
      const created = persistence.createWorkspace({
        name: 'Unavailable',
        rootPath: root
      });
      const workspaceId =
        created.activeWorkspace!.workspace.id;
      const sessionId =
        created.activeWorkspace!.sessions[0]!.session.id;
      fs.rmSync(root, { recursive: true, force: true });
      const logSink: StructuredLogSink = {
        write(entry) {
          logs.push(entry);
        }
      };
      const { runtime, interactionModel } = createRuntimeHarness(
        persistence,
        new PtyManager(),
        new RunOwnershipRegistry(),
        logSink
      );
      const ipcMain = new FakeIpcMain();
      registerWorkspaceSessionIpcHandlers({
        ipcMain,
        persistence,
        sessionRuntime: runtime,
        interactionModel
      });

      const result = sessionStartResultSchema.parse(
        await ipcMain.invoke(
          sessionChannels.start,
          new FakeWebContents(31),
          { sessionId, cols: 80, rows: 24 }
        )
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'INVALID_WORKSPACE_ROOT' }
      });
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'error',
          event: 'session.run.start.failed',
          context: expect.objectContaining({
            workspaceId,
            sessionId,
            rootPath: root
          })
        })
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function createSeededPersistence(): PersistenceGateway {
  const persistence = new PersistenceGateway({
    memory: true,
    defaultWorkspaceCwd: process.cwd()
  });
  gateways.push(persistence);
  persistence.initialize();
  persistence.createWorkspace({
    name: 'WayTerminal',
    rootPath: process.cwd()
  });
  return persistence;
}

function createRuntimeHarness(
  persistence: PersistenceGateway,
  pty: PtyManager | StopTimeoutPty | CloseablePty,
  ownership = new RunOwnershipRegistry(),
  logSink: StructuredLogSink = consoleStructuredLogSink
): {
  runtime: SessionRuntime;
  interactionModel: SessionInteractionModel;
} {
  const runtimeHolder: {
    current: SessionRuntime | null;
  } = { current: null };
  const interactionModel = new SessionInteractionModel(
    persistence,
    {
      isActiveRun(input) {
        if (runtimeHolder.current === null) {
          throw new Error(
            `Cannot verify Run ${input.runId}: SessionRuntime is unavailable`
          );
        }
        return runtimeHolder.current.isVerifiedActiveRun(input);
      }
    },
    logSink
  );
  const runtime = new SessionRuntime(
    persistence,
    pty as PtyManager,
    ownership,
    logSink,
    interactionModel
  );
  runtimeHolder.current = runtime;
  return { runtime, interactionModel };
}

function createWiredPersistence(
  pty: PtyManager | StopTimeoutPty | CloseablePty,
  logs?: StructuredLogEntry[]
): {
  persistence: PersistenceGateway;
  sessionId: string;
  runtime: SessionRuntime;
  interactionModel: SessionInteractionModel;
  ipcMain: FakeIpcMain;
} {
  const persistence = createSeededPersistence();
  const sessionId =
    persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
  const logSink =
    logs === undefined
      ? consoleStructuredLogSink
      : {
          write(entry: StructuredLogEntry) {
            logs.push(entry);
          }
        };
  const { runtime, interactionModel } = createRuntimeHarness(
    persistence,
    pty,
    new RunOwnershipRegistry(),
    logSink
  );
  const ipcMain = new FakeIpcMain();
  registerWorkspaceSessionIpcHandlers({
    ipcMain,
    persistence,
    sessionRuntime: runtime,
    interactionModel,
    logSink
  });
  return {
    persistence,
    sessionId,
    runtime,
    interactionModel,
    ipcMain
  };
}

type InvokeHandler = (
  event: TerminalInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements IpcMainBoundary {
  readonly #handlers = new Map<string, InvokeHandler>();

  handle(channel: string, listener: InvokeHandler): void {
    this.#handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel);
  }

  async invoke(
    channel: string,
    sender: FakeWebContents,
    payload: unknown
  ): Promise<unknown> {
    const handler = this.#handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`Missing handler: ${channel}`);
    }
    return await handler({ sender }, payload);
  }
}

class FakeWebContents {
  readonly sent: Array<{
    channel: string;
    payload: unknown;
  }> = [];

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }
}

class StopTimeoutPty {
  #run: PtyRun | undefined;

  get activeRunCount(): number {
    return this.#run === undefined ? 0 : 1;
  }

  listActiveRunIds(): string[] {
    return this.#run === undefined ? [] : [this.#run.id];
  }

  hasActiveRun(runId: string): boolean {
    return this.#run?.id === runId;
  }

  start(request: StartPtyRequest): PtyRun {
    this.#run = {
      id: request.id ?? crypto.randomUUID(),
      pid: 4_242,
      unsubscribeData: () => undefined,
      unsubscribeExit: () => undefined
    };
    return this.#run;
  }

  async stop(): Promise<never> {
    throw new PtyManagerError(
      'PROCESS_EXIT_TIMEOUT',
      'PTY did not exit'
    );
  }

  async shutdownAll(): Promise<never> {
    throw new PtyManagerError(
      'PROCESS_EXIT_TIMEOUT',
      'PTY did not exit'
    );
  }
}

class CloseablePty {
  readonly stopRequests: Array<{ runId: string; reason: string }> = [];
  #run: PtyRun | undefined;
  #onExit: StartPtyListeners['onExit'];

  get activeRunCount(): number {
    return this.#run === undefined ? 0 : 1;
  }

  listActiveRunIds(): string[] {
    return this.#run === undefined ? [] : [this.#run.id];
  }

  hasActiveRun(runId: string): boolean {
    return this.#run?.id === runId;
  }

  start(request: StartPtyRequest, listeners: StartPtyListeners): PtyRun {
    this.#onExit = listeners.onExit;
    this.#run = {
      id: request.id ?? crypto.randomUUID(),
      pid: 4_243,
      unsubscribeData: () => undefined,
      unsubscribeExit: () => undefined
    };
    return this.#run;
  }

  async stop(runId: string, reason: string): Promise<void> {
    if (this.#run?.id !== runId) {
      throw new Error(`Unknown fake PTY Run ${runId}`);
    }
    this.stopRequests.push({ runId, reason });
    this.#run = undefined;
    this.#onExit?.({ runId, exitCode: 0, signal: undefined });
  }

  async shutdownAll(): Promise<never> {
    throw new Error('CloseablePty.shutdownAll is not used by this test');
  }
}
