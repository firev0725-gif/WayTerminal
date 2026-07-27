import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { openDatabase } from '../src-main/persistence/database';
import { SCHEMA_VERSION } from '../src-main/persistence/migrations';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('persistence database', () => {
  test('migration 4 adds durable Prompt drafts and correlated history', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-prompt-migration-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');

    const database = openDatabase(databasePath);
    const version = database
      .prepare(
        'SELECT MAX(version) AS version FROM schema_migrations'
      )
      .get() as { version: number };
    const tables = database
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name LIKE 'prompt_%'
         ORDER BY name ASC`
      )
      .all() as Array<{ name: string }>;
    const indexes = database
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND tbl_name = 'prompt_history'
         ORDER BY name ASC`
      )
      .all() as Array<{ name: string }>;
    database.close();

    expect(version.version).toBe(SCHEMA_VERSION);
    expect(tables).toEqual([
      { name: 'prompt_drafts' },
      { name: 'prompt_history' }
    ]);
    expect(indexes).toContainEqual({
      name: 'idx_prompt_history_session_created'
    });
  });

  test('migration 4 preserves schema-v3 identity and Active Workspace state', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-prompt-identity-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const runId = '33333333-3333-4333-8333-333333333333';
    const layoutJson = JSON.stringify({
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    });
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (3, '2026-07-25T00:00:00.000Z');
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        cwd TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL
      );
      CREATE TABLE terminal_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE layouts (
        workspace_id TEXT PRIMARY KEY NOT NULL,
        layout_json TEXT NOT NULL
      );
      CREATE TABLE app_state (
        id INTEGER PRIMARY KEY,
        active_workspace_id TEXT
      );
    `);
    seeded
      .prepare(
        'INSERT INTO workspaces (id, cwd) VALUES (?, ?)'
      )
      .run(workspaceId, directory);
    seeded
      .prepare(
        'INSERT INTO sessions (id, workspace_id) VALUES (?, ?)'
      )
      .run(sessionId, workspaceId);
    seeded
      .prepare(
        `INSERT INTO terminal_runs (id, session_id, status)
         VALUES (?, ?, 'exited')`
      )
      .run(runId, sessionId);
    seeded
      .prepare(
        `INSERT INTO layouts (workspace_id, layout_json)
         VALUES (?, ?)`
      )
      .run(workspaceId, layoutJson);
    seeded
      .prepare(
        `INSERT INTO app_state (id, active_workspace_id)
         VALUES (1, ?)`
      )
      .run(workspaceId);
    seeded.close();

    const upgraded = openDatabase(databasePath);
    const identity = upgraded
      .prepare(
        `SELECT
           w.id AS workspace_id,
           s.id AS session_id,
           r.id AS run_id,
           l.layout_json,
           a.active_workspace_id
         FROM workspaces w
         JOIN sessions s ON s.workspace_id = w.id
         JOIN terminal_runs r ON r.session_id = s.id
         JOIN layouts l ON l.workspace_id = w.id
         JOIN app_state a ON a.id = 1`
      )
      .get() as {
      workspace_id: string;
      session_id: string;
      run_id: string;
      layout_json: string;
      active_workspace_id: string;
    };
    const version = upgraded
      .prepare(
        'SELECT MAX(version) AS version FROM schema_migrations'
      )
      .get() as { version: number };
    upgraded.close();

    expect(version.version).toBe(SCHEMA_VERSION);
    expect(identity).toEqual({
      workspace_id: workspaceId,
      session_id: sessionId,
      run_id: runId,
      layout_json: layoutJson,
      active_workspace_id: workspaceId
    });
  });

  test('migration 5 adds terminal_appearance defaulting existing Sessions to follow-app', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-appearance-migration-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');

    const seeded = openDatabase(databasePath);
    const workspaceId = '44444444-4444-4444-8444-444444444444';
    const sessionId = '55555555-5555-4555-8555-555555555555';
    seeded
      .prepare(
        `INSERT INTO workspaces (
           id, name, cwd, root_path_key, default_shell_profile_id,
           default_agent_type, created_at, updated_at
         ) VALUES (?, 'w', ?, ?, NULL, NULL, '2026-07-25T00:00:00.000Z', '2026-07-25T00:00:00.000Z')`
      )
      .run(workspaceId, directory, directory.toLowerCase());
    seeded
      .prepare(
        `INSERT INTO sessions (
           id, workspace_id, title, cwd, shell_profile_id, command, args_json,
           agent_type, created_at, updated_at
         ) VALUES (?, ?, 't', ?, 'powershell-7', NULL, NULL, 'none',
                   '2026-07-25T00:00:00.000Z', '2026-07-25T00:00:00.000Z')`
      )
      .run(sessionId, workspaceId, directory);
    const backfilled = seeded
      .prepare(
        'SELECT terminal_appearance FROM sessions WHERE id = ?'
      )
      .get(sessionId) as { terminal_appearance: string };

    // The CHECK must reject an unknown palette instead of letting the
    // Renderer discover it at hydration time.
    expect(() =>
      seeded
        .prepare(
          'UPDATE sessions SET terminal_appearance = ? WHERE id = ?'
        )
        .run('solarized', sessionId)
    ).toThrow();
    seeded
      .prepare('UPDATE sessions SET terminal_appearance = ? WHERE id = ?')
      .run('dark', sessionId);
    const pinned = seeded
      .prepare(
        'SELECT terminal_appearance FROM sessions WHERE id = ?'
      )
      .get(sessionId) as { terminal_appearance: string };
    seeded.close();

    expect(backfilled.terminal_appearance).toBe('follow-app');
    expect(pinned.terminal_appearance).toBe('dark');
  });

  test('migration 4 rolls back atomically without deleting schema-v3 data', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-prompt-rollback-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (3, '2026-07-25T00:00:00.000Z');
      CREATE TABLE sessions (id TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE terminal_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL
      );
      CREATE TABLE prompt_drafts (marker TEXT NOT NULL);
      INSERT INTO prompt_drafts (marker) VALUES ('preserve-me');
    `);
    seeded.close();

    expect(() => openDatabase(databasePath)).toThrow(
      expect.objectContaining({
        name: 'DatabaseError',
        code: 'MIGRATION_FAILED'
      })
    );

    const inspected = new Database(databasePath, {
      readonly: true
    });
    const version = inspected
      .prepare(
        'SELECT MAX(version) AS version FROM schema_migrations'
      )
      .get() as { version: number };
    const marker = inspected
      .prepare('SELECT marker FROM prompt_drafts')
      .get() as { marker: string };
    const historyTable = inspected
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sqlite_master
         WHERE type = 'table' AND name = 'prompt_history'`
      )
      .get() as { count: number };
    inspected.close();

    expect(version.version).toBe(3);
    expect(marker.marker).toBe('preserve-me');
    expect(historyTable.count).toBe(0);
  });

  test('migration 2 deterministically seeds one layout when earliest Session timestamps tie', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-migration-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const tiedSessionId = '33333333-3333-4333-8333-333333333333';
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (1, '2026-07-24T00:00:00.000Z');
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        default_shell_profile_id TEXT,
        default_agent_type TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        shell_profile_id TEXT NOT NULL,
        command TEXT,
        args_json TEXT,
        agent_type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE terminal_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        process_id INTEGER,
        started_at TEXT,
        ended_at TEXT,
        exit_code INTEGER,
        signal INTEGER,
        stop_reason TEXT,
        created_at TEXT NOT NULL
      );
    `);
    seeded
      .prepare(
        `INSERT INTO workspaces (
          id, name, cwd, default_shell_profile_id, default_agent_type, created_at, updated_at
        ) VALUES (?, 'W', ?, NULL, NULL, ?, ?)`
      )
      .run(workspaceId, directory, '2026-07-24T00:00:00.000Z', '2026-07-24T00:00:00.000Z');
    seeded
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, cwd, shell_profile_id, command, args_json, agent_type, created_at, updated_at
        ) VALUES (?, ?, 'Shell', ?, 'powershell-7', NULL, NULL, 'none', ?, ?)`
      )
      .run(
        sessionId,
        workspaceId,
        directory,
        '2026-07-24T00:00:00.000Z',
        '2026-07-24T00:00:00.000Z'
      );
    seeded
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, cwd, shell_profile_id, command, args_json, agent_type, created_at, updated_at
        ) VALUES (?, ?, 'Tied shell', ?, 'powershell-7', NULL, NULL, 'none', ?, ?)`
      )
      .run(
        tiedSessionId,
        workspaceId,
        directory,
        '2026-07-24T00:00:00.000Z',
        '2026-07-24T00:00:00.000Z'
      );
    seeded.close();

    const upgraded = openDatabase(databasePath);
    const layout = upgraded
      .prepare('SELECT layout_json FROM layouts WHERE workspace_id = ?')
      .get(workspaceId) as { layout_json: string };
    const version = upgraded
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    const layoutCount = upgraded
      .prepare('SELECT COUNT(*) AS count FROM layouts WHERE workspace_id = ?')
      .get(workspaceId) as { count: number };
    const workspace = upgraded
      .prepare(
        'SELECT root_path_key FROM workspaces WHERE id = ?'
      )
      .get(workspaceId) as { root_path_key: string };
    const appState = upgraded
      .prepare(
        'SELECT active_workspace_id FROM app_state WHERE id = 1'
      )
      .get() as { active_workspace_id: string };
    upgraded.close();

    expect(version.version).toBe(SCHEMA_VERSION);
    expect(layoutCount.count).toBe(1);
    expect(JSON.parse(layout.layout_json)).toEqual({
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    });
    expect(workspace.root_path_key.length).toBeGreaterThan(0);
    expect(appState.active_workspace_id).toBe(workspaceId);
  });

  test('migration 3 fails atomically when normalized Workspace roots collide', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-migration-collide-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    const firstId = '11111111-1111-4111-8111-111111111111';
    const secondId = '22222222-2222-4222-8222-222222222222';
    const sharedCwd = directory;
    const equivalentCwd = `${directory.toLocaleUpperCase()}${path.sep}`;
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (2, '2026-07-25T00:00:00.000Z');
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        default_shell_profile_id TEXT,
        default_agent_type TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        shell_profile_id TEXT NOT NULL,
        command TEXT,
        args_json TEXT,
        agent_type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE terminal_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        process_id INTEGER,
        started_at TEXT,
        ended_at TEXT,
        exit_code INTEGER,
        signal INTEGER,
        stop_reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE layouts (
        workspace_id TEXT PRIMARY KEY NOT NULL,
        layout_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const insertWorkspace = seeded.prepare(
      `INSERT INTO workspaces (
        id, name, cwd, default_shell_profile_id, default_agent_type, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, NULL, ?, ?)`
    );
    insertWorkspace.run(
      firstId,
      'A',
      sharedCwd,
      '2026-07-25T00:00:00.000Z',
      '2026-07-25T00:00:00.000Z'
    );
    insertWorkspace.run(
      secondId,
      'B',
      equivalentCwd,
      '2026-07-25T00:00:01.000Z',
      '2026-07-25T00:00:01.000Z'
    );
    seeded.close();

    expect(() => openDatabase(databasePath)).toThrow(
      expect.objectContaining({
        name: 'DatabaseError',
        code: 'MIGRATION_FAILED',
        message: expect.stringContaining('collide')
      })
    );

    const inspected = new Database(databasePath, { readonly: true });
    const version = inspected
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    const hasRootKey = inspected
      .prepare(
        `SELECT COUNT(*) AS count FROM pragma_table_info('workspaces')
         WHERE name = 'root_path_key'`
      )
      .get() as { count: number };
    inspected.close();
    expect(version.version).toBe(2);
    expect(hasRootKey.count).toBe(0);
  });

  test('migration 3 preserves schema-v2 Workspace, Session, Run, and layout identity', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-migration-identity-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const sessionId = '22222222-2222-4222-8222-222222222222';
    const runId = '33333333-3333-4333-8333-333333333333';
    const timestamp = '2026-07-25T00:00:00.000Z';
    const layout = {
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    };
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (2, '${timestamp}');
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        default_shell_profile_id TEXT,
        default_agent_type TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        shell_profile_id TEXT NOT NULL,
        command TEXT,
        args_json TEXT,
        agent_type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE terminal_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        process_id INTEGER,
        started_at TEXT,
        ended_at TEXT,
        exit_code INTEGER,
        signal INTEGER,
        stop_reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE layouts (
        workspace_id TEXT PRIMARY KEY NOT NULL,
        layout_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    seeded
      .prepare(
        `INSERT INTO workspaces (
          id, name, cwd, default_shell_profile_id, default_agent_type,
          created_at, updated_at
        ) VALUES (?, 'Legacy', ?, 'powershell-7', 'none', ?, ?)`
      )
      .run(workspaceId, directory, timestamp, timestamp);
    seeded
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, cwd, shell_profile_id, command,
          args_json, agent_type, created_at, updated_at
        ) VALUES (?, ?, 'Legacy Shell', ?, 'powershell-7', NULL, NULL,
          'none', ?, ?)`
      )
      .run(sessionId, workspaceId, directory, timestamp, timestamp);
    seeded
      .prepare(
        `INSERT INTO terminal_runs (
          id, session_id, status, process_id, started_at, ended_at,
          exit_code, signal, stop_reason, created_at
        ) VALUES (?, ?, 'exited', 4242, ?, ?, 0, NULL,
          'renderer-request', ?)`
      )
      .run(runId, sessionId, timestamp, timestamp, timestamp);
    seeded
      .prepare(
        `INSERT INTO layouts (
          workspace_id, layout_json, updated_at
        ) VALUES (?, ?, ?)`
      )
      .run(workspaceId, JSON.stringify(layout), timestamp);
    seeded.close();

    const upgraded = openDatabase(databasePath);
    const workspace = upgraded
      .prepare('SELECT id, cwd FROM workspaces WHERE id = ?')
      .get(workspaceId) as { id: string; cwd: string };
    const session = upgraded
      .prepare('SELECT id, workspace_id FROM sessions WHERE id = ?')
      .get(sessionId) as { id: string; workspace_id: string };
    const run = upgraded
      .prepare('SELECT id, session_id, status FROM terminal_runs WHERE id = ?')
      .get(runId) as { id: string; session_id: string; status: string };
    const persistedLayout = upgraded
      .prepare(
        'SELECT workspace_id, layout_json FROM layouts WHERE workspace_id = ?'
      )
      .get(workspaceId) as {
      workspace_id: string;
      layout_json: string;
    };
    const appState = upgraded
      .prepare('SELECT active_workspace_id FROM app_state WHERE id = 1')
      .get() as { active_workspace_id: string };
    upgraded.close();

    expect(workspace).toEqual({ id: workspaceId, cwd: directory });
    expect(session).toEqual({
      id: sessionId,
      workspace_id: workspaceId
    });
    expect(run).toEqual({
      id: runId,
      session_id: sessionId,
      status: 'exited'
    });
    expect(persistedLayout.workspace_id).toBe(workspaceId);
    expect(JSON.parse(persistedLayout.layout_json)).toEqual(layout);
    expect(appState.active_workspace_id).toBe(workspaceId);
  });

  test('a newer schema fails without rebuilding or deleting user data', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'wayterminal-migration-')
    );
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'wayterminal.sqlite');
    const seeded = new Database(databasePath);
    seeded.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at)
      VALUES (999, '2026-07-24T00:00:00.000Z');
      CREATE TABLE user_marker (value TEXT NOT NULL);
      INSERT INTO user_marker (value) VALUES ('preserve-me');
    `);
    seeded.close();

    expect(() => openDatabase(databasePath)).toThrow(
      expect.objectContaining({
        name: 'DatabaseError',
        code: 'MIGRATION_FAILED',
        message: expect.stringContaining('newer than supported')
      })
    );

    const inspected = new Database(databasePath, { readonly: true });
    const marker = inspected
      .prepare('SELECT value FROM user_marker')
      .get() as { value: string };
    inspected.close();
    expect(marker.value).toBe('preserve-me');
  });
});
