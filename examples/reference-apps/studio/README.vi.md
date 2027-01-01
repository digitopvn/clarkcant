# Canvas thiết kế và slide

[English](README.md) | Tiếng Việt

Một package ClarkCant gồm hai trình soạn. Cả hai giữ phiên bản dưới dạng tệp trên chính node của bạn, chạy không cần
mạng và không xin quyền nào. Cả hai hiện theo
ngôn ngữ của ứng dụng, tiếng Việt hoặc tiếng Anh, và đổi theo ngay.

- **Canvas thiết kế.** Các trang gồm những khung (màn hình điện thoại, logo, poster) làm từ hình chữ nhật, hình elip,
  chữ và nút, biến thể của một khung, bình luận ghim, bảng thuộc tính, trình chiếu, và xuất một khung hay một trang ra
  PNG hoặc SVG. Tệp SVG ghi tên phông chữ chứ không mang theo phông.
- **Slide.** Một bài trình bày với bố cục tiêu đề, gạch đầu dòng và trích dẫn, ghi chú người nói, giao diện tối hoặc
  sáng, trình chiếu, và xuất PDF, PNG, Markdown.

Nhờ Clark thiết kế canvas hoặc làm slide về một chủ đề, hoặc tự sửa bằng bàn phím, chuột hay cảm ứng.

Package đi kèm ClarkCant: node tự cài nó ngay lần khởi động đầu tiên.

Cách nó được dựng: [phát triển widget §24.5](../../../docs/widget-development.vi.md#245-studio).

```sh
clark widget test examples/reference-apps/studio
```
