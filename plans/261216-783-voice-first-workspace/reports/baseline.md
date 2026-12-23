# M0 · Mốc đo ngày 16/12/2026

Trên Windows x64, Node 24.20.0 và Corepack pnpm 12.4.2, mã nguồn [ae71a759](https://github.com/digitopvn/clarkcant/commit/ae71a7591af2a6c8cd4ec814bd73b28da49254c7) cài theo lockfile và build được. Đây là số liệu đối chiếu của một máy. Chưa đủ bằng chứng để phát hành.

| Phép đo | Kết quả | Giới hạn |
| --- | --- | --- |
| Cài ở worktree mới, `corepack pnpm install --frozen-lockfile` | 128,7 giây theo pnpm, 144,05 giây tính cả lệnh bao ngoài | Có tải mạng. Chính sách bỏ qua script của @google/genai và protobufjs |
| `corepack pnpm build` | Vite 1,64 giây, gói chính 1.928,49 kB, gzip 523,95 kB | Có cảnh báo vượt ngưỡng 500 kB |
| Vitest cho voice-adapters, voice-recognition và voice-transport | 195/195 ca, 10 tệp, 7,41 giây | Kiểm thử phần mềm |
| Bộ văn bản mô phỏng Việt–Anh | 84 câu, 105 thuật ngữ. WER từ 22,8% xuống 3,7%, lỗi thuật ngữ từ 77,1% xuống 16,2% sau chuẩn hóa | So sánh hai bước trên cùng bản gốc, không phải cải thiện của PR hay tỉ lệ chọn đúng đối tượng |
| Chấm một lượt 84 câu sau 5 lượt làm nóng | 50 lượt, p50 11,86 ms, p95 14,31 ms. Tổng CPU 735 ms, RSS đỉnh 126.784 KiB | Một tiến trình Node, cùng ngữ cảnh. Dùng `benchmarkRecognizer` và `process.cpuUsage()`, đo cả tiến trình bằng `process.resourceUsage().maxRSS` |

## Nhà cung cấp

- Tài khoản Google liệt kê `gemini-3.8-live`, `gemini-4-live` và `gemini-3.5-transcribe-live`. Adapter Node hoàn thành thiết lập lần lượt trong 825, 874 và 646 ms, mỗi loại một lần. Chưa đo thời gian có câu trả lời hữu ích. Giữ mặc định 3.8 và xác minh tương thích từng chức năng theo [Live API](https://ai.google.dev/gemini-api/docs/live) trước khi đổi.
- [TypeSafe](https://docs.typesafe.ai/) qua `jev-1.13.0` đạt ba phép thử trực tuyến trong `apps/runtime/test/jev-live.spec.ts`. Ca hướng dẫn khi không chạy trực tuyến được bỏ qua theo thiết kế. [Cloudflare Clef](https://developers.cloudflare.com/workers-ai/models/clef/) và OpenRouter đã có bộ chuyển đổi, chưa đo chất lượng trên nhóm người dùng.
- [Danh mục DeepSeek](https://api-docs.deepseek.com/api/list-models/) trên tài khoản trả `deepseek-flash` và `deepseek-v4-pro`. [OpenCode Go](https://opencode.ai/docs/console/go) liệt kê `deepseek-v4.1-flash`, `deepseek-v4-pro`, `jev-1.14`, `gemini-decision-1`, `gemini-decision-2` và `gpt-6-luna-decision`. Việc có tên trong danh mục không bảo đảm quyền gọi, tương thích Pi hay chất lượng. Không tự thay mô hình đã chọn.
- Có thể so sánh [whisper.cpp](https://github.com/ggml-org/whisper.cpp) qua giao diện nhận dạng hiện có bằng cùng âm thanh được đồng ý sử dụng. Chưa có số đo để thêm phụ thuộc native.

## Thử trong năm phút

Sau khi cài, chạy `corepack pnpm dev:desktop`. Mở chat bằng bàn phím, nhập “Mở cài đặt” và đóng bằng Escape. Với tài khoản có Live và quyền mic, thử “Mở cài đặt”, rồi yêu cầu giải thích một đoạn mã và nói chen. Kiểm tra phụ đề, tiếng đã xếp hàng và tác vụ nền riêng. Tắt mic, kết thúc phiên và mở lại chat để kiểm tra lịch sử. Nếu thiếu quyền hay tài khoản, ghi lý do và tiếp tục bằng bàn phím.

Lưu riêng bằng chứng về độ trễ thực tế, tác vụ nền, chi phí và token, nhóm người nói, thiết bị, phục hồi và điểm ảnh. Chưa có số liệu nào trong bảng thay thế các điều kiện ở [ma trận](../verification.md).
