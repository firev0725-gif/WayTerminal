import { describe, expect, test, vi } from 'vitest';

import { createInteractionApi } from '../src-preload/interaction-api';
import type { IpcRendererListener } from '../src-preload/terminal-api';
import { interactionChannels } from '../src-shared/interaction-contract';

describe('preload interaction API', () => {
  test('validates markRead and revisioned change payloads at the sandbox boundary', async () => {
    const sessionId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const update = {
      sessionId,
      workspaceId,
      revision: 3,
      latestRun: null,
      hasActiveRun: false,
      unreadOutput: false
    };
    const result = {
      ok: true as const,
      value: update
    };
    const listeners = new Map<string, IpcRendererListener>();
    const removed: IpcRendererListener[] = [];
    const invoke = vi.fn(async () => result);
    const api = createInteractionApi({
      invoke,
      on(channel, listener) {
        listeners.set(channel, listener);
      },
      removeListener(_channel, listener) {
        removed.push(listener);
      }
    });
    const onChanged = vi.fn();
    const unsubscribe = api.onChanged(onChanged);

    await expect(api.markRead({ sessionId })).resolves.toEqual(result);
    listeners.get(interactionChannels.changed)?.({}, update);
    unsubscribe();

    expect(invoke).toHaveBeenCalledWith(
      interactionChannels.markRead,
      { sessionId }
    );
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(update);
    expect(removed).toEqual([
      listeners.get(interactionChannels.changed)
    ]);
  });
});
