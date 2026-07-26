import { describe, expect, test, vi } from 'vitest';

import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import { createUiApi } from '../src-preload/ui-api';
import { uiChannels } from '../src-shared/ui-contract';

describe('preload Ui API', () => {
  test('applies a theme through the ui channel with a validated payload', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const }));
    const api = createUiApi(createIpcRenderer(invoke));

    await expect(api.applyTheme({ theme: 'dark' })).resolves.toEqual({
      ok: true
    });
    expect(invoke).toHaveBeenCalledWith(uiChannels.applyTheme, {
      theme: 'dark'
    });
  });

  test('preserves a typed failure result from Main', async () => {
    const response = {
      ok: false as const,
      error: {
        code: 'WINDOW_UNAVAILABLE' as const,
        message: 'Main window is unavailable'
      }
    };
    const api = createUiApi(
      createIpcRenderer(vi.fn(async () => response))
    );

    await expect(api.applyTheme({ theme: 'light' })).resolves.toEqual(
      response
    );
  });

  test('rejects an unknown theme before touching IPC', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const }));
    const api = createUiApi(createIpcRenderer(invoke));

    await expect(
      api.applyTheme({ theme: 'solarized' as never })
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
});

function createIpcRenderer(
  invoke: IpcRendererBoundary['invoke']
): IpcRendererBoundary {
  return {
    invoke,
    on: () => undefined,
    removeListener: () => undefined
  };
}
