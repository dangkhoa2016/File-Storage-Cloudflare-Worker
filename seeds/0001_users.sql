-- Seed 0001: bootstrap users for D1-backed Bearer-token authentication.
-- Update the demo tokens before using this seed in staging or production.

BEGIN TRANSACTION;

INSERT INTO users (id, name, token, status)
VALUES
  (1, 'local-user-1', 'dev-token-user-1-change-me', 'active'),
  (2, 'local-user-2', 'dev-token-user-2-change-me', 'active'),
  (3, 'disabled-user-demo', 'dev-token-disabled-change-me', 'disabled')
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  token = excluded.token,
  status = excluded.status,
  updated_at = CURRENT_TIMESTAMP;

COMMIT;
