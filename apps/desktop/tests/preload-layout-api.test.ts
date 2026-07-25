import { describe, expect, test, vi } from 'vitest';

import { createLayoutApi } from '../src-preload/session-api';
import type { IpcRendererBoundary } from '../src-preload/terminal-api';
import {
  layoutChannels,
  type LayoutRendererInvariant
} from '../src-shared/layout-contract';

describe('preload layout API', () => {
  test('preserves split-create INVALID_CWD as a typed result', async () => {
    const invoke = vi.fn(async () => ({
      ok: false,
      error: {
        code: 'INVALID_CWD',
        message: 'Working directory is missing'
      }
    }));
    const api = createLayoutApi(createIpcRenderer(invoke));

    const result = await api.splitCreate({
      targetSessionId: '11111111-1111-4111-8111-111111111111',
      direction: 'horizontal',
      title: 'Shell',
      cwd: 'C:\\missing'
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'INVALID_CWD',
        message: 'Working directory is missing'
      }
    });
    expect(invoke).toHaveBeenCalledWith(
      layoutChannels.splitCreate,
      expect.objectContaining({
        shellProfileId: 'powershell-7'
      })
    );
  });

  test('validates and sends Renderer layout invariant reports', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const api = createLayoutApi(createIpcRenderer(invoke));
    const request: LayoutRendererInvariant = {
      code: 'MISSING_SPLIT_CONTAINER',
      message: 'Split container is missing',
      path: ['second'],
      direction: 'vertical',
      containerSize: null
    };

    await expect(
      api.reportRendererInvariant(request)
    ).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith(
      layoutChannels.reportRendererInvariant,
      request
    );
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
