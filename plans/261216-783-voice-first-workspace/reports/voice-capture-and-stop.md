# Ba yêu cầu thoại để sửa README và cách xử lý khi việc đã dừng

Ngày 18/12/2026, trên Windows tại [`008a82f5`](https://github.com/digitopvn/clarkcant/pull/944), Clark chụp hai ảnh công khai, thay đúng ảnh thứ hai và tạo một bản nháp README từ cặp ảnh đã duyệt. Đã xem bản nháp ở hai kích thước, tải lại rồi hoàn tác. Ảnh dashboard riêng tư vẫn thiếu. Trong một phép thử riêng, Clark đóng câu hỏi hủy việc khi cả hai việc đã kết thúc.

## Thử trong năm phút

1. Dùng Node 24, Corepack và hồ sơ thử có giọng nói. Chạy `corepack pnpm install --frozen-lockfile` nếu chưa cài, sau đó `corepack pnpm dev:desktop`. Chỉ dùng kho công khai tin cậy đã cho phép, có README.md ở gốc và liên kết đến trang hướng dẫn. Ví dụ dùng bản sao [Multix CLI](https://github.com/mrgoonie/multix-cli) đặt tên Multix. Bắt đầu khi chưa có ảnh.
2. Nói “Chụp một vài screenshot của Multix website, và Multix dashboard, để đưa vào README.” Xem kỹ trạng thái từng nguồn. Khi chỉ có quyền trên trang công khai, Clark báo phần dashboard chưa chụp. Nếu sai tên dự án, kiểm tra lại tên và đánh vần M U L T I X.
3. Đổi chỗ hai ảnh để trang chủ nằm ở vị trí thứ hai. Khi cặp ảnh vẫn hiển thị, mở mic và nói “Chụp lại hình thứ hai, bỏ sidebar.” Có thể dùng “bỏ thanh bên”. Ảnh hướng dẫn phải giữ nguyên.
4. Đính kèm hai ảnh vừa duyệt. Mở mic dành cho tệp đã chọn rồi nói “Thêm mấy ảnh này vào README của Multix.” Kiểm tra cặp ảnh đúng thứ tự trong bản nháp. Tải lại, hoàn tác và kiểm tra bản gốc.
5. Chỉ thử trên một nút ClarkCant riêng có giọng nói, không có công việc nào khác. Dừng khẩn cấp áp dụng cho toàn bộ nút đó, kể cả tác vụ từ cuộc trò chuyện hoặc thiết bị khác. Tạo [hai tác vụ soạn văn bản thử nghiệm](two-workers.md). Nói “Cancel that job, please.” rồi kiểm tra cả hai vẫn chạy khi Clark hỏi lại. Sau khi dừng khẩn cấp cả hai và chờ xác nhận, trả lời bằng số hoặc “Name” kèm tên cũ. Clark phải đóng câu hỏi, không gửi lệnh dừng lần nữa.

## Kết quả trên máy

[Phép thử UX-20](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7824133789) dùng Chromium, ba đoạn âm thanh tổng hợp bằng Microsoft An và David, Gemini Live và Gemini 3.5 Transcribe Live. Mỗi đoạn mở lại cùng cuộc trò chuyện. Kho thử ở `763ce135`, không cấp mô hình trò chuyện. Câu đầu trên bản tích hợp là “Chụp vài ảnh trang web và bảng điều khiển của dự án Multix.” Tên dự án trong câu đầu và cuối được đánh vần. Câu dài có dấu ngắt được thử riêng trước khi gộp.

| Bước | Thời gian trên bản tích hợp | Bằng chứng |
| --- | ---: | --- |
| Chụp hai trang | 40,959 giây | Trang chủ 1280 × 694 và hướng dẫn 680 × 456 |
| Chụp lại ảnh thứ hai | 34,305 giây | Ảnh hướng dẫn giữ nguyên, ảnh mới 593 × 546 |
| Tạo bản nháp | 19,163 giây | Hai tệp có mã băm đúng thứ tự, một lần ghi được xác nhận |
| Toàn hành trình | 141,63 giây | Đối chiếu điểm ảnh ở khung 1280 và 390 px, khôi phục README theo byte, cả hai cây Git sạch |

Lượt trên nhánh trước khi gộp mất 97,24 giây. Lượt sau chạy cùng bộ hồi quy nên chưa thể so sánh tốc độ. Đã qua 543 kiểm thử tập trung, 15 kiểm tra ràng buộc, build và 32 ca Chromium. Vite còn cảnh báo gói lớn. [Hướng dẫn thử bằng lời](https://staging.clarkcant.cc/vi/docs/#spoken-screenshot-pauses) đã lên staging qua [web #228](https://github.com/digitopvn/clarkcant-web/pull/228).

Các lần nghe thành “Multyks”, “Maltix” và “bỏ sải đề ba” đều không thực hiện thao tác tương ứng. Mic thường không tự lấy tệp trong ô soạn. Ở lần thử độc lập [trên hai website khác](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7822966886), Vitest chỉ có ảnh trang chủ. Rolldown có hai ảnh nhưng không tạo được bản nháp. Chưa chứng minh được khả năng chuyển sang website khác.

[Phép thử UX-05](https://github.com/digitopvn/clarkcant/issues/941#issuecomment-7823775893) dùng Chromium, giọng David tổng hợp và hai tác nhân Pi chạy DeepSeek Flash, không có công cụ hoặc thư mục dự án. [#942](https://github.com/digitopvn/clarkcant/issues/939#issuecomment-7823649913) đã xác minh hai lệnh dừng đồng thời trả về 2 và 0 với một bản ghi dừng. Trên [#943](https://github.com/digitopvn/clarkcant/pull/943), cả hai việc xác nhận dừng sau 11 ms. Trước khi sửa, câu trả lời muộn làm Clark hỏi lại mãi. Lần này, “Name, private report.” đóng câu hỏi sau 3,2 ms từ bản chép cuối. Không có thêm lệnh dừng. [Hướng dẫn](https://staging.clarkcant.cc/vi/docs/#expired-job-choice) đã lên staging qua [web #227](https://github.com/digitopvn/clarkcant-web/pull/227).

## Điều kiện còn thiếu

[Đợt hồi quy tại `0cbb495c`](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7823203156) có 10.110 kiểm thử đơn vị, 79 tích hợp và 618 ca Chromium đạt. Có 40 kiểm thử đơn vị và 6 ca Chromium được bỏ qua, một ca chưa làm. Đợt này không thay thế việc kiểm tra từng bản gộp mới.

Các lần thử trên chưa đo p95 với người thật, phần cứng mic, chi phí mỗi lần thành công hay CPU và bộ nhớ riêng cho từng tác vụ. Cần hoàn tất [#796](https://github.com/digitopvn/clarkcant/issues/796), giới hạn phạm vi thực thi trong [#868](https://github.com/digitopvn/clarkcant/issues/868), kiểm tra tác nhân lập trình và thử dashboard với sự đồng ý của chủ tài khoản. Giữ chặn phát hành.
