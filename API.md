# API Documentation

> 🌐 Language / Ngôn ngữ: **English** | [Tiếng Việt](API.vi.md)

## Base URL

```
https://<your-worker>.workers.dev
```

## Authentication

Most endpoints require a Bearer token. Tokens are validated against the D1 `users` table.

```
Authorization: Bearer <token>
```

| Auth Mode | Behavior |
|-----------|----------|
| **Required** | Request is rejected with `401` if no valid token is provided |
| **Optional** | Token is accepted if provided; `owner_id` is populated for the request. Public resources are accessible without a token |

## Common Response Format

### Success Response

```json
{
  "data": { ... }
}
```

### Error Response

```json
{
  "error": "Human-readable message",
  "code": "ERROR_CODE",
  "details": [ ... ]
}
```

The `details` field is optional and only present for validation errors (contains an array of field-level messages).

---

## Endpoints

### Health Check

```
GET /health
```

**Auth:** None

**Response:** `200 OK`

```json
{
  "status": "ok"
}
```

---

### Upload a File

```
POST /files
```

**Auth:** Required

**Rate Limit:** `UPLOAD_RATE_LIMITER` (based on `cf-connecting-ip` or `x-forwarded-for`)

#### Query Parameters

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `access_level` | `public` \| `private` | No | `private` | Visibility of the uploaded file |
| `storage_type` | string | No | `r2` | Storage adapter to use (see supported types below) |

#### Request Body — Option 1: `multipart/form-data`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `file` | File | **Yes** | The file to upload |
| `checksum` | string | No | Optional checksum (max 128 chars), forwarded to the adapter |
| `storage_type` | string | No | Overrides query parameter if provided |

**Example:**

```bash
curl -X POST "https://<worker>/files?access_level=public" \
  -H "Authorization: Bearer <token>" \
  -F "file=@./report.pdf;type=application/pdf" \
  -F "storage_type=r2"
```

#### Request Body — Option 2: Raw Body (`application/octet-stream` or `text/plain`)

The request body is the raw file content. Works with any content type — commonly `application/octet-stream` for binary data or `text/plain` for plain text. Metadata is passed via headers:

| Header | Type | Required | Description |
|--------|------|----------|-------------|
| `x-filename` | string | No | Filename for metadata (max 255 chars). Default: `upload` |
| `x-checksum` | string | No | Optional checksum (max 128 chars) |
| `x-storage-type` | string | No | Storage adapter to use |
| `content-length` | number | No | File size in bytes |

**Example — binary file:**

```bash
curl -X POST "https://<worker>/files" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/octet-stream" \
  -H "x-filename: data.bin" \
  -H "x-storage-type: s3" \
  --data-binary @./data.bin
```

**Example — plain text via heredoc:**

```bash
curl -X POST "https://<worker>/files" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: text/plain" \
  -H "x-filename: notes.txt" \
  -d "$(cat <<'EOF'
Line one
Line two
Line three
EOF
)"
```

#### Success Response: `201 Created`

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "report.pdf",
    "size": 1048576,
    "mime_type": "application/pdf",
    "extension": "pdf",
    "status": "ready",
    "storage_type": "r2",
    "access_level": "public",
    "owner_id": 1,
    "checksum": null,
    "external_id": "files/550e8400-e29b-41d4-a716-446655440000",
    "created_at": "2026-05-15 10:00:00",
    "updated_at": "2026-05-15 10:00:00",
    "deleted_at": null
  }
}
```

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 400 | `INVALID_QUERY` | Invalid query parameters |
| 400 | `INVALID_BODY` | Failed to parse multipart body |
| 400 | `INVALID_FILE` | The `file` field is not a valid File object |
| 400 | `MISSING_FILE` | No `file` field in form data |
| 400 | `MISSING_BODY` | Empty body for octet-stream upload |
| 400 | `FILE_TOO_LARGE` | File exceeds `MAX_UPLOAD_SIZE_BYTES` (default 10MB) |
| 400 | `UNSUPPORTED_STORAGE_TYPE` | Storage type not in the registry |
| 400 | `MISSING_PROVIDER_CONFIG` | Required provider credentials missing |
| 401 | `MISSING_TOKEN` | No Authorization header provided |
| 401 | `INVALID_TOKEN` | Token not found in users table |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many requests |
| 501 | `NOT_IMPLEMENTED` | Storage type registered but not implemented |
| 502 | `UPLOAD_FAILED` | Storage provider returned an error |
| 503 | `DB_NOT_CONFIGURED` | D1 binding `FILE_DB` missing |
| 503 | `STORAGE_NOT_CONFIGURED` | Storage binding (e.g., `FILE_BUCKET`) missing |

---

### List Files

```
GET /files
```

**Auth:** Required

Returns files owned by the authenticated user, sorted by creation date (newest first). Only active (non-deleted) files are returned.

#### Query Parameters

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `limit` | integer (1-100) | No | `50` | Number of files to return |
| `offset` | integer (>=0) | No | `0` | Number of files to skip |

**Example:**

```bash
curl -H "Authorization: Bearer <token>" \
  "https://<worker>/files?limit=20&offset=40"
```

#### Success Response: `200 OK`

```json
{
  "data": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "report.pdf",
      "size": 1048576,
      "mime_type": "application/pdf",
      "extension": "pdf",
      "status": "ready",
      "storage_type": "r2",
      "access_level": "private",
      "owner_id": 1,
      "checksum": null,
      "external_id": "files/550e8400-e29b-41d4-a716-446655440000",
      "created_at": "2026-05-15 10:00:00",
      "updated_at": "2026-05-15 10:00:00",
      "deleted_at": null
    }
  ],
  "limit": 20,
  "offset": 40
}
```

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 400 | `INVALID_QUERY` | Invalid `limit` or `offset` values |
| 401 | `MISSING_TOKEN` | No Authorization header |
| 401 | `INVALID_TOKEN` | Invalid token |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |

---

### Get File Metadata

```
GET /files/:id
```

**Auth:** Optional

Returns metadata for a file by its UUID. Public files are accessible to anyone; private files require the owner's token.

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | UUID | **Yes** | File UUID (format: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`) |

**Example:**

```bash
curl "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000"
```

#### Success Response: `200 OK`

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "report.pdf",
    "size": 1048576,
    "mime_type": "application/pdf",
    "extension": "pdf",
    "status": "ready",
    "storage_type": "r2",
    "access_level": "public",
    "owner_id": 1,
    "checksum": null,
    "external_id": "files/550e8400-e29b-41d4-a716-446655440000",
    "created_at": "2026-05-15 10:00:00",
    "updated_at": "2026-05-15 10:00:00",
    "deleted_at": null
  }
}
```

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | Private file accessed by non-owner |
| 404 | `FILE_NOT_FOUND` | File does not exist or is deleted |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |

---

### Stream File Content (Inline)

```
GET /files/:id/content
```

**Auth:** Optional

Streams file content with `Content-Disposition: inline`. Supports HTTP Range requests.

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | UUID | **Yes** | File UUID |

#### Headers

| Header | Type | Required | Description |
|--------|------|----------|-------------|
| `Range` | string | No | HTTP Range header (e.g., `bytes=0-1023`) |

**Example:**

```bash
curl "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/content"
```

#### Success Response: `200 OK` or `206 Partial Content`

- `Content-Type`: matches the file's `mime_type`
- `Content-Disposition`: `inline; filename="<name>"`
- `Content-Length`: file size in bytes
- `Cache-Control`: `public, max-age=3600` for public files, `no-store` for private
- `X-Content-Type-Options`: `nosniff`

For range requests:
- `206 Partial Content` is returned when the storage backend supports ranges
- The response includes the requested byte range

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | Private file accessed by non-owner |
| 404 | `FILE_NOT_FOUND` | File does not exist or is not ready |
| 404 | `OBJECT_NOT_FOUND` | File data missing in storage backend |
| 500 | `ADAPTER_NOT_FOUND` | No adapter for the file's storage type |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |
| 503 | `STORAGE_NOT_CONFIGURED` | Storage binding missing |
| 503 | `MISSING_PROVIDER_CONFIG` | Provider credentials not configured |

---

### Download File (Attachment)

```
GET /files/:id/download
```

**Auth:** Optional

Same as `/files/:id/content` but with `Content-Disposition: attachment` to trigger a browser download. Supports HTTP Range requests.

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | UUID | **Yes** | File UUID |

**Example:**

```bash
curl -OJ -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/download"
```

#### Success Response: `200 OK` or `206 Partial Content`

Same headers as `/content` except:
- `Content-Disposition`: `attachment; filename="<name>"`

#### Error Responses

Same as `/files/:id/content`.

---

### Get Public File by Name

```
GET /files/:name
```

**Auth:** Optional

Retrieves a public file by its exact filename. Only matches active files with `access_level=public`. Filename is sanitized (strips path traversal characters).

**Caching:** Responses are cached in KV for 5 minutes. The `CF-Cache-Status` header indicates cache state (`HIT`, `MISS`, or `BYPASS`).

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | **Yes** | Exact filename (sanitized, max 255 chars) |

**Example:**

```bash
curl "https://<worker>/files/report.txt"
```

#### Success Response: `200 OK`

Same as `/files/:id/content` with `Content-Disposition: inline` and `CF-Cache-Status` header.

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 400 | `INVALID_FILE_NAME` | Filename is empty or contains invalid characters after sanitization |
| 404 | `FILE_NOT_FOUND` | No public file with this name exists |
| 409 | `PUBLIC_FILE_NAME_AMBIGUOUS` | Multiple public files share the same name; use the UUID route instead |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many requests |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |

---

### Duplicate File

```
POST /files/:id/duplicate
POST /files/duplicate
```

**Auth:** Required

Creates a duplicate of a file the caller already owns. The new row points back
to the source via `origin_file_id` and `replica_group_id` so the file
serving endpoints can fail over between copies when one provider is unavailable
or rate-limited.

The source bytes are streamed from the original provider using the credentials
saved in `user_storage_settings` (the row written when the source file was
uploaded). The target provider receives the bytes through its own adapter:

- **Same provider as origin** → reuses the origin credentials and appends
  ` - copy` (and an incrementing counter, when needed) to the visible filename
  so listings stay readable.
- **Different provider, credentials already stored** → reuses the stored
  credentials silently.
- **Different provider, no stored credentials** → reads credentials from the
  request body (multipart fields or matching headers), validates them, performs
  the upload, then persists them on success so subsequent operations skip the
  request-level credentials.

The new file inherits `access_level`, `mime_type`, `size`, `extension` and
`checksum` from the source. `is_replica` is set to `1`.

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | UUID | When using `POST /files/:id/duplicate` | Source file UUID |

#### Request Body (JSON or multipart/form-data)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `file_id` | UUID | Either this or `file_name` | Source file id |
| `file_name` | string | Either this or `file_id` | Source filename owned by the caller |
| `target_storage_type` | string | No | Defaults to the source's storage type |

Adapter credential fields (e.g. `s3_access_key_id`, `s3_secret_access_key`,
`s3_region`, `s3_bucket_name`, `s3_endpoint_url`) may be included when changing
provider and no stored credentials exist yet.

**Example — duplicate to the same provider:**

```bash
curl -X POST -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/duplicate"
```

**Example — duplicate to a different provider:**

```bash
curl -X POST -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{ "file_id": "550e8400-...", "target_storage_type": "wasabi" }' \
  "https://<worker>/files/duplicate"
```

#### Success Response: `201 Created`

```json
{
  "data": {
    "id": "<new-uuid>",
    "name": "report - copy.pdf",
    "size": 12345,
    "mime_type": "application/pdf",
    "extension": "pdf",
    "status": "ready",
    "storage_type": "wasabi",
    "access_level": "private",
    "owner_id": 1,
    "checksum": "...",
    "external_id": "...",
    "origin_file_id": "<source-uuid>",
    "replica_group_id": "<group-root-uuid>",
    "is_replica": 1,
    "created_at": "2026-05-17 09:00:00",
    "updated_at": "2026-05-17 09:00:00",
    "deleted_at": null
  }
}
```

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 400 | `INVALID_BODY` | Missing `file_id` and `file_name` |
| 400 | `MISSING_PROVIDER_CONFIG` | Target credentials are incomplete |
| 400 | `UNSUPPORTED_STORAGE_TYPE` | `target_storage_type` is unknown |
| 401 | `MISSING_TOKEN` / `INVALID_TOKEN` | Authentication failed |
| 403 | `ACCESS_DENIED` | The caller does not own the source file |
| 404 | `FILE_NOT_FOUND` | Source file does not exist (by id or name) |
| 409 | `FILE_NAME_AMBIGUOUS_OWNER` | `file_name` matches multiple files; use `file_id` |
| 409 | `ORIGIN_NOT_READY` | Source file is not in the `ready` state |
| 413 | `FILE_TOO_LARGE` | Source exceeds `MAX_DUPLICATE_SIZE_BYTES` |
| 501 | `NOT_IMPLEMENTED` | Target adapter is registered but not implemented |
| 502 | `ORIGIN_OBJECT_MISSING` | Source bytes could not be read from the origin provider |
| 502 | `DUPLICATE_FAILED` | Target provider rejected the upload |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |
| 503 | `STORAGE_NOT_CONFIGURED` | Origin or target binding missing |
| 503 | `MISSING_PROVIDER_CONFIG` | Origin credentials could not be loaded for download |

---

### Delete File

```
DELETE /files/:id
```

**Auth:** Required

Soft-deletes the file metadata and performs a best-effort physical delete from the storage backend. Only the file owner can delete their files.

If the file was public, the KV cache entry for its filename is invalidated.

#### Path Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | UUID | **Yes** | File UUID |

**Example:**

```bash
curl -X DELETE -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000"
```

#### Success Response: `200 OK`

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "deleted": true
  }
}
```

#### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | Non-owner attempted to delete |
| 404 | `FILE_NOT_FOUND` | File does not exist or already deleted |
| 401 | `MISSING_TOKEN` | No Authorization header |
| 401 | `INVALID_TOKEN` | Invalid token |
| 503 | `DB_NOT_CONFIGURED` | D1 binding missing |

---

## Error Codes Reference

### Authentication Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `MISSING_TOKEN` | 401 | Authorization header with Bearer token is required |
| `INVALID_TOKEN` | 401 | Token not found in the users table |
| `ACCESS_DENIED` | 403 | User does not have permission for this resource |
| `AUTH_NOT_CONFIGURED` | 503 | Users table or D1 binding is not configured |

### Validation Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `INVALID_QUERY` | 400 | Query parameters failed schema validation |
| `INVALID_BODY` | 400 | Request body could not be parsed |
| `INVALID_FILE` | 400 | File field is not a valid File object |
| `INVALID_FILE_NAME` | 400 | Filename is empty or invalid after sanitization |
| `MISSING_FILE` | 400 | Required `file` field not present in form data |
| `MISSING_BODY` | 400 | Request body is required but empty |

### Storage Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `UNSUPPORTED_STORAGE_TYPE` | 400 | Storage type is not in the registry |
| `NOT_IMPLEMENTED` | 501 | Storage type registered but adapter not implemented |
| `STORAGE_NOT_CONFIGURED` | 503 | Storage binding (e.g., R2 bucket) is missing |
| `MISSING_PROVIDER_CONFIG` | 400 | Required provider credentials (e.g., S3 keys) not provided |
| `UPLOAD_FAILED` | 502 | Storage provider returned an error during upload |

### File Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `FILE_NOT_FOUND` | 404 | File metadata row not found or is deleted |
| `FILE_TOO_LARGE` | 413 | File exceeds `MAX_UPLOAD_SIZE_BYTES` |
| `OBJECT_NOT_FOUND` | 404 | File data not found in storage backend |
| `PUBLIC_FILE_NAME_AMBIGUOUS` | 409 | Multiple public files share the same filename |

### Duplicate / Replica Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `FILE_NAME_AMBIGUOUS_OWNER` | 409 | `file_name` matches more than one file owned by the caller |
| `ORIGIN_NOT_READY` | 409 | Source file is not in the `ready` state |
| `ORIGIN_OBJECT_MISSING` | 502 | Source bytes could not be read from the origin provider |
| `DUPLICATE_FAILED` | 502 | Target provider rejected the upload during duplicate |
| `ALL_REPLICAS_FAILED` | 502 | Every replica in the group failed to serve the file |

### System Errors

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `DB_NOT_CONFIGURED` | 503 | D1 `FILE_DB` binding is missing |
| `ADAPTER_NOT_FOUND` | 500 | No storage adapter found for the file's storage type |
| `ROUTE_NOT_FOUND` | 404 | Requested path does not match any route |
| `INTERNAL_SERVER_ERROR` | 500 | Unexpected server error |
| `RATE_LIMIT_EXCEEDED` | 429 | Request rate limit exceeded |
| `ORIGIN_NOT_ALLOWED` | 403 | Request origin not in `ALLOWED_ORIGINS` |

---

## Supported Storage Types

| Type | Backend | Credential Model | Notes |
|------|---------|------------------|-------|
| `r2` | Cloudflare R2 (`FILE_BUCKET`) | Binding only | Default upload target, supports Range |
| `kv` | Cloudflare KV (`FILE_KV`) | Binding only | Buffers full object in memory |
| `d1` | D1 `file_contents` table | Binding only | Text-oriented, no Range support |
| `s3` | AWS S3 | Env or per-request credentials | SigV4 path-style requests |
| `wasabi` | Wasabi | Env or per-request credentials | S3-compatible adapter |
| `tebi` | Tebi | Env or per-request credentials | S3-compatible adapter |
| `filebase` | Filebase | Env or per-request credentials | S3-compatible adapter |
| `backblaze` | Backblaze B2 | Env or per-request credentials | Native B2 API, upload size must be known |

---

## Provider Credential Resolution

For credential-based adapters (S3, Wasabi, Tebi, Filebase, Backblaze), configuration is resolved in this order:

1. **Worker environment variables** (e.g., `S3_ACCESS_KEY_ID`) — always take priority
2. **Request-supplied credentials** (form fields or headers)
3. **Encrypted per-user stored config** in D1 `user_storage_settings` table (persisted after a successful upload when `STORAGE_SETTINGS_MASTER_KEY` is configured)

### S3-Compatible Providers (S3, Wasabi, Tebi, Filebase)

| Config Key | Environment Variable | Form Field | Header |
|------------|---------------------|------------|--------|
| Access Key ID | `S3_ACCESS_KEY_ID` | `s3_access_key_id` | `x-s3-access-key-id` |
| Secret Access Key | `S3_SECRET_ACCESS_KEY` | `s3_secret_access_key` | `x-s3-secret-access-key` |
| Region | `S3_REGION` | `s3_region` | `x-s3-region` |
| Bucket Name | `S3_BUCKET_NAME` | `s3_bucket_name` | `x-s3-bucket-name` |
| Endpoint URL | `S3_ENDPOINT_URL` | `s3_endpoint_url` | `x-s3-endpoint-url` |

Provider-specific prefixes are also supported: `WASABI_*`, `TEBI_*`, `FILEBASE_*`.

### Backblaze B2

| Config Key | Environment Variable | Form Field | Header |
|------------|---------------------|------------|--------|
| Application Key ID | `B2_APPLICATION_KEY_ID` | `b2_application_key_id` | `x-b2-application-key-id` |
| Application Key | `B2_APPLICATION_KEY` | `b2_application_key` | `x-b2-application-key` |
| Bucket ID | `B2_BUCKET_ID` | `b2_bucket_id` | `x-b2-bucket-id` |

---

## CORS

The API supports Cross-Origin Resource Sharing. Configure `ALLOWED_ORIGINS` in your worker environment. Preflight (`OPTIONS`) requests are handled automatically.

## Rate Limiting

Rate limits are enforced via Cloudflare native `RateLimiter` bindings:

| Endpoint | Binding | Key |
|----------|---------|-----|
| `POST /files` | `UPLOAD_RATE_LIMITER` | IP address |
| `POST /files/duplicate` | `UPLOAD_RATE_LIMITER` | IP address |
| `POST /files/:id/duplicate` | `UPLOAD_RATE_LIMITER` | IP address |
| `GET /files/:name` | `DOWNLOAD_RATE_LIMITER` | IP address |
| `GET /files/:id/content` | `DOWNLOAD_RATE_LIMITER` | IP address |
| `GET /files/:id/download` | `DOWNLOAD_RATE_LIMITER` | IP address |

When the binding is absent (e.g., local development), rate limiting is disabled.

## Replicas & Failover

Every file row belongs to a *replica group*. A new upload is the sole member of
its own group (`replica_group_id` equals its `id`); copies created via the
duplicate endpoint share their source's `replica_group_id`. When a download
request resolves a file row, the worker picks one of the group's healthy
replicas at random and streams its bytes back. If that pick errors out, the
worker tries the next sibling in the group; only if *every* sibling fails does
the request return `502 ALL_REPLICAS_FAILED`.

This makes it possible to:

- spread reads across providers, reducing the risk of hitting per-provider rate
  limits;
- ride through a single-provider outage as long as at least one replica is
  still reachable.

`GET /files/:name` (public file lookup by filename) follows the same rule:
multiple public rows with the same name are merged into one logical file as
long as they belong to the same replica group. Different groups sharing a name
still return `409 PUBLIC_FILE_NAME_AMBIGUOUS`.

Configuration:

| Variable | Default | Description |
|----------|---------|-------------|
| `REPLICA_FAILOVER_ENABLED` | `true` | Set to `false` to disable failover and always serve from the original row |
| `MAX_DUPLICATE_SIZE_BYTES` | `MAX_UPLOAD_SIZE_BYTES` | Per-request cap for duplicate operations |

## File Metadata Schema

All file metadata responses include the following fields:

| Field | Type | Description |
|-------|------|-------------|
| `id` | UUID (string) | Unique file identifier |
| `name` | string | Sanitized filename |
| `size` | integer | File size in bytes |
| `mime_type` | string | Content type (e.g., `application/pdf`) |
| `extension` | string \| null | File extension (lowercase, no dot) |
| `status` | string | File status: `pending` → `ready` or `deleted` |
| `storage_type` | string | Storage adapter used |
| `access_level` | string | `public` or `private` |
| `owner_id` | integer | ID of the user who uploaded the file |
| `checksum` | string \| null | Optional checksum provided at upload |
| `external_id` | string \| null | Provider-side object identifier |
| `origin_file_id` | UUID \| null | Immediate parent when this row is a duplicate |
| `replica_group_id` | UUID | Group root; equal to `id` for non-duplicates |
| `is_replica` | integer | `1` when this row is a copy, `0` otherwise |
| `created_at` | string (datetime) | Creation timestamp |
| `updated_at` | string (datetime) | Last update timestamp |
| `deleted_at` | string \| null | Soft-delete timestamp (null if active) |
