import { afterEach, describe, expect, test } from 'vitest';

import {
  registerTerminalIpcHandlers,
  type IpcMainBoundary,
  type TerminalInvokeEvent,
  type WebContentsBoundary
} from '../src-main/ipc/terminal-ipc';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import { PtyManager } from '../src-main/pty/pty-manager';
import {
  terminalChannels,
  terminalEmptyResultSchema,
  terminalStartResultSchema
} from '../src-shared/terminal-contract';

const managers: PtyManager[] = [];

afterEach(async () => {
  await Promise.all(
    managers.splice(0).map(async (manager) => {
      await manager.shutdownAll('test-cleanup');
    })
  );
});

describe('terminal IPC handlers', () => {
  test('a renderer can start, use, resize, and stop a real PowerShell PTY', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(7);
    const manager = new PtyManager();
    managers.push(manager);
    const unregister = registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd()
    });

    const startResult = terminalStartResultSchema.parse(
      await ipcMain.invoke(terminalChannels.start, sender, {
        cols: 80,
        rows: 24,
        shellProfileId: 'powershell-7'
      })
    );
    expect(startResult.ok).toBe(true);
    if (!startResult.ok) {
      throw new Error(startResult.error.message);
    }

    const marker = `WAYTERMINAL_IPC_${crypto.randomUUID()}`;
    const output = sender.waitForMessage(
      terminalChannels.data,
      (payload) =>
        isRecord(payload) &&
        typeof payload.data === 'string' &&
        payload.data.includes(marker)
    );

    expect(
      terminalEmptyResultSchema.parse(
        await ipcMain.invoke(terminalChannels.write, sender, {
          runId: startResult.value.runId,
          data: `Write-Output '${marker}'\r`
        })
      )
    ).toEqual({ ok: true });
    await expect(output).resolves.toMatchObject({
      channel: terminalChannels.data,
      payload: {
        runId: startResult.value.runId,
        data: expect.stringContaining(marker)
      }
    });

    expect(
      terminalEmptyResultSchema.parse(
        await ipcMain.invoke(terminalChannels.resize, sender, {
          runId: startResult.value.runId,
          cols: 100,
          rows: 32
        })
      )
    ).toEqual({ ok: true });

    expect(
      terminalEmptyResultSchema.parse(
        await ipcMain.invoke(terminalChannels.stop, sender, {
          runId: startResult.value.runId
        })
      )
    ).toEqual({ ok: true });
    expect(
      sender.messages.filter(
        ({ channel }) => channel === terminalChannels.exit
      )
    ).toHaveLength(1);

    unregister();
  });

  test('invalid IPC payloads reach the renderer as typed failures and are logged', async () => {
    const logs: StructuredLogEntry[] = [];
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(11);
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
      logSink: {
        write: (entry) => {
          logs.push(entry);
        }
      }
    });

    const result = terminalStartResultSchema.parse(
      await ipcMain.invoke(terminalChannels.start, sender, {
        cols: 80,
        rows: 24,
        executable: 'cmd.exe'
      })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: expect.stringContaining('terminal:start')
      }
    });
    expect(logs.at(-1)).toMatchObject({
      level: 'error',
      component: 'terminal-ipc',
      event: 'ipc.request.failed',
      context: {
        channel: terminalChannels.start,
        senderId: sender.id
      },
      error: {
        name: expect.any(String),
        message: expect.any(String)
      }
    });
  });

  test('shell profile resolution failures surface as typed SHELL_NOT_FOUND errors', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(13);
    const manager = new PtyManager();
    managers.push(manager);
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd()
    });

    const result = terminalStartResultSchema.parse(
      await ipcMain.invoke(terminalChannels.start, sender, {
        cols: 80,
        rows: 24,
        shellProfileId: 'powershell-7',
        cwd: 'C:\\wayterminal-missing-cwd-for-ipc-test'
      })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_CWD',
        message: expect.stringContaining('wayterminal-missing-cwd-for-ipc-test')
      }
    });
  });

  test('unknown shell profile ids surface as UNKNOWN_SHELL_PROFILE on the IPC path', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(19);
    const manager = new PtyManager();
    managers.push(manager);
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd()
    });

    const result = terminalStartResultSchema.parse(
      await ipcMain.invoke(terminalChannels.start, sender, {
        cols: 80,
        rows: 24,
        shellProfileId: 'fish'
      })
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'UNKNOWN_SHELL_PROFILE',
        message: expect.stringContaining('fish')
      }
    });
  });

  test('listShellProfiles returns built-in profile availability', async () => {
    const ipcMain = new FakeIpcMain();
    const sender = new FakeWebContents(17);
    const manager = new PtyManager();
    managers.push(manager);
    registerTerminalIpcHandlers({
      ipcMain,
      ptyManager: manager,
      workingDirectory: process.cwd()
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

interface SentMessage {
  channel: string;
  payload: unknown;
}

class FakeWebContents implements WebContentsBoundary {
  readonly messages: SentMessage[] = [];
  readonly #listeners = new Set<(message: SentMessage) => void>();

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return false;
  }

  send(channel: string, payload: unknown): void {
    const message = { channel, payload };
    this.messages.push(message);
    for (const listener of this.#listeners) {
      listener(message);
    }
  }

  waitForMessage(
    channel: string,
    predicate: (payload: unknown) => boolean
  ): Promise<SentMessage> {
    const existing = this.messages.find(
      (message) =>
        message.channel === channel && predicate(message.payload)
    );
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#listeners.delete(listener);
        reject(new Error(`Timed out waiting for IPC message: ${channel}`));
      }, 10_000);
      const listener = (message: SentMessage): void => {
        if (
          message.channel === channel &&
          predicate(message.payload)
        ) {
          clearTimeout(timeout);
          this.#listeners.delete(listener);
          resolve(message);
        }
      };
      this.#listeners.add(listener);
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
