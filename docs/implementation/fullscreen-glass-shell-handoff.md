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
contract. The visible per-Session palette picker remains supported: the user may
pin that terminal pane to Dark while the application shell remains white.

## Pane legibility floor (accepted presentation concession, 2026-07-30)

The palette pin cannot repair a colour pair the Agent only half-specifies, and
the pin is manual, per Session, and easy to lose — a pin written straight into
the Profile database while the app is running is overwritten by the running
Renderer, which is how this defect resurfaced after the 2026-07-30 measurement.
Panes therefore now carry an emulator-side contrast floor:
`TERMINAL_MINIMUM_CONTRAST_RATIO = 4.5` (WCAG AA), passed to every
`new Terminal()` in `session-pane-registry.ts`.

Why this stays inside the terminal contract:

- xterm resolves it per cell at render time (`ensureContrastRatio` over the
  cell's own resolved background, truecolor included). WayTerminal inspects
  nothing, parses nothing, and rewrites no PTY bytes.
- The buffer keeps exactly the attributes the application wrote. Selection,
  copy, and any future scrape see the original colours.
- It is keyed on rendered contrast, never on Agent type, process name, or
  output content, so it cannot become a disguised Agent-inference channel.
- It only acts on pairs that already fail the floor. Measured: the light
  palette's `#252b30` default sits at **1.02:1** against Codex's hardcoded
  `#292929` band — invisible, not merely poor — while ordinary pane text
  (`#252b30` on `#f7f8f9`) is 13.5:1 and is left untouched.

The concession, stated plainly: a rendered foreground may differ from the one
the application requested. This is a deliberate deviation from byte-faithful
presentation, bounded to cells that would otherwise be unreadable. The
trade-off was accepted because an unreadable cell conveys nothing anyway, so
fidelity there is worth less than legibility. A known side effect: colours that
were already borderline get nudged too — the light palette's `brightBlack`
(`#7f827d`, 3.7:1 on `#f7f8f9`) renders slightly darker than requested. If a
future case needs the original colours preserved exactly, lower the floor to
3.0 rather than removing it; below that the composer band stops being legible.

This does not supersede the dark pin, and both were kept: the dark palette never
had the defect (`#dcdcdc` on `#292929` is 10.6:1), so pinning Dark remains a
legitimate user choice rather than a workaround the floor makes redundant.

Coverage: `apps/desktop/tests/terminal-appearance.test.ts` holds the floor at
AA or better and records the measured defect; the real Electron matrix drives a
`48;2;41;41;41` band with no foreground SGR through the real PTY and asserts the
*rendered* foreground clears the floor, reading the floor value out of the
renderer source so the matrix cannot assert a number production no longer uses.
Measured end to end: `rgb(141, 145, 147)` on `rgb(41, 41, 41)` = **4.58:1**.

Visual evidence with real Codex v0.146.0 on a light pane:
`fullscreen-glass-shell-contrast-floor.png`. The composer placeholder
(`Improve documentation in @filename`) is legible inside the dark band; before
the floor that band rendered as an empty black strip, which is what the user
originally reported.

### Harness environment trap found while validating this

The matrix now strips `NO_COLOR` from the environment it hands to Electron
(`validationChildEnvironment`). WayTerminal itself is unchanged and still
correct: `createPtyEnvironment` passes the user's environment through and only
overlays `TERM`/`COLORTERM`/`TERM_PROGRAM`, which is the documented contract —
inheriting a user's own `NO_COLOR` is their explicit preference, not a leak.
The problem was the harness: some agent and CI shells export `NO_COLOR=1`, and
PowerShell 7 honours it by switching `$PSStyle.OutputRendering` to PlainText,
stripping SGR from child output before the emulator ever sees it. Inherited into
the matrix, that made a colour probe look alive while measuring nothing — the
marker text still arrived, only the colour was gone. The probe's failure path
now names that signature explicitly (`strippedBeforeEmulator`) instead of
reporting a bare timeout. Verified by running the full matrix from a shell with
`NO_COLOR=1` exported: 22/22.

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

Re-verified 2026-07-30 after the pane legibility floor: full `pnpm test`
**396/396** (this was the first full-suite run on the branch and it surfaced two
failures left by `48cfb93` — that commit added the viewport-gutter sync without
updating `session-pane-registry.test.ts`, whose element fakes had no
`querySelector`; the fakes were completed rather than the production narrowing
weakened), `pnpm lint`, `pnpm typecheck`, `pnpm build`, and the real Electron
matrix **22/22** with screenshot capture and the responsive assertions, run from
a shell exporting `NO_COLOR=1` to prove the matrix no longer depends on the
caller's environment. Report:
`C:\Users\11918\AppData\Local\Temp\wayterminal-wp45-validation-20260730032333\report.json`.

Packaged gates completed 2026-07-30:

- `pnpm validate:preview:package` — **20/20**, including the pane legibility
  floor on the packaged build (4.58:1). Report:
  `%TEMP%\wayterminal-preview-package-validation-20260730034054\report.json`.
- NSIS install/uninstall acceptance — **pass**: silent per-user install, the
  full installed-app matrix (20 checks), and silent uninstall with no project
  directory touched. Reports:
  `%TEMP%\wayterminal-preview-installer-validation-G0Cj6e\report.json` and
  `%TEMP%\wayterminal-preview-installed-validation-20260730040047\report.json`.

The NSIS result above is a clean end-to-end `pnpm validate:preview:installer`
run with no step skipped: `package:win` rebuilt the installer (vite build,
electron-builder, NSIS/7-zip, signing, block map) and the acceptance then drove
that fresh artifact. Started with 9.43 GB free physical and 17.88 GB commit
free, with no `WayTerminal.exe` or `electron` process running.

### Resource requirement, measured

An earlier attempt at this gate built the installer successfully and then failed
with the installed app exiting `3221225794` = `0xC0000142` =
`STATUS_DLL_INIT_FAILED` — process initialisation, before any app code ran. It
was resource exhaustion, not a regression, and the discriminator was that the
*same build* had just passed `validate:preview:package` 20/20, proving the
binaries launch. Sampled afterwards at 2-second intervals across a full
`package:win` (52 samples, baseline 9.42 GB free):

| Phase | Peak draw on free physical | Commit added |
| --- | --- | --- |
| `package:win` (7-zip compression peak, `node` at 900 MB) | **1.78 GB** | 1.59 GB |
| installed-app matrix + uninstall | ≲1 GB | — |

So the gate needs roughly **2–2.5 GB of transient headroom**. The failing run
had 4.69 GB free measured after it died, which puts the compression peak at
about 2.9 GB free — on the ~3 GB threshold where this suite is already known to
produce timing false positives, with a full Electron app still to launch on top.

Recommended before running it: **≥8 GB free physical**, nothing else large
resident, and not as the third packaged run of a session. The gap between the
~2.5 GB mechanical requirement and the 8 GB recommendation is deliberate — the
sampling above measures physical memory and commit only, not desktop heap, and a
previous false positive occurred at 7.26 GB free with a concurrent `pnpm dev`
instance, so accumulated process count is a factor this measurement cannot see.

Operational warning for whoever runs that gate next: it installs to a disposable
TEMP directory, but electron-builder's `allowOnlyOneInstallerInstance.nsh`
tasklist fallback matches running processes **by executable name only**
(`taskkill /IM WayTerminal.exe /FI "USERNAME eq %USERNAME%"`), so it terminates
any `WayTerminal.exe` the user has running — including a separately installed
Preview at another path, taking its live Runs with it. Close running instances
first and warn the user. tasklist CSV lines appearing in the run's stdout are
the tell that this path was taken. A run that dies mid-flight leaves three
per-user artifacts to remove: the TEMP install tree, an HKCU `Uninstall` key
(same GUID as an all-users install but a different hive, so the real
registration is *not* overwritten), and
`%APPDATA%\...\Start Menu\Programs\WayTerminal.lnk` pointing into TEMP.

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
6. ~~Decide the accepted product direction.~~ **Decided 2026-07-30: light shell
   plus an explicitly dark Codex pane.** The user ran the prototype with a
   Session pinned to `Palette: Dark` under the pearl-white shell, confirmed the
   Codex composer reads correctly, and accepted the result as meeting the
   requirement. Stated preference: the white shell. Restoring both application
   themes was raised as acceptable but not required — see the note below.
7. If accepted for production, update the theme-withdrawal decision/evidence and
   packaged matrices. Do not rewrite the immutable WP1-WP4.5 validation records.

## Global theme toggle restored — 2026-07-30

**Implemented.** `AVAILABLE_THEMES = ['light', 'dark']`. The user asked for a
global theme switch after accepting the light shell as their preference, so the
shell is now a user preference rather than a product constraint. Light stays
first in the list, which makes it both the clamp fallback and the default for a
fresh profile, matching Main's `BOOT_THEME`.

This reverses the light-only decision this branch made in `3acf568`, and it
partially reverses `theme-withdrawal-validation.md` in the other direction. The
substantive reason it is now safe: that document withdrew the light shell on
2026-07-28 because Agent TUIs which hardcode dark palettes rendered
**“unreadable greys”** on it. The pane legibility floor added earlier on this
branch fixes that failure mode at the emulator and measures it at 4.58:1 against
Codex's hardcoded band. The other half of the original objection — a hard repaint
seam where the Agent's frame stops — is untouched by the floor and remains a real
cosmetic artefact on a light shell; the per-Session dark pane pin is still the
answer for that, and it is still supported.

Everything needed was already built, which is why this is small:

- `createAppTheme` implements the whole two-theme contract — `canToggleTheme`,
  `toggleTheme`, OS-preference tracking while no explicit choice is stored,
  persistence, native title-bar overlay sync, rollback, and failure/retry.
  `AVAILABLE_THEMES` is the only gate (`app-theme.ts`).
- The toggle button is already written and wired in `App.vue`, with its Phosphor
  sun/moon icons; `v-if="canToggleTheme"` is the only thing hiding it.
- `styles.css` carries a complete `:root[data-theme='dark']` token block (~88
  lines, every surface the glass composition uses). No dark design work.
- `app-theme.test.ts` already exercises both themes in its controller block.
- `terminal_appearance` and the `ui:apply-theme` contract always accepted both.

The work is therefore: flip the availability list; rewrite the `shipped theme
availability` tests and the Electron matrix's light-only coherence check, both of
which currently *assert* the withdrawal (rewrite rather than delete, following
the precedent set for matrix check 7 in `theme-withdrawal-validation.md`); and
re-run the full gate.

One substantive point in favour, beyond preference: `theme-withdrawal-validation.md`
records that the light shell was withdrawn on 2026-07-28 because Agent TUIs that
hardcode dark palettes produced **“unreadable greys”** on a light shell. The pane
legibility floor added on this branch addresses exactly that failure mode and
measures it at 4.58:1. The other half of the original objection — a hard repaint
seam where the Agent's frame stops — is untouched by the floor and would need its
own look.

Unknown worth checking before committing to it: the dark tokens predate the glass
redesign, so translucency, the floating capsule, and shadow tuning may need
touch-ups under the dark palette. Cheapest way to find out is to flip the list
locally and look.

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

## Continuation branch — 2026-07-30

Active work has moved to `feat/ephemeral-session-shell`. That branch preserves
this handoff's glass-shell, theme, xterm geometry, viewport-gutter, and contrast
work, but intentionally changes UI and lifecycle ownership under ADR-0012:

- Workspace controls move into the left Session rail.
- Theme／Session／Files remain at title-bar right.
- Split H／V, Repaint, and Close move into the exact Session's context menu.
- Start／Stop／Restart, Prompt, and the bottom command dock disappear.
- Full application restart preserves Workspaces but deletes all prior Session,
  Run, Layout, Prompt Draft, and Prompt History state, then starts one new
  `Shell 1`.

This document remains the inherited visual and terminal-compatibility record.
For current behavior, validation, remaining gates, and another-computer resume
instructions, use:
`docs/implementation/ephemeral-session-shell-handoff.md`.
