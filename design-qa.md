# Git Diff Review two-tier header design QA

final result: passed

## Comparison target

- User-selected ImageGen visual truth:
  `docs/design/2026-07-31-git-diff-two-tier-reference.png`
- Final real Electron implementation:
  `docs/implementation/git-diff-two-tier-pass4.png`
- Pixel-normalized implementation:
  `docs/implementation/git-diff-two-tier-pass4-normalized.png`
- Full-view comparison, source left and implementation right:
  `docs/implementation/git-diff-two-tier-comparison-full.png`
- Focused header comparison, source above and implementation below:
  `docs/implementation/git-diff-two-tier-comparison-header.png`

The selected direction is authoritative for the two-tier hierarchy: Close and
file identity occupy the document row; navigation, layout, and Refresh form a
centered review group below it; Stage／Unstage & Next is the only green action
and sits independently at the right of the second row. Existing WayTerminal
tokens, typography, overlay canvas padding, and Phosphor icon system remain the
product source of truth.

## Viewport, density, and state

- Source pixels: `1717 x 916`.
- Implementation CSS viewport: `1374 x 733` at
  `devicePixelRatio = 1.25`.
- Raw implementation pixels: `1718 x 916`; normalization removes the final
  right-edge pixel only, without scaling, to produce `1717 x 916`.
- State: dark shell; inline Diff; modal focused; current untracked Change Entry;
  actionable Stage & Next; previous／next, layout, Refresh, and Close visible.
  Filename, queue position, and Diff lines are real temporary-repository data
  and therefore differ from the illustrative source.

## Findings

No actionable P0, P1, or P2 finding remains.

- Fonts and typography: the implementation preserves WayTerminal's Windows
  system UI and Cascadia／Consolas stacks, existing `11px` file title, `9px`
  metadata, position, and action labels, and the same truncation behavior. The
  generated target renders some text slightly larger, but adopting that scale
  would break the established dense shell; hierarchy and legibility match the
  intended direction.
- Spacing and layout rhythm: the header is deterministically `110px`, split into
  a `54px` document row and `56px` review toolbar. At the captured Windows
  density those tracks place the row boundary and Diff body at the same physical
  y-coordinates as the selected direction once WayTerminal's existing `15px`
  outer canvas padding is retained. Close precedes file identity, navigation is
  centered on the overlay, and the widened file action retains the selected
  right-side breathing room.
- Colors and visual tokens: both rows use restrained, achromatic
  `--raised`／`--border-pane` recipes. Cyan remains limited to the active layout
  state and Diff hunk, while green remains limited to additions and the one
  Stage／Unstage action. No pale slab, gradient, or new surface language was
  introduced.
- Image quality and asset fidelity: the screen contains no photography,
  illustration, logo, or decorative raster asset. All visible controls continue
  to use `@phosphor-icons/vue`; no custom SVG, CSS drawing, emoji, text glyph, or
  placeholder replaced an icon.
- Copy and content: all app-owned labels and accessible names remain unchanged.
  Dynamic file content differs only because validation uses a real isolated Git
  repository rather than the illustrative YAML file.
- Icons and affordances: Close is now a quiet document utility at the far left;
  navigation arrows are individually bounded; the layout pair remains grouped;
  Refresh is tertiary; Stage & Next is the sole semantic CTA. Hover, disabled,
  pressed, and keyboard-focus behavior remain live.
- Accessibility and responsiveness: the dialog still captures and traps focus,
  restores the trigger on close, handles Escape and Alt+Arrow navigation, and
  retains the shared visible button focus ring. Every header button is asserted
  outside the native `142px x 54px` caption rectangle. The toolbar remains
  usable down to the product's desktop minimum without wrapping or document
  overflow.

The focused comparison is required because control weight, icon alignment,
caption clearance, and the row boundary are too small to judge reliably in the
half-scale full view. Native Windows caption buttons appear in the selected
source but are not part of a CDP Renderer screenshot; the real Electron geometry
assertion covers their exact non-client rectangle instead of faking them in the
captured image.

## Interaction and runtime evidence

The final isolated real Electron run passed **22/22** checks through the actual
Renderer／Preload／IPC／Main path. It verified the two-tier `54px + 56px`
geometry, centered review tools, right-side file action, native caption safety,
modal focus, navigation, inline／side-by-side layout, explicit Refresh, real
Stage／Unstage mutations, stale recovery, FILES round-trip, and a clean Renderer
console.

Final matrix report:
`C:\Users\11918\AppData\Local\Temp\wayterminal-git-workbench-EmEK6f\report.json`

## Comparison history

### Density-matched preflight capture — blocked

- Blocked visual evidence:
  `docs/implementation/git-diff-two-tier-pass3.png`
- [P2] Programmatic dialog focus could expose Chromium's default white section
  outline around the full overlay.
  - Impact: the bright frame overwhelmed the restrained dark border and was
    nondeterministic across otherwise identical capture runs.
  - Fix: the dialog owns an explicit zero outline, while all actionable buttons
    retain the shared `:focus-visible` ring.
- [P2] The first implementation action was narrower and closer to the right edge
  than the selected direction.
  - Impact: the CTA felt attached to the window edge rather than deliberately
    separated from the centered review tools.
  - Fix: the action now uses the selected physical width and an independent
    right margin without shifting the centered navigation group.

### Same-size full and focused comparison — passed

- Source and implementation were inspected together at `1717 x 916`; the
  implementation was cropped by one right-edge pixel only and was not rescaled.
- The full view confirms the same two-level hierarchy and restrained terminal-
  first composition. The focused stack confirms row heights, control grouping,
  icon treatment, CTA spacing, color roles, and Diff transition.
- No actionable P0/P1/P2 difference remains.

## Implementation checklist

- [x] Close and file identity occupy the first row
- [x] Navigation, layout, and Refresh are centered in the second row
- [x] Stage／Unstage & Next is the sole green action at the right
- [x] All controls avoid the native caption rectangle
- [x] Dialog and button focus treatments are deterministic
- [x] Existing Diff behavior and typed error states remain live
- [x] Same-size full and focused comparisons inspected
- [x] No actionable P0／P1／P2 findings remain

## Follow-up polish

No P3 visual change is required for this pass.

---

# Git Workbench rail A design QA

final result: passed

## Comparison target

- User-approved ImageGen visual truth:
  `docs/design/2026-07-31-git-workbench-rail-a-reference.png`
- Final real Electron implementation:
  `docs/implementation/git-workbench-rail-a-pass1.png`
- Full-view combined comparison, source left and implementation right:
  `docs/implementation/git-workbench-rail-a-comparison-full-pass1.png`
- Focused right-rail combined comparison, source left and implementation right:
  `docs/implementation/git-workbench-rail-a-comparison-focus-pass1.png`

The visual truth was generated from the user's current full-screen WayTerminal
capture and then explicitly approved as scheme A. Runtime repository name,
branch, Change Entry count, paths, Session state, and terminal text remain
dynamic; the reference is authoritative for hierarchy, density, control
placement, filename/path treatment, and the dark glass language.

## Viewport, density, and state

- Source pixels: `1690 x 931`.
- Implementation pixels and CSS viewport: `1690 x 931` at
  `devicePixelRatio = 1`.
- Full comparison: both equal-size views are bicubic-scaled to `845 x 466` and
  placed side by side without cropping.
- Focused comparison: the same rightmost `460 x 881` region from each
  equal-size image is placed side by side at original pixel density.
- State: dark shell; left Session rail, terminal, and right Workspace rail
  visible; CHANGES selected; UNTRACKED and STAGED collapsed; UNSTAGED expanded;
  commit controls visible. The implementation adds a tracked modified
  `src/main/java/com/example/orders/application/OrderService.java` fixture to
  prove the filename-first deep-path state.

## Findings

No actionable P0, P1, or P2 finding remains.

- Fonts and typography: existing Windows system UI and Cascadia／Consolas stacks
  are preserved. Change Entry basename is the `12px` primary line and the parent
  path is a quiet `10px` secondary line; both match the reference hierarchy.
  Full paths truncate only on the secondary line and remain available through
  title text. Group, tab, branch, filter, action, and commit labels remain
  legible without wrapping or clipping.
- Spacing and layout rhythm: the implementation uses the approved `420px`
  default within the `300px`–`520px` resize range. The generated reference is
  approximately 27px wider, but that image also scales the existing left rail
  differently; preserving WayTerminal's current left-rail responsive track
  leaves the terminal at essentially the same dominant width. Tabs, repository
  picker, branch actions, filter, 49px file rows, collapsed group headers, and
  anchored commit controls retain the reference rhythm. No document overflow
  occurs.
- Colors and visual tokens: all new fills and borders resolve through the
  existing dark `--raised`／`--border-pane` recipes. Achromatic shell surfaces,
  restrained dividers, cyan Review emphasis, green Commit state, quiet path
  text, and typed file markers align with the reference; no light-only white
  slab or decorative gradient was introduced.
- Image quality and asset fidelity: the screen requires no photography or
  illustration. Every visible UI icon uses `@phosphor-icons/vue`, including the
  rail toggle, resize grip, filter, branch, refresh, file, and Diff affordance.
  No custom SVG, CSS drawing, emoji, text-glyph icon, placeholder, or rasterized
  UI substitute was added.
- Copy and content: app-owned labels match the approved direction (`FILES`,
  `CHANGES`, `Filter changed files`, group names, `Review`, `Stage`, `Unstage`,
  `COMMIT SET`, `Commit`). Repository, branch, counts, filenames, and terminal
  text differ only because the source is illustrative and the implementation
  uses isolated real Git repositories.
- Affordances and responsiveness: the title bar contains one icon-only
  Workspace rail toggle and the duplicate inner collapse action is absent. The
  resize grip is visible and supports pointer plus keyboard input. Filter,
  collapsible groups, checkboxes, full-row Diff activation, hover／focus Diff
  affordance, Review, refresh, staging, commit, and FILES／CHANGES navigation are
  live controls rather than static chrome. The existing `1120px` responsive
  rail-collapse boundary remains unchanged.

## Interaction and runtime evidence

The isolated real Electron matrix passed **20/20** checks using two temporary
Git repositories through the real Renderer／Preload／IPC／Main path. It verified
dark theme application, default and adjusted rail widths, pointer and keyboard
resize, focused group defaults, local filter, the deep Java-style path,
hover／focus Diff affordance, no horizontal overflow, Review navigation,
inline／side-by-side presentation, real index mutations, stale recovery,
FILES round-trip, and a clean Renderer console with no `console.error` or
uncaught exception.

Automated source gate:

- `pnpm test` — **543/543**, **61/61** files
- `pnpm lint` — passed
- `pnpm typecheck` — passed
- `pnpm build` — passed
- `git diff --check` — passed

## Comparison history

### Isolated light-profile capture — blocked

- [P1] The first implementation screenshot used the fresh validation Profile's
  OS-light default while the approved source is dark.
  - Impact: colors, contrast, elevation, and rail density could not be judged
    against the selected visual truth.
  - Fix: the matrix now explicitly applies and waits for the dark application
    theme before visual capture.

### Dark capture with keyboard focus — blocked

- [P2] Programmatically focusing the nested Change Entry correctly painted the
  global cyan accessibility focus ring, while the source depicts a neutral
  list with one hover-style Diff affordance.
  - Impact: the capture compared different interaction states and overstated the
    row border.
  - Fix: the matrix separately verifies the focused affordance reaches full
    opacity, then blurs the row and captures the same neutral state as the
    source. The product focus ring remains unchanged.

### Same-state full and focused comparison — passed

- Source and final implementation were inspected together at the exact same
  `1690 x 931` viewport, then the right rails were inspected together at
  original pixel density.
- Filename/path hierarchy, control ordering, group focus, filter, bottom
  actions, dark tokens, and terminal-first composition contain no actionable
  P0/P1/P2 drift.

## Implementation checklist

- [x] Default `420px` rail with `300px`–`520px` pointer／keyboard resize
- [x] Filename-first two-line Change Entries
- [x] Local filter and restorable group collapse
- [x] Compact typed markers and hover／focus Diff affordance
- [x] One icon-only title-bar Workspace rail toggle
- [x] Existing terminal resize and Git authority paths preserved
- [x] Exact-size source and implementation inspected in combined inputs
- [x] No actionable P0／P1／P2 findings remain

## Follow-up polish

No P3 visual change is required for this pass.

---

# Dark glass contrast refinement design QA

final result: passed

## Comparison target

- User-provided dark-shell source visual truth:
  `docs/design/2026-07-30-dark-glass-contrast-reference.png`
- Final real Electron screenshot after a full application restart:
  `docs/implementation/dark-glass-contrast-pass2.png`
- Full-view comparison input, source left and implementation right:
  `docs/implementation/dark-glass-contrast-comparison-full-pass1.jpg`
- Focused controls comparison input: source Session rail, implementation Session
  rail, source Files rail, and implementation Files rail from left to right:
  `docs/implementation/dark-glass-contrast-comparison-controls-pass1.jpg`

The source screenshot is authoritative for the reported defect: active Session,
disabled／quiet `New session`, and Files search retained light-prototype white
glass in the dark shell. The final screenshot preserves the accepted layout and
intentionally replaces those bright slabs with dark, theme-derived glass.

## Viewport, density, and state

- Source pixels: `1920 x 1020`.
- Implementation pixels and CSS viewport: `1920 x 1020` at
  `devicePixelRatio = 1`.
- Full comparison: both equal-size views are bicubic-scaled to `640 x 340` and
  placed side by side without cropping.
- Focused comparison: matching `320 px` rail crops preserve their source pixel
  scale before being placed together.
- State: dark application theme; Session and Files rails visible; one newly
  created, automatically running `Shell 1` after a real Main-process restart;
  PowerShell prompt visible. Dynamic Workspace roots and file rows differ by
  design because the validation run uses an isolated temporary Workspace.

## Findings

No actionable P0, P1, or P2 finding remains.

- Fonts and typography: the system UI and Cascadia／Consolas stacks, sizes,
  weights, truncation, and hierarchy are unchanged. The darkened fills do not
  reduce the legibility of Session title, shell metadata, button label, or
  search placeholder.
- Spacing and layout rhythm: title bar, three-column frame, rail widths, control
  heights, radii, padding, and terminal coverage remain aligned with the source.
  No control moved, wrapped, clipped, or changed density in this pass.
- Colors and visual tokens: active Session, `New session`, and Files search now
  derive their translucent fill from the current theme's `--raised` surface.
  In dark mode each resolves to achromatic `rgb(55 55 55)` glass and composites
  only **4–16 RGB levels** above its `rgb(39 39 39)` rail. The selected Session
  remains visibly raised without becoming a white slab. Sidebar inset highlights,
  dividers, dialogs, and dormant Workspace glass use the same theme-aware
  recipe, eliminating the remaining unscoped white highlight.
- Image quality and asset fidelity: the screen contains no photography or
  illustration. Existing Phosphor icons remain crisp and unchanged; no CSS art,
  custom SVG, emoji, text-glyph icon, placeholder, or decorative gradient was
  introduced.
- Copy and content: app-owned labels match the source. Workspace path, file rows,
  and prompt path are runtime data and therefore expected to differ in the
  isolated validation profile.
- Affordances and responsiveness: the active Session still has an unambiguous
  selected state; `New session`, Files search, panel toggles, and the Session
  context menu remain reachable. The real Electron run also passed the existing
  `1120 px` and `800 px` collapse checks.

## Interaction and runtime evidence

The final isolated Electron run passed **15/15** recorded checks in:

`C:\Users\11918\AppData\Local\Temp\wayterminal-dark-glass-qa-validation-20260730075833\report.json`

It verified the dark control luminance band, exact `1920 x 1020` screenshot,
live Workspace files, clipboard delivery, terminal contrast floor, responsive
collapse, exact-Session context menu, one-action active-Session close, structured
cleanup, and a full restart producing one new running `Shell 1`.

## Comparison history

### User dark-shell capture — blocked

- [P2] Three light-prototype fills remained active in dark mode. The active
  Session and `New session` controls became large pale cards, while Files search
  became a pale pill; the rail inset highlight also read nearly white.
  - Impact: the controls dominated the terminal-first composition and made the
    dark shell look partially themed.
  - Fix: replace unscoped white-alpha fills and highlights with semantic glass
    tokens derived from the active theme's raised surface and border tokens.

### Theme-derived glass capture — passed

- The final source／implementation full comparison and focused control comparison
  were inspected together at the same viewport and state.
- The former bright regions are now restrained dark glass, while borders, text,
  semantic cyan／green, selected state, and panel hierarchy remain clear.
- No further P0, P1, or P2 issue was found, so another visual iteration is not
  required.

## Implementation checklist

- [x] Active Session fill follows the current theme
- [x] `New session` fill and border follow the current theme
- [x] Files search fill follows the current theme
- [x] Rail inset highlight and glass dividers contain no unscoped white
- [x] Workspace dialog and error surface keep correct theme／semantic ownership
- [x] Dark surfaces remain achromatic and within the measured luminance band
- [x] Same-size source and implementation inspected in combined inputs
- [x] No actionable P0／P1／P2 findings remain

## Follow-up polish

No P3 visual change is required for this contrast pass.

---

# Terminal-first live Workspace files design QA

final result: passed

## Comparison target

- Full user reference:
  `docs/implementation/live-workspace-files-reference-full.png`
- Focused user references:
  `docs/implementation/remove-terminal-heading-reference.png`,
  `docs/implementation/titlebar-actions-right-reference.png`, and
  `docs/implementation/hide-agents-roadmap-reference.png`
- Final real Electron screenshot after a full application restart:
  `docs/implementation/live-workspace-files-pass1.png`
- Source and implementation inspected together in one comparison input:
  `docs/implementation/live-workspace-files-design-comparison.png`

The full reference is authoritative for the accepted pearl-white glass shell.
The three later focused references and written instructions are authoritative
for the intentional differences: remove the terminal heading, move title-bar
actions next to native controls, hide AGENTS without a placeholder, and replace
the static FILES tree with the Active Workspace.

## Viewport, density, and state

- Full source: `1920 x 1020` pixels.
- Implementation: `1704 x 923` CSS pixels at `devicePixelRatio = 1`.
- Combined QA input: `1920 x 1250`; the source and implementation full views
  preserve aspect ratio and are bicubic-scaled to equal `900 px` widths. The
  three focused references remain separately legible below them.
- State: light application theme; Session and Files rails visible; one newly
  created, automatically running `Shell 1` after a real Main-process restart;
  real Codex v0.146.0 content; current validation Workspace root in FILES.

## Findings

No actionable P0, P1, or P2 finding remains.

- Layout and density: xterm begins at the top of the center card and reaches its
  bottom. Runtime geometry measures `.terminal-surface` at **97.2%** of total
  workspace height; the remaining difference is the fullscreen canvas padding,
  not hidden terminal chrome. The old terminal heading has zero DOM nodes.
- Left rail: Workspace and Sessions retain the accepted hierarchy. The AGENTS
  roadmap has zero DOM nodes and leaves no heading, divider, status labels, or
  placeholder; the Session list receives the flexible remaining height and the
  quiet footer stays anchored at the bottom.
- Title bar: theme／Session／Files form one compact right-aligned group. Its right
  edge ends **142.4 px** before the Renderer edge, immediately before the native
  Windows caption reserve. The old `grid-column: 4` implicit-column drift is
  gone.
- FILES: the captured rows are the validation Workspace's real `live-folder`
  and `workspace-live.txt`, not the WayTerminal repository scaffold. The exact
  Workspace Root is shown in the footer; directories expand lazily. File rows
  communicate double-click default-application open and also support Enter.
- Typography, colors, and assets: existing system UI／Cascadia stacks, pearl
  surfaces, restrained borders, glass blur, semantic cyan／green, and Phosphor
  icons remain coherent with the accepted design. No placeholder asset, CSS
  drawing, text-glyph icon, emoji, or decorative gradient was introduced.
- Responsive behavior: at `1120 px`, Files collapses while both panel toggles
  remain reachable; at `800 px`, both rails collapse. There is no horizontal
  document overflow, terminal heading, Prompt Composer, or bottom dock at either
  boundary.

## Interaction and runtime evidence

The final isolated Electron run passed **14/14** recorded checks in:

`C:\Users\11918\AppData\Local\Temp\wayterminal-workspace-files-shell-validation-20260730072104\report.json`

It proved live root listing, lazy nested expansion, static-snapshot removal,
title action placement, zero heading／AGENTS nodes, terminal coverage, responsive
collapse, exact clipboard delivery, contrast, exact-Session context menu,
one-action running-Session close, and a full restart producing one new running
`Shell 1`. The real matrix deliberately did not launch an external editor;
injected service tests verify that default-application open receives the exact
canonical in-Root path and exposes OS errors.

Automated source gate:

- `pnpm exec vitest run` — **415/415**, **51/51** files
- `pnpm lint` — passed
- `pnpm typecheck` — passed
- `pnpm build` — passed

## Comparison history

### Initial full-height assertion — blocked

- [P2] Removing the header DOM left the inherited `.terminal-surface {
  grid-row: 2 }` placement active. CSS created an implicit second row, so the
  requested space was not fully returned to xterm.
  - Fix: the final terminal pane declares one row and explicitly assigns the
    surface to grid row 1. Coverage rose to **97.2%**.

### First post-fix matrix — harness mismatch

- Product geometry, dynamic FILES, heading removal, AGENTS removal, and title-bar
  placement all passed. A later helper still required the removed Shell Profile
  `<select>` to decide whether a terminal host was mounted.
  - Fix: the validation-only helper now reads the active Session row's persisted
    `powershell-7` metadata. No application assertion was relaxed. A new Profile
    then passed all 14 checks.

### Final combined comparison — passed

- The source and final screenshot were placed in the same comparison input with
  the three focused removal／placement references.
- Center chrome, left roadmap, and static FILES content are absent exactly where
  requested; the remaining shell preserves the accepted spacing, radius,
  palette, and hierarchy.
- No additional visual iteration is required.

## Implementation checklist

- [x] Terminal heading entirely absent
- [x] Terminal surface explicitly owns the only center grid row
- [x] AGENTS roadmap absent without placeholder
- [x] Title actions adjacent to native caption reserve
- [x] FILES follows the exact Active Workspace Root
- [x] Lazy directory expansion and visible typed errors
- [x] Double-click／Enter default-application affordance
- [x] 1120／800 responsive checks passed
- [x] Source and implementation inspected in one comparison input
- [x] No actionable P0／P1／P2 findings remain

---

# Historical Ephemeral Session fullscreen shell design QA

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
