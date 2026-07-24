# WP3 Validation Record

Status: in progress on `feat/wp3-session-persistence`  
Date opened: 2026-07-24

## Scope

- better-sqlite3 open + explicit migration (fail-fast, no wipe)
- Workspace / Session / Run persistence
- One active Run per Session; stop keeps Session
- Bootstrap interrupt of unclean Runs
- Launch hydrates only (ADR-0008) — no auto PTY
- Explicit Start / Stop / New session UI

## Automated

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Results (2026-07-24, `feat/wp3-session-persistence`):

- `pnpm lint` — pass
- `pnpm typecheck` — pass
- `pnpm test` — 41 tests pass
- `pnpm build` — pass

## Manual

| Check | Result | Notes |
|-------|--------|-------|
| Cold start shows sessions idle, no PTY | pending | |
| Start selected session | pending | |
| Stop keeps session in sidebar | pending | |
| Restart app restores sessions | pending | |
| Unclean prior run becomes interrupted | pending | kill app while running |
| Migration/open failure is visible | pending | optional destructive |

## Platform

- OS:
- DB path: `%APPDATA%/wayterminal/wayterminal.sqlite` (Electron userData)
