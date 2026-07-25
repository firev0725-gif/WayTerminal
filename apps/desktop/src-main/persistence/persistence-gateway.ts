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
import type {
  AgentType,
  RunStatus,
  PersistenceErrorCode,
  SessionDto,
  SessionSummaryDto,
  TerminalRunRecordDto,
  WorkspaceDto
} from '../../src-shared/persistence-contract';
import type { ShellProfileId } from '../../src-shared/shell-profiles';

import {
  openDatabase,
  openMemoryDatabase,
  type SqliteDatabase
} from './database';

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

export interface BootstrapSnapshot {
  workspace: WorkspaceDto;
  sessions: SessionSummaryDto[];
  /** Null only when the workspace has zero Sessions. */
  layout: WorkspaceLayout | null;
  interruptedRunCount: number;
}

export interface PersistenceGatewayOptions {
  databasePath?: string;
  defaultWorkspaceCwd: string;
  defaultWorkspaceName?: string;
  memory?: boolean;
}

export class PersistenceGateway {
  readonly #db: SqliteDatabase;
  #initialized = false;
  #startupInterruptedRunCount = 0;

  constructor(private readonly options: PersistenceGatewayOptions) {
    this.#db = options.memory
      ? openMemoryDatabase()
      : openDatabase(
          options.databasePath ??
            path.join(options.defaultWorkspaceCwd, 'wayterminal.sqlite')
        );
  }

  get database(): SqliteDatabase {
    return this.#db;
  }

  close(): void {
    this.#db.close();
  }

  initialize(): BootstrapSnapshot {
    if (!this.#initialized) {
      let interruptedRunCount = 0;
      const initialize = this.#db.transaction(() => {
        interruptedRunCount = this.#interruptUncleanRuns();
        this.ensureDefaultWorkspace();
      });
      initialize();
      this.#startupInterruptedRunCount = interruptedRunCount;
      this.#initialized = true;
    }
    return this.#readBootstrapSnapshot();
  }

  bootstrap(): BootstrapSnapshot {
    if (!this.#initialized) {
      throw new PersistenceError(
        'INTERNAL_ERROR',
        'PersistenceGateway must be initialized before bootstrap'
      );
    }
    return this.#readBootstrapSnapshot();
  }

  #readBootstrapSnapshot(): BootstrapSnapshot {
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const layout = this.resolveWorkspaceLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );
    return {
      workspace,
      sessions,
      layout,
      interruptedRunCount: this.#startupInterruptedRunCount
    };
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

  getPrimaryWorkspace(): WorkspaceDto {
    const existing = this.#db
      .prepare(
        'SELECT * FROM workspaces ORDER BY created_at ASC LIMIT 1'
      )
      .get() as WorkspaceRow | undefined;
    if (existing === undefined) {
      throw new PersistenceError(
        'INTERNAL_ERROR',
        'No workspace exists; call bootstrap first'
      );
    }
    return mapWorkspace(existing);
  }

  ensureDefaultWorkspace(): WorkspaceDto {
    const existing = this.#db
      .prepare(
        'SELECT * FROM workspaces ORDER BY created_at ASC LIMIT 1'
      )
      .get() as WorkspaceRow | undefined;

    if (existing !== undefined) {
      return mapWorkspace(existing);
    }

    const cwd = path.resolve(this.options.defaultWorkspaceCwd);
    assertDirectory(cwd);
    const timestamp = nowIso();
    const workspace: WorkspaceDto = {
      id: randomUUID(),
      name:
        this.options.defaultWorkspaceName ??
        (path.basename(cwd) || 'Workspace'),
      cwd,
      defaultShellProfileId: DEFAULT_SHELL_PROFILE_ID,
      defaultAgentType: 'none',
      createdAt: timestamp,
      updatedAt: timestamp
    };

    this.#db
      .prepare(
        `INSERT INTO workspaces (
          id, name, cwd, default_shell_profile_id, default_agent_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        workspace.id,
        workspace.name,
        workspace.cwd,
        workspace.defaultShellProfileId,
        workspace.defaultAgentType,
        workspace.createdAt,
        workspace.updatedAt
      );

    this.createSession({
      workspaceId: workspace.id,
      title: 'Shell',
      cwd: workspace.cwd,
      shellProfileId: DEFAULT_SHELL_PROFILE_ID,
      agentType: 'none'
    });

    return workspace;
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

  splitLayout(input: {
    targetSessionId: string;
    newSessionId: string;
    direction: SplitDirection;
    placeNew?: 'first' | 'second';
    ratio?: number;
  }): WorkspaceLayout {
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const known = new Set(sessions.map((item) => item.session.id));
    this.getSession(input.targetSessionId);
    this.getSession(input.newSessionId);

    const current = this.#requireLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = splitPane(current, input, known);
      return this.saveLayout(workspace.id, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  /**
   * Atomically create a Session and split it into the layout.
   * Failure rolls back both the Session row and any layout write.
   */
  createSessionAndSplit(input: {
    title: string;
    cwd: string;
    shellProfileId: ShellProfileId;
    targetSessionId: string;
    direction: SplitDirection;
    placeNew?: 'first' | 'second';
    ratio?: number;
    agentType?: AgentType;
  }): { session: SessionDto; layout: WorkspaceLayout } {
    const workspace = this.getPrimaryWorkspace();
    const apply = this.#db.transaction(() => {
      const before = this.listSessionSummaries(workspace.id);
      this.#requireLayout(
        workspace.id,
        before.map((item) => item.session.id)
      );
      this.getSession(input.targetSessionId);

      const session = this.createSession({
        workspaceId: workspace.id,
        title: input.title,
        cwd: input.cwd,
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
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = closePane(current, sessionId, known);
      return this.saveLayout(workspace.id, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  setActiveLayoutSession(sessionId: string): WorkspaceLayout {
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const known = new Set(sessions.map((item) => item.session.id));
    this.getSession(sessionId);
    const current = this.#requireLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = setActiveSession(current, sessionId, known);
      return this.saveLayout(workspace.id, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  setLayoutSplitRatio(path: SplitPath, ratio: number): WorkspaceLayout {
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const known = new Set(sessions.map((item) => item.session.id));
    const current = this.#requireLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = setSplitRatioAtPath(current, path, ratio, known);
      return this.saveLayout(workspace.id, next);
    } catch (cause) {
      throw toPersistenceLayoutError(cause);
    }
  }

  assignLayoutPane(input: {
    targetSessionId: string;
    sessionId: string;
  }): WorkspaceLayout {
    const workspace = this.getPrimaryWorkspace();
    const sessions = this.listSessionSummaries(workspace.id);
    const known = new Set(sessions.map((item) => item.session.id));
    this.getSession(input.targetSessionId);
    this.getSession(input.sessionId);
    const current = this.#requireLayout(
      workspace.id,
      sessions.map((item) => item.session.id)
    );

    try {
      const next = assignPaneSession(current, input, known);
      return this.saveLayout(workspace.id, next);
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
    command?: string | null;
    args?: string[] | null;
  }): SessionDto {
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
    command?: string | null;
    args?: string[] | null;
  }): SessionDto {
    const cwd = path.resolve(input.cwd);
    assertDirectory(cwd);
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
      createdAt: timestamp,
      updatedAt: timestamp
    };

    this.#db
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, cwd, shell_profile_id, command, args_json, agent_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

interface WorkspaceRow {
  id: string;
  name: string;
  cwd: string;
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

function assertDirectory(cwd: string): void {
  try {
    const info = fs.statSync(cwd);
    if (!info.isDirectory()) {
      throw new PersistenceError(
        'INVALID_CWD',
        `Working directory is not a directory: ${cwd}`
      );
    }
  } catch (cause) {
    if (cause instanceof PersistenceError) {
      throw cause;
    }
    throw new PersistenceError(
      'INVALID_CWD',
      `Working directory is missing or inaccessible: ${cwd}`,
      { cause }
    );
  }
}

function assertRunTransitionChanged(
  changes: number,
  runId: string,
  expectedStatus: string,
  nextStatus: RunStatus
): void {
  if (changes !== 1) {
    throw new PersistenceError(
      'INTERNAL_ERROR',
      `Cannot transition run ${runId} from ${expectedStatus} to ${nextStatus}`
    );
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function toPersistenceLayoutError(
  cause: unknown,
  workspaceId?: string
): PersistenceError {
  if (cause instanceof PersistenceError) {
    return cause;
  }
  if (cause instanceof LayoutTreeError) {
    return new PersistenceError(cause.code, cause.message, { cause });
  }
  const suffix =
    workspaceId === undefined ? '' : ` for workspace ${workspaceId}`;
  return new PersistenceError(
    'INVALID_LAYOUT',
    `Invalid workspace layout${suffix}: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}

function toPersistedLayoutError(
  cause: unknown,
  workspaceId: string
): PersistenceError {
  if (
    cause instanceof PersistenceError &&
    cause.code === 'INVALID_LAYOUT'
  ) {
    return cause;
  }
  return new PersistenceError(
    'INVALID_LAYOUT',
    `Invalid persisted workspace layout for workspace ${workspaceId}: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
    { cause }
  );
}
