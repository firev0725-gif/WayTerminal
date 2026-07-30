# Fullscreen Glass Shell Prototype Handoff

Date: 2026-07-29

Branch: `prototype/fullscreen-glass-shell`

## Goal and scope

This branch implements the user-selected pearl-white, translucent fullscreen
shell as a runnable Electron/Vue prototype. It changes presentation and the
validation harness only. Workspace, Session, Run, PTY, Split, Prompt, unread,
reload, and shutdown ownership remain unchanged.

The branch is intentionally experimental. It does not supersede the dark-shell
decision on `main` until the user accepts the prototype and the full merge gate
is rerun.

## Visual truth and evidence

- Selected source image:
  `docs/design/2026-07-29-fullscreen-glass-shell-reference.png`
- Final browser-rendered Electron capture:
  `docs/implementation/fullscreen-glass-shell-implementation-pass6.png`
- Final inspected side-by-side comparison (source left, implementation right):
  `docs/implementation/fullscreen-glass-shell-comparison-pass5.jpg`
- Final inspected focused center comparison:
  `docs/implementation/fullscreen-glass-shell-focus-center-pass5.jpg`
- Design QA: `design-qa.md`

Pass 5 and pass 6 have the same 1704 x 923 desktop appearance. Pass 6 adds the
1120 px and 800 px responsive assertions; the only intervening CSS change hides
the encoding label at those smaller breakpoints.

Earlier pass screenshots and comparisons are kept for traceability. No design
variant or generated image was deleted.

## Implemented changes

- Restored a deterministic light-only application shell on this branch:
  `AVAILABLE_THEMES = ['light']`, light boot stamp, light Electron title-bar
  overlay, and a pearl-white xterm base.
- Kept Session terminal palette compatibility independent from shell shipping:
  `follow-app`, `light`, and `dark` remain selectable. This does not rewrite
  application-owned ANSI.
- Rebuilt the desktop composition around:
  - a centered floating Workspace capsule that bridges native chrome and canvas;
  - translucent rounded Session and Files sidebars;
  - a borderless terminal base surface;
  - a floating bottom command dock;
  - responsive collapse at 1120 px (Files) and 800 px (both sidebars);
  - Phosphor icons only; no text glyph, emoji, custom SVG, or CSS icon substitutes.
- Preserved real controls for Workspace creation/rename, Session creation and
  selection, sidebar toggles, pane palette, Prompt Composer, Repaint, Split H/V,
  Start/Stop, and file-tree scaffolding. The disabled Settings gear is the only
  intentionally visual-only control.
- Increased terminal font size from 14 to 15 for parity with the selected
  reference.
- Extended the real Electron matrix with deterministic 1704 x 923 screenshot
  capture and responsive layout assertions.
- Replaced the CWD probe's width-sensitive full-path Base64 output with the first
  32 hexadecimal characters of SHA-256. This still verifies the exact path while
  remaining stable in narrow split panes.
- Fixed a pane-geometry desync exposed by the dark Codex pane (2026-07-30):
  the per-cell inset moved from `.terminal-host` to `.layout-pane`. xterm's
  FitAddon measures the direct parent's computed border-box width and subtracts
  only the scrollbar, so padding on the parent inflated the grid past the real
  content box (screen 773 px vs element 746 px at verification) and Codex's
  full-width composer band visibly overflowed the terminal card. After the
  move, screen 729 px fits the 746 px element with the normal scrollbar
  reserve; the visual inset is unchanged. The same latent inflation (13 px)
  existed on `main`, invisible only because the dark shell is flush with the
  dark pane.
- Fixed the xterm scroll gutter painting black (2026-07-30): xterm's bundled
  CSS hardcodes `.xterm-viewport { background: #000 }` and theme updates never
  reach it (v6 themes only the `.xterm-scrollable-element` inside). The
  viewport is a few pixels taller than the grid, so that slack showed as a
  black strip below the terminal — it masqueraded as a horizontal scrollbar.
  `SessionPaneRegistry.#applyPalette` now also syncs the viewport element to
  the pane palette background, at open and on every hot palette switch, and
  the Electron matrix theme-coherence check asserts the gutter matches.
- Measured why Codex composer input is invisible on a light pane (2026-07-30):
  typed composer glyphs are emitted with **no foreground SGR** — they inherit
  the terminal default — while the composer band is the hardcoded
  `48;2;41;41;41`. Light pane: dark default foreground on the dark band =
  invisible. Dark pane: light default foreground on the band = legible. This
  is Codex's hardcoding, not a WayTerminal defect; the dark pane pin remains
  the supported mitigation.

## Known product constraint

Codex v0.145.0 paints part of its own composer with hardcoded dark RGB values
even when xterm reports a light background. The final real-Codex screenshot
therefore contains a dark horizontal composer band that the generated reference
does not show.

Re-measured 2026-07-30 against v0.146.0 (this machine, node-pty/ConPTY probe,
NO_COLOR stripped from the harness environment): the composer background is
still `48;2;41;41;41` and v0.146.0 no longer even emits OSC 10/11 queries
(v0.145.0 queried but ignored the reply), so there is no reply channel to
adapt to. The only colour-related config remains `tui.theme`, which the
official config reference defines as a syntax-highlighting theme override —
it does not touch the composer. Upstream issue openai/codex#2020 (light
background support) is still open. As a side observation, running Codex with
`NO_COLOR=1` drops the dark band entirely but renders the whole TUI
monochrome; that is a user-side trade-off, not something WayTerminal may set
(PTY environment declares emulator capabilities only).

Do not “fix” this by parsing PTY output, rewriting ANSI, setting `NO_COLOR`, or
inferring a palette from Agent type. Those violate the established terminal
contract. The supported mitigation is the visible per-Session palette picker:
the user may pin that terminal pane to Dark while the application shell remains
white.

## Validation completed

Re-verified 2026-07-30 after the pane-geometry fix, and again after the
viewport-gutter fix: focused theme and terminal-appearance tests 21/21,
`pnpm lint`, `pnpm typecheck`, `pnpm build`, and the source Electron matrix
21/21 including screenshot capture and the 1120 px / 800 px responsive
assertions. Reports:
`C:\Users\11918\AppData\Local\Temp\wayterminal-wp45-validation-20260730021011\report.json`,
`C:\Users\11918\AppData\Local\Temp\wayterminal-wp45-validation-20260730024129\report.json`.
Screenshots after the fixes:
`C:\Users\11918\AppData\Local\Temp\glass-shell-after-geometry-fix.png`,
`C:\Users\11918\AppData\Local\Temp\glass-shell-after-viewport-fix.png`.
The earlier validation rounds below remain the baseline for the rest of the
branch.

- Focused theme and terminal-appearance tests: 21/21 passed.
- `pnpm typecheck`: passed before the final CSS/validation-only refinements.
- `pnpm lint`: passed after the final refinements.
- `pnpm build`: passed after the final CSS refinements.
- Final isolated source Electron matrix: 21/21 passed, including:
  - PTY input/output and exact CWD;
  - Workspace create/rename/switch;
  - Session auto-start/restart/stop;
  - Split layouts and live Run preservation;
  - Renderer reload reattachment;
  - unread state;
  - Prompt delivery, drafts, and history;
  - light-shell boot/reload clamping;
  - 1704 x 923 screenshot capture;
  - 1120 px and 800 px responsive collapse;
  - restart hydration and unavailable-root fail-fast behavior.

Final report from this machine:

`C:\Users\11918\AppData\Local\Temp\wayterminal-glass-shell-validation-20260729134039\report.json`

Not run in this handoff due to the user's remaining usage budget:

- full `pnpm test` suite;
- packaged `win-unpacked` and installed Preview matrices;
- NSIS install/uninstall acceptance.

These remain required before merging this experiment into `main` or publishing a
Preview.

## Resume on another machine

1. Fetch and check out `prototype/fullscreen-glass-shell`.
2. Run `pnpm install` if dependencies are not already present (the dependency
   graph and lockfile were not changed).
3. Read this file and `design-qa.md` first.
4. Run `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pnpm build`.
5. Run the source Electron matrix with an absolute screenshot path, following the
   pattern in `apps/desktop/scripts/validate-wp45-electron.mjs`.
6. Decide whether the accepted product direction is:
   - this light-only shell;
   - light shell plus an explicitly dark Codex pane;
   - or restoration of both application themes.
7. If accepted for production, update the theme-withdrawal decision/evidence and
   packaged matrices. Do not rewrite the immutable WP1-WP4.5 validation records.

## Files with substantive source changes

- `apps/desktop/src-renderer/styles.css`
- `apps/desktop/src-renderer/App.vue`
- `apps/desktop/src-renderer/composables/app-theme.ts`
- `apps/desktop/src-renderer/composables/session-pane-registry.ts`
- `apps/desktop/src-renderer/index.html`
- `apps/desktop/src-main/window/create-main-window.ts`
- `apps/desktop/tests/app-theme.test.ts`
- `apps/desktop/tests/terminal-appearance.test.ts`
- `apps/desktop/scripts/validate-wp45-electron.mjs`

