-- Migration 0002: Add file_contents table for D1-inline text storage.
-- Apply with: wrangler d1 migrations apply file-storage-db [--local]
--
-- Purpose: stores the raw text content of files uploaded with storage_type='d1'.
-- Kept in a separate table so SELECT * on `files` never returns raw content.
-- D1 row size limit: ~1 MB. Suitable for small text files only.

CREATE TABLE IF NOT EXISTS file_contents (
    file_id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (file_id) REFERENCES files(id)
);
