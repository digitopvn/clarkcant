# Nghiệm thu mini-app ngày 27/12/2026

[Sổ chỗ 1.0.0](../../../examples/seat-ledger/README.md) cho cùng kết quả ở cả năm thao tác qua Voice Mode và nút bấm. Bản này khai báo thêm tác động ghi cục bộ, giữ nguyên định danh và dữ liệu, không xin thêm quyền.

## Kiểm tra bản công khai

- [PR #1246](https://github.com/digitopvn/clarkcant/pull/1246) đã vào `dev` ở `256b699f`. Bản gộp đạt 204 kiểm tra liên quan, 16 kiểm tra quy tắc và 22 kiểm tra GitHub.
- Gói [npm 1.0.0](https://www.npmjs.com/package/clarkcant-seat-ledger/v/1.0.0) tải về khớp cả 44.565 byte. [Marketplace](https://marketplace.clarkcant.cc/packages/clarkcant-seat-ledger) tự tìm thấy gói và ghi nhận `listed` lúc 19:17:30 giờ Việt Nam. Ảnh bìa và mã nội dung khớp bản phát hành. Phiên đăng nhập CLI hết hạn nên không có yêu cầu gửi thủ công hay xác nhận của người duyệt.
- Trên hai hồ sơ mới, nguồn mặc định trả về `official-marketplace` và `npm`. Giọng Việt tổng hợp và thao tác chạm cho cùng năm trạng thái, lịch sử hoàn tác và kết quả tải lại. Mỗi câu kích hoạt một thao tác. Cả hai lượt gỡ thành công. Khi chưa nói rõ chữ hoa, tên lớp được ghi thành “gốm”. Nói “chữ G viết hoa” cho đúng tên “Gốm”. Xem [#788](https://github.com/digitopvn/clarkcant/issues/788).
- Khi thử tìm gói qua hội thoại trên cùng bản gộp, công cụ trả về số lượng cho mô hình và giữ mã gói trong thẻ giao diện. Sau 27 lượt tìm danh mục, thẻ vẫn chưa hiện trong 125 giây. Bản sửa [#1247](https://github.com/digitopvn/clarkcant/issues/1247) trả thêm tên, mã gói, phiên bản và mã nguồn danh mục. Với cùng yêu cầu, Gemini 3.8 Flash ở mức suy luận thấp chỉ tìm một lần. Thẻ hiện sau 12,356 giây trong lần chạy trước khi gửi duyệt. Bấm Cài trả HTTP 200. Sau năm thao tác và tải lại, lớp Gốm giữ đúng 11/18 chỗ đã đặt. Gỡ gói trả HTTP 200.
- Một yêu cầu khác bằng tiếng Anh đã tạo bảng kho cuộn giấy và biểu đồ sau 27,703 giây ở mức suy luận thấp. Sau khi chọn đúng hội thoại và đọc số kèm đơn vị, kiểm tra sửa, hoàn tác và tải lại đều đạt. Xem [#789](https://github.com/digitopvn/clarkcant/issues/789).

## Lời ghi nhận khi hủy một chỗ

Hai lượt thử trước bản sửa [#1249](https://github.com/digitopvn/clarkcant/issues/1249) thiếu lời ghi nhận ở câu “Hủy một chỗ đã đặt của lớp Gốm trong Sổ chỗ”. Tiền tố “Hủy” cũng có thể mở đầu lệnh hủy công việc. Bản sửa chỉ cho phép lời ghi nhận ngắn khi tiện ích vẫn được chọn, không có tác vụ nào có thể bị hủy, không có tệp đang chờ gửi và người nói không yêu cầu chọn tác vụ cần hủy. Các kiểm tra trước khi thực thi vẫn giữ nguyên.

Trong hai phiên dùng cùng năm câu tiếng Việt tổng hợp và gói từ Marketplace công khai, mỗi câu nhận một lời ghi nhận, một lần gọi thao tác và âm thanh trả lời riêng. Sau khi tải lại, lớp Gốm có 11/18 chỗ đã đặt. Gỡ gói thành công. Bảng dưới đo thời điểm trình duyệt nhận âm thanh ghi nhận đầu tiên có tín hiệu trong lần thử với logic mới. Âm thanh trên loa thực tế chưa được đo.

| Cấu hình | Sau khi chốt câu hủy chỗ | Từ lúc hết tiếng nói ở câu hủy chỗ | Từ lúc hết tiếng nói ở cả năm câu |
| --- | --- | --- | --- |
| Mặc định | 1.087 ms | 3.328 ms | 2.941–6.606 ms |
| `CC_VOICE_PREPARE_REPLY=1` | 423 ms | 2.038 ms | 2.019–15.877 ms |

Lượt đầu của phiên chuẩn bị kết nối trước chạy khi máy gần hết bộ nhớ. Mỗi cấu hình chỉ có một phiên, chưa đủ để chọn mặc định mới hay xác nhận ngưỡng phản hồi có ý nghĩa của [#796](https://github.com/digitopvn/clarkcant/issues/796). Thử riêng với WebKit 27.2 trên Windows ở 390 × 844 px cho cùng kết quả ở cả năm thao tác chạm, tải lại và gỡ gói. Hai phiên thử riêng trên mạng nội bộ hết hạn mà không nhận được lượt mở từ iPhone. Nghiệm thu thiết bị thật vẫn mở ở [#794](https://github.com/digitopvn/clarkcant/issues/794).

## Cách kiểm tra lại

1. Trên một nút thử sạch, nhắn “Tìm gói Seat Ledger trong Marketplace của ClarkCant và hiện thẻ kết quả để mình tự bấm Cài. Chỉ tìm trong danh mục, đừng cài hay dùng công cụ nào khác.” Bấm Cài trên thẻ, mở Seat Ledger từ thư viện và chọn tiện ích. Bật Voice Mode rồi lần lượt yêu cầu thêm lớp Art có 18 chỗ, đã đặt 11 chỗ, đặt thêm một chỗ, hủy một chỗ, xóa lớp và hoàn tác. Đợi kết quả từng bước.
2. Kiểm tra số chỗ còn lại lần lượt là 7, 6, 7, danh sách trống và 7. Mở lại phải còn 11/18 chỗ đã đặt. Lặp lại bằng nút bấm trên một lượt cài sạch khác.
3. Đối chiếu dữ liệu đã lưu, lịch sử hoàn tác, nội dung trên màn hình và số phiên bản. Chạy lại bằng `corepack pnpm exec vitest run examples/seat-ledger/test apps/runtime/test/mini-app-data.spec.ts apps/runtime/test/stated-layout.spec.ts` để kiểm tra các thành phần cục bộ.

## Bằng chứng và giới hạn

- Hai lượt cài từ thư mục Marketplace cục bộ đều đạt năm bước và tải lại đúng phiên bản 5. Mỗi câu kích hoạt một thao tác. Đường thoại dùng âm thanh tổng hợp tiếng Anh qua Web Audio, Gemini Live 1, Pi và Gemini 3.8 Flash ở mức suy luận thấp. Đường bấm dùng Chromium cảm ứng rộng 390 px. Chưa thể suy rộng thành kết quả với micrô người thật hay Safari trên điện thoại. Theo dõi thiết bị tại [#794](https://github.com/digitopvn/clarkcant/issues/794).
- Khung thử của SDK đạt 48/48 phép kiểm tra. CLI giữ mục đối chiếu thoại và nút ở trạng thái cần phiên thật. Bằng chứng trên được thu riêng trong ứng dụng. Xem [#451](https://github.com/digitopvn/clarkcant/issues/451) để phân biệt thử cục bộ với phát hành npm và xét duyệt Marketplace.
- Với cùng yêu cầu tiếng Việt tạo bảng hai dòng có cột tính toán và biểu đồ liên kết, thời gian từ gửi tới phản hồi có giao diện giảm từ 83,488 giây trên `ef088206` xuống 65,269 giây. Lượt đầu phải gọi lại công cụ vì nhập cả cột tính toán. Sau khi làm rõ hướng dẫn, công cụ nhận ngay lần đầu. Một lượt riêng ở mức suy luận thấp mất 18,749 giây. Mỗi cấu hình chỉ đo một lần, chưa xác định p95. Mức mặc định vẫn giữ nguyên.
- Ở cả ba lượt, sửa số đã đặt từ 11 thành 14 làm số chỗ trống đổi từ 7 thành 4. Hoàn tác trả lại 7 và tải lại giữ kết quả. Với bảng độc lập, số lần ghi SQLite không liên quan mỗi lượt làm mới giảm từ 4 xuống 0. Bảng có dữ liệu công việc và lịch vẫn cập nhật. Theo dõi hiệu năng tại [#1245](https://github.com/digitopvn/clarkcant/issues/1245).
