-- Migration 0004: Create user_storage_settings table for per-user provider credentials.
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]

CREATE TABLE IF NOT EXISTS user_storage_settings (
    user_id INTEGER NOT NULL,
    storage_type TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, storage_type),
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_user_storage_settings_user_id ON user_storage_settings(user_id);