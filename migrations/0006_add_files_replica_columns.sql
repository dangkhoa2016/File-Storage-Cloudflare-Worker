-- Migration 0006: Support file replicas (Duplicate file & Failover).
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]
--
-- Adds columns describing the lineage between a "source" file and its duplicates,
-- so we can stream-failover between replicas at download time and avoid
-- provider-side rate limits / outages.
--
-- Topology: a "replica group" is a set of file rows that share the same
-- replica_group_id. The group key equals the id of the very first uploaded file
-- (its own id). Every duplicate stores:
--   - origin_file_id   -- id of the immediate parent (the file that was duplicated).
--   - replica_group_id -- id of the group root (constant across the whole tree).
--   - is_replica       -- 1 when this row is a copy, 0 for the original upload.

ALTER TABLE files ADD COLUMN origin_file_id TEXT;
ALTER TABLE files ADD COLUMN replica_group_id TEXT;
ALTER TABLE files ADD COLUMN is_replica INTEGER NOT NULL DEFAULT 0;

-- Group lookup: fetch every healthy replica for a given group in one query.
CREATE INDEX IF NOT EXISTS idx_files_replica_group_ready
  ON files(replica_group_id)
  WHERE status = 'ready' AND deleted_at IS NULL;

-- Backfill existing rows so legacy uploads behave as a one-element replica group.
UPDATE files SET replica_group_id = id WHERE replica_group_id IS NULL;
