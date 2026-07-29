import { describe, expect, test } from 'vitest';

import { AgentStatusModel } from '../src-main/agent-status/agent-status-model';
import type {
  AgentObservationBinding,
  AgentStatusChange
} from '../src-main/agent-status/agent-status-model';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import {
  adapterAgentEventSchema,
  integrationHealthByDegradationReason,
  type AdapterHealthEventReason,
  type AdapterAgentEvent,
  type AdapterCapabilities,
  type AgentStatusSnapshot
} from '../src-shared/adapter-contract';

const SESSION_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
const WORKSPACE_ID = '7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
const RUN_ID = '2f8f9b1e-4a1f-4c2a-9d4e-6b7c8a9d0e1f';
const NEXT_RUN_ID = '3a4b5c6d-7e8f-4a9b-8c1d-2e3f4a5b6c7d';
const AGENT_SESSION = 'agent-session-1';

const FULL_CAPABILITIES: AdapterCapabilities = {
  activity: true,
  attention: { approval: true, input: true }
};

function observation(
  overrides: Partial<AgentObservationBinding> = {}
): AgentObservationBinding {
  return {
    agentKind: 'grok',
    capabilities: FULL_CAPABILITIES,
    adapterVersion: '1.4.0',
    contractVersion: 1,
    ...overrides
  };
}

function harness(binding: AgentObservationBinding | null = observation()) {
  const entries: StructuredLogEntry[] = [];
  const pushed: AgentStatusChange[] = [];
  const model = new AgentStatusModel({
    write(entry: StructuredLogEntry) {
      entries.push(entry);
    }
  });
  model.onChanged((change) => pushed.push(change));
  model.runStarted({
    sessionId: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    runId: RUN_ID,
    observation: binding
  });
  return { model, entries, pushed };
}

function event(
  overrides: Partial<AdapterAgentEvent> & {
    payload: AdapterAgentEvent['payload'];
  }
): AdapterAgentEvent {
  return {
    eventId: 'event-0',
    agentKind: 'grok',
    contractVersion: 1,
    runId: RUN_ID,
    agentSessionId: AGENT_SESSION,
    sequence: 0,
    occurredAt: '2026-07-29T04:00:00.000Z',
    ...overrides
  };
}

function current(model: AgentStatusModel): AgentStatusSnapshot {
  const snapshot = model.snapshot(SESSION_ID);
  if (snapshot === undefined) {
    throw new Error('expected a Snapshot for the Session');
  }
  return snapshot;
}

describe('AgentStatusModel axes', () => {
  test('each event kind moves exactly its own axis', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    expect(current(model)).toMatchObject({
      activity: 'working',
      attention: 'unknown',
      integrationHealth: 'healthy'
    });

    model.applyEvent(
      event({
        eventId: 'event-1',
        payload: { type: 'attention', attention: 'approval_required' }
      })
    );
    expect(current(model)).toMatchObject({
      activity: 'working',
      attention: 'approval_required',
      integrationHealth: 'healthy'
    });

    model.applyEvent(
      event({
        eventId: 'event-2',
        payload: {
          type: 'health',
          health: 'degraded',
          reason: 'event_stream_violation',
          detail: 'observer stumbled'
        }
      })
    );
    // Health moved; the other two axes are untouched by it.
    expect(current(model)).toMatchObject({
      activity: 'working',
      attention: 'approval_required',
      integrationHealth: 'degraded',
      degradation: {
        reason: 'event_stream_violation',
        detail: 'observer stumbled'
      }
    });
  });

  test('turn_finished is recorded as end-of-turn, never as success', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'turn_finished' } })
    );

    const snapshot = current(model);
    expect(snapshot.activity).toBe('turn_finished');
    // No axis, field, or flag turns end-of-turn into business success.
    expect(Object.values(snapshot)).not.toContain('success');
    expect(snapshot.integrationHealth).toBe('healthy');
  });

  test('a Session records its provenance for every observed axis', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );

    expect(current(model)).toMatchObject({
      sessionId: SESSION_ID,
      runId: RUN_ID,
      agentKind: 'grok',
      capabilities: FULL_CAPABILITIES,
      source: { adapterVersion: '1.4.0', contractVersion: 1 },
      lastEvent: {
        eventId: 'event-0',
        kind: 'activity',
        occurredAt: '2026-07-29T04:00:00.000Z'
      }
    });
  });
});

describe('AgentStatusModel capability gating', () => {
  test('an undeclared axis reads unknown and is never composed as none', () => {
    const { model } = harness(
      observation({
        capabilities: { activity: false, attention: { approval: false, input: false } }
      })
    );

    // Even if a value were somehow stored, the read-time gate holds.
    model.applyEvent(
      event({ payload: { type: 'attention', attention: 'none' } })
    );
    model.applyEvent(
      event({
        eventId: 'event-1',
        payload: { type: 'activity', activity: 'working' }
      })
    );

    const snapshot = current(model);
    expect(snapshot.activity).toBe('unknown');
    expect(snapshot.attention).toBe('unknown');
    // Capability absence is not an integration failure.
    expect(snapshot.integrationHealth).toBe('healthy');
    expect(snapshot.degradation).toBeNull();
  });

  test('a partially capable Adapter gates only the axis it lacks', () => {
    const { model } = harness(
      observation({
        capabilities: { activity: true, attention: { approval: true, input: false } }
      })
    );

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.applyEvent(
      event({
        eventId: 'event-1',
        payload: { type: 'attention', attention: 'approval_required' }
      })
    );

    expect(current(model)).toMatchObject({
      activity: 'working',
      attention: 'approval_required',
      integrationHealth: 'healthy'
    });
  });

  test('an unobserved Session reads unknown axes without claiming a failure', () => {
    const { model } = harness(null);

    const snapshot = current(model);
    expect(snapshot).toMatchObject({
      agentKind: null,
      capabilities: null,
      source: null,
      activity: 'unknown',
      attention: 'unknown',
      // Degradation is reserved for a link that exists and is broken; a plain
      // shell Session is not a failed integration.
      integrationHealth: 'healthy',
      degradation: null
    });
  });
});

describe('AgentStatusModel degradation and reconciliation', () => {
  test('a stream degradation clears the named axes and records the reason', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.degrade({
      runId: RUN_ID,
      agentSessionId: AGENT_SESSION,
      reason: 'bridge_disconnected',
      detail: 'observer plugin exited',
      axes: ['activity', 'attention']
    });

    expect(current(model)).toMatchObject({
      activity: 'unknown',
      attention: 'unknown',
      integrationHealth: 'unavailable',
      degradation: {
        reason: 'bridge_disconnected',
        detail: 'observer plugin exited'
      }
    });
  });

  test('bridge events and pipeline degradations share one health policy', () => {
    const cases = [
      ['bridge_disconnected', 'unavailable'],
      ['contract_version_mismatch', 'unavailable'],
      ['authentication_failed', 'degraded'],
      ['event_stream_violation', 'degraded']
    ] as const satisfies ReadonlyArray<
      readonly [
        AdapterHealthEventReason,
        'degraded' | 'unavailable'
      ]
    >;

    for (const [reason, health] of cases) {
      const bridge = harness();
      bridge.model.applyEvent(
        adapterAgentEventSchema.parse({
          eventId: `bridge-${reason}`,
          agentKind: 'grok',
          contractVersion: 1,
          runId: RUN_ID,
          agentSessionId: AGENT_SESSION,
          sequence: 0,
          occurredAt: '2026-07-29T04:00:00.000Z',
          payload: {
            type: 'health',
            health,
            reason,
            detail: 'bridge health event'
          }
        })
      );

      const pipeline = harness();
      pipeline.model.degrade({
        runId: RUN_ID,
        agentSessionId: AGENT_SESSION,
        reason,
        detail: 'link failure',
        axes: ['activity']
      });

      expect(
        integrationHealthByDegradationReason[reason],
        `${reason} shared policy`
      ).toBe(health);
      expect(
        current(bridge.model).integrationHealth,
        `${reason} bridge event`
      ).toBe(health);
      expect(
        current(pipeline.model).integrationHealth,
        `${reason} pipeline degradation`
      ).toBe(health);
    }
  });

  test('run exit moves axes to unknown with run_ended and never fabricates turn_finished', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    const snapshot = current(model);
    expect(snapshot.activity).toBe('unknown');
    expect(snapshot.attention).toBe('unknown');
    expect(snapshot.runId).toBeNull();
    expect(snapshot.degradation).toEqual({
      reason: 'run_ended',
      detail: 'the Run exited; nothing is known about the Agent'
    });
    // A Run exiting is not an integration fault.
    expect(snapshot.integrationHealth).toBe('healthy');
  });

  test('run exit keeps an axis an event already settled', () => {
    const { model } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'turn_finished' } })
    );
    model.applyEvent(
      event({
        eventId: 'event-1',
        payload: { type: 'attention', attention: 'none' }
      })
    );
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    const snapshot = current(model);
    // The agent really did finish its turn with nothing pending; the process
    // exiting afterwards does not unmake that.
    expect(snapshot.activity).toBe('turn_finished');
    expect(snapshot.attention).toBe('none');
    // Nothing became unknown, so there is no unknown for run_ended to explain.
    expect(snapshot.degradation).toBeNull();
    expect(snapshot.integrationHealth).toBe('healthy');
  });

  test('run exit preserves a link failure rather than overwriting its reason', () => {
    const { model } = harness();

    model.degrade({
      runId: RUN_ID,
      agentSessionId: AGENT_SESSION,
      reason: 'bridge_disconnected',
      detail: 'observer plugin exited',
      axes: ['activity', 'attention']
    });
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    const snapshot = current(model);
    // Health still reflects the link failure, so the reason must still be the
    // link failure — pairing `unavailable` with `run_ended` would name an
    // unrelated cause and discard the diagnosis.
    expect(snapshot.integrationHealth).toBe('unavailable');
    expect(snapshot.degradation).toEqual({
      reason: 'bridge_disconnected',
      detail: 'observer plugin exited'
    });
    expect(snapshot.runId).toBeNull();
  });

  test('a stale Run cannot clear a Session that has already moved on', () => {
    const { model } = harness();

    model.runStarted({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      runId: NEXT_RUN_ID,
      observation: observation()
    });
    model.applyEvent(
      event({
        runId: NEXT_RUN_ID,
        payload: { type: 'activity', activity: 'working' }
      })
    );
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    expect(current(model)).toMatchObject({
      runId: NEXT_RUN_ID,
      activity: 'working'
    });
  });

  test('events for an untracked Run are recorded, not silently dropped', () => {
    const { model, entries } = harness();

    model.applyEvent(
      event({
        runId: NEXT_RUN_ID,
        payload: { type: 'activity', activity: 'working' }
      })
    );

    expect(current(model).activity).toBe('unknown');
    expect(
      entries.filter((entry) => entry.event === 'agent.status.ignored')
    ).toHaveLength(1);
  });
});

describe('AgentStatusModel revisions and observability', () => {
  test('every mutation bumps the revision once and pushes once', () => {
    const { model, pushed } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.applyEvent(
      event({
        eventId: 'event-1',
        payload: { type: 'attention', attention: 'none' }
      })
    );
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    // runStarted + two events + runEnded.
    expect(
      pushed.map(({ snapshot }) => snapshot.revision)
    ).toEqual([0, 1, 2, 3]);
    expect(
      pushed.map(({ workspaceId }) => workspaceId)
    ).toEqual([
      WORKSPACE_ID,
      WORKSPACE_ID,
      WORKSPACE_ID,
      WORKSPACE_ID
    ]);
  });

  test('revisions stay monotonic across Runs in one Session', () => {
    const { model, pushed } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.runStarted({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      runId: NEXT_RUN_ID,
      observation: observation()
    });

    const revisions = pushed.map(
      ({ snapshot }) => snapshot.revision
    );
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(revisions.length);
  });

  test('every mutation logs the traceability fields', () => {
    const { model, entries } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );

    const changed = entries.filter(
      (entry) => entry.event === 'agent.status.changed'
    );
    expect(changed).toHaveLength(2);
    expect(changed[1]).toMatchObject({
      component: 'agent-status',
      context: {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agentKind: 'grok',
        adapterVersion: '1.4.0',
        // Both sides of the transition: the resulting value alone cannot say
        // what changed, and an incident is read from the transition.
        previousActivity: 'unknown',
        activity: 'working',
        previousIntegrationHealth: 'healthy',
        integrationHealth: 'healthy',
        lastEventId: 'event-0',
        revision: 1
      }
    });
  });

  test('the run_ended log names the Run that ended', () => {
    const { model, entries } = harness();

    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );
    model.runEnded({ sessionId: SESSION_ID, runId: RUN_ID });

    const ended = entries.filter(
      (entry) => entry.context.reason === 'run_ended'
    );
    // The Snapshot correctly drops runId; the trace still has to correlate
    // the lifecycle transition with the Adapter events that preceded it.
    expect(ended).toEqual([
      expect.objectContaining({
        runId: RUN_ID,
        context: expect.objectContaining({
          previousActivity: 'working',
          activity: 'unknown',
          lastEventId: 'event-0'
        })
      })
    ]);
  });

  test('a health change logs agent.health.changed with the reason', () => {
    const { model, entries } = harness();

    model.degrade({
      runId: RUN_ID,
      agentSessionId: AGENT_SESSION,
      reason: 'event_stream_violation',
      detail: 'sequence gap',
      axes: ['activity', 'attention']
    });

    expect(
      entries.filter((entry) => entry.event === 'agent.health.changed')
    ).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          degradationReason: 'event_stream_violation',
          integrationHealth: 'degraded'
        })
      })
    ]);
  });

  test('a consumer cannot change composed status behind the model', () => {
    const { model, pushed } = harness();
    model.applyEvent(
      event({ payload: { type: 'activity', activity: 'working' } })
    );

    const snapshot = current(model);
    // Nested state is model-owned: a status change is only real if it bumped
    // the revision, logged, and pushed.
    expect(() => {
      (snapshot.capabilities as AdapterCapabilities).activity = false;
    }).toThrow(TypeError);
    expect(() => {
      (snapshot as { revision: number }).revision = 99;
    }).toThrow(TypeError);

    expect(current(model)).toMatchObject({
      activity: 'working',
      capabilities: FULL_CAPABILITIES,
      revision: 1
    });
    expect(pushed).toHaveLength(2);
  });

  test('the model does not adopt the caller’s capabilities object', () => {
    const capabilities: AdapterCapabilities = {
      activity: true,
      attention: { approval: true, input: true }
    };
    const { model } = harness(observation({ capabilities }));

    // The caller keeps its own object; editing it must not reach the model.
    capabilities.activity = false;
    capabilities.attention.approval = false;

    expect(current(model).capabilities).toEqual(FULL_CAPABILITIES);
  });

  test('list scopes Snapshots to one Workspace', () => {
    const { model } = harness();
    model.runStarted({
      sessionId: '9f8e7d6c-5b4a-4938-a271-6c5d4e3f2a1b',
      workspaceId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      runId: NEXT_RUN_ID,
      observation: null
    });

    expect(model.list(WORKSPACE_ID).map((s) => s.sessionId)).toEqual([
      SESSION_ID
    ]);
    expect(model.list('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toHaveLength(1);
  });
});
