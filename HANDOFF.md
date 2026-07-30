# WayTerminal Handoff

Date: 2026-07-30

Focus of the next session: finish the **Git workbench first slice** on
`feat/git-workbench`. The Main-side data layer is done and validated; the IPC
wiring, Renderer UI, remaining tests, and doc sync are not.

## Checkout

- Branch: `feat/git-workbench`, created from `e31dbd2` on
  `feat/ephemeral-session-shell`
- `e31dbd2` — `fix(desktop): paint only a settled terminal cursor` (ADR-0014,
  committed this session after a full green gate)
- **Nothing on this branch is committed yet.** The worktree holds the entire Git
  workbench data layer as uncommitted changes:

```
M  CONTEXT.md                                                (4 new terms)
M  apps/desktop/src-main/workspace-files/workspace-file-service.ts  (refactor)
?? apps/desktop/src-main/git/                                 (4 new files)
?? apps/desktop/src-main/workspace-paths.ts                   (extracted)
?? apps/desktop/src-shared/git-workbench-contract.ts
?? apps/desktop/tests/git-porcelain.test.ts                   (33 tests)
?? apps/desktop/tests/git-workbench-service.test.ts           (24 tests)
?? docs/design/2026-07-30-git-workbench-design.md
```

Nothing has been pushed. `origin` was not touched.

## Read first

1. `docs/design/2026-07-30-git-workbench-design.md` — **the authoritative design
   for this work.** Decisions D1–D8, scope, typed errors, test plan, and the list
   of docs still to sync. Do not reinterpret it here.
2. `AGENTS.md` — binding engineering rules.
3. `CONTEXT.md` — the four new terms (Workspace Repository, Change Entry,
   Staging Group, Commit Set) and their `_Avoid_` lists. Use them exactly.
4. `docs/implementation/execution-roadmap.md` §16 — the approved first slice.
5. `docs/implementation/ephemeral-session-shell-handoff.md` — the previous
   branch's state, which this branch inherits. It supersedes the older content
   of this file.

## Current state

Main-side data layer complete, `483/483` tests across 54 files, lint and
typecheck green (`pnpm test`, `pnpm lint`, `pnpm typecheck`). `pnpm build` was
last green at `e31dbd2` and has not been re-run since the git module landed.

`git-workbench-service.test.ts` runs against the **real git binary** on real
temporary repositories and covers the user's actual layout (several repos side
by side under one Root), worktrees whose `.git` is a file, a Root nested inside
an external repo, non-ASCII and spaced paths, partial staging, staged deletions,
unstaging before the first commit, and `COMMIT_SET_CHANGED` in both directions.

## Design decisions the code changed after empirical testing

These were verified against real git this session and the design doc has **not**
been updated yet. Reconciling them is part of the remaining doc-sync task.

1. **Unstage uses `git reset --quiet --`, not `git restore --staged`.** The
   latter exits 128 (`could not resolve 'HEAD'`) in a repository with no
   commits. The pathspec form of `reset` only rewrites index entries and never
   touches the working tree.
2. **Commit runs with no pathspec.** `git commit -- <paths>` commits *working
   tree* content and bypasses the index. So the index is committed wholesale,
   and D5's Commit Set verification is what makes that safe — it is load-bearing,
   not a nicety.
3. **`changeKind: 'conflicted'` was added** (reported under the `unstaged`
   group). Merge conflicts must stay visible even though this slice ships no
   conflict editor; `parseUnifiedDiff` explicitly refuses `@@@` combined diffs
   rather than mis-rendering them.
4. **`too-large` carries `changedLines`, not `byteSize`**, and a blank commit
   message returns `INVALID_REQUEST` rather than `EMPTY_COMMIT`. The design doc
   still names the old shapes in D4 and D5.

Also note: the containment checks were extracted to
`src-main/workspace-paths.ts` and `workspace-file-service.ts` now consumes them,
so the security-critical path logic has one implementation. Its existing tests
(absolute path, symlink/junction escape) still pass unchanged.

## Remaining work

Ordered; the task list in the session tracked these as #5–#9.

1. **IPC + preload + `main.ts` wiring.** Follow the four-file pattern exactly as
   `workspace-files-*` does it. Structured logging must never record diff
   content, file content, or commit message bodies.
2. **Renderer.** New `composables/git-workbench-controller.ts`,
   `components/GitChangesPanel.vue`, `components/GitDiffOverlay.vue`. App.vue is
   already 2708 lines — mount and tab-switch there only, no logic. Repo picker is
   the authority; FILES single-click follows it (see D6).
3. **Remaining tests.** Runner unit tests (arg array, timeout, output cap),
   discovery unit tests with an injected runner, IPC and preload contract tests,
   controller tests (Workspace switch clears state, generation discards late
   responses, FILES follow).
4. **ADR-0015 + doc sync.** Records D2 (multi-repo discovery) and D5 (Commit Set
   verification), plus the four drifts above. Sync `AGENTS.md`, roadmap §16,
   plan §23.
5. **Completion gate.** lint, typecheck, test, build, plus the focused source
   Electron matrix with the new CHANGES checks. No packaged matrix — this slice
   changes no packaging config, native module, or persistence migration.

## Continuation boundaries

- Experimental branch. Do not push, open a PR, or touch `origin` without
  explicit per-task authorization.
- No AI/LLM code in this slice. The design doc's "后续 AI 接缝" section fixes the
  data-layer contract only. Sending Workspace content to an external service is
  a new trust boundary and needs its own ADR first.
- An open question was left unanswered: whether the future AI provider must
  target an **OpenAI-compatible** base URL (relay services, Ollama, vLLM) or an
  Anthropic-compatible one. The official Anthropic SDK already makes apiKey,
  baseURL, and model plain config; only the first case needs a provider
  abstraction. Ask before building one.
- Keep hunk staging, Changelist, conflict editing, history graph, rebase, and
  `gh`/PR integration out of this slice.

## Suggested skills

- `tdd` — the remaining Renderer controller and IPC work has a clear contract
  already; drive it test-first.
- `diagnosing-bugs` — if a real-git test starts failing on a different machine
  or git version.
- `code-review` — before proposing this branch for merge.
- `handoff` — again at the end of the next long session, referencing this file
  and the design doc rather than copying them.
