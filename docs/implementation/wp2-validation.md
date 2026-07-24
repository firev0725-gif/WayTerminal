# WP2 Validation Record

Status: in progress on `feat/wp2-shell-profiles` (review fixes applied; manual matrix still open)  
Date opened: 2026-07-24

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

| Check | Result | Notes |
|-------|--------|-------|
| PowerShell 7 start | pending | default profile |
| Windows PowerShell start | pending | |
| CMD start | pending | |
| WSL Ubuntu start or precise unavailable | pending | no silent distro fallback |
| Missing cwd diagnosis | pending | |
| Chinese path cwd | pending | |
| Chinese IME input | pending | |
| Ctrl+C copy when selected / interrupt otherwise | pending | |
| Ctrl+V / Shift+Insert paste | pending | |
| Large output scrollback | pending | |
| Resize with vim/tmux/top | pending | if installed |
| Grok/Codex/OpenCode/Pi native TUI smoke | pending | no Adapter |

## Platform

- OS:
- PowerShell 7 version:
- Windows PowerShell version:
- WSL / Ubuntu:
