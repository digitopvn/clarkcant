# Số liệu cho lần sửa tệp bằng Pi

Ngày 17/12/2026, bản thử `9f7ed3aa` trên Windows hiển thị số liệu của đúng một lần Pi sửa tệp trong **Thay đổi trong Git**. Tải lại trang vẫn thấy cùng phép đo. Đây là phần bổ sung cho [#795](https://github.com/digitopvn/clarkcant/issues/795) và [#796](https://github.com/digitopvn/clarkcant/issues/796) trong [#783](https://github.com/digitopvn/clarkcant/issues/783), dựa trên [#898](https://github.com/digitopvn/clarkcant/pull/898).

## Thử trong năm phút

1. Chạy `corepack pnpm dev:desktop --data-dir ./.data` với mic, mô hình nhận dạng và mô hình cho Pi đã cấu hình. Dùng một dự án Git thử nghiệm được cấp quyền như trong [hướng dẫn chọn tệp](selected-pi-edit.md). Giữ `main` đang mở. Nhánh `dev` cần có hàm `getUserID` đọc `profile.user_id` cùng một tên gần giống.
2. Chọn dự án trong phần tra tên mã. Nói “Sửa get user ID trên nhánh dev”. Chọn đúng dòng `getUserID` rồi đóng phiên tra tên.
3. Mở mic thường, nói “Ask Pi to edit the selected file to return null if the profile is missing.” Chờ báo cáo và xem số liệu mà mô hình cung cấp trên thẻ Git.
4. Mở bản sao được giữ, đối chiếu thay đổi và tải lại hội thoại. Kiểm tra số liệu không bị nhân đôi. Sửa tiếp bản sao rồi đối chiếu lại để thấy kết quả cũ không còn khớp. Thư mục gốc và hai nhánh ban đầu phải giữ nguyên.

## Kết quả trên Chromium

Dùng giọng tổng hợp Windows An và David qua Gemini `gemini-3.5-transcribe-live`. Lần đầu máy nghe “chi nhánh dev”. Clark yêu cầu nói lại, không tạo tác vụ. Lần sau chọn dòng thứ hai bằng chạm và giao việc bằng tiếng Anh. Pi sửa đúng `src/profile.ts`. Hàm đã sửa trả về `null` khi thiếu đối số hoặc nhận `null`, giữ nguyên mã số 0 và 42. Cả bốn kiểm tra đều đạt.

| Phép đo | Kết quả một lần thành công |
| --- | ---: |
| Từ mẫu âm thanh tiếng Việt đầu tiên đến bản chép cuối | 4.170 ms |
| Từ bản chép đến câu hỏi chọn tên | 680 ms |
| Từ bản chép tiếng Anh đến khi thấy tác vụ | 1.959 ms |
| Từ bản chép tiếng Anh đến khi hoàn tất | 8.982 ms |
| Số lần chạy Pi | 1 |
| Token đầu vào / đầu ra | 1.622 / 158 |
| Token đọc / ghi bộ nhớ đệm | 2.432 / 0 |
| Tổng số token | 4.212 |
| Ước tính riêng cho mô hình của Pi | 0,000690792 USD |

Con số trên chưa tính dịch vụ giọng nói hoặc lần thử thất bại. Chưa có hóa đơn đối soát, chi phí trung bình theo tác vụ, phân vị p95 hay kết quả với nhóm người nói thật. Không dùng kết quả của một tác vụ khác làm mốc so sánh tốc độ. Bước tiếp theo là đo lại cùng kịch bản trên bản tích hợp và thu số liệu có sự đồng ý của người tham gia.
