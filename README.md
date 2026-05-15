# File Storage - Cloudflare Worker

> 🌐 Language / Ngôn ngữ: **English** | [Tiếng Việt](README.vi.md)

Cloudflare Worker file storage gateway built with Hono.js. File metadata lives in D1, while file content can live in Cloudflare R2, Cloudflare KV, D1, or external object stores such as AWS S3, Wasabi, Tebi, Filebase, and Backblaze B2.

## What it does

- Upload files with `multipart/form-data` or raw request bodies.
- Keep metadata in D1 and stream content from the selected storage adapter.
- Support private owner-only files and public files.
- Resolve public files by exact filename at `/files/:name`.
- Persist per-user provider credentials in encrypted D1 storage after successful uploads when `STORAGE_SETTINGS_MASTER_KEY` is configured.

## Supported storage types

| `storage_type` | Backing store | Credential model | Notes |
| --- | --- | --- | --- |
| `r2` | Cloudflare R2 (`FILE_BUCKET`) | Binding only | Default upload target |
| `kv` | Cloudflare KV (`FILE_KV`) | Binding only | Buffers the full object in memory |
| `d1` | D1 `file_contents` table (`FILE_DB`) | Binding only | Text-oriented, no Range support |
| `s3` | AWS S3 | Env or per-request credentials | SigV4 path-style requests |
| `wasabi` | Wasabi | Env or per-request credentials | S3-compatible adapter |
| `tebi` | Tebi | Env or per-request credentials | S3-compatible adapter |
| `filebase` | Filebase | Env or per-request credentials | S3-compatible adapter |
| `backblaze` | Backblaze B2 | Env or per-request credentials | Native B2 API, upload size must be known |

## API Documentation

See [API.md](API.md) for full endpoint documentation, including request/response examples, error codes, and provider credential details.

## Auth and access model

- Authentication uses `Authorization: Bearer <token>`.
- Tokens are resolved from the D1 `users` table, not from a static runtime token.
- Local seed users live in `seeds/0001_users.sql`.
- Private files are visible only to their owner.
- Public files can be accessed without a token.
- `/files/:name` only matches active public files with an exact sanitized filename.
- If more than one public file shares the same name, `/files/:name` returns `409 PUBLIC_FILE_NAME_AMBIGUOUS` instead of guessing.

## Data model and migrations

The main D1 objects are:

- `files`: metadata rows
- `file_contents`: inline D1 content for `storage_type=d1`
- `users`: Bearer-token authentication source
- `user_storage_settings`: encrypted per-user provider config

Important migrations:

| Migration | Purpose |
| --- | --- |
| `0001_create_files_table.sql` | Core file metadata table |
| `0002_add_file_contents_table.sql` | D1 inline content storage |
| `0003_create_users_table.sql` | D1-backed authentication |
| `0004_create_user_storage_settings_table.sql` | Encrypted provider config storage |
| `0005_add_public_filename_lookup_index.sql` | Partial index for `/files/:name` lookups |

## Project structure

```text
src/
├── index.js                       # Hono app entrypoint
├── config/
│   ├── debug.js                   # DEBUG_* flags
│   └── env.js                     # runtime config parsing
├── lib/
│   ├── auth.js                    # Bearer-token auth via D1 users table
│   ├── cors.js                    # origin checks and preflight handling
│   ├── errors.js                  # JSON error payloads
│   ├── logger.js                  # request and debug logging
│   ├── rate_limit.js              # Cloudflare Rate Limiting integration
│   └── security_headers.js        # security headers middleware
├── routes/
│   ├── files.js                   # file upload/list/metadata/content/delete routes
│   └── health.js                  # /health
└── services/
    ├── d1_*.js                    # D1 metadata, users, stored settings
    └── storage/                   # storage adapters and registry
```

## Local development

1. Install dependencies:

```bash
npm install
```

2. Copy local defaults if needed:

```bash
cp .dev.vars.example .dev.vars
```

3. Run D1 migrations locally:

```bash
npm run db:migrate:local
```

4. Update `seeds/0001_users.sql` if you want custom local Bearer tokens, then seed the users table:

```bash
npm run db:seed:local
```

5. Start the worker:

```bash
npm run dev
```

6. Try the manual helpers in `manual/`, for example:

```bash
bash manual/upload_r2.sh
FILE_ID=<uuid> bash manual/retrieve_r2.sh
```

### Useful local vars

| Variable | Default | Purpose |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | localhost-friendly | Browser CORS allowlist |
| `LOG_LEVEL` | `info` | Request/debug log verbosity |
| `ENABLE_STRUCTURED_LOGGING` | `true` | JSON log formatting |
| `MAX_UPLOAD_SIZE_BYTES` | `10485760` | Max upload size |
| `STORAGE_SETTINGS_MASTER_KEY` | unset | Enables encrypted per-user provider settings |
| `DEBUG_SQL` | `false` | Print SQL statements |
| `DEBUG_D1` | `false` | Print D1 content adapter logs |
| `DEBUG_S3` | `false` | Print S3-compatible adapter logs |

See `.dev.vars.example` for a full reference including optional global provider credentials.

## Validation and test helpers

- `npm test` runs the Node test suite.
- `bash test/scripts/auth.sh` checks authentication behavior.
- `bash test/scripts/curl.sh` runs the shell API checks for the configured providers.
- The `manual/` directory contains provider-specific upload and retrieve helpers.

## Deployment

Use the provided scripts instead of calling Wrangler manually for staging and production:

```bash
npm run deploy:dev
npm run deploy:staging
npm run deploy:prod
```

For staging and production, `deploy.js` renders `wrangler.staging.jsonc` or `wrangler.prod.jsonc` from the corresponding template and env file.

Typical rollout order:

1. Fill in `.env.staging` or `.env.production`.
2. Render config if needed with `npm run render:staging-config` or `npm run render:prod-config`.
3. Apply remote D1 migrations.
4. Seed or update the `users` table.
5. Deploy the worker.

Example migration commands:

```bash
npm run db:migrate:staging:remote
npm run db:migrate:prod:remote
```