import { describe, expect, test, vi } from 'vitest';

import {
  createTerminalApi,
  type IpcRendererBoundary,
  type IpcRendererListener
} from '../src-preload/terminal-api';
import { terminalChannels } from '../src-shared/terminal-contract';

describe('preload terminal API', () => {
  test('does not expose ad-hoc terminal start or stop commands', () => {
    const api = createTerminalApi(createIpcRenderer({}));

    expect(api).not.toHaveProperty('start');
    expect(api).not.toHaveProperty('stop');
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
      sessionId: crypto.randomUUID(),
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
