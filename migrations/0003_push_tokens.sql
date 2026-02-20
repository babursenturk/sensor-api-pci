CREATE TABLE IF NOT EXISTS push_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  expo_token TEXT NOT NULL UNIQUE,
  platform TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_device
ON push_tokens(device_id);

CREATE INDEX IF NOT EXISTS idx_push_tokens_enabled
ON push_tokens(enabled);