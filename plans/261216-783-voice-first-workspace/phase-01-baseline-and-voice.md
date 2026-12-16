# M0–M1 · Nền tảng và lời nói

## Nhật ký quyết định ngày 16/12/2026

- #784 thay yêu cầu mở hội thoại bằng một không gian làm việc liên tục. Giữ V01 và V17 cùng kiểm thử bàn phím, trạng thái chat, chính sách, thiết bị và thu hồi quyền. #772 và #778 tiếp tục sở hữu tính nhất quán giữa các giao diện.
- #785 cần một nơi quản lý siêu dữ liệu, không đồng bộ tệp SQLite. Mở rộng tham chiếu sẵn có trong `packages/contracts`, con trỏ của #777 và quyền thuê widget. Trước khi đổi cơ sở dữ liệu, sao lưu và thử phục hồi lịch sử, ghim, quyền và hiện vật. Hành vi cũ phải còn dùng được khi tắt tính năng.
- #468 đã có hai nguồn lời thoại, từ vựng và phép đo. Tiếp tục dùng `packages/voice-adapters`, `apps/runtime/src/voice-session.ts` và `packages/conversation-client/src/voice-session.ts`. Không đổi mặc định của #764 chỉ vì một lần bắt tay thành công. #765 sở hữu giao thức và kiểm chứng phiên dài. #767 và #768 sở hữu công việc nền và ngữ cảnh.
- Trên mã gốc, khi mất bộ nhận dạng, giả thuyết tạm có thể thành lệnh. Khi nghe lại, đổi tên biến có thể làm đổi cả nhánh hoặc mất từ phủ định. Khi bị ngắt, âm thanh đã xếp hàng vẫn phát. #788 và #774 cần kiểm tra từng lỗi riêng. #801 sửa cách đếm mục tiêu, không biến số đo văn bản thành xác nhận giọng nói.

## Trình tự kiểm tra

1. Dùng Node 24 và Corepack với khóa phụ thuộc của repo. Chạy `corepack pnpm install --frozen-lockfile`, `corepack pnpm build`, rồi `corepack pnpm dev:desktop` cho máy cá nhân. Ghi lại bản dựng và kiểm tra khi không có mic.
2. Chạy `node packages/voice-adapters/src/transcription-benchmark-cli.ts` và `corepack pnpm exec vitest run packages/voice-adapters/test apps/runtime/test/voice-recognition.spec.ts apps/runtime/test/voice-gateway.spec.ts packages/conversation-client/test/voice-transport.spec.ts`. Không chấm nhầm tên dài hơn hoặc bỏ qua sai lệch ở câu lệnh.
3. Chạy kiểm thử trình duyệt về giọng nói, widget và bàn phím. Tách phiên với nhà cung cấp thật và âm thanh đồng ý chia sẻ theo #4, #218 khỏi bộ chạy tự động. Thử nói chen, tắt mic, ngắt lời và hủy đúng tác vụ khi có hai việc chạy.
4. Với #788, cố định ID, máy khách, cảnh, bố cục và phiên bản ngay lúc bắt đầu nói. Kiểm tra lại trước khi thực thi. Nếu mơ hồ, chỉ hỏi phần còn thiếu. Không chuyển mục tiêu khi đổi tiêu điểm.
5. Nếu phát hiện sai đích, chặn triển khai và quay lại bản đã kiểm chứng. Không chạy lại hiệu ứng có kết quả chưa rõ.
