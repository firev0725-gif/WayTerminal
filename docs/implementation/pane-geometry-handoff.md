# Handoff: WayTerminal — pane geometry delivery fix, and the road to WP6

Date: 2026-07-28
Repo: `C:\Users\11918\Code\Private\WayTerminal`
Written for a fresh session. Read `CLAUDE.md` first — the required-reading
order there is binding, not advisory.

---

## Git state

| | |
|---|---|
| `main` | `5700b97`, synced with `origin/main` |
| Working branch | `fix/pane-geometry-delivery`, pushed and tracking `origin/`, **2 commits ahead of main, not merged** |
| Working tree | clean |

```
4b28376 fix: narrow pane geometry delivery back to one pane on focus
862414e fix: deliver pane geometry to Main on every fit
```

Both commit messages carry the full rationale. Do not re-derive it — read them.

## What was done

A user-reported Codex defect was diagnosed and fixed: asking a second question
showed the tail of the first answer stitched onto the head of the second, with
the middle missing, and toggling the Prompt Composer "refreshed" the pane back
to normal.

Root cause, evidence, the measured Codex behaviour it depends on, and the
false-positive analysis are all recorded in
`docs/implementation/terminal-tui-scroll-validation.md`, section
**"Codex third pass (2026-07-28) — delivered pane geometry"**. Read that
section rather than asking for a summary.

Docs synchronised in the same pass:

- `AGENTS.md` — new invariant: fitting an xterm grid and telling Main are one
  operation, never two.
- `CONTEXT.md` — new term **Delivered Pane Geometry**.

## Gates — all green on `4b28376`

| Gate | Result |
|---|---|
| `pnpm lint` | pass |
| `pnpm typecheck` | pass |
| `pnpm test` | 274/274, 39 files |
| `pnpm build` | pass |
| `pnpm validate:wp45:electron` | 19/19 |
| `pnpm validate:preview:package` | 19/19 |
| `pnpm validate:preview:installer` | 19/19 + 3/3 install/uninstall outer checks |

## Preview artifact

`release/preview/WayTerminal-0.1.0-preview.1-x64-setup.exe`

- 111.99 MiB, built 2026-07-28 17:20:29
- SHA-256 `8EA03696193843AB073EDB3835C92014998EAB5CA494D63719043AC660CD3766`
- Unsigned; NSIS `oneClick=false perMachine=false` (per-user, no admin)
- **Built from `4b28376`, i.e. it contains the fix.** `validate:preview:installer`
  runs `package:win` internally, which is why no separate packaging step ran.

Preview and `pnpm dev` use separate Application Data Profiles (`WayTerminal` vs
`WayTerminal Dev`), so they can run simultaneously without sharing a database.

---

## The one open question, and the decision rule already agreed with the user

**Resolved 2026-07-29.** The geometry fix alone did not remove the symptom
(hours of Preview use across Claude Code, Grok Build, and Codex; only Codex
spliced). The reopened investigation traced the remaining splice to two
upstream Codex defects — openai/codex#27644 and #30745 — whose common repair
is a resize-triggered transcript reflow, and shipped the status bar **Repaint**
action (`PaneRepaintController`, commit `d295db8`) as the deliberate form of
the Composer-toggle repair. The user then verified in a fully restarted
`pnpm dev` instance that the symptom is gone. **Symptom gone → merge, push,
move to WP6.** Full record: `terminal-tui-scroll-validation.md`, "Codex
fourth pass (2026-07-29)".

~~**The user has not yet confirmed whether the fix removes the symptom.**~~ Every
observation so far came from a build without it, or from a `pnpm dev` instance
that had been hot-reloading across the edits — neither is a valid test.

The user agreed to this rule. Honour it; do not silently reopen the
investigation.

> Install the Preview above (or fully restart `pnpm dev`), run a real multi-turn
> Codex conversation, and specifically **switch away and back between Sessions,
> and minimise and restore the window** — those are the paths the old code
> poisoned.
>
> - **Symptom gone** → merge, push, move to WP6.
> - **Symptom persists** → **stop terminal-layer work.** Record the observation
>   in `terminal-tui-scroll-validation.md` and move to WP6 anyway.

The reason for stopping in the second case is not fatigue. The remaining
candidate mechanism is Codex's ratatui inline-viewport `insert_before` pushing
transcript into host scrollback, and that is precisely what **WP8's Codex
Adapter** replaces with a structured transcript. Chasing it at the terminal
layer needs repeated real multi-turn reproductions (the user's quota, slow,
nondeterministic) to produce a patch WP8 will delete. `AGENTS.md` also already
forbids the two obvious shortcuts: parsing PTY text to rebuild a transcript,
and translating the wheel into application keystrokes (a bare arrow key in an
agent composer recalls Prompt history and would destroy a Prompt Draft).

Related, and already settled — do not re-investigate: Codex v0.145.0 emits no
usable Host Scrollback (`baseY` measured at 0–1 throughout). The scrollback
ceiling is a separate problem from the truncation bug that was fixed here.

---

## Suggested next steps

1. **Get the verification result from the user.** Nothing below is worth
   starting until the rule above resolves.
2. **Push and merge** `fix/pane-geometry-delivery`. Requires explicit per-task
   authorization from the user — `CLAUDE.md` forbids touching `origin`
   without it. Ask; the user has granted it readily in past sessions but never
   assume it carries over.
3. **Start WP6 — Adapter infrastructure.** Roadmap
   `docs/implementation/execution-roadmap.md` §12. Scope: Adapter Registry,
   `prepareLaunch`/`observe`/`dispose`, capabilities and version compatibility,
   the Activity/Attention/Integration Health stores, event dedupe/ordering/Run
   correlation, and contract tests for disconnect, missing, out-of-order,
   duplicate and incompatible-version events. **No agent-specific Adapter may be
   implemented before WP6 passes** — the roadmap states this explicitly. WP7 is
   Grok Build, WP8 is Codex.
The user is moving to a different working environment, which is why this
document lives in the repo rather than in a scratch directory. The Preview
installer does **not** travel — `release/` is gitignored. Either copy the
artifact named above by hand, or rebuild with `pnpm package:win` after
`pnpm install`.

---

## Traps this session hit — worth not repeating

**The packaged matrix produces timing false positives.** Four occurrences on
2026-07-28, failing at *different* checks (13, 15, 16). One occurred at 7.26 GB
free RAM, so headroom alone does not immunise it — a concurrent `pnpm dev`
instance and a busy agent Session were enough.

Before believing a red packaged run, read the run's `report.json` and
`initial-std{out,err}.log` under `%TEMP%\wayterminal-*validation*`:

- **False positive:** N checks passed, a bare 20 s `waitFor` timeout, zero
  error-level Main events, a clean `app.shutdown.succeeded`, and no Renderer
  invariant or uncaught exception anywhere.
- **Real regression:** a thrown error is present somewhere.

Never relax or delete a check to make the matrix green. But **do** still audit
the diff for anything that widened a critical path — the fourth false positive
landed on exactly the function that had just been touched, and narrowing it
back (commit `4b28376`) was correct on its own merits.

**Terminal probing method.** Reproducing Codex behaviour requires driving the
real binary, not reasoning about it. The method is documented in
`docs/implementation/terminal-codex-handoff.md` under "Reproducing the Codex
probes on a new machine". The probe scripts written this session lived in a
session scratchpad and are gone; they are cheap to rebuild and the method is
what matters. Key points: resolve the real binary
(`C:\Users\11918\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`, not the
shim), load `node-pty` from the app package via `createRequire`, answer OSC
10/11 from the probe, and replay through `@xterm/headless@6.0.0` — never a
hand-written VT model. **Probes must log control sequences and rendered grids
only, never prompt or response content.**

---

## Suggested skills

- **`diagnosing-bugs`** — if the user reports the symptom persists and you need
  to characterise it before deciding anything. Note the decision rule above
  caps how far this should go.
- **`implement`** — for WP6. It is a specified, gated Work Package with an
  explicit scope list in the roadmap, which is what this skill is for.
- **`tdd`** — WP6's acceptance criteria are largely contract tests (disconnect,
  missing, out-of-order, duplicate, incompatible version). Writing those first
  matches both the skill and the roadmap's acceptance list.
- **`code-review`** — before merging WP6. Note `/code-review ultra` is
  user-triggered and billed; it cannot be launched on the user's behalf.

Do not spawn subagents unless the user asks.

---

## Standing constraints (from `CLAUDE.md` / `AGENTS.md`)

- Never push, open a PR, or touch `origin` without explicit per-task
  authorization.
- Never log PTY content, prompt content, or credentials.
- No `// @ts-ignore`, no loosening strict mode, no `any`.
- Icons: `@phosphor-icons/vue` only — no text glyphs, emoji, CSS-drawn icons,
  or handcrafted SVGs.
- Fail fast, fail visibly: no silent fallback state, no swallowed errors, no
  invented exit codes.
- Large or experimental changes go on a feature branch, never directly on
  `main`.
- If a change would require deviating from a decision already recorded in the
  docs, update the docs first rather than diverging in code.
- Agent status may only come from official structured Adapter events — never
  from parsing PTY output, exit codes, or silence. This one governs all of WP6.
