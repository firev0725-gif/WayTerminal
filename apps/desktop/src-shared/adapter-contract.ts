import { z } from 'zod';

/**
 * Adapter-addressable agent kinds: the first-class Agent Adapters of V1
 * (Grok Build, Codex, OpenCode, Pi). This is deliberately a subset of the
 * persisted Session `AgentType` — 'generic' and 'none' Sessions are
 * launchable but can never be observed, so they have no Adapter kind.
 */
export const agentKindSchema = z.enum(['codex', 'opencode', 'pi', 'grok']);

export type AgentKind = z.infer<typeof agentKindSchema>;

/**
 * Per-axis observability an Adapter declares. An axis whose capability is
 * `false` reads `unknown` in every Snapshot — it is never an integration
 * failure and never composes as `none`.
 */
export const adapterCapabilitiesSchema = z
  .object({
    activity: z.boolean(),
    attention: z
      .object({
        approval: z.boolean(),
        input: z.boolean()
      })
      .strict()
  })
  .strict();

export type AdapterCapabilities = z.infer<typeof adapterCapabilitiesSchema>;

/** Typed reasons a version probe can fail to establish compatibility. */
export const adapterProbeFailureReasonSchema = z.enum([
  'not_installed',
  'version_detection_failed',
  'contract_version_mismatch'
]);

export type AdapterProbeFailureReason = z.infer<
  typeof adapterProbeFailureReasonSchema
>;

/**
 * Typed reasons Integration Health can degrade. `run_ended` is the absence
 * of fact (the Run exited; nothing is known), never a fabricated
 * `turn_finished`.
 *
 * The first three are failures to ever establish an integration, and they
 * are degradations rather than "unobserved": a Session whose Run explicitly
 * asked for an Agent, and did not get one, must not be indistinguishable
 * from a plain shell that never asked. Which of them occurred is exactly
 * what a user needs to diagnose why observation is unavailable.
 */
const unavailableEstablishmentReasonValues = [
  'not_installed',
  'version_detection_failed',
  'adapter_launch_failed'
] as const;

const unavailableHealthEventReasonValues = [
  'bridge_disconnected',
  'contract_version_mismatch'
] as const;

const degradedHealthEventReasonValues = [
  'authentication_failed',
  'event_stream_violation'
] as const;

export const adapterDegradationReasonSchema = z.enum([
  ...unavailableEstablishmentReasonValues,
  'run_ended',
  ...unavailableHealthEventReasonValues,
  ...degradedHealthEventReasonValues
]);

export type AdapterDegradationReason = z.infer<
  typeof adapterDegradationReasonSchema
>;

/**
 * Reasons a bridge may report for `degraded`/`unavailable` health events.
 * Everything a live bridge cannot truthfully claim is excluded: `run_ended`
 * is a Main-owned Run-lifecycle fact, and the three establishment failures
 * are impossible to report from a bridge that, by existing, proves the
 * Adapter was installed, version-detected, and launched.
 */
export const adapterHealthEventReasonSchema = z.enum([
  ...unavailableHealthEventReasonValues,
  ...degradedHealthEventReasonValues
]);

export type AdapterHealthEventReason = z.infer<
  typeof adapterHealthEventReasonSchema
>;

const degradedHealthEventReasonSchema = z.enum(
  degradedHealthEventReasonValues
);

const unavailableHealthEventReasonSchema = z.enum(
  unavailableHealthEventReasonValues
);

type UnhealthyIntegrationHealth = 'degraded' | 'unavailable';

function mapReasonsToHealth<
  const Reasons extends readonly string[],
  const Health extends UnhealthyIntegrationHealth
>(
  reasons: Reasons,
  health: Health
): Readonly<Record<Reasons[number], Health>> {
  return Object.freeze(
    Object.fromEntries(
      reasons.map((reason) => [reason, health])
    ) as Record<Reasons[number], Health>
  );
}

/**
 * The one health policy for every typed degradation reason. The wire schema
 * below derives its legal bridge-event pairs from the same reason groups,
 * and Main reuses this map for pipeline degradations. `run_ended` is absent:
 * Run exit changes knowledge of the axes, not Integration Health.
 */
export const integrationHealthByDegradationReason = Object.freeze({
  ...mapReasonsToHealth(
    unavailableEstablishmentReasonValues,
    'unavailable'
  ),
  ...mapReasonsToHealth(
    unavailableHealthEventReasonValues,
    'unavailable'
  ),
  ...mapReasonsToHealth(degradedHealthEventReasonValues, 'degraded')
}) satisfies Readonly<
  Record<
    Exclude<AdapterDegradationReason, 'run_ended'>,
    UnhealthyIntegrationHealth
  >
>;

/**
 * The Agent Observation Bridge wire envelope. Bridges submit unknown wire
 * data through `AdapterEventSink.submit`; this schema is the validation edge
 * shared by Main and every WP7+ bridge. Events assert facts only: `unknown`
 * is absence of fact and is therefore never representable on the wire.
 */
export const adapterAgentEventSchema = z
  .object({
    eventId: z.string().min(1),
    agentKind: agentKindSchema,
    contractVersion: z.number().int().min(1),
    runId: z.uuid(),
    agentSessionId: z.string().min(1),
    sequence: z.number().int().nonnegative(),
    occurredAt: z.string().min(1),
    payload: z.discriminatedUnion('type', [
      z
        .object({
          type: z.literal('activity'),
          activity: z.enum(['working', 'turn_finished'])
        })
        .strict(),
      z
        .object({
          type: z.literal('attention'),
          attention: z.enum(['none', 'approval_required', 'input_required'])
        })
        .strict(),
      z
        .discriminatedUnion('health', [
          z
            .object({
              type: z.literal('health'),
              health: z.literal('healthy')
            })
            .strict(),
          z
            .object({
              type: z.literal('health'),
              health: z.literal('degraded'),
              reason: degradedHealthEventReasonSchema,
              detail: z.string().min(1)
            })
            .strict(),
          z
            .object({
              type: z.literal('health'),
              health: z.literal('unavailable'),
              reason: unavailableHealthEventReasonSchema,
              detail: z.string().min(1)
            })
            .strict()
        ]),
      z
        .object({
          type: z.literal('session_bound')
        })
        .strict()
    ])
  })
  .strict();

export type AdapterAgentEvent = z.infer<typeof adapterAgentEventSchema>;

/**
 * What a bridge actually hands to `AdapterEventSink.submit`. The per-Run
 * authentication token rides outside the event envelope because the pipeline
 * authenticates before it validates: an unauthenticated caller must never
 * reach the schema stage, and the envelope itself stays a pure statement of
 * agent facts with no credential in it.
 *
 * `event` is deliberately unknown here — `adapterAgentEventSchema` is applied
 * by the pipeline's validate stage, so a malformed event is a typed
 * `schema_invalid` rejection rather than a malformed submission.
 */
export const adapterBridgeSubmissionSchema = z
  .object({
    authToken: z.string().min(1),
    event: z.unknown()
  })
  .strict();

export type AdapterBridgeSubmission = z.infer<
  typeof adapterBridgeSubmissionSchema
>;

/**
 * The first `sequence` every Agent Session stream must carry. Streams start
 * at zero and advance by exactly one, which is what makes a gap detectable
 * from the very first event instead of only after an arbitrary baseline.
 */
export const ADAPTER_EVENT_INITIAL_SEQUENCE = 0;

/**
 * The Main-owned Agent Status read model, revisioned like the WP5
 * interaction model. Three orthogonal axes — Agent Activity, Agent
 * Attention, Integration Health — plus the provenance needed to trace every
 * value: capabilities, adapter/contract version, last accepted event, and
 * the degradation record explaining any `unknown`.
 */
export const agentStatusSnapshotSchema = z
  .object({
    sessionId: z.uuid(),
    runId: z.uuid().nullable(),
    agentKind: agentKindSchema.nullable(),
    activity: z.enum(['unknown', 'working', 'turn_finished']),
    attention: z.enum([
      'unknown',
      'none',
      'approval_required',
      'input_required'
    ]),
    integrationHealth: z.enum(['healthy', 'degraded', 'unavailable']),
    capabilities: adapterCapabilitiesSchema.nullable(),
    source: z
      .object({
        adapterVersion: z.string().min(1),
        contractVersion: z.number().int().min(1)
      })
      .strict()
      .nullable(),
    lastEvent: z
      .object({
        eventId: z.string().min(1),
        kind: z.string().min(1),
        occurredAt: z.string().min(1)
      })
      .strict()
      .nullable(),
    degradation: z
      .object({
        reason: adapterDegradationReasonSchema,
        detail: z.string().min(1)
      })
      .strict()
      .nullable(),
    revision: z.number().int().nonnegative()
  })
  .strict();

export type AgentStatusSnapshot = z.infer<typeof agentStatusSnapshotSchema>;

export const agentStatusChannels = {
  snapshot: 'agentStatus:snapshot',
  updated: 'agentStatus:updated'
} as const;

export const agentStatusSnapshotRequestSchema = z
  .object({
    workspaceId: z.uuid()
  })
  .strict();

export type AgentStatusSnapshotRequest = z.infer<
  typeof agentStatusSnapshotRequestSchema
>;

/** Snapshot list for one Workspace; empty when nothing is observed. */
export const agentStatusSnapshotListSchema = z
  .object({
    snapshots: z.array(agentStatusSnapshotSchema)
  })
  .strict();

export type AgentStatusSnapshotList = z.infer<
  typeof agentStatusSnapshotListSchema
>;

export const agentStatusErrorCodes = [
  'INVALID_REQUEST',
  'UNKNOWN_WORKSPACE',
  'INTERNAL_ERROR'
] as const;

export type AgentStatusErrorCode = (typeof agentStatusErrorCodes)[number];

export const agentStatusErrorSchema = z
  .object({
    code: z.enum(agentStatusErrorCodes),
    message: z.string().min(1)
  })
  .strict();

export const agentStatusSnapshotResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      value: agentStatusSnapshotListSchema
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: agentStatusErrorSchema
    })
    .strict()
]);

export type AgentStatusSnapshotResult = z.infer<
  typeof agentStatusSnapshotResultSchema
>;

/** Revisioned Snapshot push; the Renderer drops stale revisions. */
export type AgentStatusUpdate = AgentStatusSnapshot;

export interface AgentStatusApi {
  snapshot(
    request: AgentStatusSnapshotRequest
  ): Promise<AgentStatusSnapshotResult>;
  onUpdated(listener: (update: AgentStatusUpdate) => void): () => void;
}
