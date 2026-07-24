# WP3 Workspace / Session / Run Persistence Design

Date: 2026-07-24  
Status: implemented and validated
Implementation branch: `feat/wp3-session-persistence`

## Goal

Persist Workspace, Session, and Run metadata in SQLite. Hydrate on launch without creating processes. One active Run per Session. Stop does not delete Session. Unclean prior Runs become `interrupted`.

## Non-goals

- Split/layout persistence (WP4)
- Prompt history UI (WP5)
- Agent Adapter / status (WP6+)
- Auto-resume processes

## Module

Deep seam: `PersistenceGateway` (Main-only)

- open + migrate DB (fail-fast, never wipe)
- bootstrap default workspace/session if empty
- interrupt unclean runs in a startup transaction
- CRUD for sessions; run lifecycle transitions
- no PTY details leaked into renderer beyond typed DTOs

`SessionRuntime` coordinates PersistenceGateway + PtyManager + shell resolve.

## Schema (migration 1)

- `schema_migrations(version, applied_at)`
- `workspaces`
- `sessions` (includes `shell_profile_id`, `agent_type`)
- `terminal_runs` with `status`, `stop_reason` (no terminal buffer, no credentials)

## IPC

- `workspace:bootstrap` → workspace + sessions + recent run summaries
  - fresh Main launch: startup interruption runs once and all Sessions are idle
  - Renderer-only reload: a Main-owned Run is returned as live only after persistence, ownership, and PtyManager reconcile
- `session:create`
- `session:start` `{ sessionId, cols, rows }` → creates Run + PTY
- `session:stop` `{ sessionId }`
- Existing `terminal:write|resize|data|exit` remain run-scoped

## Renderer

- Remove WP1 mount auto-start
- Session sidebar from bootstrap data
- Explicit Start / Stop / Restart
- Shell profile picker updates the selected Session’s profile before start

## Errors

- Migration failure: app shows error and refuses to continue (no auto-rebuild)
- Second start while active run: typed failure
- Unknown session id: typed failure
