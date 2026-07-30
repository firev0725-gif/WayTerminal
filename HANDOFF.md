# WayTerminal Handoff

Date: 2026-07-31

Focus of the next session: obtain explicit authorization and intentionally
commit the reviewed **Git workbench first slice** on `feat/git-workbench`, or
obtain a new scope from the user. Implementation, two-axis code review,
documentation, automated gates, and the focused real-Electron matrix are
complete. Nothing from this phase has been committed or pushed.

## Checkout

- Branch: `feat/git-workbench`
- HEAD: `70fd6cdda538` — `feat(desktop): add Git workbench data layer`
- Upstream: `origin/feat/git-workbench` at the same commit
- The worktree contains the IPC/Preload/Renderer/validation/doc phase as
  uncommitted changes.
- Pre-existing untracked `.scratch/` remains untouched and is not part of this
  work.
- No push, PR, release, install, or other remote mutation was performed.

## Read first

1. `docs/design/2026-07-30-git-workbench-design.md` — accepted implementation
   design and final empirical command shapes.
2. `docs/adr/0015-discover-workspace-repositories-and-verify-the-commit-set.md`
   — multi-repository discovery, Git execution boundary, and Commit Set
   invariant.
3. `docs/implementation/git-workbench-validation.md` — reproducible automated
   and real-Electron evidence.
4. `AGENTS.md` and `CONTEXT.md` — binding rules and exact domain terms:
   Workspace Repository, Change Entry, Staging Group, Commit Set.

## Completed implementation

### Main / Preload

- Six authoritative channels:
  `git:repositories`, `git:status`, `git:diff`, `git:stage`, `git:unstage`,
  `git:commit`.
- `src-main/ipc/git-workbench-ipc.ts` validates requests, maps typed errors,
  preserves sender/Workspace correlation, emits structured metadata-only logs,
  and unregisters all handlers.
- `src-preload/git-workbench-api.ts` parses every request before invoke and
  every response after invoke; `window.wayterminal.git` is frozen and typed.
- `main.ts` composes `GitWorkbenchService` + `GitCommandRunner`, registers the
  IPC surface, and unregisters it before persistence closes.
- `git-command-runner.ts` is observable without logging args/stdout/stderr;
  `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` is classified as `OUTPUT_TOO_LARGE`
  before generic killed/signal timeout handling. Pathspecs are globally
  literal, and only the two fully matched untracked-file no-index shapes accept
  exit 1 as Git's documented "differences found" result.
- Discovery skips only dot-directories and `node_modules`, surfaces broken
  candidates, and operation resolution re-proves the exact depth-1 repository.
  Existing file targets receive canonical symlink/junction containment.
- Contract channel literals were corrected from the stale
  `gitWorkbench:*` spelling to design-authoritative `git:*`.

### Renderer

- `composables/git-workbench-controller.ts` owns all transient state and the
  public Renderer action seam.
- Active Workspace changes clear repositories, selected repository, Change
  Entries, selection, Diff, commit draft/result, loading flags, and errors.
  Generation checks discard prior-Workspace and prior-repository responses.
- A mutation in flight cannot be invalidated by reopening CHANGES or by FILES
  repository follow; response correlation mismatches fail visibly.
- `components/GitChangesPanel.vue` implements repository authority, three
  Staging Groups, whole-file multiselect, explicit Commit Set, typed errors,
  refresh, and commit result.
- `components/GitDiffOverlay.vue` implements a near-full-height inline unified
  Diff plus binary, metadata-only, too-large, empty-direction, loading,
  failure, retry, and close states. Untracked text is rendered as a whole-file
  addition after a fresh status check; an empty new file has its own diagnostic.
  Long lines scroll inside the overlay and never widen the document.
- Rename stage/unstage expands one selected Change Entry to its current and
  original literal paths, preserving whole-file semantics.
- `App.vue` only creates/mounts the controller and components, switches the
  FILES/CHANGES tab, forwards Active Workspace identity, and forwards existing
  FILES single-click selection.
- New UI uses only `@phosphor-icons/vue` and semantic `--raised` /
  `--border-pane` surface recipes.

### Validation and docs

- Added `validate:git-workbench:electron` and
  `apps/desktop/scripts/validate-git-workbench-electron.mjs`.
- The focused matrix builds two real temporary repositories and validates the
  UI only through the real Preload/IPC/Main boundary and visible DOM.
- Added ADR-0015 and `git-workbench-validation.md`; synchronized `AGENTS.md`,
  `CONTEXT.md`, roadmap §16, plan §23, and the authoritative design.
- Reconciled all empirical drifts:
  - unstage is `git reset --quiet --`;
  - commit has no pathspec after Commit Set verification;
  - unmerged paths are `changeKind: 'conflicted'`;
  - too-large Diff carries `changedLines`, blank message is
    `INVALID_REQUEST`.
- Ran the required Standards／Spec parallel review. The one hard logging issue
  and five spec mismatches were fixed with regression coverage. Two optional
  duplication refactors were deliberately left for an infrastructure-only
  scope; details are in `git-workbench-validation.md`.

## Final gate

Run from `D:\Work\WayTerminal`:

```text
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm validate:git-workbench:electron
git diff --check
```

Last results:

- Vitest: 59/59 files, 524/524 tests
- lint: pass
- typecheck: pass
- production build: pass
- focused source Electron: 6/6
- whitespace check: pass

Latest focused report:
`C:\Users\Admin\AppData\Local\Temp\wayterminal-git-workbench-tn9aqA\report.json`

The first two validation attempts exposed harness-only assumptions
(`location.reload()` lacked a reliable CDP load boundary; branch name was
incorrectly expected to contain repository name). Both were diagnosed from
Main logs and corrected without weakening a product assertion. Details are in
the validation record.

Packaged matrices were deliberately not run: this slice changes no packaging
configuration, native dependency, persistence migration, or Application Data
Profile behavior.

## Continuation boundaries

- Do not commit, push, create a PR, touch `origin`, publish, or install without
  explicit user authorization.
- Do not include `.scratch/`.
- No AI/LLM code belongs in this slice. Sending Workspace content externally is
  a new trust boundary and requires its own ADR and explicit provider decision.
- Keep hunk staging, Changelist, conflict editing, history graph, rebase,
  cherry-pick, push, and `gh`/PR integration out until separately approved.
- The `code-review` skill has already been run against the uncommitted phase
  and its confirmed findings are resolved. Do not repeat it unless the scope
  changes materially; ask the user before any commit/push action.
