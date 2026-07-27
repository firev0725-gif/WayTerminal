# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Required reading before doing anything substantial

This repo is run under a strict, document-driven process. Read in this order before implementing a Work Package or touching the interaction/shutdown/persistence layers:

1. `AGENTS.md` — engineering rules and the current V1 product/technology direction (source of truth for constraints; treat every bullet as binding, not advisory).
2. `docs/implementation/execution-roadmap.md` — Work Package sequencing and gates (written in Chinese; the dependency chain is WP0→WP1→WP2→WP3→WP4→WP4.5→Preview Distribution→WP5→WP6...→WP11).
3. `agent-terminal-implementation-plan.md` — full product/implementation plan.
4. `CONTEXT.md` — domain glossary (also Chinese). Defines exact meanings of Workspace, Workspace Root, Session, Run, Run State, Unread Output, Prompt Draft/Submission/History, Agent Activity/Attention/Integration Health, etc. Each term has an explicit "_Avoid_" list of near-synonyms not to use — use these terms precisely in code, comments, and commit messages.
5. Relevant ADRs in `docs/adr/` for the area you're changing.

If a change would require deviating from something already decided in these documents, stop and update the docs first (AGENTS.md, CONTEXT.md, the plan, or an ADR) rather than silently diverging in code.

## Commands

```
pnpm dev                          # electron-vite dev (launches the Electron app)
pnpm build                        # electron-vite build
pnpm lint                         # eslint .
pnpm typecheck                    # tsc --noEmit (main/preload/shared) + vue-tsc --noEmit (renderer)
pnpm test                         # vitest run --config vitest.config.ts (all tests, apps/desktop/tests/**)
pnpm test:watch                   # vitest watch mode
pnpm package:dir                  # verify native prebuilds + build + electron-builder --dir --win --x64
pnpm package:win                  # verify native prebuilds + build + electron-builder --win nsis --x64
```

Single test file: `npx vitest run --config vitest.config.ts apps/desktop/tests/pty-manager.test.ts`
Single test by name: add `-t "test name"` to the above.

Tests run with `fileParallelism: false` (see `vitest.config.ts`) — the suite is intentionally serialized, don't "fix" flakiness by re-enabling parallelism.

Validation scripts (run real Electron, not just unit tests):
```
pnpm validate:wp45:electron       # build + apps/desktop/scripts/validate-wp45-electron.mjs
pnpm validate:preview:package     # package:dir + validate-preview-package.mjs
pnpm validate:preview:installer   # package:win + validate-preview-installer.mjs
```
A Work Package or fix is not "done" until lint, typecheck, test, and build all pass — see `docs/implementation/execution-roadmap.md` §17 for the full completion checklist (no swallowed errors, no hidden fallbacks, no leftover processes, docs in sync).

This is a single-package pnpm workspace (`apps/desktop` only, per `pnpm-workspace.yaml`); root scripts just delegate via `--filter @wayterminal/desktop`.

## Architecture

Electron main/preload/renderer split under `apps/desktop/`, wired together in `src-main/main.ts`:

```
src-main/       Electron Main process (Node, full privileges)
src-preload/    contextBridge surface exposed to the renderer (narrow, typed)
src-renderer/   Vue 3 + Pinia UI (contextIsolation on, nodeIntegration off)
src-shared/     Zod-validated contracts shared by main/preload/renderer (the IPC schemas)
```

Renderer never gets direct Node/Electron access — every capability crosses through a `src-preload/*-api.ts` file backed by a `src-shared/*-contract.ts` Zod schema and a `src-main/ipc/*-ipc.ts` handler. When adding a new IPC surface, follow this same four-file pattern (contract → preload api → ipc handler → main.ts wiring), and add contract tests under `apps/desktop/tests/`.

Main-process subsystems (each has a matching test file in `apps/desktop/tests/`):

- `pty/pty-manager.ts` — owns node-pty processes; the only place that talks to PTYs directly.
- `runtime/session-runtime.ts`, `runtime/run-ownership.ts`, `runtime/live-run-counts.ts` — Session/Run lifecycle, ownership binding between a Run and the Renderer sender that owns it.
- `persistence/` — better-sqlite3 gateway, explicit numbered migrations (`migrations.ts`), path normalization for Workspace Root identity.
- `interaction/session-interaction-model.ts` — the authoritative Main-owned state machine for readability/unread/Run verification (see CONTEXT.md "Unread Output"). Never infer this from PTY text/ANSI/silence.
- `prompt/prompt-coordinator.ts` — exact-target, single-write Prompt delivery + durable draft/history; never retries uncertain delivery, never logs prompt content.
- `notifications/` — trusted-structured-event-only NotificationService; no PTY-derived producer exists yet (WP5 built the foundation only).
- `lifecycle/` — `shutdown-coordinator.ts` (retryable, gated, whole-process-tree-verified app shutdown), `application-profile.ts` (per-Profile userData/session/db isolation: packaged Preview vs dev vs validation, one Main instance per Profile), `fatal-startup.ts` / `persistence-startup-failure.ts` (startup-only failure path, bypasses the normal shutdown coordinator).
- `shell/` — shell profile resolution (PowerShell 7, Windows PowerShell, CMD, WSL).

Renderer:

- `composables/session-pane-registry.ts`, `layout-ratio-persistence.ts` — Split Tree / pane layout, backed by `src-shared/layout-tree.ts` + `layout-contract.ts`.
- `composables/prompt-composer-controller.ts`, `composables/session-terminal-io.ts` — per-Session composer and xterm.js IO glue.
- `stores/session-interaction-store.ts` — Pinia mirror of the Main interaction model (readability/unread), driven by `interaction-ipc`.
- `terminal/terminal-tui-wheel.ts` — distance-preserving wheel replay for fullscreen TUIs (see `docs/implementation/terminal-tui-scroll-validation.md`).

Key invariants baked into this architecture (don't casually "simplify" around them — see AGENTS.md for the full list):

- A Session is a persistent named slot; a Run is one execution lifecycle inside it. Stopping a Run never deletes the Session.
- Agent status (Activity/Attention/Integration Health) may only come from official structured Adapter events — never from parsing PTY output, exit codes, or silence.
- App launch hydrates persisted metadata/layout only; it never auto-creates a PTY or Run. Only explicit user actions (New Session, Split) auto-start the newly created Session.
- A Renderer-only reload is not an app relaunch: if Main still owns live PTYs, `workspace:bootstrap` must reconcile persistence + ownership + PtyManager state and reattach, across every Workspace.
- Switching the Active Workspace never stops/restarts/duplicates Runs owned by other Workspaces.

## Conventions

- TypeScript strict mode plus `noUncheckedIndexedAccess`, `noImplicitOverride`, `noUnusedLocals/Parameters` (`tsconfig.base.json`) — don't add `// @ts-ignore` or loosen these to work around an error; fix the type.
- ESLint enforces `@typescript-eslint/consistent-type-imports` and disallows `any` (`eslint.config.mjs`) — use precise types or `unknown` + narrowing.
- Icons: `@phosphor-icons/vue` only. Never substitute text glyphs, emoji, CSS-drawn icons, or handcrafted SVGs.
- Structured logging goes through `observability/structured-logger.ts`; every critical-path log needs enough context (runId, phase, duration, error chain) to reconstruct a failure. Never log PTY content, prompt content, or credentials.
- Fail fast, fail visibly: no silent fallback state, no swallowed errors, no invented exit codes for `interrupted` Runs.
- Do a large/experimental change on a feature branch, never directly hardening `main`.
- Never push, open a PR, or touch `origin` without explicit per-task authorization (see execution-roadmap.md).
