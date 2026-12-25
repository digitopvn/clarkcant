# Ghi chú thiết kế đã duyệt

Chép từ ghi chú trên bản thiết kế.

## Orb

Orb mới: thân kính tối, bên trong 2 dải quang phổ dùng đúng palette Clark trong design-tokens, thêm điểm sáng và vệt khúc xạ ở đáy kính.

Trạng thái chỉ đổi thứ bao quanh Orb (sóng nghe, vệ tinh làm việc, vòng âm khi nói), nên hình dáng, vỏ kính và viền giữ nguyên như DESIGN.md §1.7.

Nền sáng: thân vẫn tối, chỉ quầng sáng và bóng đổ đổi màu.

Mỗi màn có nút đổi sáng/tối trên thanh tiêu đề khi bấm Play.

## Màn 1

Màn 1 · Nói một câu, nhận kết quả (#800)

Orb ở giữa đang nói, vòng âm theo màu quang phổ. Kết quả bay ra thành 2 thẻ nối về Orb: ảnh chụp đã che dữ liệu riêng, README nháp. Chưa ghi gì vào repo cho tới khi bấm Áp dụng.

Thanh lệnh: mic bật luôn hiện rõ, Dừng tách riêng, ⌘K để gõ. Gợi ý tiếp theo lấy từ việc vừa làm.

## Màn 2

Màn 2 · Review diff bằng giọng nói (#795, #797)

Thẻ diff mở rộng thành tấm lớn, Orb thu xuống thanh lệnh và vẫn là nút mic. “Dòng này” gắn vào dòng 39, bản 7, đúng lúc nói, và hiện ngay trong diff. Clark nhắc lại cách hiểu trước khi sửa.

Việc khác nằm ở cột “Quanh Orb”, tiến độ là số thật từ job.

## Màn 3

Màn 3 · Tạo công cụ mới (#789, #791), chat mở

Mini-app ghép CSV với trang booking: lưu thành công cụ, đổi dữ liệu, hoàn tác. Chat là ngăn nổi bên phải, cùng một công việc: có cả tin nhắn giọng nói lẫn gõ. Đóng chat không dừng việc. Khi chat mở, thanh lệnh nhập vào ô soạn tin.

## Màn 4

Màn 4 · Điều phối agent trên máy (#795, UX-05, UX-15)

Một câu nói giao việc cho 3 agent CLI: claude sửa lỗi, codex viết test, agy review khi cả hai xong. Mỗi agent chạy với toàn quyền trong worktree riêng; vệ tinh quanh Orb mang màu từng agent.

Review cũ được đánh dấu "Đã cũ" khi code đổi. Nói "dừng" khi có nhiều việc thì Clark hỏi lại dừng việc nào; nút Dừng khẩn cấp vẫn luôn ở thanh lệnh. Nút "Chi tiết" trên mỗi thẻ mở màn 4b.

"Có trên máy này" liệt kê agent CLI Clark tìm thấy.

## Màn 4b

Màn 4b · Xem chi tiết một agent

Mở từ nút "Chi tiết" trên thẻ agent. Bên trái: việc được giao kèm câu bạn đã nói, tiến độ từng bước có giờ, file đã đổi và bước tiếp theo. Bên phải: luồng hoạt động trực tiếp, chia 3 tab Hoạt động, Thay đổi, Terminal.

Thanh trên chuyển nhanh giữa các agent; Orb thu nhỏ ở góc vẫn là Clark. Thanh lệnh gắn sẵn chip "Claude Code" để nhắn riêng, bỏ chip là nói với Clark. Rời màn này không dừng agent.

## Màn 5

Màn 5 · Artifact: thư viện và tạo mới (#778, #791)

Artifact là mini-app có sẵn của Clark, mở như mọi mini-app khác, và giữ mọi thứ bạn với Clark làm ra: tài liệu, canvas thiết kế, bảng tính, slide, dashboard, ứng dụng nhỏ. Tạo mới bằng một câu nói hoặc bấm ô loại; việc đang tạo hiện ngay trong lưới với bước thật và nút Huỷ. Mỗi thẻ ghi rõ riêng tư hay đã chia sẻ.

Mỗi loại artifact nên là một extension facet, để người dùng và cộng đồng thêm loại mới mà không cần fork.

## Màn 5a

Màn 5a · Tài liệu (#797)

Mục lục bên trái, bình luận bên phải. “Đoạn này” gắn vào đúng đoạn lúc bạn nói; Clark viết lại và giữ bản cũ gạch ngang cho tới khi bạn bấm Giữ hoặc Hoàn tác. Khi cần bạn quyết định, Clark hỏi ngay trong bình luận. Tài liệu nhúng được bảng tính và canvas khác, và xuất được PDF, Word, Markdown.

## Màn 5b

Màn 5b · Canvas thiết kế (#787)

Công cụ bên trái, thuộc tính bên phải, nhiều trang. Clark vẽ thêm biến thể ngay trên canvas; khung đang vẽ hiện tiến độ theo lớp. Bình luận ghim vào vị trí trên khung. Bảng màu lấy từ design token của Clark. Có trình chiếu và xuất PNG, SVG.

## Màn 5c

Màn 5c · Bảng tính (#318)

Công thức thật, nhiều trang, nguồn dữ liệu ghi rõ. Clark điền cột F từ trang Giá, đánh dấu các ô vừa điền và có Hoàn tác. Biểu đồ đọc thẳng từ cột F nên tự đổi theo bảng. Clark chỉ lên tiếng khi thấy điều đáng chú ý. Bảng này đang được nhúng trong tài liệu ở màn 5a.

## Quyền của agent

Quyết định 21/12 · quyền của agent

Agent runtime cục bộ (claude, codex, agy) luôn khởi động với toàn quyền, mỗi agent trong worktree riêng. Không có giao diện "agent xin quyền" cho từng lệnh.

Khi làm thật cần sửa câu "Preserve native approvals" trong #795 và ghi rõ trong docs rằng quyền do người dùng cấp lúc khởi động, không phải agent tự duyệt (AGENTS.md). Còn mở: hành động phá huỷ có đi qua Jev hay không.

Đã ghi lên #795.
