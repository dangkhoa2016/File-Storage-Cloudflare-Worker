# Tài liệu API

> 🌐 Language / Ngôn ngữ: [English](API.md) | **Tiếng Việt**

## Base URL

```
https://<your-worker>.workers.dev
```

## Xác thực

Hầu hết các endpoint yêu cầu Bearer token. Token được xác thực thông qua bảng D1 `users`.

```
Authorization: Bearer <token>
```

| Chế độ Auth | Hành vi |
|-----------|----------|
| **Bắt buộc** | Request bị từ chối với `401` nếu không có token hợp lệ |
| **Tùy chọn** | Token được chấp nhận nếu có; `owner_id` được điền vào request. Tài nguyên public có thể truy cập không cần token |

## Định dạng phản hồi chung

### Phản hồi thành công

```json
{
  "data": { ... }
}
```

### Phản hồi lỗi

```json
{
  "error": "Thông báo dễ hiểu",
  "code": "ERROR_CODE",
  "details": [ ... ]
}
```

Trường `details` là tùy chọn, chỉ xuất hiện trong lỗi xác thực (chứa mảng thông báo chi tiết theo từng trường).

---

## Các Endpoint

### Health Check

```
GET /health
```

**Auth:** Không yêu cầu

**Phản hồi:** `200 OK`

```json
{
  "status": "ok"
}
```

---

### Upload File

```
POST /files
```

**Auth:** Bắt buộc

**Rate Limit:** `UPLOAD_RATE_LIMITER` (theo `cf-connecting-ip` hoặc `x-forwarded-for`)

#### Query Parameters

| Tham số | Kiểu | Bắt buộc | Mặc định | Mô tả |
|-----------|------|----------|---------|-------------|
| `access_level` | `public` \| `private` | Không | `private` | Chế độ hiển thị của file |
| `storage_type` | string | Không | `r2` | Storage adapter sẽ dùng (xem danh sách bên dưới) |

#### Request Body — Cách 1: `multipart/form-data`

| Trường | Kiểu | Bắt buộc | Mô tả |
|-------|------|----------|-------------|
| `file` | File | **Có** | File cần upload |
| `checksum` | string | Không | Checksum tùy chọn (tối đa 128 ký tự), được chuyển cho adapter |
| `storage_type` | string | Không | Ghi đè query parameter nếu có |

**Ví dụ:**

```bash
curl -X POST "https://<worker>/files?access_level=public" \
  -H "Authorization: Bearer <token>" \
  -F "file=@./report.pdf;type=application/pdf" \
  -F "storage_type=r2"
```

#### Request Body — Cách 2: Raw Body (`application/octet-stream` hoặc `text/plain`)

Request body là nội dung file thô. Hoạt động với bất kỳ content type nào — thường dùng `application/octet-stream` cho dữ liệu nhị phân hoặc `text/plain` cho văn bản thuần. Metadata được truyền qua header:

| Header | Kiểu | Bắt buộc | Mô tả |
|--------|------|----------|-------------|
| `x-filename` | string | Không | Tên file cho metadata (tối đa 255 ký tự). Mặc định: `upload` |
| `x-checksum` | string | Không | Checksum tùy chọn (tối đa 128 ký tự) |
| `x-storage-type` | string | Không | Storage adapter sẽ dùng |
| `content-length` | number | Không | Kích thước file theo byte |

**Ví dụ — file nhị phân:**

```bash
curl -X POST "https://<worker>/files" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/octet-stream" \
  -H "x-filename: data.bin" \
  -H "x-storage-type: s3" \
  --data-binary @./data.bin
```

**Ví dụ — plain text qua heredoc:**

```bash
curl -X POST "https://<worker>/files" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: text/plain" \
  -H "x-filename: notes.txt" \
  -d "$(cat <<'EOF'
Dòng thứ nhất
Dòng thứ hai
Dòng thứ ba
EOF
)"
```

#### Phản hồi thành công: `201 Created`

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

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 400 | `INVALID_QUERY` | Query parameters không hợp lệ |
| 400 | `INVALID_BODY` | Không thể parse body multipart |
| 400 | `INVALID_FILE` | Trường `file` không phải là File object hợp lệ |
| 400 | `MISSING_FILE` | Không có trường `file` trong form data |
| 400 | `MISSING_BODY` | Body rỗng cho upload octet-stream |
| 400 | `FILE_TOO_LARGE` | File vượt quá `MAX_UPLOAD_SIZE_BYTES` (mặc định 10MB) |
| 400 | `UNSUPPORTED_STORAGE_TYPE` | Storage type không có trong registry |
| 400 | `MISSING_PROVIDER_CONFIG` | Thiếu credential provider bắt buộc |
| 401 | `MISSING_TOKEN` | Không có Authorization header |
| 401 | `INVALID_TOKEN` | Token không tìm thấy trong bảng users |
| 429 | `RATE_LIMIT_EXCEEDED` | Quá nhiều request |
| 501 | `NOT_IMPLEMENTED` | Storage type đã đăng ký nhưng chưa implement |
| 502 | `UPLOAD_FAILED` | Storage provider trả về lỗi |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 `FILE_DB` |
| 503 | `STORAGE_NOT_CONFIGURED` | Thiếu binding storage (vd: `FILE_BUCKET`) |

---

### Danh sách File

```
GET /files
```

**Auth:** Bắt buộc

Trả về danh sách file thuộc về user đã xác thực, sắp xếp theo ngày tạo (mới nhất trước). Chỉ trả về các file còn hoạt động (chưa xóa).

#### Query Parameters

| Tham số | Kiểu | Bắt buộc | Mặc định | Mô tả |
|-----------|------|----------|---------|-------------|
| `limit` | integer (1-100) | Không | `50` | Số lượng file trả về |
| `offset` | integer (>=0) | Không | `0` | Số lượng file bỏ qua |

**Ví dụ:**

```bash
curl -H "Authorization: Bearer <token>" \
  "https://<worker>/files?limit=20&offset=40"
```

#### Phản hồi thành công: `200 OK`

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

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 400 | `INVALID_QUERY` | Giá trị `limit` hoặc `offset` không hợp lệ |
| 401 | `MISSING_TOKEN` | Không có Authorization header |
| 401 | `INVALID_TOKEN` | Token không hợp lệ |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |

---

### Lấy Metadata File

```
GET /files/:id
```

**Auth:** Tùy chọn

Trả về metadata của file theo UUID. File public ai cũng xem được; file private yêu cầu token của owner.

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `id` | UUID | **Có** | UUID của file (định dạng: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`) |

**Ví dụ:**

```bash
curl "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000"
```

#### Phản hồi thành công: `200 OK`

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

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | File private bị truy cập bởi người không phải owner |
| 404 | `FILE_NOT_FOUND` | File không tồn tại hoặc đã bị xóa |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |

---

### Stream Nội dung File (Inline)

```
GET /files/:id/content
```

**Auth:** Tùy chọn

Stream nội dung file với `Content-Disposition: inline`. Hỗ trợ HTTP Range requests.

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `id` | UUID | **Có** | UUID của file |

#### Headers

| Header | Kiểu | Bắt buộc | Mô tả |
|--------|------|----------|-------------|
| `Range` | string | Không | HTTP Range header (vd: `bytes=0-1023`) |

**Ví dụ:**

```bash
curl "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/content"
```

#### Phản hồi thành công: `200 OK` hoặc `206 Partial Content`

- `Content-Type`: trùng với `mime_type` của file
- `Content-Disposition`: `inline; filename="<name>"`
- `Content-Length`: kích thước file theo byte
- `Cache-Control`: `public, max-age=3600` cho file public, `no-store` cho file private
- `X-Content-Type-Options`: `nosniff`

Với range requests:
- `206 Partial Content` được trả về khi storage backend hỗ trợ range
- Phản hồi chứa byte range đã yêu cầu

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | File private bị truy cập bởi người không phải owner |
| 404 | `FILE_NOT_FOUND` | File không tồn tại hoặc chưa sẵn sàng |
| 404 | `OBJECT_NOT_FOUND` | Dữ liệu file không tìm thấy trong storage backend |
| 500 | `ADAPTER_NOT_FOUND` | Không có adapter cho storage type của file |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |
| 503 | `STORAGE_NOT_CONFIGURED` | Thiếu binding storage |
| 503 | `MISSING_PROVIDER_CONFIG` | Chưa cấu hình credential provider |

---

### Tải File (Attachment)

```
GET /files/:id/download
```

**Auth:** Tùy chọn

Giống `/files/:id/content` nhưng với `Content-Disposition: attachment` để trình duyệt tải file về. Hỗ trợ HTTP Range requests.

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `id` | UUID | **Có** | UUID của file |

**Ví dụ:**

```bash
curl -OJ -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/download"
```

#### Phản hồi thành công: `200 OK` hoặc `206 Partial Content`

Cùng headers như `/content` ngoại trừ:
- `Content-Disposition`: `attachment; filename="<name>"`

#### Phản hồi lỗi

Giống `/files/:id/content`.

---

### Lấy File Public Theo Tên

```
GET /files/:name
```

**Auth:** Tùy chọn

Lấy file public theo chính xác tên file. Chỉ khớp các file đang hoạt động với `access_level=public`. Tên file được sanitize (loại bỏ ký tự duyệt thư mục).

**Caching:** Phản hồi được cache trong KV trong 5 phút. Header `CF-Cache-Status` cho biết trạng thái cache (`HIT`, `MISS`, hoặc `BYPASS`).

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `name` | string | **Có** | Tên file chính xác (đã sanitize, tối đa 255 ký tự) |

**Ví dụ:**

```bash
curl "https://<worker>/files/report.txt"
```

#### Phản hồi thành công: `200 OK`

Giống `/files/:id/content` với `Content-Disposition: inline` và header `CF-Cache-Status`.

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 400 | `INVALID_FILE_NAME` | Tên file trống hoặc chứa ký tự không hợp lệ sau sanitize |
| 404 | `FILE_NOT_FOUND` | Không có file public nào với tên này |
| 409 | `PUBLIC_FILE_NAME_AMBIGUOUS` | Nhiều file public trùng tên; hãy dùng route UUID |
| 429 | `RATE_LIMIT_EXCEEDED` | Quá nhiều request |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |

---

### Duplicate File (Tạo bản sao)

```
POST /files/:id/duplicate
POST /files/duplicate
```

**Auth:** Bắt buộc

Tạo một bản sao của file mà người gọi đã sở hữu. Bản sao tham chiếu về file gốc
qua `origin_file_id` và `replica_group_id`; nhờ đó các endpoint phục vụ file có
thể failover giữa các bản sao khi provider chính bị lỗi hoặc bị rate-limit.

Dữ liệu nguồn được stream từ provider gốc dùng credential đã lưu trong
`user_storage_settings` (lưu lần đầu khi upload file gốc). Provider đích nhận
bytes qua adapter tương ứng:

- **Cùng provider với file gốc** → dùng lại credential gốc và gắn hậu tố
  ` - copy` (kèm số đếm tăng dần nếu cần) vào tên file để danh sách dễ đọc.
- **Provider khác, credential đã được lưu** → dùng lại credential đã lưu, không
  cần gửi gì thêm.
- **Provider khác, chưa có credential nào được lưu** → đọc credential từ
  request body (multipart fields hoặc các header tương ứng), validate, upload,
  rồi lưu vào `user_storage_settings` khi thành công.

File mới kế thừa `access_level`, `mime_type`, `size`, `extension`, `checksum`
từ file gốc. Cờ `is_replica` được đặt thành `1`.

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `id` | UUID | Khi dùng `POST /files/:id/duplicate` | UUID file gốc |

#### Request Body (JSON hoặc multipart/form-data)

| Trường | Kiểu | Bắt buộc | Mô tả |
|-------|------|----------|-------------|
| `file_id` | UUID | Cái này hoặc `file_name` | ID file nguồn |
| `file_name` | string | Cái này hoặc `file_id` | Tên file nguồn mà người gọi sở hữu |
| `target_storage_type` | string | Không | Mặc định = `storage_type` của file gốc |

Có thể truyền thêm các trường credential của adapter (vd: `s3_access_key_id`,
`s3_secret_access_key`, `s3_region`, `s3_bucket_name`, `s3_endpoint_url`) khi
đổi provider và chưa có credential nào được lưu.

**Ví dụ — duplicate sang cùng provider:**

```bash
curl -X POST -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000/duplicate"
```

**Ví dụ — duplicate sang provider khác:**

```bash
curl -X POST -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{ "file_id": "550e8400-...", "target_storage_type": "wasabi" }' \
  "https://<worker>/files/duplicate"
```

#### Phản hồi thành công: `201 Created`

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

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 400 | `INVALID_BODY` | Thiếu cả `file_id` lẫn `file_name` |
| 400 | `MISSING_PROVIDER_CONFIG` | Credential provider đích chưa đủ |
| 400 | `UNSUPPORTED_STORAGE_TYPE` | `target_storage_type` không nhận diện được |
| 401 | `MISSING_TOKEN` / `INVALID_TOKEN` | Xác thực thất bại |
| 403 | `ACCESS_DENIED` | Người gọi không sở hữu file gốc |
| 404 | `FILE_NOT_FOUND` | Không tìm thấy file nguồn (theo id hoặc name) |
| 409 | `FILE_NAME_AMBIGUOUS_OWNER` | `file_name` trùng với nhiều file; nên dùng `file_id` |
| 409 | `ORIGIN_NOT_READY` | File nguồn chưa ở trạng thái `ready` |
| 413 | `FILE_TOO_LARGE` | File nguồn vượt `MAX_DUPLICATE_SIZE_BYTES` |
| 501 | `NOT_IMPLEMENTED` | Adapter đích chưa được implement |
| 502 | `ORIGIN_OBJECT_MISSING` | Không đọc được bytes từ provider gốc |
| 502 | `DUPLICATE_FAILED` | Provider đích từ chối upload |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |
| 503 | `STORAGE_NOT_CONFIGURED` | Thiếu binding ở provider gốc hoặc đích |
| 503 | `MISSING_PROVIDER_CONFIG` | Không load được credential của provider gốc |

---

### Xóa File

```
DELETE /files/:id
```

**Auth:** Bắt buộc

Soft-delete metadata của file và cố gắng xóa vật lý khỏi storage backend. Chỉ owner mới có thể xóa file của họ.

Nếu file là public, cache entry KV cho tên file sẽ bị invalidate.

#### Path Parameters

| Tham số | Kiểu | Bắt buộc | Mô tả |
|-----------|------|----------|-------------|
| `id` | UUID | **Có** | UUID của file |

**Ví dụ:**

```bash
curl -X DELETE -H "Authorization: Bearer <token>" \
  "https://<worker>/files/550e8400-e29b-41d4-a716-446655440000"
```

#### Phản hồi thành công: `200 OK`

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "deleted": true
  }
}
```

#### Phản hồi lỗi

| Status | Code | Mô tả |
|--------|------|-------------|
| 403 | `ACCESS_DENIED` | Người không phải owner cố xóa file |
| 404 | `FILE_NOT_FOUND` | File không tồn tại hoặc đã bị xóa |
| 401 | `MISSING_TOKEN` | Không có Authorization header |
| 401 | `INVALID_TOKEN` | Token không hợp lệ |
| 503 | `DB_NOT_CONFIGURED` | Thiếu binding D1 |

---

## Tham chiếu Error Codes

### Lỗi Xác thực

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `MISSING_TOKEN` | 401 | Yêu cầu Authorization header với Bearer token |
| `INVALID_TOKEN` | 401 | Token không tìm thấy trong bảng users |
| `ACCESS_DENIED` | 403 | User không có quyền truy cập tài nguyên này |
| `AUTH_NOT_CONFIGURED` | 503 | Bảng users hoặc binding D1 chưa được cấu hình |

### Lỗi Xác thực Dữ liệu

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `INVALID_QUERY` | 400 | Query parameters không đúng schema |
| `INVALID_BODY` | 400 | Không thể parse request body |
| `INVALID_FILE` | 400 | Trường file không phải là File object hợp lệ |
| `INVALID_FILE_NAME` | 400 | Tên file trống hoặc không hợp lệ sau sanitize |
| `MISSING_FILE` | 400 | Thiếu trường `file` bắt buộc trong form data |
| `MISSING_BODY` | 400 | Request body bắt buộc nhưng bị trống |

### Lỗi Storage

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `UNSUPPORTED_STORAGE_TYPE` | 400 | Storage type không có trong registry |
| `NOT_IMPLEMENTED` | 501 | Storage type đã đăng ký nhưng adapter chưa implement |
| `STORAGE_NOT_CONFIGURED` | 503 | Binding storage (vd: bucket R2) bị thiếu |
| `MISSING_PROVIDER_CONFIG` | 400 | Thiếu credential provider bắt buộc (vd: key S3) |
| `UPLOAD_FAILED` | 502 | Storage provider trả về lỗi trong lúc upload |

### Lỗi File

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `FILE_NOT_FOUND` | 404 | Không tìm thấy metadata file hoặc đã bị xóa |
| `FILE_TOO_LARGE` | 413 | File vượt quá `MAX_UPLOAD_SIZE_BYTES` |
| `OBJECT_NOT_FOUND` | 404 | Không tìm thấy dữ liệu file trong storage backend |
| `PUBLIC_FILE_NAME_AMBIGUOUS` | 409 | Nhiều file public trùng tên |

### Lỗi Duplicate / Replica

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `FILE_NAME_AMBIGUOUS_OWNER` | 409 | `file_name` trùng với nhiều file của người gọi |
| `ORIGIN_NOT_READY` | 409 | File nguồn chưa ở trạng thái `ready` |
| `ORIGIN_OBJECT_MISSING` | 502 | Không đọc được bytes từ provider gốc |
| `DUPLICATE_FAILED` | 502 | Provider đích từ chối upload trong lúc duplicate |
| `ALL_REPLICAS_FAILED` | 502 | Mọi replica trong nhóm đều fail khi phục vụ file |

### Lỗi Hệ thống

| Code | HTTP Status | Mô tả |
|------|-------------|-------------|
| `DB_NOT_CONFIGURED` | 503 | Thiếu binding D1 `FILE_DB` |
| `ADAPTER_NOT_FOUND` | 500 | Không tìm thấy storage adapter cho storage type của file |
| `ROUTE_NOT_FOUND` | 404 | Đường dẫn request không khớp route nào |
| `INTERNAL_SERVER_ERROR` | 500 | Lỗi server bất ngờ |
| `RATE_LIMIT_EXCEEDED` | 429 | Vượt giới hạn tần suất request |
| `ORIGIN_NOT_ALLOWED` | 403 | Request origin không nằm trong `ALLOWED_ORIGINS` |

---

## Các Storage Type được hỗ trợ

| Type | Backend | Kiểu Credential | Ghi chú |
|------|---------|------------------|-------|
| `r2` | Cloudflare R2 (`FILE_BUCKET`) | Chỉ binding | Đích upload mặc định, hỗ trợ Range |
| `kv` | Cloudflare KV (`FILE_KV`) | Chỉ binding | Buffer toàn bộ object trong bộ nhớ |
| `d1` | Bảng D1 `file_contents` | Chỉ binding | Nghiêng về text, không hỗ trợ Range |
| `s3` | AWS S3 | Env hoặc credential theo request | SigV4 path-style requests |
| `wasabi` | Wasabi | Env hoặc credential theo request | Adapter S3-compatible |
| `tebi` | Tebi | Env hoặc credential theo request | Adapter S3-compatible |
| `filebase` | Filebase | Env hoặc credential theo request | Adapter S3-compatible |
| `backblaze` | Backblaze B2 | Env hoặc credential theo request | Native B2 API, cần biết trước kích thước upload |

---

## Thứ tự Resolve Credential Provider

Với các adapter cần credential (S3, Wasabi, Tebi, Filebase, Backblaze), cấu hình được resolve theo thứ tự:

1. **Biến môi trường Worker** (vd: `S3_ACCESS_KEY_ID`) — luôn ưu tiên cao nhất
2. **Credential cung cấp qua request** (form fields hoặc headers)
3. **Cấu hình đã mã hóa theo user** lưu trong bảng D1 `user_storage_settings` (được lưu sau khi upload thành công khi `STORAGE_SETTINGS_MASTER_KEY` được cấu hình)

### Provider S3-Compatible (S3, Wasabi, Tebi, Filebase)

| Config Key | Environment Variable | Form Field | Header |
|------------|---------------------|------------|--------|
| Access Key ID | `S3_ACCESS_KEY_ID` | `s3_access_key_id` | `x-s3-access-key-id` |
| Secret Access Key | `S3_SECRET_ACCESS_KEY` | `s3_secret_access_key` | `x-s3-secret-access-key` |
| Region | `S3_REGION` | `s3_region` | `x-s3-region` |
| Bucket Name | `S3_BUCKET_NAME` | `s3_bucket_name` | `x-s3-bucket-name` |
| Endpoint URL | `S3_ENDPOINT_URL` | `s3_endpoint_url` | `x-s3-endpoint-url` |

Prefix riêng cho từng provider cũng được hỗ trợ: `WASABI_*`, `TEBI_*`, `FILEBASE_*`.

### Backblaze B2

| Config Key | Environment Variable | Form Field | Header |
|------------|---------------------|------------|--------|
| Application Key ID | `B2_APPLICATION_KEY_ID` | `b2_application_key_id` | `x-b2-application-key-id` |
| Application Key | `B2_APPLICATION_KEY` | `b2_application_key` | `x-b2-application-key` |
| Bucket ID | `B2_BUCKET_ID` | `b2_bucket_id` | `x-b2-bucket-id` |

---

## CORS

API hỗ trợ Cross-Origin Resource Sharing. Cấu hình `ALLOWED_ORIGINS` trong môi trường worker. Preflight (`OPTIONS`) requests được xử lý tự động.

## Rate Limiting

Rate limits được enforced thông qua Cloudflare native `RateLimiter` bindings:

| Endpoint | Binding | Key |
|----------|---------|-----|
| `POST /files` | `UPLOAD_RATE_LIMITER` | Địa chỉ IP |
| `POST /files/duplicate` | `UPLOAD_RATE_LIMITER` | Địa chỉ IP |
| `POST /files/:id/duplicate` | `UPLOAD_RATE_LIMITER` | Địa chỉ IP |
| `GET /files/:name` | `DOWNLOAD_RATE_LIMITER` | Địa chỉ IP |
| `GET /files/:id/content` | `DOWNLOAD_RATE_LIMITER` | Địa chỉ IP |
| `GET /files/:id/download` | `DOWNLOAD_RATE_LIMITER` | Địa chỉ IP |

Khi binding vắng mặt (vd: phát triển local), rate limiting bị vô hiệu hóa.

## Replica & Failover

Mỗi row trong bảng `files` thuộc về một *replica group*. File mới upload là
thành viên duy nhất của nhóm chính nó (`replica_group_id` bằng `id`); các bản
sao tạo qua endpoint duplicate sẽ dùng chung `replica_group_id` với file nguồn.
Khi một request tải file resolve được row metadata, worker random một replica
khỏe mạnh trong nhóm để stream bytes về. Nếu replica đó lỗi, worker thử tiếp
replica kế bên; chỉ khi *tất cả* replica đều fail thì request mới trả
`502 ALL_REPLICAS_FAILED`.

Lợi ích:

- Phân tán traffic đọc giữa nhiều provider, giảm nguy cơ chạm rate limit của
  từng provider.
- Vượt qua sự cố của một provider khi vẫn còn ít nhất một replica truy cập
  được.

`GET /files/:name` cũng theo logic này: nhiều row public trùng tên sẽ được gộp
thành một file logic nếu chúng thuộc cùng một replica group. Trùng tên giữa các
group khác nhau vẫn trả `409 PUBLIC_FILE_NAME_AMBIGUOUS`.

Cấu hình:

| Biến | Mặc định | Mô tả |
|----------|---------|-------------|
| `REPLICA_FAILOVER_ENABLED` | `true` | Đặt `false` để tắt failover, luôn phục vụ từ row gốc |
| `MAX_DUPLICATE_SIZE_BYTES` | `MAX_UPLOAD_SIZE_BYTES` | Giới hạn kích thước cho mỗi request duplicate |

## Schema Metadata File

Tất cả phản hồi metadata file đều gồm các trường sau:

| Trường | Kiểu | Mô tả |
|-------|------|-------------|
| `id` | UUID (string) | Định danh file duy nhất |
| `name` | string | Tên file đã sanitize |
| `size` | integer | Kích thước file theo byte |
| `mime_type` | string | Content type (vd: `application/pdf`) |
| `extension` | string \| null | Phần mở rộng file (chữ thường, không dấu chấm) |
| `status` | string | Trạng thái file: `pending` → `ready` hoặc `deleted` |
| `storage_type` | string | Storage adapter đã dùng |
| `access_level` | string | `public` hoặc `private` |
| `owner_id` | integer | ID của user đã upload file |
| `checksum` | string \| null | Checksum tùy chọn cung cấp lúc upload |
| `external_id` | string \| null | Định danh object phía provider |
| `origin_file_id` | UUID \| null | Parent trực tiếp khi row này là bản sao |
| `replica_group_id` | UUID | ID nhóm replica; bằng `id` khi không phải bản sao |
| `is_replica` | integer | `1` khi row là bản sao, `0` nếu là bản gốc |
| `created_at` | string (datetime) | Thời điểm tạo |
| `updated_at` | string (datetime) | Thời điểm cập nhật lần cuối |
| `deleted_at` | string \| null | Thời điểm soft-delete (null nếu đang hoạt động) |
