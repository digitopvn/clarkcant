# M5–M14 · Mở rộng và phát hành

Sau khi có định danh và quyền của #785, thực hiện từng dòng độc lập trong [ma trận](verification.md). Mỗi dòng cần chạy được qua giọng nói hoặc phương án không dùng giọng nói và có bằng chứng riêng.

- M5, M6 và M9 dùng lại Orb, trình hiển thị widget, điều phối tiêu điểm và cơ chế thuê. Chỉ mở rộng `packages/conversation-client` và `packages/contracts` khi thử nghiệm yêu cầu. #674 đo phần mềm dựng hình. #521 và #522 tìm khả năng và xin quyền đúng phạm vi. Không tự cài gói. Cho phép thử biên tập theo ý định trước khi có toàn bộ canvas.
- M6, UX-07 (#789) nối ảnh đã nhập với bản đồ và bảng chi phí bằng cùng một lựa chọn. Chỉ dùng mô tả khớp duy nhất theo thứ tự nêu rõ. Kiểm tra chỉ số ảnh ở máy chủ trước khi đổi trạng thái. Thử chọn hai chiều, tải lại, ảnh thiếu, ánh xạ mơ hồ và bàn phím trong Chromium. Nếu không thể xác định ảnh, bỏ đánh dấu thay vì đoán. Có thể gỡ riêng liên kết mới mà vẫn giữ nguyên ảnh gốc và các bố cục cũ.
- M7 giữ ảnh gốc bất biến, phân nhánh kết quả đến muộn. #568 và #763 kiểm tra phương tiện. M8 dùng #507, #767, #775, #776, #779 và #780 để quản lý quyền và khôi phục. #527 đo chi phí. #771 là bộ kết nối tùy chọn.
- M10 sau M6 xuất công thức riêng tư, thử nhập với dữ liệu và quyền mới. Không đóng gói bí mật hay mã thực thi tùy ý.
- M11 dùng gateway của `apps/runtime`, `apps/web`, #777 và #781. M12 dùng NodeLink và #209, #5. M13 dùng cùng cảnh trên thiết bị thật. #526 và #199 chuyển kết quả một lần, không tự bật mic hoặc loa.
- M14 rà lại phục hồi, tương thích chat, bảo mật, #508, #510, #562 và #782. Chạy kiểm thử đầy đủ trên cây tích hợp. Khi lỗi, tắt riêng khả năng liên quan, giữ bản nháp, không di chuyển dữ liệu hoặc chạy lại tác vụ chưa đối soát.

## Kiến trúc chung cho M6, M7 và M10

Cả ba mốc dùng chung [Widgets, Mini-app và Marketplace](../../docs/widgets-and-extensions.md). Giữ một môi trường thực thi và một hệ thống đóng gói. Chỉ bắt đầu sớm phần cần cho Alpha.

- M6 (#789) ghép widget đã được duyệt bằng [surface-composition](../../packages/contracts/src/surface-composition.ts), [composition-graph](../../packages/contracts/src/composition-graph.ts) và [Widget SDK](../../docs/widget-development.md). Kiểm tra thay đổi từng phần và đồng bộ lựa chọn mà không tự cấp quyền.
- M7 (#793) đặt điều khiển chỉnh ảnh trong Mini-app. Host kiểm tra quyền, vùng ảnh, phiên bản nguồn, chi phí và khả năng hoàn tác trước khi gọi công cụ xử lý ảnh.
- M10 (#791) lưu và mở lại bằng recipe có phiên bản tương thích với gói hiện có. Thử phối lại với nguồn dữ liệu mới. Mặc định riêng tư, tách dữ liệu, bí mật, quyền và liên kết đang hoạt động khỏi recipe. Khả năng tương thích với Marketplace không cho phép tự xuất bản.

## M7 · Chỉnh ảnh trong hội thoại

[#793](https://github.com/digitopvn/clarkcant/issues/793) bắt đầu từ ảnh PNG đính kèm. Thử chỉnh vùng, so sánh, hoàn tác và xuất bản sao ngay trong hội thoại. Kiểm tra từng điểm ảnh khi xuất, mã băm ảnh gốc và hai tệp cùng tên trong khi Clark đang trả lời. Tiếp theo, dùng cùng phiên bản nguồn khi nhận lệnh nói, tách quyền gửi ảnh cho nhà cung cấp và phân nhánh kết quả đến muộn. Khi xuất, bản desktop chỉ được tạo tên tệp mới. Trình duyệt quản lý đích tải xuống.

## Điều kiện phát hành

Quyết định phát hành đòi hỏi số liệu theo nhóm người dùng, khả năng tái sử dụng công cụ chưa từng thấy và không có tác động trái phép. Không tự triển khai production.
