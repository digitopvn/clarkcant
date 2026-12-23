# Hủy một trong hai việc đang chạy

Ngày 18/12/2026, hai lượt thử trên Windows với Chromium, Gemini và hai tác nhân Pi dùng DeepSeek Flash đều dừng đúng việc được chọn. Việc còn lại chạy đến khi hoàn tất. Trước đó, [#929](https://github.com/digitopvn/clarkcant/issues/929) ghi nhận cả hai tiến trình Git bị dừng sau một câu chưa rõ đích trên `ef751c39`.

## Thử trong năm phút

1. Dùng hồ sơ thử riêng đã cấu hình Pi, mô hình và giọng nói. Chạy `corepack pnpm dev:desktop`. Mở một cuộc trò chuyện mới.
2. Gửi riêng `/background Soạn 40 tình huống kiểm tra liên kết trong README` và `/background Lập 40 tình huống kiểm tra hội thoại song ngữ`. Kiểm tra cả hai việc còn chạy.
3. Nói “Hãy hủy tác vụ đang chạy đó đi.” Khi Clark đọc câu hỏi chọn việc, nói “Dừng”. Kiểm tra giọng đọc ngắt, danh sách vẫn mở và cả hai việc vẫn chạy.
4. Kiểm tra thứ tự rồi nói “Số hai” nếu muốn hủy việc thứ hai. Đóng mic và xem hộp thư. Mỗi việc phải có đúng một thông báo kết thúc. Nếu một việc đã xong trước khi chọn, kiểm tra lại danh sách.
5. Ở lượt khác, nói “Cancel that job, please.” rồi đọc “Name” kèm đúng tên đang hiện, chẳng hạn “Name, private report.” Nếu bản chép lời sai tên hoặc sai chữ hoa, chọn theo số trong danh sách hiện tại.

## Hai lượt dùng giọng tổng hợp

| Bản tích hợp | Kết quả quan sát | Chi phí ước tính riêng cho Atlas |
| --- | --- | ---: |
| [#932](https://github.com/digitopvn/clarkcant/issues/929#issuecomment-7821243023) · `f22f464b` | Với giọng An, Clark hỏi lại sau 12,1 ms. Trình duyệt gọi ngắt phát 204,9 ms sau khi nhận âm thanh “Dừng”. Sau “Số hai”, Clark báo đã yêu cầu dừng sau 7,6 ms. Chỉ Ocean nhận tín hiệu hủy. Atlas hoàn tất sau khi đóng mic với 4.478 token đầu ra. | 0,005467704 USD |
| [#935](https://github.com/digitopvn/clarkcant/issues/934#issuecomment-7821804486) · `1e3ca818` | Với giọng David, Clark hỏi lại sau 11,1 ms. Sau “Name, private report.”, Clark báo đã yêu cầu dừng sau 6,5 ms. Chỉ `private report` dừng. Atlas hoàn tất với 6.097 token đầu ra. | 0,007411104 USD |

Thời gian đến câu hỏi và phản hồi tính từ bản chép lời cuối. Chưa đo tại loa hay tính p95. Chi phí theo SDK chưa gồm dịch vụ giọng nói và tác vụ bị hủy. Có lượt nhận sai câu ngắn hoặc tên và không hủy việc nào. Trong lần đầu thử chọn theo tên trên bản tích hợp, Atlas đã xong trước khi chọn. Lần thử lại tăng từ 50 lên 65 trường hợp cho mỗi việc.

Trên [#933](https://github.com/digitopvn/clarkcant/issues/931#issuecomment-7821570989) tại `72286513`, SDK Pi thật dùng máy chủ thử cục bộ trong tám lượt Việt và Anh. Lỗi xảy ra ngay hoặc giữa câu trả lời đều cho trạng thái `failed` và một thông báo lỗi. Chạy lại thành công tạo kết quả riêng. Chưa đo độ tin cậy của dịch vụ bên ngoài.

## Tra cứu dự án trên bản tích hợp

Trên [#936](https://github.com/digitopvn/clarkcant/pull/936) tại `0cbb495c`, Chromium dùng các bản sao tạm của kho Multix công khai, không có mô hình hội thoại. Gõ “Find the Tools-for-Teams project.” mất 518 ms. Sau khi tải lại, “Locate the North-East-Regional-Analytics-SDK-v2 project.” mất 479 ms. Cả hai tên đều khớp. Clark từ chối tìm `Files-for-Review` ngoài thư mục được phép. Hội thoại có sáu tin nhắn và không tạo tác vụ.

Trên Windows, 609 kiểm thử tập trung và 15 kiểm tra bất biến đạt. Bản dựng thành công, còn cảnh báo kích thước gói. [Hướng dẫn #225](https://github.com/digitopvn/clarkcant-web/pull/225) đã vào `dev` tại `dbcf7037`. Hai trang staging [tiếng Việt](https://staging.clarkcant.cc/vi/docs/#lookup-project-spelling) và [tiếng Anh](https://staging.clarkcant.cc/docs/#lookup-project-spelling) trả HTTP 200 và có đúng mục hướng dẫn.

[Lượt chạy lại `verify:full`](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7821262029) trên `1c529fc1` có 10.078 ca đơn vị, 79 tích hợp và 618 Chromium đạt với bốn tiến trình. Bỏ qua 40 ca đơn vị và sáu ca trình duyệt, còn một ca chưa triển khai. Lượt sáu tiến trình trước đó gặp một lỗi điều hướng chưa rõ nguyên nhân. Chạy riêng đạt 20/20. Kết quả này có trước bản sửa #929. Chưa xác nhận `verify:full` trên `0cbb495c`.

## Việc còn lại

- Với UX-05, hai tác nhân chỉ soạn văn bản và không có quyền dùng công cụ hay thư mục. Thử tiếp với người nói thật, tác nhân lập trình và thao tác dừng khẩn cấp theo [ma trận nghiệm thu](../verification.md).
- [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành. Kiểm tra quyền ở lượt tiếp theo, trong shell, terminal và tác vụ được giao trên dữ liệu công khai cô lập.
- Với [#800](https://github.com/digitopvn/clarkcant/issues/800), còn thiếu phiên đăng nhập và ảnh dashboard do chủ tài khoản duyệt sau khi che vùng riêng tư. Chưa có kịch bản nào đủ bằng chứng phát hành.
