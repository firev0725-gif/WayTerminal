# WP5 Interaction State Validation

Date: 2026-07-26

Branch: `feat/wp5-interaction-state`

Base: local `main` at `e7afb9f`

Design: `docs/design/2026-07-26-wp5-interaction-state-design.md`

## Result

WP5 is implemented and validated.

Delivered:

- coordinated, retryable application shutdown with one global Run-start
  gate, in-flight `starting` Run drain, all-Workspace reconciliation,
  transactional `app-shutdown` stopping transitions, one shared graceful
  deadline, verified Windows process-tree cleanup, phase-correlated fallible
  teardown, and explicit final Main process termination;
- Main-authoritative, revisioned per-Session Run and unread state;
- strict readable-Pane confirmation across Workspace switching and Renderer
  reload;
- SQLite migration 4 with per-Session Prompt drafts and delivered,
  Session/Run-correlated Prompt history;
- typed Prompt IPC and sandboxed Preload API;
- a Renderer Prompt Composer with multiline input, `Ctrl+Enter`, serialized
  debounced saves, context-change flush, history reuse, and visible typed
  failures;
- exact-target, one-write Prompt delivery with stable submission IDs and
  explicit unknown/delivered-persistence-failure semantics;
- a Main-only NotificationService foundation with trusted-source validation,
  source-event deduplication, and exact Workspace/Session click routing;
- no production notification producer before a structured Agent Adapter.

No Agent Activity or Attention is inferred from PTY output, silence, exit, or
exit code.

## Automated gates

Commands:

```text
pnpm test
pnpm typecheck
pnpm lint
pnpm build
node apps/desktop/scripts/validate-wp45-electron.mjs
pnpm validate:preview:package
pnpm validate:preview:installer
```

Results:

- tests: 240/240, 36 files
- typecheck: pass
- lint: pass
- Electron Vite production build: pass
- source Electron matrix: 19/19
- Windows x64 `win-unpacked` matrix: 19/19
- installed Preview matrix: 19/19
- disposable silent install/uninstall outer checks: 3/3
- vendor native prebuild verification: 4/4

## Shutdown evidence

`ApplicationShutdownCoordinator` tests cover cancellation, zero-Run
reconciliation before teardown, request coalescing, last-window escalation,
gate ordering, blocked cleanup, and explicit retry. `SessionRuntime` tests
cover in-flight `starting` Run count/drain, all-Workspace reconciliation, one
transaction for stopping transitions, rollback, duplicate/missing Run
reports, terminal-persistence retry, and replacing an earlier stop reason with
`app-shutdown`. Fatal-startup tests prove partial persistence cleanup happens
before explicit termination and that cleanup failure is logged without
re-entering the ordinary coordinator.

The coordinator's active-Run count is a fallible diagnostic boundary. Its
failure path preserves and reports the original error without re-reading that
boundary, so error reporting cannot hide the shutdown failure behind a second
count failure.

`PtyManager` tests cover:

- every graceful interrupt starts before one shared deadline;
- a child that outlives its root is still force-terminated;
- ignored or failed Ctrl+C falls through to verified tree cleanup;
- surviving PIDs fail with exact process-tree context;
- process-tree capture, force termination, exit wait, and verification failures
  log the exact Run, root PID, and stage;
- a failed grace verification after the root PTY exits retains the captured
  child tree, and an explicit retry force-cleans it instead of reporting an
  empty false success;
- retry cleans a previously failed tree;
- real PowerShell shutdown waits for the complete process tree.

The source and both packaged matrices close Electron through CDP
`Browser.close`, require Main exit code zero and no signal, and verify that no
same-executable child still owns a packaged artifact. During validation,
`app.quit()` and `app.exit()` proved insufficient to end the Node-backed Main
process after successful coordinated teardown when remote debugging was
active. The final termination seam therefore invokes `process.reallyExit(0)`
only after the coordinator has completed teardown; it is not a cleanup
bypass. The focused empty-close and live-PTY diagnostic runs both completed
without forced validation cleanup.

The native active-Run confirmation policy is locked at the injected
coordinator boundary; production uses Electron `showMessageBox`. Process-tree
and failure/retry behavior is exercised below that boundary with real and
in-memory Windows adapters, avoiding brittle OS-dialog automation.

## Interaction, Prompt, and notification evidence

Unit and integration tests prove:

- correlated output sets unread only when the exact Session is not readable;
- one unread transition covers repeated chunks and performs no SQLite write;
- only the persisted Active Workspace/Pane, connected Renderer, visible and
  focused window, and exact verified Run can be marked read or receive a
  Prompt;
- authoritative interaction transition failures cross the validated Preload
  boundary and become a visible per-Session Renderer error;
- Renderer detach preserves revisioned unread state while full application
  restart resets it;
- Prompt drafts are isolated, delete on empty content, cascade with Session
  close, and survive application restart;
- one terminal write receives newline-normalized content while history keeps
  the exact original Prompt;
- a repeated recorded submission is idempotent;
- uncertain PTY delivery is never recorded or retried automatically;
- persistence failure after PTY write reports
  `PROMPT_DELIVERED_PERSISTENCE_FAILED` with `delivery=delivered`;
- draft and submission logs contain IDs, byte length, line count, phase, and
  duration, never Prompt content;
- trusted structured notification intents are shown once, untrusted intents
  never reach the OS adapter, and clicks route to the exact owning Workspace
  and Session;
- a real NotificationService click switches from another Workspace and commits
  the exact target Session; mismatched cross-Workspace references fail before
  navigation;
- notification source-validation, OS-adapter, and target-routing failures log
  correlated source and target context before propagating;
- production PTY output and Run exit have no NotificationService producer.

Migration tests start from a populated schema-v3 database and prove migration
4 preserves Workspace, Session, Run, layout, and Active Workspace identity.
An injected migration failure rolls back atomically without rebuilding or
deleting the database.

## Real Electron matrix

The source, `win-unpacked`, and installed Preview use the same isolated
19-check matrix:

1. one Main instance per explicit data Profile;
2. fresh launch creates no Workspace, Run, or PTY;
3. two Workspaces are independent;
4. equivalent duplicate Roots fail;
5. primary action affordances remain visible and clickable;
6. Ctrl+V and Shift+Insert each reach the PTY exactly once;
7. theme changes propagate transactionally and survive Renderer reload;
8. new and restarted Runs use the exact Workspace Root;
9. Session lists and layouts remain independent;
10. rename preserves owned state and live Run identity;
11. Workspace switching preserves both exact Runs and PIDs;
12. Renderer reload reattaches both Workspaces' Runs;
13. hidden output sets unread and exact selection/rendering clears it;
14. a long Unicode multiline Prompt reaches only the exact Run once, and its
    exact correlated history is reusable;
15. per-Session drafts remain isolated through Workspace switching;
16. exit code 7 remains Run diagnostic data and emits no notification;
17. application restart is metadata-only and the unread-output marker is
    absent from SQLite;
18. both isolated drafts and exact Prompt history survive restart;
19. an unavailable Root remains visible and fails mutations explicitly.

Prompt verification uses the exact persisted Prompt for content and newline
identity. Its terminal command emits a compact line-count, per-line-length,
and Unicode-boundary signature so ConPTY/PSReadLine wrapping cannot turn
terminal redraw artifacts into a false negative.

Reports:

```text
C:\Users\Admin\AppData\Local\Temp\wayterminal-wp45-validation-20260726182043\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-package-validation-20260726182118\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installed-validation-20260726182224\report.json
C:\Users\Admin\AppData\Local\Temp\wayterminal-preview-installer-validation-I57HQp\report.json
```

## Refreshed Preview artifact

```text
D:\Work\WayTerminal\release\preview\WayTerminal-0.1.0-preview.1-x64-setup.exe
size: 116936168 bytes (111.52 MiB)
SHA-256: C0A66937DF745055577358818CBB5B668713DAE059968C9390E015224DA245FB
Authenticode: NotSigned
```

The unsigned status remains acceptable only for personal Preview use. WP5
does not close WP11.

## Next boundary

WP6 may now introduce Adapter Registry, capabilities, version checks, and the
Activity / Attention / Integration Health stores. The first Adapter that
produces a validated structured notification intent must add the real
event-to-OS end-to-end notification evidence; PTY-based producers remain
forbidden.
