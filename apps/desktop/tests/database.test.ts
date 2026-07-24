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
