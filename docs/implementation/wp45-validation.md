# WP4.5 Validation Record

Status: **passed** (automated + isolated real Electron)
Date opened: 2026-07-25
Date closed: 2026-07-26
Implementation branch: `feat/wp45-multi-workspace`

## Scope

- Durable Workspace catalog with create, rename, open, and persisted active
  selection
- Exact immutable Workspace Roots with a single Main-owned Windows path
  normalization implementation
- SQLite schema **v3** with `workspaces.root_path_key` and singleton
  `app_state`
- Atomic Workspace creation with one idle Session and one-pane layout; no PTY
  or Run creation
- Authoritative `WorkspaceCatalogSnapshot` across Main, Preload, and Renderer
- Explicit or entity-derived Workspace ownership for every scoped mutation
- Independent Session lists and Split Trees per Workspace
- Active Run counts derived from Main-owned live Runs
- Workspace switching that preserves hidden Main-owned Runs
- Renderer reload reconciliation across every Workspace
- Root-health reporting, disabled root-dependent controls, typed failures, and
  structured root diagnostics
- Empty-catalog UI and Workspace creation from both the main empty state and
  the header action

## Review hardening

The final review fixes are included in this record:

- Reattachment validates the complete persisted Run, per-Session latest Run,
  runtime ownership, and PtyManager sets before rebinding any sender.
- Missing or corrupt `app_state` fails fast after migration instead of being
  silently recreated at runtime.
- Typed result schemas include every Main error that the corresponding
  operation can return.
- Workspace create/open flush pending layout ratios before changing scope;
  successful create invalidates stale Renderer layout generations.
- Workspace create, rename, and open validate the existing Active Workspace
  invariant before mutation and return their authoritative snapshot inside the
  transaction. None can commit before a later reconciliation/read failure or
  silently repair corrupt `app_state`.
- Live Run counts are updated from Main snapshots and lifecycle results/events,
  including Runs hidden in another Workspace.
- Missing active-Workspace summaries are rejected instead of being interpreted
  as an available Root.
- Root-dependent New Session, Split, Start, and Restart actions are disabled
  while the Root is unavailable. Start/Restart also wait for successful Shell
  Profile discovery.
- Ratio-flush rejection is observed and surfaced instead of becoming an
  unhandled promise rejection.
- Root failures carry Workspace, Session, Root, operation, and phase context in
  structured logs.
- Workspace creation, Session CWD validation, and catalog Root health require
  read access in addition to a successful directory stat; an `EACCES` probe
  fails creation or reports the persisted Root unavailable.
- Reused terminal hosts evict the previous Session's xterm DOM without
  disposing its terminal or Run; Electron validation enforces exactly one
  direct xterm root per rendered host.
- Primary New Workspace and New session actions have explicit icon, border,
  fill, hover, focus, active, and disabled affordances; the titlebar layout
  reserves independent space for Workspace and panel controls.

## Automated validation

Run from the repository root:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Final results (2026-07-26):

- `pnpm lint` — pass
- `pnpm typecheck` — pass
- `pnpm test` — 140 tests pass (19 files)
- `pnpm build` — pass

Regression coverage includes:

- Fresh schema-v3 database remains empty and creates no PTY or Run.
- Migration 3 preserves schema-v2 Workspace, Session, Run, and layout
  identities.
- Migration 3 rejects case- and trailing-separator-equivalent Root collisions
  atomically without advancing the schema.
- Missing migration-owned `app_state` fails fast.
- A directory that exists but fails the read-access probe is rejected during
  Workspace creation and reported unavailable if access is lost later.
- A non-empty catalog with a null/unknown Active Workspace blocks create,
  rename, and open instead of being repaired by the mutation.
- Workspace creation is atomic across Workspace, Session, layout, active
  selection, and catalog snapshot.
- Cross-Workspace split and pane assignment fail with
  `WORKSPACE_SCOPE_MISMATCH` and leave both layouts unchanged.
- Catalog snapshots enforce Workspace uniqueness, active-selection
  consistency, Run ownership, and exact active Run counts.
- Main/Preload result schemas preserve operation-specific failure codes.
- Both New Workspace buttons route through the same root picker; selected and
  cancelled Main directory-picker results survive the typed Preload contract.
- Global Renderer reattachment rejects three-way or per-Session latest-Run
  mismatches before changing any sender binding.
- Rename reconciliation failure leaves the persisted display name unchanged.
- Workspace create/open layout-flush barriers, live-count tracking,
  root-dependent controls, and root diagnostic paths have Renderer/Main
  contract coverage.
- Reassigning one rendered host between two Sessions detaches the previous
  xterm root and leaves exactly one terminal mounted.

## Real Electron matrix

Reusable command:

```text
pnpm validate:wp45:electron
```

The command builds production Main, Preload, and Renderer bundles, launches
Electron with a disposable user-data directory, and drives the real UI and
typed preload bridge over local CDP. It exercises SQLite, node-pty, and real
PowerShell processes; it does not open the regular WayTerminal database.

Final isolated evidence:

```text
C:\Users\Admin\AppData\Local\Temp\
  wayterminal-wp45-validation-20260726105859\
```

| Check | Result | Evidence |
|-------|--------|----------|
| Fresh empty database | pass | Zero Workspaces and zero live Runs; no automatic PTY |
| Create two Workspaces | pass | `AllInOne=126a84cf-3e5d-45f9-9958-9ecca78d7bf2`; `Deploy=b675d2c4-327b-483b-9118-9a4eb644a0d7`; each created with one idle Session |
| Reject equivalent Root | pass | Trailing-separator spelling returned `WORKSPACE_PATH_EXISTS`; automated migration coverage also exercises case equivalence |
| Primary action affordances | pass | New Workspace was 142 px and New session 205 px; both labels fit, both centers hit their buttons, neither action was covered or transparent, and all titlebar groups occupied one vertically centered row |
| New and restarted Session exact CWD | pass | Session `01118b9f-ff88-4328-9d51-7c764f88a5b0` reported a marker-delimited CWD exactly equal to the normalized AllInOne Root on two distinct Runs |
| Independent Sessions, layouts, and split CWD | pass | AllInOne used a horizontal split, Deploy a vertical split, Session identities were disjoint, and each split Run reported its owning Root |
| Rename preserves owned state | pass | Run `6e6663a2-790b-43b1-932d-83784fd0b029` and PID `21396` were unchanged; Root, Sessions, and layout remained owned by the same UUID |
| Switch preserves live Runs and control | pass | Both exact Run IDs/PIDs survived switching; input/output remained controllable and each Workspace count was `1` |
| Renderer reload reconciles two Workspaces | pass | Both exact Run IDs/PIDs reattached and accepted input/output after reload |
| Application restart is metadata-only | pass | Catalog and active selection restored; both Workspace metadata, Session DTO, and layout snapshots matched exactly with zero live Runs |
| Root unavailable behavior | pass | Metadata remained selectable; New Session/Split/Start were disabled; Session create, Run start, and invalid Workspace create returned typed failures |

The machine-readable report is `report.json` in that directory. Structured
stdout/stderr logs in the same directory include:

- `workspace.create.started/succeeded/failed` with Root and Workspace context
- `workspace.open.started/succeeded` with Workspace and live Run counts
- `workspace.root.unavailable` for bootstrap, Session create, and Workspace
  create
- `session.run.start.failed` with Workspace ID, Session ID, Root, Session CWD,
  and `phase=preflight`

## Platform

- OS API version: Microsoft Windows `10.0.26200` x64
- Formal V1 target: Windows 11 x64
- Node.js: `v24.18.0`
- pnpm: `11.10.0`
- PowerShell: `7.6.4`
- Electron: `43.2.0`
- Database: disposable `wayterminal.sqlite` under the isolated user-data path

## Acceptance criteria

| Criterion | Result |
|-----------|--------|
| Two durable, independently named and rooted Workspaces | pass |
| New, split-created, and restarted Sessions use the exact owning Root | pass |
| Rename preserves Root, Session/layout ownership, Run ID, and PID | pass |
| Switching preserves hidden Runs without stop, restart, or duplication | pass |
| Renderer reload reconciles live Runs across both Workspaces | pass |
| Missing/inaccessible Roots remain visible but block scoped mutations and Run start | pass |
| Equivalent Windows Roots cannot be registered twice | pass |
| Schema-v2 identity migrates; a fresh database remains empty | pass |
| App launch restores metadata/layout only and starts no PTY or Run | pass |

## Validation note

An earlier matrix run exposed a real readiness race: Start could become
clickable before Shell Profile discovery completed. The product fix now keeps
Start/Restart disabled until discovery succeeds; the final matrix above passed
with that behavior.

## Gate result

WP4.5 is closed. WP5 is the next permitted Work Package but has not been
started by this change.
