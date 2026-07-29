import { describe, expect, test } from 'vitest';

import { AdapterEventPipeline } from '../src-main/adapters/adapter-event-pipeline';
import type {
  AdapterEventConsumer,
  AdapterStreamDegradation
} from '../src-main/adapters/adapter-event-pipeline';
import { AdapterRegistry } from '../src-main/adapters/adapter-registry';
import { freezeLaunchInput } from '../src-main/adapters/agent-adapter';
import type { StructuredLogEntry } from '../src-main/observability/structured-logger';
import type {
  AdapterAgentEvent,
  AdapterCapabilities
} from '../src-shared/adapter-contract';

import { ReferenceAdapter } from './support/reference-adapter';

const RUN_ID = '2f8f9b1e-4a1f-4c2a-9d4e-6b7c8a9d0e1f';
const FOREIGN_RUN_ID = '9a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
const SESSION_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
const AUTH_TOKEN = 'per-run-secret-token';
const AGENT_SESSION = 'agent-session-1';
const ADAPTER_VERSION = '1.0.0-test';

const FULL_CAPABILITIES: AdapterCapabilities = {
  activity: true,
  attention: { approval: true, input: true }
};

function collectLogs() {
  const entries: StructuredLogEntry[] = [];
  return {
    entries,
    sink: {
      write(entry: StructuredLogEntry) {
        entries.push(entry);
      }
    }
  };
}

function recordingConsumer() {
  const applied: AdapterAgentEvent[] = [];
  const degradations: AdapterStreamDegradation[] = [];
  const consumer: AdapterEventConsumer = {
    applyEvent(event) {
      applied.push(event);
    },
    degrade(degradation) {
      degradations.push(degradation);
    }
  };
  return { applied, degradations, consumer };
}

interface HarnessOptions {
  readonly capabilities?: AdapterCapabilities;
  readonly contractVersion?: number;
}

function harness(options: HarnessOptions = {}) {
  const { entries, sink } = collectLogs();
  const { applied, degradations, consumer } = recordingConsumer();
  const pipeline = new AdapterEventPipeline({
    runId: RUN_ID,
    sessionId: SESSION_ID,
    agentKind: 'grok',
    authToken: AUTH_TOKEN,
    contractVersion: options.contractVersion ?? 1,
    adapterVersion: ADAPTER_VERSION,
    capabilities: options.capabilities ?? FULL_CAPABILITIES,
    consumer,
    logSink: sink
  });
  return { pipeline, applied, degradations, entries };
}

/** A well-formed wire event; overrides land on the envelope. */
function wireEvent(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    eventId: 'event-0',
    agentKind: 'grok',
    contractVersion: 1,
    runId: RUN_ID,
    agentSessionId: AGENT_SESSION,
    sequence: 0,
    occurredAt: '2026-07-29T02:00:00.000Z',
    payload: { type: 'session_bound' },
    ...overrides
  };
}

function submission(
  event: Record<string, unknown>,
  authToken: string = AUTH_TOKEN
): unknown {
  return { authToken, event };
}

function rejections(entries: StructuredLogEntry[]) {
  return entries.filter((entry) => entry.event === 'agent.event.rejected');
}

describe('AdapterEventPipeline', () => {
  test('accepts a well-formed authenticated event and reports it to the consumer', () => {
    const { pipeline, applied, degradations, entries } = harness();

    pipeline.submit(submission(wireEvent()));

    expect(applied).toEqual([
      {
        eventId: 'event-0',
        agentKind: 'grok',
        contractVersion: 1,
        runId: RUN_ID,
        agentSessionId: AGENT_SESSION,
        sequence: 0,
        occurredAt: '2026-07-29T02:00:00.000Z',
        payload: { type: 'session_bound' }
      }
    ]);
    expect(degradations).toEqual([]);
    expect(rejections(entries)).toEqual([]);
    expect(pipeline.stats).toEqual({ accepted: 1, rejected: 0, duplicates: 0 });
  });

  test('rejects a submission whose token does not match the per-Run token', () => {
    const { pipeline, applied, degradations, entries } = harness();

    pipeline.submit(submission(wireEvent(), 'wrong-token'));

    expect(applied).toEqual([]);
    expect(degradations).toEqual([
      {
        runId: RUN_ID,
        agentSessionId: null,
        reason: 'authentication_failed',
        detail: 'bridge submission failed per-Run authentication',
        axes: ['activity', 'attention']
      }
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        level: 'warn',
        runId: RUN_ID,
        context: {
          stage: 'authenticate',
          reason: 'authentication_failed',
          agentKind: 'grok',
          adapterVersion: ADAPTER_VERSION,
          runId: RUN_ID,
          agentSessionId: null,
          lastAcceptedEventId: null
        }
      })
    ]);
    expect(pipeline.stats).toEqual({ accepted: 0, rejected: 1, duplicates: 0 });
  });

  test('never throws across the bridge for malformed submissions', () => {
    const { pipeline, applied, entries } = harness();

    expect(() => {
      pipeline.submit(undefined);
      pipeline.submit('not-an-object');
      pipeline.submit({ authToken: AUTH_TOKEN });
      pipeline.submit(submission({ eventId: '' }));
    }).not.toThrow();

    expect(applied).toEqual([]);
    expect(rejections(entries).map((entry) => entry.context.stage)).toEqual([
      'authenticate',
      'authenticate',
      'validate',
      'validate'
    ]);
  });
});

/**
 * The five contract cases, scripted as event lists pushed through the
 * reference Adapter's bridge — the pipeline is wired exactly as `observe`
 * wires it, as the `AdapterEventSink` the Adapter submits into.
 */
async function observedHarness(options: HarnessOptions = {}) {
  const { entries, sink } = collectLogs();
  const { applied, degradations, consumer } = recordingConsumer();
  const adapter = new ReferenceAdapter({
    agentKind: 'grok',
    capabilities: options.capabilities ?? FULL_CAPABILITIES,
    authToken: AUTH_TOKEN
  });
  const registry = new AdapterRegistry(sink);
  registry.register(adapter);

  const probe = await registry.probe('grok');
  if (!probe.ok) {
    throw new Error(`reference Adapter probe failed: ${probe.reason}`);
  }

  const launch = await adapter.prepareLaunch(
    freezeLaunchInput({
      sessionId: SESSION_ID,
      runId: RUN_ID,
      workspaceId: '7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d',
      workspaceRoot: 'C:\\workspace',
      command: 'grok',
      args: [],
      env: {},
      cwd: 'C:\\workspace'
    })
  );
  const pipeline = new AdapterEventPipeline({
    runId: RUN_ID,
    sessionId: SESSION_ID,
    agentKind: 'grok',
    authToken: launch.bridge.authToken,
    contractVersion: options.contractVersion ?? probe.contractVersion,
    adapterVersion: probe.adapterVersion,
    capabilities: probe.capabilities,
    consumer,
    logSink: sink
  });
  await adapter.observe(launch, pipeline);

  /** Script one raw bridge submission through the Adapter's captured sink. */
  const emit = (event: Record<string, unknown>, token = AUTH_TOKEN): void => {
    adapter.emit(submission(event, token));
  };

  return { adapter, pipeline, emit, applied, degradations, entries };
}

describe('AdapterEventPipeline contract cases', () => {
  test('duplicate: a repeated eventId is dropped and counted, applied exactly once', async () => {
    const { emit, pipeline, applied, degradations } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));

    expect(applied).toHaveLength(1);
    expect(pipeline.stats).toEqual({ accepted: 1, rejected: 1, duplicates: 1 });
    // At-least-once delivery is normal bridge behavior, not a violation.
    expect(degradations).toEqual([]);
  });

  test('duplicate: an exact replay stays benign even with a later payload in flight', async () => {
    const { emit, applied, degradations, pipeline } = await observedHarness();

    const working = wireEvent({
      eventId: 'event-1',
      sequence: 1,
      payload: { type: 'activity', activity: 'working' }
    });
    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(working);
    // Byte-identical redelivery: the bridge retried, nothing was lost.
    emit({ ...working });

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-1'
    ]);
    expect(degradations).toEqual([]);
    expect(pipeline.stats.duplicates).toBe(1);
  });

  test('duplicate: an eventId reused for a different fact is a stream violation', async () => {
    // Dropping this as a "duplicate" would silently discard a real fact and
    // leave the axes stale with nothing recording why.
    const { emit, applied, degradations, entries, pipeline } =
      await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        payload: { type: 'activity', activity: 'working' }
      })
    );
    // Same id, different fact — a conflicting reuse, not a retry.
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 2,
        payload: { type: 'activity', activity: 'turn_finished' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-1'
    ]);
    expect(pipeline.stats.duplicates).toBe(0);
    expect(degradations).toEqual([
      expect.objectContaining({
        reason: 'event_stream_violation',
        detail: 'bridge reused an accepted eventId for a different event'
      })
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'dedupe',
          reason: 'event_id_reused'
        })
      })
    ]);
  });

  test('missing: a sequence gap rejects and flags both axes for degradation', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-2',
        sequence: 2,
        payload: { type: 'activity', activity: 'working' }
      })
    );

    expect(applied).toHaveLength(1);
    expect(degradations).toEqual([
      {
        runId: RUN_ID,
        agentSessionId: AGENT_SESSION,
        reason: 'event_stream_violation',
        detail: 'event sequence 2 skips 1',
        axes: ['activity', 'attention']
      }
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: {
          stage: 'order',
          reason: 'missing',
          agentKind: 'grok',
          adapterVersion: ADAPTER_VERSION,
          runId: RUN_ID,
          agentSessionId: AGENT_SESSION,
          lastAcceptedEventId: 'event-0'
        }
      })
    ]);
  });

  test('out-of-order: a stale sequence rejects and later in-order events still apply', async () => {
    const { emit, applied, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        payload: { type: 'activity', activity: 'working' }
      })
    );
    // Stale: sequence 0 again under a fresh eventId, so dedupe cannot catch it.
    emit(wireEvent({ eventId: 'event-stale', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-2',
        sequence: 2,
        payload: { type: 'activity', activity: 'turn_finished' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-1',
      'event-2'
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'order',
          reason: 'out_of_order'
        })
      })
    ]);
  });

  test('incompatible version: a contractVersion mismatch rejects and degrades, never applies', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0, contractVersion: 99 }));

    expect(applied).toEqual([]);
    expect(degradations).toEqual([
      {
        runId: RUN_ID,
        agentSessionId: AGENT_SESSION,
        reason: 'contract_version_mismatch',
        detail: 'event speaks contract 99, negotiated 1',
        axes: ['activity', 'attention']
      }
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'version_gate',
          reason: 'contract_version_mismatch'
        })
      })
    ]);
  });

  test('disconnect: bridge failure degrades without throwing and stops acceptance', async () => {
    const { emit, pipeline, applied, degradations, entries } =
      await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));

    expect(() => {
      pipeline.bridgeDisconnected('bridge socket closed mid-stream');
    }).not.toThrow();

    // Anything the bridge submits after the failure is refused.
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        payload: { type: 'activity', activity: 'working' }
      })
    );

    expect(applied).toHaveLength(1);
    expect(pipeline.closed).toBe(true);
    expect(degradations).toEqual([
      {
        runId: RUN_ID,
        agentSessionId: AGENT_SESSION,
        reason: 'bridge_disconnected',
        detail: 'bridge socket closed mid-stream',
        axes: ['activity', 'attention']
      }
    ]);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toHaveLength(1);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        // Not attributed to a stage that never ran.
        context: expect.objectContaining({
          stage: 'closed',
          reason: 'pipeline_closed'
        })
      })
    ]);

    // Idempotent: a second failure report degrades once, not twice.
    pipeline.bridgeDisconnected('reported again');
    expect(degradations).toHaveLength(1);
  });
});

describe('AdapterEventPipeline correlation and capability gating', () => {
  test('rejects an event for a foreign Run, recording where it claimed to belong', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0, runId: FOREIGN_RUN_ID }));

    expect(applied).toEqual([]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'correlate',
          reason: 'foreign_run',
          // The expected identity and the submitted one, in separate fields:
          // "a mismatch happened" is not a usable trace on its own.
          runId: RUN_ID,
          submittedRunId: FOREIGN_RUN_ID
        })
      })
    ]);
    // Nothing is bound, and the foreign event's Agent Session is not ours —
    // pairing it with our Run would be provenance for an impossible
    // association.
    expect(degradations).toEqual([
      expect.objectContaining({ runId: RUN_ID, agentSessionId: null })
    ]);
  });

  test('rejects a foreign agent kind, recording the kind that was claimed', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(
      wireEvent({ eventId: 'event-0', sequence: 0, agentKind: 'codex' })
    );

    expect(applied).toEqual([]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'correlate',
          reason: 'foreign_agent_kind',
          agentKind: 'grok',
          submittedAgentKind: 'codex'
        })
      })
    ]);
    expect(degradations).toEqual([
      expect.objectContaining({ agentSessionId: null })
    ]);
  });

  test('a correlating event may still name its Agent Session before binding', async () => {
    // The conditional fallback must not throw away real information: a
    // contract mismatch on our own Run and kind genuinely is this stream's.
    const { emit, degradations } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0, contractVersion: 99 }));

    expect(degradations).toEqual([
      expect.objectContaining({
        reason: 'contract_version_mismatch',
        agentSessionId: AGENT_SESSION
      })
    ]);
  });

  test('rejects a second Agent Session binding on one Run', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        agentSessionId: 'agent-session-2'
      })
    );

    expect(applied.map((event) => event.agentSessionId)).toEqual([
      AGENT_SESSION
    ]);
    expect(degradations).toEqual([
      expect.objectContaining({ reason: 'event_stream_violation' })
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'correlate',
          reason: 'binding_conflict',
          // The trace names the offender, not the session it conflicted
          // with — otherwise the one identity worth having is the one lost.
          agentSessionId: 'agent-session-2'
        })
      })
    ]);
    // The degradation describes our own stream, which is the bound one.
    expect(degradations).toEqual([
      expect.objectContaining({ agentSessionId: AGENT_SESSION })
    ]);
  });

  test('rejects an attention event the Adapter never declared it can observe', async () => {
    const { emit, applied, entries } = await observedHarness({
      capabilities: { activity: true, attention: { approval: true, input: false } }
    });

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        payload: { type: 'attention', attention: 'input_required' }
      })
    );
    // The declared axis still applies — capability absence is not a failure.
    // A real bridge numbers monotonically and never learns that event-1 was
    // refused, so event-2 carries sequence 2, not a reused 1.
    emit(
      wireEvent({
        eventId: 'event-2',
        sequence: 2,
        payload: { type: 'attention', attention: 'approval_required' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-2'
    ]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'version_gate',
          reason: 'capability_not_declared'
        })
      })
    ]);
  });

  test('every rejection log carries the traceability fields and no content', async () => {
    const { emit, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(wireEvent({ eventId: 'event-9', sequence: 9 }));
    emit(wireEvent({ eventId: 'event-x', sequence: 1 }), 'wrong-token');

    const logged = rejections(entries);
    expect(logged).toHaveLength(3);
    for (const entry of logged) {
      expect(entry.component).toBe('adapter-event-pipeline');
      expect(entry.runId).toBe(RUN_ID);
      // Adapter kind and probed version are required by the design's
      // traceability fields: they name the responsible installation.
      expect(Object.keys(entry.context).sort()).toEqual([
        'adapterVersion',
        'agentKind',
        'agentSessionId',
        'lastAcceptedEventId',
        'reason',
        'runId',
        'stage'
      ]);
      expect(entry.context.agentKind).toBe('grok');
      expect(entry.context.adapterVersion).toBe(ADAPTER_VERSION);
      // No payload, no occurredAt, no wire content of any kind.
      expect(JSON.stringify(entry)).not.toContain('occurredAt');
      expect(JSON.stringify(entry)).not.toContain('payload');
    }
  });

  test('a rejected event does not wedge the stream against a monotonic bridge', async () => {
    // A bridge numbers its events monotonically and never learns that one was
    // refused. If a rejection left the position pinned, every later event
    // would be refused as `missing` for the rest of the Run.
    const { emit, applied, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    emit(wireEvent({ eventId: 'event-1', sequence: 1, contractVersion: 99 }));
    emit(
      wireEvent({
        eventId: 'event-2',
        sequence: 2,
        payload: { type: 'activity', activity: 'working' }
      })
    );
    emit(
      wireEvent({
        eventId: 'event-3',
        sequence: 3,
        payload: { type: 'activity', activity: 'turn_finished' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-2',
      'event-3'
    ]);
    // Exactly one rejection, and it names the real reason — no cascade of
    // bogus `missing` rejections behind it.
    expect(
      rejections(entries).map((entry) => entry.context.reason)
    ).toEqual(['contract_version_mismatch']);
  });

  test('a sequence gap degrades once and the stream resynchronizes', async () => {
    const { emit, applied, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    // Events 1 and 2 never arrived.
    emit(
      wireEvent({
        eventId: 'event-3',
        sequence: 3,
        payload: { type: 'activity', activity: 'working' }
      })
    );
    emit(
      wireEvent({
        eventId: 'event-4',
        sequence: 4,
        payload: { type: 'activity', activity: 'turn_finished' }
      })
    );

    // The gapped event is refused, but the next in-order event re-establishes
    // facts rather than being lost behind a permanently stale position.
    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-4'
    ]);
    expect(degradations).toEqual([
      expect.objectContaining({
        reason: 'event_stream_violation',
        detail: 'event sequence 3 skips 1'
      })
    ]);
    expect(rejections(entries).map((entry) => entry.context.reason)).toEqual([
      'missing'
    ]);
  });

  test('a rejected event for one Agent Session never poisons another', async () => {
    // Before anything binds, a shared per-Run position would let session A's
    // rejected sequence 99 push the position to 99, and session B's real
    // stream starting at 0 would be refused as out-of-order until it hit 100.
    const { emit, applied, entries } = await observedHarness();

    emit(
      wireEvent({
        eventId: 'event-a',
        sequence: 99,
        agentSessionId: 'agent-session-a',
        contractVersion: 99
      })
    );
    emit(
      wireEvent({
        eventId: 'event-b0',
        sequence: 0,
        agentSessionId: 'agent-session-b'
      })
    );
    emit(
      wireEvent({
        eventId: 'event-b1',
        sequence: 1,
        agentSessionId: 'agent-session-b',
        payload: { type: 'activity', activity: 'working' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-b0',
      'event-b1'
    ]);
    // Session B bound normally; only A's contract mismatch was rejected.
    expect(rejections(entries).map((entry) => entry.context.reason)).toEqual([
      'contract_version_mismatch'
    ]);
  });

  test('a bridge inventing Agent Sessions without binding one is failed, not retained', async () => {
    // Pre-binding ordering state is per Agent Session, so an authenticated
    // but malfunctioning bridge could otherwise grow Main's heap for as long
    // as it kept inventing identities.
    const { emit, pipeline, applied, degradations, entries } =
      await observedHarness();

    for (let index = 0; index < 12; index += 1) {
      emit(
        wireEvent({
          eventId: `event-${index}`,
          sequence: index,
          agentSessionId: `agent-session-${index}`,
          contractVersion: 99
        })
      );
    }

    expect(applied).toEqual([]);
    expect(pipeline.closed).toBe(true);
    // It stopped at the allowance rather than accepting every identity.
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({ reason: 'event_stream_violation' })
      })
    ]);
    expect(
      degradations.filter(
        (degradation) => degradation.reason === 'event_stream_violation'
      ).length
    ).toBeGreaterThan(0);
    // Everything after the failure is refused outright.
    expect(
      rejections(entries).filter(
        (entry) => entry.context.reason === 'pipeline_closed'
      ).length
    ).toBeGreaterThan(0);
  });

  test('a foreign event never moves the stream position', async () => {
    const { emit, applied } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    // A foreign Run claiming a far-future sequence must not resynchronize us.
    emit(
      wireEvent({ eventId: 'event-x', sequence: 99, runId: FOREIGN_RUN_ID })
    );
    emit(
      wireEvent({
        eventId: 'event-1',
        sequence: 1,
        payload: { type: 'activity', activity: 'working' }
      })
    );

    expect(applied.map((event) => event.eventId)).toEqual([
      'event-0',
      'event-1'
    ]);
  });

  test('close is a clean teardown: it stops acceptance without degrading', async () => {
    const { emit, pipeline, degradations, entries } = await observedHarness();

    emit(wireEvent({ eventId: 'event-0', sequence: 0 }));
    pipeline.close();
    pipeline.close();
    pipeline.closeWithFailure(
      'dispose_failed',
      new Error('late contradictory outcome')
    );

    expect(pipeline.closed).toBe(true);
    // Run-lifecycle reconciliation owns what an ended Run's axes read.
    expect(degradations).toEqual([]);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toHaveLength(0);
  });

  test('stopAccepting seals intake without a terminal claim until failure is known', () => {
    const { pipeline, applied, degradations, entries } = harness();

    pipeline.stopAccepting();

    expect(pipeline.closed).toBe(true);
    expect(
      entries.filter(
        (entry) =>
          entry.event === 'agent.bridge.closed' ||
          entry.event === 'agent.bridge.failed'
      )
    ).toEqual([]);

    pipeline.submit(submission(wireEvent()));
    expect(applied).toEqual([]);
    expect(rejections(entries)).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          stage: 'closed',
          reason: 'pipeline_closed'
        })
      })
    ]);

    pipeline.closeWithFailure(
      'dispose_failed',
      new Error('disposal rejected')
    );
    pipeline.close();

    expect(degradations).toEqual([]);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.closed')
    ).toHaveLength(0);
    expect(
      entries.filter((entry) => entry.event === 'agent.bridge.failed')
    ).toEqual([
      expect.objectContaining({
        component: 'adapter-event-pipeline',
        context: expect.objectContaining({
          agentKind: 'grok',
          adapterVersion: ADAPTER_VERSION,
          runId: RUN_ID,
          sessionId: SESSION_ID,
          reason: 'dispose_failed'
        }),
        error: expect.objectContaining({
          name: 'Error',
          message: 'disposal rejected'
        })
      })
    ]);
  });
});
