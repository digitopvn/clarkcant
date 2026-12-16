# Bàn giao công việc #783

Ngày 16/12/2026. [Bảng theo dõi](https://github.com/digitopvn/clarkcant/issues/783) và [ma trận nghiệm thu](../verification.md) giữ đủ 17 issue con và 20 hành trình. Chưa có hành trình nào đủ bằng chứng phát hành. Không đưa bản mới lên production, phát hành hay mua hạ tầng.

## Phần đã tích hợp

- [#802](https://github.com/digitopvn/clarkcant/pull/802) từ `codex/783-voice-baseline`, bản soát `cf93b90b`, đã vào `main` tại `219c6bd4`. Cả 15 kiểm tra bất biến trên bản tích hợp đều đạt. [Số đo gốc](baseline.md) dùng `ae71a759`. ADR-005 thay quy tắc phải luôn hiển thị hội thoại. Chat vẫn phải giữ trạng thái và dùng được bằng bàn phím.
- [clarkcant-web#162](https://github.com/digitopvn/clarkcant-web/pull/162) từ `codex/783-voice-guide`, bản soát `102e52e2`, đã vào `dev` tại `a4a3efbb`. Mục `voice-controls` có trên cả [trang Anh](https://staging.clarkcant.cc/docs/#voice-controls) và [trang Việt](https://staging.clarkcant.cc/vi/docs/#voice-controls) ở staging. [#163](https://github.com/digitopvn/clarkcant-web/issues/163) giữ việc đưa lên production cho đến khi có phép.

## Công việc song song

1. `codex/788-voice-turn-safety` trên `219c6bd4` xử lý #788, #774, #801 và #218. Các bản `ce2654a5`, `6eb399ae`, `cef5e0e8` và `d6f0b3d5` lần lượt sửa phép đo, thứ tự câu và ngắt tiếng, nhận dạng lại, rồi kiểm tra đường âm thanh. Chạy [các kiểm thử M1](../phase-01-baseline-and-voice.md), `corepack pnpm run verify:full` và [kiểm tra nhà cung cấp](../../../docs/voice-live-provider.vi.md) riêng. Ghi kết quả trên đúng SHA trong PR. Cần soát độc lập, xác nhận bản cuối và kiểm tra lại sau khi gộp. Không đóng #788 hoặc #796 theo kết quả mô phỏng.
2. `codex/800-browser-capture` từ `219c6bd4` thuộc #800. Việc đầu là lấy điểm ảnh có nguồn gốc và ràng buộc phiên bản ngay trong bộ nhớ của trình duyệt. Quyền lưu và chia sẻ vẫn tách biệt. Tiếp tục theo [các bước alpha](../phase-02-alpha.md), sau đó [phần nền tảng](../phase-03-platform.md). Không đưa dữ liệu riêng tư hoặc ảnh chụp vào nhật ký.
3. Nhánh `codex/795-review-binding` từ `219c6bd4` giữ mã băm bản gốc và thay đổi của tác vụ. Đối với #795, xác minh đường thực thi thật của Pi trong một repo thử riêng, gắn với đúng tác vụ và lần chạy. Ràng buộc #402 đi trước #520, #495 và #780. Với #785, tái sử dụng tham chiếu và quyền hiện có trước khi nối #797 và #799. Sao lưu trước khi thay đổi dữ liệu.

## Những điểm phải kiểm tra lại

- Đã tái hiện bộ nhận dạng làm mất từ phủ định khi nghe lại, tự chốt giả thuyết khi mất kết nối và đảo hai câu khi chuyển nguồn. Ca kiểm thử mới buộc câu sửa đi sau câu gốc. Việc ngắt tiếng không được hủy tác vụ. Xác minh riêng đích widget khi đổi phiên bản giữa lúc nói và lúc thực thi.
- Hai lần thử tiếng Việt tổng hợp đầu tiên nhận đúng yêu cầu nhưng chưa mở thẻ AI trong 35 giây. Lần dùng DeepSeek xuất hiện yêu cầu tìm tệp. Sau khi khai báo mã và nhãn từ hợp đồng, hai lần thử tiếng Việt và một lần thử tiếng Anh đều mở thẻ AI. Không lưu bản ghi, khóa hoặc mã xác thực vào Git.
- Trên Windows ngày 16/12, Chromium dùng tệp WAV tổng hợp với Gemini 3.8 Live và DeepSeek Flash. Hai lần có đo từ bản chép lời cuối đến biên nhận mất 10,63 giây tiếng Việt và 16,52 giây tiếng Anh. Pi báo lần lượt 47.170 và 46.998 token cộng hai lượt mô hình mỗi tác vụ, ước tính 0,00583 USD mỗi tác vụ ở mô hình hội thoại. Chưa tính Gemini Live hay các lần thất bại. Đây chưa phải p95 phản hồi giọng nói.
- Với 84 câu mô phỏng, tỉ lệ lỗi thuật ngữ sau chuẩn hóa vẫn là 16,2%. Chấm 50 lượt trên máy đang có tải cho p50 15,80 ms, p95 23,62 ms, CPU 782 ms và RSS đỉnh 123.072 KiB. Không thể quy mức chậm hơn so với [mốc gốc](baseline.md) cho thay đổi mã khi tải máy khác nhau.
- Phải có bằng chứng thật về mic và loa, người nói tự nguyện thuộc các nhóm, thiết bị, độ trễ, quyền, hoàn tác, khả năng phục hồi, chi phí, máy thứ hai và các hệ điều hành được hỗ trợ. Dùng [ngưỡng của #796](https://github.com/digitopvn/clarkcant/issues/796). Chưa được suy từ WER hay một lần kết nối thành công.
