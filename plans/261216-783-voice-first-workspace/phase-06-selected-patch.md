# Kiểm tra bản sửa mới trên tệp đã chọn

[#969](https://github.com/digitopvn/clarkcant/issues/969) đã vào `main` qua [#975](https://github.com/digitopvn/clarkcant/pull/975) tại `eaf7adda`. [Lượt sửa với Pi](phase-05-pinned-project-edit.md) đã giữ mã băm của bản A. Người dùng có thể xem thay đổi trên bản sao trước khi yêu cầu rà soát. [#795](https://github.com/digitopvn/clarkcant/issues/795) còn mở cho UX-15.

1. Từ [bộ kiểm tra Git](../../packs/project-work/src/worktree-diff.ts), giữ đúng phần thay đổi văn bản của tệp đã chọn trong hai lần đọc. Chỉ nhận một tệp thường, tối đa 32 KiB cho bản vá, so với commit gốc. Phải khớp cả HEAD và mã băm người dùng vừa xem. Không suy lại nội dung A từ mã băm.
2. [Máy chủ](../../apps/runtime/src/git-observation.ts) kiểm tra lại chủ sở hữu, cuộc hội thoại, tác vụ, lượt chạy, chính sách, kho mã và đường dẫn do người dùng chọn. Bổ sung thao tác đọc riêng cho người dùng. Giữ câu trả lời cũ khi không yêu cầu khả năng xem bản vá. Không lưu bản vá vào nhật ký hoặc gửi tới mô hình.
3. [Thẻ kết quả](../../packages/conversation-client/src/git-observations.tsx) cho phép mở và ẩn nội dung sau khi đối chiếu. Nếu B đổi tiếp thành C, yêu cầu kiểm tra lại. Thử Git thật, thay commit, sửa không đổi HEAD, mất quyền, bàn phím và màn hình hẹp bằng cả hai ngôn ngữ.
4. [Rà soát bằng Pi](phase-07-review-selected-patch.md) là bước riêng do người dùng yêu cầu. Claude Code và Codex còn phụ thuộc [#402](https://github.com/digitopvn/clarkcant/issues/402) và [#520](https://github.com/digitopvn/clarkcant/issues/520).

[Thử trên bản gộp](https://github.com/digitopvn/clarkcant/issues/969#issuecomment-7830544374) cho thấy cả ba bản vá khớp Git và mở trong 523–560 ms. Khi nội dung hoặc HEAD đổi sau lần đối chiếu, Clark từ chối mở. Tải lại không lặp việc.

Nếu không thể xác minh, không hiển thị nội dung. Có thể rút thao tác xem riêng mà vẫn giữ thẻ và lệnh đối chiếu trước đây. Không ghi vào thư mục gốc hoặc bản sao của tác vụ.
