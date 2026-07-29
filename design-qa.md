# Fullscreen pearl-white glass shell design QA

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
