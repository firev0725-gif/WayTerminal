# WayTerminal Development Handoff

Date: 2026-07-31
Reason: emergency workstation shutdown and transfer to another computer

## Resume Point

- Branch: `feat/git-diff-review-mode`
- Remote: `origin`
- The pushed branch head is the authoritative resume point; use `git log -1` after pulling to identify the exact commit.
- Resume with:

  ```powershell
  git fetch origin
  git switch feat/git-diff-review-mode
  git pull --ff-only
  ```

- Read this file first, then:
  - `docs/design/2026-07-31-git-diff-review-mode-design.md`
  - `docs/design/2026-07-31-git-workbench-rail-a-design.md`
  - `docs/implementation/git-diff-review-mode-validation.md`
  - `docs/implementation/execution-roadmap.md`

## Completed in This Branch

### Git Diff Review Mode

- Added an exact Workspace-scoped Review Queue opened from the CHANGES rail.
- Added inline and side-by-side diff presentation.
- Added explicit Refresh, previous/next navigation, Stage/Unstage, and Stage/Unstage & Next.
- Added stale-snapshot handling that never silently replays a mutation.
- Added modal focus management, keyboard navigation, and typed error surfaces.
- Follow-up after transfer keeps Stage and Close outside the native Windows
  caption rectangle while preserving the full-width Diff body.
- User-selected visual follow-up splits Diff Review into a `54px` document row
  and `56px` review toolbar: Close／file identity above, centered review tools
  below, and Stage／Unstage & Next as the sole right-side primary action.
- Preserved the narrow Renderer-to-Main Git capability boundary.

### Git Changes Rail — approved A direction

- Increased the default rail width to `420px`.
- Added pointer and keyboard resizing, clamped to `300–520px`.
- Changed each row to filename-first presentation with a smaller parent-path line.
- Added local filtering across filename, path, and rename source path.
- Made UNSTAGED open by default; UNTRACKED and STAGED remain collapsed but count-visible.
- Filtering temporarily expands matching groups and restores the prior collapse state when cleared.
- Added compact Git status markers and a discoverable Diff affordance.
- Replaced the duplicated inner collapse control with one title-bar Workspace-rail toggle.
- Added a visible Phosphor resize handle and preserved the existing icon system.

### Design and evidence

- Approved visual reference:
  `docs/design/2026-07-31-git-workbench-rail-a-reference.png`
- Real Electron screenshots:
  - `docs/implementation/git-workbench-rail-a-pass1.png`
  - `docs/implementation/git-workbench-rail-a-comparison-full-pass1.png`
  - `docs/implementation/git-workbench-rail-a-comparison-focus-pass1.png`
- Selected Diff Review reference and final comparison:
  - `docs/design/2026-07-31-git-diff-two-tier-reference.png`
  - `docs/implementation/git-diff-two-tier-pass4.png`
  - `docs/implementation/git-diff-two-tier-comparison-full.png`
  - `docs/implementation/git-diff-two-tier-comparison-header.png`
- Design QA result is recorded as passed in `design-qa.md`.
- `AGENTS.md`, `CONTEXT.md`, the implementation plan, and execution roadmap were synchronized.

## Validation Completed

- Vitest: `543/543` tests passed across `61` files.
- ESLint: passed.
- TypeScript typecheck: passed.
- Production build: passed.
- `git diff --check`: passed.
- Real Electron Git workbench matrix: `22/22` checks passed.
- Matrix report from the completed run:
  `C:\Users\11918\AppData\Local\Temp\wayterminal-git-workbench-EmEK6f\report.json`

The original handoff matrix was followed by focused source hardenings:
unexpected pointer-capture loss while resizing the rail, and a user-reported
native-caption overlap in Diff Review. The later two-tier visual pass adds
deterministic row, centering, action-containment, and caption-geometry
assertions in the full 22-check Electron matrix. None of these changes alters
Git authority or behavior.

## Work Not Completed

There is no known required implementation defect left in this slice.

The remaining integration choices are intentionally deferred:

1. Inspect the pushed commit on the new computer.
2. Open/review a pull request and merge only after the user decides the branch is ready.
3. Run packaged Preview matrices only if this slice is selected for a Preview build; the source Electron matrix is complete.
4. WP7–WP10 first-class Agent Adapters remain deferred by product decision. Do not restart them merely because this Git slice is complete.

## Important Constraints for Follow-up Work

- Keep the Git workbench narrow: it is for fast change review, not a general IDE.
- Preserve explicit Refresh. Do not add polling, filesystem watching, or background refresh without a new product decision.
- Do not add hunk staging, editing, commit graph, conflict resolution, or embedded code editing as incidental scope.
- Keep Workspace ownership explicit across every Git request and reject cross-Workspace references.
- Keep rename source paths searchable and visible where relevant.
- Preserve the `420px` default and `300–520px` resize range unless later user testing justifies a change.
- Keep filename as the primary row label and parent path as secondary text so deep Java/package paths remain usable.
- Continue using `@phosphor-icons/vue`; do not introduce text glyphs, emoji, handcrafted SVGs, or CSS-drawn icons.
- Fail visibly on Git/IPC errors. Do not hide errors behind fallback behavior.
- Keep `AGENTS.md`, `CONTEXT.md`, the implementation plan, roadmap, and relevant ADR/design records synchronized with material decisions.

## Local-only Files Excluded from the Commit

- `.scratch/`
- `cs.txt`

These were deliberately not staged or pushed. `cs.txt` was user-created test content. Do not delete or commit either path without an explicit decision.

## Suggested First Check Tomorrow

After pulling the branch, run:

```powershell
pnpm test
pnpm lint
pnpm typecheck
pnpm build
```

Then launch the app and verify the CHANGES rail at the target `1920 × 1020` viewport before deciding whether to open the PR.
