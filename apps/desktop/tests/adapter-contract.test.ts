import { describe, expect, test } from 'vitest';

import { agentTypeSchema } from '../src-shared/persistence-contract';
import {
  ADAPTER_EVENT_INITIAL_SEQUENCE,
  adapterAgentEventSchema,
  adapterBridgeSubmissionSchema,
  adapterCapabilitiesSchema,
  adapterHealthEventReasonSchema,
  agentKindSchema,
  agentStatusSnapshotRequestSchema,
  agentStatusSnapshotResultSchema,
  agentStatusSnapshotSchema
} from '../src-shared/adapter-contract';

describe('adapter contract vocabulary', () => {
  test('agent kinds cover exactly the four first-class agents', () => {
    for (const kind of ['codex', 'opencode', 'pi', 'grok'] as const) {
      expect(agentKindSchema.safeParse(kind).success).toBe(true);
    }

    for (const notKind of ['generic', 'none', 'claude', 'grok-build', '']) {
      expect(agentKindSchema.safeParse(notKind).success).toBe(false);
    }
  });

  test('every adapter-addressable kind is a persisted Session agent type', () => {
    // Session.agentType already persists 'grok' (not 'grok-build'); the
    // Adapter layer must address agents by the existing literals or it can
    // never bind to the Sessions users already have.
    for (const kind of agentKindSchema.options) {
      expect(agentTypeSchema.safeParse(kind).success).toBe(true);
    }
  });

  test('capabilities declare per-axis observability and nothing else', () => {
    expect(
      adapterCapabilitiesSchema.safeParse({
        activity: true,
        attention: { approval: false, input: true }
      }).success
    ).toBe(true);

    // Missing an axis declaration is malformed, not a default.
    expect(
      adapterCapabilitiesSchema.safeParse({
        activity: true,
        attention: { approval: false }
      }).success
    ).toBe(false);

    // Unknown capability fields are rejected.
    expect(
      adapterCapabilitiesSchema.safeParse({
        activity: true,
        attention: { approval: false, input: true },
        notifications: true
      }).success
    ).toBe(false);
  });
});

const validEnvelope = {
  eventId: 'evt-1',
  agentKind: 'grok',
  contractVersion: 1,
  runId: crypto.randomUUID(),
  agentSessionId: 'agent-session-1',
  sequence: 0,
  occurredAt: '2026-07-29T00:00:00.000Z'
} as const;

describe('adapter agent event envelope', () => {
  test('accepts each official payload kind', () => {
    const payloads = [
      { type: 'activity', activity: 'working' },
      { type: 'activity', activity: 'turn_finished' },
      { type: 'attention', attention: 'none' },
      { type: 'attention', attention: 'approval_required' },
      { type: 'attention', attention: 'input_required' },
      { type: 'health', health: 'healthy' },
      {
        type: 'health',
        health: 'degraded',
        reason: 'event_stream_violation',
        detail: 'observer plugin exited'
      },
      { type: 'session_bound' }
    ];

    for (const payload of payloads) {
      const result = adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        sequence: 1,
        payload
      });
      expect(result.success, JSON.stringify(payload)).toBe(true);
    }
  });

  test('rejects malformed envelopes before any state can be touched', () => {
    const cases: Record<string, unknown>[] = [
      // Missing correlation identity.
      { ...validEnvelope, eventId: '', payload: { type: 'session_bound' } },
      // Non-integer contract version.
      { ...validEnvelope, contractVersion: 1.5, payload: { type: 'session_bound' } },
      // Negative sequence breaks monotonic ordering.
      { ...validEnvelope, sequence: -1, payload: { type: 'session_bound' } },
      // Run correlation must be a real Run id.
      { ...validEnvelope, runId: 'run-1', payload: { type: 'session_bound' } },
      // Unknown payload type.
      { ...validEnvelope, payload: { type: 'progress', percent: 50 } },
      // Extra envelope fields are rejected (strict wire contract).
      {
        ...validEnvelope,
        payload: { type: 'session_bound' },
        rawPtyTail: 'never allowed'
      }
    ];

    for (const wire of cases) {
      expect(
        adapterAgentEventSchema.safeParse(wire).success,
        JSON.stringify(wire)
      ).toBe(false);
    }
  });

  test('events assert facts only — unknown is never on the wire', () => {
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        payload: { type: 'activity', activity: 'unknown' }
      }).success
    ).toBe(false);
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        payload: { type: 'attention', attention: 'unknown' }
      }).success
    ).toBe(false);
  });

  test('unhealthy health events require a typed reason and detail', () => {
    // The Snapshot degradation record requires both fields, so the wire can
    // never declare an unhealthy event that downstream code would have to
    // invent metadata for.
    const cases = [
      ['degraded', 'event_stream_violation'],
      ['unavailable', 'bridge_disconnected']
    ] as const;
    for (const [health, reason] of cases) {
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: { type: 'health', health, detail: 'observer exited' }
        }).success
      ).toBe(false);
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: { type: 'health', health, reason }
        }).success
      ).toBe(false);
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: {
            type: 'health',
            health,
            reason,
            detail: 'observer exited'
          }
        }).success
      ).toBe(true);
    }
  });

  test('each bridge health reason has exactly one legal health level', () => {
    const cases = [
      ['bridge_disconnected', 'unavailable', 'degraded'],
      ['contract_version_mismatch', 'unavailable', 'degraded'],
      ['authentication_failed', 'degraded', 'unavailable'],
      ['event_stream_violation', 'degraded', 'unavailable']
    ] as const;

    for (const [reason, health, mismatch] of cases) {
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: {
            type: 'health',
            health,
            reason,
            detail: 'typed link failure'
          }
        }).success,
        `${reason} should compose as ${health}`
      ).toBe(true);
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: {
            type: 'health',
            health: mismatch,
            reason,
            detail: 'contradictory link failure'
          }
        }).success,
        `${reason} must not compose as ${mismatch}`
      ).toBe(false);
    }
  });

  test('healthy health events carry no degradation metadata', () => {
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        payload: { type: 'health', health: 'healthy' }
      }).success
    ).toBe(true);
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        payload: {
          type: 'health',
          health: 'healthy',
          reason: 'bridge_disconnected',
          detail: 'recovered'
        }
      }).success
    ).toBe(false);
  });

  test('run_ended is never a bridge-reported health reason', () => {
    // run_ended is Main-owned Run-lifecycle reconciliation; a live bridge
    // submitting it would falsely claim an active Run ended.
    for (const health of ['degraded', 'unavailable'] as const) {
      expect(
        adapterAgentEventSchema.safeParse({
          ...validEnvelope,
          payload: {
            type: 'health',
            health,
            reason: 'run_ended',
            detail: 'run exited'
          }
        }).success
      ).toBe(false);
    }
    expect(adapterHealthEventReasonSchema.options).not.toContain('run_ended');
  });
});

describe('adapter bridge submission', () => {
  test('carries the per-Run token outside the event envelope', () => {
    const parsed = adapterBridgeSubmissionSchema.safeParse({
      authToken: 'per-run-secret',
      event: { ...validEnvelope, payload: { type: 'session_bound' } }
    });

    expect(parsed.success).toBe(true);
    // The credential never leaks into the envelope the pipeline validates.
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        authToken: 'per-run-secret',
        payload: { type: 'session_bound' }
      }).success
    ).toBe(false);
  });

  test('requires a non-empty token and an event key', () => {
    const rejected = [
      { event: {} },
      { authToken: '', event: {} },
      { authToken: 'per-run-secret' },
      { authToken: 'per-run-secret', event: {}, extra: 'field' }
    ];

    for (const submission of rejected) {
      expect(adapterBridgeSubmissionSchema.safeParse(submission).success).toBe(
        false
      );
    }
  });

  test('the event key stays unknown so a bad event is not a bad submission', () => {
    // Validation of the envelope belongs to the pipeline's validate stage.
    expect(
      adapterBridgeSubmissionSchema.safeParse({
        authToken: 'per-run-secret',
        event: { nonsense: true }
      }).success
    ).toBe(true);
  });

  test('agent session streams start at sequence zero', () => {
    expect(ADAPTER_EVENT_INITIAL_SEQUENCE).toBe(0);
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        sequence: ADAPTER_EVENT_INITIAL_SEQUENCE,
        payload: { type: 'session_bound' }
      }).success
    ).toBe(true);
    expect(
      adapterAgentEventSchema.safeParse({
        ...validEnvelope,
        sequence: -1,
        payload: { type: 'session_bound' }
      }).success
    ).toBe(false);
  });
});

const fullyObservedSnapshot = {
  sessionId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  agentKind: 'grok',
  activity: 'working',
  attention: 'none',
  integrationHealth: 'healthy',
  capabilities: {
    activity: true,
    attention: { approval: true, input: false }
  },
  source: { adapterVersion: '1.4.0', contractVersion: 1 },
  lastEvent: {
    eventId: 'evt-9',
    kind: 'activity',
    occurredAt: '2026-07-29T00:00:09.000Z'
  },
  degradation: null,
  revision: 9
} as const;

describe('agent status snapshot', () => {
  test('round-trips the fully observed shape', () => {
    const result = agentStatusSnapshotSchema.safeParse(fullyObservedSnapshot);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(fullyObservedSnapshot);
    }
  });

  test('admits the cleared shape with every nullable field null', () => {
    // Composition policy for an unobserved Session belongs to the
    // AgentStatusModel; the schema only guarantees the shape is
    // representable. Degradation may also carry a typed `run_ended` record
    // after a Run exits.
    const cleared = {
      sessionId: crypto.randomUUID(),
      runId: null,
      agentKind: null,
      activity: 'unknown',
      attention: 'unknown',
      integrationHealth: 'healthy',
      capabilities: null,
      source: null,
      lastEvent: null,
      degradation: null,
      revision: 0
    };
    expect(agentStatusSnapshotSchema.safeParse(cleared).success).toBe(true);

    const runEnded = {
      ...cleared,
      degradation: { reason: 'run_ended', detail: 'run exited' },
      revision: 4
    };
    expect(agentStatusSnapshotSchema.safeParse(runEnded).success).toBe(true);
  });

  test('every axis and health value is representable', () => {
    for (const activity of ['unknown', 'working', 'turn_finished'] as const) {
      const result = agentStatusSnapshotSchema.safeParse({
        ...fullyObservedSnapshot,
        activity
      });
      expect(result.success, activity).toBe(true);
    }
    for (const attention of [
      'unknown',
      'none',
      'approval_required',
      'input_required'
    ] as const) {
      const result = agentStatusSnapshotSchema.safeParse({
        ...fullyObservedSnapshot,
        attention
      });
      expect(result.success, attention).toBe(true);
    }
    for (const integrationHealth of [
      'healthy',
      'degraded',
      'unavailable'
    ] as const) {
      const result = agentStatusSnapshotSchema.safeParse({
        ...fullyObservedSnapshot,
        integrationHealth
      });
      expect(result.success, integrationHealth).toBe(true);
    }
  });

  test('rejects malformed snapshots', () => {
    const cases: Record<string, unknown>[] = [
      // turn_finished is not an Attention value.
      { ...fullyObservedSnapshot, attention: 'turn_finished' },
      // Revision must be a non-negative integer.
      { ...fullyObservedSnapshot, revision: -1 },
      // Source must carry both versions.
      { ...fullyObservedSnapshot, source: { adapterVersion: '1.4.0' } },
      // Degradation requires a typed reason and detail.
      { ...fullyObservedSnapshot, degradation: { reason: 'run_ended' } },
      // Unknown fields are rejected.
      { ...fullyObservedSnapshot, note: 'not in the contract' }
    ];

    for (const snapshot of cases) {
      expect(
        agentStatusSnapshotSchema.safeParse(snapshot).success,
        JSON.stringify(snapshot)
      ).toBe(false);
    }
  });
});

describe('agent status IPC contract', () => {
  test('snapshot invoke accepts a workspace-scoped request only', () => {
    const workspaceId = crypto.randomUUID();
    expect(
      agentStatusSnapshotRequestSchema.safeParse({ workspaceId }).success
    ).toBe(true);
    expect(agentStatusSnapshotRequestSchema.safeParse({}).success).toBe(false);
    expect(
      agentStatusSnapshotRequestSchema.safeParse({
        workspaceId,
        sessionId: crypto.randomUUID()
      }).success
    ).toBe(false);
  });

  test('snapshot result is a typed success or failure', () => {
    // An empty list is a legitimate success: a Workspace may have no
    // observed Sessions at all.
    expect(
      agentStatusSnapshotResultSchema.safeParse({
        ok: true,
        value: { snapshots: [] }
      }).success
    ).toBe(true);
    expect(
      agentStatusSnapshotResultSchema.safeParse({
        ok: true,
        value: { snapshots: [fullyObservedSnapshot] }
      }).success
    ).toBe(true);
    for (const code of [
      'INVALID_REQUEST',
      'UNKNOWN_WORKSPACE',
      'INTERNAL_ERROR'
    ] as const) {
      expect(
        agentStatusSnapshotResultSchema.safeParse({
          ok: false,
          error: { code, message: 'typed failure' }
        }).success
      ).toBe(true);
    }
    // Failure without a typed code is not a valid contract result.
    expect(
      agentStatusSnapshotResultSchema.safeParse({
        ok: false,
        error: { message: 'missing code' }
      }).success
    ).toBe(false);
    // Success must carry the snapshot list.
    expect(
      agentStatusSnapshotResultSchema.safeParse({ ok: true }).success
    ).toBe(false);
  });
});
