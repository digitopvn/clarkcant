# Kiểm chứng bản alpha ngày 20/12/2026

Trên `main`, Clark đã so sánh được hai phiên bản của tệp do Pi sửa. Công cụ đo giọng nói đã loại lượt thiếu xác nhận chốt câu. [Ma trận](../verification.md) vẫn để mở cả 20 hành trình của [#796](https://github.com/digitopvn/clarkcant/issues/796). Lần bàn giao [ngày 18/12](alpha-checkpoint.md) ghi trạng thái tại thời điểm tạm dừng.

## M1 · Chốt bản chép

[#994](https://github.com/digitopvn/clarkcant/pull/994) đã qua [CI tích hợp](https://github.com/digitopvn/clarkcant/actions/runs/50580028445) trên `fe447a50`. Chạy lại 288 kiểm thử giọng nói và [bộ bốn câu](../../../packages/voice-adapters/bench/vi-en-corrections.json) với hai dịch vụ thật. Dùng bản thu tổng hợp có cùng nội dung ở cả hai lượt. [ADR-003](../../../docs/research/adr-003-speech-recognition-seam.vi.md) ghi cách chuẩn bị bản thu, quyền gửi và lệnh đo.

| Mô hình | p50 / p95 từ khi hết âm thanh đến khi chốt câu | Khớp toàn câu | Khớp tên nhánh | Tỷ lệ lỗi từ |
| --- | --- | --- | --- | --- |
| `gemini-3.5-transcribe-live` | 316 / 447 ms | 3/4 | 4/4 | 12,2% |
| `gemini-transcribe-live-1` | 471 / 489 ms | 3/4 | 4/4 | 9,8% |

Trước khi sửa, một tệp im lặng có thể được ghi nhận là 0 ms. Sau khi sửa, thiếu kết quả cuối không được tính điểm. Một lần chốt chung cho nhiều đoạn nói cũng có thể bị loại. [#992](https://github.com/digitopvn/clarkcant/issues/992#issuecomment-7880415304) ghi các ca từ chối WAV hỏng trước khi gửi.

[Cả hai lượt đo](https://github.com/digitopvn/clarkcant/issues/991#issuecomment-7880412763) trả cảnh báo từ vựng ở câu đính chính. Công cụ trả mã 3, pnpm báo lỗi. Chỉ tên nhánh được chấm như thuật ngữ. Hai cách viết tên hàm cần người dùng chọn khi còn mơ hồ. Giữ cấu hình mặc định. Để đánh giá M1 cần đo từ cuối lời nói đến phản hồi hữu ích với ít nhất 200 câu của 12 người đồng ý tham gia.

## M2 · Đối chiếu sau khi Pi sửa

[Thử trong năm phút](https://github.com/digitopvn/clarkcant/issues/989#issuecomment-7880060560) trên [#990](https://github.com/digitopvn/clarkcant/pull/990), `4b591045`. Trên Windows, dùng bản sao Git riêng, Chromium, hai câu tổng hợp, Gemini và Pi. Nói “Sửa get user ID trên nhánh dev.” Chọn `getUserID` rồi nói “Ask Pi to edit the selected file to return null if the profile is missing.”

Pi sửa đúng một tệp. Lần mở bản vá đầu tiên quá 12 giây. Lần chạy lại với cùng thời hạn cho đúng 89 byte chênh lệch giữa A và B, cả trước và sau commit. Sau khi trả tệp về gốc, màn hình cho thấy phần thay đổi bị đảo ngược. Mở lại không gửi thêm bản vá. Kho nguồn vẫn sạch.

Hai lần phản hồi đầu cách kết quả nhận dạng cuối 686 và 893 ms. Pi hoàn thành sau 11,19 giây. Hai lượt rà soát mất 12,73 và 11,61 giây. Riêng tác nhân sửa và hai lượt rà soát dùng 7.498 token, chi phí ước tính 0,00379 USD. Chưa tính nhận dạng và điều phối. Chưa đủ mẫu để so sánh p95. [#402](https://github.com/digitopvn/clarkcant/issues/402) và [#520](https://github.com/digitopvn/clarkcant/issues/520) còn chi phối việc điều khiển phiên lập trình riêng.

## Hỏi về thông báo qua ô nhập

Sau [#997](https://github.com/digitopvn/clarkcant/pull/997) tại `e6e40f97`, Clark chờ gửi xong lệnh “hỏi Clark về thông báo mới nhất” rồi mới đính kèm thông báo. Kết quả của lần đọc cũ bị loại khi có lượt mới hoặc khởi động lại. Nếu đang có một phản hồi khác, Clark nhắc người dùng hỏi lại. [Hướng dẫn và kết quả](https://github.com/digitopvn/clarkcant/issues/995#issuecomment-7880855138) ghi 132 kiểm thử đạt và 18/18 hành trình Chromium trên Windows qua với số lần thử lại bằng 0. Ca từng lỗi mất 3,7 giây cho cả bài thử. Lúc kết thúc có dòng báo dịch vụ mẫu của ca cập nhật gói thoát mã 1. Chưa xác minh nguyên nhân. Lần này dùng bàn phím, chưa đo phản hồi bằng giọng nói.

## M1–M3 · Đính chính tên dự án

[#996](https://github.com/digitopvn/clarkcant/pull/996) ở `ccd7285a` đưa kiểm tra phạm vi lên trước bước chọn trình chạy cho cả hai đường gửi tin API khi nhận diện được yêu cầu tìm dự án. Sau khi chủ máy trả lời thẻ hỏi, gõ “I meant Pine” hoặc nói “Ý mình là Pine” để đính chính ngay trong cùng hội thoại. Phản hồi muộn không mở lại câu hỏi sau khi lượt khác đã xen vào. Yêu cầu sửa mã chung vẫn có thể chờ công cụ rồi tiếp tục một lần.

[Trước và sau thay đổi](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7881233272). Ba ca đính chính từng tạo nhầm tác vụ và hai ca đến muộn từng mở lại câu hỏi cũ. Đã kiểm tra 605/605 ca trong tám bộ sau khi gộp, gồm cả năm ca này. Trên Windows với hai thư mục tạm, máy chủ cục bộ và SQLite, sáu yêu cầu trả lời trong 11–41 ms. Không ghi nhận tên đánh dấu ngoài phạm vi trong phản hồi, công việc mới hay tệp bị sửa. Bộ xử lý câu nói xác định đúng kho. Lần đo này không có nhà cung cấp hoặc micro. Ca chuyển mô hình và trình chạy sử dụng bộ thử có kiểm soát. [CI tích hợp](https://github.com/digitopvn/clarkcant/actions/runs/50586175008) đã đạt.

## M4 · Ảnh từ trang cần đăng nhập

[#998](https://github.com/digitopvn/clarkcant/pull/998) ở `f31cc916` cho phép cắt một vùng trước khi che thủ công và cho phép giữ ảnh đã duyệt nếu một lần che bị từ chối. Sau khi gộp, kiểm tra trên Chromium bằng bàn phím tiếng Việt, tỷ lệ 1,25. Cắt từ 1280 × 720 xuống 990 × 550 tại (245, 90). Ảnh 41.562 byte khớp mã băm. Bước duyệt ngoại tuyến không có yêu cầu mạng. Cắt riêng không cho phép xuất ảnh.

[Thử trong năm phút](https://github.com/digitopvn/clarkcant/issues/993#issuecomment-7881061501). Dùng dịch vụ thử trên máy và tài khoản tạm. Hai ca cấp quyền chưa có hiệu lực hoặc hết hiệu lực chạm hạn 30 giây trong lượt đầu. Cả hai qua khi chạy riêng. Lượt kế tiếp đạt 94/94 trong 196,77 giây với cùng giới hạn. Bản dựng và 15 quy tắc đều đạt. Khi `main` cập nhật, [CI của bản trước](https://github.com/digitopvn/clarkcant/actions/runs/50583334293) bị hủy ở phần Windows. [CI của bản mới](https://github.com/digitopvn/clarkcant/actions/runs/50584437736) có cả hai thay đổi và đã đạt.

## M1 và M5 · Tắt tiếng trả lời

[#1001](https://github.com/digitopvn/clarkcant/pull/1001) đã vào `main` tại `1462c00a`. [Hướng dẫn thử trong năm phút](https://github.com/digitopvn/clarkcant/issues/1000#issuecomment-7881461706). Trên Chromium có thể giữ micro và đọc phản hồi trong khi tắt tiếng Clark. Trước đây chỉ có thể ngắt phần đang phát. Khi bật lại, không phát bù. Sau khi gộp đã chạy lại bản dựng web, 144 kiểm thử client và năm ca trình duyệt trong 32,9 giây. Nguồn âm thanh tổng hợp và dịch vụ thử có kiểm soát chưa chứng minh kết quả trên loa và micro thật.

## M0 và M2 · Khả năng tương thích của Pi

[#1006](https://github.com/digitopvn/clarkcant/pull/1006) đã đưa Pi SDK 1.10.0 vào `main` tại `107860ea`. Kiểm tra bằng SDK thật phát hiện [công cụ MCP ngoài phạm vi](https://github.com/digitopvn/clarkcant/issues/1002#issuecomment-7881540629). Đã thử ba kiểu danh sách sau khi sửa, bao gồm cho phép riêng một tài nguyên. Trên bản tích hợp, 191 kiểm thử bộ chuyển đổi đạt. [Bản ghi sau khi gộp](https://github.com/digitopvn/clarkcant/issues/1002#issuecomment-7881758330) có cả bản dựng và tác vụ sửa qua giọng nói. [#1011](https://github.com/digitopvn/clarkcant/pull/1011) đã gộp tại `89a84c89`. Bản tích hợp chạy lại lệnh của tiện ích trong phiên Pi cách ly. Hai lần gọi `ctx.reload` thay đúng phiên xử lý, từ chối ngữ cảnh hết hạn. Cả chín bước đạt khi có lượt gọi DeepSeek thật.

## M1 · Chọn mô hình thoại và hỏi tiến độ

[#1013](https://github.com/digitopvn/clarkcant/pull/1013) tại `5d982af1` chọn `gemini-live-1`. [Đối chiếu hai mô hình](https://github.com/digitopvn/clarkcant/blob/5d982af1d48d399514a000149b931c6a24980b05/plans/261216-783-voice-first-workspace/reports/live-model-comparison.md) ghi 4/4 lượt Chromium mở đúng thẻ AI. Qua gateway thật, p95 từ cuối tệp đến âm thanh trên bốn lượt mỗi mô hình là 2.576 ms và 3.077 ms. Vẫn vượt ngưỡng. Thử quay lại `gemini-3.8-live` trên một câu tiếng Anh cho đúng một lần gọi host, không có lệnh hoặc tệp thay đổi, 6.365 ms đến âm thanh. Trường hợp cả hai nghe sai “à không” cần được kiểm tra trước khi giao việc.

Thử riêng #767 trên bản kết hợp `e29c98d6`, Windows, SQLite tạm và một việc đo âm thanh đang chạy trên máy. Không cấu hình Pi trong phép thử này. Trước khi sửa đường đọc, đã có mẫu phụ đề đúng nhưng tiếng trả lời lại hứa theo dõi. Sau khi sửa, không đặt biến chọn mô hình hoặc bộ nhận dạng. Hỏi “Đang làm tới đâu rồi?” và “How is the work going?” trong hai phiên. Nghe lại cả hai bản ghi xác nhận “Có một việc đang chạy.” và “One job is running.” Máy phát tiếng sau 2.282 và 2.484 ms tính từ cuối lời ước tính. Từ bản chép lời cuối đến phụ đề trả lời mất 0,1 ms mỗi lượt. Không có việc, lệnh, xác nhận hay tác động mới. Việc ban đầu vẫn chạy. Hai câu tổng hợp chưa xác nhận độ chính xác khi nhiều tác nhân đang làm việc.

## M5 · Kích thước cửa sổ và ghim

Sau [#1004](https://github.com/digitopvn/clarkcant/pull/1004) và [#1008](https://github.com/digitopvn/clarkcant/pull/1008), kiểm tra lại bằng Electron 44.3.0 trên Windows, tỉ lệ 150% và một màn hình. Không còn tích lũy sai lệch sau 18 lần chuyển chế độ. Yêu cầu ghim bị từ chối trong toàn màn hình không làm cửa sổ tự ghim sau khi khôi phục. [Kết quả trên main](https://github.com/digitopvn/clarkcant/issues/1005#issuecomment-7882088388) tại `de11b929` có 319 bài đạt và hai bài bỏ qua. [#1012](https://github.com/digitopvn/clarkcant/pull/1012) tại `ef5494ad` thêm đường mở Cài đặt từ Orb. Cả 42 ca trình duyệt dùng cầu nối desktop đều đạt mà không thử lại. Cần kiểm tra thêm cửa sổ thật trên các hệ điều hành khác.

## Điều kiện còn mở

- [#983](https://github.com/digitopvn/clarkcant/issues/983#issuecomment-7880084016) đã qua tám ca duyệt vùng trên Chromium. Sáu phần CI của bản `4b591045` ghi 626 ca đạt, sáu bỏ qua và một ca cần chạy lại về thông báo. Đã xử lý lỗi này trong [#995](https://github.com/digitopvn/clarkcant/issues/995).
- [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành. Kiểm tra quyền trước khi giao tác vụ, khi đổi mô hình và khi người dùng sửa ý. Bảo toàn luồng chờ công cụ của yêu cầu sửa mã chung.
- [#800](https://github.com/digitopvn/clarkcant/issues/800) cần phiên dashboard có quyền, kiểm tra đúng vùng ảnh đã duyệt, chụp lại không có thanh bên và xác minh README trên dự án khác. [#993](https://github.com/digitopvn/clarkcant/issues/993) chỉ xử lý vùng ảnh trong bước duyệt riêng.
