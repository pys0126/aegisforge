CREATE TABLE opencode_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  password TEXT NOT NULL DEFAULT '',
  default_directory TEXT NOT NULL DEFAULT '',
  concurrency INTEGER NOT NULL DEFAULT 2,
  timeout_secs INTEGER NOT NULL DEFAULT 900,
  enabled INTEGER NOT NULL DEFAULT 1,
  version TEXT NOT NULL DEFAULT '',
  agents_json TEXT NOT NULL DEFAULT '[]',
  models_json TEXT NOT NULL DEFAULT '[]',
  last_sync_at INTEGER,
  last_test_status TEXT,
  last_test_message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE roles ADD COLUMN server_id INTEGER;
--> statement-breakpoint
ALTER TABLE roles ADD COLUMN agent_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE roles ADD COLUMN model_provider_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE roles ADD COLUMN model_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE roles ADD COLUMN model_variant TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE groups ADD COLUMN work_directory TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN server_id INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_prompt_at INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_last_sync_at INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_last_progress TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_last_progress_at INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN oc_dispatch_waiting INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN diff_summary TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN permission_json TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE run_logs ADD COLUMN server_id INTEGER;
