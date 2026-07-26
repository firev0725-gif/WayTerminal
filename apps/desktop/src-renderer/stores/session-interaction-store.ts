import { defineStore } from 'pinia';
import { ref } from 'vue';

import type {
  InteractionMarkReadResult,
  InteractionSnapshot,
  SessionInteractionState,
  SessionInteractionUpdate
} from '../../src-shared/interaction-contract';

export const useSessionInteractionStore = defineStore(
  'session-interaction',
  () => {
    const sessions = ref<
      Record<string, SessionInteractionState>
    >({});

    function hydrate(snapshot: InteractionSnapshot): void {
      const next: Record<string, SessionInteractionState> = {};
      for (const state of snapshot.sessions) {
        const current = sessions.value[state.sessionId];
        next[state.sessionId] =
          current !== undefined &&
          current.revision > state.revision
            ? cloneState(current)
            : cloneState(state);
      }
      sessions.value = next;
    }

    function apply(update: SessionInteractionUpdate): void {
      const current = sessions.value[update.sessionId];
      if (
        current !== undefined &&
        current.revision >= update.revision
      ) {
        return;
      }
      sessions.value[update.sessionId] = cloneState(update);
    }

    function bySessionId(
      sessionId: string
    ): SessionInteractionState | null {
      const state = sessions.value[sessionId];
      return state === undefined ? null : cloneState(state);
    }

    async function markRead(
      sessionId: string
    ): Promise<InteractionMarkReadResult> {
      const result =
        await window.wayterminal.interaction.markRead({
          sessionId
        });
      if (result.ok && result.value !== null) {
        apply(result.value);
      }
      return result;
    }

    return {
      hydrate,
      apply,
      bySessionId,
      markRead
    };
  }
);

function cloneState(
  state: SessionInteractionState
): SessionInteractionState {
  return {
    ...state,
    latestRun:
      state.latestRun === null
        ? null
        : { ...state.latestRun }
  };
}
