# M2–M4 · Bản alpha

1. **M2, #795.** Dùng Pi hiện có để thực hiện một thay đổi cục bộ, chạy kiểm thử và soát đúng bản diff. Đối chiếu `apps/runtime/src/work-supervisor.ts` và `packages/contracts/src/runtime-fabric.ts`. #402 phải hoàn thành phần hợp đồng thực thi trước #520, #495 và #780. Không tạo bộ quản lý phiên riêng. Khi HEAD hoặc nội dung thay đổi, kết quả soát cũ chỉ áp dụng cho bản cũ.
2. **M3, #797 và #799.** Mở rộng #785 và #768. Liên kết thao tác chọn rõ ràng với thời điểm nói, không coi rê chuột là chọn. Thử “Thêm mấy ảnh này vào README của Multix.” với đúng bốn ảnh. So sánh chọn, thả, dán và tìm trong nguồn được phép. Không giữ sự kiện tạm sau khi hủy, hết hạn hoặc bị thu hồi.
3. **M4, #800.** Bắt đầu bằng trình duyệt, không đợi máy chủ hay trình điều khiển hệ điều hành. Trong `packs/browser-playwright/src/driver.ts`, ảnh xem trước và biên nhận thao tác hiện chưa phải ảnh được phép lưu. Gắn phép chụp với nguồn, khung nhìn, hệ tọa độ, phiên bản và quyền lưu. Kiểm tra điểm ảnh, kích thước, hàm băm, che dữ liệu nhạy cảm trước khi lưu và xác minh bằng #763. Tách quyền quan sát, nhập, lưu và chia sẻ. #769 không mặc nhiên cấp quyền nào.
4. Thử “Chụp một vài screenshot của Multix website và Multix dashboard để đưa vào README.” từ trạng thái trống. Tự tìm nguồn qua dự án, chờ đúng tài khoản, không thu mật khẩu. “Chụp lại hình thứ hai, bỏ sidebar.” phải giữ nguyên các ảnh khác. Kiểm tra README ở hai chiều rộng, từ chối ghi đè bản đã đổi, thử chạy lại, mất phản hồi, hoàn tác và lặp lại trên sản phẩm khác. Không tự commit hay xuất bản.

Điều kiện cho bước chụp lại trong #800 là [danh sách có thứ tự](https://github.com/digitopvn/clarkcant/pull/833). Đảo thứ tự trước khi mở mic, nói “Chụp lại hình thứ hai, bỏ sidebar.” rồi so sánh nguồn, mã băm, thời hạn và số lần chụp. Thử thay đổi lựa chọn khi đang nói, thu hồi quyền, phát lại và hết hạn. [Lệnh kiểm tra](../../tools/probe-website-retake.mjs) dùng Chromium và kho Git thật. Khi thử bàn giao đăng nhập, cần qua [kiểm tra quyền điều khiển](https://github.com/digitopvn/clarkcant/issues/835) trước khi thử với tài khoản đã được phép dùng.

Sau [#837](https://github.com/digitopvn/clarkcant/pull/837), thử [duyệt ảnh cục bộ](../../docs/browser-computer-use.vi.md) với tài khoản dùng một lần. Kiểm tra nội dung trả về từ tiến trình trình duyệt, bàn giao sai phiên, nhãn sai, phiên hết hạn sau khi chụp, thư mục bị thay trong lúc đăng nhập, hủy, bỏ che và chỉ lưu ảnh đã duyệt. Đối chiếu pixel trong và ngoài vùng che. Sau đó chủ động thêm PNG vào danh sách hai ảnh công khai, kiểm tra ba mã băm trong bản nháp và hoàn tác. Bước riêng này chưa chứng minh tác nhân tự tìm và chụp dashboard từ yêu cầu ban đầu.

### Nối ảnh đã duyệt vào cuộc trò chuyện

Với #800, dùng cấu hình cục bộ do chủ máy chọn lúc khởi động để ràng buộc một thư mục Git với một dịch vụ thử nghiệm trên loopback. Chỉ bắt đầu nếu lời yêu cầu gốc có cả website lẫn dashboard, ảnh công khai đã được xác minh và dự án vẫn khớp. Quyền chụp công khai không cấp quyền cho phần riêng tư. Giữ nguyên giới hạn trang tĩnh và tài khoản thử.

- Dùng kênh giữa hai tiến trình trong `packs/browser-playwright` và cửa sổ duyệt ngoại tuyến trong `tools`. Kiểm tra lại đích trước khi mở, khi chủ máy trả quyền điều khiển và trước khi đưa ảnh vào hội thoại. Không cho tác nhân, tệp trong dự án hay máy khách HTTP chọn URL hoặc bấm duyệt.
- Ràng buộc ảnh có che với máy, tài khoản chủ máy, hội thoại, tác vụ và phiên bản mã gốc. Chỉ chuyển đúng một PNG đã được chủ máy chấp thuận và giữ tạm đến khi hết hạn. Dùng thẻ xem trước của ứng dụng. Người dùng vẫn phải chọn đính kèm và gửi yêu cầu sửa README riêng.
- Kiểm tra sai phiên, thay đổi mã, chính sách từ chối, hủy khi đăng nhập, ngắt kênh, gửi lặp, chiếu lại sau khi khởi động và hết hạn. Thử đăng nhập bằng phiên cục bộ dùng một lần, so khớp điểm ảnh sau che, ảnh đính kèm và bản nháp. Dừng toàn cục phải hủy phần chờ mà không làm mất ảnh công khai. Bỏ tham số khởi động và khởi động lại để ngừng tính năng này.

### Kiểm tra kết quả lập trình đã lưu

Với UX-15 của #795, dùng [giao diện kiểm tra Git](../../docs/open-interfaces.vi.md) để đối chiếu đúng lần chạy và kho mã, không cho máy khách gửi đường dẫn hoặc đọc bản vá qua thao tác này. Đổi riêng nội dung rồi đổi riêng HEAD, kiểm tra cả bàn phím và cảm ứng. Thử sai chủ máy, sai cuộc trò chuyện, đổi quyền, xóa thư mục và hoàn tác. Không thực hiện lại tác vụ. Nếu cần tắt, bỏ nút kiểm tra và giữ nguyên nội dung báo cáo cũ.

Với [#857](https://github.com/digitopvn/clarkcant/issues/857), lần theo bộ hẹn giờ từ `packages/core/src/automation.ts` đến `apps/runtime/src/automation-service.ts` và `task-dispatch.ts`. Chỉ xét tác vụ cục bộ có phạm vi và chủ sở hữu xác định. Kiểm tra lại quyền trước khi chạy sau khi chờ. Thử trên hồ sơ mới với kho dùng một lần và Pi thật, sau đó thử thiếu xác thực, thay đổi quyền, từ chối, khởi động lại và giao lặp. Không đổi cờ sẵn sàng chung, không gọi mô hình lúc khởi động. Khi thiếu điều kiện, giữ tác vụ ở trạng thái chờ có giải thích.

Khi phải dừng, giữ bản nháp và trạng thái từng ảnh. Khôi phục theo ID và hàm băm trước khi ghi tiếp. Tách kiểm chứng máy thật #3 và hai máy #5.
