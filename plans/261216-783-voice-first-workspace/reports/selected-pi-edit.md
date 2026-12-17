# Bản sửa Pi từ một lựa chọn giọng nói

Đã kiểm tra trên Windows và Chromium ngày 17/12/2026 với Gemini `gemini-3.5-transcribe-live`, Pi và `deepseek-flash`. Một lần thử song ngữ đã sửa đúng tệp trên nhánh khác nhánh đang mở. Đây là phép thử với âm thanh tổng hợp trong kho riêng. Chưa đạt nghiệm thu UX-03 hoặc UX-15.

## Cách thử trong năm phút

Từ mã nguồn đã cài theo README, cấu hình [giọng nói và mô hình](../../../docs/voice-live-provider.vi.md#giao-việc-riêng-cho-pi) rồi chạy `corepack pnpm dev:desktop --data-dir ./.data`. Dùng kho thử nghiệm đã được phép. Giữ nguyên nhánh `main`. Trên nhánh `dev`, lưu `getUserId` trong `src/account.ts` và `getUserID` trong `src/profile.ts`. Hàm thứ hai ban đầu trả về `profile.user_id`.

1. Mở cuộc trò chuyện mới, chọn dự án bằng `@` rồi nhấn **Tra tên mã bằng giọng nói**. Nói “Sửa get user ID trên nhánh dev.” Kết thúc phiên và chọn phương án thứ hai. Kiểm tra tên tệp và commit. Chưa có tác vụ.
2. Mở mic thường và nói “Ask Pi to edit the selected file to return null if the profile is missing.” Có thể gõ “Giao Pi sửa tệp vừa chọn để trả về null nếu thiếu profile.” Chỉ thử một lệnh cho mỗi lựa chọn.
3. Xem bản sao mà Clark giữ lại. Kiểm tra `git diff --name-only`, `git rev-parse HEAD` trong bản sao và trạng thái thư mục gốc. Đối chiếu kết quả Git trên thẻ. Sửa tiếp tệp trong bản sao, tải lại rồi đối chiếu lần nữa. Thẻ phải báo kết quả cũ không còn khớp.

## Kết quả quan sát

- Nhật ký cục bộ `pin-both-6.log`, thư mục `symbol-journey/vi-95cO3T`. Clark nhận hai lần nói tổng hợp, một lần chạm và chạy đúng một tác vụ. Từ âm thanh đầu tiên đến bản chép cuối lần lượt là 3.984 và 5.386 ms. Từ bản chép cuối đến chữ trả lời đầu tiên là 454 và 707 ms. Ghi nhận hoàn tất sau 7.090 ms từ bản chép lệnh thứ hai. Đây là hai lượt của một hành trình thành công, chưa thể tính p95.
- Bản sao bắt đầu tại commit của `dev`. Chỉ `src/profile.ts` thay đổi một dòng. Cả hai nhánh gốc và thư mục đang mở vẫn nguyên vẹn. Bốn phép thử riêng trên mã Pi vừa ghi cho kết quả đúng với đối số bị thiếu, `null` và hai giá trị mã người dùng là 0 và 42. Thẻ phát hiện thay đổi sau lần chạy ngay cả khi commit chưa đổi. Không có lượt chạy thêm sau khi tải lại.
- Trong năm lần thử hai lượt trước đó, ba lần không qua được bước chọn nhánh. Hai lần còn lại nhận sai tên Pi thành “Giao diện” hoặc “API”. Cả năm đều không tạo tác vụ. Không suy diễn chất lượng tiếng Việt từ lần thử song ngữ thành công. Người thử phải chọn lại khi mất đích hoặc nhận sai.
- Ở lượt thử gõ trước đó, sau khi chọn bằng giọng nói và chạm, tác vụ hoàn tất sau 6.394 ms. Lượt đó diễn ra trước khi bổ sung đối chiếu SHA-256 của đầu ra. Chưa đủ số liệu để so tốc độ hai cách nhập. Kho đo không có bản ghi token và chi phí cho lần chạy này.

## Còn thiếu

Chưa kiểm chứng với người nói thật, hai tác nhân chạy đồng thời, kiểm tra độc lập qua Codex hoặc Claude Code, hay khôi phục phiên của tác nhân ngoài. Tiếp tục [#795](https://github.com/digitopvn/clarkcant/issues/795) và [#796](https://github.com/digitopvn/clarkcant/issues/796). Không dùng thành công của một tệp để cho phép chạy lệnh hoặc hợp nhất mã.
