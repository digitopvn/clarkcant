# Đưa ảnh đã chọn vào README bằng lời

Ngày 17/12/2026, [#887](https://github.com/digitopvn/clarkcant/pull/887) đã vào `main` tại `007c0c6c`, tiếp theo là [#888](https://github.com/digitopvn/clarkcant/pull/888) tại `86ce23aa`. Hai lượt kiểm tra trên bản tích hợp đều tạo đúng một bản nháp trong bản sao Git riêng. Mỗi lượt giữ đủ bốn ảnh, đúng thứ tự và đúng từng byte sau khi người dùng tải lại cuộc trò chuyện. Kho gốc không có thay đổi.

## Thử trong năm phút

1. Trong thư mục mã nguồn ClarkCant, chạy `corepack pnpm install --frozen-lockfile` nếu chưa cài thư viện, rồi chạy `corepack pnpm dev:desktop --data-dir ./.data`. Dùng một kho Git thử nghiệm có README.md đã được Git theo dõi, sạch và nằm trong thư mục được phép. Đảm bảo kho đã có tên duy nhất trong chỉ mục.
2. Chọn bốn ảnh PNG công khai khác nhau với tổng dung lượng tối đa 8 MiB. Kéo ảnh thứ hai lên đầu rồi duyệt danh sách. Chỉ bật mic khi đã cấu hình dịch vụ giọng nói. Có thể gõ cùng câu để kiểm tra riêng phần tạo bản nháp.
3. Với kho tên Multix, nói “Thêm mấy ảnh này vào README của Multix.” Nếu Clark hỏi lại tên, nói “Thêm mấy ảnh vừa rồi vào README của Multix.” Hãy đánh vần từng chữ M U L T I X nếu cần. Khi thấy tác vụ đã bắt đầu, đợi kết quả trong cuộc trò chuyện.
4. Mở lại cuộc trò chuyện. Chọn **Xem thay đổi trong README**, rồi mở ảnh xem trước. Kiểm tra thứ tự 2, 1, 3, 4. Tại **Vị trí bản nháp README**, nhấn Enter để xem thư mục và tên nhánh, rồi nhấn phím cách để thu gọn. Chạy `git status --short` trong kho ban đầu để kiểm tra.
5. Nếu muốn bỏ phần thay đổi, kiểm tra lại trước khi chọn **Hoàn tác**. Chỉ coi thao tác đã xong khi Clark xác nhận. Hai lượt đo trong bảng dưới dừng ở bước xem trước.

## So sánh các lượt chạy

Dùng Chromium trên Windows với âm thanh tổng hợp. Gemini nhận dạng giọng nói. Lượt đối chiếu trước đó còn dùng DeepSeek để chọn công cụ. Với yêu cầu rõ ràng trên bản mới, máy xử lý trực tiếp khi có ảnh đi kèm, không cần mô hình hội thoại. Tất cả các mốc phản hồi và hoàn thành tính từ lúc trình duyệt nhận bản chép cuối của câu có đích hợp lệ. Mốc mở bản so sánh tính từ khi kích hoạt nút sau khi tải lại.

| Lượt | Phản hồi chữ | Hoàn thành bản nháp | Mở bản so sánh |
| --- | ---: | ---: | ---: |
| Lượt đối chiếu trước #887, hai câu | 10.018 ms | 18.131 ms | 1.877 ms |
| `ac3e3c49`, sửa tên bằng câu tiếp theo | 555 ms | 11.714 ms | 1.891 ms |
| `ac3e3c49`, đánh vần | 506 ms | 12.919 ms | 2.418 ms |
| `86ce23aa`, sửa tên bằng câu tiếp theo, giao diện Việt | 705 ms | 21.819 ms | 2.921 ms |
| `86ce23aa`, đánh vần, giao diện Anh | 865 ms | 17.998 ms | 3.463 ms |

Phản hồi chữ đến sớm hơn trong các lượt này. Thời gian tạo bản nháp vẫn dao động đáng kể. Bản ghi âm, tải máy và ngữ cảnh khác nhau. Số liệu chưa xác nhận p95 từ lúc người thật ngừng nói, tốc độ phát âm thanh hay chi phí cho một tác vụ thành công.

## Bằng chứng và giới hạn

- Mỗi lượt trên `86ce23aa` dùng một bản sao sạch của kho công khai ở `a5b3df55535a`. Một lần nhận dạng sai tên dự án ở câu đầu đã dẫn đến yêu cầu làm rõ. Có đúng một biên nhận cho lựa chọn ban đầu và một tác vụ thành công sau khi người nói sửa tên. Lượt đánh vần thành công ngay câu đầu.
- Kiểm tra trực tiếp bốn đường dẫn trong diff, so sánh từng tệp với dữ liệu đã gửi, kiểm tra HEAD và trạng thái Git. Sau khi mở lại, trình duyệt giải mã bốn ảnh lần lượt ở kích thước 680 × 456, 1.280 × 694, 1.280 × 720 và 1.280 × 720. Ở chiều rộng 390 px, vị trí đã lưu mở được bằng bàn phím và khớp Git. [Kết quả cho #886](https://github.com/digitopvn/clarkcant/issues/886#issuecomment-7805349663).
- Với hai dự án có tên như Atlas và Atlas Project, máy yêu cầu làm rõ nếu cách đọc tên cho hai kết quả. Khi quyền đọc đã bị thu hồi trong lúc đợi duyệt ghi, duyệt sau đó không cho phép tạo bản nháp.
- [#800](https://github.com/digitopvn/clarkcant/issues/800) vẫn cần phiên dashboard được phép, kiểm chứng ảnh riêng tư và thử lại trọn luồng từ câu yêu cầu chụp. Hai lượt trên bắt đầu với ảnh công khai đã được chọn. [Ma trận nghiệm thu](../verification.md) vẫn để mở UX-20 và các phép đo với người thật.
