# M1 · Voice Agent và phiên thoại liên tục

[Quyết định ngày 20/12/2026](https://github.com/digitopvn/clarkcant/issues/783#issuecomment-7881836276) ưu tiên việc trò chuyện với Clark trong khi tác vụ đang chạy. Mục tiêu là để người dùng đóng chat, hỏi tiến độ, sửa ý hoặc giao thêm việc bằng tiếng Việt, tiếng Anh hay xen cả hai. Khi mở lại chat, họ phải thấy cùng lịch sử và mỗi kết quả đúng một lần. Các bước dưới đây còn chờ [nghiệm thu](verification.md).

## P0 · Kiểm tra từng bước

**1. Hỏi tiến độ khi Pi đang bận.** Bắt đầu với [#767](https://github.com/digitopvn/clarkcant/issues/767#issuecomment-7881851034). Với một việc đang chạy, hỏi “Đang làm tới đâu rồi?” hoặc “How far along are you?” [Phiên thoại](../../apps/runtime/src/voice-session.ts) cần trả lời trực tiếp từ [trạng thái công việc](../../apps/runtime/src/work-supervisor.ts) mà người hỏi có quyền xem. Không xếp câu hỏi sau lượt Pi, đổi trạng thái duyệt hoặc tiết lộ việc khác. Nếu chưa có kết quả xác minh, nói rõ điều còn chờ.

Giữ vòng đời riêng cho không gian làm việc, hội thoại, kết nối nhà cung cấp và tác vụ. Dùng lại cổng thoại, Pi, bộ giám sát tác vụ, Jev và SQLite. Máy thực thi liên kết câu nói, yêu cầu công cụ, tác vụ và lần sửa. Mất tiếng hoặc rớt mạng vẫn giữ việc. Khi kết nối lại, đọc trạng thái đã lưu, đối chiếu tác động chưa rõ và bỏ yêu cầu trùng. [Pi 1.10.0](https://github.com/digitopvn/clarkcant/pull/1006) đã vào `main`. Việc điều khiển Claude Code và Codex vẫn phụ thuộc #402 và #520.

**2. So sánh hai mô hình thoại song song với bước 1.** Theo [cập nhật #765](https://github.com/digitopvn/clarkcant/issues/765#issuecomment-7881951408) của #764, [#1013](https://github.com/digitopvn/clarkcant/pull/1013) chọn `gemini-live-1` dựa trên [mẫu tổng hợp](reports/alpha-verification-dec20.md). Qua [cổng thoại](../../apps/runtime/src/routes/voice.ts), dùng cùng mẫu PCM Việt–Anh đã được phép cho `gemini-live-1` và `gemini-4-live`. Cả hai đã kết nối trên tài khoản thử và từng diễn giải lại câu máy yêu cầu đọc. Cần kiểm tra đọc nguyên văn, âm thanh hai chiều, chống vọng, ngắt lời, nối lại, hạn mức và chi phí. Độ trễ trong [bài thử bốn câu nhận dạng](reports/alpha-verification-dec20.md) chỉ tính đến lúc chốt bản chép.

Giữ `CC_VOICE_MODEL`, lựa chọn bộ nhận dạng riêng và đường quay về cấu hình đã kiểm chứng. Dùng [bộ chuyển đổi Live](../../packages/voice-adapters/src/gemini-live.ts), hợp đồng có phiên bản #766 và [quy trình thử thật](../../docs/voice-live-provider.vi.md) của #4, #218. Thử ngay từng phần của #767 và #768 với dịch vụ thật trong lúc kiểm tra #765 và #766. Chỉ đánh giá sẵn sàng triển khai sau khi xác minh cả giao thức và khả năng khôi phục. Thử `gemini-4-live-translate` riêng ở #770. Nội dung dịch không được phát lệnh.

**3. Sửa ý qua nhiều lượt trước khi giao việc.** Với #768, #788 và #797, giữ câu đang ngập ngừng ở dạng nháp. Khi bắt đầu nói, ghi nhận máy khách, cảnh, vùng chọn, thời điểm và phiên bản đích. Chỉ dùng bản chép đã chốt. Lúc người dùng nói “Giao Claude sửa get user ID trên main, à không, nhánh dev”, giữ Claude và `dev`. Nếu có cả `getUserId` và `getUserID`, [hiện hai đường dẫn và chỉ hỏi tên hàm](phase-04-spoken-symbols.md). Lượt sau “The one in profile.ts” bổ sung đúng phần còn thiếu. Cho sửa lại hoặc rút yêu cầu. Chỉ giao một lần khi đúng tác nhân sẵn sàng, đích và quyền còn hiệu lực. Nếu thiếu Claude, báo rõ và giữ yêu cầu.

[Bộ chọn ngữ cảnh](../../apps/runtime/src/context-planner.ts) của #433 lọc theo quyền, nguồn, hạn dùng và phiên bản trước khi đưa danh sách giới hạn cho Jev (System One). Jev chỉ chọn trong danh sách hoặc từ chối chọn. Máy thực thi kiểm tra lại ngay trước tác động. Khi đổi dự án hoặc thu hồi quyền, loại ngữ cảnh cũ và tạo lại kết nối nếu dịch vụ không thể loại bỏ dữ liệu đó. Không đưa toàn bộ hội thoại, bí mật hoặc công cụ tùy ý cho mô hình.

**4. Điều chỉnh việc đang chạy.** Với #767 và #795, thử hai tác vụ đồng thời. “Thêm kiểm thử cho việc thứ hai” phải [cập nhật đúng tác vụ](../../apps/runtime/src/task-dispatch.ts) một lần. Nếu chưa rõ việc nào thì hỏi lại. Chỉ báo mốc có chứng cứ, nhường lời ngay khi người dùng nói và bỏ thông báo đã cũ. Ngắt tiếng chỉ dừng phát. Hủy một việc cần xác định đúng lượt chạy. Dừng khẩn cấp thuộc máy thực thi. Khi người dùng yêu cầu hoàn tác, đối chiếu phiên bản và tác động đã ghi, báo rõ phần có thể khôi phục.

**5. Ghi nhớ cách viết theo yêu cầu của chủ máy.** [#1009](https://github.com/digitopvn/clarkcant/issues/1009) nối [từ vựng](../../apps/runtime/src/voice-vocabulary.ts) của #468, #788, #768 với [bí danh dự án](https://github.com/digitopvn/clarkcant/pull/916). Bắt đầu từ một lần tìm sai tên, sau đó chủ máy sửa thành đúng một dự án được phép. Chỉ giữ đoạn nghe ban đầu trên máy trong thời hạn cho phép, gắn với người nói, lượt và phiên bản. Áp dụng đính chính ngay trong hội thoại. Chỉ lưu lâu dài khi chủ máy xác nhận hoặc yêu cầu, theo phạm vi cá nhân hoặc dự án.

Giữ nguyên chữ hoa, ngôn ngữ, cách đọc, nguồn và phiên bản. Cho xem, sửa, thu hẹp phạm vi, từ chối, quên và hoàn tác. Không lấy bản chép đã chuẩn hóa, nội dung web, kết quả mô hình hay chính lần tự sửa làm chứng cứ. Học từ mới không chạy lại việc.

**6. Giữ quyền và micro trong tầm kiểm soát suốt phiên.** Áp dụng #776 và #522 từ bước đầu. Văn bản, giọng nói và thao tác trực tiếp dùng chung hành động có kiểu. Tận dụng quyền còn hạn đúng phạm vi. Khi cần thêm quyền, Jev và chính sách quyết định việc hỏi, giao diện tin cậy của máy hoặc nền tảng nhận quyết định. Mô hình và thiết bị từ xa không tự duyệt. Tiếp tục phần độc lập. [#780](https://github.com/digitopvn/clarkcant/issues/780) chỉ lưu và tiếp tục đúng bước cần duyệt sau khi có cơ chế thực thi của #402 và đã kiểm tra lại quyền, đích, ngân sách và tác động.

Hiện rõ lúc thu âm, cho tắt micro, ngắt tiếng hoặc kết thúc ngay trên thiết bị. Không tự bật micro khi chuyển máy. Giữ lối dùng văn bản, bàn phím và điều khiển trực tiếp. Đánh giá riêng khả năng nhận biết trên thiết bị khi nào người nói đang gọi Clark. Nhận biết này không xác thực danh tính hay cấp quyền.

## P1 · Tổng hợp bộ nhớ khi máy rảnh

[#1010](https://github.com/digitopvn/clarkcant/issues/1010) dùng phạm vi và dấu xóa của #209, quan sát có nguồn của #527 thuộc #507 và bộ chọn #433. Tách bước trích xuất nền có giới hạn khỏi bước tổng hợp khi rảnh (Auto-Dream). Chỉ chạy khi người dùng cho phép, đủ chứng cứ mới, còn ngân sách và điều kiện pin, tải máy phù hợp. Loại bản trùng và dữ liệu nhạy cảm.

So sánh phiên bản đề xuất với [bộ nhớ hiện tại](../../packages/storage/src/repositories/memory.ts) và ưu tiên chỉnh sửa của người dùng. Nếu nguồn đã cũ, có xung đột, lỗi hoặc bị hủy, giữ nguyên bản đang dùng. Cho xem nguồn, sửa, xuất, từ chối, xóa và quay về phiên bản trước. Giữ lịch sử từ chối và dấu xóa qua nhập lại, phát lại, khởi động lại và đồng bộ. Bộ nhớ không cấp, khôi phục hay mở rộng quyền.

## P2 · Đề xuất kỹ năng từ công việc lặp lại

Sau P1, dùng bằng chứng lặp lại từ #527 để đề xuất kỹ năng theo [#528](https://github.com/digitopvn/clarkcant/issues/528). So sánh từng phiên bản riêng với bản đang dùng, thử giới hạn, theo dõi và quay lui khi kết quả kém đi. Mở rộng quyền vẫn qua #522. Không sửa trực tiếp kỹ năng đang chạy.

## Kiểm tra và quay lui

Chạy bộ thử hẹp theo phần thay đổi, sau đó kiểm tra trên bản tích hợp. Các lệnh dưới đây dùng dịch vụ thử. Đo riêng nhà cung cấp và thiết bị thật theo [ma trận](verification.md).

```sh
ak host gate -- corepack pnpm test apps/runtime/test/voice-gateway.spec.ts apps/runtime/test/work-supervisor.spec.ts apps/runtime/test/voice-vocabulary.spec.ts apps/runtime/test/memory.spec.ts
ak host gate -- corepack pnpm test:e2e voice-agent-control.spec.ts voice-widget-action.spec.ts
ak host gate -- corepack pnpm verify:full
```

Nếu sai đích, mất lịch sử, lặp tác động hoặc tăng quyền, chặn phần liên quan. Tắt tính năng, trở về chat với cùng việc và bản nháp. Khôi phục cấu hình hoặc phiên bản đã kiểm chứng. Không khôi phục dữ liệu đã xóa hoặc quyền đã thu hồi. [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành. Không tự phát hành hay triển khai sản xuất.
