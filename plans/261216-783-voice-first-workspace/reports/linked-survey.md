# Thử bản đồ liên kết chi phí ngày 17/12/2026

Một lượt nhập tiếng Việt qua Chromium trên Windows đã tạo được bản đồ ngoại tuyến có hai điểm và hai danh sách
trong cùng một câu trả lời. Đây là một phần của [UX-07 và #789](https://github.com/digitopvn/clarkcant/issues/789).
Chưa có ảnh gắn với địa điểm, bảng sửa chi phí, đổi cách xếp hạng bằng lời hay kiểm định người dùng.

## Cách thử

Chạy `corepack pnpm dev:desktop --data-dir ./.data` với mô hình đã cấu hình. Dùng dữ liệu giả định trong câu sau.

> Hãy tạo một công cụ khảo sát tương tác duy nhất ngay trong câu trả lời, gồm bản đồ ngoại tuyến và danh sách chi phí liên kết với nhau. Chọn địa điểm trên bản đồ để lọc các chi phí tương ứng. Bỏ chọn để xem lại tất cả. Hà Nội [105.8542, 21.0285] có Vé tàu 350.000 ₫. Đà Nẵng [108.2022, 16.0544] có Thuê xe 250.000 ₫. In tài liệu 70.000 ₫ chưa có tọa độ, hiển thị trong một danh sách riêng luôn nhìn thấy. Đừng tự đặt thêm điểm hoặc số liệu. Chỉ dùng các thành phần có sẵn, không mở trang web hoặc tạo tệp.

1. Chọn Hà Nội trong câu trả lời. Danh sách chi phí chỉ còn vé tàu. Khoản in tài liệu vẫn ở nhóm riêng.
2. Mở bản hiện tại. Chọn Đà Nẵng. Kiểm tra tiền thuê xe và chi phí in tài liệu.
3. Tải lại. Điểm được chọn và danh sách phải khớp. Khi có quyền điều khiển, đặt tiêu điểm trên bản đồ và nhấn
   Escape để hiện cả hai chi phí có địa điểm. Đối chiếu với bản trong lịch sử.

## Quan sát

- DeepSeek Flash qua Pi mất 27.522 ms từ ngay trước khi điền câu hỏi đến khi trình duyệt xác nhận hai điểm và
  ba khoản chi. Đây là một lượt gõ chữ. Không dùng số này để ước tính p95 giọng nói.
- Hồ sơ thử độc lập chỉ cho phép `show_view`. Nó đã chặn hai đề xuất `search_files` trước khi thực thi.
  Không có tác vụ hoặc lệnh nào được ghi. Cần kiểm tra riêng phạm vi công cụ ở cấu hình thông thường theo
  [#779](https://github.com/digitopvn/clarkcant/issues/779).
- [Tham số do mô hình sinh](linked-survey.json) chỉ gồm tên giao diện và dữ liệu gửi đến `show_view`.
  Mô hình dùng `map-field` để chuyển mã địa điểm thành nhãn trước khi lọc. Lần đầu tải lại vẫn thấy đúng hai
  khoản nhưng không có điểm nào được đánh dấu. Phát lại cùng giao diện đã lưu trên `b694aeb3` khôi phục chính
  xác một điểm Đà Nẵng, tiền thuê xe và khoản in. Không gọi lại mô hình.
- Nhật ký cục bộ gồm `map-provider1.log`, `map-reopen1.log` và `map-reopen4.log`. Hai lượt thử ở giữa vướng
  giao diện đã mở và thời hạn giữ quyền điều khiển của trang trước. Ảnh sau khi tải lại là `restored-survey.png`,
  SHA-256 `fb4749d3c063e0b3b06293b1c78078612ef274746eb4b971400746176fbdd520`.

Có thể kiểm tra thao tác chạm và bàn phím riêng bằng
`corepack pnpm exec playwright test apps/web/e2e/composition-graph.spec.ts --workers=1`.
Bộ kiểm thử tự động dùng bố cục xác định trước để lặp lại thao tác khi mạng chậm. Cấu hình này khác với
bố cục mô hình trả về ở trên.
