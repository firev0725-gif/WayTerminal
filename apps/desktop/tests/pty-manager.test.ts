import { afterEach, describe, expect, test } from 'vitest';

import { PtyManager } from '../src-main/pty/pty-manager';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

const managers: PtyManager[] = [];

afterEach(async () => {
  await Promise.all(
    managers.splice(0).map(async (manager) => {
      await manager.shutdownAll({
        reason: 'test-cleanup',
        gracefulDeadlineMs: 0
      });
    })
  );
});

describe('PtyManager', () => {
  test('batch shutdown interrupts every Run before one shared graceful deadline', async () => {
    const processes = new InMemoryPtyProcesses();
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline
    });
    const first = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    const second = manager.start({
      id: 'run-2',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    const report = await manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(processes.interrupts).toEqual([
      { pid: first.pid, data: '\u0003' },
      { pid: second.pid, data: '\u0003' }
    ]);
    expect(deadline.durations).toEqual([1_250]);
    expect(deadline.cancelCount).toBe(1);
    expect(processTrees.forceTerminateCalls).toEqual([]);
    expect(report.runs).toEqual([
      {
        runId: first.id,
        rootPid: first.pid,
        outcome: 'graceful',
        exitCode: 0,
        signal: null,
        survivingPids: []
      },
      {
        runId: second.id,
        rootPid: second.pid,
        outcome: 'graceful',
        exitCode: 0,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('a child that outlives a graceful root exit is still force-terminated', async () => {
    const processes = new InMemoryPtyProcesses();
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline
    });
    const run = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);

    const report = await manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });

    expect(processTreeForceTargets(processTrees)).toEqual([8_101]);
    expect(report.runs).toEqual([
      {
        runId: run.id,
        rootPid: run.pid,
        outcome: 'forced',
        exitCode: 0,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('a failed graceful interrupt is observable and falls through to verified force cleanup', async () => {
    const logs: StructuredLogEntry[] = [];
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(
      {
        write(entry) {
          logs.push(entry);
        }
      },
      {
        spawnPty: () => processes.spawn(),
        processTrees,
        deadline
      }
    );
    const run = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);
    processes.failWritesFor(run.pid);

    const shutdown = manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    await deadline.elapse();
    const report = await shutdown;

    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'pty.shutdown.graceful_interrupt.failed',
        runId: run.id,
        context: expect.objectContaining({
          rootPid: run.pid
        })
      })
    );
    expect(processTrees.forceTerminateCalls).toEqual([run.pid]);
    expect(report.runs[0]).toMatchObject({
      runId: run.id,
      outcome: 'forced',
      survivingPids: []
    });
  });

  test('a Run that ignores Ctrl+C is force-terminated and its known tree is verified', async () => {
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline
    });
    const run = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);

    const shutdown = manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    await deadline.elapse();
    const report = await shutdown;

    expect(processes.interrupts).toEqual([
      { pid: run.pid, data: '\u0003' }
    ]);
    expect(processTrees.captureCalls).toEqual([
      run.pid,
      run.pid
    ]);
    expect(processTrees.forceTerminateCalls).toEqual([run.pid]);
    expect(processTrees.findAliveCalls).toEqual([
      [run.pid, 8_101],
      [run.pid, 8_101]
    ]);
    expect(report.runs).toEqual([
      {
        runId: run.id,
        rootPid: run.pid,
        outcome: 'forced',
        exitCode: 1,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('a surviving known PID fails shutdown with exact process-tree context', async () => {
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline
    });
    const run = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);
    processTrees.surviveForce(8_101);

    const shutdown = manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    await deadline.elapse();

    await expect(shutdown).rejects.toMatchObject({
      name: 'PtyManagerError',
      code: 'PROCESS_TREE_KILL_FAILED',
      processTreeFailures: [
        {
          runId: run.id,
          rootPid: run.pid,
          survivingPids: [8_101]
        }
      ]
    });
  });

  test('process-tree capture failures identify the exact Run and shutdown stage', async () => {
    const logs: StructuredLogEntry[] = [];
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const failure = new Error('CIM capture unavailable');
    processTrees.captureFailure = failure;
    const manager = new PtyManager(
      {
        write(entry) {
          logs.push(entry);
        }
      },
      {
        spawnPty: () => processes.spawn(),
        processTrees,
        deadline: new ManualShutdownDeadline()
      }
    );
    const run = manager.start({
      id: 'run-capture-failure',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    await expect(
      manager.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      code: 'PROCESS_TREE_KILL_FAILED',
      shutdownStageFailures: [
        {
          runId: run.id,
          rootPid: run.pid,
          stage: 'initial-capture'
        }
      ]
    });
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'pty.shutdown.stage.failed',
        runId: run.id,
        context: expect.objectContaining({
          rootPid: run.pid,
          stage: 'initial-capture',
          reason: 'app-shutdown'
        })
      })
    );

  });

  test('grace-verification failure retains a child tree after the root PTY exits', async () => {
    const processes = new InMemoryPtyProcesses();
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    processTrees.findAliveFailure = new Error(
      'process verification unavailable'
    );
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline: new ManualShutdownDeadline()
    });
    const run = manager.start({
      id: 'run-grace-verification-failure',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);

    await expect(
      manager.shutdownAll({
        reason: 'app-shutdown',
        gracefulDeadlineMs: 1_250
      })
    ).rejects.toMatchObject({
      code: 'PROCESS_TREE_KILL_FAILED',
      shutdownStageFailures: [
        {
          runId: run.id,
          rootPid: run.pid,
          stage: 'grace-verification'
        }
      ]
    });
    expect(manager.activeRunCount).toBe(0);

    processTrees.findAliveFailure = undefined;
    const retry = await manager.shutdownAll({
      reason: 'app-shutdown-retry',
      gracefulDeadlineMs: 1_250
    });

    expect(retry.runs).toEqual([
      expect.objectContaining({
        runId: run.id,
        rootPid: run.pid,
        outcome: 'forced',
        survivingPids: []
      })
    ]);
    expect(processTrees.forceTerminateCalls).toContain(8_101);
  });

  test('force-termination failures identify the exact Run and shutdown stage', async () => {
    const logs: StructuredLogEntry[] = [];
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    processTrees.forceTerminateFailure = new Error(
      'taskkill unavailable'
    );
    const manager = new PtyManager(
      {
        write(entry) {
          logs.push(entry);
        }
      },
      {
        spawnPty: () => processes.spawn(),
        processTrees,
        deadline
      }
    );
    const run = manager.start({
      id: 'run-force-failure',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);

    const shutdown = manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    await deadline.elapse();

    await expect(shutdown).rejects.toMatchObject({
      code: 'PROCESS_TREE_KILL_FAILED',
      shutdownStageFailures: [
        {
          runId: run.id,
          rootPid: run.pid,
          stage: 'force-terminate'
        }
      ]
    });
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'pty.shutdown.stage.failed',
        runId: run.id,
        context: expect.objectContaining({
          rootPid: run.pid,
          stage: 'force-terminate'
        })
      })
    );

    processes.emitExitIfKnown(run.pid, 1);
    processTrees.forceTerminateFailure = undefined;
    const retry = await manager.shutdownAll({
      reason: 'app-shutdown-retry',
      gracefulDeadlineMs: 1_250
    });

    expect(retry.runs).toEqual([
      expect.objectContaining({
        runId: run.id,
        outcome: 'forced',
        survivingPids: []
      })
    ]);
    expect(processTrees.forceTerminateCalls).toContain(8_101);
  });

  test('retry preserves and cleans a failed process tree after its root PTY exited', async () => {
    const processes = new InMemoryPtyProcesses(false);
    const processTrees = new InMemoryProcessTreeAdapter(processes);
    const deadline = new ManualShutdownDeadline();
    const manager = new PtyManager(undefined, {
      spawnPty: () => processes.spawn(),
      processTrees,
      deadline
    });
    const run = manager.start({
      id: 'run-1',
      executable: 'in-memory',
      args: [],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    processTrees.addChild(run.pid, 8_101);
    processTrees.surviveForce(8_101);

    const firstAttempt = manager.shutdownAll({
      reason: 'app-shutdown',
      gracefulDeadlineMs: 1_250
    });
    await deadline.elapse();
    await expect(firstAttempt).rejects.toMatchObject({
      code: 'PROCESS_TREE_KILL_FAILED'
    });

    processTrees.stopSurviving(8_101);
    const report = await manager.shutdownAll({
      reason: 'app-shutdown-retry',
      gracefulDeadlineMs: 1_250
    });

    expect(processTrees.forceTerminateCalls).toEqual([
      run.pid,
      8_101
    ]);
    expect(report.runs).toEqual([
      {
        runId: run.id,
        rootPid: run.pid,
        outcome: 'forced',
        exitCode: 1,
        signal: null,
        survivingPids: []
      }
    ]);
  });

  test('invalid initial dimensions fail before spawning a process', () => {
    const logs: StructuredLogEntry[] = [];
    const manager = new PtyManager({
      write: (entry) => {
        logs.push(entry);
      }
    });
    managers.push(manager);

    expect(() =>
      manager.start({
        executable: 'pwsh.exe',
        args: ['-NoLogo', '-NoProfile'],
        cwd: process.cwd(),
        cols: 0,
        rows: 24
      })
    ).toThrow(
      expect.objectContaining({
        name: 'PtyManagerError',
        code: 'INVALID_DIMENSIONS'
      })
    );
    expect(logs.at(-1)).toMatchObject({
      event: 'pty.start.failed',
      runId: expect.any(String),
      error: {
        name: 'PtyManagerError'
      }
    });
  });

  test('a caller can run a PowerShell command and observe its output', async () => {
    const manager = new PtyManager();
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    const marker = `WAYTERMINAL_READY_${crypto.randomUUID()}`;
    const output = waitForOutput(manager, run.id, marker);

    manager.write(run.id, `Write-Output '${marker}'\r`);

    await expect(output).resolves.toContain(marker);
  });

  test('Ctrl+C interrupts a foreground command without breaking UTF-8 input', async () => {
    const manager = new PtyManager();
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    const sleeping = waitForOutput(manager, run.id, 'WAYTERMINAL_SLEEPING');
    manager.write(
      run.id,
      "Write-Output 'WAYTERMINAL_SLEEPING'; Start-Sleep -Seconds 30\r"
    );
    await sleeping;
    await new Promise((resolve) => setTimeout(resolve, 300));

    const interrupted = waitForOutput(
      manager,
      run.id,
      /PS [^\r\n>]*>/u
    );
    manager.write(run.id, '\u0003');
    await interrupted;
    const marker = `中文输入_${crypto.randomUUID()}`;
    const output = waitForOutput(manager, run.id, marker);
    manager.write(run.id, `Write-Output '${marker}'\r`);

    await expect(output).resolves.toContain(marker);
  });

  test('a caller receives a typed error for invalid terminal dimensions', () => {
    const manager = new PtyManager();
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    let thrown: unknown;
    try {
      manager.resize(run.id, 0, 24);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      name: 'PtyManagerError',
      code: 'INVALID_DIMENSIONS'
    });
  });

  test('shutdown waits until the PowerShell process tree has exited', async () => {
    const logs: StructuredLogEntry[] = [];
    const manager = new PtyManager({
      write: (entry) => {
        logs.push(entry);
      }
    });
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    const childPidOutput = waitForOutput(
      manager,
      run.id,
      /WAYTERMINAL_CHILD_PID=\d+/u
    );
    manager.write(
      run.id,
      [
        "$child = Start-Process -FilePath 'pwsh.exe'",
        "-ArgumentList @('-NoLogo','-NoProfile','-Command','Start-Sleep -Seconds 60')",
        "-NoNewWindow -PassThru;",
        "Write-Output ('WAYTERMINAL_CHILD_PID=' + $child.Id)\r"
      ].join(' ')
    );

    const output = await childPidOutput;
    const childPid = parseChildPid(output);
    expect(isProcessAlive(childPid)).toBe(true);

    await manager.shutdownAll({
      reason: 'test-request',
      gracefulDeadlineMs: 0
    });

    expect({
      shellAlive: isProcessAlive(run.pid),
      childAlive: isProcessAlive(childPid)
    }).toEqual({
      shellAlive: false,
      childAlive: false
    });
    const forceLog = logs.find(
      ({ event }) => event === 'pty.shutdown.force_tree.started'
    );
    expect(
      String(forceLog?.context.knownPids)
        .split(',')
        .map((pid) => Number.parseInt(pid, 10))
    ).toEqual(expect.arrayContaining([run.pid, childPid]));
  });

  test('a caller observes one exit event with the PowerShell exit code', async () => {
    const manager = new PtyManager();
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    const exitEvents: Array<{
      runId: string;
      exitCode: number;
      signal?: number;
    }> = [];
    const exited = new Promise<void>((resolve) => {
      manager.onExit(run.id, (event) => {
        exitEvents.push(event);
        resolve();
      });
    });

    manager.write(run.id, 'exit 7\r');
    await exited;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(exitEvents).toEqual([
      {
        runId: run.id,
        exitCode: 7,
        signal: undefined
      }
    ]);
  });

  test('an initial exit observer cannot miss a process that exits immediately', async () => {
    const manager = new PtyManager();
    managers.push(manager);
    const exitEvents: Array<{
      runId: string;
      exitCode: number;
      signal?: number;
    }> = [];
    let resolveExit: () => void = () => undefined;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const run = manager.start(
      {
        executable: 'pwsh.exe',
        args: ['-NoLogo', '-NoProfile', '-Command', 'exit 9'],
        cwd: process.cwd(),
        cols: 80,
        rows: 24
      },
      {
        onExit(event) {
          exitEvents.push(event);
          resolveExit();
        }
      }
    );

    await Promise.race([
      exited,
      new Promise<never>((_resolve, reject) => {
        setTimeout(
          () => reject(new Error('Immediate PTY exit was not observed')),
          5_000
        );
      })
    ]);

    expect(exitEvents).toEqual([
      {
        runId: run.id,
        exitCode: 9,
        signal: undefined
      }
    ]);
    expect(manager.hasActiveRun(run.id)).toBe(false);
  });

  test('stopping an already exited run fails with UNKNOWN_RUN', async () => {
    const manager = new PtyManager();
    managers.push(manager);

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });

    await manager.stop(run.id, 'test-request');

    await expect(
      manager.stop(run.id, 'duplicate-test-request')
    ).rejects.toMatchObject({
      name: 'PtyManagerError',
      code: 'UNKNOWN_RUN'
    });
  });

  test('the lifecycle is traceable without recording terminal content', async () => {
    const logs: StructuredLogEntry[] = [];
    const manager = new PtyManager({
      write: (entry) => {
        logs.push(entry);
      }
    });
    managers.push(manager);
    const secret = `DO_NOT_LOG_${crypto.randomUUID()}`;

    const run = manager.start({
      executable: 'pwsh.exe',
      args: ['-NoLogo', '-NoProfile'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24
    });
    manager.write(run.id, `Write-Output '${secret}'\r`);
    manager.resize(run.id, 90, 30);
    await manager.stop(run.id, 'traceability-test');

    expect(logs.map(({ event }) => event)).toEqual([
      'pty.start.succeeded',
      'pty.write.succeeded',
      'pty.resize.succeeded',
      'pty.stop.started',
      'pty.exit.observed',
      'pty.stop.succeeded'
    ]);
    expect(
      logs.every(
        (entry) =>
          entry.runId === run.id &&
          typeof entry.durationMs === 'number'
      )
    ).toBe(true);
    expect(logs[0]?.context).toMatchObject({
      term: 'xterm-256color',
      colorTerm: 'truecolor',
      termProgram: 'WayTerminal'
    });
    // WayTerminal declares emulator capabilities only, so there is no
    // agent-specific renderer mode of its own left to report.
    expect(logs[0]?.context).not.toHaveProperty('grokScreenMode');
    expect(JSON.stringify(logs)).not.toContain(secret);
  });

  test('a spawn failure is typed and recorded with structured context', () => {
    const logs: StructuredLogEntry[] = [];
    const manager = new PtyManager({
      write: (entry) => {
        logs.push(entry);
      }
    });
    managers.push(manager);

    let thrown: unknown;
    try {
      manager.start({
        executable: 'wayterminal-command-that-does-not-exist.exe',
        args: [],
        cwd: process.cwd(),
        cols: 80,
        rows: 24
      });
    } catch (error) {
      thrown = error;
    }

    expect({
      thrown,
      log: logs.at(-1)
    }).toMatchObject({
      thrown: {
        name: 'PtyManagerError',
        code: 'PTY_SPAWN_FAILED'
      },
      log: {
        level: 'error',
        component: 'pty-manager',
        event: 'pty.start.failed',
        runId: expect.any(String),
        durationMs: expect.any(Number),
        context: {
          executable: 'wayterminal-command-that-does-not-exist.exe',
          cwd: process.cwd()
        },
        error: {
          name: expect.any(String),
          message: expect.any(String)
        }
      }
    });
  });
});

function waitForOutput(
  manager: PtyManager,
  runId: string,
  expected: string | RegExp
): Promise<string> {
  return new Promise((resolve, reject) => {
    let received = '';
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(
        new Error(
          `Timed out waiting for terminal output: ${expected}; received=${JSON.stringify(received.slice(-2_000))}`
        )
      );
    }, 10_000);

    const unsubscribe = manager.onData(runId, (chunk) => {
      received += chunk;
      const found =
        typeof expected === 'string'
          ? received.includes(expected)
          : expected.test(received);
      if (found) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(received);
      }
    });
  });
}

function parseChildPid(output: string): number {
  const match = /WAYTERMINAL_CHILD_PID=(\d+)/u.exec(output);
  if (match?.[1] === undefined) {
    throw new Error(`PowerShell did not report a child PID: ${output}`);
  }

  return Number.parseInt(match[1], 10);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ESRCH'
    ) {
      return false;
    }

    throw error;
  }
}

class InMemoryPtyProcesses {
  readonly interrupts: Array<{ pid: number; data: string }> = [];
  readonly #processes: InMemoryPtyProcess[] = [];
  readonly #exitListeners = new Set<(pid: number) => void>();
  readonly #failedWritePids = new Set<number>();
  #nextPid = 8_000;

  constructor(
    private readonly exitAfterAllInterrupts = true
  ) {}

  spawn(): InMemoryPtyProcess {
    const process = new InMemoryPtyProcess(
      this.#nextPid++,
      (pid, data) => {
        if (this.#failedWritePids.has(pid)) {
          throw new Error(`Injected PTY write failure for PID ${pid}`);
        }
        this.interrupts.push({ pid, data });
        if (
          this.exitAfterAllInterrupts &&
          data === '\u0003' &&
          this.interrupts.length === this.#processes.length
        ) {
          for (const current of this.#processes) {
            current.emitExit(0);
          }
        }
      },
      (pid) => {
        for (const listener of this.#exitListeners) {
          listener(pid);
        }
      }
    );
    this.#processes.push(process);
    return process;
  }

  onExit(listener: (pid: number) => void): void {
    this.#exitListeners.add(listener);
  }

  failWritesFor(pid: number): void {
    this.#failedWritePids.add(pid);
  }

  emitExit(pid: number, exitCode: number): void {
    const process = this.#processes.find(
      (candidate) => candidate.pid === pid
    );
    if (process === undefined) {
      throw new Error(`Unknown in-memory PID: ${pid}`);
    }
    process.emitExit(exitCode);
  }

  emitExitIfKnown(pid: number, exitCode: number): void {
    const process = this.#processes.find(
      (candidate) => candidate.pid === pid
    );
    process?.emitExit(exitCode);
  }
}

class InMemoryPtyProcess {
  #exitListener:
    | ((event: { exitCode: number; signal?: number }) => void)
    | undefined;
  #exited = false;

  constructor(
    readonly pid: number,
    private readonly onWrite: (pid: number, data: string) => void,
    private readonly onProcessExit: (pid: number) => void
  ) {}

  onData(): { dispose(): void } {
    return {
      dispose: () => undefined
    };
  }

  onExit(
    listener: (event: {
      exitCode: number;
      signal?: number;
    }) => void
  ): { dispose(): void } {
    this.#exitListener = listener;
    return {
      dispose: () => {
        this.#exitListener = undefined;
      }
    };
  }

  write(data: string): void {
    this.onWrite(this.pid, data);
  }

  resize(): void {}

  kill(): void {
    this.emitExit(0);
  }

  emitExit(exitCode: number): void {
    if (this.#exited) {
      return;
    }
    this.#exited = true;
    this.onProcessExit(this.pid);
    this.#exitListener?.({
      exitCode,
      signal: undefined
    });
  }
}

class InMemoryProcessTreeAdapter {
  readonly captureCalls: number[] = [];
  readonly forceTerminateCalls: number[] = [];
  readonly findAliveCalls: number[][] = [];
  readonly #trees = new Map<number, number[]>();
  readonly #alive = new Set<number>();
  readonly #surviveForce = new Set<number>();
  captureFailure: Error | undefined;
  forceTerminateFailure: Error | undefined;
  findAliveFailure: Error | undefined;

  constructor(
    private readonly processes: InMemoryPtyProcesses
  ) {
    processes.onExit((pid) => {
      this.#alive.delete(pid);
    });
  }

  addChild(rootPid: number, childPid: number): void {
    const tree = this.#trees.get(rootPid) ?? [rootPid];
    tree.push(childPid);
    this.#trees.set(rootPid, tree);
    this.#alive.add(rootPid);
    this.#alive.add(childPid);
  }

  surviveForce(pid: number): void {
    this.#surviveForce.add(pid);
  }

  stopSurviving(pid: number): void {
    this.#surviveForce.delete(pid);
  }

  async capture(rootPid: number): Promise<number[]> {
    this.captureCalls.push(rootPid);
    if (this.captureFailure !== undefined) {
      throw this.captureFailure;
    }
    return [...(this.#trees.get(rootPid) ?? [rootPid])];
  }

  async forceTerminate(rootPid: number): Promise<void> {
    this.forceTerminateCalls.push(rootPid);
    if (this.forceTerminateFailure !== undefined) {
      throw this.forceTerminateFailure;
    }
    for (const pid of this.#trees.get(rootPid) ?? [rootPid]) {
      if (!this.#surviveForce.has(pid)) {
        this.#alive.delete(pid);
      }
    }
    this.processes.emitExitIfKnown(rootPid, 1);
  }

  async findAlive(pids: readonly number[]): Promise<number[]> {
    this.findAliveCalls.push([...pids]);
    if (this.findAliveFailure !== undefined) {
      throw this.findAliveFailure;
    }
    return pids.filter((pid) => this.#alive.has(pid));
  }
}

class ManualShutdownDeadline {
  readonly durations: number[] = [];
  cancelCount = 0;
  #resolve: (() => void) | undefined;

  create(durationMs: number): {
    elapsed: Promise<void>;
    cancel(): void;
  } {
    this.durations.push(durationMs);
    const elapsed = new Promise<void>((resolve) => {
      this.#resolve = resolve;
    });
    return {
      elapsed,
      cancel: () => {
        this.cancelCount += 1;
      }
    };
  }

  async elapse(): Promise<void> {
    for (
      let attempt = 0;
      this.#resolve === undefined && attempt < 10;
      attempt += 1
    ) {
      await Promise.resolve();
    }
    if (this.#resolve === undefined) {
      throw new Error('No shutdown deadline is active');
    }
    this.#resolve();
  }
}

function processTreeForceTargets(
  adapter: InMemoryProcessTreeAdapter
): number[] {
  return adapter.forceTerminateCalls;
}
