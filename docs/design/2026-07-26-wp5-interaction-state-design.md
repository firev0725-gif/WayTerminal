# WP5 Interaction State Design

Date: 2026-07-26

Status: implemented and validated — evidence in
`docs/implementation/wp5-validation.md`

Branch: `feat/wp5-interaction-state`

Base: local `main` at `e7afb9f`

## Goal

Deliver the V1 interaction layer around the durable terminal core:

- safe application shutdown with active Runs;
- Main-authoritative Run State and unread output;
- a per-Session Prompt Composer with durable draft and history;
- a notification foundation that can later accept only trusted structured
  Agent events.

WP5 does not introduce an Agent Adapter or infer Agent state from PTY data.

## Locked semantics

### Run and Agent state remain separate

- Run State is `starting / running / stopping / exited / failed /
  interrupted` and describes only a Run's PTY lifecycle.
- A non-zero exit code is Run diagnostic data. It is not Agent Activity,
  Agent Attention, Agent failure, or Agent completion.
- PTY output may set unread output. Its text, frequency, ANSI, silence, and
  exit do not create an Agent status or system notification.
- Main persistence plus verified Main-owned PTY state is authoritative.
  Renderer may show an optimistic busy affordance while an IPC call is in
  flight, but it must converge on a correlated Main update.

### Unread output

- Unread output is a boolean per Session, not a chunk or line count.
- Output is readable only when the exact Session is the confirmed Active Pane,
  the current Renderer is attached, and the main window is visible and
  focused.
- Output received in every other case changes unread from false to true.
- A Session becomes read only after Renderer has committed the Active
  Workspace/layout selection, rendered the Pane, and Main accepts
  `markRead(sessionId)` from that Renderer.
- Main rejects `markRead` if the Session is not the persisted Active
  Workspace's active layout Session.
- Renderer detach/reload and window blur make no Session readable. Output
  received during that interval becomes unread.
- Unread state is Main-process memory. It survives Renderer reload and
  Workspace switching, but resets on a full application restart because
  terminal output itself is not persisted.
- Setting or clearing unread never writes one SQLite row per PTY chunk.

### Prompt Composer

- One draft belongs to one persistent Session. Switching Session never moves
  draft text to another Session.
- The Composer may edit a draft while a Session is idle. Send is enabled only
  for the confirmed Active Pane with a verified running Run.
- `Ctrl+Enter` and the Send button submit; Enter alone inserts a newline.
- Whitespace-only content is rejected, but otherwise the exact user content is
  retained. Newlines are normalized for terminal delivery and exactly one
  final Enter is appended.
- One submission targets one Session and its exact current Run. There is no
  broadcast, Agent routing, prompt rewriting, queue, or automatic retry.
- A Renderer-generated submission ID makes a repeated request idempotent after
  history has recorded successful delivery. An uncertain delivery is never
  retried automatically with either the same or a new ID.
- Successful delivery appends Session/Run-correlated history and clears the
  draft. Recent history is loaded per Session.
- Draft saves are serialized and debounced in Renderer, flushed before a
  Session/Workspace switch, and validated/persisted by Main.
- Prompt content is local SQLite data by explicit product scope, but is never
  written to structured logs.
- A PTY write whose delivery cannot be proven returns a typed
  `PROMPT_DELIVERY_UNKNOWN` result. Renderer must not silently retry and risk a
  duplicate submission.
- If PTY write succeeds but the following history/draft transaction fails,
  Main returns `PROMPT_DELIVERED_PERSISTENCE_FAILED` with
  `delivery='delivered'`; Renderer surfaces the persistence failure without
  sending the Prompt again.

### Application shutdown

- With no active Run, a close request still closes the start gate and invokes
  `shutdownAll` for authoritative reconciliation before fallible application
  teardown and the final Main process termination boundary.
- With active Runs, close is intercepted and shows the total across every
  Workspace. The user may cancel or choose Stop all and exit.
- After confirmation, new Run starts are rejected with
  `APP_SHUTTING_DOWN`.
- Run count includes persisted, PTY-owned, and in-flight `starting` Run IDs.
  After the gate closes, `shutdownAll` drains starts that already passed the
  gate before taking the three-way reconciliation snapshot.
- Every active Run is reconciled, transactionally marked `stopping` with
  `stopReason=app-shutdown` (overwriting an earlier stop reason when needed),
  and sent a graceful Ctrl+C interrupt in parallel.
- All Runs share one bounded graceful deadline; the timeout is not multiplied
  by Run count.
- Remaining Runs are terminated as complete Windows process trees. Known tree
  PIDs are captured and verified after termination.
- Only after every Run is terminal and every process tree is verified gone may
  Main unregister IPC, dispose future Adapter resources, close SQLite, and
  explicitly terminate the already-clean Main process.
- Any failure aborts normal exit, keeps the start gate closed, reports the
  exact `runId`, root PID, shutdown/teardown phase, and any surviving PIDs,
  and permits an explicit retry.
- After Ctrl+C, every captured tree remains retained for retry when capture,
  liveness verification, force termination, exit wait, or final verification
  fails—even if the root PTY exits before the failure is reported.
- `will-quit` is not a place to swallow fallible cleanup. It becomes an
  invariant check/idempotent final hook after the coordinator is complete.
- A persistence initialization failure occurs before SessionRuntime is a valid
  boundary. It reports the fatal startup error, attempts partial database
  cleanup, and crosses a dedicated fatal-startup termination boundary instead
  of entering the ordinary coordinator.

### Notifications

- WP5 creates a Main-only notification module and click-target routing.
- The module accepts notification intents whose source is a trusted structured
  Agent event and which carry `workspaceId`, `sessionId`, source event ID, and
  notification kind.
- There is no production notification producer until a later Agent Adapter
  supplies a validated structured event.
- PTY output, unread transitions, silence, Run exit, and exit code are not
  accepted notification sources.
- Clicking a notification shows/focuses the window and routes to the exact
  owning Workspace and Session through Main-authoritative mutations.

## Non-goals

- Agent Activity, Attention, Integration Health, or Adapter implementation
- PTY text/ANSI parsing
- “Agent completed” notification from Run exit
- persistent terminal output or unread state across a full app restart
- tray/background execution
- prompt templates, favorites, search, queue, broadcast, Markdown preview, or
  Monaco
- customizable keyboard shortcuts
- Session deletion redesign or Workspace deletion

## Domain ownership

```text
Session
├── Run history (SQLite)
├── Prompt Draft (SQLite, at most one)
├── Prompt History (SQLite, delivered submissions)
└── Unread Output (Main-process interaction state)

Application Shutdown
├── Run-start gate
├── all-Workspace active Run snapshot
├── graceful deadline
├── Windows process-tree termination/verification
└── fallible application teardown
```

Unread Output is presentation interaction state, not Run State or Agent
Status. Prompt Draft and Prompt History are durable user-authored data, not
terminal transcript.

## Deep module design

### ApplicationShutdownCoordinator

Deepen and replace the current shallow shutdown coordinator. Its external
interface stays small:

```ts
interface ApplicationShutdownCoordinator {
  request(trigger: ShutdownTrigger): Promise<ShutdownOutcome>;
  readonly state: ShutdownState;
}

type ShutdownTrigger =
  | 'window-close'
  | 'app-quit'
  | 'window-all-closed'
  | 'retry';
```

The implementation hides confirmation, request coalescing, the Run-start
gate, all-Workspace reconciliation, graceful and forced phases, teardown,
retry state, structured phase logs, and final Main process termination.

Main window/app handlers know only that they must prevent the native close
until `state === 'complete'` and forward a trigger. Deleting this module would
spread shutdown ordering and error policy back across several Electron event
handlers, so the module earns its seam.

Internal seams are injected for tests:

- confirmation adapter;
- SessionRuntime shutdown adapter;
- fallible application-teardown adapter;
- final process-termination adapter;
- monotonic clock/deadline adapter.

These internal seams are not exposed to ordinary callers.

### SessionRuntime shutdown interface

Deepen the existing `SessionRuntime`; do not add a forwarding Run shutdown
wrapper.

```ts
interface SessionRuntime {
  startSession(...): Promise<...>;
  shutdownAll(
    request: {
      reason: 'app-shutdown';
      gracefulDeadlineMs: number;
    }
  ): Promise<RunShutdownReport>;
}
```

`shutdownAll` closes the start gate, drains every start operation that already
passed it, then takes its active-Run snapshot. It reconciles
persistence/ownership/PtyManager, marks all Runs stopping in one transaction,
invokes one bounded PtyManager shutdown, verifies terminal persistence
transitions, and returns a per-Run report.

The PtyManager implementation gains a deep batch shutdown operation. A
Windows process-tree adapter is a true external seam: production uses Windows
process inspection plus `taskkill /T /F`; tests use an in-memory adapter. The
PtyManager interface returns outcomes instead of making SessionRuntime infer
success from a method having been called.

```ts
interface RunShutdownReport {
  reason: 'app-shutdown';
  gracefulDeadlineMs: number;
  runs: Array<{
    runId: string;
    sessionId: string;
    rootPid: number;
    outcome: 'graceful' | 'forced';
    exitCode: number | null;
    signal: number | null;
    survivingPids: number[];
  }>;
}
```

Any non-empty `survivingPids` is a failure, not a successful report.

### SessionInteractionModel

This Main-owned module hides unread policy, Renderer/window readability,
monotonic revisions, and composition of persisted Run metadata with verified
PTY ownership.

Its external interface has three operations:

```ts
interface SessionInteractionModel {
  connectRenderer(sender: RendererIdentity): InteractionSnapshot;
  observe(event: InteractionEvent): SessionInteractionUpdate | null;
  disconnectRenderer(senderId: number): void;
}
```

`InteractionEvent` is a closed discriminated union of facts already
established by their owners: Run transition, correlated PTY output, committed
Pane selection, window focus/blur, and `markRead`. It never contains PTY text.

`SessionInteractionState` contains:

```ts
interface SessionInteractionState {
  sessionId: string;
  workspaceId: string;
  revision: number;
  latestRun: TerminalRunRecord | null;
  hasActiveRun: boolean;
  unreadOutput: boolean;
}
```

The module emits only when observable state changes. Revisions let Renderer
drop stale updates without inferring a newer state locally.

### Renderer SessionInteraction store

WP5 introduces Pinia at the Renderer interaction-state seam. The store
hydrates Main snapshots and applies revisioned Main updates. It does not own
xterm instances.

`SessionPaneRegistry` remains the resource module for xterm creation,
re-parenting, output correlation, fitting, and disposal. Run status/error
presentation moves to the interaction store so there is one authoritative
read model. The registry may retain a minimal internal Run binding phase for
I/O correlation, but callers must not use it as UI Run State.

The store's caller-facing actions are limited to:

```ts
hydrate(snapshot): void;
apply(update): void;
markRead(sessionId): Promise<Result>;
```

### PromptCoordinator

Prompt delivery, draft persistence, history, target validation, newline
normalization, and no-content logging live behind one Main interface:

```ts
interface PromptCoordinator {
  load(sessionId: string): PromptComposerSnapshot;
  saveDraft(input: SavePromptDraft): PromptComposerSnapshot;
  send(input: PromptSubmission): PromptSendResult;
}
```

The implementation verifies that the requesting Renderer owns the confirmed
Active Pane and exact running Run. It performs the PTY write itself through an
injected terminal-write adapter, then records delivered history and clears the
draft. Prompt SQL and its delivery transaction remain behind
`PersistenceGateway`; the coordinator depends only on named persistence
operations. Logs contain IDs, byte length, line count, phase, and duration
only.

Renderer uses a `PromptComposerController` module to hide per-Session draft
queues, debounce/flush, stale-load generations, history selection, and send
button state. The Vue component renders that controller; it does not call
terminal write or persistence interfaces directly.

### NotificationService

The Main-only interface is intentionally narrow:

```ts
interface NotificationService {
  publish(intent: StructuredAgentNotificationIntent): NotificationResult;
}
```

An Electron Notification adapter and an in-memory test adapter occupy the
external OS seam. Click handling and exact Session targeting stay inside the
implementation. No notification method is exposed through Preload, so
Renderer and PTY handlers cannot manufacture Agent completion.
Source-validation, OS-adapter, and click-routing exceptions are logged with
adapter/event/Workspace/Session context before they propagate.

## Shared contracts and Typed IPC

Add `interaction-contract.ts` and `prompt-contract.ts`; keep Zod validation at
both Main and Preload edges.

Interaction channels:

```text
interaction:markRead
interaction:changed
```

Prompt channels:

```text
prompt:load
prompt:saveDraft
prompt:send
```

`workspace:bootstrap/open/create/rename` returns each visible Session with its
`SessionInteractionState`. `interaction:changed` carries the same state shape,
not a partial patch.

Prompt requests always carry `sessionId`; Main derives and validates Workspace
ownership. `prompt:send` also carries a Renderer-generated `submissionId` and
the expected `runId`, preventing a stale Composer from silently targeting a
newer Run.

Required typed failures include:

- `APP_SHUTTING_DOWN`
- `SESSION_NOT_ACTIVE`
- `SESSION_NOT_READABLE`
- `STALE_RUN`
- `EMPTY_PROMPT`
- `PROMPT_TOO_LARGE`
- `PROMPT_DELIVERY_UNKNOWN`
- `PROMPT_DELIVERED_PERSISTENCE_FAILED`
- existing Workspace, Session, Run, PTY, persistence, and IPC failures

There is no notification IPC channel.

## Persistence migration 4

Migration 4 is additive and transactional:

```sql
CREATE TABLE prompt_drafts (
  session_id TEXT PRIMARY KEY NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE prompt_history (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES terminal_runs(id) ON DELETE CASCADE
);

CREATE INDEX idx_prompt_history_session_created
  ON prompt_history(session_id, created_at DESC, id DESC);
```

Rules:

- an absent `prompt_drafts` row means an empty draft;
- saving an empty draft deletes the row;
- history is returned newest first with a bounded V1 limit;
- closing a Session deletes its draft/history in the same authoritative
  operation;
- migration failure rolls back and never rebuilds or deletes the database;
- migration stores no unread state and no terminal output.

## Shutdown state sequence

```text
close requested
  → inspect all active Runs
  → none: teardown
  → some: confirm
      → cancel: window stays open
      → confirm:
          close Run-start gate
          → reconcile all Workspaces
          → mark all Runs stopping
          → parallel Ctrl+C
          → one shared graceful deadline
          → taskkill remaining process trees
          → verify all known PIDs gone
          → verify terminal Run rows
          → unregister IPC / dispose integrations / close SQLite
          → explicit Main process termination

any failure
  → typed blocked state + phase + surviving PIDs
  → no process termination
  → explicit retry
```

`window-all-closed` is a fail-safe trigger and may bypass a dialog that can no
longer be parented, but it must execute the same cleanup sequence.

## Renderer interaction sequence

PTY output:

```text
PtyManager correlated output
  → SessionInteractionModel observes IDs only
  → unread changes at most once false→true
  → optional interaction:changed
  → terminal:data carries original output to xterm
```

Pane activation:

```text
Renderer requests authoritative Workspace/layout activation
  → Main commits and returns snapshot
  → Renderer renders/focuses exact Pane
  → interaction:markRead(sessionId)
  → Main verifies persisted selection + sender + focused window
  → unread false + revisioned state
```

Prompt send:

```text
Composer captures sessionId + runId + submissionId
  → Main validates confirmed Active Pane and exact live Run
  → normalize newlines without changing other content
  → one PTY write
  → append correlated history + clear draft
  → return authoritative Composer snapshot
```

## Observability

Required structured events include:

- shutdown request, confirmation/cancellation, start-gate close, and in-flight
  start drain;
- each Run's graceful interrupt, deadline outcome, force-tree request,
  observed exit, surviving PIDs, and persistence transition;
- application teardown and database close with the exact failing phase;
- unread set/clear with Workspace/Session/Run IDs and reason, never output;
- an authoritative interaction transition failure is emitted through a
  validated Preload event and shown by Renderer, not left only in Main logs;
- Prompt draft save and submission phases with IDs, byte length, and line
  count, never content;
- notification accepted/suppressed/shown/clicked or failed with structured
  source event ID and exact target;
- every typed IPC rejection with sender and correlation IDs.

## Pre-agreed TDD seams

No test is written until the user confirms these seams:

1. `ApplicationShutdownCoordinator.request(trigger)` for close/cancel,
   coalescing, teardown, blocked failure, and retry behavior.
2. `SessionRuntime.shutdownAll(request)` with an in-memory PTY/process-tree
   adapter for parallel graceful deadline, forced cleanup, surviving PID
   failure, and persisted terminal Run outcomes.
3. `SessionInteractionModel` plus real in-memory SQLite for revisioned Run
   state, readable/unread behavior, Renderer detach/reload, and strict
   `markRead`.
4. `PromptCoordinator` plus real in-memory SQLite and an in-memory terminal
   writer for per-Session drafts/history, exact target/Run validation, newline
   delivery, and typed uncertain delivery.
5. `NotificationService.publish(intent)` with an in-memory Notification
   adapter for source validation, deduplication, and exact click target.
6. The sandboxed Preload interfaces and the isolated real Electron matrix for
   the user-visible vertical slices. Tests do not query private module state.

Existing tests below these seams may be replaced when they duplicate the same
behavior. Tests will proceed one red → one minimal green slice at a time.

## Acceptance matrix

- No active Run: close performs teardown and exits without a confirmation.
- A Run between persisted `starting` and PTY ownership is counted, drained,
  reconciled, and shut down instead of racing zero-Run teardown.
- Active Runs in two Workspaces: one confirmation reports the total, Run
  starts are gated, graceful interrupts are parallel, and one shared deadline
  applies.
- A Run that ignores Ctrl+C is force-terminated as a complete tree and the
  report identifies the forced path.
- A surviving PID or SQLite close failure aborts quit, remains visible/logged,
  and can be retried.
- Run State in every Session row matches Main persistence/PTY ownership across
  start, stop, exit, Renderer reload, and Workspace switching.
- A non-zero exit is labelled Run diagnostic only and emits no notification.
- Output in a non-readable Session sets unread; selecting and rendering that
  exact Session clears it; no PTY content is persisted.
- A long Unicode multiline Prompt reaches only the exact active Run once with
  line breaks preserved.
- Drafts remain isolated across Session and Workspace switching and survive an
  application restart.
- Delivered Prompt history is reusable and correlated to the original Run.
- PTY output/exit cannot call NotificationService.
- A structured notification click crosses the real target router and focuses
  its exact Workspace and Session, including a switch from another Workspace,
  in module integration tests; the first Adapter later adds real event-to-OS
  end-to-end evidence.
- migration 4 preserves schema-v3 Workspace, Session, Run, layout, and app
  state identity and fails atomically on error.
- lint, typecheck, tests, production build, source Electron, `win-unpacked`,
  and installed Preview matrices pass.

## Ordered implementation

1. Confirm the TDD seams above.
2. Red/green the ApplicationShutdownCoordinator close-with-no-Runs slice.
3. Red/green active-Run confirmation, start gate, graceful shared deadline,
   forced process-tree verification, failure, and retry slices.
4. Add shared interaction contracts and the Main SessionInteractionModel one
   unread/Run transition slice at a time.
5. Move Renderer Run presentation from SessionPaneRegistry to the Pinia
   interaction store and validate reload/Workspace switching.
6. Add migration 4, PromptCoordinator, typed IPC/Preload, then the Composer
   controller/UI through per-Session draft and send slices.
7. Add NotificationService with no PTY producer.
8. Extend isolated real Electron validation, then refresh Preview packaging
   evidence because schema and shutdown behavior changed.
9. Review against Standards and Spec before any merge. Do not push without
   explicit authorization.
