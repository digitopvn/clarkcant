# Rà soát đúng bản vá đã xem

Đang thực hiện [#976](https://github.com/digitopvn/clarkcant/issues/976) thuộc [#795](https://github.com/digitopvn/clarkcant/issues/795), UX-15. [Bước xem bản vá](phase-06-selected-patch.md) đã vào main qua [#975](https://github.com/digitopvn/clarkcant/pull/975). Bản A có thể chưa được commit nên chỉ mã băm không đủ dựng lại nội dung A.

1. [Thẻ Git](../../packages/conversation-client/src/git-observations.tsx) chỉ đề nghị gửi bản vá đang mở khi máy chủ có mô hình nền. Người dùng tự yêu cầu rà soát. Máy chủ lấy lại nội dung từ [Git](../../apps/runtime/src/git-observation.ts), đối chiếu tác vụ gốc, quyền, HEAD và mã băm trước khi xếp hàng, gửi và công bố.
2. Dùng hàng đợi, Dừng và hạn mức hiện có. Mở một phiên Pi trong bộ nhớ, không công cụ hoặc ngữ cảnh dự án. Kiểm tra lớp dữ liệu với mô hình đã chọn. Không ghi bản vá hoặc yêu cầu vào nhật ký chạy lại. Khi gián đoạn, báo tình trạng và để người dùng yêu cầu lại.
3. Giữ nhận xét dạng văn bản trong cuộc trò chuyện cùng định danh của phiên bản đã đọc. So sánh với lần đọc mới, kể cả khi chỉ nội dung hoặc HEAD đổi. Không coi nhận xét là phê duyệt. Chưa bao gồm so sánh nội dung giữa hai lượt hoặc ghép phiên Claude Code và Codex.
4. Thử Git thật, Pi, mất quyền, Dừng, hai lần nhấn, chỉnh sửa trong khi chờ, tải lại, bàn phím và hai kích thước màn hình. Kiểm tra giao diện tiếng Việt và tiếng Anh. Nếu không thể xác minh, bỏ kết quả. Có thể tắt bộ rà soát ở bước khởi động mà không ảnh hưởng việc xem bản vá cục bộ.
