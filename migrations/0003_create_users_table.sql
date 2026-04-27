-- Migration 0003: Create users table for token-based authentication.
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_token_active ON users(token) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);