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
- Main 启动时只执行一次不洁 Run 恢复；Renderer bootstrap 只读
- PTY 只能通过持久 Session 启停；无 `terminal:start` / `terminal:stop` 旁路
- Session/Run 双 ID 事件关联、快速退出保护和失败后可重试 Stop
- 启动补偿清理、停止原因保留、完整错误 cause 链和结构化日志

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
- `pnpm test` — 64 tests pass (12 files)
- `pnpm build` — pass

新增的持久化与生命周期证据：

- 真实磁盘数据库关闭后重开：未终态 Run 仅在 Main 初始化时标记为 `interrupted`
- 重复 Renderer bootstrap 不修改仍在运行的 Run
- 默认 Workspace + Session 初始化事务原子性
- 新版本 schema 明确失败，保留原数据库用户标记数据，并释放失败的数据库句柄
- 非法 Run 状态转换检查 SQLite `changes`，不报告假成功
- 快速 PTY 退出在 `start()` 返回前已绑定观察器
- 启动后失败会停止 PTY，再把 Run 记录为 `failed`
- Stop 保留最初原因；超时、进程树清理和退出持久化错误保持 typed error
- Renderer 对早到 output/exit、晚到 exit、write/resize transport failure 有契约测试

## Manual

| Check | Result | Notes |
|-------|--------|-------|
| Cold start shows sessions idle, no PTY | pending | |
| Start selected session | pending | |
| Stop keeps session in sidebar | pending | |
| Restart app restores sessions | pending | |
| Reload Renderer while a Run is active | pending | Run must remain live and must not be marked interrupted or duplicated |
| Unclean prior run becomes interrupted | pending | kill app while running |
| Migration/open failure is visible | pending | optional destructive |

## Platform

- OS:
- DB path: `%APPDATA%/wayterminal/wayterminal.sqlite` (Electron userData)
