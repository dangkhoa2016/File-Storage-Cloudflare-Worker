-- list all tables
SELECT name FROM sqlite_master WHERE type='table';

/*
+-----------------------+
|         name          |
+-----------------------+
| d1_migrations         |
| sqlite_sequence       |
| _cf_METADATA          |
| files                 |
| file_contents         |
| users                 |
| user_storage_settings |
+-----------------------+
*/

-- schema of files table
PRAGMA table_info(files);
/*
+-----+--------------+----------+---------+-------------------+----+
| cid |     name     |   type   | notnull |    dflt_value     | pk |
+-----+--------------+----------+---------+-------------------+----+
| 0   | id           | TEXT     | 0       |                   | 1  |
| 1   | name         | TEXT     | 1       |                   | 0  |
| 2   | size         | INTEGER  | 1       |                   | 0  |
| 3   | mime_type    | TEXT     | 0       |                   | 0  |
| 4   | extension    | TEXT     | 0       |                   | 0  |
| 5   | status       | TEXT     | 0       | 'pending'         | 0  |
| 6   | storage_type | TEXT     | 1       | 'r2'              | 0  |
| 7   | access_level | TEXT     | 0       | 'private'         | 0  |
| 8   | owner_id     | INTEGER  | 1       |                   | 0  |
| 9   | checksum     | TEXT     | 0       |                   | 0  |
| 10  | external_id  | TEXT     | 0       |                   | 0  |
| 11  | created_at   | DATETIME | 0       | CURRENT_TIMESTAMP | 0  |
| 12  | updated_at   | DATETIME | 0       | CURRENT_TIMESTAMP | 0  |
| 13  | deleted_at   | DATETIME | 0       |                   | 0  |
+-----+--------------+----------+---------+-------------------+----+
*/

-- list all indexes
SELECT name FROM sqlite_master WHERE type='index';
/*
+------------------------------------------+
|                   name                   |
+------------------------------------------+
| sqlite_autoindex_d1_migrations_1         |
| sqlite_autoindex_files_1                 |
| idx_files_owner_active                   |
| idx_files_status                         |
| sqlite_autoindex_file_contents_1         |
| sqlite_autoindex_users_1                 |
| idx_users_token_active                   |
| idx_users_status                         |
| sqlite_autoindex_user_storage_settings_1 |
| idx_user_storage_settings_user_id        |
+------------------------------------------+
*/

-- schema of idx_files_owner_active
PRAGMA index_info(idx_files_owner_active);
/*
+-------+-----+----------+
| seqno | cid |   name   |
+-------+-----+----------+
| 0     | 8   | owner_id |
+-------+-----+----------+
*/

-- list all records in `files`
SELECT * FROM files;
SELECT * FROM files where name='my-personal-projects.json';
update files set access_level='private' where id='68c7c8af-6ed1-48b0-a0c5-c8e55a131fb1';


-- list all records in `_mf_entries` (only check with KV sqlite database)
SELECT * FROM _mf_entries;

-- list all records in `file_contents`
SELECT * FROM file_contents;

-- list all records in `users`
SELECT * FROM users;

-- list all records in `user_storage_settings`
SELECT * FROM user_storage_settings;

