export const SCHEMA_VERSION = 5;

/** Applied only when schema_migrations has no version 1 row. */
export const MIGRATION_1_SQL = `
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
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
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
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE INDEX idx_sessions_workspace_id ON sessions(workspace_id);
CREATE INDEX idx_terminal_runs_session_id ON terminal_runs(session_id);
CREATE INDEX idx_terminal_runs_status ON terminal_runs(status);
`;

/** WP4: Workspace split-tree layout (Session IDs only). */
export const MIGRATION_2_SQL = `
CREATE TABLE layouts (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  layout_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
);
`;

/**
 * One-time seed after creating `layouts`: every workspace that already has
 * Sessions gets a single-pane tree rooted at its earliest Session.
 * After this migration, a missing layout row with Sessions present is corruption.
 */
export const MIGRATION_2_SEED_LAYOUTS_SQL = `
INSERT INTO layouts (workspace_id, layout_json, updated_at)
SELECT
  s.workspace_id,
  '{"root":{"type":"pane","sessionId":"' || s.id || '"},"activeSessionId":"' || s.id || '"}',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM sessions s
WHERE s.id = (
  SELECT first_session.id
  FROM sessions first_session
  WHERE first_session.workspace_id = s.workspace_id
  ORDER BY first_session.created_at ASC, first_session.id ASC
  LIMIT 1
)
AND NOT EXISTS (
  SELECT 1 FROM layouts l WHERE l.workspace_id = s.workspace_id
);
`;

/**
 * WP4.5: rebuild workspaces with non-null unique root_path_key + app_state.
 * Applied in TypeScript (table rebuild + path key backfill) so collisions fail
 * the migration transaction instead of silently merging Workspaces.
 */
export const MIGRATION_3_WORKSPACES_REBUILD_SQL = `
CREATE TABLE workspaces_v3 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  cwd TEXT NOT NULL,
  root_path_key TEXT NOT NULL UNIQUE,
  default_shell_profile_id TEXT,
  default_agent_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export const MIGRATION_3_APP_STATE_SQL = `
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_workspace_id TEXT,
  FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id)
);
`;

/** WP5: durable per-Session Prompt draft and delivered history. */
export const MIGRATION_4_SQL = `
CREATE TABLE prompt_drafts (
  session_id TEXT PRIMARY KEY NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE prompt_history (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES terminal_runs(id) ON DELETE CASCADE
);

CREATE INDEX idx_prompt_history_session_created
  ON prompt_history(session_id, created_at DESC, id DESC);
`;

/**
 * Per-Session terminal pane palette. Existing Sessions keep the previous
 * behaviour by defaulting to `follow-app`; the CHECK keeps an unknown value
 * out of the database instead of letting the Renderer discover it later.
 */
export const MIGRATION_5_SQL = `
ALTER TABLE sessions
  ADD COLUMN terminal_appearance TEXT NOT NULL DEFAULT 'follow-app'
  CHECK (terminal_appearance IN ('follow-app', 'dark', 'light'));
`;
