# ClarkCant qua giọng nói

Cập nhật ngày 17/12/2026. Đang thực hiện [#783](https://github.com/digitopvn/clarkcant/issues/783).
Mốc đối chiếu là `ae71a759`. Chưa có kịch bản nào được xác nhận đạt ở cấp phát hành.

| Giai đoạn | Điều kiện qua mốc | Trạng thái |
| --- | --- | --- |
| [M0–M1](phase-01-baseline-and-voice.md) | Build lặp lại, thống nhất quy tắc, kiểm chứng giọng nói và đích thao tác | [Đã đo độ trễ](reports/voice-timing.md). Cần đo với người thật và kiểm tra lại cách nhận tên dự án. |
| [M2–M4](phase-02-alpha.md) | Giao việc, chọn ảnh và tự chụp đến bản xem trước README có thể hoàn tác | [Đã gộp sửa đích bằng lời](https://github.com/digitopvn/clarkcant/issues/797#issuecomment-7783132356) và [kiểm tra bố cục](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7782935629). [Đã chụp trang chủ](https://github.com/digitopvn/clarkcant/pull/826). [Đã kiểm tra thứ tự hai ảnh](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7789506937), [hoàn tác](https://github.com/digitopvn/clarkcant/issues/795#issuecomment-7788781164) và [thử trên Vitest](https://github.com/digitopvn/clarkcant/issues/831#issuecomment-7789472043). [Đã chụp lại theo số](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7789997396). Đang kiểm tra duyệt và che ảnh sau đăng nhập cục bộ. |
| [M5–M14](phase-03-platform.md) | Không gian làm việc, công cụ, thiết bị và kiểm thử phát hành | [Đã thu nhỏ và khôi phục trên Windows](https://github.com/digitopvn/clarkcant/issues/786#issuecomment-7790405962). Chưa đạt toàn bộ mốc. |

[Ma trận nghiệm thu và quan hệ phụ thuộc](verification.md) theo dõi từng tình huống.
[Báo cáo gốc](reports/baseline.md) tách kết quả trên máy, thông tin nhà cung cấp và bằng chứng còn thiếu.
[Bàn giao](reports/continuity.md) ghi bản đã gộp, các nhánh đang làm và bước kiểm tra tiếp theo.
[Quyết định sản phẩm](../../docs/research/adr-005-voice-first-workspace.vi.md) giữ nguyên quyền của máy thực thi và khả năng quay lại chat.

Chỉ đánh dấu đạt khi có bằng chứng trên bản đã tích hợp. Mỗi PR cần người kiểm tra độc lập, kết quả trên đúng commit và kiểm tra hồi quy. Không tự phát hành.
