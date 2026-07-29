# WP6 Adapter Infrastructure Design

Date: 2026-07-29

Roadmap: `docs/implementation/execution-roadmap.md` §12.

Validation: `docs/implementation/wp6-validation.md`.

Binding inputs: ADR-0003, ADR-0004, ADR-0005,
`docs/research/agent-status-integration-survey.md`,
`docs/design/2026-07-26-wp5-interaction-state-design.md`.

## Goal

Deliver the agent-integration backbone every first-class Adapter (WP7 Grok
Build, WP8 Codex, then OpenCode, then Pi) plugs into, without implementing
any agent-specific Adapter:

- Adapter Registry with version-probing and contract compatibility checks.
- The `prepareLaunch` / `observe` / `dispose` Adapter lifecycle and its seam
  into Run creation and teardown.
- Main-owned Activity, Attention, and Integration Health stores composing the
  Agent Status Snapshot read model, revisioned like the WP5 interaction
  model.
- One event pipeline enforcing dedupe, per-Agent-Session ordering, and
  Run/Agent-Session correlation before any event may touch a store.
- Contract tests for disconnect, missing, out-of-order, duplicate, and
  incompatible-version event streams, executed against a test-only reference
  Adapter.

## Locked semantics

### Status facts come only from official structured protocols

- An event may move an Activity or Attention axis only if it arrived through
  the Adapter's Agent Observation Bridge, carries the per-Run authentication
  token, correlates to a live Run and bound Agent Session, and passes the
  contract-version check. Everything else is rejected and logged; nothing
  else — PTY text, ANSI, silence, CPU, exit codes — is read as Agent state
  (ADR-0003).
- `turn_finished` reports the end of the current interaction turn only. It is
  never rendered as business-task success, in the store, in IPC, or in any
  future UI copy (roadmap acceptance; survey "以上状态都表示当前交互轮次").

### Three orthogonal axes, capability-gated

- Adapter capabilities declare per-axis observability
  (`activity`, `attention.approval`, `attention.input`). An axis whose
  capability is `false` reads `unknown` in every Snapshot the Adapter
  touches; writing `none` for "cannot observe" is a contract violation
  (ADR-0004, CONTEXT **Agent Attention**).
- A healthy Adapter lacking a capability is **not** degraded. Degradation is
  reserved for the integration link: version incompatibility, bridge
  disconnect, authentication failure, or event-stream violation.

### Failure degrades visibly, never silently

- On bridge disconnect, event-stream violation, or version incompatibility:
  the affected axes flip to `unknown` immediately, Integration Health records
  `degraded` or `unavailable` with a typed reason, and the structured log
  carries adapter kind, probed version, Run ID, Agent Session ID, last
  accepted event, and the reason (survey 共同约束).
- The base PTY Run is untouched by Adapter failure in both directions:
  Adapter failure never stops a Run, and Run exit never fabricates
  `turn_finished` — an exited Run's axes go `unknown` with reason
  `run_ended` unless an event already settled them.

### Snapshots are runtime state, never persisted

- Agent Status is not written to SQLite and does not survive restart. On
  launch, persisted Runs are already marked `interrupted` (WP3); any Agent
  axis hydrated after a Renderer reload starts at `unknown` until live events
  re-establish facts. Hydration must reconcile against the same Run ownership
  the WP5 bootstrap reconciles.

## Non-goals

- Any agent-specific Adapter, Hook, plugin, or launch modification (WP7+).
- Notification production from Adapter events (WP5 NotificationService stays
  without a production producer; wiring Adapter intents into it is WP7+).
- Codex app-server, Grok ACP, Pi RPC (roadmap: not V1).
- New Renderer chrome for Agent Status. WP6 delivers the read model and the
  Renderer store; status-bar rendering lands with the first consumer (WP7).
- Persistence migrations. No schema change.

## Domain ownership

```text
Run (WP2/WP3)
  └─ owns PTY lifecycle; knows nothing about Agent state

AgentAdapter (one per agent kind, WP7+; registry only in WP6)
  └─ owns version probing, capabilities, prepareLaunch, observe, dispose

AgentObservationBridge (per Run, created by observe)
  └─ owns the local authenticated event side-channel for exactly one Run

AdapterEventPipeline (Main, one per observed Run)
  └─ owns authentication, contract-version gating, dedupe, ordering,
     correlation; the only path events may take into a store

AgentStatusModel (Main)
  └─ owns per-Session Activity/Attention/Integration Health, capabilities,
     source version, last accepted event, degradation reason, revisions

Renderer AgentStatus store (Pinia, alongside session-interaction-store)
  └─ hydrates and applies revisioned Snapshots; owns no policy
```

A Session owns at most one observed Agent Session per Run. Run ownership
stays exactly as WP3/WP5 define it; the Adapter layer references Runs, it
never manages them.

## Deep module design

### AdapterRegistry

Main-owned catalog mapping `agentKind → AgentAdapter`. Its interface:

```ts
interface AdapterRegistry {
  register(adapter: AgentAdapter): void;          // throws on duplicate kind
  get(agentKind: AgentKind): AgentAdapter | undefined;
  list(): readonly RegisteredAdapter[];
  probe(agentKind: AgentKind): Promise<AdapterProbeResult>;
}
```

`probe` runs the Adapter's version detection and contract-compatibility
check and returns a discriminated result: `compatible` (with probed version
and capabilities) or `incompatible` / `unavailable` (with typed reason:
`not_installed`, `version_detection_failed`, `contract_version_mismatch`).
WP6 registers no production Adapter; the test-only reference Adapter
exercises every path.

### AgentAdapter lifecycle contract

```ts
interface AgentAdapter {
  readonly agentKind: AgentKind;
  readonly contractVersion: number;               // schema this adapter speaks
  detectVersion(): Promise<AdapterVersionProbe>;
  capabilities(): AdapterCapabilities;
  prepareLaunch(input: AdapterLaunchInput): Promise<PreparedAgentLaunch>;
  observe(launch: ObservedAgentLaunch, sink: AdapterEventSink): Promise<AgentObservation>;
}
```

- `prepareLaunch` receives the Session's resolved launch (command, args, env,
  cwd, Workspace root) and returns the launch to actually start plus the
  bridge parameters (loopback port, auth token, correlation IDs). It never
  writes user or project agent configuration (ADR binding from WP7 scope;
  the constraint lives on the interface so no Adapter can violate it
  invisibly: the input is immutable and the output is the only launch).
- `observe` starts the Agent Observation Bridge for one Run and returns an
  `AgentObservation` handle exposing `dispose(): Promise<void>`. Disposal is
  idempotent and bounded. Teardown seals event intake synchronously, then
  records exactly one terminal outcome only after disposal settles: clean
  close on success, bridge failure on synchronous throw or asynchronous
  rejection.
- `AdapterEventSink.submit(raw: unknown)` is the single entry for bridge
  output. It accepts unknown wire data; validation happens in the pipeline,
  never in the Adapter.

### AdapterEventPipeline

One pipeline per observed Run, constructed by `observe` wiring. Stages, in
order, each able to reject with a typed reason recorded to the log:

1. **Authenticate** — per-Run random token must match. The token rides on the
   submission wrapper (`adapterBridgeSubmissionSchema`: `{ authToken, event }`),
   not inside the envelope, so the envelope stays a pure statement of agent
   facts with no credential in it and an unauthenticated caller never reaches
   the schema stage. This stage extracts a credential and judges nothing else:
   a submission carrying the right token but the wrong shape is a validate
   concern, because reporting it as `authentication_failed` would record a
   false reason.
2. **Validate** — Zod schema at the bridge edge produces a typed
   `AdapterAgentEvent` envelope: `eventId`, `agentKind`, `contractVersion`,
   `runId`, `agentSessionId`, monotonic `sequence`, `occurredAt`, and a
   payload union (`activity`, `attention`, `health`, `session_bound`).
   Unhealthy health events require a typed reason and detail; `healthy`
   forbids them. The wire reason union excludes `run_ended` — Run exit is a
   Main-owned reconciliation fact, so a bridge can never report it.
3. **Version-gate** — envelope `contractVersion` must equal the negotiated
   version from `probe`; mismatch degrades health and rejects. An event
   asserting an axis the Adapter never declared (`input_required` without
   `attention.input`) is a contract violation rejected here. `attention: none`
   is a statement about the declared attention axes, so it requires at least
   one of them.
4. **Correlate** — `runId` must be the observed Run and `agentKind` the
   observed kind; `agentSessionId` must be bound to that Run. The first
   accepted event establishes the binding (`session_bound` is the explicit
   way to do it); a second Agent Session on one Run is a binding conflict and
   rejects.
5. **Dedupe** — an **exact replay** of an accepted `eventId` is dropped and
   counted, never applied, and does **not** degrade: at-least-once delivery is
   normal bridge behavior. An `eventId` reused for a *different* event is not
   a replay — dropping it as one would silently discard a real fact (a
   `turn_finished` behind a stale `working`) and leave the axes wrong with
   nothing recording why. Accepted events therefore keep a canonical
   fingerprint, and a conflicting reuse rejects as `event_id_reused` with an
   `event_stream_violation`.
6. **Order** — per `agentSessionId`, `sequence` starts at
   `ADAPTER_EVENT_INITIAL_SEQUENCE` (0) and advances by exactly one. Starting
   the stream at a fixed origin is what makes a gap detectable from the very
   first event instead of only after an arbitrary baseline. Stale or gapped
   events reject as `out_of_order` / `missing` and degrade the affected axes
   to `unknown`; later in-order events still apply.

Only events passing all six stages reach `AgentStatusModel`. Rejection never
throws across the bridge; it logs and, where the semantics require, degrades.
Typed rejection reasons: `pipeline_closed`, `authentication_failed`,
`schema_invalid`, `contract_version_mismatch`, `capability_not_declared`,
`foreign_run`, `foreign_agent_kind`, `binding_conflict`, `duplicate`,
`event_id_reused`, `out_of_order`, `missing`. A submission refused because the
pipeline is closed is logged against the stage `closed`, not one of the six —
attributing it to `authenticate` would name a stage that never ran.

A rejection's `agentSessionId` is the **submitted** event's, because the
rejection's subject is that submission: logging a `binding_conflict` against
the session it conflicted with would hide the only identity worth having. A
degradation's `agentSessionId` is the **bound** session, because a degradation
describes the stream whose axes go `unknown`. The two differ deliberately.

**A rejection records what was lost; it never wedges the stream.** A bridge
numbers its events monotonically and never learns that one was refused, so the
stream position advances to any sequence this stream has presented — accepted
or not — and never rewinds. Without that rule a single refused event (a
capability violation at sequence 1, or a real gap) would leave the position
pinned, and every later event would be refused as `missing` for the rest of
the Run while the pipeline stayed misleadingly open. Recovery is what the next
in-order event is for. Two exclusions: a duplicate consumed its slot when it
was first accepted, and an event that is not ours (foreign Run, foreign kind,
conflicting Agent Session) must never move our position.

The position is tracked **per Agent Session**, exactly as the ordering
contract is stated, never as one shared per-Run counter. A shared counter
would let one session poison another before either has bound: a rejected
event for session A at sequence 99 would push the position to 99, and the
legitimate session B's stream starting at 0 would then be refused as
out-of-order until it reached 100. Positions for sessions that never bound are
dropped the moment one binds — from then on they are `binding_conflict` and
can never reach the order stage.

Pre-binding candidates are capped. A real bridge presents exactly one Agent
Session; the allowance exists so a single malformed identity cannot lock a Run
out of observation, not so an authenticated but malfunctioning bridge can
invent identities forever and grow Main's heap. Past the cap the bridge is
failed rather than trusted further: `event_stream_violation`, both axes
`unknown`, pipeline closed. (The dedupe map needs no such cap — only accepted
events enter it, so rejected traffic cannot grow it.) Closing the pipeline,
cleanly or by failure, drops both, since neither can be reached again.

The consumer is Main-owned and must not throw. The pipeline deliberately does
not guard it: a bridge is untrusted input and its failures are typed
rejections, but a consumer that throws is a Main-side defect, and no
degradation reason could describe it honestly — recording it as an Adapter
integration fault would blame the Adapter for our own bug.

A stream violation degrades **both** observable axes, because a pipeline that
cannot account for what it missed cannot claim either axis still holds. The
pipeline distinguishes two terminal transitions, both idempotent: a mid-stream
`bridgeDisconnected` degrades with `bridge_disconnected` and stops accepting
(nothing can be known once the only fact channel is gone), while a clean
`close` stops accepting without degrading, leaving what an ended Run's axes
read to Run-lifecycle reconciliation (`run_ended`).

### AgentStatusModel

Main-owned, mirroring the WP5 SessionInteractionModel patterns (monotonic
revisions, composition, push on change). Per Session it holds:

```ts
interface AgentStatusSnapshot {
  sessionId: string;
  runId: string | null;
  agentKind: AgentKind | null;
  activity: 'unknown' | 'working' | 'turn_finished';
  attention: 'unknown' | 'none' | 'approval_required' | 'input_required';
  integrationHealth: 'healthy' | 'degraded' | 'unavailable';
  capabilities: AdapterCapabilities | null;
  source: { adapterVersion: string; contractVersion: number } | null;
  lastEvent: { eventId: string; kind: string; occurredAt: string } | null;
  degradation: { reason: AdapterDegradationReason; detail: string } | null;
  revision: number;
}
```

Rules enforced inside the model (not by callers):

- Capability-gated axes are composed to `unknown` at read time and cannot be
  written by events.
- `attention` events may only move an axis the capabilities declare; an
  `input_required` event from an Adapter without `attention.input` is a
  contract violation, rejected at the pipeline's version/capability stage.
- Every mutation bumps `revision` and emits one structured log with the
  traceability fields from Locked semantics.
- Run lifecycle reconciliation hooks (`runStarted`, `runEnded`) move axes to
  `unknown` with reason `run_ended` on exit and clear the Snapshot to the
  unobserved shape when no Adapter observes the new Run. `runEnded` leaves
  Integration Health alone — a Run exiting is not an integration fault — and a
  stale or foreign Run never clears a Session that has already started another.
  Only a **pending** axis is cleared: `turn_finished` and `none` were settled
  by real events, and the process exiting afterwards does not unmake them.
  A `run_ended` degradation is recorded only when it is actually the thing
  explaining an `unknown`, and it never overwrites a link failure — health
  still reflects that failure, so replacing its reason would pair unhealthy
  status with an unrelated cause and discard the diagnosis.

**Composition policy** (deferred here from WP6-01):

- The **unobserved shape** is `agentKind: null`, `capabilities: null`,
  `source: null`, both axes `unknown`, health `healthy`. Health is what says
  "the link is fine", not "a link exists": `unavailable` would paint every
  plain shell Session as a failed integration, and the null kind/capabilities
  pair is what actually says unobserved.
- A typed degradation reason implies exactly one non-healthy level.
  `not_installed`, `version_detection_failed`, `adapter_launch_failed`,
  `bridge_disconnected`, and `contract_version_mismatch` → `unavailable`
  (no integration was established, nothing more can arrive, or the Adapter
  cannot speak the contract); `authentication_failed` and
  `event_stream_violation` → `degraded` (the link answers, but not credibly or
  reliably). `run_ended` is not in the map — it moves axes without touching
  health. `integrationHealthByDegradationReason` in the shared contract is
  the one mapping used by both bridge-event validation and Main pipeline
  degradations.
- The bridge wire narrows invalid states rather than letting Main silently
  repair them: a live-bridge reason is legal only with its mapped `health`,
  so a contradictory pair fails the pipeline's validate stage as
  `schema_invalid` and degrades as `event_stream_violation`. This deliberately
  makes the shared wire contract carry the host policy; every WP7+ Adapter
  must speak the same invariant, and no downstream caller has to guess which
  of two conflicting fields wins.
- Revisions are strictly monotonic **per Session, across Runs**: a new Run
  continues the counter rather than restarting it, so a Renderer holding an
  older Snapshot can never see the number go backwards.
- Capability gating is applied when composing, never when storing, so a value
  already recorded cannot be resurrected by a later capability change.
- An event or degradation for a Run the model does not track is logged
  (`agent.status.ignored`), not silently dropped: it means Run-lifecycle
  wiring and the pipeline disagree about which Runs are observed.
- Snapshots are frozen, nested state included, and the Adapter's declared
  capabilities are copied rather than adopted. A status change is only real if
  it went through the model, bumped the revision, logged, and pushed; a
  consumer editing `snapshot.capabilities.activity` would change what later
  Snapshots compose to at the same revision, with no push and no log — exactly
  the untraceable mutation the revision counter exists to rule out. Freezing
  happens where state is stored, not on each read, because the model only ever
  replaces these objects and never edits them.

### Run-lifecycle seam

**The request's `agent` hint is the observation selector**, not the Session's
persisted `agentType`. Absent means unobserved. Selecting on `agentType`
instead would let an omitted hint quietly enable observation the moment an
Adapter is registered, and would ignore an explicit hint on a differently
typed Session.

The observed binding is published before `observe` is called, so no event can
arrive ahead of the Session it belongs to. If `observe` then fails, the
binding is **degraded rather than left claiming health it does not have**: the
Session keeps its Agent identity — an Adapter is installed and compatible,
only the bridge failed to open — and reporting that as "unobserved" would hide
a real failure behind a plain shell's shape. The prepared launch is discarded
in that case, because it points at a bridge that is not listening.

**Every way an integration fails to be established is reported the same way**,
because the reasoning above does not depend on which step failed. A failed
probe (`not_installed`, `version_detection_failed`, `contract_version_mismatch`)
and a rejecting `prepareLaunch` (`adapter_launch_failed`) both publish a
Snapshot that keeps the requested `agentKind`, has null capabilities, reads
both axes `unknown`, and carries the typed reason at `unavailable` health. A
Run that asked for an Agent and did not get one must never be indistinguishable
from a plain shell that never asked — which of the failures occurred is exactly
what a user needs to diagnose it. **Only a `null` hint means unobserved**; a
hint naming a kind nothing is registered for is an establishment failure
(`not_installed`) like any other. When `observe` rejects the pipeline stops
accepting before the failure is recorded, because `observe` may have retained
the sink before failing a later step, and a retained producer could otherwise
submit valid events that overwrite the failure while the fallback PTY runs
with no observation at all. Stopping acceptance does not emit a clean close:
the pipeline records `observe_failed` as that bridge's one terminal outcome.

**Adapter code may fail in either shape, and both are contained.** `probe`
answers with a typed failure rather than rejecting — `capabilities()` is
Adapter code like any other, and a caller cannot decide what an unprobeable
Adapter means if the probe escapes instead of answering — and the coordinator
still routes a rejected probe through the establishment path. Likewise
`dispose()` is declared async but may throw synchronously before returning a
Promise, so the invocation is guarded as well as the rejection; otherwise no
Promise handler is attached and the seam's non-throwing contract breaks on
the shutdown path. `runFinished` first calls `pipeline.stopAccepting()`, then
finalizes the pipeline with `close()` only after disposal succeeds or
`closeWithFailure('dispose_failed', error)` for either failure shape. The
pipeline owns the one-terminal-event invariant and the full
Adapter/Run/Session correlation; the coordinator owns only the knowledge of
which lifecycle outcome occurred. The coordinator enforces a 2-second hard
bound around Adapter disposal; exceeding it is the same contained
`dispose_failed` outcome, so broken Adapter code cannot hold application
shutdown indefinitely. These reasons are degradations, not events:
the wire health union excludes all of them, since a live bridge proves by
existing that the Adapter was installed, version-detected, and launched.

The seam is finished from the **start-failure path as well as `onExit`**. A
throwing `ptyManager.start` never reaches the exit callback, which would
otherwise leave the bridge, its pipeline, and the model's Run alive for the
lifetime of the process. `runFinished` is **observably** idempotent, which is
a seam contract rather than a convenience: a real `PtyManager.stop` waits for
the PTY exit callback, and that callback already finished the seam, so a
routine rollback legitimately produces two notifications. A second call that
reached `runEnded` would be logged as `agent.status.ignored`, whose meaning is
that Run-lifecycle wiring and the pipeline disagree — a routine rollback must
not fake that signal. The order matters: the observation is torn down only once **no
process survives** — immediately when no PTY was ever created, and after a
successful rollback otherwise. If rollback itself fails the PTY is still
alive, and disposing its bridge there would permanently detach a surviving
Agent process from its own per-Run observation. Duplicate notifications while
disposal is pending return the same Promise.

`SessionRuntime` gains one narrow notification point, not Adapter knowledge:
after a Run is created and before it is returned, an optional
`AgentLaunchCoordinator` (Main composition root wiring Registry → pipeline →
model) may replace the prepared launch; on Run exit/stop it is notified to
dispose the observation. `runFinished` is awaitable even though the PTY exit
callback is synchronous: the runtime tracks each returned Promise, awaits it
on explicit stop and rollback, and drains every remaining teardown before
`shutdownAll` can return to the application termination path. Unexpected seam
throws or rejections are logged and contained so Adapter failure still cannot
reject Run shutdown. The runtime's behavior is bit-identical when no Adapter
is registered, which keeps every WP1–WP5 gate meaningful.

### Renderer AgentStatus store

Pinia store beside `session-interaction-store`. It hydrates the Snapshot
list with the workspace bootstrap and applies revisioned updates from a new
IPC event; revisions guard out-of-order delivery exactly as in WP5. It owns
no policy: capability gating, degradation, and Workspace routing are computed
in Main. `AgentStatusModel.onChanged` emits a frozen Main-internal
`{ workspaceId, snapshot }` change; each IPC subscriber retains the Workspace
from its latest successful hydration and receives only matching changes. The
`workspaceId` is deliberately stripped at the IPC boundary — it is routing
authority, not part of the UI read model. Destroyed senders are cleaned before
scope filtering, and push skip/failure logs name both the update Workspace and
the subscriber Workspace.

## Shared contracts and Typed IPC

New `src-shared/adapter-contract.ts`, Zod-validated at both edges like the
WP5 contracts:

- Channel `agentStatus:snapshot` (invoke): Snapshot list for a Workspace; a
  successful response atomically replaces that sender's Main-owned push scope.
- Channel `agentStatus:updated` (event): revisioned Snapshot push, delivered
  only when the Main-internal change Workspace matches the subscriber scope.
- The bridge wire schema (`AdapterAgentEvent` envelope) lives here too, so
  Main and the WP7+ bridges validate against the same source of truth.
  Its health payload is discriminated by both level and reason:
  `bridge_disconnected` / `contract_version_mismatch` are accepted only as
  `unavailable`, while `authentication_failed` /
  `event_stream_violation` are accepted only as `degraded`. The same shared
  reason groups build `integrationHealthByDegradationReason`, which Main uses
  for non-event degradations.

`SessionStartRequest` — the request that starts a Run, named
`TerminalStartRequest` in an earlier draft of this section — gains an
optional `agent?: { kind: AgentKind }` hint; absent means unobserved, which
is every Run in WP6 production. `AgentKind` is the Adapter-addressable
subset of the persisted Session `AgentType` (the four first-class kinds;
'generic' and 'none' are launchable but never observable).

## Observability

Required structured events (no content, IDs and versions only):

- `agent.adapter.probed` — kind, probed version, compatible/reason.
- `agent.bridge.opened` / `agent.bridge.closed` / `agent.bridge.failed` —
  Run, agentSessionId, reason where applicable. The pipeline owns both
  terminal transitions and permits exactly one: `stopAccepting()` seals
  intake without claiming an outcome, then `close()` or `closeWithFailure()`
  emits `closed` or `failed`. `opened` belongs to the `observe` wiring in the
  Main composition root (WP6-05), which is what actually opens the bridge.
- `agent.event.rejected` — stage, typed reason, adapter kind, probed adapter
  version, Run, agentSessionId, last accepted eventId. Kind and version are
  not optional: with several Adapters, or several installations of one
  Adapter, the Run alone cannot name the installation that misbehaved. The
  same identity pair rides on `agent.bridge.closed` / `agent.bridge.failed`.
- `agent.status.changed` — Session, axes before/after, revision, source
  version, last accepted eventId.
- `agent.health.changed` — health before/after, degradation reason before and
  after, Run, last accepted event.

Both carry **both sides** of every transition: a trace showing only the
resulting values cannot say what changed, and an incident is reconstructed
from the transition, not the endpoint. `run_ended` clears `runId` on the
Snapshot by design, so its log carries the ended Run explicitly — otherwise
the lifecycle transition cannot be correlated with the Adapter events that
preceded it.

## Pre-agreed TDD seams

No test is written until the user confirms these seams:

1. `AdapterRegistry` — duplicate registration throws; `probe` maps each
   probe outcome to the correct typed reason.
2. `AdapterEventPipeline` — pure, in-memory; a scripted event list goes in,
   applied events and typed rejections come out. The five contract cases
   (disconnect, missing, out-of-order, duplicate, incompatible version) run
   here first.
3. `AgentStatusModel` — event-to-Snapshot mapping, capability gating,
   degradation transitions, `run_ended` reconciliation, revision monotonicity.
4. Reference Adapter — a test-only in-repo Adapter with controllable version,
   capabilities, and scripted bridge output; it is the only Adapter WP6
   ships, and it never registers in production composition.
5. Renderer store — hydration plus revisioned update application, including
   stale-revision drops.

## Acceptance matrix

- A Snapshot axis changes only through a pipeline-accepted event; PTY output,
  silence, and Run exit never move Activity or Attention (exit moves axes to
  `unknown` with `run_ended`, which is absence of fact, not a fact).
- Capability `false` reads `unknown`; capability absence never composes as
  `none`, and a healthy capability-limited Adapter is not degraded.
- Bridge disconnect, stream violation, or version mismatch flips affected
  axes to `unknown`, records health and reason, logs the traceability
  fields, and leaves the PTY Run fully functional.
- Every typed degradation reason has one Integration Health level across
  bridge events and pipeline degradations; a mismatched wire pair rejects at
  validation and never touches status.
- Duplicate `eventId` is dropped; stale/gapped `sequence` rejects; a foreign
  Run or Agent kind rejects; the first correlating Agent Session binds the
  Run and any later different Agent Session rejects; an incompatible
  `contractVersion` rejects and degrades.
- `turn_finished` appears nowhere as business success.
- With no registered Adapter, every WP1–WP5 behavior and gate is unchanged.

## Ordered implementation

1. Confirm the TDD seams above.
2. `adapter-contract.ts` schemas + channel definitions (shared, red seam 5
   hydration shape).
3. Reference Adapter + `AdapterRegistry` (red/green seam 1).
4. `AdapterEventPipeline` + the five contract cases (red/green seam 2).
5. `AgentStatusModel` (red/green seam 3).
6. Run-lifecycle seam in `SessionRuntime` + Main composition, proving the
   no-Adapter path is bit-identical (existing suite stays green).
7. IPC + Renderer store (red/green seam 5).
8. Gates: focused contracts, full suite, lint, typecheck, build, source
   Electron matrix; validation record in `docs/implementation/`.
