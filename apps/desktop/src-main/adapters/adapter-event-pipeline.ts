import {
  ADAPTER_EVENT_INITIAL_SEQUENCE,
  adapterAgentEventSchema,
  adapterBridgeSubmissionSchema,
  type AdapterAgentEvent,
  type AdapterCapabilities,
  type AdapterDegradationReason,
  type AgentKind
} from '../../src-shared/adapter-contract';
import type {
  StructuredLogEntry,
  StructuredLogSink
} from '../observability/structured-logger';

import type { AdapterEventSink } from './agent-adapter';

/** The ordered stages every bridge submission passes through. */
export type AdapterEventStage =
  | 'authenticate'
  | 'validate'
  | 'version_gate'
  | 'correlate'
  | 'dedupe'
  | 'order';

/** Typed reason one stage refused a submission. */
export type AdapterEventRejectionReason =
  | 'pipeline_closed'
  | 'authentication_failed'
  | 'schema_invalid'
  | 'contract_version_mismatch'
  | 'capability_not_declared'
  | 'foreign_run'
  | 'foreign_agent_kind'
  | 'binding_conflict'
  | 'duplicate'
  | 'out_of_order'
  | 'missing';

/**
 * The observable axes a stream violation invalidates. Both axes are affected
 * whenever the pipeline cannot account for what it missed: a gap may have
 * carried any axis change, so claiming either axis still holds would be
 * asserting a fact the stream no longer supports.
 */
export type AgentStatusAxis = 'activity' | 'attention';

const ALL_AXES: readonly AgentStatusAxis[] = ['activity', 'attention'];

/**
 * A typed degradation signal: the affected axes must read `unknown` until
 * live events re-establish them, and Integration Health records the reason.
 */
export interface AdapterStreamDegradation {
  readonly runId: string;
  readonly agentSessionId: string | null;
  readonly reason: AdapterDegradationReason;
  readonly detail: string;
  readonly axes: readonly AgentStatusAxis[];
}

/**
 * What the pipeline feeds. In WP6 this is the AgentStatusModel (WP6-04); the
 * pipeline knows nothing about how a Snapshot is composed, only that these
 * two facts are the entire vocabulary it may express.
 */
export interface AdapterEventConsumer {
  applyEvent(event: AdapterAgentEvent): void;
  degrade(degradation: AdapterStreamDegradation): void;
}

export interface AdapterEventPipelineStats {
  readonly accepted: number;
  readonly rejected: number;
  readonly duplicates: number;
}

export interface AdapterEventPipelineOptions {
  readonly runId: string;
  readonly sessionId: string;
  readonly agentKind: AgentKind;
  /** Per-Run random token every bridge submission must carry. */
  readonly authToken: string;
  /** The contract version negotiated by `AdapterRegistry.probe`. */
  readonly contractVersion: number;
  /** Capabilities the probed Adapter declared; ungated axes cannot be written. */
  readonly capabilities: AdapterCapabilities;
  readonly consumer: AdapterEventConsumer;
  readonly logSink: StructuredLogSink;
}

/**
 * Pulls the credential out of an untrusted submission. Anything that is not
 * an object carrying a string `authToken` yields the empty string, which no
 * real per-Run token can match.
 */
function readAuthToken(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) {
    return '';
  }
  const candidate = (raw as { authToken?: unknown }).authToken;
  return typeof candidate === 'string' ? candidate : '';
}

/** Constant-time-ish token comparison; never short-circuits on first mismatch. */
function tokensMatch(expected: string, actual: string): boolean {
  if (expected.length !== actual.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * The only path an Agent event may take into state. One pipeline observes
 * exactly one Run; every submission crosses six ordered stages
 * (authenticate → validate → version-gate → correlate → dedupe → order) and
 * only a submission that clears all six reaches the consumer.
 *
 * `submit` never throws: the bridge is untrusted input, so every refusal is a
 * typed, logged rejection rather than an exception crossing the bridge.
 */
export class AdapterEventPipeline implements AdapterEventSink {
  readonly #runId: string;
  readonly #sessionId: string;
  readonly #agentKind: AgentKind;
  readonly #authToken: string;
  readonly #contractVersion: number;
  readonly #capabilities: AdapterCapabilities;
  readonly #consumer: AdapterEventConsumer;
  readonly #logSink: StructuredLogSink;

  /**
   * Every accepted eventId for this Run. A Run's event count is bounded by
   * its lifetime and the set dies with the pipeline; evicting entries would
   * silently reopen the duplicate window, which is exactly the hidden
   * fallback the dedupe stage exists to prevent.
   */
  readonly #seenEventIds = new Set<string>();

  #agentSessionId: string | null = null;
  #lastSequence: number | null = null;
  #lastAcceptedEventId: string | null = null;
  #closed = false;

  #accepted = 0;
  #rejected = 0;
  #duplicates = 0;

  constructor(options: AdapterEventPipelineOptions) {
    this.#runId = options.runId;
    this.#sessionId = options.sessionId;
    this.#agentKind = options.agentKind;
    this.#authToken = options.authToken;
    this.#contractVersion = options.contractVersion;
    this.#capabilities = options.capabilities;
    this.#consumer = options.consumer;
    this.#logSink = options.logSink;
  }

  get stats(): AdapterEventPipelineStats {
    return {
      accepted: this.#accepted,
      rejected: this.#rejected,
      duplicates: this.#duplicates
    };
  }

  /** The Agent Session bound to this Run, once an event established it. */
  get agentSessionId(): string | null {
    return this.#agentSessionId;
  }

  get closed(): boolean {
    return this.#closed;
  }

  submit(raw: unknown): void {
    if (this.#closed) {
      this.#reject('authenticate', 'pipeline_closed');
      return;
    }

    // Stage 1 — Authenticate. Runs before validation so an unauthenticated
    // caller never reaches the schema stage. This extracts a credential from
    // untrusted input and judges nothing else: a submission that carries the
    // right token but the wrong shape is a validate-stage concern, and
    // reporting it as an authentication failure would be a false reason.
    if (!tokensMatch(this.#authToken, readAuthToken(raw))) {
      this.#reject('authenticate', 'authentication_failed');
      this.#degrade(
        'authentication_failed',
        'bridge submission failed per-Run authentication'
      );
      return;
    }

    // Stage 2 — Validate. The submission wrapper and the wire envelope are
    // both schema edges; the envelope is typed from here on.
    const submission = adapterBridgeSubmissionSchema.safeParse(raw);
    const parsed = submission.success
      ? adapterAgentEventSchema.safeParse(submission.data.event)
      : submission;
    if (!parsed.success) {
      this.#reject('validate', 'schema_invalid');
      this.#degrade(
        'event_stream_violation',
        'bridge submitted an event that failed envelope validation'
      );
      return;
    }
    const event = parsed.data;

    // Stage 3 — Version-gate.
    if (event.contractVersion !== this.#contractVersion) {
      this.#reject('version_gate', 'contract_version_mismatch', event.agentSessionId);
      this.#degrade(
        'contract_version_mismatch',
        `event speaks contract ${event.contractVersion}, negotiated ${this.#contractVersion}`,
        event.agentSessionId
      );
      return;
    }
    const undeclared = this.#undeclaredCapability(event);
    if (undeclared !== null) {
      this.#reject('version_gate', 'capability_not_declared', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        `event asserts ${undeclared}, which the Adapter did not declare`,
        event.agentSessionId
      );
      return;
    }

    // Stage 4 — Correlate.
    if (event.runId !== this.#runId) {
      this.#reject('correlate', 'foreign_run', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        'bridge submitted an event for a foreign Run',
        event.agentSessionId
      );
      return;
    }
    if (event.agentKind !== this.#agentKind) {
      this.#reject('correlate', 'foreign_agent_kind', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        `event claims agent kind ${event.agentKind}, observed ${this.#agentKind}`,
        event.agentSessionId
      );
      return;
    }
    if (
      this.#agentSessionId !== null &&
      this.#agentSessionId !== event.agentSessionId
    ) {
      this.#reject('correlate', 'binding_conflict', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        'bridge submitted an event for a second Agent Session on one Run',
        event.agentSessionId
      );
      return;
    }

    // Stage 5 — Dedupe. A repeat is dropped and counted, never applied, and
    // never degrades: at-least-once delivery is normal bridge behavior.
    if (this.#seenEventIds.has(event.eventId)) {
      this.#duplicates += 1;
      this.#reject('dedupe', 'duplicate', event.agentSessionId);
      return;
    }

    // Stage 6 — Order. Streams start at zero and advance by exactly one.
    const expected =
      this.#lastSequence === null
        ? ADAPTER_EVENT_INITIAL_SEQUENCE
        : this.#lastSequence + 1;
    if (event.sequence < expected) {
      this.#reject('order', 'out_of_order', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        `event sequence ${event.sequence} is stale; expected ${expected}`,
        event.agentSessionId
      );
      return;
    }
    if (event.sequence > expected) {
      this.#reject('order', 'missing', event.agentSessionId);
      this.#degrade(
        'event_stream_violation',
        `event sequence ${event.sequence} skips ${expected}`,
        event.agentSessionId
      );
      return;
    }

    this.#agentSessionId = event.agentSessionId;
    this.#lastSequence = event.sequence;
    this.#lastAcceptedEventId = event.eventId;
    this.#seenEventIds.add(event.eventId);
    this.#accepted += 1;
    this.#consumer.applyEvent(event);
  }

  /**
   * The bridge failed mid-stream. Surfaces as a typed degradation, never an
   * exception, and the pipeline stops accepting: nothing can be known about
   * the Agent once its only fact channel is gone. Idempotent.
   */
  bridgeDisconnected(detail: string): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#log('warn', 'agent.bridge.failed', {
      runId: this.#runId,
      sessionId: this.#sessionId,
      agentSessionId: this.#agentSessionId,
      reason: 'bridge_disconnected',
      lastAcceptedEventId: this.#lastAcceptedEventId
    });
    this.#degrade('bridge_disconnected', detail);
  }

  /**
   * Clean teardown: the pipeline stops accepting without degrading, because
   * the Run's own lifecycle reconciliation (`run_ended`) owns what an ended
   * Run's axes read. Idempotent.
   */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#log('info', 'agent.bridge.closed', {
      runId: this.#runId,
      sessionId: this.#sessionId,
      agentSessionId: this.#agentSessionId,
      lastAcceptedEventId: this.#lastAcceptedEventId
    });
  }

  /**
   * Which capability an event asserts without the Adapter having declared it,
   * or `null` when the event is within the declared surface. Capability
   * absence is not an integration failure — but an event asserting an
   * undeclared axis is a contract violation.
   */
  #undeclaredCapability(event: AdapterAgentEvent): string | null {
    const { payload } = event;
    if (payload.type === 'activity') {
      return this.#capabilities.activity ? null : 'activity';
    }
    if (payload.type !== 'attention') {
      return null;
    }
    const { approval, input } = this.#capabilities.attention;
    if (payload.attention === 'approval_required') {
      return approval ? null : 'attention.approval';
    }
    if (payload.attention === 'input_required') {
      return input ? null : 'attention.input';
    }
    // `none` is a statement about the declared attention axes; with neither
    // declared there is no axis it could be describing.
    return approval || input ? null : 'attention';
  }

  #reject(
    stage: AdapterEventStage,
    reason: AdapterEventRejectionReason,
    agentSessionId: string | null = null
  ): void {
    this.#rejected += 1;
    this.#log('warn', 'agent.event.rejected', {
      stage,
      reason,
      runId: this.#runId,
      agentSessionId: this.#agentSessionId ?? agentSessionId,
      lastAcceptedEventId: this.#lastAcceptedEventId
    });
  }

  #degrade(
    reason: AdapterDegradationReason,
    detail: string,
    agentSessionId: string | null = null
  ): void {
    this.#consumer.degrade({
      runId: this.#runId,
      agentSessionId: this.#agentSessionId ?? agentSessionId,
      reason,
      detail,
      axes: ALL_AXES
    });
  }

  #log(
    level: StructuredLogEntry['level'],
    event: string,
    context: StructuredLogEntry['context']
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level,
      component: 'adapter-event-pipeline',
      event,
      runId: this.#runId,
      durationMs: undefined,
      context,
      error: undefined
    });
  }
}
