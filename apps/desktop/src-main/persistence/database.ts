import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import {
  MIGRATION_1_SQL,
  MIGRATION_2_SEED_LAYOUTS_SQL,
  MIGRATION_2_SQL,
  SCHEMA_VERSION
} from './migrations';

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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
