# WP4 Validation Record

Status: **passed** (automated + real Electron)
Date opened: 2026-07-25
Date closed: 2026-07-25
Implementation branch: `feat/wp4-split-layout`

Planning addendum (2026-07-25): WP4 remains closed and this evidence is
unchanged. The current roadmap now inserts the separately scoped WP4.5
Multi-Workspace hard gate before WP5.

## Scope

- Typed binary Split Tree (`pane` | `split`) with validation (unique Session leaves, ratio bounds, active must be in tree)
- Horizontal / vertical split, successive four-pane trees
- Ratio adjustment, close pane, activate pane
- SQLite schema **v2** `layouts` table; one-time layout seed only in **migration 2** for pre-WP4 DBs
- Migration 2 deterministically breaks equal-`created_at` ties by Session ID, producing exactly one layout per Workspace
- After migration: Sessions present + missing layout row → `INVALID_LAYOUT` (no runtime “upgrade” backfill)
- Explicit lifecycle seed: first Session after empty workspace and its root layout are created in one transaction
- Layout IPC: `split`, `splitCreate` (atomic create+split), `closePane`, `setActive`, `setRatio` (path-based), `assignPane`
- Operation-specific result contracts preserve `splitCreate/INVALID_CWD`; corrupt persisted layout references surface as bootstrap `INVALID_LAYOUT`
- Bootstrap returns `layout` (null only with zero Sessions)
- `session:close` returns authoritative `{ layout }`
- Renderer recursive split UI, drag ratios, Split H/V, Close pane; soft active cue in multi-pane
- Ratio writes dispatch without waiting behind older writes, reconcile out-of-order responses by generation, and roll back to the last Main-confirmed layout only when all writes fail
- Invalid splitter hosts/dimensions surface in the Renderer error panel and are reported to Main as structured `layout.renderer.invariant` diagnostics
- xterm re-parent on layout DOM recycle (`SessionPaneRegistry.openIfNeeded`)
- Input gated on optimistic `selectedSessionId`; activation IPC failure rolls back selection
- Layout references **Session IDs only**, never Run IDs
- Preserve WP3 baselines: ADR-0008 hydrate-only launch, no auto Run, reattach on Renderer reload

## Automated

Run from the repository root:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Final results (2026-07-25):

- `pnpm lint` — pass
- `pnpm typecheck` — pass
- `pnpm test` — 104 tests pass (16 files)
- `pnpm build` — pass

Layout and persistence regression coverage includes:

- Default single-pane layout creation and `assertValidLayout`
- Split H/V transforms; successive four-pane trees
- Ratio bounds; active Session must appear as a leaf
- `closePane` promotes sibling and reassigns active; refuses last pane
- `setActiveSession` / `assignPaneSession` fail-fast for unknown panes
- Migration 2 seeds a one-time single-pane layout for existing Sessions, including deterministic equal-timestamp ties
- Missing layout with existing Sessions blocks create before insertion; first-Session layout-write failure rolls back the Session
- `createSessionAndSplit` is atomic (failed split does not leave an orphan Session)
- `createSessionAndSplit` creates Session + layout together when valid
- Persistence rejects corrupt / missing layout after migration (no silent repair)
- Typed `INVALID_CWD` and corrupt-layout failures survive Main → Preload schema validation
- Ratio persistence dispatches the newest flush while earlier writes are unresolved and ignores stale success responses
- Renderer layout invariant reports are schema-validated and recorded by Main with structured context
- Session pane registry re-parent / open lifecycle unit coverage

## Real Electron matrix

All tests used the production build and a disposable Electron user-data directory:

```text
C:\Users\11918\AppData\Local\Temp\
  wayterminal-wp4-validation-20260725015000\
```

The regular `%APPDATA%\@wayterminal\desktop` database was not used for the validation matrix.

Renderer checks were driven through Electron's local DevTools protocol (CDP) against the production Renderer, Preload, typed IPC, Main process, SQLite file, node-pty, and real PowerShell processes. UI actions used real Start / Split H / Split V / Close pane controls where applicable; layout mutations and Session lifecycle also exercised the typed preload bridge.

| Check | Result | Evidence |
|-------|--------|----------|
| Cold start: layout present, Sessions idle, no auto Run | pass | Bootstrap: 1 Session, single-pane layout, `interruptedRunCount=0`, `hasActiveRun=false`; status Idle |
| Start selected Session (UI path) | pass | Run `bb0e2bc1-1212-4d86-be0f-30bc00009bd3` / PID `32912`; UI `PowerShell 7 · PID 32912` |
| Marker output in original pane | pass | `WAYTERMINAL_WP4_PANE_A_20260725015000` observed on PTY data events and in xterm DOM rows |
| Split H: two panes + two Sessions | pass | Layout root `split` / `horizontal` / ratio `0.5`; pane DOM count 2; Sessions Shell + Shell 2 |
| Split H: original content survives DOM recycle | pass | Marker still in xterm host after re-parent; 2× `.xterm` mounted |
| Both panes Start independent Runs | pass | Second Run `72f3c0a7-d7b3-40ce-b7b4-5d7a50c203bd` / PID `34484`; two `hasActiveRun=true` |
| Activate pane: single active cue; dual markers | pass | Exactly one `.layout-pane.active`; markers for both Runs present |
| Ratio mutation before restart | pass | Root ratio became `0.5583` via `setRatio` + splitter pointer-up path |
| Restart restores multi-pane layout without auto Run | pass | Same 2 Session UUIDs; root still `split` ratio `0.5583`; no `running` Runs; SQLite layout matched |
| Restored ratio matches persisted value | pass | `restored=0.5583`, `before=0.5583`, DB `0.5583` |
| Four-pane successive splits | pass | 4 leaves / 4 Sessions / 4 pane DOM nodes (H then V then H on active leaves) |
| Close pane keeps Sessions, drops leaf | pass | Sessions 4→4, leaves 4→3 |
| Close Session updates layout authoritatively | pass | Closed Session absent; remaining leaves ⊆ remaining Sessions |
| Close all Sessions → layout null | pass | `sessionCount=0`, bootstrap `layout=null` |
| Empty → New session seeds single pane | pass | Session `f820ee74-f636-48a4-bd63-b7af19cf13d0`, root `pane` |
| Empty → New session → Start host ready | pass | Run `cc496cea-e149-4b51-bbb0-0c097e034939` / PID `11916` |
| Layout references Session IDs only | pass | Layout JSON has `sessionId` / `activeSessionId` only; no Run IDs |

## Post-review closure revalidation

The review fixes above were revalidated against the current production build
with another disposable user-data directory:

```text
C:\Users\11918\AppData\Local\Temp\
  wayterminal-wp4-fix-validation-20260725110252\
```

| Check | Result | Evidence |
|-------|--------|----------|
| Real splitter drag persists current ratio | pass | CDP mouse drag changed root ratio `0.5 → 0.5874`; Main bootstrap returned `0.5874` |
| Renderer reload restores the exact ratio | pass | Reload restored 2 panes and ratio `0.5874`; no visible error panel |
| Invalid split dimensions fail visibly | pass | Forced zero-width container produced visible `INTERNAL_ERROR` with `container size is 0` |
| Invalid split dimensions reach Main logs | pass | `renderer-layout / layout.renderer.invariant`, code `INVALID_SPLIT_CONTAINER_SIZE`, path, direction, size, and serialized error were recorded |

Logs and the isolated SQLite database remain under that validation directory.
The normal application user-data database was not opened.

## Platform

- OS: Microsoft Windows 10 Pro 22H2 (`10.0.19045`) x64
- Formal V1 target still pending: Windows 11 x64
- Node.js: `v24.18.0`
- pnpm: `11.10.0`
- PowerShell: `7.6.3`
- Electron: `43.2.0`
- Database: disposable `wayterminal.sqlite` under the isolated user-data path above

## Acceptance criteria (roadmap)

| Criterion | Result |
|-----------|--------|
| Layout only references persistent Sessions, never transient Runs | pass |
| Restart restores layout consistently but does not auto-start processes | pass |
| Input target is the current active pane (optimistic selection + single active cue) | pass |

## Notes from validation

1. **Shell profile listing race (pre-existing):** the Start control can be clickable before Vue finishes `listShellProfiles` (WSL availability probe can take several seconds). Start then fails visibly with `Cannot start a shell until shell profiles have been listed successfully`. This is fail-fast, not silent; the matrix waited for profile listing before treating Start as ready. Not a WP4 layout regression.
2. **Close-all path under CDP:** remaining Sessions after the first `session:close` were closed through the typed API (same Main transaction as the UI close button) followed by Renderer reload so layout authority was re-hydrated. Bootstrap `layout=null` with zero Sessions was confirmed before re-seeding.
3. No hidden layout repair was observed: missing layout with Sessions present remains an explicit persistence error after migration 2.
4. Post-review hardening specifically covered migration timestamp ties, create/layout transaction rollback, Typed IPC error drift, latest-ratio dispatch during teardown, authoritative rollback, and invalid-dimension observability.

## Gate result

WP4 is closed. WP4.5 may begin from this validation record as its layout and
multi-pane baseline; the original “WP5 next” sequencing is superseded by the
current execution roadmap. Agent Adapter work remains out of scope until the
required upstream gates pass.
