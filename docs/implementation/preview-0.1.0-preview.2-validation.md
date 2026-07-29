# Preview 0.1.0-preview.2 Validation

Date: 2026-07-29  
Source baseline: `main` at `7a4d1ab`  
Release branch: `release/preview-0.1.0-preview.2`

## Scope

This Preview gives the user a packaged checkpoint after WP6 while WP7–WP10
Agent-specific Adapters are temporarily deferred. It contains no production
Adapter and does not claim any Grok, Codex, OpenCode, or Pi structured-status
support.

The release changes only:

- align the root and desktop package versions at `0.1.0-preview.2`;
- update the packaging contract expectation for the new artifact name; and
- start the existing Windows `AppActivate` focus lease before the packaged
  Electron matrix asserts that a selected Session is visible and readable.

The focus-order change affects validation only. It does not change the
application runtime or relax the existing visibility/readability assertion.

## Source gate

The final source state passed:

- focused Preview packaging contract: 7/7;
- full test suite: 392/392 across 48 files;
- `pnpm lint`;
- `pnpm typecheck`; and
- `pnpm build`.

The native packaging preflight verified all four required official
`win32-x64` prebuild artifacts for `better-sqlite3` and `node-pty`. No local
native build output was used as a fallback.

## Artifacts

```text
release/preview/win-unpacked/WayTerminal.exe
release/preview/WayTerminal-0.1.0-preview.2-x64-setup.exe
```

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| NSIS installer | 117,438,246 | `c525ed4a77fe1a06d808feabcc6e34bd5122e634776cfdb79bef6293896b2f76` |
| `win-unpacked` executable | 225,613,824 | `bb6f57f92d0055d8560dfad9a774a52f2a50e0c374bf84514d8c6ab24518d30d` |

This remains an unsigned Preview (`Get-AuthenticodeSignature` reports
`NotSigned`). Code signing and the formal upgrade channel remain WP11 work.

## Packaged matrices

The final `win-unpacked` run passed all 19 Electron checks:

```text
C:\Users\11918\AppData\Local\Temp\wayterminal-preview-package-validation-20260729122310\report.json
```

The final disposable installer run passed:

1. silent current-user installation into an isolated temporary directory;
2. the same 19-check installed-application Electron matrix; and
3. silent uninstall with the installed executable removed.

```text
C:\Users\11918\AppData\Local\Temp\wayterminal-preview-installed-validation-20260729122031\report.json
C:\Users\11918\AppData\Local\Temp\wayterminal-preview-installer-validation-xqFr8m\report.json
```

The matrix covers profile single-instance behavior, an empty database,
Workspace creation and root validation, UI affordances, clipboard delivery,
the withdrawn light theme, exact Session CWD, split layouts, cross-Workspace
Run preservation, Renderer reload, unread state, Prompt delivery/drafts/history,
non-zero exit diagnostics, metadata-only restart, unavailable-root failures,
and complete PTY/process cleanup.

## Validation focus diagnosis

Three fresh installed-matrix attempts reached correct Main and Renderer
selection but timed out before the harness considered the pane readable. The
instrumented third attempt captured:

```text
activeSessionId = expected Session
activeIndexes = [expected row]
document.hasFocus() = false
document.visibilityState = hidden
```

The harness already had a Windows `AppActivate` focus lease, but
`selectReadableSessionInUi()` started it only later through
`confirmReadableSession()`, after waiting for the document to become visible.
`Page.bringToFront` activates a Chromium target but does not reliably restore
the native Electron window when the matrix itself was launched from a
`windowsHide` installer-validation process.

The fix starts that same focus lease before clicking the Session row and
checks that it remains alive during the unchanged visibility assertion.
Temporary diagnostic instrumentation was removed. A fresh install then
passed the entire matrix and uninstall in one run; the final `win-unpacked`
matrix also passed with the corrected harness.

## Profile boundary

All automated checks used disposable `--user-data-dir` Profiles. The build
did not open, migrate, or modify the user's packaged
`%APPDATA%\WayTerminal` Profile. Installing and exercising that real Preview
Profile is intentionally left to the user's manual evaluation.
