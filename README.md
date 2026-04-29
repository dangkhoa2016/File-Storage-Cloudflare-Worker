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

## API routes

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | No | Health check |
| `POST` | `/files` | Bearer token required | Upload a file |
| `GET` | `/files` | Bearer token required | List files owned by the authenticated user |
| `GET` | `/files/:id` | Optional | Get file metadata by UUID |
| `GET` | `/files/:name` | Optional | Stream a uniquely named public file inline |
| `GET` | `/files/:id/content` | Optional | Stream file content inline |
| `GET` | `/files/:id/download` | Optional | Download file as attachment |
| `DELETE` | `/files/:id` | Bearer token required | Soft-delete a file and best-effort delete the object |

## Auth and access model

- Authentication uses `Authorization: Bearer <token>`.
- Tokens are resolved from the D1 `users` table, not from a static runtime token.
- Local seed users live in `seeds/0001_users.sql`.
- Private files are visible only to their owner.
- Public files can be accessed without a token.
- `/files/:name` only matches active public files with an exact sanitized filename.
- If more than one public file shares the same name, `/files/:name` returns `409 PUBLIC_FILE_NAME_AMBIGUOUS` instead of guessing.

## Upload requests

The upload endpoint accepts two body styles:

1. `multipart/form-data`
2. raw request body, typically `application/octet-stream` or `text/plain`

### Common inputs

| Input | Where | Description |
| --- | --- | --- |
| `access_level` | Query string | `private` or `public`. Defaults to `private`. |
| `storage_type` | Query string, multipart field, or `x-storage-type` header | Storage adapter to use. Defaults to `r2`. |
| `checksum` | Multipart field or `x-checksum` header | Optional checksum forwarded to the adapter when supported. |
| filename | Multipart file name or `x-filename` header | Stored as metadata after sanitization |

### Multipart example

```bash
curl -s \
  -X POST "http://localhost:8787/files?access_level=public" \
  -H "Authorization: Bearer dev-token-user-1-change-me" \
  -F "file=@./demo.txt;type=text/plain" \
  -F "storage_type=r2"
```

### Raw body example

```bash
printf 'hello from raw upload\n' | curl -s \
  -X POST "http://localhost:8787/files?storage_type=s3" \
  -H "Authorization: Bearer dev-token-user-1-change-me" \
  -H "Content-Type: text/plain" \
  -H "x-filename: hello.txt" \
  -H "x-s3-access-key-id: REPLACE_ME" \
  -H "x-s3-secret-access-key: REPLACE_ME" \
  -H "x-s3-region: us-east-1" \
  -H "x-s3-bucket-name: my-bucket" \
  --data-binary @-
```

### Upload response shape

Successful uploads return `201` with the D1 metadata row:

```json
{
  "data": {
    "id": "uuid",
    "name": "demo.txt",
    "size": 15,
    "mime_type": "text/plain",
    "extension": "txt",
    "status": "ready",
    "storage_type": "r2",
    "access_level": "public",
    "owner_id": 1,
    "checksum": null,
    "external_id": "files/uuid",
    "created_at": "2026-04-29 10:00:00",
    "updated_at": "2026-04-29 10:00:00",
    "deleted_at": null
  }
}
```

## Download semantics

- `GET /files/:id/content` streams inline content.
- `GET /files/:id/download` streams the same object with `Content-Disposition: attachment`.
- `GET /files/:name` is a convenience route for unique public filenames and always responds inline.
- Range requests are supported for storage backends that support them. The D1 content adapter always returns full content.

Examples:

```bash
curl -s "http://localhost:8787/files/report.txt"
curl -OJ -H "Authorization: Bearer dev-token-user-1-change-me" \
  "http://localhost:8787/files/<file-id>/download"
```

## Provider credential resolution

Credential-based adapters resolve config in this order:

1. Worker env vars
2. Request-supplied config
3. Encrypted per-user stored config in D1

Worker env vars always win over request values.

### S3-compatible providers

S3, Wasabi, Tebi, and Filebase share the same config shape:

| Key | Env example | Multipart field example | Header example |
| --- | --- | --- | --- |
| access key id | `S3_ACCESS_KEY_ID` | `s3_access_key_id` | `x-s3-access-key-id` |
| secret access key | `S3_SECRET_ACCESS_KEY` | `s3_secret_access_key` | `x-s3-secret-access-key` |
| region | `S3_REGION` | `s3_region` | `x-s3-region` |
| bucket name | `S3_BUCKET_NAME` | `s3_bucket_name` | `x-s3-bucket-name` |
| endpoint URL | `S3_ENDPOINT_URL` | `s3_endpoint_url` | `x-s3-endpoint-url` |

Equivalent `WASABI_*`, `TEBI_*`, and `FILEBASE_*` prefixes are supported for those providers.

### Backblaze B2

Backblaze uses native B2 field names:

| Key | Env var | Multipart field | Header |
| --- | --- | --- | --- |
| application key id | `B2_APPLICATION_KEY_ID` | `b2_application_key_id` | `x-b2-application-key-id` |
| application key | `B2_APPLICATION_KEY` | `b2_application_key` | `x-b2-application-key` |
| bucket id | `B2_BUCKET_ID` | `b2_bucket_id` | `x-b2-bucket-id` |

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