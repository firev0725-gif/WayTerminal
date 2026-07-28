# Handoff: Terminal TUI scrolling + Codex pane palette

Date: 2026-07-27

Branch: `feat/wp5-interaction-state`

Head at handoff: `362bbf3` — *feat: harden terminal TUI scrolling and pin pane
palette per Session*

Written for whoever picks this up on another machine. Read
`docs/implementation/terminal-tui-scroll-validation.md` for the full evidence;
this file is only what you need to resume without re-deriving anything.

## Where things stand

Two user-reported Codex defects were diagnosed and fixed:

1. Codex's banner and composer were illegible in the light WayTerminal theme.
2. A large Codex conversation could not be scrolled back.

Both are addressed. The branch is committed and pushed. The working tree was
clean at push time.

**Gate at handoff:** lint pass, typecheck pass, 260/260 tests across 39 files,
`pnpm build` pass. See "Not done" for what was *not* run.

## Settled facts about Codex — do not re-investigate

These were measured against the real `codex.exe` **v0.145.0** driven through
node-pty/ConPTY, with the captured byte stream replayed through
`@xterm/headless@6.0.0` (the same parser core as the shipped
`@xterm/xterm@6.0.0`). They are not inferences.

- Codex emits `OSC 10;?` and `OSC 11;?` ~278–627 ms after start, **and ignores
  the reply**. Replying light, replying dark, and never replying produced
  byte-identical output: background `48;2;41;41;41`, foregrounds including
  `187;187;187` and `144;144;144`. Those greys are what vanish on `#fbfbf8`.
- A binary scan found `tui.resume_cwd`, `tui.keymap`, `tui.log` but **no
  `tui.theme`** and no colour-related `CODEX_*` variable. v0.145.0 is dark-only
  and unconfigurable. There is no Codex equivalent of `GROK_SCREEN_MODE`.
- Codex emits **zero** scrollback lines in interactive use. `buffer.normal.baseY`
  is 0 and `buffer.length === rows` in every capture, including one forced to
  overflow with 12 slash commands at 20 rows.
- `--no-alt-screen` is documented as "preserving terminal scrollback history"
  but is a **no-op on Windows/ConPTY** — verified, still 0.
- Codex never enters the alternate screen (`ESC[?1049h` count 0) and never
  enables mouse tracking (`?1000/1002/1003/1006` all absent). It enables only
  `?1004h` (focus) and `?2004h` (bracketed paste), and repaints in place via
  absolute CUP after a single startup `ESC[2J`.
- Consequence: the wheel is physically inert for Codex. xterm has no history to
  scroll, and the wheel never reaches Codex either. WayTerminal's TUI wheel
  handler is correctly inert here (`usesTuiWheelInput()` is false, so it hands
  the event back to native xterm scrolling). **This was never a WayTerminal
  bug.**
- Codex's own history navigation **does** work through WayTerminal, verified by
  sending the keys and replaying the resulting frames: `Ctrl+T` opens the
  TRANSCRIPT pager, `PageUp` inside it reaches 0% and the first banner, and
  `Shift+Up` / `Shift+Down` scroll the chat view. `handleTerminalKeyEvent` in
  `App.vue` intercepts only `Ctrl/Cmd+V`, `Shift+Insert`, and `Ctrl/Cmd+C` with
  a selection, so those keys pass straight through.

### One correction worth knowing

An earlier hand-written VT model in this investigation reported ~519 scrollback
lines for a capture that the real xterm core scores at **0**. The hand-written
model was wrong (it lacked deferred wrap and correct ED/EL semantics). If you
see the 519 figure anywhere in older notes, ignore it. Use the xterm core.

## What was built

### Session terminal appearance (fixes defect 1)

Schema **v5** adds `sessions.terminal_appearance` — `follow-app` | `dark` |
`light`, defaulting to `follow-app`, with a `CHECK` constraint so an unknown
palette is rejected at the database boundary rather than discovered by the
Renderer at hydration.

Full four-file IPC pattern:

| Layer | File |
|---|---|
| Contract | `src-shared/persistence-contract.ts` |
| Preload | `src-preload/session-api.ts` |
| IPC handler | `src-main/ipc/workspace-session-ipc.ts` |
| Persistence | `src-main/persistence/{migrations,database,persistence-gateway}.ts` |

Design points that are load-bearing:

- The palette is **presentation-only**, so unlike the shell profile it applies
  to a live xterm and does not require stopping a Run. The result schema
  deliberately has **no `ACTIVE_RUN_EXISTS` code**, and a test locks that in.
- `SessionPaneRegistry` keeps a `sessionId → appearance` map that
  `ensure()` reads at pane construction. Hydration walks every Session in the
  Workspace, so `setTerminalAppearance` must **not** call `ensure()` — forcing
  an xterm into existence for an unmounted Session would violate the
  "launch hydrates metadata/layout only" invariant.
- UI is a select next to the shell picker in the terminal header.

### Host-scrollback honesty (fixes defect 2 as far as it can be fixed)

The status bar previously hardcoded `Shift+wheel history`, which promised a
gesture that provably does nothing for a repaint TUI. It now reads
`Shift+wheel scrollback` only when the focused pane's xterm actually holds
scrollback, and otherwise `app owns history`, with a tooltip naming Codex's own
keys. Availability is tracked from `Terminal.onLineFeed` on the `baseY > 0`
edge, which flips at most once per pane.

**WayTerminal cannot manufacture history Codex never emitted.** That is the
honest ceiling here. Real conversation history is Agent Adapter structured
transcript work (WP6+), not a terminal-layer fix.

### Rejected, with reason

Translating the wheel into application keystrokes was considered and rejected:
in Codex's chat view a bare `Up` recalls Prompt history and would clobber a
Prompt Draft, conflicting with the repo's Prompt Draft invariants. Do not
revive this without solving that.

## Not done — pick up here

1. ~~**Electron and packaged matrices were not rerun** for the Codex pass.~~
   **Closed 2026-07-28.** All three matrices were rerun on the branch head by
   the later light-shell withdrawal pass and pass 19/19 each, with 3/3
   install/uninstall outer checks. Evidence:
   `docs/implementation/theme-withdrawal-validation.md`. That record also
   documents three packaged-matrix false positives caused by low free RAM —
   read it before debugging a red packaged run.
2. **The commit is one commit, not two.** It contains both the earlier TUI
   wheel / PTY-capability hardening and the Codex work, because they interleave
   in `App.vue`, `session-pane-registry.ts`, and `CONTEXT.md`. A single verified
   commit was preferred over two unverified ones. If you want them split,
   `git reset --soft HEAD~1` and re-stage, but verify each intermediate state
   against the four gates — the split is not free.
3. **No PR opened.** Branch is pushed only.
4. `CLAUDE.md` was previously untracked and is now committed. It is not in
   `.gitignore` and its own header says it is checked in. If that was not
   intended: `git rm --cached CLAUDE.md`.

## Reproducing the Codex probes on a new machine

The probe scripts lived in a session scratchpad and are **not** in the repo.
They are cheap to rebuild; what matters is the method:

- Resolve the real binary, not the shim. On the original machine
  `where.exe codex` gave
  `C:/Users/.../AppData/Local/Programs/OpenAI/Codex/bin/codex.exe`. Spawning
  bare `codex` fails in node-pty with `Error: File not found:`.
- Load node-pty from the app package when running a script outside the repo:
  ```js
  import { createRequire } from 'node:module';
  const require = createRequire('file:///<repo>/apps/desktop/');
  const { spawn } = require('node-pty');
  ```
- Spawn with WayTerminal's capability env (`TERM=xterm-256color`,
  `COLORTERM=truecolor`, `TERM_PROGRAM=WayTerminal`), answer `OSC 10/11`
  queries from the probe, and capture raw bytes.
- Replay through the real parser, not a hand-written one:
  `npm i @xterm/headless@6.0.0`, then read `buffer.normal.baseY` and
  `translateToString(true)` per line. Note `@xterm/headless` is CommonJS —
  `import pkg from '@xterm/headless'; const { Terminal } = pkg;`.
- `AttachConsole failed` noise from node-pty's
  `conpty_console_list_agent.js` after `pty.kill()` is harmless teardown.

Probes must log control sequences and rendered grids only — never prompt or
response content.

## Verification commands

```
pnpm lint
pnpm typecheck
pnpm test
pnpm build
npx vitest run --config vitest.config.ts apps/desktop/tests/terminal-appearance.test.ts
```

## Related documents

- Evidence and capture tables: `docs/implementation/terminal-tui-scroll-validation.md`
- Constraints: `AGENTS.md` (pane palette and host-scrollback invariants)
- Vocabulary: `CONTEXT.md` (**Session Terminal Appearance**, **Host Scrollback**)
- Sequencing: `docs/implementation/execution-roadmap.md`
