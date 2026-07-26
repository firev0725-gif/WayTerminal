# WP4.5 Multi-Workspace Design

Date: 2026-07-25

Status: implemented and validated

Validation: [`wp45-validation.md`](../implementation/wp45-validation.md)

Planning branch: `docs/wp45-multi-workspace-design`

## Goal

Let the user create, name, open, rename, and switch between multiple durable
Workspaces. Every new terminal created inside a Workspace starts directly at
that Workspace Root, without a manual `cd`.

Reference scenario:

- `AllInOne` → `C:\Users\11918\work\AllInOne`
- `Deploy` → `D:\work\deploy`

Sessions, layouts, and active Runs remain correctly scoped when the user
switches between those Workspaces.

## Locked semantics

- A Workspace has a stable UUID, editable display name, and one Workspace Root.
- Main validates a non-empty trimmed display name. The create UI may prefill
  the selected directory's basename, but the user can replace it.
- WP4.5 treats the Workspace Root as immutable after creation. Changing the
  directory means creating another Workspace; rename changes only the name.
- Two Workspaces may share a display name, but may not point to the same
  normalized Windows path.
- Creating a Workspace atomically creates one idle Shell Session and its
  single-pane layout, then makes the Workspace active. It never creates a PTY
  or Run.
- New Session and split-created Session records inherit the Workspace Root as
  their Session Launch Directory.
- Restarting a Session uses its persisted Session Launch Directory. A `cd`
  inside a Run does not mutate either the Session or Workspace.
- Switching Active Workspace never stops, restarts, or duplicates a Run.
- An unavailable Workspace Root remains visible in the catalog but cannot
  create or start a Run. The failure is typed, visible, and logged; there is no
  fallback to `process.cwd()` or another Workspace.
- A fresh installation may have zero Workspaces and shows an explicit
  create/open-folder empty state. Existing databases retain their current
  Workspace during migration.

## Non-goals

- Workspace deletion or Workspace Root editing
- Automatically discovering every Git repository on disk
- Importing IDE project metadata
- Sharing one Session or layout leaf across Workspaces
- Persisting terminal output while a Renderer is absent
- Git status, diff, staging, or commit UI
- Starting any PTY or Agent Run while creating, opening, or restoring a
  Workspace

## Domain ownership

```text
Workspace
├── Workspace Root
├── Session*
│   └── Run*
└── Workspace Layout (Session IDs only)

Active Workspace
└── Renderer selection + persisted restore preference
```

Active Workspace is presentation state, not an execution lock. Main may own
active Runs for several Workspaces at the same time.

## Module design

### PersistenceGateway

Deepen the existing Main-only `PersistenceGateway`; do not add shallow
Workspace/Session repository wrappers that only forward SQL calls.

Its interface owns:

- path normalization and uniqueness;
- migration 3 and active-Workspace persistence;
- atomic Workspace + initial Session + layout creation;
- authoritative Workspace catalog and per-Workspace snapshots;
- cross-Workspace ownership validation for Session and layout mutations;
- fail-fast handling of missing roots and corrupt active-Workspace state.

### SessionRuntime

Deepen `SessionRuntime` so Renderer attachment is reconciled for every
Main-owned live Run, not only Sessions in the visible Workspace. Its interface
continues to hide PtyManager and ownership-registry details.

### Renderer

Renderer owns the transient selection interaction and renders the catalog, but
does not infer Workspace ownership or patch authoritative snapshots locally.
Opening, creating, and renaming return Main-authoritative state.

## Typed IPC interface

Keep one narrow Workspace interface:

```ts
interface WorkspaceInterface {
  bootstrap(): Promise<WorkspaceCatalogResult>;
  create(input: {
    name: string;
    rootPath: string;
  }): Promise<WorkspaceCatalogResult>;
  rename(input: {
    workspaceId: string;
    name: string;
  }): Promise<WorkspaceCatalogResult>;
  open(input: {
    workspaceId: string;
  }): Promise<WorkspaceCatalogResult>;
}
```

All four operations return the same authoritative shape:

```ts
interface WorkspaceCatalogSnapshot {
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSnapshot | null;
  liveRuns: LiveRunHydration[];
}

interface WorkspaceSummary {
  workspace: Workspace;
  rootHealth:
    | { state: 'available' }
    | { state: 'unavailable'; detail: string };
  activeRunCount: number;
}

interface WorkspaceSnapshot {
  workspace: Workspace;
  sessions: SessionSummary[];
  layout: WorkspaceLayout | null;
}
```

`liveRuns` contains only the minimum Session and Run metadata required to
reattach every verified Main-owned PTY after Renderer reload. It is not a
terminal-output persistence mechanism.

Workspace-scoped requests follow these rules:

- requests targeting an existing Workspace carry `workspaceId`; `create` is
  the only exception because Main assigns the new stable ID;
- mutations with a Session ID derive ownership from that Session;
- path-only layout mutations such as `setRatio` carry `workspaceId`;
- Main validates that every referenced Session belongs to the same Workspace;
- no handler consults an ambient `getPrimaryWorkspace()` or Renderer-only
  selection.

Before `workspace:open`, Renderer must finish any pending authoritative layout
write. A failed write aborts the switch visibly instead of discarding state.

## Persistence migration 3

Migration 3 adds:

The resulting schema adds a non-null unique `workspaces.root_path_key` and:

```sql
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_workspace_id TEXT,
  FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id)
);
```

SQLite cannot make an added column `NOT NULL` in place without a suitable
default. Migration 3 therefore uses a table rebuild, or an equivalently tested
constraint-preserving sequence, so the final schema enforces
`root_path_key TEXT NOT NULL UNIQUE`; a merely nullable column plus a unique
index is not acceptable.

The migration transaction backfills `root_path_key` using one Main-owned
Windows path-normalization function. The key uses an absolute path, normalized
separators, root-aware removal of redundant trailing separators, and
case-insensitive comparison. Create rejects relative paths and anything that
does not currently resolve to an accessible directory. The stored user-facing
absolute root path remains unchanged.

For a non-empty existing database, migration 3 writes the deterministic first
Workspace (`created_at ASC, id ASC`) into `app_state`. Runtime code must not
repeat that one-time migration rule. If normalized keys collide, migration
fails and rolls back instead of silently merging or renaming Workspaces.

For a new database, `active_workspace_id` may be null only while the Workspace
catalog is empty. A non-empty catalog with a missing or unknown active ID is
corruption and fails visibly.

## Workspace creation transaction

After validating the requested directory and normalized-path uniqueness, one
transaction creates:

1. the Workspace;
2. one idle `Shell` Session whose launch directory is the Workspace Root;
3. one single-pane layout referencing that Session;
4. the Active Workspace preference.

Any failure rolls back all four writes.

## Switching and live Runs

Switching Workspaces is not Run shutdown:

1. Renderer flushes and confirms pending layout state.
2. Main loads and validates the target Workspace snapshot and reports its Root
   health without substituting another directory.
3. SessionRuntime reconciles persisted active Runs, ownership, and PtyManager.
4. Main persists the new Active Workspace only after reconciliation succeeds.
5. Renderer swaps the visible Session/layout snapshot while retaining terminal
   state for hidden live Runs.

On Renderer reload, bootstrap reconciles all Main-owned Runs across every
Workspace before returning. Any missing, duplicated, or mismatched ownership
fails the complete bootstrap with structured diagnostics.

## Renderer interaction

- A Workspace selector appears in the top/left application chrome.
- Each entry shows the custom name and root path; duplicate names remain
  distinguishable by path.
- `New Workspace` asks for a directory and editable name.
- `Rename` changes only the display name.
- Entries with live Runs show an aggregate running count.
- An unavailable root shows a visible warning and keeps create/start disabled.
- Switching only detaches terminal hosts from the visible Split Tree. The
  Renderer's Session pane registry retains hidden Workspace xterm instances
  and continues routing correlated output; entries are disposed only when the
  Session is explicitly removed or the Renderer itself is destroyed.
- The current three-column terminal shell remains; WP4.5 does not turn the
  local file-sidebar scaffolding into a filesystem browser.

## Typed failures and observability

Required domain failures include:

- `UNKNOWN_WORKSPACE`
- `INVALID_WORKSPACE_NAME`
- `INVALID_WORKSPACE_ROOT`
- `WORKSPACE_PATH_EXISTS`
- `INVALID_ACTIVE_WORKSPACE`
- `WORKSPACE_SCOPE_MISMATCH`
- existing Session, layout, Run, PTY, and migration failures

Structured logs cover:

- Workspace create/open/rename start, success, and failure;
- normalized-path collision;
- root unavailable at catalog/bootstrap, create, Session create, or Run start;
- active-Workspace persistence;
- cross-Workspace Session/layout rejection;
- all-Workspace live-Run reconciliation and Renderer reattachment.

Logs include `workspaceId`, `sessionId`, `runId`, channel, and relevant path
context where available.

## Acceptance matrix

- Create `AllInOne` and `Deploy` with the two reference roots and custom names.
- Each Workspace has an independent Session list and layout.
- New Session, split-created Session, and restarted Session report the exact
  expected `Get-Location` without a manual `cd`.
- Rename preserves root, Sessions, layout, Run IDs, and PIDs.
- Switch away from a live Run and back: the exact Run ID/PID remains attached,
  output and input remain controllable, and no duplicate Run is created.
- Renderer reload with live Runs in two Workspaces reconciles both or fails
  visibly.
- Application restart restores catalog and Active Workspace metadata/layout
  without starting any Run.
- Missing or inaccessible stored root remains selectable for metadata/layout
  inspection, but Session create and Run start fail without changing CWD or
  selecting another Workspace.
- Equivalent Windows path spelling is rejected as a duplicate.
- Existing schema-v2 data migrates without changing Workspace, Session, Run,
  or layout identity.
- A schema-v2 database containing equivalent Workspace roots fails migration
  atomically with collision diagnostics.
- Fresh empty database shows Workspace creation and creates no process.
- lint, typecheck, test, build, SQLite migration tests, and isolated real
  Electron validation all pass.

## Ordered implementation

1. Shared domain contracts and migration-3 tests.
2. PersistenceGateway catalog/create/rename/open operations.
3. All-Workspace Run reconciliation and ownership tests.
4. Typed IPC and narrow Preload interface.
5. Remove every `getPrimaryWorkspace()` assumption.
6. Renderer Workspace selector, create flow, and authoritative snapshot swap.
7. Two-Workspace automated and real Electron acceptance matrix.
8. Update validation evidence, AGENTS, roadmap, plan, and ADR status if the
   implementation changes any locked decision.

## Deferred Git workbench

Git is an optional later product slice and does not block WP4.5 or the V1 Agent
path. A bounded first version may provide changed-file groups, whole-file
selection, staged/unstaged state, click-to-open diff, and commit of the explicit
selection. Hunk staging, changelists, merge-conflict editing, history graphs,
and IDEA-level Git parity remain out of scope until separately approved.
