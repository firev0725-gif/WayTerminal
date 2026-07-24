# WP3 Validation Record

Status: **passed** (automated + real Electron)
Date opened: 2026-07-24
Date closed: 2026-07-24
Implementation branch: `feat/wp3-session-persistence`
Closeout branch: `chore/wp3-validation-closeout`

## Scope

- better-sqlite3 open + explicit migration (fail-fast, no wipe)
- Workspace / Session / Run persistence
- One active Run per Session; stop keeps Session
- Bootstrap interrupt of unclean Runs
- Fresh app launch hydrates only (ADR-0008) — no auto PTY
- Renderer-only reload reattaches a Main-owned active Run
- Explicit Start / Stop / New session UI
- Main startup performs unclean Run recovery exactly once; later Renderer bootstrap is read-only
- PTY can only start or stop through a persistent Session; there is no `terminal:start` / `terminal:stop` bypass
- Session/Run dual-ID correlation, fast-exit protection, retryable Stop failures, and typed cleanup errors
- Visible persistence startup failure with structured cause and a blocking native error dialog

## Automated

Run from the repository root:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Final results (2026-07-24):

- `pnpm lint` — pass
- `pnpm typecheck` — pass
- `pnpm test` — 69 tests pass (13 files)
- `pnpm build` — pass
- Electron `43.2.0` + `better-sqlite3` native in-memory query — pass

Persistence and lifecycle regression coverage includes:

- Reopen a real disk database and mark unterminated Runs `interrupted` only during Main initialization
- Repeated Renderer bootstrap does not interrupt or duplicate a live Run
- Renderer bootstrap reports a Run live only after persistence, ownership, and PtyManager agree
- Renderer hydration restores the exact Run ID/PID and future PTY events are rebound to the current sender
- Default Workspace + Session initialization is transactional
- A newer schema fails explicitly, preserves user marker data, and releases the failed database handle
- Persistence startup failure records the full error and invokes a synchronous native error dialog
- Invalid Run transitions check SQLite `changes` instead of reporting false success
- PTY observers are bound before `start()` returns, including fast exit
- Failure after spawn stops the PTY before marking the Run `failed`
- Stop preserves its original reason; timeout, tree cleanup, and exit-persistence failures retain typed causes
- Renderer handles early output/exit, late exit, and write/resize transport failures by explicit Session/Run correlation

## Real Electron matrix

All tests used the production build and a disposable Electron user-data directory:

```text
C:\Users\11918\AppData\Local\Temp\
  wayterminal-wp3-validation-20260724-202820\
```

The regular `%APPDATA%\@wayterminal\desktop` database was not used for the validation matrix.

Preflight note: setting only the child `APPDATA` environment variable did not change Electron's resolved `userData` path. That preliminary instance opened the regular database once, reported two existing Sessions and zero interrupted Runs, created no PTY, and was closed immediately. Every recorded matrix check then used the explicit `--user-data-dir` path above.

| Check | Result | Evidence |
|-------|--------|----------|
| Cold start shows Sessions idle, no PTY | pass | One persisted `Shell` row showed `idle` / `Start`; bootstrap returned no latest Run and `interruptedRunCount=0`; the Electron Main process had zero PowerShell/ConPTY children |
| Start selected Session | pass | UI reached `running`; a real PowerShell PID was created; `Write-Output WAYTERMINAL_WP3_LIVE_20260724` returned through xterm |
| Stop keeps Session in sidebar | pass | UI reached `exited`, Session count remained 1, Run stored `stopReason=renderer-request`, and the recorded PowerShell PID no longer existed |
| New Session and restart restore identities | pass | Created `Shell 2`; after a clean restart both exact Session UUIDs returned, both rows were `idle`, and neither had an active Run |
| Reload Renderer while a Run is active | pass | Run `3c8967c8-9a93-4109-a78f-56c5af3d7fb4` stayed on PID `43852`; after `Page.reload`, UI still showed `running` / `Stop`; post-reload marker output arrived and Stop remained functional |
| Unclean prior Run becomes interrupted | pass | Forced the exact Electron process tree down while Run `3dcbbaab-1647-4c19-914a-cd4ad4f42f48` / PID `25004` was running; next launch reported `interruptedRunCount=1`, `status=interrupted`, `stopReason=unclean-shutdown`, and no invented exit code |
| Migration failure is visible and non-destructive | pass | Disposable copy with schema version `999` emitted `app.persistence.startup.failed` / `MIGRATION_FAILED`; the startup path uses a blocking native error dialog; the copied database still contained version `999` and marker `WP3_DO_NOT_WIPE` afterward |

The Computer Use native automation pipe was unavailable during this run, so Renderer checks were driven through Electron's local DevTools protocol. The production Renderer, Preload, typed IPC, Main process, SQLite file, node-pty, and real PowerShell process were all exercised. The blocking native persistence-error dialog is additionally locked by a boundary regression test; no production database was corrupted to test it.

## Platform

- OS: Microsoft Windows 10 Pro 22H2 (`10.0.19045`) x64
- Formal V1 target still pending: Windows 11 x64
- Node.js: `v24.18.0`
- pnpm: `11.10.0`
- PowerShell: `7.6.3`
- Electron: `43.2.0`
- Database: disposable `wayterminal.sqlite` under the isolated user-data path above

## Root causes fixed during closeout

1. Persistence snapshots intentionally set `hasActiveRun=false`, but `workspace:bootstrap` reused that app-launch view for a Renderer-only reload. The PTY stayed alive while the UI became idle and a second Start failed with `ACTIVE_RUN_EXISTS`. Main now reconciles persistence, Run ownership, and PtyManager, rebinds the Renderer event target, and returns the exact live Run; Renderer hydrates its Pane Registry from that verified result.
2. Persistence startup called `showErrorBox()` and then immediately quit. Electron does not document that call as process-blocking. Startup errors now use the explicitly blocking `showMessageBoxSync()` boundary, with a regression test for the log and visible-dialog contract.

No hidden fallback was introduced. Any disagreement between persisted Run state, ownership, and actual PtyManager liveness returns a visible `INTERNAL_ERROR` and a structured cause instead of inventing an idle or replacement Run.

## Gate result

WP3 is closed. WP4 may now begin from this validation record as its persistence and lifecycle baseline.
