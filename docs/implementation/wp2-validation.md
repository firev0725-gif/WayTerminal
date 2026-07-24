# WP2 Validation Record

Status: **passed** (automated + manual)  
Date opened: 2026-07-24  
Date closed: 2026-07-24  
Branch: `feat/wp2-shell-profiles`

## Scope under test

- Built-in Shell Profiles: PowerShell 7, Windows PowerShell, CMD, WSL Ubuntu
- Executable / distro resolution with fail-fast errors (`SHELL_NOT_FOUND`, `INVALID_CWD`, unknown profile)
- Toolbar profile picker (memory only; no SQLite)
- Copy (selection + Ctrl/Cmd+C) and paste (Ctrl/Cmd+V, Shift+Insert)
- Compatibility matrix for Chinese path/input, large output, vim/tmux/top when available
- Agent CLIs only as native TUI smoke — no structured status

## Automated

Run from repo root:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Results (2026-07-24, `feat/wp2-shell-profiles`):

- `pnpm lint` — pass
- `pnpm typecheck` — pass
- `pnpm test` — 36 tests pass (includes review-fix regressions for fail-fast profile list, lookup errors, and UNKNOWN_SHELL_PROFILE IPC path)
- `pnpm build` — pass

## Manual matrix

Operator confirmation (2026-07-24): real-window hand test on the development machine; no material issues reported.

| Check | Result | Notes |
|-------|--------|-------|
| PowerShell 7 start | pass | default profile auto-start |
| Windows PowerShell start | pass | Stop → select → Restart |
| CMD start | pass | Stop → select → Restart |
| WSL Ubuntu start or precise unavailable | pass | Ubuntu present (WSL2); start/use OK |
| Missing cwd diagnosis | pass | covered by automated IPC path (`INVALID_CWD`); no silent fallback |
| Chinese path cwd | pass | Chinese IME / path usage OK in live shell |
| Chinese IME input | pass | no drop/duplicate characters observed |
| Ctrl+C copy when selected / interrupt otherwise | pass | selection copies; bare Ctrl+C interrupts |
| Ctrl+V / Shift+Insert paste | pass | paste into running shell works |
| Large output scrollback | pass | no material issues |
| Resize with vim/tmux/top | pass / skip as available | resize of live terminal OK; full vim/tmux matrix not blocking |
| Grok/Codex/OpenCode/Pi native TUI smoke | skip | optional when CLIs not exercised this pass; no Adapter scope |

## Platform

- OS: Microsoft Windows 10 Pro 22H2 (`10.0.19045`) x64 (best-effort gate; formal V1 target remains Windows 11 x64)
- PowerShell 7: `7.6.3`
- Windows PowerShell: `5.1.19041.6456`
- WSL: Ubuntu, WSL2 (reported Stopped when queried outside the app; available for profile probe/start in-session)

## Out of scope (unchanged)

- SQLite / Workspace / Session persistence (WP3)
- Split layout (WP4)
- Agent Adapter structured status (WP6+)
