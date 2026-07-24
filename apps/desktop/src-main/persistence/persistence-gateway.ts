import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_SHELL_PROFILE_ID } from '../../src-shared/shell-profiles';
import type {
  AgentType,
  RunStatus,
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
    readonly code:
      | 'UNKNOWN_SESSION'
      | 'ACTIVE_RUN_EXISTS'
      | 'NO_ACTIVE_RUN'
      | 'INVALID_CWD'
      | 'INTERNAL_ERROR',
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
    return {
      workspace,
      sessions,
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

  /**
   * Deletes a Session and its Run history.
   * Fail-fast if a Run is still active — callers must Stop first.
   */
  closeSession(sessionId: string): void {
    this.getSession(sessionId);
    const active = this.findActiveRun(sessionId);
    if (active !== null) {
      throw new PersistenceError(
        'ACTIVE_RUN_EXISTS',
        `Cannot close session ${sessionId} while run ${active.id} is ${active.status}; stop the run first`
      );
    }

    const remove = this.#db.transaction(() => {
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
