import { createPinia, setActivePinia } from 'pinia';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi
} from 'vitest';

import { useSessionInteractionStore } from '../src-renderer/stores/session-interaction-store';
import type { SessionInteractionState } from '../src-shared/interaction-contract';

describe('Renderer SessionInteraction store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('hydrates snapshots and drops stale revisioned updates', () => {
    const sessionId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const initial = interactionState({
      sessionId,
      workspaceId,
      revision: 2,
      unreadOutput: false
    });
    const store = useSessionInteractionStore();

    store.hydrate({ sessions: [initial] });
    store.apply({
      ...initial,
      revision: 3,
      unreadOutput: true
    });
    store.apply({
      ...initial,
      revision: 2,
      unreadOutput: false
    });

    expect(store.bySessionId(sessionId)).toEqual({
      ...initial,
      revision: 3,
      unreadOutput: true
    });
  });

  test('clears unread only from the authoritative markRead result', async () => {
    const sessionId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const unread = interactionState({
      sessionId,
      workspaceId,
      revision: 4,
      unreadOutput: true
    });
    const cleared = {
      ...unread,
      revision: 5,
      unreadOutput: false
    };
    const markRead = vi.fn(async () => ({
      ok: true as const,
      value: cleared
    }));
    vi.stubGlobal('window', {
      wayterminal: {
        interaction: {
          markRead
        }
      }
    });
    const store = useSessionInteractionStore();
    store.hydrate({ sessions: [unread] });

    const result = await store.markRead(sessionId);

    expect(result).toEqual({ ok: true, value: cleared });
    expect(markRead).toHaveBeenCalledExactlyOnceWith({ sessionId });
    expect(store.bySessionId(sessionId)).toEqual(cleared);
  });
});

function interactionState(
  input: Pick<
    SessionInteractionState,
    | 'sessionId'
    | 'workspaceId'
    | 'revision'
    | 'unreadOutput'
  >
): SessionInteractionState {
  return {
    ...input,
    latestRun: null,
    hasActiveRun: false
  };
}
