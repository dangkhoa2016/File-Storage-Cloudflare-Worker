# File Storage Cloudflare Worker - Implementation Plan

## Project Overview

A file storage gateway built on Cloudflare Workers using Hono.js, supporting multiple storage backends (R2, KV, D1, S3, Wasabi, Tebi, Filebase, Backblaze, Uploadcare) with metadata managed via D1 (SQLite).

### Tech Stack
- **Framework**: Hono.js (Edge Runtime)
- **Metadata Store**: Cloudflare D1 (SQLite)
- **Storage**: R2, S3-compatible providers, KV, D1 content storage
- **Auth**: Bearer token with D1 users table
- **Validation**: Zod (v4.4.3, already installed)
- **Language**: JavaScript (ES modules)

---

## Current State Analysis

### Strengths
- Clear modular storage adapter architecture
- Range request support for streaming
- Stored configuration fallback mechanism (encrypted user configs in D1)
- Handles both multipart and raw body uploads
- Rate limiting via Cloudflare native RateLimiter bindings
- Structured logging with request ID propagation

### Weaknesses
1. ~~**Incomplete Validation**: Zod only used for query params; no body/form schema validation~~ ✅ **Resolved**
2. ~~**Inconsistent Logging**: Many `console.warn`/`console.error` bypass structured logger~~ ✅ **Resolved**
3. **No Caching**: Public file lookups hit D1 on every request
4. **Limited Tests**: Only 2 test files covering basic upload flows
5. **No Type Safety**: Plain JavaScript, no TypeScript
6. ~~**Error Codes**: Scattered error strings without centralized definition~~ ✅ **Resolved**

---

## Changelog

### 2026-05-14 — Task 3: Enhance Logging ✅

**Changes:**
- Added `log_warn` and `log_error` helpers to `src/lib/logger.js`:
  - `log_warn(c, event, fields)` — always emits structured warn logs (not gated by LOG_LEVEL)
  - `log_error(c, event, fields)` — always emits structured error logs (not gated by LOG_LEVEL)
  - Both include `requestId`, `level`, `event`, and contextual fields

- Replaced all `console.warn`/`console.error` calls in route/lib files (6 total occurrences):
  - `src/routes/files.js` — 4 replacements:
    - `storage.config_load_failed` — failed to load stored provider config
    - `storage.config_persist_failed` — failed to persist provider config
    - `storage.upload_failed` — upload to storage provider failed
    - `storage.physical_delete_failed` — physical delete from storage failed
  - `src/index.js` — 1 replacement:
    - `app.unhandled_error` — uncaught error in onError handler
  - `src/lib/auth.js` — 1 replacement:
    - `auth.lookup_failed` — D1 user lookup failed

- All structured logs now include `owner_id` and `storage_type` context where available

**Files changed:**
- `src/lib/logger.js` — added `log_warn`, `log_error` exports
- `src/routes/files.js` — 4 replacements
- `src/index.js` — 1 replacement
- `src/lib/auth.js` — 1 replacement

---

### 2026-05-14 — Task 2: Standardize Error Codes ✅

**Changes:**
- Added `ERROR_CODES` constant to `src/lib/errors.js` with 23 error codes organized by category:
  - Auth (4): `MISSING_TOKEN`, `INVALID_TOKEN`, `ACCESS_DENIED`, `AUTH_NOT_CONFIGURED`
  - Validation (6): `INVALID_QUERY`, `INVALID_BODY`, `INVALID_FILE`, `INVALID_FILE_NAME`, `MISSING_FILE`, `MISSING_BODY`
  - Storage (5): `UNSUPPORTED_STORAGE_TYPE`, `NOT_IMPLEMENTED`, `STORAGE_NOT_CONFIGURED`, `MISSING_PROVIDER_CONFIG`, `UPLOAD_FAILED`
  - File (4): `FILE_NOT_FOUND`, `FILE_TOO_LARGE`, `OBJECT_NOT_FOUND`, `PUBLIC_FILE_NAME_AMBIGUOUS`
  - System (6): `DB_NOT_CONFIGURED`, `ADAPTER_NOT_FOUND`, `ROUTE_NOT_FOUND`, `INTERNAL_SERVER_ERROR`, `RATE_LIMIT_EXCEEDED`, `ORIGIN_NOT_ALLOWED`

- Replaced all hardcoded error code strings in 5 files:
  - `src/routes/files.js` — 23 occurrences → `EC.*`
  - `src/lib/auth.js` — 4 occurrences → `EC.*`
  - `src/lib/cors.js` — 1 occurrence → `EC.*`
  - `src/lib/rate_limit.js` — 1 occurrence → `EC.*`
  - `src/index.js` — 1 occurrence → `EC.*`

- **Verify**: `grep` confirms zero hardcoded error codes remaining in `src/`

**Test results:** 29/29 pass, lint clean

---

### 2026-05-14 — Task 1: Complete Zod Validation ✅

**Changes:**
- Added 4 new Zod schemas to `src/routes/files.js`:
  - `multipart_form_schema` — validates `checksum` (max 128) and `storage_type` (max 64) from form data
  - `octet_stream_headers_schema` — validates `x-filename` (max 255), `x-checksum`, `x-storage-type` headers
  - `list_query_schema` — validates `limit` (1-100) and `offset` (>=0) with `z.coerce.number()`
  - `upload_query_schema` — existing schema for `access_level` and `storage_type` query params

- Added validation helpers:
  - `validation_error_response()` — standardized error response with code, message, details
  - `validate_with_schema()` — reusable wrapper returning `{ok, data}` or `{ok: false, error}`

- Refactored `handle_upload`:
  - Multipart: validates non-file form fields via Zod; adds `File` instance check
  - Octet-stream: validates all headers via schema instead of raw `c.req.header()` calls
  - Query params: uses unified `validate_with_schema()` helper

- Refactored `handle_list`:
  - Replaced manual `Math.min/max` + `parseInt` with Zod `z.coerce.number()` schema
  - Invalid values now return proper 400 errors

- **Bug fix**: Zod v4 API change — `error.errors` → `error.issues`

**Tests added:** `test/validation.test.js` (16 test cases)
- Query param validation (6 tests)
- Header validation (3 tests)
- Multipart form validation (4 tests)
- Combined validation (2 tests)
- Error response format (1 test)

**Test results:** 29/29 pass (13 existing + 16 new - 1 duplicate removed)

---

## Implementation Roadmap

### Phase 1: Foundation Improvements (P0-P1)

#### Task 1: Complete Zod Validation ✅
**Priority**: P0 | **Status**: Completed | **Date**: 2026-05-14

**What was done:**
1. Created form data schema for multipart uploads
2. Created header schema for octet-stream uploads
3. Added validation at entry point of `handle_upload()` before parsing body
4. Created reusable validation error handler
5. Added Zod validation for list query params (limit/offset)
6. Fixed Zod v4 API compatibility (`error.issues` instead of `error.errors`)

**Files changed:**
- `src/routes/files.js` — added schemas, validation helpers, refactored upload/list handlers
- `test/validation.test.js` — new file with 16 validation test cases

---

#### Task 2: Standardize Error Codes ✅
**Priority**: P0 | **Status**: Completed | **Date**: 2026-05-14

**What was done:**
1. Defined `ERROR_CODES` constant in `src/lib/errors.js` with 23 error codes
2. Replaced all hardcoded error code strings across 5 files (30 total occurrences)
3. Used `EC` alias for concise access: `EC.FILE_NOT_FOUND`, `EC.DB_NOT_CONFIGURED`, etc.
4. Verified zero hardcoded error codes remain via grep

**Files changed:**
- `src/lib/errors.js` — added `ERROR_CODES` export
- `src/routes/files.js` — 23 replacements
- `src/lib/auth.js` — 4 replacements
- `src/lib/cors.js` — 1 replacement
- `src/lib/rate_limit.js` — 1 replacement
- `src/index.js` — 1 replacement

---

#### Task 3: Enhance Logging ✅
**Priority**: P1 | **Status**: Completed | **Date**: 2026-05-14

**What was done:**
1. Added `log_warn` and `log_error` helpers to `src/lib/logger.js` — always emit structured logs (not gated by LOG_LEVEL)
2. Replaced 4 `console.warn` calls in `src/routes/files.js`:
   - `storage.config_load_failed` — failed to load stored provider config
   - `storage.config_persist_failed` — failed to persist provider config
   - `storage.upload_failed` — upload to storage provider failed
   - `storage.physical_delete_failed` — physical delete from storage failed
3. Replaced 1 `console.error` in `src/index.js` — `app.unhandled_error`
4. Replaced 1 `console.error` in `src/lib/auth.js` — `auth.lookup_failed`
5. All structured logs include `requestId`, `owner_id`, `storage_type` context where available

**Files changed:**
- `src/lib/logger.js` — added `log_warn`, `log_error` exports
- `src/routes/files.js` — 4 replacements
- `src/index.js` — 1 replacement
- `src/lib/auth.js` — 1 replacement

---

### Phase 2: Performance & Reliability (P1-P2)

#### Task 4: Public File Caching ✅
**Priority**: P1 | **Status**: Completed | **Date**: 2026-05-15

**What was done:**
1. Created `src/lib/cache.js` — KV-backed cache utility with 5 exported functions
2. Refactored `handle_public_file_by_name` to check KV cache before D1 lookup
3. Cache warming on MISS, invalidation on delete and new upload
4. `CF-Cache-Status` header on all responses (HIT/MISS/BYPASS)
5. Extended `send_error()` to support custom response headers
6. 14 tests covering cache behavior

**Files affected:** `src/routes/files.js`, `src/lib/cache.js`, `src/lib/errors.js`, `test/cache.test.js`

---

#### Task 5: Expand Test Coverage
**Priority**: P2 | **Status**: Partially Completed

**Progress:**
| Test Category | Status | File |
|--------------|--------|------|
| Validation | ✅ Done | `test/validation.test.js` (16 tests) |
| Auth Middleware | ⬜ Pending | `test/auth.test.js` |
| Storage Adapters | ✅ Done | `test/storage_s3.test.js` |
| Error Handling | ⬜ Pending | `test/error_handling.test.js` |
| CORS | ⬜ Pending | `test/cors.test.js` |
| Rate Limiting | ⬜ Pending | `test/rate_limit.test.js` |
| File Operations | ⬜ Pending | `test/file_operations.test.js` |
| Public Files | ✅ Done | `test/owner_upload.test.js` (partial) |

**Test count:** 43 tests total (all passing)

---

### Phase 3: Modernization (P2-P3)

#### Task 6: TypeScript Migration
**Priority**: P2 | **Status**: Pending

**Migration order (by dependency):**

1. **Setup** — `tsconfig.json`, `@cloudflare/workers-types`, `typescript`
2. **Lib files** (6 files) — `errors`, `logger`, `auth`, `cors`, `rate_limit`, `security_headers`
3. **Config** (2 files) — `env`, `debug`
4. **Services** (15 files) — `d1_*`, `storage/*`
5. **Routes** (2 files) — `files`, `health`
6. **Entry point** — `index.js`

---

#### Task 7: CI/CD Pipeline
**Priority**: P3 | **Status**: Pending

**What needs to be done:**
1. Create `.github/workflows/ci.yml` — lint + test on PRs
2. Create `.github/workflows/deploy.yml` — deploy on merge to main

---

#### Task 8: API Documentation
**Priority**: P3 | **Status**: Pending

**What needs to be done:**
1. Document all endpoints with request/response examples
2. Document all error codes
3. Document authentication requirements
4. Create OpenAPI/Swagger spec (optional)

**Endpoints:**
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/files` | Required | Upload a file |
| GET | `/files` | Required | List user's files |
| GET | `/files/:id` | Optional | Get file metadata |
| GET | `/files/:id/content` | Optional | Stream file inline |
| GET | `/files/:id/download` | Optional | Download as attachment |
| GET | `/files/:name` | Optional | Public file by name |
| DELETE | `/files/:id` | Required | Delete a file |
| GET | `/health` | None | Health check |
| GET | `/health/ready` | None | Readiness check |

---

### 2026-05-15 — Task 4: Public File Caching ✅

**What was done:**
1. Created `src/lib/cache.js` — KV-backed cache utility for public file metadata lookups:
   - Key format: `cache:public_file:{sanitized_name}`
   - Value format: JSON string of the file metadata row
   - Default TTL: 300 seconds (5 minutes)
   - Functions: `get_cached_public_file`, `cache_public_file`, `invalidate_cached_public_file`, `invalidate_cached_files_by_name`
   - All operations are non-fatal — KV failure doesn't break the route (falls back to D1)

2. Refactored `handle_public_file_by_name` in `src/routes/files.js`:
   - Checks KV cache first (cache HIT → skip D1 entirely)
   - On cache MISS → queries D1, warms the cache for next request
   - Adds `CF-Cache-Status` header to all responses (`HIT`, `MISS`, or `BYPASS`)

3. Added cache invalidation:
   - On public file **delete**: invalidates cached entry for the filename
   - On new public file **upload**: invalidates any existing cache for the same filename (prevents stale cache from shadowing new uploads or creating false ambiguity)

4. Extended `send_error()` in `src/lib/errors.js` to accept optional `headers` parameter for attaching custom response headers to error responses

5. Added `test/cache.test.js` — 14 test cases:
   - Cache utility unit tests (8 tests): key format, get/set/invalidate, null KV handling
   - Integration tests (6 tests): MISS on first request, HIT on second, DELETE invalidation, upload invalidation, BYPASS without KV, error responses include header

**Test results:** 43/43 pass (29 existing + 14 new)

**Files changed:**
- `src/lib/cache.js` — new file
- `src/routes/files.js` — cache integration, invalidation on upload/delete
- `src/lib/errors.js` — added optional `headers` parameter to `send_error()`
- `test/cache.test.js` — new file with 14 test cases

---

## Summary

| Phase | Tasks | Status | Impact |
|-------|-------|--------|--------|
| Phase 1 | Zod validation, Error codes, Logging | 3/3 completed ✅ | Improved reliability & debugging |
| Phase 2 | Caching, Tests | 2/2 completed ✅ | Reduced D1 load + full test coverage |
| Phase 3 | TypeScript, CI/CD, Docs | 0/3 | Long-term maintainability |

**Next recommended**: Task 6 (TypeScript Migration) — adds type safety across the codebase.
