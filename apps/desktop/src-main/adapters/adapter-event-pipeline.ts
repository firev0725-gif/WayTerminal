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
import { serializeError } from '../observability/structured-logger';

import type { AdapterEventSink } from './agent-adapter';

/**
 * The ordered stages every bridge submission passes through, plus `closed`,
 * which is not one of the six: it records a submission refused because the
 * pipeline is no longer accepting at all. Attributing that to `authenticate`
 * would name a stage that never ran.
 */
export type AdapterEventStage =
  | 'closed'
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
  | 'event_id_reused'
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
 * How many distinct Agent Sessions may hold ordering state before one binds.
 * A real bridge presents exactly one; the allowance exists so a single
 * malformed identity cannot lock a Run out of observation, not so an
 * authenticated but malfunctioning bridge can invent identities forever.
 */
const MAX_UNBOUND_AGENT_SESSIONS = 8;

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
 *
 * Both methods are Main-owned and must not throw. The pipeline deliberately
 * does not guard them: a bridge is untrusted input and its failures are typed
 * rejections, but a consumer that throws is a Main-side defect, and there is
 * no degradation reason that could describe it honestly — recording it as an
 * Adapter integration fault would blame the Adapter for our own bug. It fails
 * fast and visibly instead.
 */
export interface AdapterEventConsumer {
  applyEvent(event: AdapterAgentEvent): void;
  degrade(degradation: AdapterStreamDegradation): void;
}

/** The first stage that refused an event, with the degradation it implies. */
interface PipelineFailure {
  readonly stage: AdapterEventStage;
  readonly reason: AdapterEventRejectionReason;
  readonly degradation: {
    readonly reason: AdapterDegradationReason;
    readonly detail: string;
  } | null;
  /**
   * Extra correlation fields for the rejection trace, kept separate from the
   * pipeline's own expected identity so the two can never be confused.
   */
  readonly trace?: StructuredLogEntry['context'];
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
  /**
   * The Adapter version `probe` detected. Carried so every rejection names
   * the responsible installation: with several Adapters or several installs
   * of one Adapter active, a kind alone cannot identify who misbehaved.
   */
  readonly adapterVersion: string;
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

/** The payload's identity, as a fixed-order tuple. */
function payloadFingerprint(
  payload: AdapterAgentEvent['payload']
): readonly unknown[] {
  if (payload.type === 'activity') {
    return ['activity', payload.activity];
  }
  if (payload.type === 'attention') {
    return ['attention', payload.attention];
  }
  if (payload.type === 'health') {
    return payload.health === 'healthy'
      ? ['health', 'healthy']
      : ['health', payload.health, payload.reason, payload.detail];
  }
  return ['session_bound'];
}

/**
 * A canonical identity for an accepted event, so a repeated `eventId` can be
 * told apart from a reused one. Built from a fixed-order tuple rather than
 * serializing the envelope directly, because JSON key order follows the wire
 * object and two identical events could otherwise fingerprint differently.
 * Compared only, never logged — the payload may carry Adapter detail text.
 */
function eventFingerprint(event: AdapterAgentEvent): string {
  return JSON.stringify([
    event.agentKind,
    event.contractVersion,
    event.runId,
    event.agentSessionId,
    event.sequence,
    event.occurredAt,
    payloadFingerprint(event.payload)
  ]);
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
  readonly #adapterVersion: string;
  readonly #capabilities: AdapterCapabilities;
  readonly #consumer: AdapterEventConsumer;
  readonly #logSink: StructuredLogSink;

  /**
   * Every accepted eventId for this Run, mapped to the identity of the event
   * that claimed it. The fingerprint is what lets dedupe tell an exact replay
   * (benign at-least-once delivery) from an `eventId` reused for a different
   * fact — dropping the latter as a "duplicate" would silently discard a real
   * fact and leave the axes stale with no degradation to explain it.
   *
   * Only accepted events enter here, so rejected traffic cannot grow it; a
   * Run's accepted event count is bounded by its lifetime and the map dies
   * with the pipeline. Evicting entries would silently reopen the duplicate
   * window, which is exactly the hidden fallback this stage exists to prevent.
   */
  readonly #acceptedEvents = new Map<string, string>();

  /**
   * Stream position **per Agent Session**, as the ordering contract is
   * defined. A single per-Run counter would let one session poison another:
   * before anything is bound, a rejected event for session A at sequence 99
   * would push the position to 99, and the legitimate session B's stream
   * starting at 0 would then be refused as out-of-order until it reached 100.
   * Entries for sessions that never bound are dropped the moment one does —
   * from then on they are `binding_conflict` and can never reach ordering.
   */
  readonly #sequences = new Map<string, number>();

  #agentSessionId: string | null = null;
  #lastAcceptedEventId: string | null = null;
  #closed = false;
  #terminalEventRecorded = false;

  #accepted = 0;
  #rejected = 0;
  #duplicates = 0;

  constructor(options: AdapterEventPipelineOptions) {
    this.#runId = options.runId;
    this.#sessionId = options.sessionId;
    this.#agentKind = options.agentKind;
    this.#authToken = options.authToken;
    this.#contractVersion = options.contractVersion;
    this.#adapterVersion = options.adapterVersion;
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
      this.#reject('closed', 'pipeline_closed');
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

    // Stages 3-6, applied in order; the first failing stage names the
    // rejection. Bookkeeping is deliberately separated from the checks so a
    // rejected event can still consume its place in the stream — see
    // `#advancePastRejected`.
    const failure = this.#evaluate(event);
    if (failure === null) {
      if (this.#agentSessionId === null) {
        this.#agentSessionId = event.agentSessionId;
        // Every other session is `binding_conflict` from here on and can
        // never reach the order stage, so its position is dead weight. Only
        // the candidate positions go — dedupe state must survive binding.
        this.#sequences.clear();
      }
      this.#sequences.set(event.agentSessionId, event.sequence);
      this.#lastAcceptedEventId = event.eventId;
      this.#acceptedEvents.set(event.eventId, eventFingerprint(event));
      this.#accepted += 1;
      this.#consumer.applyEvent(event);
      return;
    }

    if (failure.reason === 'duplicate') {
      this.#duplicates += 1;
    }
    this.#advancePastRejected(event, failure.reason);
    this.#reject(
      failure.stage,
      failure.reason,
      event.agentSessionId,
      failure.trace
    );
    if (failure.degradation !== null) {
      this.#degrade(
        failure.degradation.reason,
        failure.degradation.detail,
        this.#degradationCandidate(event)
      );
    }
    // Checked after the rejection is recorded, so the log reads in the order
    // it happened: this event was refused, and that refusal was the one that
    // exhausted the bridge's candidate allowance.
    this.#enforceUnboundSessionLimit();
  }

  /** The first stage that refuses this event, or `null` when all six pass. */
  #evaluate(event: AdapterAgentEvent): PipelineFailure | null {
    // Stage 3 — Version-gate.
    if (event.contractVersion !== this.#contractVersion) {
      return {
        stage: 'version_gate',
        reason: 'contract_version_mismatch',
        degradation: {
          reason: 'contract_version_mismatch',
          detail: `event speaks contract ${event.contractVersion}, negotiated ${this.#contractVersion}`
        }
      };
    }
    const undeclared = this.#undeclaredCapability(event);
    if (undeclared !== null) {
      return {
        stage: 'version_gate',
        reason: 'capability_not_declared',
        degradation: {
          reason: 'event_stream_violation',
          detail: `event asserts ${undeclared}, which the Adapter did not declare`
        }
      };
    }

    // Stage 4 — Correlate.
    if (event.runId !== this.#runId) {
      return {
        stage: 'correlate',
        reason: 'foreign_run',
        degradation: {
          reason: 'event_stream_violation',
          detail: 'bridge submitted an event for a foreign Run'
        },
        // Without the submitted value the trace says only that a mismatch
        // happened, never where the event claimed to belong.
        trace: { submittedRunId: event.runId }
      };
    }
    if (event.agentKind !== this.#agentKind) {
      return {
        stage: 'correlate',
        reason: 'foreign_agent_kind',
        degradation: {
          reason: 'event_stream_violation',
          detail: `event claims agent kind ${event.agentKind}, observed ${this.#agentKind}`
        },
        trace: { submittedAgentKind: event.agentKind }
      };
    }
    if (
      this.#agentSessionId !== null &&
      this.#agentSessionId !== event.agentSessionId
    ) {
      return {
        stage: 'correlate',
        reason: 'binding_conflict',
        degradation: {
          reason: 'event_stream_violation',
          detail: 'bridge submitted an event for a second Agent Session on one Run'
        }
      };
    }

    // Stage 5 — Dedupe. An exact replay is dropped and counted, never
    // applied, and never degrades: at-least-once delivery is normal bridge
    // behavior. An `eventId` reused for a *different* fact is not a replay —
    // dropping it silently would discard a real fact (a `turn_finished`
    // behind a stale `working`, say) and leave the axes wrong with nothing
    // recording why, so it is a stream violation.
    const claimed = this.#acceptedEvents.get(event.eventId);
    if (claimed !== undefined) {
      if (claimed === eventFingerprint(event)) {
        return { stage: 'dedupe', reason: 'duplicate', degradation: null };
      }
      return {
        stage: 'dedupe',
        reason: 'event_id_reused',
        degradation: {
          reason: 'event_stream_violation',
          detail: 'bridge reused an accepted eventId for a different event'
        }
      };
    }

    // Stage 6 — Order, per Agent Session. Streams start at zero and advance
    // by exactly one.
    const position = this.#sequences.get(event.agentSessionId);
    const expected =
      position === undefined ? ADAPTER_EVENT_INITIAL_SEQUENCE : position + 1;
    if (event.sequence < expected) {
      return {
        stage: 'order',
        reason: 'out_of_order',
        degradation: {
          reason: 'event_stream_violation',
          detail: `event sequence ${event.sequence} is stale; expected ${expected}`
        }
      };
    }
    if (event.sequence > expected) {
      return {
        stage: 'order',
        reason: 'missing',
        degradation: {
          reason: 'event_stream_violation',
          detail: `event sequence ${event.sequence} skips ${expected}`
        }
      };
    }

    return null;
  }

  /**
   * The bridge failed mid-stream. Surfaces as a typed degradation, never an
   * exception, and the pipeline stops accepting: nothing can be known about
   * the Agent once its only fact channel is gone. Idempotent.
   */
  bridgeDisconnected(detail: string): void {
    this.#failStream('bridge_disconnected', detail);
  }

  /**
   * Terminal failure: degrade with a typed reason, stop accepting, and drop
   * the ordering state, which nothing can reach once the pipeline is closed.
   * Idempotent.
   */
  #failStream(reason: AdapterDegradationReason, detail: string): void {
    if (this.#closed) {
      return;
    }
    this.#recordTerminalFailure(reason);
    this.#degrade(reason, detail);
  }

  /**
   * One Run observes at most one Agent Session, so a bridge that keeps
   * presenting new identities without ever producing an acceptable event is
   * malfunctioning — and its candidates would otherwise grow Main's heap for
   * as long as it kept inventing them. Past the cap the bridge is failed
   * rather than trusted further.
   */
  #enforceUnboundSessionLimit(): void {
    if (
      this.#agentSessionId !== null ||
      this.#sequences.size <= MAX_UNBOUND_AGENT_SESSIONS
    ) {
      return;
    }
    this.#failStream(
      'event_stream_violation',
      `bridge presented ${this.#sequences.size} Agent Sessions without binding one`
    );
  }

  /**
   * Stops accepting synchronously without claiming a teardown outcome.
   *
   * Disposal may settle later, but events must be refused from the instant
   * Run teardown begins. Keeping that intake transition separate from
   * `close()` lets the coordinator emit `agent.bridge.closed` only after
   * disposal succeeds; a disposal failure can therefore be the bridge's one
   * terminal record instead of contradicting an earlier clean-close record.
   */
  stopAccepting(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#releaseStreamState();
  }

  /**
   * Clean teardown: stop accepting and record success without degrading,
   * because the Run's own lifecycle reconciliation (`run_ended`) owns what
   * an ended Run's axes read. Idempotent, including after `stopAccepting()`.
   */
  close(): void {
    if (this.#terminalEventRecorded) {
      return;
    }
    this.stopAccepting();
    this.#terminalEventRecorded = true;
    this.#log('info', 'agent.bridge.closed', {
      agentKind: this.#agentKind,
      adapterVersion: this.#adapterVersion,
      runId: this.#runId,
      sessionId: this.#sessionId,
      agentSessionId: this.#agentSessionId,
      lastAcceptedEventId: this.#lastAcceptedEventId
    });
  }

  /**
   * Failed bridge establishment or disposal. The coordinator knows which
   * lifecycle operation failed, while the pipeline owns the terminal
   * transition and its full bridge identity. Exactly one of `close()` and
   * `closeWithFailure()` can produce a terminal record.
   */
  closeWithFailure(
    reason: 'observe_failed' | 'dispose_failed',
    error: unknown
  ): void {
    this.#recordTerminalFailure(reason, error);
  }

  #recordTerminalFailure(
    reason:
      | AdapterDegradationReason
      | 'observe_failed'
      | 'dispose_failed',
    error?: unknown
  ): boolean {
    if (this.#terminalEventRecorded) {
      return false;
    }
    this.stopAccepting();
    this.#terminalEventRecorded = true;
    this.#log(
      'warn',
      'agent.bridge.failed',
      {
        agentKind: this.#agentKind,
        adapterVersion: this.#adapterVersion,
        runId: this.#runId,
        sessionId: this.#sessionId,
        agentSessionId: this.#agentSessionId,
        reason,
        lastAcceptedEventId: this.#lastAcceptedEventId
      },
      error
    );
    return true;
  }

  /**
   * Drops the per-stream bookkeeping once the pipeline is closed. Nothing can
   * reach ordering or dedupe again, so holding it only pins memory for as
   * long as the caller holds the pipeline.
   */
  #releaseStreamState(): void {
    this.#sequences.clear();
    this.#acceptedEvents.clear();
  }

  /** Whether this event is part of the stream this pipeline observes. */
  #belongsToStream(event: AdapterAgentEvent): boolean {
    return (
      event.runId === this.#runId &&
      event.agentKind === this.#agentKind &&
      (this.#agentSessionId === null ||
        this.#agentSessionId === event.agentSessionId)
    );
  }

  /**
   * A rejected event still consumed its place in the stream. Without this the
   * stream wedges: a bridge numbers its events monotonically and never learns
   * that one was refused, so after a rejected sequence 1 every later event
   * (2, 3, 4 …) would be refused as `missing` for the rest of the Run while
   * the pipeline stayed misleadingly open. The same is true of a real gap —
   * refusing to move past it would turn one lost event into a dead stream.
   *
   * So the position advances to any sequence this stream has presented, and
   * never rewinds. What was lost is recorded by the rejection and its
   * degradation; recovery is what the next in-order event is for. Excluded:
   * duplicates (their slot was consumed when first accepted) and events that
   * are not ours (a foreign Run or a conflicting Agent Session must never
   * move our position).
   *
   * The advance lands on the event's **own** Agent Session, never on a shared
   * per-Run counter, so a rejected event for one session can never push
   * another session's stream out of order before either has bound.
   */
  #advancePastRejected(
    event: AdapterAgentEvent,
    reason: AdapterEventRejectionReason
  ): void {
    if (reason === 'duplicate' || !this.#belongsToStream(event)) {
      return;
    }
    const position = this.#sequences.get(event.agentSessionId);
    if (position !== undefined && event.sequence <= position) {
      return;
    }
    this.#sequences.set(event.agentSessionId, event.sequence);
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

  /**
   * The Agent Session a degradation may attribute to when none is bound yet.
   * Only an event that correlates to this Run and kind can name one: adopting
   * a foreign event's session would hand the consumer provenance for a
   * Run/Session pairing that cannot exist.
   */
  #degradationCandidate(event: AdapterAgentEvent): string | null {
    return event.runId === this.#runId && event.agentKind === this.#agentKind
      ? event.agentSessionId
      : null;
  }

  #reject(
    stage: AdapterEventStage,
    reason: AdapterEventRejectionReason,
    agentSessionId: string | null = null,
    trace: StructuredLogEntry['context'] = {}
  ): void {
    this.#rejected += 1;
    this.#log('warn', 'agent.event.rejected', {
      stage,
      reason,
      ...trace,
      // Adapter kind and probed version name the responsible installation:
      // with several Adapters or several installs of one Adapter active, the
      // Run alone cannot say who misbehaved.
      agentKind: this.#agentKind,
      adapterVersion: this.#adapterVersion,
      runId: this.#runId,
      // The subject of a rejection is the *submitted* event, so its own Agent
      // Session wins. Preferring the bound one would hide the offender in
      // exactly the case that needs naming: a `binding_conflict` would be
      // logged against the session it conflicted with. Falls back to the
      // bound session for refusals with no parsed event to name.
      agentSessionId: agentSessionId ?? this.#agentSessionId,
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
      // Unlike a rejection, a degradation describes *our* stream — the one
      // whose axes go unknown — so the bound session wins here.
      agentSessionId: this.#agentSessionId ?? agentSessionId,
      reason,
      detail,
      axes: ALL_AXES
    });
  }

  #log(
    level: StructuredLogEntry['level'],
    event: string,
    context: StructuredLogEntry['context'],
    error?: unknown
  ): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level,
      component: 'adapter-event-pipeline',
      event,
      runId: this.#runId,
      durationMs: undefined,
      context,
      error: error === undefined ? undefined : serializeError(error)
    });
  }
}
