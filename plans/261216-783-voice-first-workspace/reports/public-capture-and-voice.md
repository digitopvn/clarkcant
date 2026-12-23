# Ngắt tiếng khi đang làm việc và kiểm tra ảnh trong README

Ngày 18/12/2026 trên Windows và Chromium. Hai tiến trình Git vẫn phản hồi sau khi ngắt tiếng. Ở phép thử riêng, Clark chụp lại đúng ảnh đã đổi chỗ và khôi phục README sau khi tải lại. [UX-05 và UX-20](../verification.md) còn mở.

## Thử trong năm phút

Sau khi [cài đặt](../../../docs/installation.vi.md) và [bật giọng nói](../../../docs/voice-live-provider.vi.md), chạy `corepack pnpm dev:desktop --data-dir ./.data/voice-stop-trial` từ mã nguồn đã có thay đổi cần thử. Chọn một thư mục mới chưa từng sử dụng. Chỉ chạy hai việc thử có thể bỏ đi trong phiên cô lập này. Không kết nối với máy đang làm việc thật.

1. Với hai việc thử đang chạy, nói “Cho tôi xem những việc đang chạy”. Khi Clark đang đọc, nói “Dừng lại” hoặc “Stop”. Kiểm tra cả hai việc còn chạy. Thử kết thúc phiên khi Clark đang nói. Mic và âm thanh phải dừng ngay trên máy.
2. Chỉ trong môi trường thử cô lập, khi có mô hình hội thoại, nói “Hủy việc đó đi” lúc chưa rõ đích. Kỳ vọng Clark hỏi lại. Chỉ rõ tên một việc, kiểm tra việc đó thực sự dừng và việc thứ hai vẫn nhận dữ liệu. Đây là bước cần thử thêm với hai tác nhân thật.
3. Để kiểm tra ảnh công khai riêng, từ kho đã cài Chromium cho Playwright và có thể đọc thông tin kho công khai bằng GitHub CLI, chạy `corepack pnpm build` rồi `node tools/probe-public-readme.mjs mrgoonie/multix-cli --capture-and-undo`. Lệnh dùng bản sao tạm, truy cập Internet, lưu bằng chứng cục bộ và không đẩy thay đổi. Kiểm tra hai ảnh ở chiều rộng 390 và 1280 px cùng trạng thái Git sau khi hoàn tác.

## M1 và M2 · Tách ngắt tiếng khỏi hủy công việc

Trong [#926](https://github.com/digitopvn/clarkcant/issues/926), khi máy chủ tạm ngừng đọc kết nối thật trong 750 ms, nút Kết thúc ngắt mic sau 1,2 ms nhưng phải đợi 726,6 ms mới gọi dừng âm thanh. Trình duyệt còn xếp thêm 16 nguồn âm thanh. Trên [#927](https://github.com/digitopvn/clarkcant/pull/927) tại `ef751c39`, hai lần thử cùng điều kiện mất 1,0 và 1,1 ms để gọi dừng. Không có nguồn mới. Đây là số đo Web Audio, chưa đo tại loa.

Khi chạy hai lệnh Git đọc mã commit qua bộ quản lý công việc, lượt tiếng Việt mất 1,2 ms từ khi bấm Kết thúc đến khi gọi dừng và 13,1 ms đến khi nguồn cuối kết thúc. Trong lượt tiếng Anh, từ lúc bắt đầu phát âm “Stop” trong dữ liệu mic đến thông báo ngắt là 244,0 ms. Trình duyệt gọi dừng sau 0,2 ms nữa, nguồn cuối kết thúc sau 4,2 ms kể từ thông báo. Cả hai lệnh vẫn đọc đúng commit trong cả hai lượt.

Gọi riêng `stop_work` không kèm mã trả về hai lựa chọn. Sau khi chọn đúng một mã, công cụ báo đã yêu cầu dừng sau 8,2 và 6,3 ms. Tiến trình tương ứng thực sự kết thúc sau 882 và 889 ms. Tiến trình còn lại trả đúng commit, sau đó thoát bình thường khi đóng luồng nhập. Bước hủy này dùng công cụ trực tiếp. Chưa xác nhận chọn việc bằng lời.

Đầu vào là tiếng tổng hợp Windows qua Gemini Live và `gemini-3.5-transcribe-live`. Một lượt “Mở cài đặt tab chuối” thành “Mở cài đặt tab mới”. Clark từ chối mở tab không xác định. Một lần lời đọc đã hết trước câu ngắt, nên không tính vào phép đo ngắt lời. Lần chạy đầu thiếu bộ quản lý công việc trong môi trường đo, đã sửa thiết lập và chạy lại. Chưa có p95 hay số liệu từ 12 người.

**UX-05 đã gặp lỗi hủy nhầm.** Trong [một lượt khác với Pi và DeepSeek](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7819831412) trên `ef751c39`, Gemini chép đúng “Cancel that job, please.” Mô hình tự chọn cả hai mã, cả hai tiến trình Git chỉ đọc đều thoát trước khi có câu trả lời tiếp theo. [#929](https://github.com/digitopvn/clarkcant/issues/929) chặn phát hành. Chỉ dùng môi trường thử riêng khi tái hiện.

[Trên bản gộp #927](https://github.com/digitopvn/clarkcant/issues/926#issuecomment-7819979551) tại `65e46c94`, nút Kết thúc gọi dừng sau 0,9 ms. Nguồn cuối kết thúc sau 14,7 ms. Tín hiệu ngắt bằng tiếng Anh mất 243,3 ms để tới trình duyệt kể từ đầu âm trong dữ liệu mic. Cả hai tiến trình vẫn phản hồi sau đó. 376 ca kiểm thử và 18 ca Chromium đạt. Vẫn có cảnh báo kích thước gói khi build.

## M4 · Kiểm tra ảnh đến khi hoàn tác

[Trên bản gộp #924](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7819368693) tại `90905a52`, [phép thử](../../../tools/probe-public-readme.mjs) dùng bản sao công khai của Multix CLI tại `763ce135`. Không có mô hình hội thoại. Jev được tắt riêng trong môi trường thử ghi cục bộ này.

| Thao tác bằng văn bản | Kết quả quan sát | Thời gian |
| --- | --- | ---: |
| Yêu cầu chụp trang công khai | Ảnh trang chủ và hướng dẫn khác nhau | 15.299 ms |
| Đổi chỗ rồi yêu cầu “Retake the second screenshot without the sidebar.” | Giữ nguyên ảnh hướng dẫn 680 × 456, thay ảnh thứ hai 1280 × 694 bằng vùng 593 × 546 | 10.156 ms |
| Đính kèm rồi gửi yêu cầu thêm vào README | Bản so sánh có hai ảnh đúng thứ tự | 14.170 ms |

Tổng ba bước là 39.625 ms. Cả lượt mất 72,61 giây gồm sao chép, kiểm tra nội dung ảnh, xem ở hai kích thước, tải lại, hoàn tác và đối chiếu Git. README trở lại đúng từng byte, hai ảnh mới không còn và cả hai bản làm việc đều sạch. Không so trực tiếp với [các lượt cũ](shot-measurements.md) vì mốc đo khác nhau. Còn thiếu đăng nhập và duyệt ảnh dashboard thật, tối ưu tệp, chi phí trọn lượt và toàn bộ chuỗi bằng lời.

## Kiểm tra thêm

- [Chỉnh ảnh bằng lời](https://github.com/digitopvn/clarkcant/issues/793#issuecomment-7818189011) tại `2fb574e1` mất 580 ms từ cuối câu đến lệnh và 22 ms nữa đến thay đổi trên màn hình. Không có sai lệch trong 201.600 điểm ảnh đã kiểm tra. Trên `8a86088e`, `verify:full` mất 2.471,95 giây. Có 9.965 ca đơn vị, 77 tích hợp và 615 Chromium đạt. 40 ca đơn vị và 6 ca trình duyệt được bỏ qua, một ca chưa triển khai.
- [Bảng khảo sát](https://github.com/digitopvn/clarkcant/issues/913#issuecomment-7818360089) tại `351507f5` giữ nguyên hai ảnh, số liệu và liên kết với biểu đồ khi tải lại. Đã qua 118 kiểm thử và 10 ca Chromium. Còn thiếu thao tác sửa bảng của UX-07.
- [#925](https://github.com/digitopvn/clarkcant/pull/925) tại `69db0d31` cho phép sửa tên hoặc đường dẫn sau khi chọn thư mục bị từ chối. [#928](https://github.com/digitopvn/clarkcant/pull/928) tại `8d44cd2d` đã qua 486 kiểm tra tập trung và 12 ca Chromium. Ngay sau khi Clark yêu cầu tìm lại, gõ `@`, chọn một dự án và chỉ gửi lựa chọn đó. Kiểm tra tên dự án và bảo đảm chưa có tác vụ nào bắt đầu. [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành.
