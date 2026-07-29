import type {
  AdapterAgentEvent,
  AdapterCapabilities,
  AdapterDegradationReason,
  AgentKind,
  AgentStatusSnapshot
} from '../../src-shared/adapter-contract';
import type {
  AdapterEventConsumer,
  AdapterStreamDegradation,
  AgentStatusAxis
} from '../adapters/adapter-event-pipeline';
import {
  consoleStructuredLogSink,
  type StructuredLogSink
} from '../observability/structured-logger';

type ActivityAxis = AgentStatusSnapshot['activity'];
type AttentionAxis = AgentStatusSnapshot['attention'];
type IntegrationHealth = AgentStatusSnapshot['integrationHealth'];

/** What an Adapter observing a Run declared at probe time. */
export interface AgentObservationBinding {
  readonly agentKind: AgentKind;
  readonly capabilities: AdapterCapabilities;
  readonly adapterVersion: string;
  readonly contractVersion: number;
}

export interface RunStartedInput {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly runId: string;
  /** Absent means unobserved — every Run in WP6 production. */
  readonly observation?: AgentObservationBinding | null;
  /**
   * The Agent this Run asked for when no observation could be established.
   * It keeps a Session that requested an Agent and did not get one
   * distinguishable from a plain shell that never asked — the axes still
   * read `unknown` (no capabilities), but the identity and the degradation
   * that follows say why.
   */
  readonly requestedAgentKind?: AgentKind | null;
}

export interface RunEndedInput {
  readonly sessionId: string;
  readonly runId: string;
}

export type AgentStatusListener = (snapshot: AgentStatusSnapshot) => void;

/**
 * How each link failure reads as Integration Health. `run_ended` is absent by
 * design: a Run exiting is not an integration fault, so it moves axes without
 * touching health (see `runEnded`).
 */
const HEALTH_BY_REASON: Readonly<
  Record<Exclude<AdapterDegradationReason, 'run_ended'>, IntegrationHealth>
> = {
  // No integration was ever established, so none is available. These are not
  // "unobserved": the Run asked for an Agent and did not get one.
  not_installed: 'unavailable',
  version_detection_failed: 'unavailable',
  adapter_launch_failed: 'unavailable',
  // The fact channel is gone; nothing more can arrive on it.
  bridge_disconnected: 'unavailable',
  // The Adapter cannot speak our contract at all.
  contract_version_mismatch: 'unavailable',
  // The link exists and answers, but not credibly.
  authentication_failed: 'degraded',
  // The link is alive; its stream is unreliable.
  event_stream_violation: 'degraded'
};

/**
 * A frozen private copy of what an Adapter declared. Every nested value a
 * Snapshot exposes is frozen where it is stored rather than cloned on each
 * read: the model only ever *replaces* these objects, never edits them, so
 * freezing on ingress is total and costs nothing per read. Without it a
 * consumer could set `snapshot.capabilities.activity = false` and silently
 * change what later Snapshots compose to — at the same revision, with no
 * push and no log, which is precisely the untraceable mutation the revision
 * counter exists to rule out.
 */
function freezeCapabilities(
  capabilities: AdapterCapabilities
): AdapterCapabilities {
  return Object.freeze({
    activity: capabilities.activity,
    attention: Object.freeze({
      approval: capabilities.attention.approval,
      input: capabilities.attention.input
    })
  });
}

interface AgentStatusEntry {
  readonly sessionId: string;
  readonly workspaceId: string;
  runId: string | null;
  agentKind: AgentKind | null;
  capabilities: AdapterCapabilities | null;
  source: AgentStatusSnapshot['source'];
  /**
   * The axes as *observed*. Capability gating is applied when composing a
   * Snapshot, never here, so a capability that is corrected later cannot
   * resurrect a value the model already threw away.
   */
  activity: ActivityAxis;
  attention: AttentionAxis;
  integrationHealth: IntegrationHealth;
  lastEvent: AgentStatusSnapshot['lastEvent'];
  degradation: AgentStatusSnapshot['degradation'];
  revision: number;
}

/**
 * The Main-owned Agent Status read model. It composes the three orthogonal,
 * capability-gated axes into the revisioned Snapshot, and it is the only
 * thing that decides what a Snapshot says — the pipeline decides only which
 * events are real.
 *
 * It implements `AdapterEventConsumer`, so the pipeline feeds it directly and
 * there is no other write path onto an axis.
 */
export class AgentStatusModel implements AdapterEventConsumer {
  readonly #entries = new Map<string, AgentStatusEntry>();
  /** Run correlation: a degradation names a Run, a Snapshot names a Session. */
  readonly #sessionByRun = new Map<string, string>();
  readonly #listeners = new Set<AgentStatusListener>();
  readonly #logSink: StructuredLogSink;

  constructor(logSink: StructuredLogSink = consoleStructuredLogSink) {
    this.#logSink = logSink;
  }

  onChanged(listener: AgentStatusListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  snapshot(sessionId: string): AgentStatusSnapshot | undefined {
    const entry = this.#entries.get(sessionId);
    return entry === undefined ? undefined : this.#compose(entry);
  }

  list(workspaceId: string): readonly AgentStatusSnapshot[] {
    return [...this.#entries.values()]
      .filter((entry) => entry.workspaceId === workspaceId)
      .map((entry) => this.#compose(entry));
  }

  /**
   * A Run started for this Session. With no Adapter observing it the Session
   * clears to the unobserved shape: axes `unknown` because nothing is known,
   * and health `healthy` because degradation is reserved for an integration
   * link that exists and is broken — reporting `unavailable` would paint
   * every plain shell Session as a failure. `agentKind` and `capabilities`
   * being null is what says "unobserved"; health does not carry that meaning.
   */
  runStarted(input: RunStartedInput): void {
    const observation = input.observation ?? null;
    const previous = this.#entries.get(input.sessionId);
    const before = previous === undefined ? null : this.#compose(previous);
    if (previous?.runId != null) {
      this.#sessionByRun.delete(previous.runId);
    }

    const entry: AgentStatusEntry = {
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      runId: input.runId,
      agentKind: observation?.agentKind ?? input.requestedAgentKind ?? null,
      // Copied, not adopted: the caller keeps its own object, and ours can
      // never be edited behind the model's back.
      capabilities:
        observation === null
          ? null
          : freezeCapabilities(observation.capabilities),
      source:
        observation === null
          ? null
          : Object.freeze({
              adapterVersion: observation.adapterVersion,
              contractVersion: observation.contractVersion
            }),
      activity: 'unknown',
      attention: 'unknown',
      integrationHealth: 'healthy',
      lastEvent: null,
      degradation: null,
      // Revisions are strictly monotonic per Session across Runs: a Renderer
      // holding an old Snapshot must never see the counter go backwards.
      revision: previous === undefined ? 0 : previous.revision + 1
    };
    this.#entries.set(input.sessionId, entry);
    this.#sessionByRun.set(input.runId, input.sessionId);
    this.#publish(entry, 'agent.status.changed', 'run_started', before);
  }

  /**
   * The Run exited. A *pending* axis cannot survive process exit and goes
   * `unknown` with reason `run_ended` — absence of fact, never a fabricated
   * `turn_finished`. An axis an event already **settled** stays: the agent
   * really did finish its turn, or really had nothing pending, and the
   * process exiting afterwards does not unmake that.
   *
   * Integration Health is left alone, because a Run ending is not an
   * integration fault.
   */
  runEnded(input: RunEndedInput): void {
    const entry = this.#entries.get(input.sessionId);
    if (entry === undefined || entry.runId !== input.runId) {
      // A stale or foreign Run must not clear a Session's live status.
      this.#logIgnored('run_ended', input.sessionId, input.runId);
      return;
    }

    const before = this.#compose(entry);
    const clearedActivity =
      entry.activity !== 'unknown' && entry.activity !== 'turn_finished';
    const clearedAttention =
      entry.attention !== 'unknown' && entry.attention !== 'none';
    if (clearedActivity) {
      entry.activity = 'unknown';
    }
    if (clearedAttention) {
      entry.attention = 'unknown';
    }
    entry.runId = null;

    // A link failure keeps its own diagnosis. Health still reflects it, so
    // overwriting the reason with `run_ended` would pair unhealthy status
    // with an unrelated cause and discard what is needed to diagnose the
    // bridge or protocol failure. `run_ended` is recorded only when it is
    // actually the thing explaining an `unknown`.
    if (entry.integrationHealth === 'healthy') {
      entry.degradation =
        clearedActivity || clearedAttention
          ? Object.freeze({
              reason: 'run_ended' as const,
              detail: 'the Run exited; nothing is known about the Agent'
            })
          : null;
    }
    entry.revision += 1;
    this.#sessionByRun.delete(input.runId);
    this.#publish(entry, 'agent.status.changed', 'run_ended', before, input.runId);
  }

  /** The only write path onto an axis: a pipeline-accepted event. */
  applyEvent(event: AdapterAgentEvent): void {
    const sessionId = this.#sessionByRun.get(event.runId);
    const entry =
      sessionId === undefined ? undefined : this.#entries.get(sessionId);
    if (entry === undefined) {
      this.#logIgnored('event', sessionId ?? null, event.runId);
      return;
    }

    const before = this.#compose(entry);
    const { payload } = event;
    entry.lastEvent = Object.freeze({
      eventId: event.eventId,
      kind: payload.type,
      occurredAt: event.occurredAt
    });

    if (payload.type === 'activity') {
      entry.activity = payload.activity;
    } else if (payload.type === 'attention') {
      entry.attention = payload.attention;
    } else if (payload.type === 'health') {
      if (payload.health === 'healthy') {
        entry.integrationHealth = 'healthy';
        entry.degradation = null;
      } else {
        entry.integrationHealth = payload.health;
        entry.degradation = Object.freeze({
          reason: payload.reason,
          detail: payload.detail
        });
      }
    }

    entry.revision += 1;
    this.#publish(
      entry,
      payload.type === 'health'
        ? 'agent.health.changed'
        : 'agent.status.changed',
      payload.type,
      before
    );
  }

  /** A typed stream degradation from the pipeline. */
  degrade(degradation: AdapterStreamDegradation): void {
    const sessionId = this.#sessionByRun.get(degradation.runId);
    const entry =
      sessionId === undefined ? undefined : this.#entries.get(sessionId);
    if (entry === undefined) {
      this.#logIgnored('degradation', sessionId ?? null, degradation.runId);
      return;
    }

    const before = this.#compose(entry);
    for (const axis of degradation.axes) {
      this.#clearAxis(entry, axis);
    }
    if (degradation.reason !== 'run_ended') {
      entry.integrationHealth = HEALTH_BY_REASON[degradation.reason];
    }
    entry.degradation = Object.freeze({
      reason: degradation.reason,
      detail: degradation.detail
    });
    entry.revision += 1;
    this.#publish(entry, 'agent.health.changed', degradation.reason, before);
  }

  #clearAxis(entry: AgentStatusEntry, axis: AgentStatusAxis): void {
    if (axis === 'activity') {
      entry.activity = 'unknown';
      return;
    }
    entry.attention = 'unknown';
  }

  /**
   * Capability gating happens here, at read time, so a gated axis reads
   * `unknown` in every Snapshot the Adapter touches. The pipeline already
   * refuses events that assert an undeclared axis; this is the second
   * guarantee, and it is the one that holds for values already stored when a
   * capability set changes.
   *
   * The Snapshot is frozen, and so is everything nested inside it: a status
   * change is only real if it went through a mutation here, bumped the
   * revision, logged, and pushed. A consumer editing a nested field would be
   * a change that did none of those.
   */
  #compose(entry: AgentStatusEntry): AgentStatusSnapshot {
    const capabilities = entry.capabilities;
    return Object.freeze({
      sessionId: entry.sessionId,
      runId: entry.runId,
      agentKind: entry.agentKind,
      activity:
        capabilities !== null && capabilities.activity
          ? entry.activity
          : 'unknown',
      attention: this.#composeAttention(entry, capabilities),
      integrationHealth: entry.integrationHealth,
      capabilities,
      source: entry.source,
      lastEvent: entry.lastEvent,
      degradation: entry.degradation,
      revision: entry.revision
    });
  }

  #composeAttention(
    entry: AgentStatusEntry,
    capabilities: AdapterCapabilities | null
  ): AttentionAxis {
    if (capabilities === null) {
      return 'unknown';
    }
    const { approval, input } = capabilities.attention;
    // With neither axis declared there is nothing `none` could be describing,
    // so it must not compose as "nothing pending".
    if (!approval && !input) {
      return 'unknown';
    }
    if (entry.attention === 'approval_required' && !approval) {
      return 'unknown';
    }
    if (entry.attention === 'input_required' && !input) {
      return 'unknown';
    }
    return entry.attention;
  }

  /**
   * One mutation, one revision, one log, one push.
   *
   * `before` is the composed Snapshot as it read prior to the mutation: a
   * trace that shows only the resulting values cannot say what changed, and
   * an incident is reconstructed from the transition, not the endpoint.
   * `loggedRunId` exists because `runEnded` clears `runId` on the Snapshot by
   * design — the log still has to name the Run that ended, or the lifecycle
   * transition cannot be correlated with the Adapter events that preceded it.
   */
  #publish(
    entry: AgentStatusEntry,
    event: string,
    reason: string,
    before: AgentStatusSnapshot | null,
    loggedRunId: string | null = entry.runId
  ): void {
    const snapshot = this.#compose(entry);
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: 'info',
      component: 'agent-status',
      event,
      runId: loggedRunId ?? undefined,
      durationMs: undefined,
      context: {
        sessionId: snapshot.sessionId,
        workspaceId: entry.workspaceId,
        agentKind: snapshot.agentKind,
        adapterVersion: snapshot.source?.adapterVersion ?? null,
        previousActivity: before?.activity ?? null,
        activity: snapshot.activity,
        previousAttention: before?.attention ?? null,
        attention: snapshot.attention,
        previousIntegrationHealth: before?.integrationHealth ?? null,
        integrationHealth: snapshot.integrationHealth,
        previousDegradationReason: before?.degradation?.reason ?? null,
        degradationReason: snapshot.degradation?.reason ?? null,
        // Which accepted event the status stands on; a health degradation is
        // only diagnosable next to the last event that was believed.
        lastEventId: snapshot.lastEvent?.eventId ?? null,
        revision: snapshot.revision,
        reason
      },
      error: undefined
    });
    for (const listener of this.#listeners) {
      listener(snapshot);
    }
  }

  /**
   * Something arrived for a Run this model does not track. Recorded rather
   * than swallowed: it means Run-lifecycle wiring and the pipeline disagree
   * about which Runs are observed.
   */
  #logIgnored(kind: string, sessionId: string | null, runId: string): void {
    this.#logSink.write({
      timestamp: new Date().toISOString(),
      level: 'warn',
      component: 'agent-status',
      event: 'agent.status.ignored',
      runId,
      durationMs: undefined,
      context: { kind, sessionId, runId },
      error: undefined
    });
  }
}
