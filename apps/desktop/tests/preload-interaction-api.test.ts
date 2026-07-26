import { describe, expect, test, vi } from 'vitest';

import { createInteractionApi } from '../src-preload/interaction-api';
import type { IpcRendererListener } from '../src-preload/terminal-api';
import { interactionChannels } from '../src-shared/interaction-contract';

describe('preload interaction API', () => {
  test('validates markRead, revisioned changes, and visible failures at the sandbox boundary', async () => {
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
    const onFailure = vi.fn();
    const unsubscribe = api.onChanged(onChanged);
    const unsubscribeFailure = api.onFailure(onFailure);
    const failure = {
      code: 'INTERNAL_ERROR' as const,
      message: 'Unread state could not be updated',
      eventType: 'pty-output' as const,
      sessionId,
      runId: crypto.randomUUID()
    };

    await expect(api.markRead({ sessionId })).resolves.toEqual(result);
    listeners.get(interactionChannels.changed)?.({}, update);
    listeners.get(interactionChannels.failure)?.({}, failure);
    unsubscribe();
    unsubscribeFailure();

    expect(invoke).toHaveBeenCalledWith(
      interactionChannels.markRead,
      { sessionId }
    );
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(update);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(failure);
    expect(removed).toEqual([
      listeners.get(interactionChannels.changed),
      listeners.get(interactionChannels.failure)
    ]);
  });
});
