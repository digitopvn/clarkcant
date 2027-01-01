# Nghiệm thu mini-app ngày 26/12/2026

Đã tạo và dùng thử **Sổ chỗ 0.1.1** trên một node ClarkCant mới. Gói qua hai lần gửi vào Marketplace chạy cục bộ. Chưa phát hành npm hay gửi Marketplace công khai. Các bước đó cần quyền phát hành và tài khoản hợp lệ theo [#451](https://github.com/digitopvn/clarkcant/issues/451).

## Kiểm tra trực tiếp

| Luồng | Quan sát |
|---|---|
| Tạo gói, gửi, cài | CLI đóng gói `cc.clarkcant.seat-ledger`. Marketplace nhận 0.1.0 và 0.1.1 qua `index:local`. Phiên bản mới có mã `sub_01mas2hdg2zw04rn32kdwrbqrp`. Node đọc danh mục D1 cục bộ, lấy đúng tệp nén qua registry thử nghiệm trên loopback và trả HTTP 200 khi cài. |
| Khung cách ly | Bản 0.1.0 không thêm được lớp vì trình duyệt chặn gửi biểu mẫu. Bản 0.1.1 dùng nút và phím Enter, giữ nguyên sandbox và không yêu cầu quyền bổ sung. |
| Sử dụng và khôi phục | Nhập lớp Mộc với 11/18 chỗ và Màu với 13/25 chỗ. Tổng còn 19. Đặt thêm một chỗ còn 18, hoàn tác về 19, tải lại rồi hủy một chỗ còn 20. Nhập 3 chỗ cho lớp có sức chứa 2 bị chặn. Dữ liệu còn nguyên sau lần tải lại tiếp theo. Gỡ gói trả HTTP 200. Đã thử tiếng Việt ở 390 px và tiếng Anh ở 320 px, không tràn ngang trang. |
| Tạo giao diện với model | Gửi yêu cầu tiếng Việt từ ô chat tới Gemini qua runtime thật. Lượt đầu chưa xong sau 110 giây. Lượt diễn đạt lại tạo bảng, biểu đồ và nút lưu công cụ sau 86,371 giây. Mở lại đúng hội thoại trên runtime khởi động lại, sửa 11 thành 14 thì số còn lại giảm từ 7 xuống 4. Hoàn tác về 7. |
| Marketplace | [PR #26](https://github.com/digitopvn/clarkcant-marketplace/pull/26) đã gộp vào dev. Tải metadata gói có chỉ dẫn dự án phiên bản 3, lọc theo loại, tìm Sổ chỗ và đọc chi tiết ở 1440, 768, 375 px. Kiểm tra tương thích với nhánh dev được theo dõi ở [#27](https://github.com/digitopvn/clarkcant-marketplace/issues/27). |

## Hồi quy

- #1229, #1232 kiểm tra số lần đọc thư viện, tìm thẻ của ứng dụng và thử lại khi không đọc được danh sách gói.
- #1230, #1234 kiểm tra tỷ giá sau khi đổi nguồn và quyền xuất tiêu đề khi bỏ một thẻ. Node từ chối lựa chọn cũ với HTTP 409. Lựa chọn đúng xuất và nhập lại được.
- Review #1240 phát hiện thêm khoảng thời gian áp dụng nhầm tỷ giá trong lúc đổi bảng. Chromium đã giữ ba lượt xem trước liên tiếp, đổi qua lại giữa hai nguồn có cùng tên cột rồi cho trả kết quả. Các nút quy đổi và bỏ dòng trống của bảng cũ biến mất ngay. Nguồn USD vẫn yêu cầu tỷ giá riêng khi tải xong.
- #1231, #1233 kiểm tra dữ liệu cùng phần mô tả khi đổi kỳ 31, 7, 31, 7 ngày và bảo toàn văn bản gốc của cột dùng chung. Không khôi phục được chuỗi đã bị chuẩn hóa trước bản sửa.
- #1238 kiểm tra tiện ích ghi chú mẫu 0.3.1 lưu và mở lại mà không có cảnh báo quyền ảo.
- ClarkCant có 238 ca kiểm thử tập trung cho sáu lỗi đầu, 22 ca cho ghi chú mẫu và 148 ca Chromium thuộc 23 tệp đều đạt. Lượt Chromium dùng bản web đã build, máy chủ kiểm thử của dự án và một worker. Kết quả này tách riêng khỏi lượt dùng model thật.
- Marketplace có 500 ca đạt và ba phép đọc npm thật đạt khi bật tùy chọn. So với ClarkCant main tại `494082e9`, 23 manifest và 2.269 biến thể cho kết quả khớp.

## Giới hạn

Dữ liệu thử nghiệm tách biệt với hồ sơ người dùng. Chưa xác nhận phát hành công khai, hiệu năng giọng nói hay thiết bị di động vật lý. Thời gian chờ tạo giao diện dài và hiện tượng [lặp tin nhắn](https://github.com/digitopvn/clarkcant/issues/1235#issuecomment-8092013319) cần được đánh giá riêng. Chưa nghiệm thu toàn bộ #789 và #791.
