import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import {
  MIGRATION_1_SQL,
  MIGRATION_2_SEED_LAYOUTS_SQL,
  MIGRATION_2_SQL,
  MIGRATION_3_APP_STATE_SQL,
  MIGRATION_3_WORKSPACES_REBUILD_SQL,
  MIGRATION_4_SQL,
  MIGRATION_5_SQL,
  SCHEMA_VERSION
} from './migrations';
import { normalizeRootPathKey } from './path-normalization';

export type SqliteDatabase = Database.Database;

export class DatabaseError extends Error {
  constructor(
    readonly code: 'DATABASE_OPEN_FAILED' | 'MIGRATION_FAILED',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'DatabaseError';
  }
}

export function openDatabase(databasePath: string): SqliteDatabase {
  let db: SqliteDatabase | undefined;
  try {
    const directory = path.dirname(databasePath);
    fs.mkdirSync(directory, { recursive: true });
    db = new Database(databasePath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    migrate(db);
    return db;
  } catch (cause) {
    let closeCause: unknown;
    if (db !== undefined) {
      try {
        db.close();
      } catch (error) {
        closeCause = error;
      }
    }
    const error =
      cause instanceof DatabaseError
        ? cause
        : new DatabaseError(
            'DATABASE_OPEN_FAILED',
            `Failed to open WayTerminal database at ${databasePath}: ${describeError(cause)}`,
            { cause }
          );
    if (closeCause === undefined) {
      throw error;
    }
    throw new DatabaseError(
      error.code,
      `${error.message}; additionally failed to close the database handle: ${describeError(closeCause)}`,
      {
        cause: new AggregateError(
          [error, closeCause],
          'Database open and cleanup both failed'
        )
      }
    );
  }
}

export function openMemoryDatabase(): SqliteDatabase {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: SqliteDatabase): void {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const row = db
      .prepare(
        'SELECT MAX(version) AS version FROM schema_migrations'
      )
      .get() as { version: number | null };

    const current = row.version ?? 0;
    if (current > SCHEMA_VERSION) {
      throw new DatabaseError(
        'MIGRATION_FAILED',
        `Database schema version ${current} is newer than supported version ${SCHEMA_VERSION}`
      );
    }

    if (current < 1) {
      const apply = db.transaction(() => {
        db.exec(MIGRATION_1_SQL);
        db.prepare(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(1, new Date().toISOString());
      });
      apply();
    }

    const afterV1 = (
      db
        .prepare('SELECT MAX(version) AS version FROM schema_migrations')
        .get() as { version: number | null }
    ).version ?? 0;

    if (afterV1 < 2) {
      const apply = db.transaction(() => {
        db.exec(MIGRATION_2_SQL);
        db.exec(MIGRATION_2_SEED_LAYOUTS_SQL);
        db.prepare(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(2, new Date().toISOString());
      });
      apply();
    }

    const afterV2 = (
      db
        .prepare('SELECT MAX(version) AS version FROM schema_migrations')
        .get() as { version: number | null }
    ).version ?? 0;

    if (afterV2 < 3) {
      applyMigration3(db);
    }

    const afterV3 = (
      db
        .prepare(
          'SELECT MAX(version) AS version FROM schema_migrations'
        )
        .get() as { version: number | null }
    ).version ?? 0;

    if (afterV3 < 4) {
      const apply = db.transaction(() => {
        db.exec(MIGRATION_4_SQL);
        db.prepare(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(4, new Date().toISOString());
      });
      apply();
    }

    const afterV4 = (
      db
        .prepare(
          'SELECT MAX(version) AS version FROM schema_migrations'
        )
        .get() as { version: number | null }
    ).version ?? 0;

    if (afterV4 < 5) {
      const apply = db.transaction(() => {
        db.exec(MIGRATION_5_SQL);
        db.prepare(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(5, new Date().toISOString());
      });
      apply();
    }
  } catch (cause) {
    if (cause instanceof DatabaseError) {
      throw cause;
    }
    throw new DatabaseError(
      'MIGRATION_FAILED',
      `Database migration failed: ${describeError(cause)}`,
      { cause }
    );
  }
}

/**
 * Rebuild workspaces with root_path_key NOT NULL UNIQUE and seed app_state.
 * Colliding normalized roots fail and roll back the entire migration.
 */
function applyMigration3(db: SqliteDatabase): void {
  // Child tables reference workspaces(id). Rebuild requires deferred FK checks.
  db.pragma('foreign_keys = OFF');
  try {
    const apply = db.transaction(() => {
      const rows = db
        .prepare(
          `SELECT id, name, cwd, default_shell_profile_id, default_agent_type,
                  created_at, updated_at
           FROM workspaces
           ORDER BY created_at ASC, id ASC`
        )
        .all() as Array<{
        id: string;
        name: string;
        cwd: string;
        default_shell_profile_id: string | null;
        default_agent_type: string | null;
        created_at: string;
        updated_at: string;
      }>;

      const seenKeys = new Map<string, { id: string; cwd: string }>();
      const withKeys: Array<(typeof rows)[number] & { root_path_key: string }> =
        [];

      for (const row of rows) {
        let rootPathKey: string;
        try {
          rootPathKey = normalizeRootPathKey(row.cwd);
        } catch (cause) {
          throw new DatabaseError(
            'MIGRATION_FAILED',
            `Migration 3 failed: cannot normalize Workspace ${row.id} root "${row.cwd}": ${describeError(cause)}`,
            { cause }
          );
        }
        const prior = seenKeys.get(rootPathKey);
        if (prior !== undefined) {
          throw new DatabaseError(
            'MIGRATION_FAILED',
            `Migration 3 failed: normalized Workspace roots collide for key ${rootPathKey} (workspaces ${prior.id} cwd="${prior.cwd}" and ${row.id} cwd="${row.cwd}")`
          );
        }
        seenKeys.set(rootPathKey, { id: row.id, cwd: row.cwd });
        withKeys.push({ ...row, root_path_key: rootPathKey });
      }

      db.exec(MIGRATION_3_WORKSPACES_REBUILD_SQL);
      const insert = db.prepare(
        `INSERT INTO workspaces_v3 (
          id, name, cwd, root_path_key, default_shell_profile_id, default_agent_type,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of withKeys) {
        insert.run(
          row.id,
          row.name,
          row.cwd,
          row.root_path_key,
          row.default_shell_profile_id,
          row.default_agent_type,
          row.created_at,
          row.updated_at
        );
      }

      db.exec('DROP TABLE workspaces');
      db.exec('ALTER TABLE workspaces_v3 RENAME TO workspaces');

      db.exec(MIGRATION_3_APP_STATE_SQL);

      // One-time deterministic Active Workspace for non-empty catalogs only.
      // Runtime must never re-apply "pick earliest Workspace" as a fallback.
      if (withKeys.length > 0) {
        const activeId = withKeys[0]!.id;
        db.prepare(
          `INSERT INTO app_state (id, active_workspace_id) VALUES (1, ?)`
        ).run(activeId);
      } else {
        db.prepare(
          `INSERT INTO app_state (id, active_workspace_id) VALUES (1, NULL)`
        ).run();
      }

      db.prepare(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)'
      ).run(3, new Date().toISOString());
    });
    apply();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
