# Chọn đúng tên trong mã khi nói

Phần chọn dự án cho [UX-03](https://github.com/digitopvn/clarkcant/issues/788) đã gộp qua [#897](https://github.com/digitopvn/clarkcant/pull/897) tại `2390a5d0`. Bước chọn bằng số đã gộp tại `1999d8a4` sau [#889](https://github.com/digitopvn/clarkcant/pull/889) và [#892](https://github.com/digitopvn/clarkcant/pull/892).

## Phạm vi và thứ tự

1. Dùng [từ vựng của phiên](../../apps/runtime/src/voice-vocabulary.ts) để nhận ra các tên khác nhau ở chữ hoa và chữ thường. Kiểm tra cả cách nói rời và trường hợp dịch vụ nhận dạng tự viết liền. Giữ nguyên văn bản, quy tắc thử lại và bộ lọc dữ liệu nhạy cảm.
2. Chỉ đọc dự án được phép khi đã xác định được đích và quyền đọc. Dùng Git cục bộ trong [project-work](../../packs/project-work/src/managed-worktree.ts) để đối chiếu tên với đường dẫn tương đối ở một commit. Một vị trí có từ khớp chưa chứng minh đó là nơi định nghĩa hàm. Không đọc thư mục gần nhất chỉ vì người dùng từng mở nó.
3. Trước khi giao việc, dùng [thẻ câu hỏi](../../apps/runtime/src/interactions.ts) để làm rõ nếu có nhiều tên phù hợp. Tách việc chọn một tên với việc cho phép chạy tác vụ. Không đưa câu trả lời chưa xác minh trở lại luồng giao việc chung.
4. Giữ nguyên yêu cầu về nhánh và tác nhân. Đối chiếu lại dự án, commit, quyền và lựa chọn trước khi tạo một tác vụ. [#402](https://github.com/digitopvn/clarkcant/issues/402), [#520](https://github.com/digitopvn/clarkcant/issues/520) và [#868](https://github.com/digitopvn/clarkcant/issues/868) còn ảnh hưởng đến khả năng giao việc và giới hạn thao tác.

## Chọn dự án trong ô soạn

Sau [#893](https://github.com/digitopvn/clarkcant/pull/893), [#897](https://github.com/digitopvn/clarkcant/pull/897) đã nối lựa chọn dự án với phiên thoại cho #788 và #797. Khi có một tham chiếu dự án rõ ràng, người dùng có thể chọn dự án này cho lần tra tên bằng giọng nói tiếp theo. Giữ nguyên bản nháp và lối mở micro thông thường.

- Kết nối [ô soạn](../../packages/conversation-client/src/ConversationComposerBar.tsx) với [phiên thoại](../../apps/runtime/src/voice-session.ts) bằng giao thức có phiên bản. Dừng nếu máy không hỗ trợ, người dùng đổi lựa chọn hoặc xuất hiện câu hỏi khác.
- Trước khi nhận âm thanh, ràng buộc dự án với thư mục được phép và phiên bản Git. Không nhận đường dẫn từ trình duyệt. Chỉ dùng bản chép lời cuối của câu đầu tiên. Từ chối tên dự án mâu thuẫn, tham chiếu đã cũ và nhánh đã đổi.
- Kiểm tra bằng kho Git tách biệt, WebSocket và Chromium. Thử chọn bằng bàn phím và cảm ứng, giữ bản nháp, hủy, thay đổi quyền và gửi lại câu trả lời. Nếu cần khôi phục, bỏ phần mở phiên kèm dự án, giữ nguyên cách gọi tên dự án trong câu.

## Xác minh và khôi phục

Thử hai nhánh khác nhau, hai tệp có tên gần giống, tên đã bị dịch vụ tự viết liền, quyền bị thu hồi, bản ghi đến muộn, đổi commit, phát lại câu trả lời, hủy và mở lại. Đo riêng phần nhận dạng, phần xác minh, thao tác chọn và kết quả chạy thực tế. Chưa đánh dấu đạt UX-03 khi chưa có đủ bằng chứng. Chạy kiểm thử tập trung trước, sau đó kiểm tra hợp đồng và bộ hành trình liên quan. Khi không đối chiếu được đích, giữ nguyên lời yêu cầu và dừng trước khi sửa. Nếu phải hoàn nguyên, gỡ đường xử lý mới mà vẫn đọc được lịch sử câu hỏi.
