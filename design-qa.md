# Ephemeral Session fullscreen shell design QA

final result: passed

## Comparison target

- Full-layout source visual truth:
  `docs/implementation/ephemeral-shell-layout-reference.png`
- Focused title-bar source visual truth:
  `docs/implementation/ephemeral-shell-titlebar-reference.png`
- Final browser-rendered Electron screenshot after a full application restart:
  `docs/implementation/ephemeral-session-shell-pass1.png`
- Product overrides represented by the final screenshot: Workspace controls move
  into the Session rail; title-bar theme／Session／Files actions align at the
  right; Split H／V, Repaint, and Close move into the exact Session's context
  menu; Start／Stop／Restart, Prompt, and the bottom dock are removed.

The layout reference predates those explicit product overrides. It remains the
visual truth for the pearl-white glass language, three-region composition,
typography, and density; the written overrides and focused title-bar reference
are authoritative for the regions intentionally changed afterward.

## Viewport, density, and state

- Layout source pixels: `1920 x 1020`.
- Focused title-bar source pixels: `644 x 95`.
- Implementation CSS viewport and capture: `1704 x 923` at
  `devicePixelRatio = 1`.
- Full-view normalization: source and implementation were bicubic-scaled to the
  same `340 px` panel width and placed in one comparison input. Their original
  aspect ratios were preserved; no finding was filed from the small source／CSS
  viewport difference.
- Focused normalization: the source title bar and the implementation's
  `700 x 104` top-right crop were scaled to `560 x 83` and inspected together in
  one comparison input. CDP captures Renderer content rather than native Windows
  caption buttons; the implementation reserves `142 px` for those buttons, so
  their absence from the crop is an expected capture boundary rather than drift.
- State: light application theme; Session and Files rails visible; one
  automatically started `Shell 1`; real Codex v0.146.0 landing TUI; no bottom
  command dock or Prompt Composer.

## Findings

No actionable P0, P1, or P2 findings remain.

- Fonts and typography: the Windows system UI stack preserves the compact source
  hierarchy, while xterm uses Cascadia Mono／Consolas. Workspace, section, Session,
  path, select, and Files labels remain legible without overlap or unintended
  wrapping at the inspected desktop state and tested responsive boundaries.
- Spacing and layout rhythm: the title bar is `48 px`, the terminal heading is
  `42 px`, and xterm extends to the bottom edge with no reserved command row.
  Runtime geometry measured the terminal surface at `91.7%` of workspace height.
  Workspace controls form one coherent block in the left glass rail; Session and
  Files cards align to the same fullscreen canvas.
- Colors and visual tokens: pearl white, neutral grey text, restrained borders,
  translucent white surfaces, backdrop blur, and soft elevation remain faithful
  to the accepted shell. Cyan and green are limited to semantic accents. The
  stylesheet adds no decorative gradient.
- Image quality and asset fidelity: the target has no product photography or
  illustration. All visible interface icons use `@phosphor-icons/vue`; no source
  asset was replaced by CSS art, custom SVG, emoji, text glyphs, or a placeholder.
- Copy and content: product labels remain specific and concise (`Workspace`,
  `SESSIONS`, `AGENTS`, `FILES`, `New Workspace`, `New session`, `Shell 1`).
  Dynamic paths, CLI output, process details, and usage values appropriately
  differ from the source capture.
- Affordances and responsive behavior: right-clicking the exact active Session
  exposes enabled Split H, Split V, Repaint, and Close actions inside the
  viewport. At `1120 px`, Files collapses while title-bar toggles remain
  reachable; at `800 px`, both rails collapse and the terminal remains inside
  the viewport. Buttons, selects, menu roles, pressed states, labels, focus paths,
  and keyboard context-menu access remain semantic.

## Interaction and runtime evidence

The isolated real Electron run passed all 13 recorded checks in:
`C:\Users\11918\AppData\Local\Temp\wayterminal-ephemeral-shell-validation-20260730065041\report.json`.

It exercised the Workspace controls, clipboard delivery, hardcoded Agent colour
contrast, responsive rail collapse, exact-Session context menu, one-action close
of an active PTY, structured cleanup logging, and a real full application restart.
The restart discarded two prior Session IDs, created a different `Shell 1`,
mounted a single-pane layout, and started exactly one Run. CDP evaluations
completed without exceptions and no visible error state entered the captured
path.

## Comparison history

### Initial implementation capture — blocked

- [P2] The first capture occurred before the lifecycle restart check and showed
  both `Shell 1` and `Shell 2`, while the requested launch state contains one
  default Session.
  - Fix: the validation harness now performs the full Electron restart, waits for
    one newly identified running `Shell 1`, launches the real Codex state, and
    overwrites the implementation screenshot only then.

### Post-fix capture — passed

- Post-fix evidence:
  `docs/implementation/ephemeral-session-shell-pass1.png`.
- The source and post-fix screenshot show the same one-Session hierarchy. The
  implementation intentionally devotes the former top capsule and bottom dock
  space to the terminal, as required by the later product instructions.
- Focused title-bar comparison confirms theme／Session／Files are grouped at the
  right before the reserved native-caption area.
- No further P0, P1, or P2 difference was identified, so no additional visual
  iteration was necessary.

## Implementation checklist

- [x] Workspace switch/create/rename integrated into the Session rail
- [x] Theme, Session rail, and Files controls aligned at title-bar right
- [x] Split H/V, Repaint, and Close available from exact-Session context menu
- [x] Start/Stop/Restart, Prompt UI, and bottom command dock absent
- [x] One-action active Session cleanup is visible and observable
- [x] Full restart yields one new, automatically running `Shell 1`
- [x] Desktop and responsive geometry verified in real Electron
- [x] No actionable P0/P1/P2 visual findings remain

## Follow-up polish

No P3 visual change is required for this handoff. The Files rail is still an
explicit project-snapshot scaffold; replacing it with a real filesystem provider
belongs to its later work package rather than this layout pass.

---

# Historical fullscreen pearl-white glass shell design QA

final result: passed

## Comparison target

- Source visual truth:
  `docs/design/2026-07-29-fullscreen-glass-shell-reference.png`
- Final browser-rendered Electron screenshot:
  `docs/implementation/fullscreen-glass-shell-implementation-pass6.png`
- Inspected full-view comparison, source left and implementation right:
  `docs/implementation/fullscreen-glass-shell-comparison-pass5.jpg`
- Inspected focused center comparison, source above and implementation below:
  `docs/implementation/fullscreen-glass-shell-focus-center-pass5.jpg`

## Viewport, density, and state

- Source pixels: `1704 x 923`.
- Implementation CSS viewport and capture: `1704 x 923` at
  `devicePixelRatio = 1`.
- No density resampling was used for the source or final implementation capture.
  The side-by-side JPEG scales each full image equally to one half width only for
  a single comparison input.
- State: light-only application shell, Session and Files panels visible, Prompt
  Composer collapsed, one PowerShell Run hosting real Codex v0.145.0, and pane
  palette following the application.
- Pass 5 and pass 6 share the same 1704 px visual state. Pass 6 adds runtime
  assertions at 1120 px and 800 px.

## Findings

No actionable P0, P1, or P2 shell findings remain.

- Fonts and typography: system UI text and Cascadia terminal text preserve the
  reference hierarchy. Terminal font size is 15 px; path truncation remains
  readable and the 1120/800 px heading boundaries do not overlap.
- Spacing and layout rhythm: the floating Workspace capsule, center heading,
  sidebar tops/bottoms, and bottom command dock align with the reference after
  the pass-4/pass-5 geometry correction. The terminal is the base surface rather
  than another card.
- Colors and visual tokens: the shell uses pearl white and neutral greys with
  cyan/green semantic accents, translucent white layers, restrained borders,
  backdrop blur, and soft elevation. There are no decorative gradients.
- Image quality and asset fidelity: the target contains no product imagery.
  Visible interface icons use the existing Phosphor library; no generated asset
  was replaced by CSS art, custom SVG, emoji, or text glyphs.
- Copy and content: labels remain product-native (`SESSIONS`, `AGENTS`, `FILES`,
  `New Workspace`, `Prompt`, `Split H/V`). Dynamic Workspace paths, Session rows,
  Codex usage messages, and process IDs legitimately differ from the generated
  source.
- Interaction and accessibility: real controls retain semantic buttons/selects,
  labels, focus behavior, and visible state. The isolated Electron matrix covers
  Workspace/Session actions, Prompt, Split, reload, and responsive sidebar
  collapse. The disabled Settings icon is explicitly marked as outside prototype
  scope.

## Expected implementation constraint

Real Codex v0.145.0 paints its own composer with hardcoded dark RGB values. That
dark band is visible in the implementation but not in the generated reference.
It is application-owned output, not an actionable shell mismatch: rewriting ANSI,
setting `NO_COLOR`, or inferring a palette from Agent type is prohibited. The
supported mitigation is the existing per-Session Dark palette option.

## Comparison history

- Pass 1 found a P1 capture-state error: clipboard validation text remained in
  the PowerShell input line. The capture path now interrupts and clears pending
  input first.
- Pass 2 removed that corruption, but used controlled terminal text rather than
  the real target application (P2 state mismatch). Pass 3 launched real Codex.
- Pass 3 found P2 geometry drift: the Workspace capsule was too high/small, the
  center content began about 30 px too early, and the bottom dock/sidebar bottoms
  sat about 30-60 px too low.
- Pass 4/5 corrected the capsule size/position, center vertical padding, sidebar
  height, command-dock position, centering offset, and terminal type scale.
- The pass-5 full and focused comparisons show the corrected geometry. Pass 6
  retained it and added passing 1120/800 px runtime boundary assertions.

## Residual test gaps

- Full `pnpm test` and packaged Preview matrices were not rerun before handoff.
  They are merge gates, documented in
  `docs/implementation/fullscreen-glass-shell-handoff.md`.

---

# Historical OTTY-inspired shell design QA

final result: passed

## Comparison target

- Source visual truth:
  - User-provided screenshot:
    `C:\Users\11918\AppData\Local\Temp\codex-clipboard-OmygIM.png`
  - OTTY product page and original screenshot:
    `https://otty.sh/` and
    `https://otty.sh/screenshots/screenshot-1.png`
- Rendered implementation:
  `C:\Users\11918\AppData\Local\Temp\wayterminal-otty-1039x635-pass2.png`
- Full-view side-by-side evidence:
  `C:\Users\11918\AppData\Local\Temp\wayterminal-otty-comparison-pass2.png`
- Content-normalized side-by-side evidence:
  `C:\Users\11918\AppData\Local\Temp\wayterminal-otty-comparison-content-pass2.png`
- Responsive evidence:
  `C:\Users\11918\AppData\Local\Temp\wayterminal-otty-minimum-window.png`

## Viewport and state

- Source pixels: `1039 × 635`.
- Implementation CSS viewport: `1040 × 635`.
- Implementation capture: `1300 × 794` at
  `devicePixelRatio = 1.25`, normalized with high-quality bicubic
  downsampling to `1039 × 635`.
- State: light theme, tabs visible, project snapshot visible, PowerShell
  running, and read-only terminal commands populated.
- The full-view comparison preserves the source screenshot's desktop canvas
  and floating macOS frame. The content comparison crops that outside canvas
  before comparing the application regions.

## Findings

No actionable P0, P1, or P2 findings remain.

- Fonts and typography: the renderer uses the Windows system UI stack and
  Cascadia Code/Cascadia Mono for terminal content. Weight, hierarchy,
  truncation, and line spacing preserve the compact OTTY feel. The exact Apple
  system font is intentionally not copied on the Windows-first target.
- Spacing and layout rhythm: the left and right tracks retain the reference's
  approximate proportions. The central terminal now sits in a warm white,
  rounded work surface with a quiet border and consistent interior spacing.
- Colors and visual tokens: warm off-whites and low-contrast separators carry
  the structure; cyan is limited to the path, green to active state, amber to
  commands and the next adapter, and red to stop/error actions.
- Image quality and asset fidelity: there are no required in-app raster assets.
  The reference's surrounding macOS wallpaper and traffic-light chrome are not
  reproduced inside a Windows application. All interface icons come from
  `@phosphor-icons/vue`; no emoji, text-glyph icons, CSS drawings, or custom SVG
  substitutes are used.
- Copy and content: labels are specific to WayTerminal. The adapter order is
  Grok Build, Codex, OpenCode, then Pi. The project panel says that it is a
  snapshot and that file opening is outside WP1, so visual scaffolding is not
  presented as implemented persistence or filesystem functionality.
- States and accessibility: active, hover, focus, loading, running, stopped,
  retry, empty-search, and reduced-motion behavior are present. Controls have
  labels, pressed state, semantic roles, and keyboard focus indicators.

Focused region review was not split into additional crops because the
content-normalized `982 × 586` comparison keeps the terminal typography,
sidebar controls, icons, file tree, and status bar legible in one view.

## Comparison history

### Pass 1 — blocked

- [P2] The terminal surface was flush with the sidebars instead of reading as
  the rounded central work surface in the user reference.
  - Fix: added a `13px` radius, quiet border, interior margin, clipped overflow,
    and minimal elevation to `.terminal-pane`.
- [P2] xterm exposed a focus outline and, after a resize, a horizontal native
  scrollbar.
  - Fix: removed the xterm outline and forced horizontal viewport overflow
    hidden while preserving the vertical scrollback.
- [P2] At the minimum window width, CSS hid the project panel while its toolbar
  toggle remained visible.
  - Fix: the project toggle now hides at the same responsive breakpoint as the
    panel.

Post-fix evidence:
`C:\Users\11918\AppData\Local\Temp\wayterminal-otty-comparison-pass2.png`.

### Pass 2 — passed

- The rounded terminal surface, sidebars, hierarchy, colors, icon treatment,
  status semantics, and responsive behavior align with the source direction.
- No viewport overflow was present at the `760 × 520` minimum window size.
- Remaining platform differences are intentional: WayTerminal retains native
  Windows window controls instead of drawing macOS traffic lights or shipping a
  decorative desktop wallpaper.

## Interaction and runtime evidence

- Toggled both sidebars off and on; the real xterm resized and the PTY received
  the new dimensions.
- Filtered the file snapshot for `App.vue`; exactly one row remained, then the
  full tree returned after clearing the query.
- Entered and executed real PowerShell commands through xterm:
  `Write-Output`, `git status --short --branch`, and `Get-Location`.
- Verified the minimum window state at `760 × 520`: file panel and corresponding
  toolbar control hidden, tabs retained, terminal usable, and no horizontal
  document overflow.
- During QA, a Vue script hot reload exposed that the previous component could
  leave its PTY alive. The component now stops an active Run before disposal.
  Structured logs verified `pty.stop.started`, `pty.exit.observed`,
  `pty.stop.succeeded`, and a clean replacement Run.
- Final automated gates:
  - `pnpm lint`
  - `pnpm typecheck`
  - `pnpm test` — 6 files, 21 tests
  - `pnpm build`

## Open questions

None for this visual sample. Persistent tabs, a live filesystem provider, file
opening, and Agent Adapter status remain later work packages.

## Implementation checklist

- [x] OTTY-inspired light shell and proportions
- [x] Real PowerShell/xterm behavior preserved
- [x] Working panel toggles and project filtering
- [x] Responsive minimum-window behavior
- [x] Phosphor icon family used consistently
- [x] Visual comparison iterated to no P0/P1/P2 findings
- [x] Lint, typecheck, tests, and production build pass

## Follow-up polish

- [P3] Replace the project snapshot with the real Workspace filesystem provider
  when that work package begins.
- [P3] Replace the single live-tab shell with persistent Session/Run state when
  WP2 introduces the relevant domain and storage layers.
