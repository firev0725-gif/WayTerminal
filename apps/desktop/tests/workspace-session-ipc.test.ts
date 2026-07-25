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
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import {
  PtyManager,
  PtyManagerError,
  type PtyRun,
  type StartPtyRequest
} from '../src-main/pty/pty-manager';
import { RunOwnershipRegistry } from '../src-main/runtime/run-ownership';
import { SessionRuntime } from '../src-main/runtime/session-runtime';
import {
  sessionChannels,
  sessionStopResultSchema,
  workspaceBootstrapResultSchema,
  workspaceChannels
} from '../src-shared/persistence-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('workspace and Session IPC handlers', () => {
  test('Renderer reload hydrates a Main-owned active Run instead of presenting an idle Session', async () => {
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
    const pty = new StopTimeoutPty();
    const ownership = new RunOwnershipRegistry();
    const runtime = new SessionRuntime(
      persistence,
      pty,
      ownership
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime
    });
    const sender = new FakeWebContents(20);
    const sessionId = snapshot.sessions[0]!.session.id;
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    const result = workspaceBootstrapResultSchema.parse(
      await ipcMain.invoke(workspaceChannels.bootstrap, sender, {})
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        interruptedRunCount: 0,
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
    });
  });

  test('Renderer bootstrap fails visibly when persisted and owned active Run state disagree', async () => {
    const logs: StructuredLogEntry[] = [];
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
    const sessionId = snapshot.sessions[0]!.session.id;
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 4_243);
    const runtime = new SessionRuntime(
      persistence,
      new StopTimeoutPty(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    const result = workspaceBootstrapResultSchema.parse(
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

  test('typed domain failures keep their Error identity and cause in logs', async () => {
    const logs: StructuredLogEntry[] = [];
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
    const ptyManager = new PtyManager();
    const ownership = new RunOwnershipRegistry();
    const runtime = new SessionRuntime(
      persistence,
      ptyManager,
      ownership
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

    const result = sessionStopResultSchema.parse(
      await ipcMain.invoke(
        sessionChannels.stop,
        new FakeWebContents(21),
        {
          sessionId: snapshot.sessions[0]!.session.id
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
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
    const pty = new StopTimeoutPty();
    const ownership = new RunOwnershipRegistry();
    const runtime = new SessionRuntime(
      persistence,
      pty,
      ownership
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime
    });
    const sender = new FakeWebContents(22);
    const sessionId = snapshot.sessions[0]!.session.id;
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

  test('split-create INVALID_CWD survives the Main and Preload result contract', async () => {
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
    const runtime = new SessionRuntime(
      persistence,
      new PtyManager(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime
    });

    const result = layoutSplitCreateResultSchema.parse(
      await ipcMain.invoke(
        layoutChannels.splitCreate,
        new FakeWebContents(24),
        {
          targetSessionId: snapshot.sessions[0]!.session.id,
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
    expect(
      persistence.listSessionSummaries(snapshot.workspace.id)
    ).toHaveLength(1);
  });

  test('corrupt persisted layout reaches bootstrap as typed INVALID_LAYOUT', async () => {
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    const snapshot = persistence.initialize();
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
        snapshot.workspace.id
      );
    const runtime = new SessionRuntime(
      persistence,
      new PtyManager(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime
    });

    const result = workspaceBootstrapResultSchema.parse(
      await ipcMain.invoke(
        workspaceChannels.bootstrap,
        new FakeWebContents(25),
        {}
      )
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_LAYOUT',
        message: expect.stringContaining('unknown Session')
      }
    });
  });

  test('Renderer layout invariants are recorded as structured Main logs', async () => {
    const logs: StructuredLogEntry[] = [];
    const persistence = new PersistenceGateway({
      memory: true,
      defaultWorkspaceCwd: process.cwd(),
      defaultWorkspaceName: 'WayTerminal'
    });
    gateways.push(persistence);
    persistence.initialize();
    const runtime = new SessionRuntime(
      persistence,
      new PtyManager(),
      new RunOwnershipRegistry()
    );
    const ipcMain = new FakeIpcMain();
    registerWorkspaceSessionIpcHandlers({
      ipcMain,
      persistence,
      sessionRuntime: runtime,
      logSink: {
        write(entry) {
          logs.push(entry);
        }
      }
    });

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
});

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
  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(): void {}
}

class StopTimeoutPty {
  #run: PtyRun | undefined;

  get activeRunCount(): number {
    return this.#run === undefined ? 0 : 1;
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
}
