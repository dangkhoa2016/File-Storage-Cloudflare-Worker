# File Storage - Cloudflare Worker

> 🌐 Language / Ngôn ngữ: [English](README.md) | **Tiếng Việt**

Cloudflare Worker gateway cho lưu trữ file, được xây dựng bằng Hono.js. Metadata nằm trong D1, còn nội dung file có thể nằm trong Cloudflare R2, Cloudflare KV, D1, hoặc các object store bên ngoài như AWS S3, Wasabi, Tebi, Filebase và Backblaze B2.

## Chức năng chính

- Upload file bằng `multipart/form-data` hoặc raw request body.
- Lưu metadata trong D1 và stream nội dung từ storage adapter được chọn.
- Hỗ trợ file riêng tư và file public.
- Resolve file public theo đúng tên file tại `/files/:name`.
- Lưu cấu hình provider theo từng user vào D1 ở dạng mã hóa sau khi upload thành công nếu `STORAGE_SETTINGS_MASTER_KEY` được cấu hình.

## Các `storage_type` được hỗ trợ

| `storage_type` | Nơi lưu trữ | Kiểu cấu hình | Ghi chú |
| --- | --- | --- | --- |
| `r2` | Cloudflare R2 (`FILE_BUCKET`) | Chỉ cần binding | Đích upload mặc định |
| `kv` | Cloudflare KV (`FILE_KV`) | Chỉ cần binding | Buffer toàn bộ object trong bộ nhớ |
| `d1` | Bảng `file_contents` trong D1 (`FILE_DB`) | Chỉ cần binding | Nghiêng về text, không hỗ trợ Range |
| `s3` | AWS S3 | Env hoặc credential theo request | SigV4 path-style |
| `wasabi` | Wasabi | Env hoặc credential theo request | Adapter S3-compatible |
| `tebi` | Tebi | Env hoặc credential theo request | Adapter S3-compatible |
| `filebase` | Filebase | Env hoặc credential theo request | Adapter S3-compatible |
| `backblaze` | Backblaze B2 | Env hoặc credential theo request | Native B2 API, cần biết trước kích thước upload |

## Các route API

| Method | Path | Auth | Mô tả |
| --- | --- | --- | --- |
| `GET` | `/health` | Không | Health check |
| `POST` | `/files` | Bắt buộc Bearer token | Upload file |
| `GET` | `/files` | Bắt buộc Bearer token | Liệt kê file của user đang đăng nhập |
| `GET` | `/files/:id` | Tùy chọn | Lấy metadata file theo UUID |
| `GET` | `/files/:name` | Tùy chọn | Stream inline file public có tên duy nhất |
| `GET` | `/files/:id/content` | Tùy chọn | Stream nội dung inline |
| `GET` | `/files/:id/download` | Tùy chọn | Tải file với `attachment` |
| `DELETE` | `/files/:id` | Bắt buộc Bearer token | Soft-delete metadata và cố gắng xóa object |

## Mô hình auth và phân quyền

- Xác thực dùng `Authorization: Bearer <token>`.
- Token được tra trong bảng D1 `users`, không đọc từ một biến token tĩnh trong runtime.
- User seed local nằm trong `seeds/0001_users.sql`.
- File `private` chỉ owner mới xem được.
- File `public` có thể truy cập không cần token.
- `/files/:name` chỉ match file `public`, còn hoạt động, và có tên chính xác sau khi sanitize.
- Nếu có nhiều file public trùng tên, `/files/:name` sẽ trả `409 PUBLIC_FILE_NAME_AMBIGUOUS` thay vì đoán ngẫu nhiên một bản ghi.

## Upload request

Endpoint upload chấp nhận hai kiểu body:

1. `multipart/form-data`
2. raw request body, thường là `application/octet-stream` hoặc `text/plain`

### Đầu vào chung

| Đầu vào | Vị trí | Mô tả |
| --- | --- | --- |
| `access_level` | Query string | `private` hoặc `public`. Mặc định là `private`. |
| `storage_type` | Query string, multipart field, hoặc header `x-storage-type` | Adapter lưu trữ sẽ dùng. Mặc định là `r2`. |
| `checksum` | Multipart field hoặc header `x-checksum` | Checksum tùy chọn được forward cho adapter khi có hỗ trợ. |
| filename | Tên file multipart hoặc header `x-filename` | Được lưu vào metadata sau khi sanitize |

### Ví dụ upload multipart

```bash
curl -s \
  -X POST "http://localhost:8787/files?access_level=public" \
  -H "Authorization: Bearer dev-token-user-1-change-me" \
  -F "file=@./demo.txt;type=text/plain" \
  -F "storage_type=r2"
```

### Ví dụ upload raw body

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

### Dạng phản hồi upload

Upload thành công trả `201` kèm dòng metadata trong D1:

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

## Quy ước download

- `GET /files/:id/content` stream nội dung inline.
- `GET /files/:id/download` stream cùng object nhưng với `Content-Disposition: attachment`.
- `GET /files/:name` là route tiện lợi cho tên file public duy nhất và luôn trả inline.
- Range request được hỗ trợ với các backend có hỗ trợ. Adapter D1 content luôn trả toàn bộ nội dung.

Ví dụ:

```bash
curl -s "http://localhost:8787/files/report.txt"
curl -OJ -H "Authorization: Bearer dev-token-user-1-change-me" \
  "http://localhost:8787/files/<file-id>/download"
```

## Thứ tự resolve credential provider

Với các adapter cần credential, cấu hình được resolve theo thứ tự:

1. Biến môi trường của Worker
2. Cấu hình gửi kèm request
3. Cấu hình theo user đã được mã hóa và lưu trong D1

Giá trị trong env luôn ưu tiên hơn request.

### Provider S3-compatible

S3, Wasabi, Tebi và Filebase dùng cùng một dạng cấu hình:

| Khóa | Ví dụ env | Ví dụ multipart field | Ví dụ header |
| --- | --- | --- | --- |
| access key id | `S3_ACCESS_KEY_ID` | `s3_access_key_id` | `x-s3-access-key-id` |
| secret access key | `S3_SECRET_ACCESS_KEY` | `s3_secret_access_key` | `x-s3-secret-access-key` |
| region | `S3_REGION` | `s3_region` | `x-s3-region` |
| bucket name | `S3_BUCKET_NAME` | `s3_bucket_name` | `x-s3-bucket-name` |
| endpoint URL | `S3_ENDPOINT_URL` | `s3_endpoint_url` | `x-s3-endpoint-url` |

Với Wasabi, Tebi và Filebase thì dùng các prefix `WASABI_*`, `TEBI_*`, `FILEBASE_*` tương ứng.

### Backblaze B2

Backblaze dùng tên trường native của B2:

| Khóa | Env var | Multipart field | Header |
| --- | --- | --- | --- |
| application key id | `B2_APPLICATION_KEY_ID` | `b2_application_key_id` | `x-b2-application-key-id` |
| application key | `B2_APPLICATION_KEY` | `b2_application_key` | `x-b2-application-key` |
| bucket id | `B2_BUCKET_ID` | `b2_bucket_id` | `x-b2-bucket-id` |

## Mô hình dữ liệu và migration

Những đối tượng D1 chính:

- `files`: bảng metadata
- `file_contents`: nội dung inline cho `storage_type=d1`
- `users`: nguồn xác thực Bearer token
- `user_storage_settings`: cấu hình provider theo user được mã hóa

Những migration quan trọng:

| Migration | Mục đích |
| --- | --- |
| `0001_create_files_table.sql` | Bảng metadata file |
| `0002_add_file_contents_table.sql` | Lưu nội dung inline trong D1 |
| `0003_create_users_table.sql` | Xác thực dựa trên D1 |
| `0004_create_user_storage_settings_table.sql` | Lưu cấu hình provider đã mã hóa |
| `0005_add_public_filename_lookup_index.sql` | Partial index cho truy vấn `/files/:name` |

## Cấu trúc project

```text
src/
├── index.js                       # entrypoint của Hono app
├── config/
│   ├── debug.js                   # các cờ DEBUG_*
│   └── env.js                     # parse runtime config
├── lib/
│   ├── auth.js                    # Bearer-token auth qua bảng D1 users
│   ├── cors.js                    # kiểm tra origin và preflight
│   ├── errors.js                  # JSON error payload
│   ├── logger.js                  # request log và debug log
│   ├── rate_limit.js              # tích hợp Cloudflare Rate Limiting
│   └── security_headers.js        # middleware security headers
├── routes/
│   ├── files.js                   # upload/list/metadata/content/delete
│   └── health.js                  # /health
└── services/
    ├── d1_*.js                    # metadata, users, stored settings trong D1
    └── storage/                   # storage adapters và registry
```

## Phát triển cục bộ

1. Cài dependencies:

```bash
npm install
```

2. Copy default local nếu cần:

```bash
cp .dev.vars.example .dev.vars
```

3. Chạy migration D1 local:

```bash
npm run db:migrate:local
```

4. Sửa `seeds/0001_users.sql` nếu bạn muốn token local riêng, sau đó seed bảng users:

```bash
npm run db:seed:local
```

5. Khởi động worker:

```bash
npm run dev
```

6. Thử các helper trong `manual/`, ví dụ:

```bash
bash manual/upload_r2.sh
FILE_ID=<uuid> bash manual/retrieve_r2.sh
```

### Biến local hữu ích

| Biến | Mặc định | Mục đích |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | thân thiện với localhost | Danh sách origin CORS |
| `LOG_LEVEL` | `info` | Mức độ chi tiết log |
| `ENABLE_STRUCTURED_LOGGING` | `true` | Định dạng log JSON |
| `MAX_UPLOAD_SIZE_BYTES` | `10485760` | Giới hạn kích thước upload |
| `STORAGE_SETTINGS_MASTER_KEY` | chưa set | Bật lưu cấu hình provider đã mã hóa |
| `DEBUG_SQL` | `false` | In câu SQL |
| `DEBUG_D1` | `false` | In log adapter D1 content |
| `DEBUG_S3` | `false` | In log adapter S3-compatible |

Xem `.dev.vars.example` để có danh sách đầy đủ, bao gồm cả credential global tùy chọn cho provider.

## Validation và script hỗ trợ

- `npm test` chạy Node test suite.
- `bash test/scripts/auth.sh` kiểm tra hành vi auth.
- `bash test/scripts/curl.sh` chạy bộ shell test cho các provider đã cấu hình.
- Thư mục `manual/` chứa các helper upload và retrieve theo từng provider.

## Triển khai

Nên dùng các script có sẵn thay vì gọi Wrangler thủ công cho staging và production:

```bash
npm run deploy:dev
npm run deploy:staging
npm run deploy:prod
```

Với staging và production, `deploy.js` sẽ render `wrangler.staging.jsonc` hoặc `wrangler.prod.jsonc` từ template và file env tương ứng.

Thứ tự rollout thường dùng:

1. Điền `.env.staging` hoặc `.env.production`.
2. Nếu cần, render config bằng `npm run render:staging-config` hoặc `npm run render:prod-config`.
3. Apply migration D1 trên remote.
4. Seed hoặc cập nhật bảng `users`.
5. Deploy worker.

Ví dụ lệnh migration:

```bash
npm run db:migrate:staging:remote
npm run db:migrate:prod:remote
```