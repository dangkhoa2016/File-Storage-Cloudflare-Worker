<aside>
🎯

**Mục tiêu**

Thêm khả năng **duplicate (nhân bản) file** sang cùng hoặc khác provider, và khi phục vụ file thì **random pick giữa bản gốc + các bản sao** để: (1) phân tán tải, tránh rate-limit của provider; (2) có **failover** khi provider bị lỗi/tắt; (3) tận dụng credential đã lưu của user trong `user_storage_settings`.

</aside>

## 1. Bối cảnh & hiện trạng

- Repo: [dangkhoa2016/File-Storage-Cloudflare-Worker @ refactor](https://github.com/dangkhoa2016/File-Storage-Cloudflare-Worker/tree/refactor)
- Stack: Cloudflare Worker + Hono.js, D1 (metadata), R2/KV/D1/S3-compat/B2 (content).
- Các bảng D1 liên quan:
    - `files` — metadata mỗi file (id UUID, name, size, mime_type, `storage_type`, `access_level`, `owner_id`, `external_id`, …).
    - `user_storage_settings` — credential provider đã mã hóa, khóa `(user_id, storage_type)`, được upsert sau khi upload thành công nếu `STORAGE_SETTINGS_MASTER_KEY` được cấu hình.
- Luồng phục vụ hiện tại: `GET /files/:id/content|download` và `GET /files/:name` đều resolve **đúng 1** record `files`, gọi adapter tương ứng → fetch object → stream lại. Không có khái niệm bản sao hay failover.

## 2. Phạm vi thay đổi

1. **Mô hình dữ liệu**: mở rộng bảng `files` để biểu diễn quan hệ "bản gốc ↔ bản sao".
2. **API mới**: `POST /files/:id/duplicate` (và/hoặc theo tên) để tạo bản sao cho user hiện tại.
3. **Logic credential**: tái sử dụng credential đã lưu, hoặc validate + lưu credential mới khi user gửi credential cho provider chưa có.
4. **Luồng phục vụ**: khi serve file, gom "replica set" và **random pick + failover** sang bản sao khác nếu lỗi/rate-limit.
5. **Giới hạn & bảo mật**: chỉ owner mới được duplicate, giới hạn số bản sao trên 1 file, quota, logging.

## 3. Thay đổi mô hình dữ liệu (`files`)

Thêm các cột mới vào `files` (migration `0006_add_file_replica_columns.sql`):

| **Cột** | **Kiểu** | **Mục đích** |
| --- | --- | --- |
| `origin_file_id` | TEXT NULL (FK → `files.id`) | Trỏ về file gốc. `NULL` ⇒ chính nó là bản gốc; có giá trị ⇒ đây là bản sao. |
| `is_replica` | INTEGER (0/1), default 0 | Cờ phân biệt nhanh để index/filter, đồng bộ với `origin_file_id IS NOT NULL`. (Có thể bỏ và dùng computed; nhưng để index riêng sẽ nhanh hơn.) |
| `replica_group_id` | TEXT NULL | (Tuỳ chọn) ID nhóm replica để truy vấn nhanh. Mặc định = `origin_file_id` của file gốc (chính là `files.id` của bản gốc). Khi bản gốc bị xoá vẫn có thể nhóm các bản sao lại. |
| `replica_status` | TEXT, default `'active'` | `active` / `disabled` / `failing` — cho phép tạm tắt 1 replica khỏi pool nếu provider hỏng dài hạn. |

Index bổ sung:

- `idx_files_replica_group ON files(replica_group_id) WHERE deleted_at IS NULL AND status = 'ready'` — phục vụ random pick.
- `idx_files_origin ON files(origin_file_id)` — phục vụ liệt kê bản sao theo gốc.

Ràng buộc/Quy ước:

- `name`, `mime_type`, `size`, `extension`, `checksum`, `access_level`, `owner_id` của bản sao **bằng** với bản gốc; chỉ khác `id`, `storage_type`, `external_id`, `replica_*`.
- `replica_group_id` được set khi tạo bản sao: bằng `id` của file gốc (nếu gốc chưa có `replica_group_id` thì backfill bằng chính `id` của gốc trong cùng transaction).
- Khi `access_level = public`, tất cả replica phải public (vì client lookup theo tên/UUID không đổi).

## 4. API: tạo bản sao

### 4.1. Endpoint

```
POST /files/duplicate
```

- **Auth**: Required (Bearer token → `owner_id`).
- **Rate limit**: nên có riêng `DUPLICATE_RATE_LIMITER`, theo IP và/hoặc theo user.

### 4.2. Body (JSON)

| **Field** | **Type** | **Required** | **Mô tả** |
| --- | --- | --- | --- |
| `file_id` | UUID | Một trong hai | ID file gốc (ưu tiên). |
| `file_name` | string | Một trong hai | Tên file gốc; chỉ chấp nhận khi unique trong scope `owner_id`. Nếu có nhiều file cùng tên → `409 SOURCE_FILE_AMBIGUOUS`. |
| `target_storage_type` | string | Không (default = `storage_type` của file gốc) | Provider đích. |
| `provider_config` *hoặc* các field/credential header chuẩn (giống upload) | object | Không | Credential cho `target_storage_type` nếu user muốn cung cấp/ghi đè. |

### 4.3. Ràng buộc chọn file nguồn

- Bắt buộc `source.owner_id == current_user_id` (không cho duplicate file của người khác, kể cả file public).
- File gốc phải có `status = 'ready'`, không bị `deleted_at`.
- Có thể duplicate **một bản sao** (chain): cho phép, nhưng trong DB vẫn quy về `replica_group_id` của bản gốc (flatten — tránh chuỗi sâu).

### 4.4. Luồng xử lý (server-side)

```mermaid
flowchart TD
	A["POST /files/duplicate"] --> B["Auth → owner_id"]
	B --> C["Resolve source file<br>(file_id hoặc file_name + owner_id)"]
	C -->|not found / not owner| E1["404 FILE_NOT_FOUND / 403 ACCESS_DENIED"]
	C --> D["Xác định target_storage_type<br>(default = source.storage_type)"]
	D --> E{"target == source.storage_type?"}
	E -->|Yes| F1["Lấy credential SOURCE<br>(env → request → user_storage_settings)"]
	E -->|No| F2["Lấy credential SOURCE để DOWNLOAD"]
	F1 --> G["Download stream từ source provider"]
	F2 --> G
	G --> H{"Đã có credential target trong user_storage_settings?"}
	H -->|Yes & không có override| I1["Dùng credential đã lưu"]
	H -->|No hoặc có override mới| I2["validate_config + validate_binding"]
	I2 -->|invalid| E2["400 MISSING_PROVIDER_CONFIG"]
	I2 -->|valid| I3["Dùng credential mới (chưa lưu)"]
	I1 --> J["Insert files row mới<br>(status=pending, is_replica=1,<br>origin_file_id, replica_group_id)"]
	I3 --> J
	J --> K["Upload stream → target provider"]
	K -->|fail| L1["delete_file_record, 502 UPLOAD_FAILED"]
	K -->|ok| L2["update_file_status=ready, set external_id"]
	L2 --> M{"Credential target là mới?"}
	M -->|Yes| N["upsert_user_storage_settings"]
	M -->|No| O["Skip"]
	N --> P["Backfill replica_group_id cho source nếu chưa có"]
	O --> P
	P --> Q["Trả về 201 + metadata bản sao"]
```

Ghi chú quan trọng cho bước credential:

- **Trường hợp 1 — cùng provider với gốc**: tái sử dụng credential đã dùng khi upload bản gốc (đã có trong `user_storage_settings` nếu trước đó được persist). Nếu vì lý do nào đó không còn (user xoá), fallback sang env, rồi đến credential trong request.
- **Trường hợp 2 — khác provider**:
    - (a) Nếu `user_storage_settings(user_id, target_storage_type)` đã tồn tại → dùng lại. Request không cần truyền credential.
    - (b) Nếu chưa có → bắt buộc user truyền credential trong request; server `validate_binding` + `validate_config` (giống `resolve_provider_config` hiện tại) → upload thử → **chỉ persist** sau khi upload thành công.
- Đây cũng là pattern hiện hữu trong `handle_upload` (`persist_user_provider_config` chỉ chạy sau khi upload OK) → giữ nhất quán.

### 4.5. Phản hồi

- `201 Created` + body giống endpoint upload nhưng có thêm `origin_file_id`, `replica_group_id`, `is_replica=true`.
- Mã lỗi mới đề xuất:

| **Code** | **HTTP** | **Ý nghĩa** |
| --- | --- | --- |
| `SOURCE_FILE_NOT_FOUND` | 404 | File gốc không tồn tại hoặc không thuộc user. |
| `SOURCE_FILE_AMBIGUOUS` | 409 | Truyền `file_name` nhưng có nhiều file cùng tên thuộc user. |
| `SOURCE_FETCH_FAILED` | 502 | Không tải được nội dung từ provider gốc. |
| `REPLICA_ALREADY_EXISTS` | 409 | (Tuỳ chính sách) đã có bản sao trên `target_storage_type` cho file này. |
| `REPLICA_LIMIT_EXCEEDED` | 429 | Vượt số replica tối đa / file. |

## 5. Luồng phục vụ file (random pick + failover)

### 5.1. Mở rộng "replica set"

Khi nhận request `GET /files/:id/content`, `GET /files/:id/download`, hoặc `GET /files/:name`:

1. Resolve file chính (`primary`) như hiện tại.
2. Tính `group_key`:
    - Nếu `primary.is_replica` ⇒ `group_key = primary.replica_group_id` hoặc `primary.origin_file_id`.
    - Ngược lại ⇒ `group_key = primary.id` (cũng chính là `replica_group_id` sau khi backfill).
3. Truy vấn replica set:

```sql
SELECT * FROM files
WHERE (id = :group_key OR replica_group_id = :group_key)
  AND status = 'ready'
  AND deleted_at IS NULL
  AND replica_status = 'active'
```

### 5.2. Chọn replica & failover

- **Random pick**: chọn ngẫu nhiên 1 phần tử trong replica set.
- Cố gắng fetch object qua adapter tương ứng.
- Nếu thất bại (lỗi mạng, 5xx, 429 rate-limit, `OBJECT_NOT_FOUND`), **đánh dấu "thử rồi"** và pick ngẫu nhiên trong phần còn lại; lặp tới khi hết replica.
- Hết replica mà vẫn lỗi ⇒ trả `502 ALL_REPLICAS_FAILED` (mới) hoặc giữ `OBJECT_NOT_FOUND` tùy lỗi cuối.
- Tối ưu: giới hạn số lần thử = `min(replicas.length, MAX_REPLICA_ATTEMPTS=3)` để tránh request quá lâu.

### 5.3. Cảnh báo / health

- Khi 1 replica lỗi `429` hoặc 5xx liên tiếp **N** lần (đếm trong KV ngắn hạn hoặc Durable Object), tạm chuyển `replica_status = 'failing'` (TTL ngắn) → tự loại khỏi pool.
- Log có cấu trúc: `file_id`, `group_key`, `picked_replica_id`, `storage_type`, `attempt`, `outcome`.

### 5.4. Public-by-name (`/files/:name`)

- Hiện tại vẫn trả `409 PUBLIC_FILE_NAME_AMBIGUOUS` khi >1 file public cùng tên — quy tắc này **mâu thuẫn** với việc tạo bản sao cùng tên.
- Đề xuất:
    - Trong query `list_active_public_files_by_name`, **gom theo `replica_group_id`** (hoặc fallback `id` nếu chưa có group). Nếu chỉ có 1 group ⇒ random pick trong group; nếu nhiều group khác nhau cùng tên ⇒ giữ `409`.
    - Cập nhật KV cache: thay vì cache 1 file, cache **toàn bộ replica set** (mảng metadata) theo key `file_name`. TTL giữ nguyên 5 phút.

### 5.5. Sơ đồ phục vụ

```mermaid
flowchart TD
	A["GET /files/:id/content<br>hoặc /files/:name"] --> B["Resolve file chính"]
	B --> C["Tính group_key"]
	C --> D["Load replica set<br>(status=ready, active)"]
	D --> E["Random pick replica chưa thử"]
	E --> F["Adapter fetch object"]
	F -->|OK| G["Stream về client"]
	F -->|fail / 429 / 5xx| H{"Còn replica chưa thử?"}
	H -->|Có| E
	H -->|Không| I["502 ALL_REPLICAS_FAILED<br>(hoặc lỗi cuối)"]
```

## 6. Tương tác với các tính năng hiện có

- **Delete (`DELETE /files/:id`)**:
    - Xoá 1 replica ⇒ chỉ soft-delete record đó; replica set vẫn hoạt động.
    - Xoá file gốc:
        - Option A (đề xuất): vẫn cho xoá; tự promote 1 replica thành "gốc" (set `origin_file_id = NULL`, các replica khác trỏ về replica mới đó). Hoặc đơn giản hơn: chỉ dùng `replica_group_id`, không cần promote.
        - Option B: từ chối xoá nếu còn replica (trả `409 HAS_REPLICAS`). Đơn giản hơn nhưng kém linh hoạt.
- **List files (`GET /files`)**: thêm query `include_replicas=false|true` (default `false`) để gom theo `replica_group_id`, mặc định chỉ trả "file đại diện" cho gọn UI; truyền `true` để xem toàn bộ.
- **Metadata (`GET /files/:id`)**: thêm field `replicas: [{ id, storage_type, created_at, replica_status }]` cho owner.
- **Cache KV public-by-name**: cấu trúc cache đổi từ object → mảng object; cần invalidate khi tạo/xoá replica.
- **Rate limiter**: giữ `DOWNLOAD_RATE_LIMITER` theo IP; ngoài ra, hệ thống tự né rate limit phía provider nhờ random pick + failover.

## 7. Migrations & rollout

1. `0006_add_file_replica_columns.sql`:
    - `ALTER TABLE files ADD COLUMN origin_file_id TEXT;`
    - `ALTER TABLE files ADD COLUMN is_replica INTEGER NOT NULL DEFAULT 0;`
    - `ALTER TABLE files ADD COLUMN replica_group_id TEXT;`
    - `ALTER TABLE files ADD COLUMN replica_status TEXT NOT NULL DEFAULT 'active';`
    - Backfill: `UPDATE files SET replica_group_id = id WHERE replica_group_id IS NULL;`
    - Tạo index như mục 3.
2. Triển khai theo thứ tự: migrate D1 (staging → prod) → deploy worker version mới → bật flag tính năng (env `ENABLE_FILE_DUPLICATE=true`, `ENABLE_REPLICA_SERVING=true`) → smoke test → bật cho toàn bộ traffic.
3. Có thể bật "shadow read": vẫn serve từ file chính nhưng random pick replica song song để đo độ ổn định trước khi cho replay thật.

## 8. Bảo mật & giới hạn

- Owner-only: cả duplicate lẫn list replicas đều kiểm `owner_id == current_user_id`.
- `STORAGE_SETTINGS_MASTER_KEY` bắt buộc khi muốn dùng credential đã lưu (đã có sẵn).
- Validate kích thước file gốc với `MAX_UPLOAD_SIZE_BYTES` trước khi tải về & upload lại.
- Giới hạn `MAX_REPLICAS_PER_FILE` (vd. 5) để tránh lạm dụng.
- Giới hạn `MAX_REPLICA_ATTEMPTS` (vd. 3) khi serve để bound latency.
- Không log credential; vẫn dùng cùng cơ chế mã hoá của `user_storage_settings`.

## 9. Test plan

- **Unit**: helper `pick_random_replica`, `build_replica_set`, `resolve_target_credentials` (3 nhánh: cùng provider / khác đã có / khác chưa có).
- **Integration (Node test + scripts/[curl.sh](http://curl.sh))**:
    - Duplicate cùng provider (R2 → R2).
    - Duplicate khác provider, credential đã lưu (R2 → S3 với credential S3 đã có).
    - Duplicate khác provider, credential mới (R2 → Wasabi truyền credential trong request) — validate persist sau upload.
    - Lỗi validate credential mới ⇒ 400, không tạo record `files`, không persist credential.
    - Lỗi upload target ⇒ rollback record `files`, không persist credential.
- **Serving**:
    - 1 file không có replica ⇒ hành vi không đổi.
    - 1 file có 2 replica, gốc bị giả lập 500 ⇒ failover sang replica còn lại, request thành công.
    - Tất cả replica fail ⇒ trả `502 ALL_REPLICAS_FAILED`.
    - `GET /files/:name` với 2 replica cùng tên cùng group ⇒ 200 (random pick); 2 file public khác group cùng tên ⇒ vẫn 409.
- **Soft-delete**: xoá replica không ảnh hưởng gốc; xoá gốc theo policy đã chọn.

## 10. Câu hỏi cần chốt trước khi triển khai

- [ ]  Cho phép **chain** duplicate (duplicate của duplicate) hay luôn flatten về gốc?
- [ ]  Policy xoá file gốc khi còn replica: cho xoá + promote, hay chặn?
- [ ]  Số replica tối đa / file?
- [ ]  Có cần endpoint riêng `GET /files/:id/replicas` không (hay nhúng vào metadata)?
- [ ]  Khi `GET /files/:name` có nhiều group public cùng tên: giữ 409, hay ưu tiên group của user nếu có token?
- [ ]  Có cần đếm số lượt phục vụ theo replica để cân bằng tải thông minh (weighted random) thay vì uniform random?
