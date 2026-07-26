import { afterEach, describe, expect, test } from 'vitest';

import {
  registerTerminalIpcHandlers,
  type IpcMainBoundary,
  type TerminalInvokeEvent,
  type WebContentsBoundary
} from '../src-main/ipc/terminal-ipc';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { PtyManager } from '../src-main/pty/pty-manager';
import { RunOwnershipRegistry } from '../src-main/runtime/run-ownership';
import { resolveShellLaunch } from '../src-main/shell/resolve-shell';
import {
  terminalChannels,
  terminalEmptyResultSchema
} from '../src-shared/terminal-contract';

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

describe('terminal IPC handlers', () => {
  test('an owning renderer can write to and resize a Session-owned PTY', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(7);
    const manager = new PtyManager();
    const ownership = new RunOwnershipRegistry();
    managers.push(manager);
    const launch = await resolveShellLaunch({
      profileId: 'powershell-7',
      defaultCwd: process.cwd()
    });
    const run = manager.start({
      executable: launch.executablePath,
      args: launch.args,
      cwd: launch.cwd,
      cols: 80,
      rows: 24,
      env: launch.env
    });
    const marker = `WAYTERMINAL_IPC_${crypto.randomUUID()}`;
    const output = waitForPtyOutput(manager, run.id, marker);
    ownership.set(run.id, {
      sessionId: crypto.randomUUID(),
      sender,
      stopReason: null,
      unsubscribeData: () => undefined,
      unsubscribeExit: () => undefined
    });
    const unregister = registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd(),
      ownership
    });

    expect(
      terminalEmptyResultSchema.parse(
        await ipcMain.invoke(terminalChannels.write, sender, {
          runId: run.id,
          data: `Write-Output '${marker}'\r`
        })
      )
    ).toEqual({ ok: true });
    await expect(output).resolves.toContain(marker);

    expect(
      terminalEmptyResultSchema.parse(
        await ipcMain.invoke(terminalChannels.resize, sender, {
          runId: run.id,
          cols: 100,
          rows: 32
        })
      )
    ).toEqual({ ok: true });

    await manager.stop(run.id, 'test-cleanup');
    unregister();
    expect(ownership.getByRunId(run.id)).toBeDefined();
    ownership.delete(run.id);
  });

  test('invalid IPC payloads reach the renderer as typed failures and are logged', async () => {
    const logs: StructuredLogEntry[] = [];
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(11);
    const ownership = new RunOwnershipRegistry();
    const manager = new PtyManager({
      write: (entry) => {
        logs.push(entry);
      }
    });
    managers.push(manager);
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd(),
      ownership,
      logSink: {
        write: (entry) => {
          logs.push(entry);
        }
      }
    });

    const result = terminalEmptyResultSchema.parse(
      await ipcMain.invoke(terminalChannels.write, sender, {
        runId: crypto.randomUUID(),
        data: ''
      })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: expect.stringContaining('terminal:write')
      }
    });
    expect(logs.at(-1)).toMatchObject({
      level: 'error',
      component: 'terminal-ipc',
      event: 'ipc.request.failed',
      context: {
        channel: terminalChannels.write,
        senderId: sender.id
      },
      error: {
        name: expect.any(String),
        message: expect.any(String)
      }
    });
  });

  test('a renderer cannot control a PTY owned by another renderer', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(13);
    const owner = new FakeWebContents(14);
    const manager = new PtyManager();
    const ownership = new RunOwnershipRegistry();
    managers.push(manager);
    const runId = crypto.randomUUID();
    ownership.set(runId, {
      sessionId: crypto.randomUUID(),
      sender: owner,
      stopReason: null,
      unsubscribeData: () => undefined,
      unsubscribeExit: () => undefined
    });
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd(),
      ownership
    });

    const result = terminalEmptyResultSchema.parse(
      await ipcMain.invoke(terminalChannels.write, sender, {
        runId,
        data: 'Get-Location\r'
      })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: expect.stringContaining('does not own')
      }
    });
  });

  test('listShellProfiles returns built-in profile availability', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(17);
    const manager = new PtyManager();
    const ownership = new RunOwnershipRegistry();
    managers.push(manager);
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd(),
      ownership
    });

    const result = await ipcMain.invoke(
      terminalChannels.listShellProfiles,
      sender,
      {}
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        profiles: expect.arrayContaining([
          expect.objectContaining({
            id: 'powershell-7',
            name: 'PowerShell 7',
            available: expect.any(Boolean)
          }),
          expect.objectContaining({
            id: 'cmd',
            name: 'Command Prompt'
          })
        ])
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
    if (this.#handlers.has(channel)) {
      throw new Error(`Duplicate handler: ${channel}`);
    }
    this.#handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel);
  }

  async invoke(
    channel: string,
    sender: WebContentsBoundary,
    payload: unknown
  ): Promise<unknown> {
    const handler = this.#handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`Missing handler: ${channel}`);
    }

    return await handler({ sender }, payload);
  }
}

class FakeWebContents implements WebContentsBoundary {
  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(): void {}
}

function waitForPtyOutput(
  manager: PtyManager,
  runId: string,
  marker: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    let aggregate = '';
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for PTY output: ${marker}`));
    }, 10_000);
    const unsubscribe = manager.onData(runId, (data) => {
      aggregate += data;
      if (aggregate.includes(marker)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(aggregate);
      }
    });
  });
}
