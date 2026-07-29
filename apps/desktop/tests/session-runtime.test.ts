import { afterEach, describe, expect, test, vi } from 'vitest';

import { PersistenceError, PersistenceGateway } from '../src-main/persistence/persistence-gateway';
import {
  PtyManagerError,
  type PtyExitEvent,
  type PtyManager,
  type PtyRun,
  type StartPtyListeners,
  type StartPtyRequest
} from '../src-main/pty/pty-manager';
import {
  RunOwnershipRegistry,
  type WebContentsBoundary
} from '../src-main/runtime/run-ownership';
import {
  SessionRuntime,
  SessionRuntimeError
} from '../src-main/runtime/session-runtime';
import { SessionInteractionModel } from '../src-main/interaction/session-interaction-model';
import { terminalChannels } from '../src-shared/terminal-contract';
import { interactionChannels } from '../src-shared/interaction-contract';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import type {
  AgentLaunchSeam,
  AgentRunLaunch,
  AgentRunStartInput
} from '../src-main/agent-status/agent-launch-coordinator';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('SessionRuntime', () => {
  test('verified Run liveness requires persistence, ownership, and PtyManager agreement', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(29)
    });

    expect(
      runtime.isVerifiedActiveRun({
        runId: started.runId,
        sessionId
      })
    ).toBe(true);

    await runtime.stopSession(sessionId);
    expect(
      runtime.isVerifiedActiveRun({
        runId: started.runId,
        sessionId
      })
    ).toBe(false);
  });

  test('correlated PTY output updates interaction state before terminal delivery without exposing text', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const ownership = new RunOwnershipRegistry();
    const sender = new FakeWebContents(28);
    const observe = vi.fn(
      (event: {
        type: string;
        sessionId?: string;
        runId?: string;
      }) => {
        if (event.type !== 'pty-output') {
          return null;
        }
        return {
          sessionId,
          workspaceId:
            persistence.getSession(sessionId).workspaceId,
          revision: 1,
          latestRun: persistence.getLatestRun(sessionId),
          hasActiveRun: true,
          unreadOutput: true
        };
      }
    );
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      ownership,
      undefined,
      { observe }
    );
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });
    observe.mockClear();
    sender.messages.length = 0;

    pty.emitData('private terminal text');

    expect(observe).toHaveBeenCalledExactlyOnceWith({
      type: 'pty-output',
      sessionId,
      runId: started.runId
    });
    expect(sender.messages).toEqual([
      {
        channel: interactionChannels.changed,
        payload: expect.objectContaining({
          sessionId,
          revision: 1,
          unreadOutput: true
        })
      },
      {
        channel: terminalChannels.data,
        payload: {
          sessionId,
          runId: started.runId,
          data: 'private terminal text'
        }
      }
    ]);
  });

  test('Run lifecycle transitions publish revisioned interaction states', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const ownership = new RunOwnershipRegistry();
    const sender = new FakeWebContents(27);
    const runtimeHolder: { current?: SessionRuntime } = {};
    const interaction = new SessionInteractionModel(
      persistence,
      {
        isActiveRun: (input) => {
          if (runtimeHolder.current === undefined) {
            throw new Error('SessionRuntime is not ready');
          }
          return runtimeHolder.current.isVerifiedActiveRun(input);
        }
      },
      {
        write: () => undefined
      }
    );
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      ownership,
      undefined,
      interaction
    );
    runtimeHolder.current = runtime;
    interaction.connectRenderer(sender);

    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });
    await runtime.stopSession(sessionId);

    expect(
      sender.messages
        .filter(
          ({ channel }) => channel === interactionChannels.changed
        )
        .map(({ payload }) => payload)
    ).toEqual([
      expect.objectContaining({
        sessionId,
        revision: 1,
        latestRun: expect.objectContaining({
          status: 'running'
        }),
        hasActiveRun: true
      }),
      expect.objectContaining({
        sessionId,
        revision: 2,
        latestRun: expect.objectContaining({
          status: 'stopping'
        }),
        hasActiveRun: true
      }),
      expect.objectContaining({
        sessionId,
        revision: 3,
        latestRun: expect.objectContaining({
          status: 'exited'
        }),
        hasActiveRun: false
      })
    ]);
  });

  test('the closed Run-start gate rejects before persistence or PTY creation', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);
    runtime.closeRunStartGate();

    await expect(
      runtime.startSession({
        sessionId,
        cols: 80,
        rows: 24,
        sender: new FakeWebContents(30)
      })
    ).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'APP_SHUTTING_DOWN'
    });

    expect(persistence.getLatestRun(sessionId)).toBeNull();
    expect(pty.activeRunCount).toBe(0);
  });

  test('shutdown counts and waits for a starting Run before reconciling ownership', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);

    const starting = runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(52)
    });

    expect(runtime.shutdownRunCount).toBe(1);
    const shutdown = runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    const [started, report] = await Promise.all([
      starting,
      shutdown
    ]);

    expect(report.runs).toEqual([
      expect.objectContaining({
        runId: started.runId,
        sessionId,
        survivingPids: []
      })
    ]);
    expect(runtime.shutdownRunCount).toBe(0);
    expect(persistence.getRun(started.runId)).toMatchObject({
      status: 'exited',
      stopReason: 'app-shutdown'
    });
  });

  test('interaction transition failures are logged and propagated before PTY output delivery', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const sender = new FakeWebContents(53);
    const failure = new Error('injected unread transition failure');
    const logs: StructuredLogEntry[] = [];
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry(),
      {
        write(entry) {
          logs.push(entry);
        }
      },
      {
        observe(event) {
          if (event.type === 'pty-output') {
            throw failure;
          }
          return null;
        }
      }
    );
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });
    sender.messages.length = 0;

    expect(() => pty.emitData('must not be delivered')).toThrow(
      /injected unread transition failure/
    );
    expect(sender.messages).not.toContainEqual({
      channel: terminalChannels.data,
      payload: expect.anything()
    });
    expect(sender.messages).toContainEqual({
      channel: interactionChannels.failure,
      payload: {
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining(
          'injected unread transition failure'
        ),
        eventType: 'pty-output',
        sessionId,
        runId: started.runId
      }
    });
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'session.interaction.observe.failed',
        runId: started.runId,
        context: expect.objectContaining({
          eventType: 'pty-output',
          sessionId
        })
      })
    );
  });

  test('renderer stop reason survives the PTY exit transition', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);

    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(31)
    });
    await runtime.stopSession(sessionId);

    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stopReason: 'renderer-request'
    });
  });

  test('PTY stop failures retain their typed SessionRuntime error', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);

    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(32)
    });
    pty.stopError = new PtyManagerError(
      'PROCESS_EXIT_TIMEOUT',
      'PTY did not exit'
    );

    await expect(runtime.stopSession(sessionId)).rejects.toEqual(
      expect.objectContaining({
        name: 'SessionRuntimeError',
        code: 'PROCESS_EXIT_TIMEOUT',
        cause: pty.stopError
      })
    );

    pty.stopError = undefined;
    await expect(runtime.stopSession(sessionId)).resolves.toBeUndefined();
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      stopReason: 'renderer-request'
    });
  });

  test('a failure after PTY spawn rolls the process back before reporting failure', async () => {
    const persistence = new FailingMarkRunningPersistence({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(persistence);
    persistence.initialize();
    persistence.createWorkspace({
      name: 'WayTerminal',
      rootPath: process.cwd()
    });
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const pty = new FakePtyManager();
    const ownership = new RunOwnershipRegistry();
    const runtime = createRuntime(persistence, pty, ownership);

    await expect(
      runtime.startSession({
        sessionId,
        cols: 80,
        rows: 24,
        sender: new FakeWebContents(33)
      })
    ).rejects.toBeInstanceOf(SessionRuntimeError);

    expect(pty.stopCalls).toEqual([
      {
        runId: expect.any(String),
        reason: 'start-rollback'
      }
    ]);
    expect(pty.activeRunCount).toBe(0);
    expect(ownership.getRunIdForSession(sessionId)).toBeUndefined();
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'failed',
      stopReason: 'start-failed'
    });
  });

  test('an active persisted Run without a PTY owner fails as a state mismatch', async () => {
    const { persistence, sessionId } = createPersistence();
    const run = persistence.beginRun(sessionId);
    persistence.markRunRunning(run.id, 41);
    const runtime = createRuntime(persistence, new FakePtyManager());

    await expect(runtime.stopSession(sessionId)).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('no owned PTY')
    });
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'running'
    });
  });

  test('stop fails visibly when the exit cannot be persisted', async () => {
    const persistence = new FailingTerminalTransitionPersistence({
      memory: true,
      defaultWorkspaceCwd: process.cwd()
    });
    gateways.push(persistence);
    persistence.initialize();
    persistence.createWorkspace({
      name: 'WayTerminal',
      rootPath: process.cwd()
    });
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const runtime = createRuntime(persistence, new FakePtyManager());
    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(37)
    });

    await expect(runtime.stopSession(sessionId)).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('Injected terminal transition failure')
    });
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'stopping',
      stopReason: 'renderer-request'
    });
  });

  test('PTY events carry both Session and Run correlation', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const sender = new FakeWebContents(34);
    const runtime = createRuntime(persistence, pty);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    pty.emitData('ready');

    expect(sender.messages).toContainEqual({
      channel: terminalChannels.data,
      payload: {
        sessionId,
        runId: started.runId,
        data: 'ready'
      }
    });
  });

  test('Renderer attachment rebinds future PTY events to the current sender', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const originalSender = new FakeWebContents(39);
    const currentSender = new FakeWebContents(40);
    const runtime = createRuntime(persistence, pty);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: originalSender
    });

    const active = runtime.attachRenderer(sessionId, currentSender);
    pty.emitData('after reload');

    expect(active).toMatchObject({
      id: started.runId,
      status: 'running',
      processId: started.pid
    });
    expect(originalSender.messages).toEqual([]);
    expect(currentSender.messages).toContainEqual({
      channel: terminalChannels.data,
      payload: {
        sessionId,
        runId: started.runId,
        data: 'after reload'
      }
    });
  });

  test('failed all-Run reconciliation leaves every Renderer binding unchanged', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const originalSender = new FakeWebContents(41);
    const candidateSender = new FakeWebContents(42);
    const runtime = createRuntime(persistence, pty);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: originalSender
    });
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const orphanSession = persistence.createSession({
      workspaceId,
      title: 'Orphan active Run',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    persistence.database
      .prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .run('2026-07-26T00:00:00.000Z', sessionId);
    persistence.database
      .prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .run('2026-07-26T00:00:01.000Z', orphanSession.id);
    const orphanRun = persistence.beginRun(orphanSession.id);
    persistence.markRunRunning(orphanRun.id, 4_243);

    expect(() =>
      runtime.reconcileAndAttachAll(candidateSender)
    ).toThrowError(/no owned PTY/);

    pty.emitData('binding must remain atomic');
    expect(originalSender.messages).toContainEqual({
      channel: terminalChannels.data,
      payload: {
        sessionId,
        runId: started.runId,
        data: 'binding must remain atomic'
      }
    });
    expect(candidateSender.messages).toEqual([]);
  });

  test('a later latest-Run mismatch cannot partially rebind an earlier Session', async () => {
    const { persistence, sessionId } = createPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const secondSession = persistence.createSession({
      workspaceId,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    persistence.database
      .prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .run('2026-07-26T00:00:00.000Z', sessionId);
    persistence.database
      .prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .run('2026-07-26T00:00:01.000Z', secondSession.id);

    const pty = new MultiRunPtyManager();
    const ownership = new RunOwnershipRegistry();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      ownership
    );
    const originalSender = new FakeWebContents(43);
    const candidateSender = new FakeWebContents(44);
    const firstRun = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: originalSender
    });
    await runtime.startSession({
      sessionId: secondSession.id,
      cols: 80,
      rows: 24,
      sender: originalSender
    });
    persistence.database
      .prepare(
        `INSERT INTO terminal_runs (
          id, session_id, status, process_id, started_at, ended_at,
          exit_code, signal, stop_reason, created_at
        ) VALUES (?, ?, 'exited', NULL, ?, ?, 0, NULL, 'process-exit', ?)`
      )
      .run(
        crypto.randomUUID(),
        secondSession.id,
        '2099-01-01T00:00:00.000Z',
        '2099-01-01T00:00:01.000Z',
        '2099-01-01T00:00:00.000Z'
      );

    expect(() =>
      runtime.reconcileAndAttachAll(candidateSender)
    ).toThrowError(/latest Run/);

    pty.emitData(firstRun.runId, 'binding remains on original sender');
    expect(originalSender.messages).toContainEqual({
      channel: terminalChannels.data,
      payload: {
        sessionId,
        runId: firstRun.runId,
        data: 'binding remains on original sender'
      }
    });
    expect(candidateSender.messages).toEqual([]);
  });

  test('a PTY that exits inside start remains a successful, already-exited Run', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    pty.exitDuringStart = true;
    const sender = new FakeWebContents(38);
    const runtime = createRuntime(persistence, pty);

    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender
    });

    expect(started.sessionId).toBe(sessionId);
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      id: started.runId,
      status: 'exited',
      exitCode: 0,
      stopReason: 'process-exit'
    });
    expect(sender.messages).toContainEqual({
      channel: terminalChannels.exit,
      payload: {
        sessionId,
        runId: started.runId,
        exitCode: 0,
        signal: undefined
      }
    });
  });

  test('shutdown records the lifecycle reason before stopping every owned PTY', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);
    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(35)
    });

    await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(pty.activeRunCount).toBe(0);
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      stopReason: 'app-shutdown'
    });
  });

  test('application shutdown replaces an existing stopping reason for every active Run', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(54)
    });
    persistence.markRunStopping(
      started.runId,
      'renderer-request'
    );

    await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(persistence.getRun(started.runId)).toMatchObject({
      status: 'exited',
      stopReason: 'app-shutdown'
    });
  });

  test('application shutdown marks every Run stopping before one bounded PTY batch', async () => {
    const { persistence, sessionId } = createPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const secondSession = persistence.createSession({
      workspaceId,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    const pty = new MultiRunPtyManager();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    const first = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(45)
    });
    const second = await runtime.startSession({
      sessionId: secondSession.id,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(46)
    });
    pty.onShutdown = () => {
      expect(persistence.getRun(first.runId)).toMatchObject({
        status: 'stopping',
        stopReason: 'app-shutdown'
      });
      expect(persistence.getRun(second.runId)).toMatchObject({
        status: 'stopping',
        stopReason: 'app-shutdown'
      });
    };

    const report = await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(pty.stopCalls).toEqual([]);
    expect(pty.shutdownCalls).toEqual([
      {
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      }
    ]);
    expect(report).toEqual({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250,
      runs: [
        {
          runId: first.runId,
          sessionId,
          rootPid: first.pid,
          outcome: 'graceful',
          exitCode: 0,
          signal: null,
          survivingPids: []
        },
        {
          runId: second.runId,
          sessionId: secondSession.id,
          rootPid: second.pid,
          outcome: 'graceful',
          exitCode: 0,
          signal: null,
          survivingPids: []
        }
      ]
    });
  });

  test('application shutdown reconciles every active Run before changing any lifecycle state', async () => {
    const { persistence, sessionId } = createPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const orphanSession = persistence.createSession({
      workspaceId,
      title: 'Orphan',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    const pty = new MultiRunPtyManager();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    const owned = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(50)
    });
    const orphan = persistence.beginRun(orphanSession.id);
    persistence.markRunRunning(orphan.id, 8_200);

    await expect(
      runtime.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'INTERNAL_ERROR'
    });

    expect(persistence.getRun(owned.runId)).toMatchObject({
      status: 'running',
      stopReason: null
    });
    expect(persistence.getRun(orphan.id)).toMatchObject({
      status: 'running',
      stopReason: null
    });
    expect(pty.shutdownCalls).toEqual([]);
  });

  test('application shutdown rolls back every stopping transition when one fails', async () => {
    const { persistence, sessionId } = createPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const secondSession = persistence.createSession({
      workspaceId,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    const pty = new MultiRunPtyManager();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    const first = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(47)
    });
    const second = await runtime.startSession({
      sessionId: secondSession.id,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(48)
    });
    persistence.database
      .prepare(
        `CREATE TEMP TRIGGER fail_second_shutdown_transition
         BEFORE UPDATE OF status ON terminal_runs
         WHEN NEW.id = '${second.runId}' AND NEW.status = 'stopping'
         BEGIN
           SELECT RAISE(ABORT, 'injected shutdown transition failure');
         END`
      )
      .run();

    await expect(
      runtime.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toThrow(/injected shutdown transition failure/);

    expect(persistence.getRun(first.runId)).toMatchObject({
      status: 'running',
      stopReason: null
    });
    expect(persistence.getRun(second.runId)).toMatchObject({
      status: 'running',
      stopReason: null
    });
    expect(pty.shutdownCalls).toEqual([]);
  });

  test('application shutdown retry preserves a terminal Run while process-tree cleanup is pending', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new MultiRunPtyManager();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(49)
    });
    pty.failNextShutdownWith = new PtyManagerError(
      'PROCESS_TREE_KILL_FAILED',
      'Child PID 8101 survived',
      {
        processTreeFailures: [
          {
            runId: started.runId,
            rootPid: started.pid,
            survivingPids: [8_101]
          }
        ]
      }
    );

    await expect(
      runtime.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      code: 'PROCESS_TREE_KILL_FAILED',
      processTreeFailures: [
        {
          runId: started.runId,
          rootPid: started.pid,
          survivingPids: [8_101]
        }
      ]
    });
    expect(persistence.getRun(started.runId)).toMatchObject({
      status: 'exited',
      stopReason: 'app-shutdown'
    });

    const report = await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(report.runs).toEqual([
      {
        runId: started.runId,
        sessionId,
        rootPid: started.pid,
        outcome: 'forced',
        exitCode: 1,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('application shutdown retry reapplies a PTY exit that failed persistence', async () => {
    const persistence =
      new FailsFirstTerminalTransitionPersistence({
        memory: true,
        defaultWorkspaceCwd: process.cwd()
      });
    gateways.push(persistence);
    persistence.initialize();
    persistence.createWorkspace({
      name: 'WayTerminal',
      rootPath: process.cwd()
    });
    const sessionId =
      persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
    const pty = new MultiRunPtyManager();
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(51)
    });

    await expect(
      runtime.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining(
        'Injected transient terminal transition failure'
      )
    });
    expect(persistence.getRun(started.runId)).toMatchObject({
      status: 'stopping',
      stopReason: 'app-shutdown'
    });

    const report = await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(persistence.getRun(started.runId)).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stopReason: 'app-shutdown'
    });
    expect(report.runs).toEqual([
      {
        runId: started.runId,
        sessionId,
        rootPid: started.pid,
        outcome: 'graceful',
        exitCode: 0,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('application shutdown rejects a duplicate Run report even when its count matches', async () => {
    const { persistence, sessionId } = createPersistence();
    const workspaceId =
      persistence.bootstrap().activeWorkspace!.workspace.id;
    const secondSession = persistence.createSession({
      workspaceId,
      title: 'Second',
      cwd: process.cwd(),
      shellProfileId: 'powershell-7'
    });
    const pty = new MultiRunPtyManager();
    pty.duplicateFirstShutdownReport = true;
    const runtime = new SessionRuntime(
      persistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry()
    );
    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(52)
    });
    await runtime.startSession({
      sessionId: secondSession.id,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(53)
    });

    await expect(
      runtime.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      name: 'SessionRuntimeError',
      code: 'INTERNAL_ERROR',
      message: expect.stringContaining('duplicate Run')
    });
  });

  test('shutdown retries an already-stopping Run with the application lifecycle reason', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(persistence, pty);
    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(36)
    });
    pty.stopError = new PtyManagerError(
      'PROCESS_EXIT_TIMEOUT',
      'PTY did not exit'
    );
    await expect(runtime.stopSession(sessionId)).rejects.toMatchObject({
      code: 'PROCESS_EXIT_TIMEOUT'
    });
    pty.stopError = undefined;

    await runtime.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      stopReason: 'app-shutdown'
    });
  });
});

class FailingMarkRunningPersistence extends PersistenceGateway {
  override markRunRunning(): never {
    throw new PersistenceError(
      'INTERNAL_ERROR',
      'Injected markRunRunning failure'
    );
  }
}

class FailingTerminalTransitionPersistence extends PersistenceGateway {
  override markRunTerminal(): never {
    throw new PersistenceError(
      'INTERNAL_ERROR',
      'Injected terminal transition failure'
    );
  }
}

class FailsFirstTerminalTransitionPersistence extends PersistenceGateway {
  #shouldFail = true;

  override markRunTerminal(
    ...args: Parameters<PersistenceGateway['markRunTerminal']>
  ): ReturnType<PersistenceGateway['markRunTerminal']> {
    if (this.#shouldFail) {
      this.#shouldFail = false;
      throw new PersistenceError(
        'INTERNAL_ERROR',
        'Injected transient terminal transition failure'
      );
    }
    return super.markRunTerminal(...args);
  }
}

describe('SessionRuntime Agent launch seam', () => {
  test('the launch an Adapter returns is the one that starts', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const starts: AgentRunStartInput[] = [];
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      {
        runStarting(input) {
          starts.push(input);
          return Promise.resolve({
            executablePath: 'C:\\agents\\wrapped.exe',
            args: ['--observe'],
            cwd: input.launch.cwd,
            env: { ...input.launch.env, WAY_BRIDGE: '1' }
          });
        },
        runFinished() {
          return Promise.resolve();
        }
      }
    );

    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(41)
    });

    expect(starts).toHaveLength(1);
    // No hint on the request, so the seam is offered an unobserved Run — and
    // may still replace the launch.
    expect(starts[0]).toMatchObject({ sessionId, agentKind: null });
    expect(pty.lastStartRequest).toMatchObject({
      executable: 'C:\\agents\\wrapped.exe',
      args: ['--observe']
    });
    expect(pty.lastStartRequest?.env).toMatchObject({ WAY_BRIDGE: '1' });
  });

  test('an Adapter that fails never stops the Run', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      {
        runStarting() {
          return Promise.reject(new Error('adapter exploded'));
        },
        runFinished() {
          throw new Error('teardown exploded');
        }
      }
    );

    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(42)
    });

    // The Run started on the untouched resolved launch.
    expect(started.runId).toBeTruthy();
    expect(pty.lastStartRequest?.executable).not.toBe('');
    expect(
      runtime.isVerifiedActiveRun({ runId: started.runId, sessionId })
    ).toBe(true);

    // And a throwing teardown does not break Run shutdown.
    await expect(runtime.stopSession(sessionId)).resolves.not.toThrow();
    expect(
      runtime.isVerifiedActiveRun({ runId: started.runId, sessionId })
    ).toBe(false);
  });

  test('the seam is told the Run finished, exactly once', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const finished: string[] = [];
    const seam: AgentLaunchSeam = {
      runStarting(): Promise<AgentRunLaunch | null> {
        return Promise.resolve(null);
      },
      runFinished(input) {
        finished.push(input.runId);
        return Promise.resolve();
      }
    };
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      seam
    );

    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(43)
    });
    await runtime.stopSession(sessionId);

    expect(finished).toEqual([started.runId]);
  });

  test('application shutdown waits for tracked Agent teardown before returning', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    let releaseTeardown: () => void = () => undefined;
    const teardown = new Promise<void>((resolve) => {
      releaseTeardown = resolve;
    });
    const finished: string[] = [];
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      {
        runStarting: () => Promise.resolve(null),
        runFinished(input) {
          finished.push(input.runId);
          return teardown;
        }
      }
    );
    const started = await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(49)
    });

    let shutdownSettled = false;
    const shutdown = runtime
      .shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
      .then((report) => {
        shutdownSettled = true;
        return report;
      });
    await vi.waitFor(() => {
      expect(finished).toEqual([started.runId]);
    });
    await Promise.resolve();

    expect(shutdownSettled).toBe(false);
    releaseTeardown();
    await expect(shutdown).resolves.toMatchObject({
      runs: [{ runId: started.runId }]
    });
  });

  test('a PTY that fails to start still finishes the Agent seam', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    pty.startError = new PtyManagerError(
      'PTY_SPAWN_FAILED',
      'spawn refused'
    );
    const finished: string[] = [];
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      {
        runStarting: () => Promise.resolve(null),
        runFinished(input) {
          finished.push(input.runId);
          return Promise.resolve();
        }
      }
    );

    await expect(
      runtime.startSession({
        sessionId,
        cols: 80,
        rows: 24,
        sender: new FakeWebContents(46)
      })
    ).rejects.toBeInstanceOf(SessionRuntimeError);

    // onExit never runs when start throws, so without the rollback
    // notification the bridge, its pipeline, and the model's Run would stay
    // alive for the lifetime of the process.
    expect(finished).toHaveLength(1);
  });

  test('a surviving PTY keeps its observation when rollback fails', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    pty.stopError = new PtyManagerError(
      'PROCESS_TREE_KILL_FAILED',
      'the process tree survived the stop'
    );
    const finished: string[] = [];
    // Fail a post-spawn start step, so rollback is attempted — and also fails.
    const failingPersistence = new Proxy(persistence, {
      get(target, property, receiver): unknown {
        if (property === 'markRunRunning') {
          return () => {
            throw new PersistenceError(
              'INTERNAL_ERROR',
              'markRunRunning refused'
            );
          };
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const runtime = new SessionRuntime(
      failingPersistence,
      pty as unknown as PtyManager,
      new RunOwnershipRegistry(),
      undefined,
      undefined,
      {
        runStarting: () => Promise.resolve(null),
        runFinished(input) {
          finished.push(input.runId);
          return Promise.resolve();
        }
      }
    );

    await expect(
      runtime.startSession({
        sessionId,
        cols: 80,
        rows: 24,
        sender: new FakeWebContents(48)
      })
    ).rejects.toBeInstanceOf(SessionRuntimeError);

    // The process is still alive; tearing its observation down would detach a
    // surviving Agent from its own per-Run bridge permanently.
    expect(finished).toEqual([]);
  });

  test('the request Agent hint, not the persisted agentType, selects observation', async () => {
    const { persistence, sessionId } = createPersistence();
    const pty = new FakePtyManager();
    const starts: AgentRunStartInput[] = [];
    const runtime = createRuntime(
      persistence,
      pty,
      new RunOwnershipRegistry(),
      {
        runStarting(input) {
          starts.push(input);
          return Promise.resolve(null);
        },
        runFinished() {
          return Promise.resolve();
        }
      }
    );

    await runtime.startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(47),
      agent: { kind: 'grok' }
    });

    expect(starts[0]?.agentKind).toBe('grok');
  });

  test('returning null leaves the resolved launch exactly as it was', async () => {
    const { persistence, sessionId } = createPersistence();
    const withoutSeam = new FakePtyManager();
    await createRuntime(persistence, withoutSeam).startSession({
      sessionId,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(44)
    });
    const baseline = withoutSeam.lastStartRequest;

    const { persistence: second, sessionId: secondSession } =
      createPersistence();
    const withSeam = new FakePtyManager();
    await createRuntime(second, withSeam, new RunOwnershipRegistry(), {
      runStarting: () => Promise.resolve(null),
      runFinished() {
        return Promise.resolve();
      }
    }).startSession({
      sessionId: secondSession,
      cols: 80,
      rows: 24,
      sender: new FakeWebContents(45)
    });

    expect(withSeam.lastStartRequest?.executable).toBe(baseline?.executable);
    expect(withSeam.lastStartRequest?.args).toEqual(baseline?.args);
  });
});

function createPersistence(): {
  persistence: PersistenceGateway;
  sessionId: string;
} {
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
  const sessionId =
    persistence.bootstrap().activeWorkspace!.sessions[0]!.session.id;
  return { persistence, sessionId };
}

function createRuntime(
  persistence: PersistenceGateway,
  pty: FakePtyManager,
  ownership = new RunOwnershipRegistry(),
  agentLaunchSeam?: AgentLaunchSeam
): SessionRuntime {
  return new SessionRuntime(
    persistence,
    pty as unknown as PtyManager,
    ownership,
    undefined,
    undefined,
    agentLaunchSeam
  );
}

class FakePtyManager {
  readonly stopCalls: Array<{ runId: string; reason: string }> = [];
  /** What the runtime actually asked to start — the Agent seam's output. */
  lastStartRequest: StartPtyRequest | undefined;
  startError: PtyManagerError | undefined;
  stopError: PtyManagerError | undefined;
  exitDuringStart = false;
  #run: PtyRun | undefined;
  #dataListener: ((data: string) => void) | undefined;
  #exitListener: ((event: PtyExitEvent) => void) | undefined;

  get activeRunCount(): number {
    return this.#run === undefined ? 0 : 1;
  }

  listActiveRunIds(): string[] {
    return this.#run === undefined ? [] : [this.#run.id];
  }

  hasActiveRun(runId: string): boolean {
    return this.#run?.id === runId;
  }

  start(
    request: StartPtyRequest,
    listeners: StartPtyListeners = {}
  ): PtyRun {
    this.lastStartRequest = request;
    if (this.startError !== undefined) {
      throw this.startError;
    }
    const run = {
      id: request.id ?? crypto.randomUUID(),
      pid: 4_242,
      unsubscribeData: () => {
        this.#dataListener = undefined;
      },
      unsubscribeExit: () => {
        this.#exitListener = undefined;
      }
    };
    this.#run = run;
    this.#dataListener = listeners.onData;
    this.#exitListener = listeners.onExit;
    if (this.exitDuringStart) {
      this.#run = undefined;
      this.#exitListener?.({
        runId: run.id,
        exitCode: 0,
        signal: undefined
      });
    }
    return run;
  }

  onData(runId: string, listener: (data: string) => void): () => void {
    this.#assertRun(runId);
    this.#dataListener = listener;
    return () => {
      if (this.#dataListener === listener) {
        this.#dataListener = undefined;
      }
    };
  }

  onExit(
    runId: string,
    listener: (event: PtyExitEvent) => void
  ): () => void {
    this.#assertRun(runId);
    this.#exitListener = listener;
    return () => {
      if (this.#exitListener === listener) {
        this.#exitListener = undefined;
      }
    };
  }

  async stop(runId: string, reason: string): Promise<void> {
    this.#assertRun(runId);
    this.stopCalls.push({ runId, reason });
    if (this.stopError !== undefined) {
      throw this.stopError;
    }

    const listener = this.#exitListener;
    this.#run = undefined;
    listener?.({
      runId,
      exitCode: 0,
      signal: undefined
    });
  }

  async shutdownAll(request: {
    reason: string;
    gracefulDeadlineMs: number;
  }): Promise<{
    reason: string;
    gracefulDeadlineMs: number;
    runs: Array<{
      runId: string;
      rootPid: number;
      outcome: 'graceful';
      exitCode: number;
      signal: null;
      survivingPids: [];
    }>;
  }> {
    const runId = this.#assertRunId();
    const rootPid = this.#run!.pid;
    const listener = this.#exitListener;
    this.#run = undefined;
    listener?.({
      runId,
      exitCode: 0,
      signal: undefined
    });
    return {
      ...request,
      runs: [
        {
          runId,
          rootPid,
          outcome: 'graceful',
          exitCode: 0,
          signal: null,
          survivingPids: []
        }
      ]
    };
  }

  emitData(data: string): void {
    this.#dataListener?.(data);
  }

  #assertRunId(): string {
    if (this.#run === undefined) {
      throw new Error('No fake PTY is active');
    }
    return this.#run.id;
  }

  #assertRun(runId: string): void {
    expect(runId).toBe(this.#assertRunId());
  }
}

class MultiRunPtyManager {
  #nextPid = 5_000;
  readonly stopCalls: Array<{ runId: string; reason: string }> = [];
  readonly shutdownCalls: Array<{
    reason: 'app-shutdown';
    gracefulDeadlineMs: number;
  }> = [];
  onShutdown: (() => void) | undefined;
  failNextShutdownWith: PtyManagerError | undefined;
  duplicateFirstShutdownReport = false;
  #pendingShutdownRuns: Array<{
    runId: string;
    rootPid: number;
    outcome: 'forced';
    exitCode: number;
    signal: null;
    survivingPids: [];
  }> = [];
  readonly #runs = new Map<
    string,
    {
      run: PtyRun;
      dataListener?: (data: string) => void;
      exitListener?: (event: PtyExitEvent) => void;
    }
  >();

  get activeRunCount(): number {
    return this.#runs.size;
  }

  listActiveRunIds(): string[] {
    return [...this.#runs.keys()];
  }

  hasActiveRun(runId: string): boolean {
    return this.#runs.has(runId);
  }

  start(
    request: StartPtyRequest,
    listeners: StartPtyListeners = {}
  ): PtyRun {
    const runId = request.id ?? crypto.randomUUID();
    const run: PtyRun = {
      id: runId,
      pid: this.#nextPid++,
      unsubscribeData: () => {
        const current = this.#runs.get(runId);
        if (current !== undefined) {
          current.dataListener = undefined;
        }
      },
      unsubscribeExit: () => {
        const current = this.#runs.get(runId);
        if (current !== undefined) {
          current.exitListener = undefined;
        }
      }
    };
    const entry = {
      run,
      dataListener: listeners.onData,
      exitListener: listeners.onExit
    };
    this.#runs.set(runId, entry);
    return run;
  }

  async stop(runId: string, reason = 'test-stop'): Promise<void> {
    const entry = this.#runs.get(runId);
    if (entry === undefined) {
      throw new Error(`Unknown fake PTY: ${runId}`);
    }
    this.stopCalls.push({ runId, reason });
    this.#runs.delete(runId);
    entry.exitListener?.({
      runId,
      exitCode: 0,
      signal: undefined
    });
  }

  async shutdownAll(request: {
    reason: 'app-shutdown';
    gracefulDeadlineMs: number;
  }): Promise<{
    reason: 'app-shutdown';
    gracefulDeadlineMs: number;
    runs: Array<{
      runId: string;
      rootPid: number;
      outcome: 'graceful' | 'forced';
      exitCode: number;
      signal: null;
      survivingPids: [];
    }>;
  }> {
    this.shutdownCalls.push(request);
    this.onShutdown?.();
    const entries = [...this.#runs.entries()];
    if (entries.length === 0 && this.#pendingShutdownRuns.length !== 0) {
      const runs = this.#pendingShutdownRuns;
      this.#pendingShutdownRuns = [];
      return {
        ...request,
        runs
      };
    }
    const forced = this.failNextShutdownWith !== undefined;
    const runs = entries.map(([runId, entry]) => ({
      runId,
      rootPid: entry.run.pid,
      outcome: forced
        ? ('forced' as const)
        : ('graceful' as const),
      exitCode: forced ? 1 : 0,
      signal: null,
      survivingPids: [] as []
    }));
    for (const [runId, entry] of entries) {
      this.#runs.delete(runId);
      entry.exitListener?.({
        runId,
        exitCode: 0,
        signal: undefined
      });
    }
    if (this.failNextShutdownWith !== undefined) {
      const failure = this.failNextShutdownWith;
      this.failNextShutdownWith = undefined;
      this.#pendingShutdownRuns = runs.map((run) => ({
        ...run,
        outcome: 'forced'
      }));
      throw failure;
    }
    if (
      this.duplicateFirstShutdownReport &&
      runs.length > 1 &&
      runs[0] !== undefined
    ) {
      return {
        ...request,
        runs: [runs[0], runs[0]]
      };
    }
    return {
      ...request,
      runs
    };
  }

  emitData(runId: string, data: string): void {
    const entry = this.#runs.get(runId);
    if (entry === undefined) {
      throw new Error(`Unknown fake PTY: ${runId}`);
    }
    entry.dataListener?.(data);
  }
}

class FakeWebContents implements WebContentsBoundary {
  readonly messages: Array<{ channel: string; payload: unknown }> = [];

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(channel: string, payload: unknown): void {
    this.messages.push({ channel, payload });
  }
}
