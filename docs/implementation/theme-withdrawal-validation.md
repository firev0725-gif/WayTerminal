# Light Shell Withdrawal Validation

Date: 2026-07-28

Branch: `feat/wp5-interaction-state`

Base: branch head `6bf71e1`

## Result

The light shell is withdrawn and the dark shell is neutralized. This run also
closed the packaged-matrix debt the two earlier terminal follow-up passes left
open — all three 19-check matrices now pass on the branch head.

Delivered:

- `AVAILABLE_THEMES` in `src-renderer/composables/app-theme.ts` as the single
  switch controlling which themes this build ships;
- `clampToAvailableTheme` applied to the stored choice, the OS preference, the
  boot theme, and every Session palette pin, so no path resolves a theme the
  build does not ship;
- a hidden title bar toggle (`canToggleTheme`) and a pane palette picker whose
  options are generated from the availability list;
- `BOOT_THEME` in Main plus a `data-theme` stamp in `index.html`, so no frame
  paints the light surfaces before the Renderer resolves;
- achromatic (R=G=B) dark surfaces, borders, and text ramp, with hue reserved
  for semantic accents; the xterm dark palette mirrors the new `--paper`.

The theme engine, the `ui:apply-theme` contract, and the `terminal_appearance`
column still implement and accept both themes. Restoring the light shell is
the one availability list and no migration.

## Why the light shell was withdrawn

Agent TUIs measured against this build hardcode dark palettes and ignore what
the terminal reports. Codex v0.145.0 queries `OSC 10/11` and paints
`48;2;41;41;41` with `187;187;187` foregrounds whatever the reply says; Grok
repaints `48;2;20;20;20` in the normal buffer. On a light shell that produces
unreadable greys plus a hard repaint seam wherever the agent's frame stops.
Capture evidence: `docs/implementation/terminal-tui-scroll-validation.md`.

## Automated gates

Commands:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm validate:wp45:electron
pnpm validate:preview:package
pnpm validate:preview:installer
```

Results:

- tests: 268/268, 39 files
- typecheck: pass
- lint: pass
- Electron Vite production build: pass
- source Electron matrix: 19/19
- Windows x64 `win-unpacked` matrix: 19/19
- installed Preview matrix: 19/19
- disposable silent install/uninstall outer checks: 3/3
- vendor native prebuild verification: 4/4

## Matrix check 7 replacement

Check 7 previously toggled the theme and asserted the round trip. That
capability no longer ships, so the check was rewritten rather than removed —
the matrix still has 19 checks. It now asserts the withdrawal cannot be
half-applied:

- the boot theme is the shipped shell;
- no theme toggle is reachable in the UI;
- `--paper` is the neutral `#2e2e2e`;
- the xterm background is achromatic (equal RGB channels);
- a `light` value written to `localStorage` clamps back across a real Renderer
  reload;
- Main logged `ui.theme.applied` only for the shipped theme, so the native
  title bar overlay cannot be left on the withdrawn one.

Recorded evidence from the passing run:

```text
boot theme dark with no reachable toggle and achromatic surfaces
(--paper #2e2e2e, xterm rgb(46, 46, 46)); a stored light choice clamped back
across a Renderer reload; Main logged ui.theme.applied only for dark
```

## Packaged matrix false positives — read before debugging a red run

Three consecutive packaged runs failed before this record was written and none
of the failures were real. They are documented here because the same trap will
otherwise cost another session an hour.

| Run | Tree | Passed | Failed at |
|---|---|---|---|
| 1 | this pass | 12 | 13 `authoritative unread` |
| 2 | this pass | 12 | 13 `authoritative unread` |
| 3 | clean baseline `6bf71e1` | 15 | 16 `non-zero exit diagnostics` |

Every failure was a 20-second `waitFor` timeout, and the failing check *moved
between runs* — including a run on a baseline tree with no local changes. Free
RAM had fallen to ~3 GB of 16 GB after several back-to-back validation runs in
one session. After a reboot restored ~9.6 GB free, the same tree passed 19/19,
including both previously failing checks.

Diagnostic rule: a real regression pins to one check. A wandering failure point
plus low free RAM means measure the environment before touching the code. The
source matrix is far less sensitive; if it passes 19/19 while a packaged matrix
fails, suspect the environment first.

Relaxing the check-13 timeout would have turned the matrix green and produced a
false conclusion while permanently weakening a healthy check. It was not
touched.

## Refreshed Preview artifact

```text
C:\Users\11918\Code\Private\WayTerminal\release\preview\WayTerminal-0.1.0-preview.1-x64-setup.exe
size: 117424872 bytes (111.99 MiB)
SHA-256: CE6A7DB12B8B15C6D581A0903AA4AB4ECE04E36FB816AF55BC5C1524F468D13E
Authenticode: NotSigned
```

The unsigned status remains acceptable only for personal Preview use. This pass
does not close WP11.

## Related documents

- Agent TUI capture evidence: `docs/implementation/terminal-tui-scroll-validation.md`
- Handoff state: `docs/implementation/terminal-codex-handoff.md`
- Constraints: `AGENTS.md`
- Vocabulary: `CONTEXT.md` (**Shipped Theme**, **Session Terminal Appearance**)
