-- Migration 0001: Create files table
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]

CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime_type TEXT,
    extension TEXT,

    -- pending: upload in progress, ready: available, deleted: soft-deleted
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'ready', 'deleted')),

    storage_type TEXT NOT NULL DEFAULT 'r2',
    access_level TEXT DEFAULT 'private' CHECK(access_level IN ('public', 'private')),

    -- Integer owner identifier (maps to users.id after auth lookup).
    owner_id INTEGER NOT NULL,

    -- SHA-256 checksum provided by the client or returned by the provider.
    checksum TEXT,

    -- Object key inside the storage provider (e.g. R2 object key).
    external_id TEXT,

    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME
);

-- Efficient lookup of active files by owner.
CREATE INDEX IF NOT EXISTS idx_files_owner_active ON files(owner_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_files_status ON files(status);
