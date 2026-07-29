# WP6 Adapter Infrastructure Validation

Date: 2026-07-29

Branch: `feat/wp6-07-validation`

Base: `main` at `65ca59c`

Design:
[`2026-07-29-wp6-adapter-infrastructure-design.md`](../design/2026-07-29-wp6-adapter-infrastructure-design.md)

Closing ticket: GitHub issue #8

## Result

WP6 Adapter Infrastructure is implemented and validated.

The package delivers the shared Adapter contract, Main-owned Registry,
per-Run authenticated event pipeline, revisioned capability-gated Agent Status
model, guarded Run-lifecycle seam, Workspace-scoped Typed IPC, sandboxed
Preload boundary, and policy-free Renderer store. The reference Adapter remains
test-only and is not registered by production composition.

WP6 adds no production Agent Adapter, no Agent-status UI chrome, no
notification producer, and no persistence migration. Packaged Electron
matrices are intentionally outside this gate because WP6 changes no packaged
configuration or user-visible flow; this record makes no packaged-artifact
claim.

## Automated gates

Commands:

```text
pnpm test -- apps/desktop/tests/adapter-registry.test.ts apps/desktop/tests/adapter-event-pipeline.test.ts apps/desktop/tests/agent-status-model.test.ts apps/desktop/tests/agent-status-store.test.ts
pnpm test
pnpm lint
pnpm typecheck
pnpm build
$env:WAYTERMINAL_VALIDATION_NAME='wp6-final'; node apps/desktop/scripts/validate-wp45-electron.mjs
```

Results:

| Gate | Result |
|---|---|
| Focused WP6 contract suites | 56/56, 4 files |
| Full automated suite | 392/392, 48 files |
| ESLint | pass |
| Main and Renderer typecheck | pass |
| Electron Vite production build | pass |
| Source Electron matrix | 19/19 |

Final machine-readable Electron report:

```text
C:\Users\11918\AppData\Local\Temp\wayterminal-wp6-final-validation-20260729113856\report.json
```

The final run used a fresh explicit Application Data Profile, stopped every
validation Run, completed coordinated application shutdown, and left no
WayTerminal or Electron validation process behind.

## Acceptance matrix

| # | Design acceptance row | Evidence | Result |
|---|---|---|---|
| 1 | Only pipeline-accepted structured events change an axis; PTY output, silence, and exit never invent Activity or Attention. | [`adapter-event-pipeline.test.ts`](../../apps/desktop/tests/adapter-event-pipeline.test.ts) proves only submissions passing all six stages reach the consumer. [`agent-status-model.test.ts`](../../apps/desktop/tests/agent-status-model.test.ts) proves Run exit reconciles pending axes to `unknown` with `run_ended` and never fabricates `turn_finished`. Existing PTY/interaction suites remain green. | pass |
| 2 | Missing capability composes as `unknown`, never `none`, and does not degrade a healthy limited Adapter. | The capability-gating group in [`agent-status-model.test.ts`](../../apps/desktop/tests/agent-status-model.test.ts) covers absent Activity, partially observable Attention, the unobserved shape, and null degradation. | pass |
| 3 | Disconnect, stream violation, and contract mismatch degrade visibly with traceability while the PTY Run remains usable. | The five contract cases and correlation/log assertions in [`adapter-event-pipeline.test.ts`](../../apps/desktop/tests/adapter-event-pipeline.test.ts) verify rejection, affected-axis degradation, and complete Run/Agent/Adapter context. [`session-runtime.test.ts`](../../apps/desktop/tests/session-runtime.test.ts) proves an Adapter failure never stops the Run. | pass |
| 4 | Every typed degradation reason has one legal Integration Health level; contradictory wire input is rejected before status. | [`adapter-contract.test.ts`](../../apps/desktop/tests/adapter-contract.test.ts) exhaustively accepts the four legal pairs and rejects contradictions. [`agent-status-model.test.ts`](../../apps/desktop/tests/agent-status-model.test.ts) proves bridge events and pipeline degradations reuse the same canonical policy. | pass |
| 5 | Duplicate, ordering, correlation, binding, and incompatible-version rules are enforced. | [`adapter-event-pipeline.test.ts`](../../apps/desktop/tests/adapter-event-pipeline.test.ts) covers exact replay, conflicting event ID reuse, missing/stale sequence, foreign Run/kind, second Agent Session binding, incompatible contract version, stream recovery, and non-poisoning per-Session positions. | pass |
| 6 | `turn_finished` is an end-of-turn fact, never business success. | The explicit “end-of-turn, never success” contract in [`agent-status-model.test.ts`](../../apps/desktop/tests/agent-status-model.test.ts) proves no success field or axis is produced; the shared contract exposes no business-success value. | pass |
| 7 | With no registered Adapter, WP1–WP5 behavior is unchanged. | Production registers no Adapter. The complete 392-test suite passed unchanged, including all PTY, Workspace, persistence, Prompt, notification, shutdown, and terminal contracts. The unchanged 19-check source Electron matrix also passed end to end. | pass |

## Additional review contracts

The automated-review follow-ups that blocked this gate are closed:

- #14 / PR #19 narrows the wire contract to one health level per degradation
  reason and makes Main reuse the same map.
- #16 / PR #20 separates synchronous intake sealing from the one terminal
  bridge outcome, bounds `dispose()` at two seconds, and drains teardown before
  Run/application shutdown completes.
- #18 / PR #21 routes Agent Status pushes only to the Workspace from each
  sender's latest successful hydration, without expanding the Renderer wire
  Snapshot or querying persistence on every push.

The full suite additionally covers Typed IPC request/result failures, Preload
edge validation, Workspace scope replacement, foreign Workspace suppression,
destroyed-sender cleanup, push failure correlation, Renderer hydration, and
stale/repeated revision drops.

## Design synchronization

All implementation decisions discovered during WP6 are written back into the
design, roadmap, implementation plan, `AGENTS.md`, and domain language:

- the per-Run token stays outside the fact envelope;
- streams start at sequence zero and advance past presented rejected positions
  without allowing a foreign identity to poison the bound stream;
- the first correlating Agent Session binds a Run and a later different
  identity is a conflict;
- health/reason pairs use one shared canonical mapping;
- bridge teardown has exactly one bounded, observable terminal outcome;
- Workspace ownership remains a Main-internal change-envelope concern.

The acceptance-matrix correlation wording was clarified during this gate to
match its already-recorded detailed pipeline design. No unresolved design
deviation remains.

## Electron timing diagnostics

Two earlier, unchanged-matrix attempts produced the repository's documented
timing false-positive signature:

1. `wayterminal-wp6-validation-20260729113710` passed five checks, then timed
   out waiting for clipboard PTY echo. Its logs showed continuing PTY writes,
   bounded Run cleanup, completed application teardown, and no surviving
   validation process. The same exact clipboard check passed on both following
   runs.
2. `wayterminal-wp6-rerun-validation-20260729113746` passed twelve checks,
   including exact two-Workspace Run/PID preservation and Renderer
   reattachment, then timed out waiting for one Active Pane to render. Main
   repeatedly reconciled and attached both exact Runs, stopped both cleanly
   during failure cleanup, and logged no Renderer invariant or uncaught
   exception. The unchanged final run passed that check and all later checks.

Both failed `report.json` files and their `initial-stdout.log` /
`initial-stderr.log` files were inspected before rerunning. No check, timeout,
or assertion was relaxed.

## Next boundary

WP7 may implement the first production Adapter for Grok Build. It must preserve
the WP6 boundaries: structured per-Run observation separate from PTY output,
exact authenticated correlation, explicit degradation, and no global user or
project configuration writes.
