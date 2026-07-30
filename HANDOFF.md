# WayTerminal Handoff

Date: 2026-07-30

Purpose: allow a fresh agent to continue the current experimental desktop-shell
work without replaying this conversation.

## Checkout

- Branch: `feat/ephemeral-session-shell`
- Last implementation checkpoint: `0f2fbad`
  (`fix(desktop): soften dark glass contrast`)
- Remote branch: `origin/feat/ephemeral-session-shell`
- The worktree was clean and the checkpoint was pushed before this handoff file
  was created.

Resume with:

```powershell
git fetch origin
git switch feat/ephemeral-session-shell
git pull --ff-only
pnpm install
```

## Read first

1. `AGENTS.md` — mandatory engineering and branch-specific rules.
2. `docs/implementation/ephemeral-session-shell-handoff.md` — authoritative
   product decisions, implementation boundaries, validation evidence, open
   decisions, and exact resume instructions.
3. `design-qa.md` — latest dark-glass QA at the top, followed by historical
   layout passes.
4. `docs/adr/0012-ephemeral-sessions-and-automatic-shell-on-launch.md`,
   `docs/adr/0013-scope-workspace-files-and-default-application-open.md`, and
   `docs/adr/0014-paint-only-a-settled-terminal-cursor.md`.
5. `CONTEXT.md` and `agent-terminal-implementation-plan.md` when changing domain
   language or product scope.

Do not duplicate or reinterpret those artifacts here; they are the sources of
truth.

## Current state

- The user-approved terminal-first shell, ephemeral Session lifecycle, live
  Workspace-scoped Files rail, dark-glass contrast follow-up, and the ConPTY
  cursor-park fix (ADR-0014) are implemented.
- Recent implementation commits are `94065f3`, `ef47376`, and `0f2fbad`; inspect
  them with `git show` for exact diffs.
- The latest same-viewport implementation evidence is
  `docs/implementation/dark-glass-contrast-pass2.png`.
- The source/reference and combined comparisons live under `docs/design/` and
  `docs/implementation/`; `design-qa.md` records `final result: passed`.
- Source tests, lint, typecheck, build, and the focused real-Electron gate were
  green at the checkpoint. Exact counts, report location, commands, and
  validation boundaries are recorded in
  `docs/implementation/ephemeral-session-shell-handoff.md`.
- There is no unfinished visual change from this conversation. Continue from new
  user feedback rather than inventing another redesign.

## Important continuation boundaries

- This is an experimental branch. Do not merge it into `main` or publish a new
  Preview until the lifecycle decision and matrix work listed under
  “Deliberate validation boundary” and “Architecture and product follow-ups” in
  the implementation handoff are resolved.
- The historical non-focused Electron path still represents the old product
  lifecycle. Do not report it as a valid gate for this branch without first
  updating or explicitly separating that matrix.
- Preserve existing source/reference images and historical validation records.
- Keep new handoff notes compact: link to commits, ADRs, QA, and evidence instead
  of copying their content.

## Likely next-session routes

- For further screenshot-driven visual feedback, compare against the latest
  real Electron capture at the same viewport and state, then update the top
  section of `design-qa.md`.
- For a runtime regression, reproduce it with an isolated validation profile and
  diagnose the root cause before changing behavior.
- For merge or release preparation, first close the documented product decision,
  replace or separate the incompatible legacy matrix, and then run the required
  source and packaged gates.

## Suggested skills

- `product-design:image-to-code` — use for the next screenshot-selected UI
  refinement; it requires same-state visual capture and design QA.
- `product-design:audit` — use only when the user asks for a UX/design critique
  rather than implementation.
- `diagnosing-bugs` — use for reported broken, failing, or slow runtime behavior.
- `code-review` — use before proposing this experimental branch for merge.
- `resolving-merge-conflicts` — use only if merge or rebase conflicts are
  actually in progress.
- `handoff` — use again at the end of the next long session, referencing this
  document and newer artifacts instead of duplicating them.
