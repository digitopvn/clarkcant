# Kiểm thử giọng nói với nhà cung cấp thật

> [English](voice-live-provider.md) · Tiếng Việt

[Bộ kiểm thử Playwright](../apps/web/e2e/voice-live-provider.spec.ts) có hai chế độ. Bài kiểm thử qua mic kiểm tra yêu cầu của [#218](https://github.com/digitopvn/clarkcant/issues/218). Hai bài kiểm thử bằng văn bản kiểm tra cách tác nhân xử lý câu nói sau khi nhận dạng. Cả hai chế độ đều gọi dịch vụ thật và có thể phát sinh phí.

## Trước khi chạy

Chạy từ thư mục gốc của kho mã sau khi cài các thư viện đúng phiên bản đã ghim và Chromium của Playwright. Đặt các biến môi trường sau trong tiến trình chạy Playwright.

- `GEMINI_API_KEY` phải có quyền truy cập Gemini Live. Bộ kiểm thử sẽ bỏ qua các bài này nếu biến bị trống hoặc `CC_LIVE_PROVIDER_TEST` khác `1`.
- Đặt `CC_MODEL_PROVIDER` và `CC_MODEL_ID` để chọn mô hình hội thoại có thể gọi công cụ. Cung cấp cả thông tin xác thực cho mô hình này. Nhà cung cấp `google` có thể dùng chung khóa Gemini. Gemini Live xử lý lời nói và mô hình hội thoại quyết định có gọi `control_app` hay không.

[Cấu hình](../playwright.config.ts) tạo lại thư mục `.data/e2e` mỗi khi khởi động. Khi kiểm thử qua mic, máy chạy bỏ qua `.env`, tắt chế độ giả lập giọng nói và mô hình, đồng thời tắt đường dẫn chèn văn bản. Mặc định, Live nhận dạng lời nói. Tránh để lộ khóa trong lịch sử dòng lệnh.

## Chạy bài kiểm thử qua mic

Dùng một tệp WAV PCM ngắn nằm ngoài kho mã mà bạn được phép gửi cho nhà cung cấp. Chừa một khoảng lặng ngắn trước và sau một yêu cầu duy nhất. Dùng câu đầy đủ có nhắc đến **Cài đặt** và thẻ **AI** để [bộ đối chiếu lệnh](../packages/core/src/app-intents.ts) chuyển yêu cầu cho tác nhân. Ví dụ, “Bạn giúp tôi mở ngay phần cài đặt ở thẻ AI và định tuyến nhé.” Câu tương đương bằng tiếng Anh là “Could you please open Settings on the AI tab for me?”

Trong PowerShell, chạy các lệnh sau với đường dẫn tuyệt đối đến tệp WAV.

```powershell
$env:CC_LIVE_PROVIDER_TEST = "1"
$env:CC_LIVE_PROVIDER = "1"
$env:CC_LIVE_VOICE_WAV = (Resolve-Path "D:\audio\settings-ai.wav").Path
ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "microphone audio"
```

Trong trình dòng lệnh POSIX, dùng lệnh tương đương sau.

```sh
CC_LIVE_PROVIDER_TEST=1 CC_LIVE_PROVIDER=1 CC_LIVE_VOICE_WAV=/path/to/settings-ai.wav \
  ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "microphone audio"
```

Chromium phát tệp một lần qua bộ thu âm của trình duyệt. Bài kiểm thử theo dõi tín hiệu âm thanh khác không trên `/voice`, một đoạn lời nói đang được nhận dạng và câu yêu cầu mở Cài đặt mà bộ đối chiếu lệnh không tự xử lý. Bài kiểm thử chỉ đạt khi tác nhân phát quyết định `settings.tab` cho thẻ `ai` kèm `controlId`, giao diện hiển thị thẻ AI đang được chọn và nút chạy chấp nhận báo cáo `ran: true` từ trang với đúng mã đó. [Công cụ](../apps/runtime/src/node-tools.ts) dùng báo cáo này để trả kết quả `done`.

### Dừng khi đang kết nối rồi mở lại ngay

Khi thử mở Cài đặt qua mic, đặt `CC_LIVE_VOICE_RESTART=1`. Phép thử này kết nối thêm một lần với nhà cung cấp và có thể phát sinh phí. Trình duyệt kết thúc lần đầu sau khi gửi thông tin xác thực. Kết nối phải đóng trước khi nhận tín hiệu sẵn sàng hoặc gửi âm thanh từ mic và không tạo tin nhắn của người dùng. Sau đó, trình duyệt mở lại chế độ thoại và phải hoàn thành cùng yêu cầu mở Cài đặt. Nếu kết nối đầu tiên đã sẵn sàng trước khi bấm kết thúc, lượt chạy đó chưa kiểm chứng được việc hủy trong lúc kết nối. Hãy bỏ biến này sau khi thử.

## Đo thời gian cho một lượt nói đã ghi âm

Đặt thêm `CC_LIVE_VOICE_TIMING=1` khi thử mic, tệp hoặc ảnh. Dùng bản ghi ít tạp âm và chỉ chứa một yêu cầu. Để thử bộ nhận dạng riêng, đặt `CC_LIVE_VOICE_RECOGNIZER=gemini-transcribe` rồi kiểm tra nhật ký nhận dạng để biết dịch vụ nào thực sự xử lý âm thanh. Để so sánh cách chọn công cụ, chạy lại cùng bản ghi trong phiên mới với `CLARKCANT_TOOL_DISCLOSURE=progressive`. Bỏ các biến này sau khi so sánh.

Các số đo trong `msFromOpenAttempt` bắt đầu ngay trước khi Playwright bấm nút thoại. Chúng cho biết lúc trình duyệt gửi xác thực qua kết nối thoại, nhận tín hiệu sẵn sàng, gửi khối âm thanh đầu tiên, gửi khối đầu tiên vượt ngưỡng và nhận bản chép tạm đầu tiên nếu có. Các mốc còn lại là thời điểm ước tính người dùng dứt lời và lúc nhận bản chép cuối. Khoảng này bao gồm cả thời gian chuẩn bị cuộc gọi trong trình duyệt và đoạn im lặng trong bản ghi. Khi thử dừng rồi mở lại, bộ đo chỉ tính lần mở thứ hai.

[Bộ đo](../apps/web/e2e/voice-turn-timing.ts) ước tính lúc dứt lời từ mẫu PCM16 cuối cùng có biên độ tuyệt đối ít nhất 256, trừ phần im lặng ở cuối khối âm thanh 16 kHz. Tạp âm có thể làm lệch mốc này. Dòng `Voice timing` ghi số mili giây từ mốc đó đến bản chép lời cuối, xác nhận thao tác hoặc biên nhận tệp, văn bản trả lời cuối và khối âm thanh phản hồi đầu tiên vượt cùng ngưỡng sau văn bản đó. Với tệp và ảnh, bộ đo còn ghi thời điểm đầu tiên nội dung trả lời khớp yêu cầu. Phép đo thất bại nếu có nhiều lượt, thiếu âm thanh hoặc biên nhận không khớp.

Biên nhận tệp chỉ cho biết thời điểm nhận dữ liệu. Âm thanh đến kết nối chưa cho biết loa phát lúc nào hay câu trả lời có hữu ích hay không. [Đợt thử với người thật](https://github.com/digitopvn/clarkcant/issues/796) vẫn cần đo riêng âm thanh phát ra và đánh giá nội dung.

## Kiểm tra câu trả lời đến sớm

Có lúc câu trả lời bằng chữ đã hiện ra trong khi Gemini vẫn đang tạo âm thanh mà Clark không yêu cầu. Clark bỏ phần âm thanh đó và chờ lượt này kết thúc rồi mới yêu cầu Gemini đọc câu trả lời mới nhất. Kiểm tra xem bạn có nghe đúng mỗi câu trả lời đó không. Thử hỏi câu mới khi câu trước vẫn còn chờ đọc. Kiểm tra nội dung câu trước còn trong cuộc trò chuyện và Clark bỏ qua phần đọc đang chờ. Kết thúc phiên rồi mở phiên khác để kiểm tra xem có tiếng từ phiên trước hay không.

Khi micro và loa dùng chung kết nối, [bộ điều hợp](../packages/voice-adapters/src/provider.ts) có thể báo còn âm thanh của lượt trước ngay cả khi chưa nhận được khung đầu tiên. [Cổng giọng nói](../apps/runtime/src/voice-session.ts) chỉ giữ tối đa một câu chờ đọc. Nếu hết 30 giây mà vẫn chưa xác định được lượt trước đã kết thúc, Clark bỏ qua phần đọc và giữ lại nội dung bằng chữ. Việc bạn cất tiếng, ngắt lời hoặc kết thúc phiên có thể khiến Clark bỏ phần đọc đó sớm hơn.

Khi dùng bộ nhận dạng riêng, âm thanh micro đi qua hai kết nối. Nếu Live báo có người nói muộn, kể cả khi thông báo đến cùng khung âm thanh đầu tiên, Clark bỏ phần âm thanh chưa rõ nguồn. Bạn có thể thấy câu trả lời mà không nghe được. Hãy kiểm tra xem câu trả lời tiếp theo vẫn phát được.

Chỉ nhận được một khung âm thanh chưa đủ để xác nhận loa đã phát đúng lời. Khi đo độ trễ, hãy ghi cả thời điểm có câu trả lời hoàn chỉnh bằng chữ và thời điểm nhận khung âm thanh đầu tiên. Tính cả thời gian chờ lượt trước kết thúc.

## Ngắt tiếng khi Clark đang đọc câu hỏi

Trong lúc Clark đọc câu hỏi, chỉ nói “dừng” hoặc “stop”. Kiểm tra âm thanh đã ngắt và câu hỏi vẫn đang chờ. Sau đó trả lời câu hỏi và kiểm tra câu trả lời chỉ được ghi nhận một lần. Lệnh ngắt tiếng phải giữ nguyên các tác vụ đang chạy. Để kiểm tra riêng hành vi này, cho hai tác vụ chạy đồng thời rồi xem lại cả hai trạng thái sau khi ngắt tiếng. Ghi nguồn âm thanh, thiết bị, thời gian đến khi loa im và kết quả từng tác vụ. Kiểm thử tự động tại cổng giọng nói chưa đo độ trễ của loa.

## Hỏi về tệp đã chọn

Giữ cấu hình mic ở trên và đổi tệp WAV. Hãy nói “Hãy đọc tệp đính kèm và trả lời chính xác mã kiểm tra trong đó.” Đổi bộ lọc thành `--grep "spoken file question"`. Bài kiểm thử tải lên tệp văn bản chứa mã ngẫu nhiên mới, phát câu hỏi qua mic, chờ xác nhận đã lưu rồi kiểm tra mã trong câu trả lời trước và sau khi tải lại trang. Nhà cung cấp mô hình nhận nội dung tệp. Bản ghi âm không có đáp án. Chạy riêng từng bài kiểm thử mic với bản ghi phù hợp.

## Kiểm tra thứ tự bốn ảnh chụp

Giữ cấu hình mic và dùng một tệp WAV có đúng một câu như “Bạn hãy liệt kê chính xác tên bốn ảnh đính kèm theo đúng thứ tự tôi đã chọn.” Đặt `CC_LIVE_SCREENSHOTS=1` riêng cho lần chạy này và dùng `--grep "four spoken"`. Biến này cho phép gửi bốn ảnh chụp màn hình trống của ứng dụng kiểm thử từ bộ nhớ cùng yêu cầu đến mô hình thật. Bỏ biến sau khi chạy.

Bài kiểm thử đặt tên ngẫu nhiên, đưa ảnh thứ hai lên đầu rồi phát câu nói. Bài kiểm thử đối chiếu bốn mã tệp với một biên nhận lưu, kiểm tra chính xác tên theo thứ tự đã sửa trong câu trả lời và kiểm tra bản nháp gõ riêng. Sau khi tải lại, kết quả phải có đúng một lượt người dùng, đủ tên và kích thước ảnh đã giải mã theo thứ tự đã chọn, cùng câu trả lời như trước. Câu thứ hai có thể tạo lượt mới. Bài này kiểm tra tên và thứ tự, chưa đánh giá khả năng hiểu nội dung ảnh hay truy cập trình quản lý tệp của hệ điều hành.

## Chọn hai tệp trong khi nói

Giữ cờ cho phép gửi ảnh chụp, đặt `CC_LIVE_PICKS=1` rồi chạy với `--grep "two picks"`. Dùng bản ghi có
một câu dài ít nhất bốn giây, chẳng hạn “Bạn hãy liệt kê chính xác tên của hai ảnh tôi vừa chọn theo đúng
thứ tự tôi đã chọn.” Bài kiểm thử tải bốn ảnh lên máy cục bộ, chọn ảnh thứ tư rồi ảnh đầu khi đang gửi
âm thanh và đưa con trỏ sang ảnh khác trước khi có bản chép lời. Bài kiểm tra đối chiếu vị trí hai lần chọn
trên luồng âm thanh, thứ tự trong biên nhận, câu trả lời, hai tệp còn lại và hội thoại khi tải lại trang.
Bỏ cả hai cờ sau khi chạy.

Dùng hội thoại không có lệnh hay tác vụ đang chờ duyệt. Node kiểm tra lại trước khi dùng tệp.
Dùng bản ghi nói liền mạch để cả hai lần bấm tự động đều nằm cách xa đầu và cuối đoạn nói. Node chuyển
mốc bắt đầu và kết thúc do nhà cung cấp báo thành vị trí mẫu âm thanh 16 kHz. Ngay cả khi bấm trước lúc
ngừng nói, thao tác vẫn có thể bị từ chối nếu khối âm thanh kế tiếp kéo dài quá mốc kết thúc. Khi thiếu mốc
hoặc mốc không rõ ràng, bài kiểm thử sẽ không đạt. Hãy kiểm tra xem ứng dụng có báo mã
`VOICE_ATTACHMENTS_UNAVAILABLE`, không gửi biên nhận lưu và vẫn giữ cả bốn tệp trong ô soạn tin hay không.
Bài này chỉ kiểm tra thao tác bấm nút, chưa xác định thời điểm của từng từ hay từng câu và chưa chứng minh
Clark hiểu thao tác chỉ vào các đối tượng khác.

## Chỉ chạy hai bài kiểm thử bằng văn bản

Giữ `CC_LIVE_PROVIDER_TEST=1`, bỏ biến `CC_LIVE_VOICE_WAV`, rồi chạy `ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "injected"`. Trong PowerShell, dùng `Remove-Item Env:CC_LIVE_VOICE_WAV` để bỏ đường dẫn. Hai bài này gửi câu hoàn chỉnh đến `POST /voice-live/utterance` rồi so sánh kết quả mở Cài đặt và về màn hình chính với kết quả khi bấm nút. Cách này bỏ qua bước nhận dạng giọng nói. Hãy bỏ các biến kích hoạt kiểm thử trực tiếp trước khi chạy bộ kiểm thử khác.

## Ghi nhận kết quả

Kiểm tra số bài đã đạt. Bài bị bỏ qua không cung cấp bằng chứng. Ghi ngày chạy, kết quả và nguồn âm thanh (giọng người hoặc giọng tổng hợp) vào [V17](conformance-traceability.md), tách riêng với kết quả giả lập. Mic phát từ tệp không kiểm tra được chất lượng mic vật lý. Giọng tổng hợp chỉ giúp kiểm tra nhanh luồng xử lý và không thể chứng minh độ chính xác trên nhiều người nói.

Bộ kiểm thử trực tiếp tắt tính năng tự động chụp màn hình, ghi vết và quay video. Dữ liệu hội thoại trên nút kiểm thử là dữ liệu riêng tư. Không đưa khóa, URL chứa mã xác thực, bản ghi âm, bản chép lời hay ảnh chụp trang vào báo cáo hoặc commit.
