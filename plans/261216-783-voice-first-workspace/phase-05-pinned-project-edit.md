# Từ lựa chọn tên trong mã đến bản sửa riêng

Bản sửa một tệp đã gộp qua [#898](https://github.com/digitopvn/clarkcant/pull/898) tại `08a17674` cho [#795](https://github.com/digitopvn/clarkcant/issues/795), sau bước [xác định đúng tên và nhánh](phase-04-spoken-symbols.md) của [#788](https://github.com/digitopvn/clarkcant/issues/788). Chỉ dùng Pi khi người dùng yêu cầu đích danh. Claude Code và Codex còn phụ thuộc [#402](https://github.com/digitopvn/clarkcant/issues/402) và [#520](https://github.com/digitopvn/clarkcant/issues/520).

## Phạm vi và thứ tự

1. [Mã tạo bản làm việc](../../packs/project-work/src/managed-worktree.ts) ban đầu chỉ nhận commit đang mở. Thêm cách kiểm tra nhánh đã chọn, commit đích và trạng thái nhánh đang mở trước và sau khi tạo bản sao. Không chuyển nhánh gốc.
2. Giữ việc chọn theo số là thao tác đọc. Chỉ nhận yêu cầu mới từ chủ sở hữu ngay sau lựa chọn. Lưu nguồn của [tác vụ](../../packages/contracts/src/tasks.ts) có phiên bản, gắn định danh với lựa chọn để tránh chạy hai lần.
3. [Bộ điều phối](../../apps/runtime/src/task-dispatch.ts) kiểm tra lại chính sách, quyền, mô hình, thư mục và phiên bản trước khi chạy. Pi chỉ được sử dụng công cụ tệp trong bản riêng của dự án. Không chuyển lịch sử trò chuyện, quyền chạy lệnh hoặc chỉ dẫn ở nhánh khác. Đối chiếu bằng chứng Git của lần chạy với bản sửa khi xem lại.

## Xác minh và khôi phục

Dùng kho Git có hai nhánh và hai tên khác nhau về chữ hoa. Thử sửa trên nhánh khác nhánh đang mở, phát lại yêu cầu, đổi commit, đổi quyền, dừng, sửa tiếp sau khi xem và thử lại khi thiếu mô hình. Kiểm tra cả Git, bộ điều phối, tin nhắn và ứng dụng với nhà cung cấp thật. Đo riêng thời gian chọn và chạy. Chỉ xác nhận phần quan sát được, giữ UX-03, UX-05 và UX-15 mở cho đến khi có đủ bằng chứng.

Nếu xác minh thất bại, dừng trước khi giao việc và giữ các thay đổi đã có để chủ sở hữu xem lại. Khi cần rút tính năng, ngắt đường nhận yêu cầu mới, giữ khả năng đọc tác vụ đã lưu và đối chiếu bản sao. Không tự commit, đẩy mã hay xóa phần sửa của người dùng.
