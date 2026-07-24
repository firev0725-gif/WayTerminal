import { describe, expect, test, vi } from 'vitest';

import {
  createTerminalApi,
  type IpcRendererBoundary,
  type IpcRendererListener
} from '../src-preload/terminal-api';
import { terminalChannels } from '../src-shared/terminal-contract';

describe('preload terminal API', () => {
  test('start uses only the typed terminal channel and validates its response', async () => {
    const runId = crypto.randomUUID();
    const invoke = vi.fn(async () => ({
      ok: true,
      value: {
        runId,
        pid: 42
      }
    }));
    const ipcRenderer = createIpcRenderer({ invoke });

    const result = await createTerminalApi(ipcRenderer).start({
      cols: 80,
      rows: 24
    });

    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      terminalChannels.start,
      {
        cols: 80,
        rows: 24,
        shellProfileId: 'powershell-7'
      }
    );
    expect(result).toEqual({
      ok: true,
      value: {
        runId,
        pid: 42
      }
    });
  });

  test('data subscriptions validate payloads and remove the exact listener', () => {
    const listeners = new Map<string, IpcRendererListener>();
    const removed: IpcRendererListener[] = [];
    const ipcRenderer = createIpcRenderer({
      on: (channel, listener) => {
        listeners.set(channel, listener);
      },
      removeListener: (_channel, listener) => {
        removed.push(listener);
      }
    });
    const onData = vi.fn();
    const unsubscribe = createTerminalApi(ipcRenderer).onData(onData);
    const listener = listeners.get(terminalChannels.data);
    const event = {
      runId: crypto.randomUUID(),
      data: 'PowerShell output'
    };

    expect(listener).toBeDefined();
    listener?.({}, event);
    unsubscribe();

    expect(onData).toHaveBeenCalledExactlyOnceWith(event);
    expect(removed).toEqual([listener]);
  });
});

function createIpcRenderer(
  overrides: Partial<IpcRendererBoundary>
): IpcRendererBoundary {
  return {
    invoke: async () => {
      throw new Error('Unexpected IPC invoke');
    },
    on: () => undefined,
    removeListener: () => undefined,
    ...overrides
  };
}
