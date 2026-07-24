import { afterEach, describe, expect, test } from 'vitest';

import { PtyManager } from '../src-main/pty/pty-manager';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';

const managers: PtyManager[] = [];

afterEach(async () => {
  await Promise.all(
    managers.splice(0).map(async (manager) => {
      await manager.shutdownAll('test-cleanup');
    })
  );
});

describe('PtyManager', () => {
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
    const manager = new PtyManager();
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

    await manager.shutdownAll('test-request');

    expect({
      shellAlive: isProcessAlive(run.pid),
      childAlive: isProcessAlive(childPid)
    }).toEqual({
      shellAlive: false,
      childAlive: false
    });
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
