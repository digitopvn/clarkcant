# Ma trận nghiệm thu

**Cách chạy và ghi kết quả.** `pnpm evidence list` cho thấy phép thử nào chứng minh tình huống nào và tình huống đó còn chờ gì. `pnpm evidence run UX-12 --level chromium` chạy các phép thử đó rồi ghi một bản ghi gắn với commit. Tình huống chưa có phép thử được ghi là “chưa chạy”, và lệnh báo lỗi. `pnpm evidence summary` gộp mọi bản ghi vào một trang. `pnpm test:release-783` chạy hai hành trình phát hành, giao diện của bản trước trên máy chủ mới và thời gian tới câu trả lời thật đầu tiên. Hành trình nào bị bỏ qua cũng làm lệnh này báo lỗi. Giao diện của bản trước vẫn trò chuyện được. Nếu mở bằng liên kết đăng nhập, nó chỉ báo là chưa kết nối được, không nói phía nào cũ hơn. Bản đó đã phát hành nên không sửa được nữa. Hiện trạng từng tình huống nằm trong [sổ đối chiếu](../../docs/conformance-traceability.md#workspace-scenarios). [Những phép thử chỉ chủ dự án chạy được](gates.md) có hướng dẫn riêng. Công cụ chỉ báo điều đã thấy. Người đọc bản ghi mới quyết định đạt hay chưa.

[Bản thử Beta ngày 21/12](reports/beta-dec21.md) phân biệt lời xác nhận với câu trả lời hữu ích ở UX-01 và UX-03. Kiểm tra M5 bằng hồ sơ mới, M6 bằng đồ thị do mô hình tạo và M7 bằng ảnh gốc có mã băm. Ở UX-15, ghi riêng thử nghiệm Pi với hai tệp cùng tên và các luồng Claude Code, Codex còn thiếu. Việc chủ sản phẩm chấp nhận Alpha không thay thế các điều kiện phát hành.

[Lượt kiểm tra ngày 21/12](reports/alpha-voice-dec21.md) bổ sung bằng chứng cho UX-01, UX-03 và UX-05 về giọng đã lưu, thay đổi đích và ngắt tiếng. Hai lần xác nhận trong cùng một lượt mất 2.065 và 2.257 ms từ khi dứt lời đến âm thanh đầu tiên. Chưa đạt mục tiêu 1.500 ms. Cần đo lại bằng người thật và trình duyệt mặc định.

[Kết quả ngày 20/12](reports/alpha-verification-dec20.md) ghi phép thử chọn vùng, đo giọng nói và so sánh hai phiên bản của tệp. Các phép thử riêng này chưa đủ để đánh dấu đạt một hành trình phát hành.

Mỗi dòng dưới đây còn chờ bằng chứng đầu cuối theo [#796](https://github.com/digitopvn/clarkcant/issues/796). Áp dụng quy tắc #784 cho mọi dòng. Đối chiếu chat với không gian làm việc trên cùng tác vụ. Chạy trên máy cá nhân, trình duyệt nối máy chủ và cặp máy độc lập khi phù hợp.

[Bảy phép đo giọng nói trên Chromium](reports/voice-timing.md) tách độ trễ nhận dạng, trả lời và âm thanh. Chưa có kết quả p95 từ người thật. Ở UX-03, [hai đoạn tiếng Việt xen tiếng Anh](https://github.com/digitopvn/clarkcant/issues/788#issuecomment-7805391431) cho thấy dịch vụ có thể tự viết liền tên và nhận sai từ sửa ý. [#893](https://github.com/digitopvn/clarkcant/pull/893) kiểm tra lựa chọn trên nhánh `dev` trong kho thử có hai nhánh Git qua thẻ và lời nói với bản chép lời có sẵn. [Lần thử song ngữ](reports/selected-pi-edit.md) đã giao đúng một tác vụ cho Pi trên bản sao của nhánh đã chọn. Đổi nội dung sau đó làm kết quả đối chiếu cũ mất hiệu lực. [Phép đo lại](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7811229267) xác nhận số liệu của một lần chạy Pi vẫn hiển thị sau khi tải lại trang. UX-03 và UX-15 vẫn cần thử với người thật, nhiều tác vụ và tình huống sửa lệnh.

[Bàn giao](reports/continuity.md) ghi các phép thử từng phần. [#868](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7807236153) còn mở sau khi lọc gợi ý dự án theo quyền lúc bắt đầu phiên và giới hạn tìm kiếm trong lúc lệnh hoặc terminal tra thư mục. UX-07 khôi phục được [điểm và khoản chi](reports/linked-survey.md) và đã thử ảnh, biểu đồ, bảng trên nhánh riêng. [Phép thử ngày 18/12](reports/voice-photos.md) tách kết quả UX-03, UX-07, UX-10 và UX-20 theo bản mã. UX-07 còn thiếu bảng sửa được. UX-10 còn thiếu kết quả đến muộn và phục hồi khi chưa rõ trạng thái tính phí. Với UX-20, [thay đổi thứ tự và hoàn tác bằng lời](reports/spoken-screenshot-edits.md) đã hoạt động trên ảnh công khai. Đã kiểm tra [bốn tệp và bản so sánh sau khi tải lại](reports/direct-readme-drafts.md). [Số đo ba lần tạo bản nháp](reports/shot-measurements.md) tách thời gian đã đo khỏi chi phí Pi ước tính. Tuy nhiên, [hai lần từ chối tại terminal](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7801387014) chưa kiểm chứng việc chụp và duyệt ảnh sau đăng nhập.

[Đo ngắt tiếng và kiểm tra ảnh](reports/public-capture-and-voice.md) bổ sung bằng chứng cho UX-05 và UX-20. Hai lệnh Git thật vẫn trả lời sau khi ngắt tiếng. Hai ảnh công khai đã được hiển thị đúng thứ tự trong README ở hai kích thước, rồi hoàn tác sau khi tải lại. [Lượt Multix](reports/multix-local-alpha.md) bổ sung ảnh dashboard tự lưu trữ đã che và kiểm tra README có cả hai nguồn. UX-20 còn thiếu một lượt xuyên suốt có chủ tài khoản duyệt.

UX-05 từng [dừng nhầm cả hai tiến trình](https://github.com/digitopvn/clarkcant/issues/929). Sau bản sửa, [hai tác nhân Pi cùng soạn văn bản](reports/two-workers.md) vẫn chạy khi ngắt tiếng. Chọn theo số hoặc tên chỉ hủy việc đã chọn. Đã kiểm tra [dừng khẩn cấp, trả lời muộn và ba lệnh chụp ảnh](reports/voice-capture-and-stop.md). UX-05 còn thiếu người nói thật và tác nhân lập trình. UX-20 đã đi đến hoàn tác bằng ba lần mở mic với ảnh công khai. [Thử thêm với Vitest](reports/speech-and-review.md) đã lấy được trang hướng dẫn dự phòng. Cần thử tiếp với dashboard đã được duyệt và hội thoại liên tục.

[Kiểm tra câu nói và đích thao tác](reports/speech-and-review.md) ghi kết quả từ chối câu chưa chốt và câu quá dài, kiểm tra lại bản nháp ở UX-15 và 243 lượt đo phản hồi ở UX-17 và UX-18. Cả sáu nhóm thao tác cục bộ có p95 dưới 150 ms. Chưa xác minh độ chính xác khi người thật chọn.

[Các phép thử đến #979](reports/voice-widget-targets.md) cho thấy ở UX-04, đổi bảng giữa câu không chuyển lệnh sang bảng mới. Đã kiểm tra riêng lệnh đến muộn, thẻ duyệt và thao tác chạy ngay khi vùng chọn đổi. Đã kiểm tra [rút lại hoặc sửa lệnh trong cùng câu](https://github.com/digitopvn/clarkcant/pull/982). Còn thiếu cử chỉ khi bố cục thay đổi và đồng bộ giữa thiết bị. Ở UX-03, lời nhắc hiện đúng tên tệp. [Đã giữ tên nhánh chính xác](https://github.com/digitopvn/clarkcant/pull/984) khi nghe thành “chi nhánh dev”. Ở UX-20, tải lại cùng thẻ giữ được thứ tự ảnh công khai và lịch sử hoàn tác trong thời hạn xem. Đã thử [che nhãn tài khoản](https://github.com/digitopvn/clarkcant/issues/981#issuecomment-7832892093) và [cắt vùng trước khi che](https://github.com/digitopvn/clarkcant/issues/993#issuecomment-7881061501) trên dịch vụ cục bộ. UX-20 vẫn cần hành trình có cấp quyền với dashboard thật.

Ở UX-15, [xem bản vá tại máy](https://github.com/digitopvn/clarkcant/issues/969#issuecomment-7830544374) và [yêu cầu Pi rà soát](https://github.com/digitopvn/clarkcant/issues/976#issuecomment-7831455553) đã qua trên hai bản gộp tương ứng. Phiên Pi riêng không có công cụ. Sau khi sửa tiếp và commit, nhận xét A đã cũ và nhận xét mới khớp B. Pi đối chiếu từng bản với commit gốc. Từ [#990](https://github.com/digitopvn/clarkcant/issues/989#issuecomment-7880060560), trên máy có thể so sánh trực tiếp A với B trong thời hạn lưu bản vá. [#795](https://github.com/digitopvn/clarkcant/issues/795) còn mở cho phối hợp Claude Code với Codex và điều khiển phiên. Chưa xác nhận hồi quy đầy đủ trên Windows ở `8a9b962d`.

[Ghi nhận bổ sung ngày 20/12](reports/alpha-verification-dec20.md) cho UX-03, UX-05 và UX-15 bao gồm chuyển yêu cầu bổ sung vào đúng lượt Pi và trường hợp lời nói bị cắt. [Kết nối qua mốc 60 phút](reports/live-model-comparison.md) dừng do giới hạn của bộ thử. Chưa tính đạt về giọng thật, ngân sách hoặc âm thanh có nghĩa.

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

## M1 · Thử hội thoại liên tục

Đây là các phép thử bổ sung cho 20 hành trình trên, theo [kế hoạch M1](phase-09-voice-agent.md). Đã có [bằng chứng từng phần trên bản tích hợp](reports/alpha-verification-dec20.md#kết-quả-sau-khi-tích-hợp). Chưa có hành trình nào trong 20 hành trình đạt đủ điều kiện phát hành. Thử với chat đóng rồi mở lại, đối chiếu cùng yêu cầu bằng văn bản, tiếng Việt, tiếng Anh và câu nói xen hai ngôn ngữ. Ghi riêng kết quả của bộ thử, âm thanh tổng hợp và người thật.

| Phần cần kiểm tra | Cách thử | Kết quả cần đối chiếu |
| --- | --- | --- |
| Mô hình thoại · #765, #4, #218 | Phát cùng mẫu PCM qua cổng thoại cho `gemini-live-1` và `gemini-4-live`. Thử đọc nguyên văn, nói chen, tiếng vọng và nối lại qua mốc 60 phút. | Ghi từng lần kết nối, âm thanh vào và ra, sai lệch lời đọc, thời gian dừng phát, lượng sử dụng và phí. Thử đổi lại cấu hình cũ. Bản thử [#1013](https://github.com/digitopvn/clarkcant/pull/1013) chọn `gemini-live-1`. Đã thử quay về 3.8 với một câu tiếng Anh. Chưa đạt độ trễ. Bản dịch ở #770 không kích hoạt hành động. |
| Đính chính · UX-03, UX-04, UX-18 | Dừng giữa câu, sửa `main` thành `dev`, chọn một trong hai tên hàm ở lượt sau. Đổi tiêu điểm, di chuyển hoặc xóa đích, gửi lại bản chép cũ. | So sánh lời nhận dạng, bản chuẩn hóa và đích cuối. Chỉ hỏi phần mơ hồ, giao đúng tác nhân đúng một lần. Khi rút lời hoặc đích hết hiệu lực, không có tác động. |
| Điều khiển hai việc · UX-05, UX-10, UX-15 | Hỏi tiến độ khi Pi bận, bổ sung yêu cầu cho việc thứ hai, nói chen, hủy một việc rồi thử Dừng khẩn cấp riêng. Yêu cầu hoàn tác khi đã có lần sửa mới. | Trạng thái và lời báo khớp nhật ký máy thực thi. Câu hỏi trực tiếp không gọi thêm Pi. Ngắt tiếng giữ cả hai việc. Hủy đúng một việc giữ việc kia. Hoàn tác không ghi đè lần sửa mới. |
| Liên tục và quyền · UX-01, UX-02, UX-11, UX-14 | Mất mạng giữa câu hoặc sau khi gửi nhưng chưa nhận xác nhận. Đổi Wi-Fi, ngủ máy, hết hạn mức, đổi thiết bị, nhiều người cùng nói, thu hồi quyền khi chờ duyệt. | Không tự bật mic, mất việc, lộ việc khác, mở rộng quyền hay phát lại lệnh. Chỉ tiếp tục bước chờ khi đã đối chiếu trạng thái và quyền. Việc độc lập vẫn tiếp diễn. |
| Từ điển · #1009 | Sửa một tên dự án đã nghe sai. Thử hai dự án có bí danh trùng, đổi nhánh, thu hồi quyền, khởi động lại, từ chối, quên và hoàn tác. | Đính chính đã xác nhận còn đúng cách viết và đúng phạm vi. Từ bị xóa hoặc từ chối không tự trở lại. Không có tác vụ phát sinh do học từ. |
| Bộ nhớ · #1010, #209, #527 | Sửa đồng thời khi Auto-Dream đang tổng hợp. Thử nguồn cũ, quan sát trùng, hết ngân sách, pin yếu, tải cao, hủy, xóa dự án, nhập lại và nối thiết bị sau thời gian ngoại tuyến. | Giữ quyết định mới nhất, nguồn và lịch sử phiên bản. Xung đột không thay bản đang dùng. Quay lui không phục hồi dữ liệu đã xóa hay quyền đã thu hồi. Đề xuất kỹ năng #528 phải có đánh giá riêng trước khi áp dụng. |

**Mục tiêu bổ sung đang đề xuất** gồm một phiên sử dụng 8 giờ và một lượt thử bền 24 giờ. Ghi số lần kết nối lại trong mỗi phiên. Tra từ điển tại máy có p95 ≤30 ms. Trong các lần gặp lại từ đã xác nhận, tỷ lệ dùng đúng từ trong đúng phạm vi phải đạt ≥99%. Trong số từ vốn đã đúng, tỷ lệ bị sửa sai phải <0,5%. Báo cả tử số và mẫu số. Không chấp nhận mất việc hoặc đính chính đã xác nhận, chạy lặp, tự khôi phục dữ liệu đã xóa hay tự tăng quyền.

Từ lúc người dùng dứt lời, đo riêng thời gian đến khi chốt bản chép, khi Clark báo đã nhận việc, khi gói âm thanh PCM đầu tiên qua cổng thoại và khi người dùng nghe được phản hồi hữu ích. Báo trung vị và p95 khi đủ mẫu. Đo thêm từ lúc máy ghi nhận mốc công việc đến lúc phát lời báo, số lần gọi Pi không cần thiết, tỷ lệ sửa đúng và chi phí mỗi giờ làm việc hữu ích. Tách chi phí thoại, tác nhân thực thi và tổng hợp bộ nhớ. Hiệu ứng trên Orb và lời xác nhận đơn thuần không tính là phản hồi hữu ích.

## Điều kiện M14

Mỗi lần thử ghi thiết bị, commit, nhà cung cấp, nguồn âm thanh, trạng thái trước và sau, số tác động thật, lần hỏi lại, thời gian phục hồi, thao tác thủ công, CPU, bộ nhớ, token và chi phí trên mỗi lần thành công. Chỉ dùng âm thanh tự nguyện, ẩn danh và tách người nói giữa các tập. Ghi cả lỗi và mẫu số theo vùng giọng, nhóm lập trình viên và người dùng phổ thông. Giữ lại tình huống sáng tạo chưa cho người triển khai biết.

Tối thiểu 200 câu Việt–Anh và 12 người nói. Đúng mục tiêu quan trọng và tham chiếu tự nhiên ≥95%, chọn rõ ràng ≥99%, hoàn thành ≥90% cho từng nhóm. Báo trung vị và p95 từ lúc nói xong đến phản hồi có ích (p95 ≤1,5 giây) và phản hồi chọn cục bộ (p95 <150 ms). Một thao tác không được phép, sai đích gây hại, ghi trùng hoặc mất lịch sử cũng chặn phát hành phần liên quan. Trạng thái chưa đo không được tính là đạt.

Kiểm tra người dùng tự tạo công cụ, sửa cách nó hoạt động rồi dùng với dữ liệu mới mà không cần viết mã. Chấm riêng tính hữu ích, độ chính xác, khả năng sửa và dùng lại. Với UX-17–20, báo thêm tỷ lệ cần hỏi lại, tỷ lệ ảnh dùng được từ lần đầu và thời gian đến bản xem trước đã kiểm chứng. Thử tắt tính năng và quay về chat, kiểm tra lịch sử, bản nháp và số lần thực thi. [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành.
