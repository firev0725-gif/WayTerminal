import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  assertValidLayout,
  assignPaneSession,
  closePane,
  createDefaultLayout,
  LayoutTreeError,
  removeSessionFromLayout,
  setActiveSession,
  setSplitRatioAtPath,
  splitPane,
  type SplitDirection,
  type SplitPath,
  type WorkspaceLayout
} from '../../src-shared/layout-tree';
import { DEFAULT_SHELL_PROFILE_ID } from '../../src-shared/shell-profiles';
import { DEFAULT_TERMINAL_APPEARANCE } from '../../src-shared/persistence-contract';
import type {
  AgentType,
  RunStatus,
  PersistenceErrorCode,
  RootHealth,
  SessionDto,
  SessionSummaryDto,
  TerminalAppearance,
  TerminalRunRecordDto,
  WorkspaceDto,
  WorkspaceSnapshotDto,
  WorkspaceSummaryDto
} from '../../src-shared/persistence-contract';
import type { ShellProfileId } from '../../src-shared/shell-profiles';
import type {
  PromptComposerSnapshot,
  PromptHistoryEntry
} from '../../src-shared/prompt-contract';

import {
  openDatabase,
  openMemoryDatabase,
  type SqliteDatabase
} from './database';
import { normalizeRootPathKey } from './path-normalization';

const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  'starting',
  'running',
  'stopping'
];

export class PersistenceError extends Error {
  constructor(
    readonly code: PersistenceErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'PersistenceError';
  }
}

/** Persistence-side catalog without live PTY hydration (IPC overlays that). */
export interface CatalogSnapshot {
  workspaces: WorkspaceSummaryDto[];
  activeWorkspace: WorkspaceSnapshotDto | null;
  interruptedRunCount: number;
  discardedSessionState: DiscardedSessionState;
}

/**
 * Destructive process-start cleanup for Session-scoped state.
 *
 * Workspaces remain durable, but Sessions are intentionally scoped to one Main
 * process lifetime. Keeping the exact discarded counts makes the destructive
 * boundary observable without retaining Prompt content or terminal output.
 */
export interface DiscardedSessionState {
  sessions: number;
  runs: number;
  layouts: number;
  promptDrafts: number;
  promptHistoryEntries: number;
}

export interface PersistenceGatewayOptions {
  databasePath?: string;
  /**
   * Used only as a fallback directory for the SQLite file when `databasePath`
   * is omitted. Never used as a Workspace Root or Session launch directory.
   */
  defaultWorkspaceCwd?: string;
  memory?: boolean;
}

export class PersistenceGateway {
  readonly #db: SqliteDatabase;
  #initialized = false;
  #startupInterruptedRunCount = 0;
  #startupDiscardedSessionState: DiscardedSessionState = {
    sessions: 0,
    runs: 0,
    layouts: 0,
    promptDrafts: 0,
    promptHistoryEntries: 0
  };

  constructor(options: PersistenceGatewayOptions) {
    this.#db = options.memory
      ? openMemoryDatabase()
      : openDatabase(
          options.databasePath ??
            path.join(
              options.defaultWorkspaceCwd ?? process.cwd(),
              'wayterminal.sqlite'
            )
        );
  }

  get database(): SqliteDatabase {
    return this.#db;
  }

  close(): void {
    this.#db.close();
  }

  /**
   * One-time process startup: retain durable Workspaces, but discard every
   * Session-scoped record from the previous Main process lifetime.
   *
   * Active Runs are first marked interrupted so the lifecycle transition is
   * explicit inside the same transaction, then layouts, Prompt state, Runs,
   * and Sessions are deleted in foreign-key-safe order. Any failure rolls the
   * whole boundary back and prevents startup.
   */
  initialize(): CatalogSnapshot {
    if (!this.#initialized) {
      let interruptedRunCount = 0;
      let discardedSessionState = this.#startupDiscardedSessionState;
      const initialize = this.#db.transaction(() => {
        this.#assertAppStateRow();
        interruptedRunCount = this.#interruptUncleanRuns();
        discardedSessionState = this.#discardSessionState();
      });
      initialize();
      this.#startupInterruptedRunCount = interruptedRunCount;
      this.#startupDiscardedSessionState = discardedSessionState;
      this.#initialized = true;
    }
    return this.readCatalogSnapshot();
  }

  bootstrap(): CatalogSnapshot {
    if (!this.#initialized) {
      throw new PersistenceError(
        'INTERNAL_ERROR',
        'PersistenceGateway must be initialized before bootstrap'
      );
    }
    return this.readCatalogSnapshot();
  }

  readCatalogSnapshot(
    activeRunCounts: ReadonlyMap<string, number> = new Map()
  ): CatalogSnapshot {
    const workspaces = this.listWorkspaceSummaries(activeRunCounts);
    const activeWorkspace = this.#readActiveWorkspaceSnapshot();
    return {
      workspaces,
      activeWorkspace,
      interruptedRunCount: this.#startupInterruptedRunCount,
      discardedSessionState: this.#startupDiscardedSessionState
    };
  }

  #assertAppStateRow(): void {
    const row = this.#db
      .prepare('SELECT id FROM app_state WHERE id = 1')
      .get() as { id: number } | undefined;
    if (row === undefined) {
      throw new PersistenceError(
        'INVALID_ACTIVE_WORKSPACE',
        'Migration-owned app_state row is missing; refusing silent repair'
      );
    }
  }

  #interruptUncleanRuns(): number {
    const now = nowIso();
    const result = this.#db
      .prepare(
        `UPDATE terminal_runs
         SET status = 'interrupted',
             ended_at = ?,
             stop_reason = 'unclean-shutdown',
             exit_code = NULL,
             signal = NULL
         WHERE status IN ('starting', 'running', 'stopping')`
      )
      .run(now);
    return result.changes;
  }

  #discardSessionState(): DiscardedSessionState {
    const discarded: DiscardedSessionState = {
      sessions: countRows(this.#db, 'sessions'),
      runs: countRows(this.#db, 'terminal_runs'),
      layouts: countRows(this.#db, 'layouts'),
      promptDrafts: countRows(this.#db, 'prompt_drafts'),
      promptHistoryEntries: countRows(this.#db, 'prompt_history')
    };

    this.#db.prepare('DELETE FROM prompt_history').run();
    this.#db.prepare('DELETE FROM prompt_drafts').run();
    this.#db.prepare('DELETE FROM layouts').run();
    this.#db.prepare('DELETE FROM terminal_runs').run();
    this.#db.prepare('DELETE FROM sessions').run();
    return discarded;
  }

  listWorkspaces(): WorkspaceDto[] {
    const rows = this.#db
      .prepare(
        'SELECT * FROM workspaces ORDER BY created_at ASC, id ASC'
      )
      .all() as WorkspaceRow[];
    return rows.map(mapWorkspace);
  }

  listWorkspaceSummaries(
    activeRunCounts: ReadonlyMap<string, number> = new Map()
  ): WorkspaceSummaryDto[] {
    return this.listWorkspaces().map((workspace) => ({
      workspace,
      rootHealth: probeRootHealth(workspace.cwd),
      activeRunCount: activeRunCounts.get(workspace.id) ?? 0
    }));
  }

  getWorkspace(workspaceId: string): WorkspaceDto {
    const row = this.#db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspaceId) as WorkspaceRow | undefined;
    if (row === undefined) {
      throw new PersistenceError(
        'UNKNOWN_WORKSPACE',
        `Unknown workspace: ${workspaceId}`
      );
    }
    return mapWorkspace(row);
  }

  getActiveWorkspaceId(): string | null {
    const row = this.#db
      .prepare('SELECT active_workspace_id FROM app_state WHERE id = 1')
      .get() as { active_workspace_id: string | null } | undefined;
    if (row === undefined) {
      throw new PersistenceError(
        'INVALID_ACTIVE_WORKSPACE',
        'app_state row is missing; database is corrupt'
      );
    }
    return row.active_workspace_id;
  }

  #readActiveWorkspaceSnapshot(): WorkspaceSnapshotDto | null {
    const activeId = this.getActiveWorkspaceId();
    const catalog = this.listWorkspaces();

    if (catalog.length === 0) {
      if (activeId !== null) {
        throw new PersistenceError(
          'INVALID_ACTIVE_WORKSPACE',
          `Active workspace ${activeId} is set but the catalog is empty`
        );
      }
      return null;
    }

    if (activeId === null) {
      throw new PersistenceError(
        'INVALID_ACTIVE_WORKSPACE',
        'Workspace catalog is non-empty but active_workspace_id is null'
      );
    }

    let workspace: WorkspaceDto;
    try {
      workspace = this.getWorkspace(activeId);
    } catch (cause) {
      if (
        cause instanceof PersistenceError &&
        cause.code === 'UNKNOWN_WORKSPACE'
      ) {
        throw new PersistenceError(
          'INVALID_ACTIVE_WORKSPACE',
          `Active workspace ${activeId} does not exist`,
          { cause }
        );
      }
      throw cause;
    }

    const sessions = this.listSessionSummaries(workspace.id);
    const layout = this.resolveWorkspaceLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );
    return { workspace, sessions, layout };
  }

  #setActiveWorkspace(workspaceId: string): void {
    this.getWorkspace(workspaceId);
    const result = this.#db
      .prepare(
        `UPDATE app_state SET active_workspace_id = ? WHERE id = 1`
      )
      .run(workspaceId);
    if (result.changes === 0) {
      throw new PersistenceError(
        'INVALID_ACTIVE_WORKSPACE',
        'Failed to persist active workspace; app_state row missing'
      );
    }
  }

  /**
   * Atomically create Workspace + idle Shell 1 Session + single-pane layout +
   * Active Workspace preference. Never creates a PTY or Run.
   */
  createWorkspace(input: {
    name: string;
    rootPath: string;
  }, activeRunCounts: ReadonlyMap<string, number> = new Map()): CatalogSnapshot {
    const name = normalizeWorkspaceName(input.name);
    const resolvedRoot = resolveAndAssertWorkspaceRoot(input.rootPath);
    const rootPathKey = normalizeRootPathKey(resolvedRoot);

    const apply = this.#db.transaction(() => {
      // A catalog mutation must never double as a hidden repair of corrupt
      // Active Workspace state.
      this.readCatalogSnapshot(activeRunCounts);
      const existing = this.#db
        .prepare('SELECT id FROM workspaces WHERE root_path_key = ?')
        .get(rootPathKey) as { id: string } | undefined;
      if (existing !== undefined) {
        throw new PersistenceError(
          'WORKSPACE_PATH_EXISTS',
          `A Workspace already exists for root path key ${rootPathKey}`
        );
      }

      const timestamp = nowIso();
      const workspace: WorkspaceDto = {
        id: randomUUID(),
        name,
        cwd: resolvedRoot,
        defaultShellProfileId: DEFAULT_SHELL_PROFILE_ID,
        defaultAgentType: 'none',
        createdAt: timestamp,
        updatedAt: timestamp
      };

      this.#db
        .prepare(
          `INSERT INTO workspaces (
            id, name, cwd, root_path_key, default_shell_profile_id, default_agent_type,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          workspace.id,
          workspace.name,
          workspace.cwd,
          rootPathKey,
          workspace.defaultShellProfileId,
          workspace.defaultAgentType,
          workspace.createdAt,
          workspace.updatedAt
        );

      const session = this.#insertSession({
        workspaceId: workspace.id,
        title: 'Shell 1',
        cwd: workspace.cwd,
        shellProfileId: DEFAULT_SHELL_PROFILE_ID,
        agentType: 'none'
      });
      this.saveLayout(workspace.id, createDefaultLayout(session.id));
      this.#setActiveWorkspace(workspace.id);
      return this.readCatalogSnapshot(activeRunCounts);
    });
    return apply();
  }

  renameWorkspace(
    input: {
      workspaceId: string;
      name: string;
    },
    activeRunCounts: ReadonlyMap<string, number> = new Map()
  ): CatalogSnapshot {
    const name = normalizeWorkspaceName(input.name);
    const apply = this.#db.transaction(() => {
      this.readCatalogSnapshot(activeRunCounts);
      this.getWorkspace(input.workspaceId);
      const updatedAt = nowIso();
      const result = this.#db
        .prepare(
          `UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?`
        )
        .run(name, updatedAt, input.workspaceId);
      if (result.changes === 0) {
        throw new PersistenceError(
          'UNKNOWN_WORKSPACE',
          `Unknown workspace: ${input.workspaceId}`
        );
      }
      return this.readCatalogSnapshot(activeRunCounts);
    });
    return apply();
  }

  /**
   * Validate that a Workspace can become Active (exists + layout integrity).
   * Does **not** persist the Active Workspace preference — callers must
   * reconcile live Runs first, then call `openWorkspace`.
   */
  assertWorkspaceOpenable(workspaceId: string): void {
    const workspace = this.getWorkspace(workspaceId);
    const sessions = this.listSessionSummaries(workspace.id);
    this.resolveWorkspaceLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );
  }

  /**
   * Fail-fast when the owning Workspace Root is unavailable.
   * Session launch cwd is orthogonal; Root health still gates create/start.
   */
  assertWorkspaceRootAvailableForSession(sessionId: string): void {
    const session = this.getSession(sessionId);
    this.assertWorkspaceRootAvailable(session.workspaceId);
  }

  assertWorkspaceRootAvailable(workspaceId: string): void {
    const workspace = this.getWorkspace(workspaceId);
    const health = probeRootHealth(workspace.cwd);
    if (health.state === 'unavailable') {
      throw new PersistenceError(
        'INVALID_WORKSPACE_ROOT',
        health.detail
      );
    }
  }

  openWorkspace(
    workspaceId: string,
    activeRunCounts: ReadonlyMap<string, number> = new Map()
  ): CatalogSnapshot {
    const apply = this.#db.transaction(() => {
      this.readCatalogSnapshot(activeRunCounts);
      this.assertWorkspaceOpenable(workspaceId);
      this.#setActiveWorkspace(workspaceId);
      return this.readCatalogSnapshot(activeRunCounts);
    });
    return apply();
  }

  /**
   * Resolve the persisted layout. Does **not** silently repair a missing row
   * when Sessions exist — one-time upgrade seeding lives only in migration 2.
   * Null only when the workspace has zero Sessions (and therefore no layout).
   */
  resolveWorkspaceLayout(
    workspaceId: string,
    sessionIds: readonly string[]
  ): WorkspaceLayout | null {
    const existing = this.#readLayoutRow(workspaceId);
    if (existing !== null) {
      if (sessionIds.length === 0) {
        throw new PersistenceError(
          'INVALID_LAYOUT',
          `Workspace ${workspaceId} has a layout but no Sessions`
        );
      }
      const known = new Set(sessionIds);
      try {
        assertValidLayout(existing, known);
      } catch (cause) {
        throw toPersistedLayoutError(cause, workspaceId);
      }
      return existing;
    }

    if (sessionIds.length === 0) {
      return null;
    }

    throw new PersistenceError(
      'INVALID_LAYOUT',
      `Workspace ${workspaceId} has ${sessionIds.length} Session(s) but no layout row; refusing silent repair after migration`
    );
  }

  #requireLayout(
    workspaceId: string,
    sessionIds: readonly string[]
  ): WorkspaceLayout {
    const layout = this.resolveWorkspaceLayout(workspaceId, sessionIds);
    if (layout === null) {
      throw new PersistenceError(
        'INVALID_LAYOUT',
        `Workspace ${workspaceId} has no Sessions; cannot mutate layout`
      );
    }
    return layout;
  }

  getLayout(workspaceId: string): WorkspaceLayout {
    const layout = this.#readLayoutRow(workspaceId);
    if (layout === null) {
      throw new PersistenceError(
        'INVALID_LAYOUT',
        `Workspace ${workspaceId} has no persisted layout`
      );
    }
    const sessions = this.listSessionSummaries(workspaceId);
    try {
      assertValidLayout(
        layout,
        new Set(sessions.map((item) => item.session.id))
      );
    } catch (cause) {
      throw toPersistedLayoutError(cause, workspaceId);
    }
    return layout;
  }

  saveLayout(workspaceId: string, layout: WorkspaceLayout): WorkspaceLayout {
    this.getWorkspace(workspaceId);
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    try {
      assertValidLayout(layout, known);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }

    const updatedAt = nowIso();
    this.#db
      .prepare(
        `INSERT INTO layouts (workspace_id, layout_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           layout_json = excluded.layout_json,
           updated_at = excluded.updated_at`
      )
      .run(workspaceId, JSON.stringify(layout), updatedAt);
    return layout;
  }

  /**
   * Derive Workspace ownership from a Session and reject cross-Workspace refs.
   */
  requireSessionInWorkspace(
    sessionId: string,
    workspaceId: string
  ): SessionDto {
    const session = this.getSession(sessionId);
    if (session.workspaceId !== workspaceId) {
      throw new PersistenceError(
        'WORKSPACE_SCOPE_MISMATCH',
        `Session ${sessionId} belongs to workspace ${session.workspaceId}, not ${workspaceId}`
      );
    }
    return session;
  }

  splitLayout(input: {
    targetSessionId: string;
    newSessionId: string;
    direction: SplitDirection;
    placeNew?: 'first' | 'second';
    ratio?: number;
  }): WorkspaceLayout {
    const target = this.getSession(input.targetSessionId);
    const created = this.getSession(input.newSessionId);
    if (target.workspaceId !== created.workspaceId) {
      throw new PersistenceError(
        'WORKSPACE_SCOPE_MISMATCH',
        `Sessions ${input.targetSessionId} and ${input.newSessionId} belong to different Workspaces`
      );
    }
    const workspaceId = target.workspaceId;
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspaceId,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = splitPane(current, input, known);
      return this.saveLayout(workspaceId, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  /**
   * Atomically create a Session and split it into the layout.
   * Failure rolls back both the Session row and any layout write.
   * New Session inherits the owning Workspace Root as launch directory.
   */
  createSessionAndSplit(input: {
    title: string;
    shellProfileId: ShellProfileId;
    targetSessionId: string;
    direction: SplitDirection;
    placeNew?: 'first' | 'second';
    ratio?: number;
    agentType?: AgentType;
    /** Optional override; defaults to the owning Workspace Root. */
    cwd?: string;
  }): { session: SessionDto; layout: WorkspaceLayout } {
    const target = this.getSession(input.targetSessionId);
    const workspace = this.getWorkspace(target.workspaceId);
    this.assertWorkspaceRootAvailable(workspace.id);
    const cwd = input.cwd ?? workspace.cwd;

    const apply = this.#db.transaction(() => {
      const before = this.listSessionSummaries(workspace.id);
      this.#requireLayout(
        workspace.id,
        before.map((item) => item.session.id)
      );

      const session = this.createSession({
        workspaceId: workspace.id,
        title: input.title,
        cwd,
        shellProfileId: input.shellProfileId,
        agentType: input.agentType
      });

      const sessions = this.listSessionSummaries(workspace.id);
      const known = new Set(sessions.map((item) => item.session.id));
      const current = this.#requireLayout(
        workspace.id,
        sessions.map((item) => item.session.id)
      );

      try {
        const layout = this.saveLayout(
          workspace.id,
          splitPane(
            current,
            {
              targetSessionId: input.targetSessionId,
              newSessionId: session.id,
              direction: input.direction,
              placeNew: input.placeNew,
              ratio: input.ratio
            },
            known
          )
        );
        return { session, layout };
      } catch (cause) {
        throw toPersistenceLayoutError(cause);
      }
    });
    return apply();
  }

  closeLayoutPane(sessionId: string): WorkspaceLayout {
    const session = this.getSession(sessionId);
    const workspaceId = session.workspaceId;
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspaceId,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = closePane(current, sessionId, known);
      return this.saveLayout(workspaceId, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  setActiveLayoutSession(sessionId: string): WorkspaceLayout {
    const session = this.getSession(sessionId);
    const workspaceId = session.workspaceId;
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspaceId,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = setActiveSession(current, sessionId, known);
      return this.saveLayout(workspaceId, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  setLayoutSplitRatio(
    workspaceId: string,
    path: SplitPath,
    ratio: number
  ): WorkspaceLayout {
    this.getWorkspace(workspaceId);
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspaceId,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = setSplitRatioAtPath(current, path, ratio, known);
      return this.saveLayout(workspaceId, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  assignLayoutPane(input: {
    targetSessionId: string;
    sessionId: string;
  }): WorkspaceLayout {
    const target = this.getSession(input.targetSessionId);
    const assigned = this.getSession(input.sessionId);
    if (target.workspaceId !== assigned.workspaceId) {
      throw new PersistenceError(
        'WORKSPACE_SCOPE_MISMATCH',
        `Sessions ${input.targetSessionId} and ${input.sessionId} belong to different Workspaces`
      );
    }
    const workspaceId = target.workspaceId;
    const sessions = this.listSessionSummaries(workspaceId);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspaceId,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = assignPaneSession(current, input, known);
      return this.saveLayout(workspaceId, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  #readLayoutRow(workspaceId: string): WorkspaceLayout | null {
    const row = this.#db
      .prepare(
        'SELECT layout_json FROM layouts WHERE workspace_id = ?'
      )
      .get(workspaceId) as { layout_json: string } | undefined;
    if (row === undefined) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(row.layout_json) as unknown;
    } catch (cause) {
      throw new PersistenceError(
        'INVALID_LAYOUT',
        `Workspace ${workspaceId} layout_json is not valid JSON`,
        { cause }
      );
    }

    try {
      assertValidLayout(parsed as WorkspaceLayout);
    } catch (cause) {
      throw toPersistedLayoutError(cause, workspaceId);
    }
    return parsed as WorkspaceLayout;
  }

  listSessionSummaries(workspaceId: string): SessionSummaryDto[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM sessions
         WHERE workspace_id = ?
         ORDER BY created_at ASC`
      )
      .all(workspaceId) as SessionRow[];

    return rows.map((row) => {
      const session = mapSession(row);
      const latestRun = this.getLatestRun(session.id);
      return {
        session,
        latestRun,
        // Persistence alone cannot establish liveness. Workspace IPC overlays
        // Main-owned PTYs only after SessionRuntime reconciles all three stores.
        hasActiveRun: false
      };
    });
  }

  /**
   * List every Session across all Workspaces (for all-Workspace Run reconcile).
   */
  listAllSessionSummaries(): SessionSummaryDto[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM sessions ORDER BY created_at ASC`
      )
      .all() as SessionRow[];
    return rows.map((row) => {
      const session = mapSession(row);
      return {
        session,
        latestRun: this.getLatestRun(session.id),
        hasActiveRun: false
      };
    });
  }

  getSession(sessionId: string): SessionDto {
    const row = this.#db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sessionId) as SessionRow | undefined;
    if (row === undefined) {
      throw new PersistenceError(
        'UNKNOWN_SESSION',
        `Unknown session: ${sessionId}`
      );
    }
    return mapSession(row);
  }

  createSession(input: {
    workspaceId: string;
    title: string;
    cwd: string;
    shellProfileId: ShellProfileId;
    agentType?: AgentType;
    terminalAppearance?: TerminalAppearance;
    command?: string | null;
    args?: string[] | null;
  }): SessionDto {
    this.assertWorkspaceRootAvailable(input.workspaceId);
    return this.#withTransaction(() => {
      const before = this.listSessionSummaries(input.workspaceId);
      const existingLayout = this.resolveWorkspaceLayout(
        input.workspaceId,
        before.map((item) => item.session.id)
      );
      const session = this.#insertSession(input);

      // A workspace with zero Sessions legitimately has no layout. Create its
      // first Session and root layout in the same transaction. Any other
      // missing-layout state was rejected above as persisted corruption.
      if (existingLayout === null) {
        this.saveLayout(
          input.workspaceId,
          createDefaultLayout(session.id)
        );
      }
      return session;
    });
  }

  #insertSession(input: {
    workspaceId: string;
    title: string;
    cwd: string;
    shellProfileId: ShellProfileId;
    agentType?: AgentType;
    terminalAppearance?: TerminalAppearance;
    command?: string | null;
    args?: string[] | null;
  }): SessionDto {
    const cwd = resolveAndAssertSessionCwd(input.cwd);
    const timestamp = nowIso();
    const session: SessionDto = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      title: input.title,
      cwd,
      shellProfileId: input.shellProfileId,
      command: input.command ?? null,
      args: input.args ?? null,
      agentType: input.agentType ?? 'none',
      terminalAppearance:
        input.terminalAppearance ?? DEFAULT_TERMINAL_APPEARANCE,
      createdAt: timestamp,
      updatedAt: timestamp
    };

    this.#db
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, cwd, shell_profile_id, command, args_json, agent_type,
          terminal_appearance, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        session.id,
        session.workspaceId,
        session.title,
        session.cwd,
        session.shellProfileId,
        session.command,
        session.args === null ? null : JSON.stringify(session.args),
        session.agentType,
        session.terminalAppearance,
        session.createdAt,
        session.updatedAt
      );
    return session;
  }

  #withTransaction<T>(operation: () => T): T {
    // Public persistence operations may compose inside a wider transaction
    // (initialize and createSessionAndSplit). In that case the outer boundary
    // already owns rollback; otherwise establish the boundary here.
    if (this.#db.inTransaction) {
      return operation();
    }
    return this.#db.transaction(operation)();
  }

  /**
   * Deletes a Session and its Run history.
   * Fail-fast if a Run is still active — callers must Stop first.
   * Updates the layout tree in the same transaction and returns the
   * authoritative post-close layout (null when no Sessions remain).
   */
  closeSession(sessionId: string): WorkspaceLayout | null {
    const session = this.getSession(sessionId);
    const active = this.findActiveRun(sessionId);
    if (active !== null) {
      throw new PersistenceError(
        'ACTIVE_RUN_EXISTS',
        `Cannot close session ${sessionId} while run ${active.id} is ${active.status}; stop the run first`
      );
    }

    const workspaceId = session.workspaceId;
    const remove = this.#db.transaction(() => {
      const remaining = this.listSessionSummaries(workspaceId)
        .map((item) => item.session.id)
        .filter((id) => id !== sessionId);
      const layout = this.#readLayoutRow(workspaceId);
      if (layout !== null) {
        const knownBefore = new Set([...remaining, sessionId]);
        try {
          const next = removeSessionFromLayout(layout, sessionId, knownBefore);
          if (next === null) {
            if (remaining.length === 0) {
              this.#db
                .prepare('DELETE FROM layouts WHERE workspace_id = ?')
                .run(workspaceId);
            } else {
              // Domain policy: last laid-out pane closed while other Sessions
              // remain → re-root a single pane (not a silent corruption repair).
              const seeded = createDefaultLayout(remaining[0]!);
              assertValidLayout(seeded, new Set(remaining));
              this.#db
                .prepare(
                  `UPDATE layouts
                   SET layout_json = ?, updated_at = ?
                   WHERE workspace_id = ?`
                )
                .run(JSON.stringify(seeded), nowIso(), workspaceId);
            }
          } else {
            const knownAfter = new Set(remaining);
            assertValidLayout(next, knownAfter);
            this.#db
              .prepare(
                `UPDATE layouts
                 SET layout_json = ?, updated_at = ?
                 WHERE workspace_id = ?`
              )
              .run(JSON.stringify(next), nowIso(), workspaceId);
          }
        } catch (cause) {
          throw toPersistenceLayoutError(cause);
        }
      } else if (remaining.length > 0) {
        throw new PersistenceError(
          'INVALID_LAYOUT',
          `Workspace ${workspaceId} has Sessions but no layout row while closing ${sessionId}`
        );
      }

      this.#db
        .prepare('DELETE FROM terminal_runs WHERE session_id = ?')
        .run(sessionId);
      const result = this.#db
        .prepare('DELETE FROM sessions WHERE id = ?')
        .run(sessionId);
      if (result.changes === 0) {
        throw new PersistenceError(
          'UNKNOWN_SESSION',
          `Unknown session: ${sessionId}`
        );
      }
    });
    remove();

    const remaining = this.listSessionSummaries(workspaceId).map(
      (item) => item.session.id
    );
    return this.resolveWorkspaceLayout(workspaceId, remaining);
  }

  updateSessionShellProfile(
    sessionId: string,
    shellProfileId: ShellProfileId
  ): SessionDto {
    const active = this.findActiveRun(sessionId);
    if (active !== null) {
      throw new PersistenceError(
        'ACTIVE_RUN_EXISTS',
        `Cannot change shell profile while session ${sessionId} has an active run`
      );
    }

    const updatedAt = nowIso();
    const result = this.#db
      .prepare(
        `UPDATE sessions
         SET shell_profile_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(shellProfileId, updatedAt, sessionId);
    if (result.changes === 0) {
      throw new PersistenceError(
        'UNKNOWN_SESSION',
        `Unknown session: ${sessionId}`
      );
    }
    return this.getSession(sessionId);
  }

  /**
   * Pane palette is presentation-only, so unlike the shell profile this is
   * allowed while a Run is live — the Renderer restyles the existing xterm.
   */
  updateSessionTerminalAppearance(
    sessionId: string,
    terminalAppearance: TerminalAppearance
  ): SessionDto {
    const updatedAt = nowIso();
    const result = this.#db
      .prepare(
        `UPDATE sessions
         SET terminal_appearance = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(terminalAppearance, updatedAt, sessionId);
    if (result.changes === 0) {
      throw new PersistenceError(
        'UNKNOWN_SESSION',
        `Unknown session: ${sessionId}`
      );
    }
    return this.getSession(sessionId);
  }

  findActiveRun(sessionId: string): TerminalRunRecordDto | null {
    const row = this.#db
      .prepare(
        `SELECT * FROM terminal_runs
         WHERE session_id = ?
           AND status IN ('starting', 'running', 'stopping')
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .get(sessionId) as RunRow | undefined;
    return row === undefined ? null : mapRun(row);
  }

  listAllActiveRuns(): TerminalRunRecordDto[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM terminal_runs
         WHERE status IN ('starting', 'running', 'stopping')
         ORDER BY created_at ASC, id ASC`
      )
      .all() as RunRow[];
    return rows.map(mapRun);
  }

  getLatestRun(sessionId: string): TerminalRunRecordDto | null {
    const row = this.#db
      .prepare(
        `SELECT * FROM terminal_runs
         WHERE session_id = ?
         ORDER BY created_at DESC
         LIMIT 1`
      )
      .get(sessionId) as RunRow | undefined;
    return row === undefined ? null : mapRun(row);
  }

  beginRun(sessionId: string): TerminalRunRecordDto {
    this.getSession(sessionId);
    const active = this.findActiveRun(sessionId);
    if (active !== null) {
      throw new PersistenceError(
        'ACTIVE_RUN_EXISTS',
        `Session ${sessionId} already has an active run (${active.id})`
      );
    }

    const timestamp = nowIso();
    const run: TerminalRunRecordDto = {
      id: randomUUID(),
      sessionId,
      status: 'starting',
      processId: null,
      startedAt: timestamp,
      endedAt: null,
      exitCode: null,
      signal: null,
      stopReason: null,
      createdAt: timestamp
    };

    this.#db
      .prepare(
        `INSERT INTO terminal_runs (
          id, session_id, status, process_id, started_at, ended_at, exit_code, signal, stop_reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.sessionId,
        run.status,
        run.processId,
        run.startedAt,
        run.endedAt,
        run.exitCode,
        run.signal,
        run.stopReason,
        run.createdAt
      );

    this.#db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(timestamp, sessionId);

    return run;
  }

  markRunRunning(runId: string, processId: number): TerminalRunRecordDto {
    const timestamp = nowIso();
    const result = this.#db
      .prepare(
        `UPDATE terminal_runs
         SET status = 'running', process_id = ?, started_at = COALESCE(started_at, ?)
         WHERE id = ? AND status = 'starting'`
      )
      .run(processId, timestamp, runId);
    assertRunTransitionChanged(result.changes, runId, 'starting', 'running');
    return this.requireRun(runId);
  }

  markRunStopping(runId: string, stopReason: string): TerminalRunRecordDto {
    const result = this.#db
      .prepare(
        `UPDATE terminal_runs
         SET status = 'stopping', stop_reason = ?
         WHERE id = ? AND status IN ('starting', 'running')`
      )
      .run(stopReason, runId);
    assertRunTransitionChanged(
      result.changes,
      runId,
      'starting|running',
      'stopping'
    );
    return this.requireRun(runId);
  }

  markRunsStopping(
    runs: ReadonlyArray<{
      runId: string;
      stopReason: string;
    }>
  ): TerminalRunRecordDto[] {
    const apply = this.#db.transaction(() => {
      const statement = this.#db.prepare(
        `UPDATE terminal_runs
         SET status = 'stopping', stop_reason = ?
         WHERE id = ?
           AND status IN ('starting', 'running', 'stopping')`
      );
      return runs.map(({ runId, stopReason }) => {
        const result = statement.run(stopReason, runId);
        assertRunTransitionChanged(
          result.changes,
          runId,
          'starting|running|stopping',
          'stopping'
        );
        return this.requireRun(runId);
      });
    });
    return apply();
  }

  readPromptComposer(
    sessionId: string,
    historyLimit: number
  ): PromptComposerSnapshot {
    this.getSession(sessionId);
    const draft = this.#db
      .prepare(
        `SELECT content, updated_at
         FROM prompt_drafts
         WHERE session_id = ?`
      )
      .get(sessionId) as
      | { content: string; updated_at: string }
      | undefined;
    const history = this.#db
      .prepare(
        `SELECT id, session_id, run_id, content, created_at
         FROM prompt_history
         WHERE session_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(sessionId, historyLimit) as PromptHistoryRow[];

    return {
      sessionId,
      draft:
        draft === undefined
          ? { content: '', updatedAt: null }
          : {
              content: draft.content,
              updatedAt: draft.updated_at
            },
      history: history.map(mapPromptHistoryRow)
    };
  }

  savePromptDraft(input: {
    sessionId: string;
    content: string;
    updatedAt: string;
  }): void {
    this.getSession(input.sessionId);
    const persist = this.#db.transaction(() => {
      if (input.content.length === 0) {
        this.#db
          .prepare(
            'DELETE FROM prompt_drafts WHERE session_id = ?'
          )
          .run(input.sessionId);
        return;
      }
      this.#db
        .prepare(
          `INSERT INTO prompt_drafts (
             session_id, content, updated_at
           ) VALUES (?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             content = excluded.content,
             updated_at = excluded.updated_at`
        )
        .run(
          input.sessionId,
          input.content,
          input.updatedAt
        );
    });
    persist();
  }

  findPromptHistoryEntry(
    submissionId: string
  ): PromptHistoryEntry | null {
    const row = this.#db
      .prepare(
        `SELECT id, session_id, run_id, content, created_at
         FROM prompt_history
         WHERE id = ?`
      )
      .get(submissionId) as PromptHistoryRow | undefined;
    return row === undefined ? null : mapPromptHistoryRow(row);
  }

  recordPromptDelivery(input: {
    submissionId: string;
    sessionId: string;
    runId: string;
    content: string;
    createdAt: string;
  }): void {
    const persist = this.#db.transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO prompt_history (
             id, session_id, run_id, content, created_at
           ) VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          input.submissionId,
          input.sessionId,
          input.runId,
          input.content,
          input.createdAt
        );
      this.#db
        .prepare(
          'DELETE FROM prompt_drafts WHERE session_id = ?'
        )
        .run(input.sessionId);
    });
    persist();
  }

  markRunTerminal(
    runId: string,
    input: {
      status: Extract<RunStatus, 'exited' | 'failed' | 'interrupted'>;
      exitCode?: number | null;
      signal?: number | null;
      stopReason?: string | null;
    }
  ): TerminalRunRecordDto {
    const timestamp = nowIso();
    const result = this.#db
      .prepare(
        `UPDATE terminal_runs
         SET status = ?,
             ended_at = ?,
             exit_code = ?,
             signal = ?,
              stop_reason = COALESCE(?, stop_reason)
         WHERE id = ?
           AND status IN ('starting', 'running', 'stopping')`
      )
      .run(
        input.status,
        timestamp,
        input.exitCode ?? null,
        input.signal ?? null,
        input.stopReason ?? null,
        runId
      );
    assertRunTransitionChanged(
      result.changes,
      runId,
      'starting|running|stopping',
      input.status
    );
    return this.requireRun(runId);
  }

  getRun(runId: string): TerminalRunRecordDto | null {
    const row = this.#db
      .prepare('SELECT * FROM terminal_runs WHERE id = ?')
      .get(runId) as RunRow | undefined;
    return row === undefined ? null : mapRun(row);
  }

  requireRun(runId: string): TerminalRunRecordDto {
    const run = this.getRun(runId);
    if (run === null) {
      throw new PersistenceError(
        'INTERNAL_ERROR',
        `Unknown terminal run: ${runId}`
      );
    }
    return run;
  }

  isActiveStatus(status: RunStatus): boolean {
    return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
  }
}

interface PromptHistoryRow {
  id: string;
  session_id: string;
  run_id: string;
  content: string;
  created_at: string;
}

function mapPromptHistoryRow(
  row: PromptHistoryRow
): PromptHistoryEntry {
  return {
    submissionId: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    content: row.content,
    createdAt: row.created_at
  };
}

interface WorkspaceRow {
  id: string;
  name: string;
  cwd: string;
  root_path_key: string;
  default_shell_profile_id: string | null;
  default_agent_type: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  id: string;
  workspace_id: string;
  title: string;
  cwd: string;
  shell_profile_id: string;
  command: string | null;
  args_json: string | null;
  agent_type: string;
  terminal_appearance: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  session_id: string;
  status: string;
  process_id: number | null;
  started_at: string | null;
  ended_at: string | null;
  exit_code: number | null;
  signal: number | null;
  stop_reason: string | null;
  created_at: string;
}

function mapWorkspace(row: WorkspaceRow): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    cwd: row.cwd,
    defaultShellProfileId:
      (row.default_shell_profile_id as ShellProfileId | null) ?? null,
    defaultAgentType: (row.default_agent_type as AgentType | null) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapSession(row: SessionRow): SessionDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    cwd: row.cwd,
    shellProfileId: row.shell_profile_id as ShellProfileId,
    command: row.command,
    args:
      row.args_json === null
        ? null
        : (JSON.parse(row.args_json) as string[]),
    agentType: row.agent_type as AgentType,
    terminalAppearance: row.terminal_appearance as TerminalAppearance,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapRun(row: RunRow): TerminalRunRecordDto {
  return {
    id: row.id,
    sessionId: row.session_id,
    status: row.status as RunStatus,
    processId: row.process_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    exitCode: row.exit_code,
    signal: row.signal,
    stopReason: row.stop_reason,
    createdAt: row.created_at
  };
}

function normalizeWorkspaceName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new PersistenceError(
      'INVALID_WORKSPACE_NAME',
      'Workspace name must not be empty'
    );
  }
  return trimmed;
}

function resolveAndAssertWorkspaceRoot(rootPath: string): string {
  const trimmed = rootPath.trim();
  if (trimmed.length === 0) {
    throw new PersistenceError(
      'INVALID_WORKSPACE_ROOT',
      'Workspace root path must not be empty'
    );
  }
  if (!path.isAbsolute(trimmed)) {
    throw new PersistenceError(
      'INVALID_WORKSPACE_ROOT',
      `Workspace root path must be absolute: ${trimmed}`
    );
  }
  const resolved = path.resolve(trimmed);
  try {
    const info = fs.statSync(resolved);
    if (!info.isDirectory()) {
      throw new PersistenceError(
        'INVALID_WORKSPACE_ROOT',
        `Workspace root is not a directory: ${resolved}`
      );
    }
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch (cause) {
    if (cause instanceof PersistenceError) {
      throw cause;
    }
    throw new PersistenceError(
      'INVALID_WORKSPACE_ROOT',
      `Workspace root is missing or inaccessible: ${resolved}`,
      { cause }
    );
  }
  return resolved;
}

function resolveAndAssertSessionCwd(cwd: string): string {
  const resolved = path.resolve(cwd);
  try {
    const info = fs.statSync(resolved);
    if (!info.isDirectory()) {
      throw new PersistenceError(
        'INVALID_CWD',
        `Working directory is not a directory: ${resolved}`
      );
    }
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch (cause) {
    if (cause instanceof PersistenceError) {
      throw cause;
    }
    throw new PersistenceError(
      'INVALID_CWD',
      `Working directory is missing or inaccessible: ${resolved}`,
      { cause }
    );
  }
  return resolved;
}

export function probeRootHealth(cwd: string): RootHealth {
  try {
    const info = fs.statSync(cwd);
    if (!info.isDirectory()) {
      return {
        state: 'unavailable',
        detail: `Workspace root is not a directory: ${cwd}`
      };
    }
    fs.accessSync(cwd, fs.constants.R_OK);
    return { state: 'available' };
  } catch (cause) {
    return {
      state: 'unavailable',
      detail: `Workspace root is missing or inaccessible: ${cwd}${
        cause instanceof Error ? ` (${cause.message})` : ''
      }`
    };
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function countRows(
  database: SqliteDatabase,
  table:
    | 'sessions'
    | 'terminal_runs'
    | 'layouts'
    | 'prompt_drafts'
    | 'prompt_history'
): number {
  const row = database
    .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count: number } | undefined;
  if (row === undefined || !Number.isSafeInteger(row.count) || row.count < 0) {
    throw new PersistenceError(
      'INTERNAL_ERROR',
      `Could not count ${table} before startup Session cleanup`
    );
  }
  return row.count;
}

function assertRunTransitionChanged(
  changes: number,
  runId: string,
  from: string,
  to: string
): void {
  if (changes === 0) {
    throw new PersistenceError(
      'INTERNAL_ERROR',
      `Cannot transition run ${runId} from ${from} to ${to}`
    );
  }
}

function toPersistenceLayoutError(cause: unknown): PersistenceError {
  if (cause instanceof PersistenceError) {
    return cause;
  }
  if (cause instanceof LayoutTreeError) {
    return new PersistenceError(cause.code, cause.message, { cause });
  }
  return new PersistenceError(
    'INVALID_LAYOUT',
    cause instanceof Error ? cause.message : String(cause),
    { cause }
  );
}

function toPersistedLayoutError(
  cause: unknown,
  workspaceId: string
): PersistenceError {
  if (cause instanceof PersistenceError) {
    return cause;
  }
  if (cause instanceof LayoutTreeError) {
    return new PersistenceError(
      cause.code,
      `Workspace ${workspaceId} layout is invalid: ${cause.message}`,
      { cause }
    );
  }
  return new PersistenceError(
    'INVALID_LAYOUT',
    `Workspace ${workspaceId} layout is invalid: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}
