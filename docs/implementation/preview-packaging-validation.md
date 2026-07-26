# Preview Packaging Validation

Date: 2026-07-26
Source branch: `feat/preview-packaging`
Implementation merged to local `main`: `a40606b`
Evidence closeout on local `main`: `e7afb9f`
Architecture: ADR-0011
WP5 artifact refresh: `feat/wp5-interaction-state`, 2026-07-26

## Scope

This gate makes the current WayTerminal product slice independently
installable for personal Preview use without allowing later source
development to mutate its database.

Delivered:

- `WayTerminal` version `0.1.0-preview.1`
- stable `appId=com.wayterminal.desktop`
- Windows x64 `win-unpacked` and assisted NSIS artifacts
- packaged Preview profile at `%APPDATA%\WayTerminal`
- source development profile at `%APPDATA%\WayTerminal Dev`
- explicit `--user-data-dir` precedence for isolated validation
- one Main instance per exact data profile
- product icon derived from the repository's Phosphor
  `TerminalWindow` icon
- ASAR packaging with `better-sqlite3` and `node-pty` unpacked
- deterministic vendor `win32-x64` native-prebuild preflight
- bounded, observable artifact-replaceability preflight before Electron
  Builder may clean an earlier `win-unpacked` directory
- disposable silent install, real installed-app execution, and uninstall

This gate does not add code signing or automatic updates and does not close
WP11.

## Toolchain

- Node.js: repository requirement `>=24`
- pnpm: `11.10.0`
- Electron: `43.2.0`
- Electron Vite: `5.0.0`
- Electron Builder: `26.15.3`
- better-sqlite3: `13.0.1`
- node-pty: `1.1.0`
- build host reported by Electron Builder: Windows `10.0.26200`, x64

## Native dependency decision

Electron Builder's default `@electron/rebuild` path initially failed
explicitly because the machine has no Visual Studio C++ Build Tools:

```text
Error: Could not find any Visual Studio installation to use
node-gyp failed to rebuild ... better-sqlite3
```

Inspection showed that both locked runtime dependencies publish official
N-API artifacts in their npm packages:

- `better-sqlite3/prebuilds/win32-x64.node`
- `node-pty/prebuilds/win32-x64/conpty.node`
- `node-pty/prebuilds/win32-x64/conpty_console_list.node`
- `node-pty/prebuilds/win32-x64/pty.node`

Packaging therefore disables forced source rebuild and runs
`verify-native-prebuilds.mjs` first. Missing vendor artifacts fail the build.
The two dependency trees are explicitly unpacked from ASAR. No local
`build/Release` file or development binary is copied into the package.

## Automated gates

Commands:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm package:dir
pnpm package:win
```

Results:

- lint — pass
- typecheck — pass
- tests — 240/240, 36 files
- Electron Vite production build — pass
- vendor native prebuild verification — 4/4
- Windows x64 `win-unpacked` — pass
- Windows x64 assisted NSIS installer — pass

The packaging contract tests lock version alignment, target architecture,
artifact naming, ASAR/native handling, uninstall data retention, the
Phosphor product icon, cleanup-before-pass ordering, and the Windows artifact
lock preflight. The lock regression holds a disposable executable open,
asserts `PREVIEW_ARTIFACT_LOCKED`, releases it, and then asserts the same
preflight succeeds.

## Real packaged Electron matrix

`validate-preview-package.mjs` launches the generated
`win-unpacked\WayTerminal.exe` with a disposable explicit user-data
directory and drives the production Renderer and Preload through local CDP.

Checks — 19/19 pass:

1. second process exits while the primary instance remains live
2. fresh database creates no Workspace, Run, or PTY
3. create two independent Workspaces
4. reject an equivalent duplicate Root
5. primary action affordances remain visible and clickable
6. Ctrl+V and Shift+Insert each deliver clipboard text to the PTY exactly once
7. theme toggle switches the shell, xterm, and native title bar and persists
8. new and restarted Session use the exact Workspace Root
9. Session lists and layouts remain independent
10. rename preserves owned state and live Run identity
11. switching Workspaces preserves both exact Runs and PIDs
12. Renderer reload reattaches both Workspaces' live Runs
13. hidden output sets Main-authoritative unread and exact selection clears it
14. one long Unicode multiline Prompt reaches only the exact Run once and its
    correlated history is reusable
15. per-Session Prompt drafts stay isolated across Workspace switches
16. non-zero exit remains Run diagnostic data and produces no notification
17. application restart restores metadata only and PTY output is absent from
    SQLite
18. both Prompt drafts and exact Session/Run-correlated history survive restart
19. unavailable Root remains visible and fails mutations explicitly

The clipboard regression writes unique Unicode text to the real system
clipboard, focuses xterm's helper textarea, dispatches each supported paste
shortcut independently, and asserts that the owning Run's PTY echoes the text
exactly once. It exercises the production Chromium, xterm, Preload, IPC, and
PTY path rather than a source-text or shallow key-handler seam.

The theme regression clicks the title bar theme toggle, asserts that the
document theme, the persisted localStorage choice, and the live xterm
background switch together, reloads the Renderer and asserts the choice
survives, toggles back to the boot theme, and finally asserts from the Main
structured logs that `ui.theme.applied` fired for both themes so the native
Windows title bar overlay tracks the Renderer theme.

Final report:

```text
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-package-validation-20260726182118\report.json
```

## Disposable install and uninstall

`validate-preview-installer.mjs`:

1. installs the NSIS artifact silently for the current user into a new
   directory under `%TEMP%`;
2. runs the same 19-check packaged Electron matrix against the installed
   `WayTerminal.exe`;
3. verifies that no process at the exact installed executable path remains;
4. silently uninstalls it and verifies the installed executable is removed.

The review-hardened installer validation passed all three outer checks
against the WP5-refreshed artifact; the outer report records the matching
SHA-256
`c0a66937df745055577358818cbb5b668713dae059968c9390e015224da245fb`.
The installed application passed the same 19-check Electron matrix,
including the exact-once clipboard and transactional theme regressions,
Main-authoritative unread/Run presentation, exact Prompt delivery, durable
draft/history restoration, and the non-notifying exit-code regression:

```text
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726182224\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-I57HQp\report.json
```

The validation process sets the Windows clipboard directly instead of
depending on a background Renderer receiving Clipboard API permission.
It stops every known validation Session and closes Electron before writing a
passing report. Cleanup errors are aggregated; requiring forced process-tree
termination fails the validation even when the forced termination eventually
succeeds. A clean Main exit additionally requires exit code zero, no signal,
and—when validating a packaged executable—successful exclusive access to that
exact executable after both the restart checkpoint and final cleanup. This
detects a same-EXE Renderer, GPU, or other child that outlives Main.

During review hardening, immediately rebuilding after a packaged matrix
reproduced an Electron Builder `EBUSY` while replacing the previous
`win-unpacked\WayTerminal.exe`. A minimized lock harness reproduced the same
failure deterministically. Both package entry points now run
`wait-for-preview-artifacts.mjs` before Electron Builder: the preflight waits
on exact file replaceability, reports matching WayTerminal PIDs when
available, emits a structured `preview.artifact.locked` failure, and fails
before Builder can partially delete the old output.

The earlier reports below belong to pre-theme and pre-picker artifacts and
their 12-check and 13-check matrices; they are retained only as historical
paths and are not evidence for the refreshed installer. The paste-fix
artifact's gate passed three consecutive times after the clipboard hardening:

```text
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726112954\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-zqXFSs\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726122246\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-2OQ6pZ\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726123712\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-kWLQyg\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726132853\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-YSKpwL\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726135311\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-upjapU\report.json
```

## Artifact

```text
D:\Work\WayTerminal\release\preview\WayTerminal-0.1.0-preview.1-x64-setup.exe
size: 116936168 bytes (111.52 MiB)
SHA-256: C0A66937DF745055577358818CBB5B668713DAE059968C9390E015224DA245FB
Authenticode: NotSigned
```

The unsigned status is accepted only for personal Preview use. Windows may
show a SmartScreen warning.

## Data safety

All recorded Electron matrices used fresh `--user-data-dir` directories.
They did not open:

- `%APPDATA%\WayTerminal`
- `%APPDATA%\WayTerminal Dev`
- legacy `%APPDATA%\@wayterminal\desktop`

The installer configuration retains application data on uninstall. The
legacy development database is not imported automatically; the packaged
Preview starts with its own clean Workspace catalog.

## Remaining WP11 work

- production code-signing identity
- formal Preview/stable update channel and rollback policy
- clean Windows 11 x64 installation gate
- installation upgrade matrix across released schema versions
- packaged structured-log retention and support workflow
- Grok observer plugin resources after WP7 exists
- final release/uninstall documentation
