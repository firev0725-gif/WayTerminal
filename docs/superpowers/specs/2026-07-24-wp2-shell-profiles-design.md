# WP2 Shell Profiles Design

Date: 2026-07-24  
Status: approved for implementation  
Branch: `feat/wp2-shell-profiles` (from `main` initial baseline)

## Goal

Let the user pick a built-in Shell Profile from the terminal toolbar, start the matching PTY with explicit executable resolution, and fail fast with precise diagnostics when a shell or cwd is missing. Capture copy/paste and multi-shell compatibility evidence without introducing Session/Workspace persistence.

## Non-goals

- SQLite, Workspace, Session lists, layout persistence (WP3)
- Split panes (WP4)
- Agent Adapter / structured status (WP6+)
- Arbitrary renderer-supplied `executable` / `args`
- Cross-restart profile persistence

## Architecture

```text
Renderer toolbar <select shellProfileId>
  → TerminalApi.listShellProfiles()
  → TerminalApi.start({ cols, rows, shellProfileId, cwd? })
  → Main resolveShellLaunch(profileId, cwd)
  → PtyManager.start({ executablePath, args, cwd, cols, rows, env? })
```

- Profile catalog and resolution live in Main only.
- Renderer receives display summaries (`id`, `name`, `available`, `detail`).
- Missing shells do not fall back to PowerShell 7.
- Profile catalog is single-sourced in `src-shared/shell-profiles.ts`.
- `terminal:start` accepts any non-empty `shellProfileId` string so unknown ids reach domain resolution as `UNKNOWN_SHELL_PROFILE` (not Zod `INVALID_REQUEST`).
- Listing profiles: expected absences (`SHELL_NOT_FOUND`) become `available:false` + `detail` + structured warn logs; unexpected errors (`SHELL_LOOKUP_FAILED`, `INVALID_CWD`, …) fail the list IPC and block auto-start.
- Default selection is always `powershell-7`; never silently switch to the first available profile.

## Built-in profiles

| id | name | executable | args |
|----|------|------------|------|
| powershell-7 | PowerShell 7 | pwsh.exe | `-NoLogo` |
| windows-powershell | Windows PowerShell | powershell.exe | `-NoLogo` |
| cmd | Command Prompt | cmd.exe | _(none)_ |
| wsl-ubuntu | WSL Ubuntu | wsl.exe | `-d Ubuntu` |

`-NoProfile` is intentionally omitted so user profiles and locale settings apply.

## Errors

| code | when |
|------|------|
| UNKNOWN_SHELL_PROFILE | profile id not in built-in catalog |
| SHELL_NOT_FOUND | executable missing, or WSL Ubuntu unavailable |
| INVALID_CWD | cwd missing or not a directory |

## UI

- Status bar / controls: shell `<select>` + Stop/Restart.
- Default selection: `powershell-7`.
- While running, selection is locked; restart uses the current selection.
- Auto-start on mount remains WP1 harness behavior until Session UI exists.

## Compatibility evidence

Recorded in `docs/implementation/wp2-validation.md` after automated and manual gates.
