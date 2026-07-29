import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, test } from 'vitest';

import { useAgentStatusStore } from '../src-renderer/stores/agent-status-store';
import type { AgentStatusSnapshot } from '../src-shared/adapter-contract';

describe('Renderer AgentStatus store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  test('hydrates Main-composed snapshots and drops stale or repeated revisions', () => {
    const sessionId = crypto.randomUUID();
    const previousSessionId = crypto.randomUUID();
    const initial = agentStatus({
      sessionId,
      revision: 2,
      activity: 'working'
    });
    const store = useAgentStatusStore();

    store.apply(
      agentStatus({
        sessionId: previousSessionId,
        revision: 9,
        activity: 'working'
      })
    );
    store.hydrate({ snapshots: [initial] });
    store.apply({
      ...initial,
      revision: 3,
      activity: 'turn_finished'
    });
    store.apply({
      ...initial,
      revision: 3,
      activity: 'working'
    });
    store.hydrate({ snapshots: [initial] });

    expect(store.bySessionId(previousSessionId)).toBeNull();
    expect(store.bySessionId(sessionId)).toEqual({
      ...initial,
      revision: 3,
      activity: 'turn_finished'
    });
  });
});

function agentStatus(
  input: Pick<
    AgentStatusSnapshot,
    'sessionId' | 'revision' | 'activity'
  >
): AgentStatusSnapshot {
  return {
    ...input,
    runId: crypto.randomUUID(),
    agentKind: 'codex',
    attention: 'approval_required',
    integrationHealth: 'degraded',
    capabilities: {
      activity: true,
      attention: {
        approval: true,
        input: false
      }
    },
    source: {
      adapterVersion: '0.145.0',
      contractVersion: 1
    },
    lastEvent: {
      eventId: 'event-2',
      kind: 'activity',
      occurredAt: '2026-07-29T00:00:02.000Z'
    },
    degradation: {
      reason: 'authentication_failed',
      detail: 'bridge token rejected'
    }
  };
}
