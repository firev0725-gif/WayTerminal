# Ephemeral Session Fullscreen Shell Handoff

Date: 2026-07-30

Branch: `feat/ephemeral-session-shell`

Base: `prototype/fullscreen-glass-shell`

## Accepted product direction

The user accepted the pearl-white fullscreen glass shell and then chose a
smaller, terminal-first chrome:

- Workspace switch/create/rename belongs inside the left Session rail.
- Theme, Session-rail visibility, and Files visibility belong at the right of
  the title bar, immediately before the native Windows caption area.
- The terminal heading row (Workspace path, Shell title, Shell Profile, Pane
  Palette, and encoding) is absent so the xterm surface owns the center height.
- The left AGENTS roadmap is hidden completely with no placeholder; its visible
  delivery is indefinitely deferred.
- FILES lists the exact Active Workspace Root and lazily expands directories.
  Double-clicking a file opens it with the OS default application.
- Split H, Split V, Repaint, and Close belong to the exact Session's right-click
  menu.
- Start, Stop, Restart, Prompt, and the entire bottom command dock are absent.
- The Session close button is always actionable. Main stops and verifies the
  exact PTY tree before deleting the Session; cleanup failure keeps the Session.
- A full WayTerminal restart does not restore old Session count or layout. It
  permanently deletes all prior Sessions and their Runs, Layouts, Prompt Drafts,
  and Prompt History, then creates and starts one new `Shell 1`.
- Workspaces and Active Workspace selection remain durable.
- A Renderer-only reload is not a full restart and must preserve/re-attach the
  exact Main-owned Runs.

ADR-0012 is authoritative for the lifecycle change. ADR-0013 is authoritative
for the Workspace file boundary. ADR-0012 supersedes ADR-0008 and the
cross-restart durability portion of ADR-0002 on this branch without rewriting
the immutable `main`／Preview evidence.

## Implemented lifecycle

### Full application launch

`PersistenceGateway.initialize()` now owns one fail-fast transaction before
SessionRuntime exists:

1. validate `app_state`;
2. count old Prompt History, Prompt Draft, Layout, Run, and Session rows;
3. delete them in foreign-key-safe order;
4. preserve Workspace catalog and Active Workspace;
5. return the discarded counts to Main for structured
   `app.persistence.initialized` logging.

Any statement failure rolls back the entire transaction and prevents startup.
There is no fallback to partial cleanup, a different Workspace, or
`process.cwd()`.

After bootstrap and Shell Profile hydration, Renderer waits for Vue／xterm Pane
mount, creates `Shell 1` when the Active Workspace is empty, and auto-starts that
exact Session. Opening another empty Workspace and creating a Workspace follow
the same mount-then-start rule. Session titles use the first free positive
`Shell N` number.

### Direct Session close

`session:close` is now a combined lifecycle command:

- `SessionRuntime.stopSessionForClose()` waits for an in-flight start for the
  exact Session;
- it stops an active Run with reason `session-close` and verifies process-tree
  cleanup;
- the IPC handler deletes the Session only after cleanup succeeds;
- `session.close.started`, `.succeeded`, and `.failed` carry correlated context;
- a precise exit race is tolerated only after Main proves no active Run remains;
- stop timeout／process-tree errors stay typed and preserve the Session.

The low-level persistence invariant remains strict: it rejects deletion while an
active Run exists. UI no longer exposes a prerequisite Stop control.

### Boundaries preserved

- Renderer-only reload still reconciles persistence, Run ownership, and
  PtyManager across every Workspace and reattaches live Runs.
- Workspace switching in the same Main still preserves hidden Workspace Runs.
- Full window shutdown still uses the bounded, retryable application shutdown
  coordinator and verifies complete process-tree cleanup.
- Prompt IPC, tables, and delivery contracts remain compiled and tested but have
  no current Renderer surface. Startup cleanup removes their per-Session data.
- Internal start/stop IPC remains for lifecycle orchestration and validation; it
  is not a visible product concept.
- `WorkspaceFilesApi` is a separate narrow Preload boundary. Main resolves the
  persisted Workspace Root, canonicalizes each requested target, rejects
  absolute/traversal/symlink escape, and opens only a verified file. Renderer
  never receives arbitrary filesystem or Electron `shell` capability.

## Implemented shell layout

- `48 px` title bar with WayTerminal brand left and theme／Session／Files right.
- The action group ends `142.4 px` before the window edge, directly beside the
  native caption reserve rather than an implicit fourth CSS grid column.
- Workspace selector, New Workspace, rename, and Sessions share the left
  translucent rail. The AGENTS roadmap has no rendered node or placeholder.
- Terminal pane has one full-height content row. The old `42 px` terminal
  heading is not rendered and `.terminal-surface` explicitly owns grid row 1.
- xterm reaches the bottom of the workspace; no Prompt or status row exists.
- Session `×` directly invokes combined close and is never disabled merely
  because the PTY is running.
- Right-click, `Shift+F10`, and the Context Menu key open an accessible menu for
  the exact Session: Split H, Split V, Repaint, Close session.
- Split inherits the target Session's Shell Profile, commits the exact split,
  waits for the new Pane, and starts only that new Session.
- Repaint keeps the existing geometry-bounce safety contract and targets the
  right-clicked Session, not ambient selection.
- At `1120 px`, Files collapses while title-bar toggles remain reachable; at
  `800 px`, both rails collapse.
- Light and dark application themes remain available. A fresh profile defaults
  to light; per-Session `follow-app`／light／dark pane palettes remain independent.
- Shared glass fills derive from the active theme's `--raised` and
  `--border-pane` surfaces. Active Session, `New session`, Files search, rail
  highlights／dividers, and Workspace dialog no longer inherit unscoped white
  alpha values in dark mode; error panels retain their semantic error surface.
- FILES resets on Workspace switch, lists one directory level at a time, shows
  the exact Root path, and surfaces typed list/open failures in place.

## Visual truth and design QA

- Full current-state user reference:
  `docs/implementation/live-workspace-files-reference-full.png`
- Focused user references:
  `docs/implementation/remove-terminal-heading-reference.png`,
  `docs/implementation/titlebar-actions-right-reference.png`, and
  `docs/implementation/hide-agents-roadmap-reference.png`
- Final real Electron capture after a full restart:
  `docs/implementation/live-workspace-files-pass1.png`
- Combined source／implementation QA input:
  `docs/implementation/live-workspace-files-design-comparison.png`
- QA report: `design-qa.md`

The final `1704 x 923` capture has exactly one automatically running `Shell 1`.
The measured terminal surface covers **97.2%** of workspace height. The heading
and AGENTS roadmap both have zero DOM nodes; the action group ends `142.4 px`
before native controls. Design QA compared all four user references and the
final implementation in one input and finished with no actionable P0／P1／P2
findings (`final result: passed`). No source or earlier prototype image was
deleted.

### Dark glass contrast follow-up

- User dark-shell reference:
  `docs/design/2026-07-30-dark-glass-contrast-reference.png`
- Final same-size real Electron capture after a full restart:
  `docs/implementation/dark-glass-contrast-pass2.png`
- Full and focused combined QA inputs:
  `docs/implementation/dark-glass-contrast-comparison-full-pass1.jpg` and
  `docs/implementation/dark-glass-contrast-comparison-controls-pass1.jpg`

The source and implementation are both `1920 x 1020` at device scale 1. The
focused comparison confirms the active Session, `New session`, and Files search
now read as restrained dark glass instead of pale slabs. Runtime color sampling
resolved all three fills from achromatic `rgb(55,55,55)` with alpha and measured
their composite only **4–16 RGB levels** above the `rgb(39,39,39)` rail. The
sidebar inset no longer contains a white highlight. The new top section of
`design-qa.md` records `final result: passed` with no P0／P1／P2 finding.

## ConPTY cursor park follow-up

Reported symptom: while Codex runs, something blinks at the end of its status
row. Zooming the user screenshot resolved it to a `rgb(69,184,127)` hollow
rectangle — the dark pane palette's `cursor: '#45b87f'` drawn in xterm's default
unfocused `outline` style — sitting one cell after `… used`.

Measured, not inferred (node-pty capture of Codex v0.146.0 at `120 x 30`,
replayed through the shipped xterm core):

- ConPTY wraps each redraw in `ESC[?25l … ESC[?25h`, 115 pairs in 10 seconds.
- 15 of 132 show-boundaries land on the status row (`x=53`／`x=57`); the rest
  land on the Composer input position.
- Each park lives 9–20 ms and recurs every 60–100 ms while the TUI animates. At
  60 fps sampling that is 3.7–4.7% of frames overall and 12–19% during the
  animated seconds.
- Our own options are not implicated: `cursorStyle` stays `bar` for the whole
  replay; Codex's `ESC[0 q` does not switch xterm to a block.
- node-pty's bundled newer ConPTY (`useConptyDll: true`) is worse: 30 parks in
  the equivalent capture.
- A flat deferral is not acceptable: on a PowerShell capture typed at 70 ms per
  character it raises cursorless frames from 14.4% to 43.3%.

Implemented per ADR-0014: `cursorInactiveStyle: 'none'` plus
`src-renderer/terminal/terminal-cursor-settling.ts`, a DECTCEM settling gate
(50 ms quiet, 400 ms input grace, DECTCEM-only sequences, sampled structured
diagnostics, disposed with the pane). With the settling policy the same captured
stream paints the artifact in **0%** of sampled frames.

Evidence: `apps/desktop/tests/terminal-cursor-settling.test.ts` (real xterm core
driven by the measured frame shape; verified red before the fix — a bare
terminal ends the park frame visible at row 5 column 37), the two new
`session-pane-registry` cases, and the focused Electron check `unfocused pane
paints no cursor`. Post-fix shell capture:
`docs/implementation/cursor-settling-pass1.png`.

## Validation completed

Final source gate on this branch:

- `pnpm test` — **426/426** tests across **52/52** files.
- `pnpm lint` — passed.
- `pnpm typecheck` — passed.
- `pnpm build` — passed.
- Focused real Electron matrix — **16/16** recorded checks passed, including the
  dark glass luminance band, the new unfocused-cursor painting check, and a
  same-size shell-state visual capture.

The cursor follow-up run also reproduced a known environmental flake: the first
attempt failed `pane legibility floor` with `markerSeenInPtyOutput: true` and no
coloured cell anywhere in the pane — the documented "the SGR never reached the
emulator" observation in `assertPaneContrastFloor`. The unchanged probe passed on
the next two runs at the same `4.58:1`, so no assertion was relaxed. The first
attempt also failed the new cursor check for a validation-only reason: it
asserted the `.xterm-cursor` node disappears on blur, but xterm marks the cursor
cell with that class regardless of focus and carries appearance in a second
class. The check now asserts the painted result instead.

Final Electron report on the originating machine:

`C:\Users\11918\AppData\Local\Temp\wayterminal-workspace-files-shell-validation-20260730072104\report.json`

Latest dark contrast report:

`C:\Users\11918\AppData\Local\Temp\wayterminal-dark-glass-qa-validation-20260730075833\report.json`

Latest cursor-settling report (16/16):

`C:\Users\11918\AppData\Local\Temp\wayterminal-cursor-settling-validation-20260730094222\report.json`

The Electron matrix proves:

- Profile single-instance ownership and fresh database behavior;
- two durable Workspaces and equivalent-root rejection;
- real Active Workspace root listing, lazy nested directory expansion, stale
  project-snapshot copy removal, and a default-application file affordance;
- left-rail Workspace controls, right title-bar actions, zero terminal-heading／
  AGENTS nodes, no Prompt／dock, and **97.2%** terminal geometry;
- Ctrl+V and Shift+Insert exact clipboard delivery;
- 4.58:1 rendered contrast over an Agent-hardcoded `rgb(41,41,41)` band;
- dark active Session／`New session`／Files search fills are achromatic and
  composite only 4–16 RGB levels above their rail, with no white rail inset;
- exact `1920 x 1020` dark-shell capture in the same shell state as the user
  reference;
- 1120／800 responsive collapse;
- exact-Session context-menu labels, enablement, and viewport containment;
- one-action close of a running Session plus `session.close.succeeded` logging;
- a real Electron process restart that discards all old Session IDs and creates,
  mounts, and starts exactly one different `Shell 1`;
- non-zero discarded Session count in `app.persistence.initialized`.

Exact focused validation command from PowerShell:

```powershell
$env:WAYTERMINAL_VALIDATION_NAME='workspace-files-shell'
$env:WAYTERMINAL_VALIDATION_FOCUS_ONLY='1'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT=(Resolve-Path 'docs\implementation').Path + '\live-workspace-files-pass1.png'
node apps/desktop/scripts/validate-wp45-electron.mjs
```

Exact dark contrast／same-viewport capture variables:

```powershell
$env:WAYTERMINAL_VALIDATION_NAME='dark-glass-qa'
$env:WAYTERMINAL_VALIDATION_FOCUS_ONLY='1'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT_THEME='dark'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT_CONTENT='shell'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT_WIDTH='1920'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT_HEIGHT='1020'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT=(Resolve-Path 'docs\implementation').Path + '\dark-glass-contrast-pass2.png'
node apps/desktop/scripts/validate-wp45-electron.mjs
```

## Deliberate validation boundary

The historical non-focused `validate-wp45-electron.mjs` path still asserts the
old durable-Session restart, visible Start／Stop, and Prompt Composer workflow.
Those assertions are intentionally incompatible with ADR-0012. Do not report the
legacy full matrix as passing on this branch. The focused path is the closed
source-Electron gate for this handoff.

Before merging to `main` or publishing another Preview, either replace the
historical matrix with an ADR-0012 full matrix or preserve both as explicitly
selected product-mode suites, then rerun `win-unpacked` and installed NSIS
matrices. Packaged gates were not run in this round.

## Architecture and product follow-ups

1. Decide whether ADR-0012 becomes the production V1 lifecycle or remains an
   experimental product mode before merging.
2. If Grok conversation Resume must survive a full restart, design a separate
   Workspace-owned durable conversation binding. Do not resurrect deleted
   Session identity and never fall back to bare `--resume`／`-c`.
3. Decide later whether to delete dormant Prompt UI infrastructure or reintroduce
   it in a non-dock form. Its current absence is deliberate; its safe delivery
   contracts remain.
4. Keep FILES intentionally shallow. Built-in editing, recursive indexing,
   rename, delete, drag/drop, and file-content IPC remain outside scope.
5. Run packaged matrices only after the source matrix has been updated to the
   chosen lifecycle semantics.

## Resume on another computer

```powershell
git fetch origin
git switch feat/ephemeral-session-shell
pnpm install
pnpm exec vitest run
pnpm lint
pnpm typecheck
pnpm build
```

Read in this order before changing behavior:

1. `docs/adr/0012-ephemeral-sessions-and-automatic-shell-on-launch.md`
2. `docs/adr/0013-scope-workspace-files-and-default-application-open.md`
3. `docs/adr/0014-paint-only-a-settled-terminal-cursor.md`
4. this handoff
5. `design-qa.md`
6. `AGENTS.md` and `CONTEXT.md`
7. `docs/implementation/fullscreen-glass-shell-handoff.md` for the inherited
   visual and terminal-compatibility work

Do not rerun the packaged installer matrix casually on a machine with another
WayTerminal instance open; the inherited NSIS validation warning in the glass
shell handoff still applies.
