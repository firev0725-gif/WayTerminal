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

ADR-0012 is authoritative for the lifecycle change. It supersedes ADR-0008 and
the cross-restart durability portion of ADR-0002 on this branch without rewriting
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

## Implemented shell layout

- `48 px` title bar with WayTerminal brand left and theme／Session／Files right.
- Workspace selector, New Workspace, rename, Sessions, and Agent roadmap share
  the left translucent rail.
- Terminal pane has a compact `42 px` heading and one remaining content row.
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

## Visual truth and design QA

- Full-layout user reference:
  `docs/implementation/ephemeral-shell-layout-reference.png`
- Focused title-bar user reference:
  `docs/implementation/ephemeral-shell-titlebar-reference.png`
- Final real Electron capture after a full restart:
  `docs/implementation/ephemeral-session-shell-pass1.png`
- QA report: `design-qa.md`

The final `1704 x 923` capture has exactly one automatically running `Shell 1`.
The measured terminal surface covers **91.7%** of workspace height. Design QA
compared the full layout and focused title bar in normalized combined inputs and
finished with no actionable P0／P1／P2 findings (`final result: passed`). No source
or earlier prototype image was deleted.

## Validation completed

Final source gate on this branch:

- `pnpm exec vitest run` — **400/400** tests across **48/48** files.
- `pnpm lint` — passed.
- `pnpm typecheck` — passed.
- `pnpm build` — passed.
- Focused real Electron matrix — **13/13** recorded checks passed.

Final Electron report on the originating machine:

`C:\Users\11918\AppData\Local\Temp\wayterminal-ephemeral-shell-validation-20260730065041\report.json`

The Electron matrix proves:

- Profile single-instance ownership and fresh database behavior;
- two durable Workspaces and equivalent-root rejection;
- left-rail Workspace controls, right title-bar actions, no Prompt／dock, and
  terminal geometry;
- Ctrl+V and Shift+Insert exact clipboard delivery;
- 4.58:1 rendered contrast over an Agent-hardcoded `rgb(41,41,41)` band;
- 1120／800 responsive collapse;
- exact-Session context-menu labels, enablement, and viewport containment;
- one-action close of a running Session plus `session.close.succeeded` logging;
- a real Electron process restart that discards all old Session IDs and creates,
  mounts, and starts exactly one different `Shell 1`;
- non-zero discarded Session count in `app.persistence.initialized`.

Exact focused validation command from PowerShell:

```powershell
$env:WAYTERMINAL_VALIDATION_NAME='ephemeral-shell'
$env:WAYTERMINAL_VALIDATION_FOCUS_ONLY='1'
$env:WAYTERMINAL_VALIDATION_SCREENSHOT=(Resolve-Path 'docs\implementation').Path + '\ephemeral-session-shell-pass1.png'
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
4. Replace the Files snapshot only in its own filesystem-provider work package.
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
2. this handoff
3. `design-qa.md`
4. `AGENTS.md` and `CONTEXT.md`
5. `docs/implementation/fullscreen-glass-shell-handoff.md` for the inherited
   visual and terminal-compatibility work

Do not rerun the packaged installer matrix casually on a machine with another
WayTerminal instance open; the inherited NSIS validation warning in the glass
shell handoff still applies.
