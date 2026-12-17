# Đặt tên dự án, xem dữ liệu khảo sát và chỉnh ảnh bằng lời

Ngày 18/12/2026 trên Windows. Đã thử riêng ba thao tác với bản mã nêu dưới đây.
Chưa xác nhận đạt UX-03, UX-07, UX-10 hoặc UX-20 ở cấp phát hành.

## Thử trong năm phút

Từ thư mục đã cài phụ thuộc bằng Corepack, chạy
`corepack pnpm dev:desktop --data-dir ./.data`. Xem [cài đặt](../../../docs/installation.vi.md)
và [cấu hình giọng nói](../../../docs/voice-live-provider.vi.md). Chỉ dùng dự án đã cấp quyền
và ảnh có thể chia sẻ. Phần chỉnh ảnh cục bộ không cần cấu hình dịch vụ tạo ảnh.

1. Trong kho đã được cấp quyền, chọn dự án bằng `@`. Gõ thêm `thêm tên gọi Đám Mây`. Với
   cùng dự án, kiểm tra bằng `xem tên gọi`. Mở mic và nói “Chụp ảnh trang chủ của dự án Đám Mây.”
   Kiểm tra nguồn và ảnh trước khi dùng. Gỡ tên bằng `bỏ tên gọi Đám Mây` với đúng dự án được chọn.
2. Trên `main` kể từ `35faba46`, chọn một PNG tĩnh 8 bit không xen kẽ dưới 8 MiB. Khi ảnh đã tải lên, gõ
   “Chỉnh ảnh này”. Khoanh một vùng. Thử thanh trượt, xem ảnh gốc rồi hoàn tác.
3. Trên nhánh có [mic chỉnh ảnh #921](https://github.com/digitopvn/clarkcant/pull/921), chọn **Chỉnh bằng giọng nói**. Nói “Làm sáng ảnh này”.
   Độ sáng tăng 10 trong vùng đã chọn. Thử “Hoàn tác”, rồi “Tăng độ sáng 20” trong hai lần
   mở mic riêng. Chọn **Xuất bản sao PNG** với tên mới. Tệp trong bản nháp vẫn là bản gốc.
4. Thử chọn một vùng khác trước khi Clark nghe xong. Không áp dụng lệnh cũ. Khi nghe trọn câu
   “Làm sáng ảnh này, xoá thùng rác bên cạnh”, bản thử nhắc nói một lệnh. Chưa gửi ảnh đến nhà cung cấp.

## Kết quả và giới hạn

### M1 và M4 · Tên gọi cục bộ

[#916](https://github.com/digitopvn/clarkcant/pull/916) đã vào `main` tại `923756e7`.
[Ba lần trước](https://github.com/digitopvn/clarkcant/issues/788#issuecomment-7812873484) nhận sai
tên Multix trong tiếng Việt. Chưa tạo tác vụ trong các lần đó. Với tên đã đặt, [ba lượt tổng hợp](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7816518855)
đều mở được ảnh công khai, lần lượt sau 9,68, 9,66 và 9,15 giây từ bản chép cuối. Lần tích hợp
mất 3.243 ms từ gói âm thanh cuối đến bản chép, thêm 1.906 ms đến phản hồi chữ. Chưa đạt mục tiêu
1,5 giây. Không gọi mô hình hội thoại. Chưa có bằng chứng duyệt ảnh sau đăng nhập.

### M6 · Dữ liệu liên kết trong một câu trả lời

Trên nhánh `codex/789-stated-layout-data`, [DeepSeek và Pi](https://github.com/digitopvn/clarkcant/issues/913#issuecomment-7816317636)
tạo bản đồ, hai ảnh, bảng và biểu đồ từ yêu cầu gõ. Lượt này mất 83,267 giây. Lượt 100,515 giây
trước đó dùng câu khác, nên chưa thể kết luận đã nhanh hơn. Hai cột khớp số byte thực của tệp
là 426.866 và 91.546. Khi khởi động lại node, hai ảnh trả HTTP 200. Chọn điểm, chọn ảnh và bỏ chọn
lần lượt mất 77, 61 và 24 ms đến lúc nhận phản hồi HTTP. Biên bản chưa có tọa độ vẫn ở nhóm riêng.
Chưa kiểm chứng sửa dữ liệu bằng lời hay chi phí theo nhóm người dùng.

### M7 · Một vùng ảnh được chọn

[Bản cục bộ #920](https://github.com/digitopvn/clarkcant/pull/920) tại `20b2d640` đã qua
111 kiểm thử, bỏ qua hai ca theo nền tảng, 25 hành trình Chromium và phép thử Electron trên Windows
từ chối lưu lần hai vào tên cũ. Trước khi đổi bộ mã hoá có một lượt xuất mất 6.877 ms và một lượt
133 ms. Bản mới mất 238 và 171 ms đến khi đọc được tệp. [Mã gộp](https://github.com/digitopvn/clarkcant/issues/793#issuecomment-7817552207)
mở ảnh trong 103 ms và xuất trong 140 ms. Mẫu nhỏ và điều kiện khác nhau.

[Ba lượt thử mic](https://github.com/digitopvn/clarkcant/issues/793#issuecomment-7817284356)
trong quá trình làm `codex/793-photo-voice` dùng Chromium, tiếng nói tổng hợp của Microsoft An
và David, dịch vụ nhận dạng Gemini thật và ảnh công khai của Multix. Đo từ thời điểm gửi gói
âm thanh đầu tiên, cộng đoạn đệm 400 ms và độ dài nguồn để ước lượng lúc hết tiếng.

| Câu nói | Mức thay đổi | Hết tiếng đến khi nhận lệnh | Nhận lệnh đến khi đọc giá trị trên màn hình |
| --- | --- | --- | --- |
| Làm sáng ảnh này | +10 | 569 ms | 21 ms |
| Tăng độ sáng hai mươi | +20 | 662 ms | 30 ms |
| Increase brightness by twenty | +20 | 466 ms | 25 ms |

Mỗi lượt đều hoàn tác, làm lại và xuất ảnh 1280 × 694. Vùng bắt đầu ở (80, 68), rộng 560,
cao 360. Đúng 201.600 điểm ảnh thay đổi, không sai màu dự kiến và không đổi alpha. Hai tệp
tăng 20 trùng mã băm. Đã đọc lại tệp gốc từ node và so với bản trên đĩa. Không có yêu cầu POST
trong khi chỉnh. Chưa xác minh xoá vật thể, kết quả tính phí chưa rõ hoặc kết quả đến sau một
lần sửa khác. [#321](https://github.com/digitopvn/clarkcant/issues/321) yêu cầu chủ tài khoản
duyệt nhà cung cấp, điểm gửi dữ liệu và hạn mức trước khi thử có phí.

Các phép đo này không đại diện cho p95. Vẫn cần bộ câu nói có sự đồng ý của ít nhất 12 người,
200 câu trở lên, thử trên hai máy và kiểm tra phạm vi quyền của [#868](https://github.com/digitopvn/clarkcant/issues/868).
