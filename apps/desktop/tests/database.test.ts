import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { openDatabase } from '../src-main/persistence/database';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('persistence database', () => {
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
    upgraded.close();

    expect(version.version).toBe(2);
    expect(layoutCount.count).toBe(1);
    expect(JSON.parse(layout.layout_json)).toEqual({
      root: { type: 'pane', sessionId },
      activeSessionId: sessionId
    });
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
