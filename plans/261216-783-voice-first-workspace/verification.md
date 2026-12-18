# Ma trận nghiệm thu

Mỗi dòng dưới đây còn chờ bằng chứng đầu cuối theo [#796](https://github.com/digitopvn/clarkcant/issues/796). Áp dụng quy tắc #784 cho mọi dòng. Đối chiếu chat với không gian làm việc trên cùng tác vụ. Chạy trên máy cá nhân, trình duyệt nối máy chủ và cặp máy độc lập khi phù hợp.

[Bảy phép đo giọng nói trên Chromium](reports/voice-timing.md) tách độ trễ nhận dạng, trả lời và âm thanh. Chưa có kết quả p95 từ người thật. Ở UX-03, [hai đoạn tiếng Việt xen tiếng Anh](https://github.com/digitopvn/clarkcant/issues/788#issuecomment-7805391431) cho thấy dịch vụ có thể tự viết liền tên và nhận sai từ sửa ý. [#893](https://github.com/digitopvn/clarkcant/pull/893) kiểm tra lựa chọn trên nhánh `dev` trong kho thử có hai nhánh Git qua thẻ và lời nói với bản chép lời có sẵn. [Lần thử song ngữ](reports/selected-pi-edit.md) đã giao đúng một tác vụ cho Pi trên bản sao của nhánh đã chọn. Đổi nội dung sau đó làm kết quả đối chiếu cũ mất hiệu lực. [Phép đo lại](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7811229267) xác nhận số liệu của một lần chạy Pi vẫn hiển thị sau khi tải lại trang. UX-03 và UX-15 vẫn cần thử với người thật, nhiều tác vụ và tình huống sửa lệnh.

[Bàn giao](reports/continuity.md) ghi các phép thử từng phần. [#868](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7807236153) còn mở sau khi lọc gợi ý dự án theo quyền lúc bắt đầu phiên và giới hạn tìm kiếm trong lúc lệnh hoặc terminal tra thư mục. UX-07 khôi phục được [điểm và khoản chi](reports/linked-survey.md) và đã thử ảnh, biểu đồ, bảng trên nhánh riêng. [Phép thử ngày 18/12](reports/voice-photos.md) tách kết quả UX-03, UX-07, UX-10 và UX-20 theo bản mã. UX-07 còn thiếu bảng sửa được. UX-10 còn thiếu kết quả đến muộn và phục hồi khi chưa rõ trạng thái tính phí. Với UX-20, [thay đổi thứ tự và hoàn tác bằng lời](reports/spoken-screenshot-edits.md) đã hoạt động trên ảnh công khai. Đã kiểm tra [bốn tệp và bản so sánh sau khi tải lại](reports/direct-readme-drafts.md). [Số đo ba lần tạo bản nháp](reports/shot-measurements.md) tách thời gian đã đo khỏi chi phí Pi ước tính. Tuy nhiên, [hai lần từ chối tại terminal](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7801387014) chưa kiểm chứng việc chụp và duyệt ảnh sau đăng nhập.

[Đo ngắt tiếng và kiểm tra ảnh](reports/public-capture-and-voice.md) bổ sung bằng chứng cho UX-05 và UX-20. Hai lệnh Git thật vẫn trả lời sau khi ngắt tiếng. Hai ảnh công khai đã được hiển thị đúng thứ tự trong README ở hai kích thước, rồi hoàn tác sau khi tải lại. UX-20 còn thiếu ảnh dashboard do chủ tài khoản duyệt.

UX-05 từng [dừng nhầm cả hai tiến trình](https://github.com/digitopvn/clarkcant/issues/929). Sau bản sửa, [hai tác nhân Pi cùng soạn văn bản](reports/two-workers.md) vẫn chạy khi ngắt tiếng. Chọn theo số hoặc tên chỉ hủy việc đã chọn. Đã kiểm tra [dừng khẩn cấp, trả lời muộn và ba lệnh chụp ảnh](reports/voice-capture-and-stop.md). UX-05 còn thiếu người nói thật và tác nhân lập trình. UX-20 đã đi đến hoàn tác bằng ba lần mở mic với ảnh công khai. [Thử thêm với Vitest](reports/speech-and-review.md) đã lấy được trang hướng dẫn dự phòng. Cần thử tiếp với dashboard đã được duyệt và hội thoại liên tục.

[Kiểm tra câu nói và đích thao tác](reports/speech-and-review.md) ghi kết quả từ chối câu chưa chốt và câu quá dài, kiểm tra lại bản nháp ở UX-15 và 243 lượt đo phản hồi ở UX-17 và UX-18. Cả sáu nhóm thao tác cục bộ có p95 dưới 150 ms. Chưa xác minh độ chính xác khi người thật chọn.

[Các phép thử đến #979](reports/voice-widget-targets.md) cho thấy ở UX-04, đổi bảng giữa câu không chuyển lệnh sang bảng mới. Đã kiểm tra riêng lệnh đến muộn, thẻ duyệt và thao tác chạy ngay khi vùng chọn đổi. Còn thiếu [lệnh đã rút lại hoặc sửa giữa câu](https://github.com/digitopvn/clarkcant/issues/978), cử chỉ khi bố cục thay đổi và đồng bộ giữa thiết bị. Ở UX-03, lời nhắc hiện đúng tên tệp. [Cách nghe “chi nhánh dev”](https://github.com/digitopvn/clarkcant/issues/980) từng khiến người dùng phải thử lại. Ở UX-20, tải lại cùng thẻ giữ được thứ tự ảnh công khai và lịch sử hoàn tác trong thời hạn xem. Cần kiểm tra [che nhãn tài khoản](https://github.com/digitopvn/clarkcant/issues/981) trước khi bàn giao ảnh dashboard.

Ở UX-15, [xem bản vá tại máy](https://github.com/digitopvn/clarkcant/issues/969#issuecomment-7830544374) và [yêu cầu Pi rà soát](https://github.com/digitopvn/clarkcant/issues/976#issuecomment-7831455553) đã qua trên hai bản gộp tương ứng. Phiên Pi riêng không có công cụ. Sau khi sửa tiếp và commit, nhận xét A đã cũ và nhận xét mới khớp B. Pi đối chiếu từng bản với commit gốc. [#795](https://github.com/digitopvn/clarkcant/issues/795#issuecomment-7831467143) còn mở cho so sánh trực tiếp A với B, phối hợp Claude Code với Codex và điều khiển phiên. Chưa xác nhận hồi quy đầy đủ trên Windows ở `8a9b962d`.

| Ca | Mốc | Chủ trì | Kết quả phải quan sát |
| --- | --- | --- | --- |
| UX-01 | M5 | #786 | Từ chối mic, thả ảnh, giữ bản nháp qua đăng nhập |
| UX-02 | M5 | #786 | Tắt loa tại máy, vẫn đọc phụ đề, không tự bật lại mic |
| UX-03 | M1 | #788 | Phân biệt getUserId và getUserID, chỉ giao một việc trên dev |
| UX-04 | M1 | #788 | Bố cục đổi giữa câu không làm đổi mục tiêu |
| UX-05 | M2, M8 | #795 | Ngắt tiếng, hỏi rõ việc cần hủy, xác minh tiến trình còn lại |
| UX-06 | M9 | #787 | Mở lại 30 khung đúng tiêu điểm, ghim và bản nháp |
| UX-07 | M6 | #789 | Liên kết ảnh, vị trí và chi phí, tách ảnh thiếu tọa độ |
| UX-08 | M6 | #789 | Đổi thời lượng, tính chi phí và đánh dấu lệch âm thanh |
| UX-09 | M10 | #791 | Đổi cột, đơn vị và dữ liệu với quyền mới |
| UX-10 | M7 | #793 | Hoàn tác đúng chỉnh sửa, tách kết quả đến muộn |
| UX-11 | M0, M12 | #785 | Giữ hai bản khi xung đột, không phát lại hiệu ứng |
| UX-12 | M11 | #790 | Phân biệt xem cục bộ, tải lên và xử lý từ xa |
| UX-13 | M12 | #792 | Mất máy GPU sau khi gửi, chỉ một lần tính phí |
| UX-14 | M13 | #794 | Xem trên điện thoại, chú thích trên máy tính bảng, không giành âm thanh |
| UX-15 | M2, M8 | #795 | Xác minh bản soát theo hàm băm, báo cũ khi nội dung đổi |
| UX-16 | M9 | #787 | Tạo, sửa, phục hồi bằng bàn phím và trình đọc màn hình |
| UX-17 | M3 | #786, #799, #795 | Đúng bốn ảnh, giữ nguyên tệp gốc |
| UX-18 | M3 | #797, #788 | Chỉ lấy A và B khi con trỏ kết thúc ở C |
| UX-19 | M9 | #798, #787 | Giữ số theo phiên bản, hỗ trợ loại trừ và hủy |
| UX-20 | M4 | #800 | Chụp hai nguồn, chụp lại một vùng, xem README và hoàn tác |

## Điều kiện M14

Mỗi lần thử ghi thiết bị, commit, nhà cung cấp, nguồn âm thanh, trạng thái trước và sau, số tác động thật, lần hỏi lại, thời gian phục hồi, thao tác thủ công, CPU, bộ nhớ, token và chi phí trên mỗi lần thành công. Chỉ dùng âm thanh tự nguyện, ẩn danh và tách người nói giữa các tập. Ghi cả lỗi và mẫu số theo vùng giọng, nhóm lập trình viên và người dùng phổ thông. Giữ lại tình huống sáng tạo chưa cho người triển khai biết.

Tối thiểu 200 câu Việt–Anh và 12 người nói. Đúng mục tiêu quan trọng và tham chiếu tự nhiên ≥95%, chọn rõ ràng ≥99%, hoàn thành ≥90% cho từng nhóm. Báo trung vị và p95 từ lúc nói xong đến phản hồi có ích (p95 ≤1,5 giây) và phản hồi chọn cục bộ (p95 <150 ms). Một thao tác không được phép, sai đích gây hại, ghi trùng hoặc mất lịch sử cũng chặn phát hành phần liên quan. Trạng thái chưa đo không được tính là đạt.
