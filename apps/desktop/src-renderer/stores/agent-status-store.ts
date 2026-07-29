import { defineStore } from 'pinia';
import { ref } from 'vue';

import type {
  AgentStatusSnapshot,
  AgentStatusSnapshotList,
  AgentStatusUpdate
} from '../../src-shared/adapter-contract';

export const useAgentStatusStore = defineStore('agent-status', () => {
  const sessions = ref<Record<string, AgentStatusSnapshot>>({});

  function hydrate(snapshot: AgentStatusSnapshotList): void {
    const next: Record<string, AgentStatusSnapshot> = {};
    for (const state of snapshot.snapshots) {
      const current = sessions.value[state.sessionId];
      next[state.sessionId] =
        current !== undefined &&
        current.revision > state.revision
          ? cloneSnapshot(current)
          : cloneSnapshot(state);
    }
    sessions.value = next;
  }

  function apply(update: AgentStatusUpdate): void {
    const current = sessions.value[update.sessionId];
    if (
      current !== undefined &&
      current.revision >= update.revision
    ) {
      return;
    }
    sessions.value[update.sessionId] = cloneSnapshot(update);
  }

  function bySessionId(
    sessionId: string
  ): AgentStatusSnapshot | null {
    const state = sessions.value[sessionId];
    return state === undefined ? null : cloneSnapshot(state);
  }

  return {
    hydrate,
    apply,
    bySessionId
  };
});

function cloneSnapshot(
  snapshot: AgentStatusSnapshot
): AgentStatusSnapshot {
  return {
    ...snapshot,
    capabilities:
      snapshot.capabilities === null
        ? null
        : {
            ...snapshot.capabilities,
            attention: {
              ...snapshot.capabilities.attention
            }
          },
    source: snapshot.source === null ? null : { ...snapshot.source },
    lastEvent:
      snapshot.lastEvent === null
        ? null
        : { ...snapshot.lastEvent },
    degradation:
      snapshot.degradation === null
        ? null
        : { ...snapshot.degradation }
  };
}
