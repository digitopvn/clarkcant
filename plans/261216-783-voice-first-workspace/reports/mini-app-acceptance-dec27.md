# Nghiệm thu mini-app ngày 27/12/2026

[Sổ chỗ 1.0.0](../../../examples/seat-ledger/README.md) cho cùng kết quả ở cả năm thao tác qua Voice Mode và nút bấm. Bản này khai báo thêm tác động ghi cục bộ, giữ nguyên định danh và dữ liệu, không xin thêm quyền.

## Cách kiểm tra lại

1. Cài gói trên một nút thử sạch. Mở Sổ chỗ và chọn tiện ích. Bật Voice Mode rồi lần lượt yêu cầu thêm lớp Art có 18 chỗ, đã đặt 11 chỗ, đặt thêm một chỗ, hủy một chỗ, xóa lớp và hoàn tác. Đợi kết quả từng bước.
2. Kiểm tra số chỗ còn lại lần lượt là 7, 6, 7, danh sách trống và 7. Mở lại phải còn 11/18 chỗ đã đặt. Lặp lại bằng nút bấm trên một lượt cài sạch khác.
3. Đối chiếu dữ liệu đã lưu, lịch sử hoàn tác, nội dung trên màn hình và số phiên bản. Chạy lại bằng `corepack pnpm exec vitest run examples/seat-ledger/test apps/runtime/test/mini-app-data.spec.ts apps/runtime/test/stated-layout.spec.ts` để kiểm tra các thành phần cục bộ.

## Bằng chứng và giới hạn

- Hai lượt cài từ thư mục Marketplace cục bộ đều đạt năm bước và tải lại đúng phiên bản 5. Mỗi câu kích hoạt một thao tác. Đường thoại dùng âm thanh tổng hợp tiếng Anh qua Web Audio, Gemini Live 1, Pi và Gemini 3.8 Flash ở mức suy luận thấp. Đường bấm dùng Chromium cảm ứng rộng 390 px. Chưa thể suy rộng thành kết quả với micrô người thật hay Safari trên điện thoại. Theo dõi thiết bị tại [#794](https://github.com/digitopvn/clarkcant/issues/794).
- Khung thử của SDK đạt 48/48 phép kiểm tra. CLI giữ mục đối chiếu thoại và nút ở trạng thái cần phiên thật. Bằng chứng trên được thu riêng trong ứng dụng. Xem [#451](https://github.com/digitopvn/clarkcant/issues/451) để phân biệt thử cục bộ với phát hành npm và xét duyệt Marketplace.
- Với cùng yêu cầu tiếng Việt tạo bảng hai dòng có cột tính toán và biểu đồ liên kết, thời gian từ gửi tới phản hồi có giao diện giảm từ 83,488 giây trên `ef088206` xuống 65,269 giây. Lượt đầu phải gọi lại công cụ vì nhập cả cột tính toán. Sau khi làm rõ hướng dẫn, công cụ nhận ngay lần đầu. Một lượt riêng ở mức suy luận thấp mất 18,749 giây. Mỗi cấu hình chỉ đo một lần, chưa xác định p95. Mức mặc định vẫn giữ nguyên.
- Ở cả ba lượt, sửa số đã đặt từ 11 thành 14 làm số chỗ trống đổi từ 7 thành 4. Hoàn tác trả lại 7 và tải lại giữ kết quả. Với bảng độc lập, số lần ghi SQLite không liên quan mỗi lượt làm mới giảm từ 4 xuống 0. Bảng có dữ liệu công việc và lịch vẫn cập nhật. Theo dõi hiệu năng tại [#1245](https://github.com/digitopvn/clarkcant/issues/1245).
