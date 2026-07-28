# Terminal TUI Scroll Hardening Validation

Date: 2026-07-27

Branch: `feat/wp5-interaction-state`

Research:
`docs/research/orca-terminal-scrollback-implementation.md`

## Result

The first terminal-scroll usability hardening pass is implemented and
validated.

This pass fixes three root causes:

- xterm dampens small pixel wheel deltas before a fullscreen TUI receives
  mouse reports or alternate-screen arrow input. A physical wheel notch could
  therefore produce no input until several events had accumulated.
- On Windows, node-pty uses its `name` option internally but does not copy that
  value into the child environment. WayTerminal displayed
  `xterm-256color` while a child could inherit missing or stale `TERM`,
  `COLORTERM`, and `TERM_PROGRAM` values.
- Grok Build's Windows fullscreen renderer uses the normal buffer, clears and
  redraws in place, emits no alternate-screen transition and exposes no mouse
  tracking mode through ConPTY. xterm therefore has neither semantic history
  nor a protocol signal that the wheel belongs to Grok. Grok also paints an
  explicit `rgb(20,20,20)` background, so the result conflicts with a light
  terminal palette and scrolling host history exposes the boundary between
  the current dark frame and older light buffer rows.

Normal-buffer output was separately tested. xterm already preserves a pinned
viewport while additional output arrives and preserves its distance from the
bottom across resize. No second viewport owner or symptom-level fit/reparent
patch was added.

## Delivered behavior

- Physical mouse-wheel and trackpad distance is resolved into terminal rows.
  Fractional trackpad and accelerated-wheel distance is carried instead of
  discarded, with one terminal-page cap per browser event.
- Fullscreen TUI wheel input is replayed as line-mode wheel events in a
  microtask. xterm remains responsible for mouse protocol, coordinates, and
  PTY input encoding.
- The handler is active for wheel-capable mouse tracking (`vt200`, `drag`, or
  `any`) and for the alternate-buffer fallback used by raw TUIs without mouse
  tracking. Normal-buffer scrolling remains native xterm behavior.
- `Shift+wheel` is an explicit host-scrollback escape hatch while a TUI owns
  wheel input.
- Sampled structured Renderer diagnostics record Session, buffer type,
  mouse-tracking mode, report count, and `viewportY/baseY`; terminal content is
  never logged.
- Every default PTY receives `TERM=xterm-256color`, `COLORTERM=truecolor`, and
  `TERM_PROGRAM=WayTerminal`. Explicit per-Run overrides remain authoritative,
  and the selected non-sensitive values are present in `pty.start.succeeded`
  diagnostics.
- ~~Every generic Shell Run also defaults `GROK_SCREEN_MODE=minimal`.~~
  **Withdrawn 2026-07-28 — the measurements below stand, the default does
  not.** It used Grok's scrollback-native renderer, which prints finalized
  blocks into xterm history and inherits the terminal foreground/background
  instead of painting a fullscreen black canvas. Two reasons it was removed:
  a process-local default silently overrides whatever the user configured for
  Grok, and its palette motivation disappeared when the light shell was
  withdrawn — Grok's `rgb(20,20,20)` frame now sits on a `#2e2e2e` shell
  rather than `#fbfbf8`. WayTerminal now declares emulator capabilities only.
  See `docs/implementation/theme-withdrawal-validation.md`.

This does not manufacture semantic history that a TUI erased in place and
never placed in xterm scrollback. Cross-Renderer terminal snapshots or a
structured Agent transcript remain separate future work.

The dark Codex composer strip shown in the light WayTerminal theme has a
different cause. Codex itself emits `ESC[48;2;41;41;41m` for that local input
surface. `COLORFGBG=0;15` does not change it; only `NO_COLOR` removes all Codex
color styling. WayTerminal deliberately does not rewrite application-owned
truecolor ANSI sequences, because doing so would corrupt contrast and syntax
colors. This is not the same failure as Grok's fullscreen canvas.

> Superseded in part by "Codex second pass" below. The conclusion that the
> styling is application-owned holds. What was not known then: Codex *asks*
> WayTerminal for the terminal colours and then ignores the answer, and there
> is no Codex-side equivalent of `GROK_SCREEN_MODE` to recover from it.

## Real Grok/Codex PTY diagnosis

The installed binaries were launched through node-pty at 120x40 with the same
terminal capability environment as WayTerminal. Initial output was inspected
only for control sequences; prompt/response content was not logged.

| Probe | Alternate enter | Mouse enable | Explicit background | Result |
|---|---:|---:|---|---|
| `grok` | 0 | 0 | `48;2;20;20;20` | fullscreen redraw in normal buffer |
| `grok` + `COLORFGBG=0;15` | 0 | 0 | `48;2;20;20;20` | light hint does not change Grok theme |
| `grok --minimal` | 0 | 0 | none | terminal-native palette and history |
| `grok` + `GROK_SCREEN_MODE=minimal` | 0 | 0 | none | same compatibility outcome without config writes |
| `codex` | 0 | 0 | `48;2;41;41;41` | application-owned composer styling |
| `codex` (light/dark/no OSC 11 reply) | 0 | 0 | `48;2;41;41;41` | identical bytes: Codex ignores the reported colour |
| `codex --no-alt-screen` | 0 | 0 | `48;2;41;41;41` | flag is a no-op on ConPTY; still zero scrollback |

`GROK_SCREEN_MODE=fullscreen` restored the explicit dark background, and an
invalid mode returned to the same fullscreen behavior. This makes the
environment value observable and regression-testable rather than relying on a
CSS guess. Existing PTYs retain the environment they started with; validation
of the new behavior requires starting a new Run.

## Codex second pass (2026-07-27)

Reported symptoms: the Codex composer and banner are illegible in the light
WayTerminal theme, and a large Codex conversation cannot be scrolled back.

Method: `codex.exe` v0.145.0 was driven through node-pty/ConPTY with
WayTerminal's terminal capability environment, and the captured byte stream was
replayed through `@xterm/headless@6.0.0` — the same parser core as the shipped
`@xterm/xterm@6.0.0`. Only control sequences and the rendered grid were
inspected; prompt and response content was never logged. An earlier
hand-written VT model reported ~519 scrollback lines for the same capture and
was wrong; the xterm core is the authority used below.

### Styling: Codex queries the terminal colour and ignores the reply

Codex emits `OSC 10;?` and `OSC 11;?` roughly 278–627 ms after start. Three
runs — replying with a light background, replying with a dark background, and
never replying — produced a byte-identical palette: background
`48;2;41;41;41`, foregrounds including `187;187;187` and `144;144;144`. Those
mid-greys are what disappear against the light theme's `#fbfbf8`.

xterm.js 6.0 does implement the OSC 10/11 query and report path, so this is not
a missing WayTerminal capability. A binary scan of `codex.exe` found
`tui.resume_cwd`, `tui.keymap`, and `tui.log` but **no `tui.theme`** and no
`CODEX_*` colour variable: v0.145.0 is dark-only and unconfigurable.

Because nothing WayTerminal reports can change Codex's palette, the Session now
owns the pane palette instead — see "Delivered behavior (second pass)".

### Scrollback: Codex emits no scrollback at all

| Capture | rows | `buffer.normal.baseY` |
|---|---:|---:|
| 12 interactive slash commands | 20 | 0 |
| same, with `--no-alt-screen` | 20 | 0 |
| `/help` + `/status` | 30 | 0 |

`buffer.length === rows` in every interactive capture. Codex never enters the
alternate screen (`ESC[?1049h` count 0), emits exactly one `ESC[2J` at startup,
uses no DECSTBM scroll region, and repaints in place via absolute CUP. The
documented `--no-alt-screen` flag ("preserving terminal scrollback history") is
a no-op on Windows/ConPTY — verified, not assumed.

Codex also never enables mouse tracking (`?1000/1002/1003/1006` all absent); it
enables only `?1004h` (focus) and `?2004h` (bracketed paste). So both paths are
dead: xterm has no history to scroll, and the wheel never reaches Codex.
WayTerminal's TUI wheel handler is correctly inert here — `usesTuiWheelInput()`
is false, and it hands the event back to native xterm scrolling.

Codex's own history navigation does work through WayTerminal. Driving the keys
and replaying the frames confirmed:

- `Ctrl+T` opens the TRANSCRIPT pager (`↑/↓ scroll · pgup/pgdn page ·
  home/end jump · q quit`);
- `PageUp` inside the pager reaches 0% and the first banner;
- `Shift+Up` / `Shift+Down` scroll the chat view.

`handleTerminalKeyEvent` in `App.vue` intercepts only `Ctrl/Cmd+V`,
`Shift+Insert`, and `Ctrl/Cmd+C` with a selection, so those keys pass straight
through.

WayTerminal cannot manufacture history Codex never emitted. What it can stop
doing is advertising a gesture that provably does nothing.

## Delivered behavior (second pass)

- A Session owns a persisted **pane palette** (`follow-app`, `dark`, `light`;
  schema v5, `sessions.terminal_appearance`, defaulted to `follow-app` with a
  `CHECK` constraint). It is presentation-only, so unlike the shell profile it
  applies to a live xterm and never requires stopping a Run. Pinning a Codex
  Session to `dark` removes the illegible-grey and dark-composer-strip
  symptoms without WayTerminal rewriting application-owned ANSI.
- The status bar no longer claims `Shift+wheel history` unconditionally. It
  reads `Shift+wheel scrollback` only when the focused pane's xterm actually
  holds scrollback, and otherwise reads `app owns history` with a tooltip
  naming Codex's `Ctrl+T` / `Shift+Up` / `Shift+Down`. Availability is tracked
  from `Terminal.onLineFeed` on the `baseY > 0` edge, which flips at most once
  per pane.

Wheel-to-key translation was considered and rejected: in Codex's chat view a
bare `Up` recalls prompt history, which would clobber a Prompt Draft.

## Evidence

Commands:

```text
pnpm exec vitest run --config vitest.config.ts apps/desktop/tests/terminal-tui-wheel.test.ts apps/desktop/tests/pty-environment.test.ts
pnpm test
pnpm lint
pnpm typecheck
pnpm build
node apps/desktop/scripts/validate-wp45-electron.mjs
```

Results:

- focused wheel/environment contracts: 12/12
- complete automated suite (first pass): 253/253, 38 files
- complete automated suite (after the Codex second pass): 260/260, 39 files
- lint: pass
- typecheck: pass
- Electron Vite production build: pass
- source Electron matrix: 19/19 for the wheel/input-routing pass; **not** rerun
  for the Codex second pass, which is covered by unit contracts only

Source Electron report:

```text
C:\Users\11918\AppData\Local\Temp\wayterminal-wp45-validation-20260727094726\report.json
```

A repeat attempt after the final rebuild reached the native active-Run close
confirmation during the validation harness's restart phase and timed out. It
did not produce a pass and is not counted above. The exact validation process
tree was identified and terminated; its retained diagnostics are under:

```text
C:\Users\11918\AppData\Local\Temp\wayterminal-wp45-validation-20260727095212
```

The timeout occurred after the harness left an automatically started Run live
before `Browser.close`; it did not expose a wheel, PTY environment, build, or
test failure. The earlier complete 19-check report remains the source Electron
evidence for the wheel/input-routing pass. After adding the process-local Grok
minimal-mode environment, the focused contracts, complete automated suite,
lint, typecheck, and production build were rerun and passed; the source
Electron matrix was not rerun for that final environment-only change.

The packaged `win-unpacked` and installed Preview matrices were not rerun for
this follow-up pass, so this record makes no packaged-artifact claim.

## Regression contracts

`apps/desktop/tests/terminal-tui-wheel.test.ts` covers:

- one small physical notch producing one immediate line-mode report;
- fractional trackpad accumulation and direction changes;
- accelerated mouse-wheel distance carry and pathological burst capping;
- mouse-reporting normal-buffer TUI input;
- raw alternate-screen TUI input without mouse tracking;
- `Shift+wheel` host-history ownership and native normal-buffer ownership when
  mouse tracking is off;
- normal-buffer pin preservation during output and resize.

`apps/desktop/tests/pty-environment.test.ts` covers:

- replacement of stale inherited terminal capability values;
- process-local Grok scrollback-native default;
- explicit per-Run override precedence.

`apps/desktop/tests/session-pane-registry.test.ts` covers, for delivered pane
geometry:

- a fit reporting the resize that must reach Main, and recording it only once;
- a fit without a Run never leaving geometry recorded as delivered;
- a fit landing while the pane is `starting` not masking the reconciliation
  after `markRunning`;
- `forgetDeliveredDimensions` re-arming delivery after a failed resize.

`apps/desktop/tests/terminal-appearance.test.ts` covers:

- `follow-app` tracking the app theme and explicit palettes overriding it;
- `follow-app` as the default, so migrated Sessions keep prior behaviour;
- rejection of a palette the pane registry cannot render;
- the update result never carrying `ACTIVE_RUN_EXISTS` — restyling a pane
  cannot require stopping a Run;
- the status bar no longer hardcoding `Shift+wheel history`.

`apps/desktop/tests/database.test.ts` additionally covers migration 5:
`terminal_appearance` backfilling existing Sessions to `follow-app`, accepting
`dark`, and rejecting an unknown palette at the database boundary.

## Codex third pass (2026-07-28) — delivered pane geometry

User report: with Codex, asking a second question showed the tail of the first
answer stitched onto the head of the second, with the middle missing and the
user's own prompt sometimes invisible. Opening and closing the Prompt Composer
"refreshed" the terminal and restored a correct screen.

### Measured, against the real `codex.exe` v0.145.0

Method as in the second pass: node-pty/ConPTY capture with WayTerminal's
capability environment, replayed through `@xterm/headless@6.0.0` with the
resizes applied at the same points in the stream. Grids and sequence counts
only.

| Phase | bytes | `ED2J` | `CUP` | `EL` | `baseY` |
|---|---|---|---|---|---|
| startup | 26733 | 1 | — | — | 1 |
| interactive typing | 415–5010 | **0** | 736 | 850 | 1 |
| PTY rows 30 → 22 | 3410 | **1** | 47 | 112 | 1 |
| PTY rows 22 → 30 | 4360 | **1** | 18 | 102 | 1 |

Two facts follow, and they are the whole diagnosis:

1. **Codex repaints differentially.** In normal operation it emits zero
   erase-display and paints with absolute CUP plus erase-in-line, touching only
   the rows its own shadow buffer believes changed. Anything in the xterm grid
   that Codex does not know about is never rewritten and persists forever.
2. **Codex fully clears and repaints on every resize.** Each PTY row change
   produced exactly one `ESC[2J` followed by a complete frame. This is why the
   Prompt Composer toggle "refreshes" the pane: it changes the row count, which
   forces the full repaint that erases accumulated divergence.

`baseY` stayed at 1 throughout, confirming the second pass: Codex still emits
no meaningful Host Scrollback, and this pass changes nothing about that.

### Root cause

`focusSelectedPane()` in `App.vue` called `paneRegistry.fit()` — which resizes
the xterm grid immediately — and then wrote the result into `pane.lastDimensions`
**without ever delivering the resize to Main**. `fitAndResize()` dedupes on
exactly that field, so once it was poisoned every later fit skipped the IPC and
the PTY kept its old geometry indefinitely. `focusSelectedPane()` runs from
`confirmSelectedPaneReadable()`, i.e. on window focus, visibility change and
Session switch, so a pane that was unmeasurable during the previous fit (hidden
Session, minimized window) reliably ended up with an xterm grid the PTY had
never been told about.

A differentially repainting TUI then draws a frame sized for the PTY's rows into
a grid of a different height. Stale rows survive below the frame, and Codex's
own in-viewport scrolling stops reaching the bottom of the grid, so lines are
overwritten in place instead of moving — the observed splice. Any later size
change produces a dimension string that no longer matches the poisoned record,
the resize is finally delivered, and Codex's resize-triggered `ESC[2J` repaint
makes the pane correct again.

`fitAndResize()` carried a second instance of the same class: it advanced
`lastDimensions` before checking whether the pane had a Run, so a refit landing
while `session.start` was in flight left the same permanent divergence.

The chain from the defect to the reported splice is inference, not measurement:
reproducing the user's exact screen needs a multi-turn conversation and real
model calls. The defect itself, and both facts above, are measured.

### Delivered behaviour

`SessionPaneRegistry.fitForDelivery()` now owns the rule that `lastDimensions`
means "the geometry Main was told about for the current Run". It fits, and then
either reports a resize that must be delivered, or clears the record when there
is no Run to deliver to. `forgetDeliveredDimensions()` re-arms delivery when a
resize fails to reach Main. `focusSelectedPane()` goes through `fitAndResize()`,
and `startSession()` reconciles once the Run is live.

### Evidence

```text
pnpm lint            pass
pnpm typecheck       pass
pnpm test            274/274, 39 files
pnpm build           pass
```

All three matrices were rerun once memory recovered to 7.26 GB of 15.80 GB:

| Matrix | Result |
|---|---|
| source Electron | 19/19 |
| packaged `win-unpacked` | 19/19 |
| installed Preview | 19/19, plus 3/3 install/uninstall outer checks |

A fourth false positive occurred on the way there, recorded because it looked
exactly like a regression in the code this pass touches. The first packaged run
timed out at check 15 waiting for a rendered Active Pane. It was **not** a
regression: the report showed 14 checks passed, Main logged no error-level
event and shut down cleanly, and neither log contained a Renderer invariant or
an uncaught exception - a bare 20 s timeout. The failure point also wandered
again (checks 13, 16 and now 15 across four occurrences), which is the
signature this document already records. The rerun passed check 15.

The suspicion was still worth acting on. `focusSelectedPane()` had been changed
to call `fitAndResize()`, widening it from fitting one pane to fitting every
pane in the Workspace, and it is called from `confirmSelectedPaneReadable()`
**outside** that function's try block - anything it threw would skip
`layout.setActive` and time out at precisely that check. It was narrowed to a
new `deliverPaneGeometry(sessionId)` helper that both `fitAndResize()` and
`focusSelectedPane()` use, restoring the original single-pane blast radius
while keeping the delivery guarantee.

## Codex fourth pass (2026-07-29) — symptom persists; root cause is upstream

User report: the Preview built from `4b28376` (i.e. containing the delivered
pane geometry fix) was used intensively for several hours across Claude Code,
Grok Build, and Codex. Grok Build and Claude Code render correctly. The Codex
splice — tail of the first answer stitched onto the head of the second, middle
rows missing, Prompt Composer toggle restoring a correct screen — **still
reproduces**. Delivered geometry is therefore validated as not the (whole)
cause, and the investigation was reopened once, by explicit user request, to
look for remaining options.

### Conclusion: two upstream Codex defects, neither fixable at the emulator

The remaining symptom is fully explained by two known upstream issues whose
mechanisms are specific to Codex's inline-viewport renderer — which is exactly
why Grok Build and Claude Code are unaffected:

1. **[openai/codex#27644](https://github.com/openai/codex/issues/27644)** —
   Codex pushes finished transcript rows into host scrollback with a DECSTBM
   region scroll (`ESC[1;{B}r ESC[{k}S ESC[r`). iTerm2 and kitty append
   region-scrolled rows to scrollback; **xterm.js appends only for full-screen
   scrolls and deletes region-scrolled rows outright**, so every Codex history
   insert permanently deletes rows in every xterm.js host (VS Code's terminal
   reproduces it too). Codex never repaints those rows, so the gaps persist.
2. **[openai/codex#30745](https://github.com/openai/codex/issues/30745)** —
   app-internal inline viewport height changes (stream finalization, slash
   commands) drop already-finalized rows from the terminal document until a
   real terminal resize forces Codex's transcript-backed reflow. Reproduces
   even in Windows Terminal, i.e. independent of emulator scrollback policy.

Both are repaired by a real resize because Codex keeps the complete transcript
and reflows it from source on resize. The Prompt Composer toggle repairs the
screen precisely because it changes the row count. Related records:
[xtermjs/xterm.js#5745](https://github.com/xtermjs/xterm.js/issues/5745)
(scrollback never grows for Codex on Windows xterm.js hosts — the baseY 0–1
measurements in the second pass above are this), and
[nano-props/goblin#188](https://github.com/nano-props/goblin/issues/188)
(the same diagnosis with a Codex-free minimal repro).

### Measured on this machine (2026-07-29), codex.exe v0.145.0

0.145.0 (2026-07-21) is the latest release; both issues are open.

- **No configuration escape exists.** `codex --help` advertises
  `--no-alt-screen` ("runs the TUI in inline mode"), and the binary contains a
  `tui.alternate_screen` config key, but driving the real binary through
  node-pty/ConPTY at 120x30 with WayTerminal's capability environment showed
  **zero `ESC[?1049h` in every variant**: default,
  `-c tui.alternate_screen="always"`, `-c tui.alternate_screen="auto"`, and
  `--no-alt-screen`. `-c tui.alternate_screen=true` is rejected at startup
  (invalid value). The inline viewport is mandatory on Windows/ConPTY, so the
  entire lost-rows class cannot be sidestepped by configuration. (Probes log
  sequence counts only, never content.)
- **The emulator-side deletion reproduces against the exact parser core
  WayTerminal ships** (`@xterm/headless@6.0.0`, same core as
  `@xterm/xterm@6.0.0`). Printing 100 numbered rows followed by one region
  scroll (`ESC[1;10r ESC[5S ESC[r`) left `baseY` at 81 with only 95 of the 100
  rows retained: the 5 region-scrolled rows were deleted, confirming #27644's
  mechanism with no Codex involvement.
- Binary scan of v0.145.0 additionally shows a
  `terminal_resize_reflow_max_rows` config key alongside `alternate_screen`,
  consistent with the resize-reflow repair path being a first-class Codex
  mechanism.

### Options assessment

- **Manual pane repaint (viable).** Promote the accidental Composer-toggle
  repair into a deliberate action: bounce the Run's PTY size (rows±1 and back)
  without touching the xterm grid or layout, forcing Codex's transcript reflow
  on demand. It repairs both upstream defects, parses no output, rewrites no
  stream, reuses the existing resize IPC, and remains useful as a generic TUI
  repaint escape hatch after WP8.
- **Byte-stream rewriting (rejected).** Goblin's downstream mitigation —
  rewriting Codex's history-insert region scrolls into full-screen scrolls at
  the PTY→xterm boundary — prevents only #27644's scrollback gaps, not
  #30745's visible splice. It also needs reliable Codex detection, which V1
  cannot provide for a generic shell Session, and it conflicts with this
  project's standing refusal to rewrite application-owned ANSI. WP8's Codex
  Adapter deletes whichever part survives.
- **Wait for upstream / WP8 (the actual fix).** Both issues are tracked
  upstream; WP8 replaces the visible transcript with a structured one.

### Delivered behavior (fourth pass)

- The status bar gains a user-triggered **Repaint** action (enabled only for a
  running Run). `PaneRepaintController` bounces the Run's PTY geometry one row
  down and back (`PANE_REPAINT_RESTORE_DELAY_MS` apart) without touching the
  xterm grid, the layout, or `lastDimensions`, forcing the foreground
  application — verified: Codex reflows its transcript from source on every
  real resize — to repair its own display on demand. It is the deliberate form
  of the Prompt Composer toggle's accidental repair and covers both upstream
  defects above.
- A failed bounce leg re-arms geometry delivery
  (`forgetDeliveredDimensions` + one `deliverPaneGeometry`), because the PTY
  may then hold a size `lastDimensions` claims was never delivered — the same
  invariant the third pass established. Panes under three rows are refused;
  a second click mid-bounce is a no-op.
- It parses no output, rewrites no stream, and never fires on a timer or
  heuristic: it is an explicit user request, so it stays compatible with the
  rule that Agent state may only come from structured Adapter events.

### Evidence (fourth pass)

```text
pnpm lint            pass
pnpm typecheck       pass
pnpm test            282/282, 40 files (8 new pane-repaint contracts)
pnpm build           pass
pnpm validate:wp45:electron   19/19
```

Regression contracts: `apps/desktop/tests/pane-repaint.test.ts` covers the
bounce plan and its three-row floor, reduced-then-restored ordering with the
exact delivered geometry, in-flight dedupe, per-Session independence, and
geometry re-arming after either leg fails.

### User acceptance (2026-07-29)

Verified by the user in a fully restarted `pnpm dev` instance at `d295db8`
(the valid-test form the handoff required, not a hot-reloading instance): a
real multi-turn Codex conversation that previously spliced no longer does, the
status bar reads `Shift+wheel scrollback` with host scrollback present, and
the Repaint action is available in the status bar. The decision rule in
`docs/implementation/pane-geometry-handoff.md` resolves to **symptom gone**:
merge, push, and move to WP6.

Per the decision rule recorded in
`docs/implementation/pane-geometry-handoff.md`, terminal-layer investigation
stops here; the observation and the Repaint mitigation above are the record it
requires.
