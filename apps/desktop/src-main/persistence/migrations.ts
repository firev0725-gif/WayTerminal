export const SCHEMA_VERSION = 1;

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
