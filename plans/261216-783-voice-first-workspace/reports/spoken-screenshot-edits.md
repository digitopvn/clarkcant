# Thử đổi danh sách ảnh bằng lời ngày 17/12/2026

Trên Windows, Clark đã đổi chỗ, bỏ một ảnh và khôi phục danh sách ảnh chụp trang công khai của Multix.
Hai lượt nói tiếng Việt bị nhận sai. [#800](https://github.com/digitopvn/clarkcant/issues/800)
và UX-20 còn mở. Lần thử này chưa bao gồm đăng nhập, duyệt ảnh riêng tư hay sửa README.

## Thử trong năm phút

Chạy `corepack pnpm dev:desktop --data-dir ./.data` trên bản có [#882](https://github.com/digitopvn/clarkcant/pull/882).
Dùng cấu hình có Chromium, một mô hình, dịch vụ thoại và kho Git đã được cho phép theo
[hướng dẫn chụp trang công khai](../../../docs/browser-computer-use.vi.md).
Gõ “Chụp một vài ảnh màn hình trang web Multix” với tên kho phù hợp rồi mở một bản xem trước có đủ hai ảnh.

1. Bật mic và nói “Swap the screenshots”. Trang hướng dẫn sẽ đứng trước trang chủ.
2. Kết thúc phiên thoại. Bật lại mic và nói “Bỏ ảnh chụp màn hình thứ hai”. Chỉ còn trang hướng dẫn.
3. Bật lại mic trong phiên mới và nói “Khôi phục danh sách ảnh chụp màn hình trước đó”. Hai ảnh trở lại theo thứ tự đã đổi.
4. Để kiểm tra lệnh cũ, bật mic trước khi đổi chỗ bằng nút và hoàn tác ngay. Nói lệnh đổi chỗ. Clark phải giữ nguyên thứ tự và báo chưa khớp được bản xem trước.
5. Thử lại bằng bàn phím hoặc nút dưới ảnh. Kiểm tra các tệp trong bản nháp. Người dùng phải tự chọn đính kèm nếu muốn gửi ảnh.

Mỗi phiên thoại chỉ dùng được danh sách khi bắt đầu cho câu đầu tiên. Các bước trên là cách thử liên tiếp.
Mỗi phép đo dưới đây mở một hồ sơ tạm riêng và có thể xuất phát từ thứ tự khác.

## Kết quả

Dùng Chromium với bản web đã dựng và dịch vụ Node. Phần chuẩn bị gọi công cụ chụp trang công khai theo
[cách kiểm tra của kho](../../../tools/probe-website-retake.mjs). Công cụ tự tìm trang từ tên dự án và kho Git.
Việc mô hình tự chọn công cụ ban đầu nằm ngoài phép đo. Cả trang chủ 1.280 × 694 và trang hướng dẫn
680 × 456 đều là PNG thật. Các lần sửa thành công giữ nguyên từng byte của hai ảnh, không tạo tác vụ mới
hay tệp đính kèm. Bốn lệnh gõ để đổi chỗ, bỏ, hoàn tác và hoàn tác lần nữa lần lượt mất 20, 16, 30 và 10 ms.

Các tệp tiếng nói do Microsoft David và Microsoft An tạo trên máy. Chromium chuyển âm thanh qua đường micro
tới Gemini Live, mẫu `gemini-3.8-live`. Cột thời gian bắt đầu ngay trước thao tác mở mic và gồm cả 1.850 ms
im lặng đầu tệp. Mốc kết thúc với lượt thành công là lúc trình duyệt thấy danh sách đã đổi và tải xong.
Với lượt không khớp, mốc này là lúc nhận được bản chép lời cuối.

| Câu hoặc tình huống | Kết quả | Thời gian | Nhật ký cục bộ |
| --- | --- | ---: | --- |
| Swap the screenshots | Trang hướng dẫn lên trước | 6.883 ms | `edit-live-en1.log` |
| Bỏ ảnh chụp màn hình thứ hai | Chỉ còn trang chủ | 5.900 ms | `edit-live-vi1.log` |
| Hoàn tác chỉnh sửa ảnh chụp màn hình | Nghe thành “phím tắt”, không sửa danh sách | 21.365 ms | `edit-undo-vi1.log` |
| Clark, hãy hoàn tác chỉnh sửa ảnh chụp màn hình | Nghe thành “hoàn tất”, không sửa danh sách | 9.301 ms | `edit-undo-vi2.log` |
| Undo the screenshot edit | Khôi phục ảnh đầu đã bỏ | 8.213 ms | `edit-undo-en1.log` |
| Khôi phục danh sách ảnh chụp màn hình trước đó | Khôi phục ảnh đầu đã bỏ | 6.756 ms | `edit-undo-vi3.log` |
| Cùng câu khôi phục, trên `1d817257` | Hai ảnh đã tải và có thông báo thu gọn | 8.834 ms | `edit-final-undo3.log` |

Hai lượt không khớp đi vào đường trả lời thông thường. Hồ sơ này không có mô hình trả lời dự phòng.
Chưa xác minh phản ứng của một mô hình khác. Không dùng các lượt tổng hợp này để tính p95 hay tỷ lệ đạt của
[nhóm người nói thật](https://github.com/digitopvn/clarkcant/issues/796).

Trên `1d817257`, thao tác đổi chỗ rồi hoàn tác trong khi mic đang mở làm mất hiệu lực của lệnh cũ.
Trang trả `current: false`, không thực hiện lệnh và hiển thị lý do trong thanh thoại thu gọn
(`edit-final-stale1.log`). Ghép cùng trang với máy chủ `c74ebee2` vẫn mở được mic và hướng dẫn dùng
nút để sửa danh sách (`edit-final-legacy1.log`). Chưa thử trực tiếp trình đọc màn hình hoặc Orb thu nhỏ bản địa.
