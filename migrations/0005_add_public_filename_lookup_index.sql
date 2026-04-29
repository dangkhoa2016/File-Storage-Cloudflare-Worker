-- Migration 0005: Add partial index for public filename lookups.
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]

CREATE INDEX IF NOT EXISTS idx_files_public_name_lookup
ON files(name, created_at DESC)
WHERE access_level = 'public'
  AND status = 'ready'
  AND deleted_at IS NULL;
