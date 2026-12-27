---
title: ClarkCant qua giọng nói
---

# ClarkCant qua giọng nói

Cập nhật ngày 26/12/2026. Đang thực hiện [#783](https://github.com/digitopvn/clarkcant/issues/783).

[Kết quả dùng thử mini-app và Marketplace](reports/mini-app-acceptance-dec26.md) ghi lại hai phiên bản Sổ chỗ, lượt tạo giao diện bằng model thật và giới hạn phát hành.

**Kiểm tra tiếp ngày 27/12.** [Kết quả đo và đối chiếu Sổ chỗ](reports/mini-app-acceptance-dec27.md) ghi nhận thời gian tạo bảng và biểu đồ, sửa và hoàn tác theo [#1245](https://github.com/digitopvn/clarkcant/issues/1245). Theo dõi riêng [Marketplace](https://github.com/digitopvn/clarkcant/issues/451) và [thiết bị thật](https://github.com/digitopvn/clarkcant/issues/794).

**Ổn định sau Beta 15.** Bốn nhóm sửa có thể kiểm tra độc lập trên `dev`. Mỗi PR cần tái hiện lỗi, kiểm tra hồi quy, người rà soát độc lập và chạy lại sau khi gộp. Giữ nguyên [các phép thử cần người và thiết bị thật](gates.md).

| Phạm vi | Điều kiện kiểm tra |
|---|---|
| [Khôi phục và nghiệm thu](https://github.com/digitopvn/clarkcant/issues/1204) | Bản sao hỏng không được dùng lại. Từng nhóm phải đủ mẫu và đạt tỷ lệ hoàn thành. |
| [Điều phối coding](https://github.com/digitopvn/clarkcant/issues/1205) | Không chuyển nhầm chỉ dẫn, nhánh nhận hoặc quyền ghi khi khởi động lại. |
| [Chỉnh ảnh và Mesh](https://github.com/digitopvn/clarkcant/issues/1206) | Không được gửi lại yêu cầu chưa rõ kết quả khi mất phản hồi, đảo thứ tự hoặc lịch sử dài. |
| [Cử chỉ và không gian làm việc](https://github.com/digitopvn/clarkcant/issues/1207) | Không dùng sai đối tượng, hội thoại hoặc dữ liệu cũ. Điện thoại vẫn cập nhật trên mạng chậm. |

Người dùng đã nghiệm thu Alpha M0–M4 và yêu cầu tiếp tục **Beta M5–M8**. [Bản thử ngày 21/12](reports/beta-dec21.md) ghi cách nghe phản hồi, đổi đích trang web và kiểm tra từng phần Beta. [Các phép đo Alpha trước đó](reports/alpha-voice-dec21.md) vẫn là mốc đối chiếu. Chưa có đủ bằng chứng để phát hành theo #796.

**Ưu tiên M1** là [trò chuyện với Clark trong khi việc vẫn chạy](phase-09-voice-agent.md). Thử hỏi tiến độ bằng tiếng Việt hoặc tiếng Anh khi Pi bận. [#1013](https://github.com/digitopvn/clarkcant/pull/1013) chọn `gemini-live-1` làm mặc định trên `main` sau [đối chiếu với Gemini 4 Live](reports/live-model-comparison.md). [#765](https://github.com/digitopvn/clarkcant/issues/765) còn mở. Độ trễ và sửa lời chưa đạt yêu cầu. [#1019](https://github.com/digitopvn/clarkcant/pull/1019) đã trả lời câu hỏi tiến độ từ trạng thái máy chủ. [Kết quả sau tích hợp và bài thử năm phút](reports/alpha-verification-dec20.md#kết-quả-sau-khi-tích-hợp) ghi riêng từng bản. Tiếp đến là sửa ý và điều chỉnh đúng việc, [từ điển cá nhân](https://github.com/digitopvn/clarkcant/issues/1009), rồi [tổng hợp bộ nhớ có thể hoàn tác](https://github.com/digitopvn/clarkcant/issues/1010). [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành.

**Thứ tự tích hợp Beta.** Giữ bản sửa phản hồi và điều hướng #1053 khi gộp các thay đổi giọng nói của #793 và #795. M5 #786 dùng lại trình sửa ảnh của M7 #793 cho bản nháp riêng tư. M6 #789 và M8 #795 có thể thử độc lập. [Kiến trúc Mini-app dùng chung](phase-03-platform.md) áp dụng cho M6, M7 và M10.

Mốc đối chiếu là `ae71a759`. Đã gộp [so sánh tệp sau rà soát](https://github.com/digitopvn/clarkcant/pull/990) và [đo bản chép hoàn chỉnh](https://github.com/digitopvn/clarkcant/pull/994). [Kết quả tích hợp ngày 20/12](reports/alpha-verification-dec20.md) ghi số đo và những điều kiện còn thiếu. [Đổi bảng khi nói, rà soát bản vá và khôi phục ảnh](reports/voice-widget-targets.md) ghi cách thử M1–M4 và giới hạn của lượt hồi quy trên Windows. Chưa có kịch bản nào được xác nhận đạt ở cấp phát hành.

[Thử câu nói, bản nháp và đích thao tác](reports/speech-and-review.md) ghi số đo đến [#959](https://github.com/digitopvn/clarkcant/pull/959) tại `e0dd0ead`. Sau sự cố dừng nhầm hai tiến trình ở [#929](https://github.com/digitopvn/clarkcant/issues/929), [hai lượt thử với Pi](reports/two-workers.md) đã hủy đúng một việc theo số hoặc tên. [Ba yêu cầu thoại để sửa README và xử lý khi việc đã dừng](reports/voice-capture-and-stop.md) ghi kết quả của UX-05 và UX-20.

| Giai đoạn | Điều kiện qua mốc | Trạng thái |
| --- | --- | --- |
| [M0–M1](phase-01-baseline-and-voice.md) | Build lặp lại, thống nhất quy tắc, kiểm chứng giọng nói và đích thao tác | [Đã đo độ trễ](reports/voice-timing.md). [Tra cứu Git theo tên](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7800481924) dừng để hỏi lại khi nghe sai. [Đã thử đính chính sau thẻ hỏi](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7881233272). Còn thiếu phép đo với người thật và kiểm tra quyền trên từng nền tảng. |
| [M2–M4](phase-02-alpha.md) | Giao việc, chọn ảnh và tự chụp đến bản xem trước README có thể hoàn tác | Đã thử [sửa đích bằng lời](https://github.com/digitopvn/clarkcant/issues/797#issuecomment-7783132356), [chụp lại theo số](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7789997396), [hoàn tác](https://github.com/digitopvn/clarkcant/issues/795#issuecomment-7788781164) và [giữ lựa chọn khi cuộn](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7800782487). [Sửa danh sách ảnh bằng lời](reports/spoken-screenshot-edits.md) đã qua trên ảnh công khai, có hai lượt nhận dạng sai. [Tạo bản nháp từ bốn ảnh](reports/direct-readme-drafts.md) đã qua cả lượt đánh vần và lượt sửa tên mà không cần mô hình hội thoại. [Cắt và che ảnh](https://github.com/digitopvn/clarkcant/issues/993#issuecomment-7881061501) đã qua với dịch vụ thử trên máy. [Ảnh dashboard Multix tự lưu trữ, trang chủ và hoàn tác](reports/multix-local-alpha.md) đã được kiểm tra theo từng bước. Còn thiếu một lượt liền mạch do chủ tài khoản duyệt. |
| [M5–M14](phase-03-platform.md) | Không gian làm việc, công cụ, thiết bị và kiểm thử phát hành | [Tắt riêng tiếng trả lời](https://github.com/digitopvn/clarkcant/issues/1000#issuecomment-7881461706) đã qua trên Chromium. [Đã thu nhỏ và khôi phục trên Windows](https://github.com/digitopvn/clarkcant/issues/786#issuecomment-7790405962). Đã khôi phục [điểm trên bản đồ và khoản chi tương ứng](reports/linked-survey.md) sau khi tải lại. |

[Ma trận nghiệm thu và quan hệ phụ thuộc](verification.md) theo dõi từng tình huống. [Phần chủ dự án tự chạy](gates.md) nói cách chuẩn bị giọng nói, thiết bị, tài khoản và người dùng thật.
[Báo cáo gốc](reports/baseline.md) tách kết quả trên máy, thông tin nhà cung cấp và bằng chứng còn thiếu.
[Lựa chọn tên trong mã](phase-04-spoken-symbols.md) tách gợi ý nhận dạng khỏi quyền giao việc.
[Bản sửa riêng với Pi](phase-05-pinned-project-edit.md) giữ đúng nhánh và phiên bản mà người dùng chọn. [Xem bản vá trên máy](phase-06-selected-patch.md) và [yêu cầu Pi rà soát](phase-07-review-selected-patch.md) đã vào `main`. [UX-15](https://github.com/digitopvn/clarkcant/issues/989#issuecomment-7880060560) đã [so sánh trực tiếp hai bản](phase-08-changes-since-review.md) trên máy. Phối hợp Claude Code với Codex và điều khiển phiên vẫn còn mở. [Kết quả thử song ngữ](reports/selected-pi-edit.md) ghi cả các lần nhận dạng sai.
[Chi phí một lần chạy Pi](reports/worker-usage.md) ghi số token, thời gian và những khoản chưa đo.
[Thử trong năm phút](reports/voice-photos.md) hướng dẫn đặt tên dự án, chỉnh ảnh và đối chiếu các phép đo.
[Ngắt tiếng và kiểm tra README](reports/public-capture-and-voice.md) ghi riêng thời điểm người dùng bấm dừng, khi âm thanh kết thúc và khi tiến trình thoát.
[Bàn giao](reports/continuity.md) ghi bản đã gộp, các nhánh đang làm và bước kiểm tra tiếp theo.
[Quyết định sản phẩm](../../docs/research/adr-005-voice-first-workspace.vi.md) giữ nguyên quyền của máy thực thi và khả năng quay lại chat.

Chỉ đánh dấu đạt khi có bằng chứng trên bản đã tích hợp. Mỗi PR cần người kiểm tra độc lập, kết quả trên đúng commit và kiểm tra hồi quy. Không tự phát hành.
