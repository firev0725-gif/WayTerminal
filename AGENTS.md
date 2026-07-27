# WayTerminal Agent Instructions

## Engineering Rules

1. Fail fast. Do not swallow errors or silently replace failed behavior with hidden fallbacks.
2. Fix root causes. Do not accumulate narrow patches that only hide symptoms.
3. Make critical paths observable with structured logs and enough context to reproduce failures.
4. Preserve traceability across PTY creation, IPC, Run lifecycle, Adapter events, health changes, and cleanup.
5. Keep this file, `CONTEXT.md`, the implementation plan, and ADRs synchronized with material product or technology decisions.
6. Create a branch before large refactors or experimental changes. Do not break mainline.

## Current V1 Direction

- Product: a local desktop terminal for running and managing multiple terminal-based Coding Agents.
- Platform: Windows-first; Windows 11 x64 is supported, and the current Windows 10 22H2 x64 development machine is a best-effort gate.
- Stack: Electron, Vue 3, TypeScript, Vite, Pinia, xterm.js, node-pty, and better-sqlite3.
- First delivery gate: one durable PowerShell terminal vertical slice through xterm.js, Typed IPC, and node-pty, including input, output, resize, Ctrl+C, cleanup, visible errors, and structured logs.
- Workspaces are durable, user-named project scopes bound to exact local roots. New Sessions inherit the owning Workspace Root; never fall back to `process.cwd()` or another Workspace when a root is unavailable.
- Active Workspace is a persisted Renderer selection, not an execution lock. Switching Workspaces must preserve Main-owned Runs in other Workspaces and must not restart, stop, or duplicate them.
- Remove the Primary Workspace assumption in WP4.5. Workspace-scoped mutations use explicit or entity-derived ownership, and Main rejects every cross-Workspace reference.
- Domain: a persistent Session owns successive Run lifecycles; stopping a Run does not delete its Session.
- Agent status: only official structured events may establish Activity or Attention. Never infer Agent state from PTY text, ANSI, silence, CPU use, or process exit codes.
- Status model: Agent Activity, Agent Attention, and Agent Integration Health are orthogonal axes; Adapter capabilities state which axes are observable.
- V1 first-class Agent Adapters: Codex, OpenCode, Pi, and Grok Build.
- After the single-terminal PTY gate, implement Adapters in this order: Grok Build, Codex, OpenCode, then Pi.
- First-class means version detection, capabilities, health reporting, structured-event contract tests, and explicit degradation—not feature parity.
- Launch Grok from WayTerminal with the bundled observer plugin via `--plugin-dir`; never install global hooks or write user/project Grok configuration.
- Keep Agent Observation Bridges per-Run, authenticated, correlated, observable, and completely separate from PTY output.
- Bind each WayTerminal Grok Session to an exact UUID: launch first with `--session-id <uuid>` and later Runs with `--resume <uuid>`. Never use bare `--resume` or `-c`, and never silently replace a failed resume with a new conversation.
- On app launch, restore metadata and layout only. Never auto-create PTYs or Agent Runs; mark unterminated persisted Runs as `interrupted` without inventing an exit code or Agent completion.
- Explicit user creation through `New session` or Split auto-starts the exact newly created Session only after its Pane is mounted. Launch, Renderer reload, Workspace open, and selection of an existing idle Session remain hydrate-only. A failed automatic start preserves the Session, records and surfaces the failed Run, and permits manual retry; never fall back to another Shell or Session.
- A Renderer-only reload is not an app launch. If the same Main process still owns live PTYs, `workspace:bootstrap` must reconcile persistence, Run ownership, and PtyManager state across every Workspace, reattach the Renderer, and preserve the exact Runs; any mismatch fails visibly.
- Packaged Preview, source development, and explicit validation runs use separate Application Data Profiles. Select the Profile before Electron `ready`; never let development open or migrate the packaged Preview database. Only one Main instance may own a Profile.
- Preview packaging targets Windows x64 NSIS with official vendor `better-sqlite3` and `node-pty` prebuilds verified before packaging and kept outside ASAR. Never copy local native build outputs as a packaging fallback.
- V1 has no tray/background mode. If active Runs exist on window close, require confirmation, stop them with a bounded graceful phase, then verify full process-tree cleanup; abort normal exit and surface/log any cleanup failure.
- Unread output is Main-process, per-Session interaction state. It is set only by correlated PTY output while the exact Session is not readable, survives Renderer reload/Workspace switching, resets on full application restart, and never persists PTY content.
- Prompt drafts and delivered Prompt history are durable per Session. The Composer defaults collapsed behind the bottom `Prompt` toggle; collapsing it never discards the draft. Sending requires the exact confirmed readable Active Pane and verified running Run; preserve content, normalize only terminal newlines, never auto-retry uncertain delivery, and never log Prompt content.
- Fullscreen TUI wheel input preserves physical mouse/trackpad distance through line-mode xterm replay for wheel-capable mouse tracking and raw alternate-screen fallback. Normal-buffer scrollback stays xterm-owned; `Shift+wheel` explicitly scrolls host history while a TUI owns the wheel. Never claim that terminal scrollback can restore frames a TUI erased in place.
- Generic Shell Runs default `GROK_SCREEN_MODE=minimal` so manually invoked Grok uses its scrollback-native renderer and terminal palette instead of an inline fullscreen frame that ConPTY exposes without mouse tracking. This is a process-local compatibility default: never write Grok user/project configuration, keep explicit per-Run environment overrides authoritative, and do not treat it as a First-class Adapter launch.
- A Session owns a persisted terminal pane palette (`follow-app`/`dark`/`light`). It exists because some agent CLIs hardcode their colours and ignore the terminal's OSC 10/11 report (verified: Codex v0.145.0 returns identical bytes for a light reply, a dark reply, and no reply). It is presentation-only, applies to a live xterm without stopping a Run, and never rewrites application-owned ANSI. Never infer it from Agent type, and never fall back to `NO_COLOR`.
- Host scrollback affordances must reflect what xterm actually holds. A fullscreen TUI that repaints a fixed viewport produces none (verified: Codex keeps `baseY` at 0 under ConPTY, with `--no-alt-screen` a no-op, and enables no mouse tracking), so the UI must say the application owns its history instead of advertising a wheel gesture that does nothing. Never translate the wheel into application keystrokes to fake scrollback — in an agent composer a bare arrow key recalls Prompt history and would destroy a Prompt Draft.
- NotificationService accepts only trusted structured Agent intents. WP5 has no production notification producer; PTY output, silence, Run exit, and exit codes must never create system notifications.
- Claude Code remains usable as a generic terminal command but is excluded from V1 structured status, Resume, and dedicated compatibility scope.

## Sources of Truth

- Executor handoff and ordered gates: `docs/implementation/execution-roadmap.md`
- Product and implementation plan: `agent-terminal-implementation-plan.md`
- Domain language: `CONTEXT.md`
- Architecture decisions: `docs/adr/`
- WP4.5 design: `docs/design/2026-07-25-wp45-multi-workspace-design.md`
- WP5 design: `docs/design/2026-07-26-wp5-interaction-state-design.md`
- WP5 evidence: `docs/implementation/wp5-validation.md`
- Terminal TUI scroll hardening evidence: `docs/implementation/terminal-tui-scroll-validation.md`
- Terminal/Codex handoff state: `docs/implementation/terminal-codex-handoff.md`
- Preview packaging architecture: `docs/adr/0011-isolate-preview-development-and-validation-profiles.md`
- Preview packaging evidence: `docs/implementation/preview-packaging-validation.md`
- Agent integration evidence: `docs/research/agent-status-integration-survey.md`

## Current Status

- Baseline planning through WP4.5 is complete. WP4.5 Multi-Workspace is implemented, validated, and merged to `main` at `6f17dcd`; evidence: `docs/implementation/wp45-validation.md`.
- Work Package 0 and the initial product baseline are on `main` (`8231878` and later): WP1 PowerShell vertical slice + OTTY-inspired three-column shell. `origin/main` is the default remote branch.
- Work Package 1 evidence: `docs/implementation/wp1-validation.md`. OTTY visual/interaction evidence: `design-qa.md`.
- The application is a durable PTY terminal through xterm.js, a sandboxed narrow Preload API, validated Typed IPC, and node-pty, wrapped in an OTTY-inspired light shell. Tabs and panes represent persisted Sessions in the active Workspace while Main-owned Runs may remain live in other Workspaces; the file sidebar remains local UI scaffolding with no filesystem provider.
- Renderer icons use `@phosphor-icons/vue`. Do not replace them with text glyphs, emoji, CSS drawings, or handcrafted SVGs.
- The WP1 auto-start harness has been removed. ADR-0008 is now enforced: launch initializes persistence and hydrates metadata without creating a PTY or Run.
- Work Package 2 is implemented and validated: Shell Profiles evidence in `docs/implementation/wp2-validation.md` (on `main`).
- Work Package 3 is implemented and validated: better-sqlite3 Workspace/Session/Run persistence, one-time startup interruption recovery, ADR-0008 hydrate-only launch, live Run reattachment after Renderer reload, Session-owned PTYs, explicit Start/Stop, correlated events, and typed cleanup failures. Evidence: `docs/implementation/wp3-validation.md`.
- Work Package 4 is implemented and review-hardened on local `main` at `acf5735` (source branch `feat/wp4-split-layout`): typed Split Tree, deterministic SQLite `layouts` migration, transactional Session/layout creation, operation-specific layout IPC failures, recursive split UI, generation-safe ratio persistence, structured Renderer layout diagnostics, xterm re-parent on DOM recycle, and Session-only layout references. Automated and real Electron evidence: `docs/implementation/wp4-validation.md`.
- Work Package 4.5 is implemented and validated on `main`: multi-Workspace catalog/create/rename/open, migration 3 (`root_path_key` + `app_state`), removal of `getPrimaryWorkspace()`, authoritative `WorkspaceCatalogSnapshot`, Renderer selector/empty-state, cross-Workspace Run preservation, and global Renderer reattachment. Design: `docs/design/2026-07-25-wp45-multi-workspace-design.md`; architecture: ADR-0010; evidence: `docs/implementation/wp45-validation.md`.
- The early Preview Distribution gate is implemented, validated, and merged to local `main` at `e7afb9f` (implementation source branch `feat/preview-packaging`): versioned Windows x64 `win-unpacked` + NSIS artifacts, isolated Preview/development/validation profiles, one instance per Profile, official native prebuild checks, ASAR unpacking, custom Phosphor application icon, and disposable install/run/uninstall acceptance. Architecture: ADR-0011; evidence: `docs/implementation/preview-packaging-validation.md`. It does not close WP11.
- A light/dark theme system is implemented, committed, validated, and merged to local `main`: fully tokenized palette with `[data-theme='dark']` overrides preserving the OTTY surface luminance order and the exact pre-theme light palette, a title bar toggle using Phosphor Sun/Moon icons, localStorage persistence defaulting to the OS scheme, xterm palette hot-switching across all live panes, and a zod-validated `ui:apply-theme` IPC that keeps the native Windows title bar overlay synchronized or fails visibly. The Workspace and shell profile pickers use Chromium customizable select (`appearance: base-select`) with themed popup, option states, and Phosphor caret while remaining native selects. The packaged Electron matrix is now 19 checks; refreshed artifact evidence: `docs/implementation/preview-packaging-validation.md`.
- Work Package 5 is implemented and validated on `feat/wp5-interaction-state`: coordinated retryable shutdown with in-flight `starting` Run drain and explicit final Main termination; Main-authoritative revisioned Run/unread state; migration 4; a per-Session durable Prompt Composer with exact-target delivery, idempotent correlated history, and typed uncertain-delivery handling; and a Main-only trusted structured NotificationService foundation with no PTY producer. The gate is 240 tests plus lint, typecheck, production build, a 19-check source Electron matrix, the same 19 checks against `win-unpacked` and the installed Preview, and disposable install/uninstall. Evidence: `docs/implementation/wp5-validation.md`. Treat WP1–WP4.5 validation records as immutable baseline evidence.
- A follow-up terminal usability hardening pass on the same branch adds distance-preserving TUI wheel replay (including raw alternate-screen fallback), `Shift+wheel` host history, sampled wheel diagnostics, explicit Windows PTY capability environment, and a process-local Grok scrollback-native default. The Grok follow-up was verified against the installed binary: fullscreen emitted an explicit `rgb(20,20,20)` background with no alternate buffer or mouse mode, while `GROK_SCREEN_MODE=minimal` emitted no background override and used terminal-native history. Its source gate is recorded in `docs/implementation/terminal-tui-scroll-validation.md`; packaged matrices have not yet been rerun.
- A second follow-up pass on the same branch addresses Codex specifically: schema v5 adds a per-Session terminal pane palette, and the terminal status bar now reports host-scrollback availability instead of unconditionally advertising `Shift+wheel history`. Codex v0.145.0 was measured through node-pty/ConPTY and replayed through the shipped xterm core: it queries OSC 10/11 and ignores the answer, exposes no `tui.theme`, emits zero scrollback lines, and enables no mouse tracking, while its own `Ctrl+T` transcript pager and `Shift+Up`/`Shift+Down` do reach it through WayTerminal. Source gate is 260 tests plus lint, typecheck, and production build; the Electron and packaged matrices were not rerun. Evidence: `docs/implementation/terminal-tui-scroll-validation.md`.
- WP6+ has not started.
- An IDEA-inspired Git workbench is optional later scope. It does not block WP4.5, Agent integration, or V1 release, and must not expand WayTerminal into a general IDE.
