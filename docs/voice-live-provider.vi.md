# Kiểm thử giọng nói với nhà cung cấp thật

> [English](voice-live-provider.md) · Tiếng Việt

[Bộ kiểm thử Playwright](../apps/web/e2e/voice-live-provider.spec.ts) có hai chế độ. Bài kiểm thử qua mic kiểm tra yêu cầu của [#218](https://github.com/digitopvn/clarkcant/issues/218). Hai bài kiểm thử bằng văn bản kiểm tra cách tác nhân xử lý câu nói sau khi nhận dạng. Cả hai chế độ đều gọi dịch vụ thật và có thể phát sinh phí.

## Nghe thử giọng đã lưu

Trong Cài đặt, chọn giọng ở mục Thiết bị và giọng nói. Hãy kết thúc phiên thoại đang mở trước khi nghe thử.
Bấm lại cùng nút để dừng phát mẫu. Phiên thoại tiếp theo dùng giọng mới.
Để kiểm thử với khóa Gemini đã cấu hình, đặt `CC_LIVE_PROVIDER_TEST=1`, bỏ biến `CC_LIVE_VOICE_WAV`
và chạy `ak host gate -- corepack pnpm exec playwright test voice-live-provider --grep "Settings previews"`.
Lệnh tạo lại `.data/e2e`, yêu cầu hai mẫu thật và có thể phát sinh phí. Bài kiểm thử xác nhận mẫu có âm thanh,
phát và dừng được, lựa chọn còn sau khi tải lại, không gửi âm thanh từ mic và không tạo tin nhắn.

## Phản hồi bằng giọng nói và đổi trang cần mở

Clark đáp ngắn để bạn biết đã nghe yêu cầu trong lúc chờ kết quả. Khi dịch vụ nhận dạng báo có khoảng nghỉ và đã gửi bản chép tạm, Clark có thể lên tiếng trước khi có bản chép cuối. Khoảng nghỉ không khởi chạy tác vụ hay xác nhận cấp quyền. Nếu trả lời ngay được, chẳng hạn khi bạn hỏi tiến độ, Clark có thể nói thẳng kết quả. Bạn có thể ngắt lời để dừng phát âm thanh. Câu xác nhận dùng giọng đã chọn, có thể tốn thêm hạn mức của nhà cung cấp và không được lưu thành tin nhắn trong hội thoại.

Thử nói “Mở Google lên đi” hoặc “website Google đi”, rồi nói “À không, Facebook đi” trong lúc Clark đang xử lý. Khi bạn yêu cầu trực tiếp trên máy, Clark dùng [địa chỉ trang chủ đã biết](../apps/runtime/src/voice-website-request.ts) và chính sách chạy lệnh hiện có để mở trang bằng trình duyệt mặc định. Nếu bạn đổi ý trước khi gửi lệnh, Clark sẽ thay đích. Clark không thể thu hồi lệnh đã gửi. Trình duyệt nhận lệnh chưa đủ để xác nhận trang đã tải được. Tác vụ trình duyệt chạy nền vẫn cần địa chỉ cụ thể. Với tên chưa biết, hãy cung cấp địa chỉ thật. Một câu “đúng rồi” sau địa chỉ do trợ lý gợi ý không mở rộng quyền truy cập.

## Chọn mô hình giọng nói

Node mặc định dùng `gemini-live-1`. Để so sánh trên cùng bản ghi, đặt `CC_VOICE_MODEL=gemini-4-live` trong môi trường của node hoặc Playwright rồi khởi động lại. Để quay về bản cũ, đặt `CC_VOICE_MODEL=gemini-3.8-live` nếu tài khoản còn hỗ trợ. Xóa biến này và khởi động lại để dùng mặc định. Clark giữ nguyên lựa chọn đã đặt. Nếu kết nối thất bại, hãy kiểm tra tài khoản và mô hình trước khi thử lại. Bộ nhận dạng giọng nói tùy chọn có cấu hình riêng.

Clark dùng hai kết nối riêng để nghe micro và đọc câu trả lời đã được host duyệt. Khi host điều phối phiên Live 1 hoặc 4, Clark yêu cầu phản hồi ngắn trên kết nối nghe để kết thúc lượt sớm. Phản hồi này có thể tốn token đầu ra. Clark bỏ cả âm thanh lẫn văn bản đó. Chỉ kết nối đọc mới phát câu trả lời của host. Hãy đối chiếu tên kỹ thuật với kết quả hiển thị. Xem [quyết định và giới hạn](research/adr-001-gemini-live-provider.md).

Khi Google gửi [thông báo GoAway](https://aistudio.google.com/docs/live-api/session-management), Clark vẫn có thể nhận lượt nói hoàn chỉnh cho tới hạn hợp lệ sớm nhất hoặc khi kết nối gặp lỗi. Clark bỏ qua âm thanh và lời chép đến muộn từ kết nối đó. Thông báo hoặc sự cố mất kết nối không biến câu đang nói dở thành lệnh hoàn chỉnh. Khi có lỗi, hãy kiểm tra xem Clark đã nhận việc nào trong cuộc trò chuyện trước khi mở lại chế độ thoại. Clark không tự gửi lại âm thanh từ micro.

Để đo thời gian chuẩn bị phát lời đáp, hãy khởi động máy chủ với `CC_VOICE_PREPARE_REPLY=1`. Khi bạn bắt đầu nói hoặc khi nhận những từ đầu tiên của bản chép tạm, Clark có thể mở sẵn một kết nối đọc và giữ tối đa năm giây nếu chưa dùng. Clark không gửi âm thanh micro hay bản chép tạm sang kết nối này. Mỗi kết nối chỉ được đọc một câu trả lời đã được máy chủ duyệt. Kết nối không dùng đến vẫn có thể tốn hạn mức. Thử lại cùng bản ghi khi bỏ biến này để so sánh số kết nối, lượt thất bại và thời gian đến âm thanh đầu tiên nghe được. Bỏ biến rồi khởi động lại để trở về chế độ mặc định chỉ kết nối khi cần đọc.

Để kiểm tra mức sử dụng trên máy, đặt `CC_VOICE_LOG_USAGE=1` trước khi khởi động máy chủ. Mỗi sự kiện thống kê từ Live có số liệu hợp lệ tạo một dòng `voice: usage` trên luồng lỗi chuẩn. Dòng này phân biệt kết nối micro và kết nối đọc, chỉ ghi số token đầu vào, đầu ra và tổng do dịch vụ cung cấp. Trường bị thiếu có nghĩa là chưa biết. Tổng có thể gồm ngữ cảnh trước đó hoặc các loại token khác. Không cộng các dòng để suy ra hóa đơn. Bỏ biến rồi khởi động lại để ngừng ghi các dòng này.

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

Khi Clark nói lời ghi nhận ngắn, máy chủ gắn `acknowledgement: true` vào bản chép lời của trợ lý và trạng thái `speaking` tương ứng. Trong `msFromEstimatedInputEnd`, hai trường `acknowledgementText` và `firstAcknowledgementPcmFrame` đo riêng phản hồi này. Cả hai có giá trị null nếu không có lời ghi nhận. Câu trả lời có thể hiện ra khi Clark vẫn đang đọc lời ghi nhận. Dựa vào trạng thái phát để nhận biết âm thanh theo sau. Chỉ câu trả lời mới được tính vào `finalReply` và `firstReturnPcmFrame`. Việc Clark nghe thấy yêu cầu không đồng nghĩa với việc đã hoàn thành tác vụ.

Biên nhận tệp chỉ cho biết thời điểm nhận dữ liệu. Âm thanh đến kết nối chưa cho biết loa phát lúc nào hay câu trả lời có hữu ích hay không. [Đợt thử với người thật](https://github.com/digitopvn/clarkcant/issues/796) vẫn cần đo riêng âm thanh phát ra và đánh giá nội dung.

## Kiểm tra các tên chỉ khác nhau ở chữ hoa và chữ thường

Với [#788](https://github.com/digitopvn/clarkcant/issues/788), hãy so sánh bản chép lời từ nhà cung cấp với kết quả xử lý trên máy trước khi thử lệnh. Trong một cuộc trò chuyện dùng riêng để kiểm thử, nhắc đến cả `getUserId` và `getUserID` bằng văn bản thường. Mở phiên thoại mới để [bộ từ vựng](../apps/runtime/src/voice-vocabulary.ts) ghi nhận các tên này. Hỏi một câu không yêu cầu thao tác, chẳng hạn “Đọc get user ID như thế nào?”

Nếu bộ nhận dạng trả về từng từ riêng và cả hai tên đều phù hợp, [bộ chuẩn hóa](../packages/voice-adapters/src/transcript-normalizer.ts) giữ nguyên cụm từ. Nếu giới hạn từ vựng khiến chỉ còn chỗ cho một tên, cả hai đều bị loại khỏi danh sách dùng để sửa. Nhà cung cấp cũng có thể trả về tên viết liền đã phân biệt hoa thường. Clark giữ nguyên cách viết đó. Ghi nhận riêng trường hợp này vì chữ hoa trong bản chép lời chưa đủ để xác định tệp hay tên mà người nói muốn chọn. Bài thử mở Cài đặt qua mic ở trên không kiểm tra tình huống này.

### Khi tên dự án bị nghe nhầm

Nếu câu nói tìm dự án không ra kết quả, hãy nói bạn muốn dự án nào: “Ý tôi là clarkcant”. Khi Clark đã kiểm tra rằng đúng
một dự án Git được phép có tên đó, cách viết vừa nghe được sẽ dùng được trong cuộc trò chuyện này, và yêu cầu cũ không
chạy lại. Câu trả lời gợi ý bước tiếp theo. Nói hoặc gõ “nhớ tên này” để dùng ở mọi cuộc trò chuyện trên máy này, “chỉ
nhớ tên này ở đây” để giữ riêng cho cuộc trò chuyện này, hoặc “quên tên này” để bỏ. Gợi ý không được trả lời sẽ tự hết
sau một ngày.

Bạn cứ nói hoặc gõ theo cách của mình. Ngay sau gợi ý, chỉ cần “ừ, nhớ đi”, “chỉ ở đây thôi” hoặc “quên đi”. Về sau, ở bất kỳ
cuộc trò chuyện nào, hãy nói kèm tên: “quên tên Clark Can”, “chỉ dùng tên Clark Can ở đây”. “Nhớ Clark Can là clarkcant” dạy
một tên mà không cần tìm dự án trước, còn “bạn nhớ những tên nào?” sẽ liệt kê các tên đó.

**Cài đặt → Bộ nhớ** liệt kê các tên này, kèm cuộc trò chuyện nơi mỗi tên được nghe và phạm vi áp dụng. Bạn có thể nghe
đọc tên khi máy có giọng cho ngôn ngữ của bạn, sửa cách viết hoặc phạm vi, dùng lại bản trước, hoặc quên tên đó. Tên có thể
chỉ hai dự án thì không đổi gì: Clark sẽ hỏi. Tên của một thư mục đã chuyển chỗ, bị thay hoặc không còn được phép sẽ không
có tác dụng cho tới khi đúng thư mục đó trở lại. Tên đã quên không được gợi ý lại từ lần nghe nhầm cũ, và tệp nhập vào
cũng không mang nó trở lại.

[Các bài kiểm thử](../apps/runtime/test/learned-names.spec.ts) dùng câu tiếng Việt và tiếng Anh viết sẵn. Chưa có số đo về
việc nhà cung cấp giọng nói thật nghe nhầm tên thường xuyên đến mức nào, và cách này sửa đúng được bao nhiêu với giọng nói thật.

### Đặt thêm tên gọi cho dự án

Nếu câu “Tìm dự án Đám Mây trên máy này” chưa xác định được một dự án, ngay ở tin nhắn kế tiếp
trong cùng cuộc trò chuyện, dùng `@` chọn một dự án Git đã xác minh. Gõ `nhớ dự án này là “Đám Mây”`
sau tên dự án rồi gửi riêng, không kèm tệp. Dùng đầy đủ tên vừa tìm. Clark kiểm tra lại lượt tra cứu
và kho Git trước khi lưu cách viết bạn đã nhập. Chỉ nói tên sẽ không tự lưu hoặc chạy lại yêu cầu cũ.

Trong cuộc trò chuyện trên máy, gõ `@` rồi chọn một dự án Git được phép từ danh sách gợi ý. Sau tên dự án
vừa chọn, gõ `thêm tên gọi Đám Mây`. Gửi riêng tin nhắn này. Clark lưu tên trong chỉ mục dự án trên máy.
Tên gọi có thể dùng để tra cứu và xác định dự án cho các thao tác sau này, kể cả hẹn giờ, và giúp nhận dạng
trong phiên thoại mới. Thư mục vẫn giữ nguyên tên và quyền truy cập. Hãy chọn tên có thể lưu trong lịch sử
hội thoại. Kết quả nhận dạng vẫn phụ thuộc vào nhà cung cấp.

Chọn lại dự án và gõ `xem tên gọi`. Tải lại trang rồi kiểm tra danh sách. Để hoàn tác, chọn dự án và gõ
`bỏ tên gọi Đám Mây` theo đúng cách viết trong danh sách. Việc gỡ tên có hiệu lực cho các lượt tra cứu sau
và giữ nguyên tin nhắn trước đó. Không thể thêm tên mà dự án khác trong chỉ mục đã dùng.

Nếu ổ lưu trữ ngắt kết nối trong lúc quét, máy vẫn giữ các tên đã lưu. Bạn có thể dùng lại các tên đó
khi bản làm việc ban đầu trở lại trong thư mục được phép. Nếu đã gỡ hẳn dự án, gõ riêng
`quên tên gọi dự án Đám Mây` mà không chọn dự án bằng @. Hãy gõ đúng tên đã lưu. Clark chỉ bỏ tên
nếu tên đó khớp duy nhất với một dự án không còn truy cập được. Sau đó bạn có thể dùng lại tên này.

Hãy chọn bản làm việc chính có thư mục `.git`. Bạn không thể quản lý tên gọi từ worktree liên kết.
Nếu bạn thay bản làm việc hoặc thư mục Git, Clark tạm ngưng các tên đã lưu. Chọn dự án theo tên thư mục,
xem danh sách rồi bỏ từng tên cũ. Chỉ thêm lại tên nếu bạn muốn dùng tên đó cho bản làm việc mới.

### Chọn cách viết theo số

Trong dự án thử Atlas đã được cấp quyền và lập chỉ mục, lưu một tên vào `account.ts` và tên còn lại vào `legacy.ts`, rồi tạo commit trên nhánh cục bộ `dev`. Nhắc đến cả hai tên trong cuộc trò chuyện và mở phiên thoại mới. Nói “Trong dự án Atlas sửa get user ID trên main, à không, nhánh dev.” Thử thêm câu “Fix get user ID in project Atlas on branch dev.”

Với mic của dự án, thử nói “Sửa get user ID chi nhánh dev.” Clark giữ nguyên lời đã nhận và đối chiếu `dev` với tên nhánh cục bộ đã ghi nhận lúc mở mic. Nếu khác chữ hoa, chữ thường hoặc nhánh chỉ mới được tạo sau đó, Clark dừng tra cứu. Kiểm tra dự án và nhánh trên thẻ trước khi chọn tệp. Khi dùng mic thông thường, cụm “chi nhánh” không chọn dự án.

Để khỏi nhắc lại tên dự án, chọn `@Atlas` trong ô soạn rồi chọn **Tra tên mã bằng giọng nói**. Chỉ chọn một dự án, không thêm tham chiếu khác hoặc tệp đính kèm. Nói “Giao Claude sửa get user ID trên main, à không, nhánh dev.” Ngay cả khi hội thoại còn trống, Clark có thể tìm các cách viết khác nhau về chữ hoa, chữ thường của tên vừa nói trên nhánh yêu cầu. Chỉ nói một tên mã và nhánh, không kèm tên dự án hoặc thư mục. Mic này chỉ tiếp nhận yêu cầu tra tên đầu tiên và câu trả lời chọn cách viết. Kết thúc phiên để quay lại bản nháp chưa gửi. Mic thông thường không dùng dự án đã chọn trong ô soạn. Thử thay đổi commit của nhánh sau khi mở mic này và trước khi nói. Clark phải yêu cầu thử lại.

Khi từ vựng của phiên có cả hai tên, [bộ tra cứu trên máy](../apps/runtime/src/spoken-symbol-turn.ts) kiểm tra nhánh được nêu mà không chuyển nhánh đang mở. Thẻ liệt kê tên và đường dẫn tương đối trong các tệp mã nguồn được hỗ trợ mà Git theo dõi. Tên có thể xuất hiện trong lời gọi hàm hoặc chú thích. Bộ đọc nhận phần khác biệt về chữ hoa, chữ thường hoặc lời nhắc xem thẻ. Nói “chọn số hai” hoặc “choose number two”, chọn trực tiếp trên thẻ hoặc nói “bỏ qua”. Tải lại để kiểm tra tên, tệp, nhánh và mã commit rút gọn. Bước này chỉ ghi nhận lựa chọn. Clark chưa giao việc cho tác nhân lập trình.

Thử lại, đổi commit của nhánh trước khi trả lời và kiểm tra xem Clark có từ chối lựa chọn cũ không. Khi thiếu tên dự án hay nhánh, không có quyền đọc hoặc không tra cứu được đầy đủ, tác vụ phải giữ nguyên trạng thái chưa giao. [Bộ đọc Git](../packs/project-work/src/symbol-locations.ts) quy định loại tệp và kích thước kho được hỗ trợ. Trên nhánh đang mở, nếu một tệp có tên cần tra khác commit dù chỉ ở ký tự xuống dòng, Clark có thể từ chối lựa chọn. Khi bạn nói thêm trong lúc tra cứu, Clark dừng kiểm tra. Hãy nói lại yêu cầu sau khi Clark dừng. Ghi riêng kết quả nhận dạng trực tiếp, độ chính xác theo người nói và kết quả dùng bản chép lời có sẵn.

### Giao việc riêng cho Pi

Sau khi chọn cách viết qua **Tra tên mã bằng giọng nói**, hãy đóng phiên đó. Dùng mic thông thường hoặc gửi tin nhắn mới, không kèm tệp đính kèm hay thẻ tham chiếu. Nếu hàm trong tệp đã chọn trả về một số, hãy thử “Giao Pi sửa tệp vừa chọn để trả về số ba.” Đây phải là tin nhắn kế tiếp. Việc đã nhắc đến Claude hoặc Codex trước đó không khởi chạy hai công cụ này.

Pi cần mô hình đã cấu hình cho tác vụ và quyền làm việc với dự án. Pi có thể đọc bản sao riêng của dự án và chỉ được ghi vào tệp đã chọn. Công cụ tệp từ chối đường dẫn qua liên kết, siêu dữ liệu Git và tệp lớn hơn 256 KiB. Mô hình có thể nhận mục tiêu cùng dữ liệu dự án được phép gửi. Trong chế độ này, Pi không thể chạy lệnh, tạo tệp, commit hay đẩy mã. Nếu Clark không xác minh được lựa chọn hoặc nhánh, hãy chọn lại. Nếu tác vụ thất bại, hãy xem báo cáo để biết có bản sao nào được giữ lại trước khi thử lại. Clark giữ bản sao ngay cả khi Git không báo thay đổi vì Git có thể bỏ qua khác biệt về ký tự xuống dòng.

Để giao thêm việc, hãy chọn tệp thứ hai rồi đưa ra yêu cầu riêng cho Pi. Mỗi việc chạy trên một bản sao Git riêng khi có tiến trình trống. Trong lúc cả hai cùng chạy, hãy dùng mic thông thường hoặc chat để nói “Thêm unit test cho legacy.js” hoặc “Kiểm tra cả các trường hợp biên cho legacy.js.” Nếu hai tệp trùng tên, hãy dùng `./legacy.js` cho tệp ở thư mục gốc của dự án hoặc `src/legacy.js` cho tệp trong thư mục `src`. Khi chỉ có một việc sửa tệp và không có việc nào khác đang chạy, bạn chỉ cần nói “Thêm unit test luôn nhé.”

Pi có thể nhận mỗi loại yêu cầu bổ sung một lần cho mỗi việc sửa tệp. Nếu Clark không xác minh được đúng việc đang chạy, hãy kiểm tra tác vụ trước khi thử lại. Việc đưa yêu cầu vào hàng đợi vẫn giữ nguyên tệp và phạm vi quyền ban đầu. Hãy xem bản vá để biết kết quả. Pi chỉ có thể thêm kiểm thử nếu tệp đã chọn hỗ trợ kiểm thử ngay trong tệp đó và không thể chạy kiểm thử ở chế độ này.

Trên thẻ kết quả sửa tệp, chọn **Đối chiếu phiên bản Git**, rồi **Xem bản vá hiện tại**. Bản vá có thời điểm ghi nhận và cho thấy tệp đã chọn khác gì so với commit gốc của tác vụ, kể cả phần bạn sửa sau đó trong bản sao. Hãy đối chiếu lại sau mỗi lần sửa hoặc commit. Chọn **Ẩn bản vá** để đóng. Việc mở bản vá không gửi mã cho mô hình và không ghi nhận xét hay phê duyệt.

Clark có thể hiện thay đổi văn bản của một tệp chưa đưa vào vùng chờ ở commit gốc. Nếu đã commit, chỉ tệp đó được thay đổi và bản sao phải sạch. Toàn bộ bản vá phải vừa trong 32 KiB. Nếu không mở được, hãy kiểm tra bản sao đã giữ lại. Kết quả gốc vẫn còn trong hội thoại.

Sau khi khởi động lại, Clark kiểm tra lại quyền sở hữu trước khi báo vị trí bản sao còn thiếu trong hội thoại. Nếu chưa rõ kết quả vì bị gián đoạn, Clark giữ nguyên bản sao và không tự sửa lại. Nếu câu nói tiếp theo làm gián đoạn bước chuẩn bị, hãy kiểm tra xem Pi đã bắt đầu chưa trước khi chọn lại.

Khi Pi trả về số liệu, mục **Thay đổi trong Git** hiển thị số token và chi phí mô hình ước tính của lần chạy đó nếu có. Tải lại hội thoại hay đối chiếu lại không chạy Pi lần nữa. Số liệu chưa gồm chi phí nhận dạng và phát giọng nói. Nếu thiếu ước tính thì chưa rõ chi phí. Hãy kiểm tra số tiền thực tế với nhà cung cấp.

Giữ nguyên nhánh `main` đang mở khi chọn `dev`. Kiểm tra bản sao ghi trong báo cáo, nội dung sửa thực tế và thư mục gốc còn nguyên. Đối chiếu kết quả Git trong hội thoại rồi sửa tiếp tệp ở bản sao và đối chiếu lại. Kết quả cũ phải được đánh dấu không còn khớp. Xác minh thay đổi tệp chưa chứng minh mã chạy đúng. Hãy chạy riêng các kiểm thử của dự án trong bản sao đó.

### Nhờ Pi rà soát bản vá đang xem

Nếu thấy nút **Rà soát bản vá này**, chỉ chọn khi bạn muốn Clark gửi bản vá đang hiển thị cho mô hình chạy nền đã chọn. Pi rà soát trong một phiên riêng, không có công cụ. Khi bạn chọn **Ẩn bản vá**, việc rà soát vẫn tiếp tục hoặc vẫn ở trong hàng đợi. Để hủy, chọn **Dừng rà soát** và chờ xác nhận. Nếu mất phản hồi, hãy kiểm tra việc nền và cuộc trò chuyện trước khi yêu cầu lại.

Thẻ nhận xét cho biết bản sửa gốc, phiên bản Pi đã đọc, tên mô hình, số token và chi phí ước tính nếu có. Sau khi sửa tiếp hoặc commit, chọn **Đối chiếu phiên bản Git** trên thẻ này. Nhận xét chỉ áp dụng cho HEAD và mã thay đổi đã rà soát. Nhận xét không có giá trị phê duyệt và Pi không thể sửa tệp hay chạy kiểm thử trong lúc rà soát. Nếu bị gián đoạn, hãy đối chiếu lại, mở bản vá hiện tại và yêu cầu rà soát lần nữa.

Sau khi sửa tiếp tệp đó, chọn **Xem bản vá hiện tại** trên thẻ nhận xét cũ. Phần **Thay đổi kể từ lần rà soát này** cho biết những dòng bạn đã sửa, kể cả khi chưa commit. Bên dưới là toàn bộ bản vá so với commit gốc. Nếu đã khôi phục tệp đúng như bản gốc, bạn có thể xem riêng những dòng vừa hoàn tác. Không còn bản vá hiện tại để gửi đi. Clark so sánh trên máy và giữ tối đa tám bản vá đã rà soát trong bộ nhớ, mỗi bản mười phút. Sau khi khởi động lại, khi hết hạn hoặc khi không thể so sánh, hãy xem bản vá hiện tại và yêu cầu rà soát lại nếu cần.

## Kiểm tra câu trả lời đến sớm

[Cổng giọng nói](../apps/runtime/src/voice-session.ts) mặc định giữ kết nối micro để nhận dạng và dự phòng. Clark không phát âm thanh sinh ra trên kết nối này. Khi có câu trả lời cần đọc, [bộ đọc](../apps/runtime/src/live-reply-reader.ts) mở một kết nối riêng đến mô hình Live đã cấu hình cho đúng đoạn văn bản đó. Bộ đọc không nhận âm thanh micro. Việc mở kết nối cần thêm thời gian và có thể tiêu tốn thêm hạn mức của nhà cung cấp. Hãy thử cả nhận dạng trực tiếp bằng Live và bộ nhận dạng riêng.

Kiểm tra xem bạn có nghe đúng câu trả lời không. Thử hỏi câu mới khi bộ đọc đang kết nối, rồi thử lần nữa khi Clark đang đọc. Nội dung cũ vẫn còn, câu tiếp theo vẫn phát và không có tiếng trễ sau khi đóng phiên. Nếu không mở được bộ đọc hoặc quá trình đọc bị treo 30 giây, bạn vẫn có thể hỏi tiếp bằng micro và xem câu trả lời bằng chữ. Clark không thử phát lại qua kết nối micro.

[Bộ điều hợp](../packages/voice-adapters/src/provider.ts) hai chiều do bên tích hợp cung cấp có thể báo âm thanh đang chờ thuộc lượt micro hay lượt đọc. Khi dùng chung kết nối, Clark chỉ giữ câu mới nhất chờ lượt trước kết thúc, tối đa 30 giây. Nếu tín hiệu đầu vào đến muộn thì Clark có thể bỏ âm thanh chưa rõ nguồn. Hãy dùng bộ đọc riêng nếu nhà cung cấp không xác định được âm thanh thuộc lượt nào.

Chỉ nhận được khung âm thanh chưa đủ để xác nhận loa đã phát đúng lời. Hãy ghi riêng thời điểm có câu trả lời hoàn chỉnh bằng chữ và thời điểm nhận khung âm thanh đầu tiên.

## Ngắt tiếng khi Clark đang đọc câu hỏi

Trong lúc Clark đọc câu hỏi, chỉ nói “dừng” hoặc “stop”. Kiểm tra âm thanh đã ngắt và câu hỏi vẫn đang chờ. Sau đó trả lời câu hỏi và kiểm tra câu trả lời chỉ được ghi nhận một lần. Lệnh ngắt tiếng phải giữ nguyên các tác vụ đang chạy. Để kiểm tra riêng hành vi này, cho hai tác vụ chạy đồng thời rồi xem lại cả hai trạng thái sau khi ngắt tiếng. Ghi nguồn âm thanh, thiết bị, thời gian đến khi loa im và kết quả từng tác vụ. Kiểm thử tự động tại cổng giọng nói chưa đo độ trễ của loa.

## Kiểm tra nút Kết thúc khi Clark đang nói

Trong lúc Clark đọc một câu trả lời dài, hãy tắt micro. Kiểm tra âm thanh đầu vào ngừng truyền và truyền lại khi bật micro. Trong lúc Clark vẫn nói, nhấn **Kết thúc**. Máy phải ngừng thu âm và dừng phát cả phần lời đang chờ ngay tại chỗ, kể cả khi máy chủ phản hồi chậm. Kiểm tra âm thanh đến muộn không phát ra, số tin nhắn đã ghi vẫn được trả về khi còn kết nối và phiên mới vẫn phát được tiếng.

Khi ngắt lời, đo riêng thời gian từ lúc bắt đầu nói đến khi nhận tín hiệu ngắt và từ tín hiệu đó đến khi máy ngừng phát. Với **Kết thúc**, tính từ lúc nhấn nút. Sự kiện âm thanh của trình duyệt cho biết lúc ứng dụng ngừng xếp hàng hoặc phát các mẫu âm thanh. Để đo lúc loa thực sự im, hãy dùng loa vật lý và một bản ghi âm riêng.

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
