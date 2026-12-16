# Độ trễ giọng nói ngày 17/12/2026

Cả bảy lượt đều trả đúng đích. Chưa lượt nào xác minh được phản hồi hữu ích trong 1,5 giây. Chưa đủ dữ liệu để kết luận p95 hoặc thay cấu hình mặc định. Tiếp tục giữ mở [#796](https://github.com/digitopvn/clarkcant/issues/796) và [#788](https://github.com/digitopvn/clarkcant/issues/788).

## Cách đo

Dùng [bài thử qua mic](../../../docs/voice-live-provider.vi.md) với `CC_LIVE_VOICE_TIMING=1` trên Windows, Chromium, nhánh `codex/796-voice-latency` từ `b695e750`. Mỗi lượt mở phiên mới, phát một tệp WAV tổng hợp, quan sát âm thanh thực trên kết nối và kiểm tra kết quả trên giao diện. Mô hình hội thoại là DeepSeek Flash. Nhật ký xác nhận Gemini 3.8 Live hoặc Gemini 3.5 Transcribe Live. Cấu hình chọn lọc bật `CLARKCANT_TOOL_DISCLOSURE=progressive`. Chạy cùng bản ghi cho từng cặp so sánh. Các bộ kiểm thử khác cũng dùng máy này.

Bảng ghi mili giây từ lúc ước tính dứt lời. Khi mở Cài đặt, cột kết quả ghi thời điểm máy chủ xác nhận trang đã thực hiện đúng lệnh mở thẻ AI. Khi chọn ảnh 4 rồi 1 trong bốn ảnh, cột này ghi thời điểm đầu tiên văn bản chứa đúng hai tên theo thứ tự. Âm thanh là khối phản hồi đầu tiên vượt ngưỡng sau văn bản cuối. Chưa đo lúc người nghe hiểu được câu trả lời. Chi phí chỉ gồm số liệu sử dụng mô hình do Pi ghi, chưa gồm Gemini. Nhật ký cục bộ dùng tên `latency-<lượt>.log` và `cost-<lượt>.log`.

| Lượt | Yêu cầu | Nhận dạng | Bản chép cuối | Kết quả | Văn bản cuối | Âm thanh | Token Pi | USD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| vi-default-1 | Thẻ AI | Live | 1096 | 8666 | 10172 | 10795 | 47683 | 0,007193 |
| vi-progressive-1 | Thẻ AI, chọn lọc | Live | 1101 | 8641 | 10514 | 11130 | 37683 | 0,005884 |
| en-default-1 | Thẻ AI | Live | 1166 | 9274 | 10762 | 11345 | 47503 | 0,005918 |
| en-progressive-1 | Thẻ AI, chọn lọc | Live | 1239 | 10321 | 12029 | 12813 | 35566 | 0,005613 |
| vi-transcribe-1 | Thẻ AI | Transcribe | 1351 | 10011 | 12302 | 12851 | 47560 | 0,005933 |
| vi-pick-1 | Tên ảnh | Transcribe | 1440 | 9208 | 9823 | 10467 | 22341 | 0,006514 |
| en-pick-1 | Tên ảnh | Live | 5879 | 15644 | 16604 | 17250 | 22413 | 0,005435 |

## Quyết định tiếp theo

- Chọn lọc giảm 10.000 token ở lượt Việt và 11.937 token ở lượt Anh. Xác nhận mở thẻ nhanh hơn 25 ms ở lượt Việt nhưng chậm hơn 1.047 ms ở lượt Anh. Giữ nguyên mặc định. Thử lại theo thứ tự ngẫu nhiên trên máy ít tải trước khi đánh giá hiệu quả.
- Hai biên nhận ảnh đến sau bản chép cuối 8 và 7 ms. Phần lớn thời gian chờ câu trả lời vẫn nằm sau biên nhận. Cần đo riêng thời gian mô hình bắt đầu trả lời và thời gian tổng hợp giọng. Kiểm tra cả hiện tượng bản chép tiếng Anh trễ 5.879 ms.
- Đây là phép đo kỹ thuật với đầu vào tổng hợp. Đợt thử có người thật cần tối thiểu 12 người, 200 câu, giữ riêng nhóm người để đánh giá và đối chiếu với [ma trận nghiệm thu](../verification.md).
