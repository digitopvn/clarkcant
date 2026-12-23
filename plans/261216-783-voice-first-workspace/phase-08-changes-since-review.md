# So sánh bản sửa với lần rà soát trước

Đã gộp [#990](https://github.com/digitopvn/clarkcant/pull/990) tại `4b591045` và [xác minh #989](reports/alpha-verification-dec20.md) sau [phần rà soát của Pi](phase-07-review-selected-patch.md). Đây là một phần của [UX-15](verification.md). Việc điều khiển hai công cụ lập trình riêng vẫn phụ thuộc #402 và #520.

Bản A chưa commit có thể mất ngay khi sửa sang B. Mã băm chỉ cho biết có thay đổi. Sau khi đăng nhận xét, máy giữ tối đa tám bản vá trong bộ nhớ trong mười phút. Khi người dùng mở bản vá từ nhận xét cũ, máy kiểm tra lại quyền, công việc, kho và phiên bản. Chỉ so sánh văn bản Git của cùng một tệp với cùng bản gốc, có giới hạn dung lượng và thời gian. Khi hết hạn hoặc không thể đối chiếu chính xác, người dùng vẫn xem được B nếu còn quyền và có thể yêu cầu rà soát lại.

- Trong `packs/project-work`, kiểm tra mã băm Git khi dựng hai bản trong bộ nhớ. Chỉ trả dòng đã thay đổi.
- Trong `apps/runtime` và `packages/contracts`, giới hạn dữ liệu theo lần rà soát. Giữ nguyên phản hồi cũ nếu không yêu cầu so sánh.
- Trong `packages/conversation-client`, tách thay đổi kể từ lần rà soát khỏi bản vá so với gốc. Giữ cảnh báo cũ nếu chỉ thay commit.
- Thử với Git thật, Pi, Chromium, bàn phím, tiếng Việt và tiếng Anh. Kiểm tra hoàn tác về bản gốc trước và sau khi commit, mất quyền, đổi phiên bản, hết hạn, thiếu bản cũ, máy khách cũ và giới hạn dữ liệu. Chạy kiểm tra hồi quy và xác minh sau khi gộp.

Không ghi thêm mã nguồn vào lịch sử, đĩa hay yêu cầu gửi mô hình. Có thể quay lại bằng cách bỏ phần so sánh tùy chọn và khởi động lại máy thực thi. Không cần đổi dữ liệu.
