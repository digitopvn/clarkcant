# Kiểm chứng Multix ngày 20/12/2026

Đã kiểm tra ảnh từ [website](https://multix.zuey.me/) và dashboard tự lưu trữ của [Multix](https://github.com/mrgoonie/multix-cli/tree/763ce135b4ce97ac034f4b1a3ad9a28188db0b7a) trong cùng README. Hai ảnh giữ đúng thứ tự và nội dung khi tải lại. Hoàn tác trả về đúng từng byte. Các lượt dưới đây tách riêng để thấy bước nào còn cần chủ tài khoản. [UX-20](https://github.com/digitopvn/clarkcant/issues/800) vẫn mở.

## Thử trong năm phút trên máy đã cài đặt

Dùng Node 24, bản sao Git sạch tên Multix trong vùng làm việc đã lập chỉ mục, GitHub CLI đã đăng nhập và Chromium của Playwright. Để thử trang riêng tư, dùng tài khoản thử trên dịch vụ cục bộ và cấu hình [duyệt dashboard](../../../docs/browser-computer-use.vi.md) ngoài kho. Từ thư mục Clark chạy `corepack pnpm dev:desktop --dashboard-review <đường-dẫn-tuyệt-đối-đến-tệp-JSON>` trong terminal tương tác. Bỏ tùy chọn đó nếu chỉ thử ảnh công khai. Dùng phím nhập nếu không muốn gửi âm thanh đến dịch vụ nhận dạng.

1. Nói “Chụp một vài screenshot của Multix website và Multix dashboard để đưa vào README.” Chờ Clark tìm ảnh. Nếu tên dự án bị nghe sai, thử “Chụp vài ảnh trang web và bảng điều khiển của dự án Multix.” hoặc gõ câu gốc. Kiểm tra đúng kho và nhánh. Ảnh trang hướng dẫn công khai không thay thế ảnh dashboard.
2. Chỉ khi muốn chụp trang riêng, xác nhận đúng phạm vi trong terminal. Gõ `CHỤP` hoặc `CAPTURE` theo ngôn ngữ hiển thị. Nhập tên tài khoản cần đối chiếu. Chỉ đăng nhập trong cửa sổ trình duyệt, rồi gõ `XONG` hoặc `READY` trong terminal. Không gửi mật khẩu cho Clark.
3. Có thể bỏ bản xem trước rồi nói “Thử lại ảnh dashboard, bỏ sidebar.” khi hai ảnh công khai ban đầu còn mở. Chỉ có một lượt thử lại trước khi chia sẻ. Kiểm tra vùng cắt, tự chọn vùng nếu chưa có gợi ý, che thêm ít nhất một vùng và kiểm tra toàn ảnh trước khi chia sẻ. Ảnh riêng đã chia sẻ cần một yêu cầu mới nếu muốn thay thế.
4. Với hai ảnh công khai đang mở và bản nháp trống, mở thêm ảnh riêng đã duyệt rồi dùng nút ghép ảnh công khai đầu tiên và dashboard thứ hai. Kiểm tra tệp trước khi gửi. Nói “Thêm mấy ảnh này vào README của Multix.” Đọc phần thay đổi và xem ảnh ở hai chiều rộng. Chọn hoàn tác và kiểm tra tệp gốc.
5. Để kiểm tra chụp lại theo số, mở cặp **công khai** và nói “Chụp lại hình thứ hai, bỏ sidebar.” Kiểm tra hình đầu giữ nguyên. Số thứ tự áp dụng cho cặp đang hiện. Bước này không thay ảnh riêng.

## Bằng chứng từng lượt

- Trên `b1719f19`, Chromium 153 chụp trang chủ 1280 × 694 và trang hướng dẫn 680 × 456 trong 20,588 giây. Đã đổi chỗ, bỏ ảnh, tải lại và khôi phục. Lệnh “Retake the second screenshot without the sidebar.” thay ảnh trang chủ ở vị trí thứ hai bằng vùng 609 × 578 trong 9,467 giây. Ảnh hướng dẫn giữ nguyên. Soạn README mất 14,351 giây, hoàn tác 16,498 giây. Từ yêu cầu đầu đến xác minh cuối là 78,116 giây.
- Với [#1036](https://github.com/digitopvn/clarkcant/pull/1036), trình duyệt riêng đăng nhập thật vào bản tự lưu trữ Multix 1.36.0 trên loopback. Dùng tài khoản thử mới và tắt việc nền. Trước đó Clark từ chối vì các trường mật khẩu ẩn trong mục cài đặt đã đóng. Bản thử đối chiếu tài khoản, che ba vị trí có tên tài khoản, giữ che sau hoàn tác và yêu cầu thêm vùng che trước khi chia sẻ. Trình kiểm thử cục bộ đóng vai người thao tác. Vùng chính dài 4.472 px nên không có đề xuất cắt toàn vùng. Đã chọn vùng 1016 × 404 theo bố cục thật, kiểm tra ảnh và bỏ thanh bên. Ảnh PNG được duyệt dài 39.675 byte, SHA-256 bắt đầu bằng `9b225407b964`. Chưa kiểm chứng đăng nhập dịch vụ lưu trữ bên ngoài.
- Trên `7149a8c4`, đã dùng hộp chọn tệp của Clark để ghép bản PNG đã duyệt với ảnh trang chủ mới. Lượt này không dùng nút ghép trực tiếp trong bản xem trước. Đã so thứ tự, mã băm tệp và điểm ảnh sau tải lại ở 1280 và 390 px. Chữ dashboard nhỏ ở 390 px. Ảnh minh họa cũ của dự án vẫn còn. Chụp công khai mất 20,310 giây, ghi bản nháp 18,973 giây và hoàn tác 18,216 giây. Tổng 75,550 giây, tính cả chuẩn bị là 80,155 giây. Sau hoàn tác, hai tệp mới đều biến mất, SHA-256 README gốc bắt đầu bằng `f249696f` và bản sao sạch. Hai lượt sửa dùng máy thử tách biệt, tắt Jev và cho phép ghi cục bộ. Chưa đánh giá việc hỏi quyền trên cấu hình mặc định.
- Trên cùng bản, [thử bằng giọng tổng hợp](live-model-comparison.md) qua Gemini Live 1, micro thử của Chromium và gateway thật. Mỗi lượt hoàn chỉnh chỉ tạo một tác vụ, đúng dự án, đúng nguồn, lấy hai PNG khác nhau, giữ nguyên sau tải lại và chờ quyền riêng cho dashboard. Lượt nói không ghi README. Không tự nhập tài khoản hay chia sẻ ảnh riêng.

## Kiểm tra sau khi gộp

Trên `4be621d0`, lặp lại quy trình đăng nhập tài khoản cục bộ, cắt và che ảnh mất 7,372 giây. Cả ba vùng vẫn bị che và PNG đầu ra có cùng mã băm với lần đầu. Lượt ghép bằng hộp chọn tệp, xem ở hai chiều rộng và khôi phục mất 61,619 giây. Chụp công khai mất 20,371 giây, tạo bản nháp 13,903 giây, hoàn tác 13,437 giây. Đây là hai lượt đo đơn lẻ với thời gian mạng khác nhau.

Trên Electron Windows, nhập nguyên câu tiếng Việt ở bước 1 trong hồ sơ mới đã mở được hai ảnh công khai đúng kích thước và hiện yêu cầu duyệt ở terminal. Phím tắt Vite đã nhận dòng nhập dành cho Clark khiến bước từ chối chờ quá 48 giây. Lặp lại với [bản sửa terminal](https://github.com/digitopvn/clarkcant/pull/1041) trên cùng bộ chạy thử, nhấn Enter trả về thông báo chưa chia sẻ trong hội thoại. Không cấp quyền chụp hay gửi ảnh riêng trong lượt thử này.

## Thử trên dự án khác

VitePress `9ef5c7c7` và Pinia `f2077c78` có ảnh công khai hợp lệ nhưng bị từ chối trước khi tạo bản nháp do HTML trang trí chưa được hỗ trợ. Thử lại trên `4be621d0` với [thay đổi nhận diện khối trang trí](https://github.com/digitopvn/clarkcant/issues/1039) giữ nguyên ảnh có cùng mã băm. VitePress dùng ảnh 1280 × 472, Pinia dùng ảnh 1280 × 436. Mỗi dự án chỉ có một ảnh phù hợp. Đã kiểm tra tệp tải lên, mã băm và điểm ảnh sau tải lại ở 390 và 1280 px. Mỗi lần chỉ chèn 76 byte. Sau hoàn tác, README khớp lại từng byte và hai kho thử đều sạch. Tổng thời gian từ yêu cầu đến xác minh cuối lần lượt là 52,291 và 48,697 giây.

Windi CSS và esbuild chưa lấy được ảnh hợp lệ, không đính kèm hay sửa README. Không tính hai lượt đó là đã đạt. Không gửi thay đổi đến bất kỳ kho dự án nguồn nào.

## Phần chưa nghiệm thu

Cần chạy liền mạch với người nói thật trên bản tích hợp, xác minh chuyển ảnh riêng ngay trong ứng dụng, thu hồi quyền và khôi phục khi gián đoạn. Nguồn riêng vẫn cần cấu hình nội bộ đáng tin cậy. Chưa xác nhận tự phát hiện dashboard được cấp quyền chỉ từ tên, nhiều màn hình và mức thu phóng, hay chuyển việc sang máy khác. Không coi các bước độc lập là một lượt nói duy nhất hoàn thành toàn bộ công việc. Giữ [#796](https://github.com/digitopvn/clarkcant/issues/796) và [#800](https://github.com/digitopvn/clarkcant/issues/800) mở.
