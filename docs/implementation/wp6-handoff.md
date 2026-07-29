# Handoff: WayTerminal — WP6 Adapter Infrastructure, historical snapshot

Date: 2026-07-29
Repo: `C:\Users\11918\Code\Private\WayTerminal`
Written for a fresh session. Read `AGENTS.md` first — its engineering rules
and Sources of Truth are binding, not advisory.

> Archived on 2026-07-29 after WP6 completed. The Git state and progress below
> describe an earlier implementation checkpoint and must not be used as current
> status. Final evidence and the next boundary are in
> `docs/implementation/wp6-validation.md`.

---

## Historical Git state

| | |
|---|---|
| `main` | `f73ce60`, synced with `origin/main`; WP6-01 … WP6-06 merged |
| Working branch | `fix/wp6-health-reason-policy`, PR #19 open against `main` |
| Working tree | clean |

#14 gate: 385/385 tests, lint, typecheck, production build.

## How we got here (compressed history of the previous session)

1. The Codex "splice" defect (tail of answer 1 stitched to head of answer 2,
   middle missing) survived the delivered-pane-geometry fix. Reopened
   investigation proved the remainder is **upstream**, not WayTerminal:
   - [openai/codex#27644](https://github.com/openai/codex/issues/27644) —
     Codex pushes history via DECSTBM region scrolls; xterm.js deletes
     region-scrolled rows instead of appending them to scrollback
     (iTerm2/kitty append). Verified locally against `@xterm/headless@6.0.0`:
     100 rows + `ESC[1;10r ESC[5S ESC[r` → only 95 retained.
   - [openai/codex#30745](https://github.com/openai/codex/issues/30745) —
     inline viewport height changes drop finalized rows until a real resize
     triggers Codex's transcript-backed reflow. Reproduces even in Windows
     Terminal.
   - Both are repaired by a real resize (why the Prompt Composer toggle
     "fixed" the screen). Measured: codex.exe v0.145.0 cannot be forced into
     the alternate screen under ConPTY (`tui.alternate_screen="always"`,
     `"auto"`, default, `--no-alt-screen` all emit zero `ESC[?1049h`), so no
     config escape exists.
2. Shipped the mitigation: status bar **Repaint** action
   (`PaneRepaintController`, `apps/desktop/src-renderer/composables/pane-repaint.ts`)
   bounces the Run's PTY geometry one row down and back without touching the
   xterm grid, layout, or `lastDimensions`; failed legs re-arm geometry
   delivery; panes under three rows refused. Commit `d295db8` on main.
   User verified in a fully restarted dev instance: symptom gone.
3. Merged `fix/pane-geometry-delivery` → main, pushed, deleted the remote
   branch. Full evidence: `terminal-tui-scroll-validation.md`,
   "Codex fourth pass (2026-07-29)". New domain term **Pane Repaint** in
   `CONTEXT.md`; new invariant in `AGENTS.md`.
4. Started WP6 on `feat/wp6-adapter-infrastructure`.

## WP6 state at this checkpoint

- **Design doc committed**: `docs/design/2026-07-29-wp6-adapter-infrastructure-design.md`
  (commit `78b7a2a`). It is the plan of record — Goal, Locked semantics,
  Non-goals, domain ownership, five deep modules, contracts, observability,
  TDD seams, acceptance matrix, ordered implementation.
- **Spec published**: GitHub issue
  [#1 "WP6: Agent Adapter Infrastructure"](https://github.com/firev0725-gif/WayTerminal/issues/1),
  label `ready-for-agent` (label created in the repo). Same content as the
  design plus 30 user stories; local copy at
  `.scratch/wp6-adapter-infrastructure/spec.md` (scratch, untracked).
- **TDD seams CONFIRMED (2026-07-29)**: the user approved the WP6 ticket
  breakdown, which maps 1:1 onto the five Pre-agreed TDD seams — that
  approval is the seam confirmation. WP6 is ticketed as GitHub issues with
  native blocking links (parent spec: #1; staging copies of the bodies:
  `.scratch/wp6-adapter-infrastructure/issues/`):
  WP6-01 contracts → #2; WP6-02 Registry + reference Adapter → #3 (blocked
  by #2); WP6-03 pipeline + five contract cases → #4 (by #3); WP6-04 status
  model → #5 (by #4); WP6-05 Run-lifecycle seam + composition → #6 (by #5);
  WP6-06 IPC + Renderer store → #7 (by #6); WP6-07 gates + validation
  record → #8 (by #2–#7).
- **Workflow (user-directed 2026-07-29)**: implement tickets one at a time
  in dependency order; on completing each, push and open a PR immediately —
  PRs carry automatic review. This is the per-task push/PR authorization
  for the WP6 tickets only.
- **Progress (2026-07-29)**: WP6-01 contracts (PR #9), WP6-02 Registry +
  reference Adapter (PR #10), WP6-03 AdapterEventPipeline (PR #11), WP6-04
  AgentStatusModel (PR #13), and WP6-05 Run-lifecycle seam + Main composition
  (PR #15), and WP6-06 Typed IPC + Renderer store (PR #17) are **merged to
  `main`**; the latter is at `f73ce60`. #14 is implemented on
  `fix/wp6-health-reason-policy` and in review on PR #19: the shared bridge
  schema accepts exactly one Integration Health level per typed degradation
  reason, and exports the same canonical map used by Main pipeline
  degradations. Contradictory wire pairs fail validation instead of being
  silently overridden. Its gate is 385 tests plus lint, typecheck, and
  production build. WP6-07 remains
  pending and is blocked until #14 merges and #16/#18 resolve. #18 is the P2
  from PR #17:
  Main currently records only the subscriber sender, so a status change from
  the previously active Workspace can enter the newly hydrated Workspace
  store after a switch. It is a native blocker of #8; the preferred follow-up
  keeps routing internal to Main by carrying `workspaceId` alongside model
  change notifications rather than expanding the shared wire Snapshot.
- **WP6-03 decisions worth carrying forward** (all recorded in the design
  doc): the per-Run token rides on a submission wrapper
  (`adapterBridgeSubmissionSchema`), never inside the event envelope;
  authenticate extracts a credential only, so a well-authenticated but
  malformed submission rejects at `validate` rather than recording a false
  `authentication_failed`; streams start at sequence 0 and advance by one, so
  gaps are detectable from the first event; a duplicate `eventId` never
  degrades (at-least-once delivery is normal); stream violations degrade both
  axes; `bridgeDisconnected` degrades and stops acceptance while `close` stops
  acceptance cleanly and leaves `run_ended` to Run-lifecycle reconciliation.

## What WP6 must deliver (roadmap §12, one paragraph)

Adapter Registry with version probing and typed compatibility outcomes
(`not_installed` / `version_detection_failed` / `contract_version_mismatch`);
the `prepareLaunch` / `observe` / `dispose` lifecycle with an immutable
launch input; a per-Run AdapterEventPipeline (authenticate → validate →
version-gate → correlate → dedupe → order) as the only path events may take
into state; a Main-owned AgentStatusModel composing the three orthogonal,
capability-gated axes (Agent Activity / Attention / Integration Health) into
the revisioned Agent Status Snapshot; contract tests for disconnect,
missing, out-of-order, duplicate, and incompatible-version streams against a
test-only reference Adapter. **No agent-specific Adapter, no notifications,
no UI chrome, no persistence migration** — those are WP7+.

Acceptance invariants to keep red-lined: status facts only from official
structured events; capability absence ≠ integration failure; Adapter failure
→ axes `unknown` + health with reason + PTY unaffected; Run exit never
fabricates `turn_finished` (axes go `unknown` with `run_ended`);
`turn_finished` never rendered as business success; with no registered
Adapter every WP1–WP5 behavior is bit-identical.

## Environment changes made this session (they persist)

- **gh CLI installed** (`C:\Program Files\GitHub CLI\gh.exe`) and
  authenticated as `firev0725-gif` (repo scope, ssh git protocol). GitHub
  issue/PR tooling now works; `issue://` / `pr://` internal URLs too.
- **SSH to GitHub goes through port 443** (`~/.ssh/config` created earlier:
  `ssh.github.com:443`) because the LAN/proxy blocks github.com:22. Do not
  "fix" this back.
- This machine's user profile is `Admin`; codex.exe lives at
  `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` (v0.145.0).
- Preview installer artifact at
  `release/preview/WayTerminal-0.1.0-preview.1-x64-setup.exe` was rebuilt
  from `d295db8` (contains Repaint); it is gitignored and does not travel
  between machines.

## Traps the previous sessions hit — worth not repeating

- **Packaged-matrix timing false positives.** Before believing a red
  packaged/Electron run, read the run's `report.json` and
  `initial-std{out,err}.log` under `%TEMP%\wayterminal-*validation*`: N
  checks passed + a bare 20 s `waitFor` timeout + zero error-level Main
  events + clean `app.shutdown.succeeded` = false positive, rerun. Never
  relax a check to make the matrix green.
- **Probe hygiene.** node-pty probes leave `OpenConsole.exe`/codex.exe
  orphans that lock scratch directories — check `tasklist` and kill by
  creation time before `rm -rf`. Installing scratch deps with
  `pnpm --dir .scratch add` **leaks into the workspace lockfile** — revert
  `pnpm-lock.yaml` afterward. Probes log control-sequence counts and grids
  only, never prompt/response content (hard rule).
- **Testing any fix:** a hot-reloading `pnpm dev` instance is not a valid
  test — fully restart it. Preview and dev use separate Application Data
  Profiles and can run side by side.

## Standing constraints (from `AGENTS.md` / repo rules)

- Never push, open a PR, or touch `origin` without explicit per-task
  authorization. (Pushing main and deleting the merged branch WAS
  authorized for the pane-geometry work; that authorization does not carry
  over.)
- Never log PTY content, prompt content, or credentials.
- Agent status only from official structured Adapter events — never PTY
  text, exit codes, or silence. This governs all of WP6.
- Fail fast, fail visibly; no silent fallbacks, no invented exit codes.
- Large changes on a feature branch (current: `feat/wp6-adapter-infrastructure`).
- If a change deviates from a decision recorded in the docs, update the docs
  first.
- Do not spawn subagents unless the user asks.
- Gates for WP6 completion: focused contract suites, full `pnpm test`,
  lint, typecheck, production build, the 19-check source Electron matrix,
  and a validation record under `docs/implementation/`.

## Suggested skills

- **`tdd`** — WP6's acceptance is largely the five contract cases; write
  them first at the pipeline seam.
- **`implement`** — the work package is specified and gated, which is what
  this skill is for.
- **`code-review`** — before merging WP6 (user-triggered).
