import { describe, expect, test } from 'vitest';

import {
  registerUiIpcHandlers,
  type UiIpcMainBoundary,
  type UiInvokeEvent,
  type UiWindowTarget
} from '../src-main/ipc/ui-ipc';
import { titleBarOverlays } from '../src-main/window/create-main-window';
import {
  uiApplyThemeResultSchema,
  uiChannels
} from '../src-shared/ui-contract';

describe('ui IPC handlers', () => {
  test('applies the requested theme overlay to the live window', async () => {
    const ipcMain = new FakeIpcMain();
    const window = new FakeWindow();
    const unregister = registerUiIpcHandlers({
      ipcMain,
      getWindow: () => window
    });

    expect(
      uiApplyThemeResultSchema.parse(
        await ipcMain.invoke({ theme: 'dark' })
      )
    ).toEqual({ ok: true });
    expect(window.overlays).toEqual([titleBarOverlays.dark]);

    unregister();
    await expect(ipcMain.invoke({ theme: 'dark' })).rejects.toThrow(
      /No handler/
    );
  });

  test('reports WINDOW_UNAVAILABLE without a live window', async () => {
    const ipcMain = new FakeIpcMain();
    registerUiIpcHandlers({ ipcMain, getWindow: () => null });

    expect(await ipcMain.invoke({ theme: 'light' })).toEqual({
      ok: false,
      error: {
        code: 'WINDOW_UNAVAILABLE',
        message: expect.any(String)
      }
    });
  });

  test('rejects an invalid payload without touching the window', async () => {
    const ipcMain = new FakeIpcMain();
    const window = new FakeWindow();
    registerUiIpcHandlers({ ipcMain, getWindow: () => window });

    expect(await ipcMain.invoke({ theme: 'solarized' })).toEqual({
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: expect.any(String)
      }
    });
    expect(window.overlays).toEqual([]);
  });
});

type FakeListener = (
  event: UiInvokeEvent,
  payload: unknown
) => Promise<unknown> | unknown;

class FakeIpcMain implements UiIpcMainBoundary {
  readonly #listeners = new Map<string, FakeListener>();

  handle(channel: string, listener: FakeListener): void {
    this.#listeners.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.#listeners.delete(channel);
  }

  async invoke(payload: unknown): Promise<unknown> {
    const listener = this.#listeners.get(uiChannels.applyTheme);
    if (listener === undefined) {
      throw new Error(`No handler registered for ${uiChannels.applyTheme}`);
    }
    return await listener(
      {
        sender: {
          id: 1,
          isDestroyed: () => false,
          send: () => undefined
        }
      },
      payload
    );
  }
}

class FakeWindow implements UiWindowTarget {
  readonly overlays: Array<{
    color?: string;
    symbolColor?: string;
    height?: number;
  }> = [];

  isDestroyed(): boolean {
    return false;
  }

  setTitleBarOverlay(options: {
    color?: string;
    symbolColor?: string;
    height?: number;
  }): void {
    this.overlays.push(options);
  }
}
