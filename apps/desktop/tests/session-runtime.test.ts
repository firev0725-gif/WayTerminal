import { afterEach, describe, expect, test } from 'vitest';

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
import { terminalChannels } from '../src-shared/terminal-contract';

const gateways: PersistenceGateway[] = [];

afterEach(() => {
  for (const gateway of gateways.splice(0)) {
    gateway.close();
  }
});

describe('SessionRuntime', () => {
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

    await runtime.shutdownAll('window-close');

    expect(pty.activeRunCount).toBe(0);
    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      stopReason: 'window-close'
    });
  });

  test('shutdown retries an already-stopping Run without rewriting its reason', async () => {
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

    await runtime.shutdownAll('window-close');

    expect(persistence.getLatestRun(sessionId)).toMatchObject({
      status: 'exited',
      stopReason: 'renderer-request'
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
  ownership = new RunOwnershipRegistry()
): SessionRuntime {
  return new SessionRuntime(
    persistence,
    pty as unknown as PtyManager,
    ownership
  );
}

class FakePtyManager {
  readonly stopCalls: Array<{ runId: string; reason: string }> = [];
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

  async stop(runId: string): Promise<void> {
    const entry = this.#runs.get(runId);
    if (entry === undefined) {
      throw new Error(`Unknown fake PTY: ${runId}`);
    }
    this.#runs.delete(runId);
    entry.exitListener?.({
      runId,
      exitCode: 0,
      signal: undefined
    });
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
