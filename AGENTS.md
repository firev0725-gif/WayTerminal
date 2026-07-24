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
- V1 has no tray/background mode. If active Runs exist on window close, require confirmation, stop them with a bounded graceful phase, then verify full process-tree cleanup; abort normal exit and surface/log any cleanup failure.
- Claude Code remains usable as a generic terminal command but is excluded from V1 structured status, Resume, and dedicated compatibility scope.

## Sources of Truth

- Executor handoff and ordered gates: `docs/implementation/execution-roadmap.md`
- Product and implementation plan: `agent-terminal-implementation-plan.md`
- Domain language: `CONTEXT.md`
- Architecture decisions: `docs/adr/`
- Agent integration evidence: `docs/research/agent-status-integration-survey.md`

## Current Status

- Planning is complete.
- Work Package 0 is complete: `main` contains planning commit `ec4ea4d`; `origin` is `git@github.com:firev0725-gif/WayTerminal.git`.
- Work Package 1 is implemented and validated on `feat/terminal-vertical-slice` (`27910dd`).
- Remote write has occurred for `feat/otty-inspired-shell` (`cb247aa`); no pull request has been opened. At last sync, remote tracking showed only `origin/feat/otty-inspired-shell` (no `origin/main`).
- The current application is a single PowerShell 7 vertical slice through xterm.js, a sandboxed narrow Preload API, validated Typed IPC, and node-pty.
- `feat/otty-inspired-shell` adds the first renderer design sample: an OTTY-inspired light, three-column shell around the same live PowerShell Run. Its tab and file sidebars are explicitly local UI scaffolding; no persistent Session, Workspace, or filesystem provider has been implemented.
- Renderer icons use `@phosphor-icons/vue`. Do not replace them with text glyphs, emoji, CSS drawings, or handcrafted SVGs.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (21 tests), and `pnpm build` pass. Manual runtime evidence is recorded in `docs/implementation/wp1-validation.md`, and the visual comparison and interaction evidence are recorded in `design-qa.md`.
- The WP1 harness temporarily starts its sole PowerShell Run on mount to exercise the hard gate. This exception ends when persistent Session/Run UI is introduced; ADR-0008 remains the product behavior.
- Work Package 2 (Shell profiles and native TUI compatibility) is the next ordered gate. Workspace, persistence, split, and Agent Adapter work have not started.
- Do not start downstream work without treating the WP1 implementation and validation record as the new baseline.
