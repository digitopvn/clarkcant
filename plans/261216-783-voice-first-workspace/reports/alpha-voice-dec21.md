# Kiểm tra Voice Mode ngày 21/12/2026

Bản Alpha trên Windows đã mở lại với dữ liệu của phiên thử trước. Clark phát được hai mẫu giọng từ Gemini. Khi đổi trang đích trong lúc Pi xử lý, trình duyệt thử nghiệm chỉ mở trang thứ hai. Chưa xác minh trên trình duyệt mặc định của người dùng.

## Bản thử và cách chạy

- [#1047](https://github.com/digitopvn/clarkcant/pull/1047) đã vào `main` tại `5f7d96f4`. Khi thu nhỏ Voice Mode, Chat nhận tiến độ ngay trong lượt, giữ biên nhận của công cụ và thông tin mô hình bên ngoài câu trả lời đọc thành tiếng.
- [#1048](https://github.com/digitopvn/clarkcant/pull/1048) tại `a5b390fb` áp dụng giọng đã lưu cho mọi câu trả lời trong phiên tiếp theo. Khi nghe thử, máy chủ chỉ nhận tên giọng đã lưu và đọc một câu cố định. Không bật mic và không ghi tin nhắn.
- [#1049](https://github.com/digitopvn/clarkcant/pull/1049) thay đích khi yêu cầu mở trang web còn chờ. Lượt đo bên dưới dùng mã `8807c57c` cùng hai thay đổi trên. Bản sau đó tại `286e7b30` sửa thêm việc đọc cả hai câu trả lời khi bộ nhận dạng riêng gửi hai câu hoàn chỉnh liên tiếp. Ca hồi quy này đã thất bại trước khi sửa và đạt sau đó.

Để thử từ mã nguồn có cả ba thay đổi, chạy `corepack pnpm install --frozen-lockfile` rồi `corepack pnpm dev:desktop` theo [hướng dẫn cài đặt](../../../docs/installation.vi.md). Dùng cấu hình mô hình có sẵn và đặt `CC_VOICE_PREPARE_REPLY=1` nếu muốn so sánh với lượt đo. Tùy chọn này có thể dùng thêm hạn mức kết nối. Xóa biến rồi khởi động lại để quay về cách kết nối khi cần.

## Thử trong năm phút

1. Kết thúc phiên thoại. Trong Cài đặt, chọn Kore rồi bấm **Nghe thử**. Bấm **Dừng nghe thử** trước khi hết câu. Chọn Puck và nghe đến hết. Mở lại Cài đặt để kiểm tra Puck vẫn được chọn. Chat không được có thêm tin nhắn.
2. Mở phiên thoại mới, hỏi “Bây giờ là mấy giờ?” và kiểm tra Clark không đọc chú thích về mô hình. Thu nhỏ Voice Mode để xem Chat. Yêu cầu “Kiểm tra trạng thái Git của dự án này.” Quan sát bước đang chạy trước khi có phản hồi cuối. Lời đọc không được chứa biên nhận mã thoát do giao diện tạo.
3. Nói “Mở website Google lên đi.” Ngay khi nghe Clark xác nhận và trước khi công cụ bắt đầu, nói “À không, Facebook đi.” Nghe xác nhận đổi đích. Kiểm tra chỉ có trang mới được mở và kết quả khớp với thao tác. Nếu lệnh đầu đã gửi đi, Clark phải báo giới hạn thay vì tự mở thêm trang.
4. Lặp lại với “À không, bỏ qua đi.” trước khi gửi lệnh. Không được mở một trang có tên giống câu rút lại. Ngắt tiếng Clark trong một lượt khác và kiểm tra công việc độc lập vẫn tiếp tục.

## Bằng chứng và giới hạn

Bài [kiểm tra bằng nhà cung cấp thật](../../../docs/voice-live-provider.vi.md) trên Chromium đã nhận hai mẫu PCM có tín hiệu, kiểm tra dừng phát, phát hết mẫu, tải lại và không gửi âm thanh từ mic. Đã tái hiện hai lần ghi đè nhau khi chuyển thẻ Cài đặt trong lúc lưu. Bài kiểm tra sau sửa chỉ ghi một lần cho tới khi có kết quả.

Một phép thử riêng dùng giọng tổng hợp Microsoft An qua WebSocket với `gemini-live-1`, Pi và DeepSeek, trong Chromium 153 cách ly. Công cụ thử chỉ được mở hai trang trên máy cục bộ theo địa chỉ mà mô hình chọn. Cả hai câu người dùng và một câu trả lời cuối được lưu. Có một lượt bắt đầu, một lần thay đích và một lần kết thúc. Trình duyệt ghi nhận một lần truy cập trang Facebook và không có lần truy cập Google.

| Từ mốc đo đến khung âm thanh đầu tiên có tín hiệu | Yêu cầu đầu | Câu sửa |
| --- | ---: | ---: |
| Từ khi dứt lời | 2.065 ms | 2.257 ms |
| Từ khi có bản chép hoàn chỉnh | 377 ms | 413 ms |

Sau khi câu sửa bắt đầu 224 ms, máy chủ báo ngắt âm thanh cũ. Đây là mốc trên kết nối, chưa đo lúc loa im thực tế. Hai câu trên cùng một lượt chưa cho phép tính p95 của nhóm người dùng. Cần tiếp tục [#796](https://github.com/digitopvn/clarkcant/issues/796) và [#1046](https://github.com/digitopvn/clarkcant/issues/1046) với mic, loa và trình duyệt mặc định. Giữ nguyên các ngưỡng nghiệm thu của [ma trận](../verification.md).
