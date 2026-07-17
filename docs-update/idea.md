xem mã nguồn của dự án [File-Storage-Cloudflare-Worker](https://github.com/dangkhoa2016/File-Storage-Cloudflare-Worker, branch: refactor)
tôi cần 1 tạo 1 kế hoạch cải tiến như sau:
mục đích là nhằm tránh rate limit của provider khi phải phục vụ file đó quá nhiều hoặc khi provider bị tắt/lỗi thì có thể dùng file dự phòng để phục vụ được

Thêm tính năng tạo bản sao bằng cách duplicate file (người dùng có thể truyền file id hoặc file name) do chính người dùng đó đã tạo ra trước đó hoặc sở hữu, tức là có trường `owner_id` = user id của người dùng (trích xuất từ header Authentication token).
Khi thực hiện tính năng này, cần lấy credential của provider (lưu trong bảng `user_storage_settings`) đã lưu trước đó khi tạo file cần sao chép
để tải file về
có 2 trường hợp:
1 - nếu duplicate file với cùng 1 provider cũ đã tạo ra trước đó thì sử dụng lại để upload file lên
2 - nếu duplicate file với 1 provider khác:
   a - nếu credential của provider mới đã được lưu trước đó thì sử dụng lại để upload file lên
   b - nếu credential của provider mới chưa được lưu trước đó thì cần validate credential của provider (kiểm tra đơn giản phía server của chúng ta như hiện tại), rồi thực hiện upload file lên provider mới đó, nếu thành công thì lưu credential mới vào bảng `user_storage_settings`
Lưu ý: file mới sẽ cùng tên với file đã tạo ra trước đó và sẽ được lưu trong bảng `files` của dự án, chỉ khác file id thôi
tôi nghĩ nên thêm 1 cột nữa vào bảng `files` để phân biệt file này là bản sao

Đối với việc phục vụ file: cần kiểm tra xem file có bản sao hay không, nếu có thì dùng random pick để trả về cho người dùng, mục đích là nhằm tránh rate limit của provider khi phải phục vụ file đó quá nhiều hoặc khi provider bị tắt/lỗi thì có thể dùng file dự phòng để phục vụ được
