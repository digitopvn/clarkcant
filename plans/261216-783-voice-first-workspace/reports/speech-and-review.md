# Kiểm tra câu nói, bản nháp và đích thao tác

Ngày 18/12/2026, bản tích hợp đã bỏ việc tự chốt câu sau 400 ms và dừng nhận dạng khi văn bản vượt giới hạn. Các lần thử này chưa xác nhận p95 giọng nói hoặc quyền phát hành. [Ma trận nghiệm thu](../verification.md) vẫn giữ mở 20 tình huống.

## M1 · Ngừng nói, đính chính và trả lời

Dùng Node 22.19 trở lên trong dòng 22 hoặc Node 24, chạy `corepack pnpm install --frozen-lockfile` rồi `corepack pnpm dev:desktop`. Dùng hồ sơ thử đã cấu hình giọng nói. [Hướng dẫn chạy với nhà cung cấp](../../../docs/voice-live-provider.vi.md) nêu cách tách bản ghi tổng hợp và dữ liệu có đồng ý.

### Thử trong năm phút

1. Nói “Mở cài đặt AI”. Kiểm tra đúng thẻ, đóng Cài đặt rồi thử “Open AI settings”. Không có lệnh mở thứ hai do ngừng nói giữa chừng.
2. Nói một yêu cầu vô hại có phần đính chính. Ngừng một chút trước khi nói tiếp. Chữ đang hiện có thể thay đổi. Nếu nhận dạng đã chốt một câu riêng, xem lịch sử trước khi lặp lại.
3. Nếu giọng nói bị ngắt khi câu còn dở, hãy nói lại đầy đủ theo thông báo. Nếu bản chép quá dài, mở phiên thoại mới rồi nói ngắn gọn hơn, giữ cả ý sửa lại. Phiên chỉnh ảnh không được đổi bản xem trước vì một câu bị cắt.
4. Trong phiên thử không có việc chưa lưu, nói “Quit the app”. Chờ Clark hỏi xác nhận rồi nói “No”. Cửa sổ phải còn mở.

### Số đo trên Chromium, Windows

Mỗi dòng là một lần mở đúng mục AI bằng WAV tổng hợp qua mic trình duyệt, Gemini và DeepSeek Flash. Đơn vị là mili giây từ thời điểm dứt lời ước tính. “Trang” là lúc máy chủ nhận xác nhận của trình duyệt. “Âm thanh” là khung trả về đầu tiên, chưa đo lúc người nghe hiểu được câu.

| Bản | Đầu vào | Chốt câu | Trang | Âm thanh |
| --- | --- | ---: | ---: | ---: |
| Trước khi bỏ bộ đếm | Live tiếng Anh | 1.171 | 33.244 | 35.955 |
| [#952](https://github.com/digitopvn/clarkcant/issues/951#issuecomment-7826349216) `5049195d` | Live tiếng Anh | 4.643 | 11.962 | 14.687 |
| #952 | Nhận dạng riêng tiếng Việt | 1.583 | 9.246 | 12.137 |
| [#955](https://github.com/digitopvn/clarkcant/issues/953#issuecomment-7826640261) `3f44e662` | Live tiếng Anh | 3.454 | 10.038 | 12.527 |
| #955 | Nhận dạng riêng tiếng Việt | 1.465 | 8.381 | 11.113 |

Không thể quy mức chênh cho một bản sửa. Mạng, thời điểm gọi dịch vụ và tải máy khác nhau. Còn thiếu đo CPU, bộ nhớ, chi phí đầy đủ và nhóm người nói thật. Cả hai lượt mới nhất đều mất hơn 8 giây để xác nhận kết quả trên trang.

- [#951](https://github.com/digitopvn/clarkcant/issues/951) đã sửa tình huống bản chép tạm “đồng ý” đi tới hàm xử lý dù chưa có kết thúc câu. Bộ nhận dạng riêng có thể nối lại lời nói, nhưng hết thời gian chờ không được tự phê duyệt hay giao việc. [Hướng dẫn](https://staging.clarkcant.cc/vi/docs/#unfinished-speech).
- [#953](https://github.com/digitopvn/clarkcant/issues/953) đã ngăn việc bỏ phần đính chính sau 8.000 đơn vị UTF-16. Câu thử 8.013 đơn vị từng biến từ yêu cầu cần làm rõ thành lệnh hoàn tác. Đã thử đúng giới hạn, cách nối qua nhiều lượt, nhận dạng lại và đoạn trống. [Cách khôi phục](https://staging.clarkcant.cc/vi/docs/#long-speech).
- Các ca lỗi dùng sự kiện nhà cung cấp có kiểm soát. Không phê duyệt tác vụ thật. [Kiểm tra #952](https://github.com/digitopvn/clarkcant/pull/952#issuecomment-7826078728) đạt 10.182 ca, [kiểm tra #955](https://github.com/digitopvn/clarkcant/pull/955#issuecomment-7826527709) đạt 10.197 ca. Mỗi lượt bỏ qua 40, còn một mục chưa triển khai. Sau gộp đã chạy lại 565 và 765 ca tương ứng cùng 15 kiểm tra quy tắc, bản dựng và hai lượt thử giọng nói mỗi bản. Vite vẫn cảnh báo gói lớn.

### Một câu trả lời thuộc về câu hỏi nào

[#959](https://github.com/digitopvn/clarkcant/issues/954#issuecomment-7827521144) `e0dd0ead` ràng buộc câu trả lời với câu hỏi đang chờ lúc nhà cung cấp báo bắt đầu nói hoặc khi nhận được những từ đầu tiên. Các ca có kiểm soát từng cho phép thoát, ghim tiện ích hoặc trả lời câu hỏi cũ khi lời nói đến sớm. Sau bản sửa, cần chờ câu hỏi mới rồi trả lời lại. Nếu tín hiệu chồng nhau, có thể cần mở lại phiên thoại. [Hướng dẫn](https://staging.clarkcant.cc/vi/docs/#current-voice-question) đã có trên staging.

Trên bản gộp, 930 kiểm thử trong 17 tệp, 15 quy tắc và bản dựng web đạt. Hai lượt Chromium với WAV tổng hợp “Quit the app”, khoảng lặng rồi “No” đều để cửa sổ mở và không cấp lệnh thoát. Từ khi nhận bản chép cuối tới câu hỏi và từ bản chép câu trả lời tới kết quả từ chối lần lượt là 8 và 3 ms với Gemini 3.8 Live, 7 và 4 ms với Gemini 3.5 Transcribe Live. Các khoảng này chưa tính thời gian nhận dạng. Trong quá trình phát triển có một lượt Live hết thời gian chờ câu cuối. Chưa rõ nguyên nhân.

## M2 · Chọn đúng thư mục

[#945](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7824744733) `3dfebde4` giới hạn lượng siêu dữ liệu Git đọc khi tìm dự án. [#948](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7825252056) `0ec5cb80` từ chối tên gần giống, đích chưa xác minh và đường dẫn hiển thị trùng nhau. Đã kiểm tra 333 ca và một lần mở terminal đúng đích. Cách thử là yêu cầu “Mở terminal trong dự án Archive” khi chỉ có dự án thử `Archive-notes`, sau đó dùng đúng tên đầy đủ trong tin mới. Chỉ lần sau mới được mở terminal qua cơ chế tra cứu. Vẫn thiếu giới hạn độc lập cho việc thực thi shell ở [#868](https://github.com/digitopvn/clarkcant/issues/868). [Sự cố ở bộ thử](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7798381685) tiếp tục chặn phát hành.

## M2 · Kiểm tra lại bản nháp

[#957](https://github.com/digitopvn/clarkcant/issues/956#issuecomment-7827055968) `2b56143f` đã tách thông báo về lần kiểm tra README gần nhất khỏi kết quả so sánh Git mới. Trong kho thử có bản nháp A, sửa README thành B rồi kiểm tra lại. Thẻ phải ẩn nội dung sửa, ảnh và Hoàn tác. Khôi phục đúng A và chỉ bấm “Đối chiếu phiên bản Git”. Thẻ giải thích bước “Kiểm tra lại README” để hiện các hành động hợp lệ. Nếu chỉ đổi commit, bản nháp vẫn mất hiệu lực dù mã băm phần thay đổi giống nhau.

Đã kiểm tra trên Chromium bằng tiếng Anh và tiếng Việt ở 390 và 1.280 px với bàn phím và chạm mô phỏng. Mỗi phiên ghi một lần vào bản sao, thư mục gốc sạch. Còn thiếu tác nhân lập trình thứ hai đánh giá bản B độc lập ở UX-15.

## M3 · Phản hồi khi chọn ảnh

[Trên `3f44e662`](https://github.com/digitopvn/clarkcant/issues/797#issuecomment-7826945063), đã đo 243 lần kích hoạt bằng chuột, bàn phím và chạm mô phỏng trong Chromium 153 trên Windows. Tính từ sự kiện bấm đến khung hình thứ hai liên tiếp có dấu chọn và đúng tên tệp, thấy được và nhận được thao tác. Nếu chỉ đợi hai khung hình sau thay đổi DOM, 10 trong 123 lần đổi thứ tự vẫn có độ mờ bằng 0. Chưa tính thời gian trước sự kiện bấm hay quét màn hình phần cứng.

| Thao tác | Số lần cho mỗi cách nhập | p95 chuột | p95 bàn phím | p95 chạm |
| --- | ---: | ---: | ---: | ---: |
| Chọn khi nói, UX-18 | 40 | 30,8 ms | 27,8 ms | 49,1 ms |
| Đổi thứ tự, UX-17 | 41 | 48,4 ms | 57,7 ms | 63,8 ms |

Dùng bốn ảnh khác nhau theo thứ tự C, B, D, A. Chọn A, chọn D, bỏ D, chọn B, rồi rê chuột qua C. Chỉ A và B được dùng theo đúng thứ tự. Với khay tệp, đưa B lên đầu rồi gửi đủ bốn ảnh. Sáu phiên có sáu biên nhận đúng đích sau tải lại. Cả 24 lượt đối chiếu tệp gốc đều khớp từng byte. Dịch vụ giọng nói và mô hình thử chạy cục bộ. Chưa có kết quả người dùng thật, màn hình cảm ứng thật hay độ chính xác theo nhóm.

## M4 · Từ ảnh công khai đến README

Kiểm tra `gh auth status` và quyền đọc kho công khai. Nếu máy thiếu Chromium cho Playwright, chạy `corepack pnpm exec playwright install chromium`. Chạy `corepack pnpm build`, rồi `node tools/probe-public-readme.mjs mrgoonie/multix-cli --capture-and-undo`. Thử lại với `vitest-dev/vitest`. [Hướng dẫn ba câu nói](voice-capture-and-stop.md) nêu điều kiện và bước kiểm tra ảnh, sắp xếp, đính kèm, tải lại và hoàn tác. Không cần cấp cho tác nhân URL hay tọa độ từng ảnh.

| Bản | Quan sát |
| --- | --- |
| [#946](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7824752332) `37a9061f` | Multix hoàn tất bằng ba tệp WAV trong 95,36 giây, gõ trong 76,86 giây. Mã băm ảnh trùng nhau. |
| [#949](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7825755093) `72e37d0a` | Vitest lấy được ảnh thứ hai từ trang hướng dẫn cùng nguồn đã được cho phép khi trang đầu báo 404. Lần đánh vần thành “Vite” không tạo việc. Trên bản gộp, có một lần tệp WAV thứ ba không tạo bản nháp. Lần chạy lại đến hoàn tác mất 115,39 giây. |
| [#950](https://github.com/digitopvn/clarkcant/issues/800#issuecomment-7825832925) `fa458e9e` | Ảnh Multix chụp lại tăng từ 593 × 546 lên 609 × 578. Trong README ở 390 và 1.280 px, số hàng trống dưới dòng cuối tăng từ 0 và 1 lên 8 và 16. Lượt gõ qua Chromium mất 55,62 giây với Multix và 82,04 giây với Vitest, gồm cả hoàn tác. |

Chưa xác minh ảnh dashboard đã đăng nhập, chủ tài khoản duyệt vùng riêng tư, chuyển máy giữa chừng hoặc đường chụp gốc của hệ điều hành. Không dùng thành công ở trang hướng dẫn thay cho dashboard.
