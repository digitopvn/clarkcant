# Giao thức realtime và ngữ cảnh giọng nói trực tiếp

> [English (mặc định)](realtime-protocol.md) · Tiếng Việt

Đây là hợp đồng chung cho các phiên trực tiếp trong ClarkCant ([#766](https://github.com/digitopvn/clarkcant/issues/766)) và phần mà cổng giọng nói đang dùng ([#768](https://github.com/digitopvn/clarkcant/issues/768)).

## Hợp đồng

[`realtime.ts`](../packages/contracts/src/realtime.ts) quy định phong bì, loại khung, giới hạn, nguồn được phép gửi và kết luận, kèm một bộ nhận tham chiếu. Dạng không phụ thuộc ngôn ngữ nằm trong [`fixtures/realtime/v1`](../packages/contracts/fixtures/realtime/v1):

| Tệp | Nội dung |
| --- | --- |
| `schema.json` | JSON Schema của một khung |
| `rules.json` | phiên bản, giới hạn kích thước, ai được gửi loại nào, khả năng mà mỗi loại cần |
| `scenarios/*.json` | các khung theo thứ tự, kết luận cho từng khung, đôi khi cả trạng thái cuối |
| `text/*.json` | câu đã nói, điều bản cài đặt nghe hoặc dịch ra, và kết quả đạt hay không |
| `manifest.json` | SHA-256 của từng tệp trên, tính với xuống dòng LF |

Đây là khung của ClarkCant. Giao thức riêng của nhà cung cấp nằm trong adapter. Socket giọng nói giữa trang và node vẫn dùng các thông điệp cũ; hiện chỉ bản cập nhật ngữ cảnh theo hợp đồng này.

### Quy tắc của bộ nhận

- `session.open` và `session.ready` thỏa thuận phiên bản và khả năng. Trước đó không nhận gì khác, sau `session.closed` cũng vậy.
- `eventId` hoặc `callId` lặp lại là bản trùng và không chạy lại. Kết quả `unknown` không được tự thử lại.
- `seq` đếm theo từng nguồn và được phép nhảy số. Mảnh transcript xếp theo `index`, ngữ cảnh và công việc theo `revision`.
- Bản cập nhật ngữ cảnh chỉ được coi là đã áp dụng sau `context.ack` cho revision mới nhất.
- `tool.request` ghi revision ngữ cảnh mà nó dựa vào. Revision cũ bị từ chối.
- Nói chen chỉ dừng âm thanh. Chỉ `tool.cancel` mới kết thúc một lệnh gọi.
- Mô hình không được tự nêu ngữ cảnh, kết quả, công việc, phê duyệt hay quyết định. Âm thanh và video thu vào cần được đồng ý.
- Dữ liệu media đi bên cạnh khung, không nằm trong khung.

### Dùng fixture từ một bản cài đặt khác

Chép `fixtures/realtime/v1` tại một commit cố định, kiểm tra digest trong `manifest.json`, đưa từng kịch bản vào bộ nhận của bạn và so mọi kết luận. Gửi `frame` dưới dạng văn bản JSON, hoặc gửi nguyên `raw`. Báo phiên bản hợp đồng và commit cùng kết quả kiểm thử.

Repository này sở hữu hợp đồng. Thêm kịch bản là tương thích. Xóa hoặc đổi tên trường hay loại, siết giới hạn hoặc đổi kết luận cần một thư mục phiên bản mới. Sau một thay đổi có chủ ý, chạy `UPDATE_REALTIME_CONTRACT=1 corepack pnpm exec vitest run packages/contracts/test/realtime-conformance.spec.ts` rồi xem lại diff.

Fixture dạng văn bản kiểm ba việc: thuật ngữ kỹ thuật được giữ đúng từng chữ, không thay bằng một từ gần giống, và bản dịch giữ nguyên con số cùng ý phủ định. Mỗi tệp ghi tên phép kiểm, và [bài kiểm tuân thủ](../packages/contracts/test/realtime-conformance.spec.ts) là cách đọc tham chiếu. Chúng chỉ xét văn bản, không nói gì về chất lượng của nhà cung cấp nào.

Chưa có lượt kiểm tra tuân thủ trực tiếp. Fixture riêng theo nhà cung cấp, âm thanh dùng chung cho tiếng Việt và nói trộn ngôn ngữ, cùng số đo độ trung thực, độ trễ và chi phí trên tài khoản thật chưa thuộc phiên bản 1.

### Đo độ trễ và chi phí

Báo số đo kèm nhà cung cấp, model, ngày, commit, số lượt, trung vị và phân vị 95. ClarkCant chưa ghi nhận số đo nào.

| Trường | Ý nghĩa |
| --- | --- |
| `firstTranscriptMs` | từ lúc người nói dứt lời đến mẩu bản ghi lời đầu tiên |
| `firstAudioMs` | từ lúc người nói dứt lời đến byte âm thanh đầu tiên của câu trả lời |
| `bargeInStopMs` | từ lúc bắt đầu nói chen vào câu trả lời đến byte âm thanh cuối cùng được phát |
| `contextAckMs` | từ lúc đưa bản cập nhật ngữ cảnh cho nhà cung cấp đến khi được xác nhận (`ms` trong log ngữ cảnh) |
| `promptTokenCount`, `responseTokenCount`, `totalTokenCount` | đúng như nhà cung cấp báo, không ước lượng |
| `contextBytes` | kích thước bản cập nhật ngữ cảnh (`bytes` trong log ngữ cảnh) |

Lượt chạy trực tiếp phải tự bật, có thể tính phí vào tài khoản của bạn và không nằm trong `pnpm verify` hay CI. Export `GEMINI_API_KEY` rồi chạy `pnpm test:live` (lệnh này đặt `CC_LIVE_PROVIDER_TEST=1`); thiếu biến đó hoặc thiếu key thì bộ kiểm thử bị bỏ qua. Hành trình dùng micro cần thêm bản ghi âm của bạn, chỉ bằng `CC_LIVE_VOICE_WAV`. Node khởi động với `CC_VOICE_LOG_USAGE=1` ghi số token và các lần gửi ngữ cảnh ra stderr.

## Ngữ cảnh giọng nói trực tiếp

Node chỉ gửi ngữ cảnh không gian làm việc cho adapter nào khai báo [kênh ngữ cảnh](../packages/voice-adapters/src/provider.ts). Adapter Gemini không khai báo, vì việc cập nhật giữa phiên chưa được xác minh cho mô hình và tài khoản của nó. **Với Gemini, không có gì mới được gửi đi.** Nhà cung cấp fixture theo kịch bản có khai báo, và [kiểm thử](../apps/runtime/test/voice-context.spec.ts) chạy theo cách đó.

[Broker](../apps/runtime/src/voice-context.ts) dựng một ảnh chụp đầy đủ từ dữ liệu node đang giữ cho một socket:

- id cuộc trò chuyện, và id dự án của phiên được mở để tra tên mã, khi node vẫn cho phép đọc dự án đó;
- widget đang chọn và mini-app đang mở, nếu cuộc trò chuyện này hiển thị hoặc ghim chúng, kèm revision;
- số việc đang chạy và đang chờ, và có phê duyệt nào đang đợi hay không.

Node đọc các bản ghi của chính nó để dựng ảnh chụp, trong đó có bản ghi chứa tiêu đề, và chỉ gửi id, revision, số đếm và giá trị boolean. Không gửi tiêu đề, nội dung tin nhắn, đầu ra công cụ hay nội dung widget. Schema của mục chỉ nhận một token đơn, số và boolean. Hai thiết bị là hai phiên, nên lựa chọn của chúng không bao giờ bị gộp. Không gửi khai báo công cụ: kết nối trực tiếp không có công cụ, agent trả lời mới là bên giữ chúng.

### Cập nhật, thu hồi và khôi phục

Thay đổi được gom lại (debounce). Ảnh chụp không đổi chỉ được gửi lại để gia hạn khi đã qua nửa thời gian sống. Từ vựng nhận dạng là phần riêng và không đổi.

Nếu node không còn phụ trách cuộc trò chuyện, hoặc một nhà cung cấp chỉ biết nối thêm sẽ còn giữ cuộc trò chuyện hay dự án mà nó không được giữ nữa, phiên thoại đóng với `VOICE_CONTEXT_CHANGED` kèm thông báo tiếng Việt hoặc tiếng Anh. Cuộc trò chuyện và việc đang chạy vẫn còn; mở lại mic để tiếp tục với ngữ cảnh hiện tại. Chỉ đổi lựa chọn thì phiên không đóng. Bản cập nhật chưa được xác nhận thì chưa được áp dụng. Sau ba lần thử, broker chỉ thử thêm một lần sau mỗi nửa thời gian sống, hoặc ngay khi nội dung đổi. Nếu bản chưa được xác nhận đó nhằm gỡ một cuộc trò chuyện hay dự án, phiên đóng.

Việc thu hồi được nhận ra ở lần đổi lựa chọn kế tiếp hoặc trong khoảng làm mới.

### Ngân sách

Giới hạn nằm ở `REALTIME_LIMITS` và `VOICE_CONTEXT_BUDGET`: 16 mục, 4 KiB, debounce 150 ms, làm mới mỗi 2 giây, thời gian sống 30 giây, 3 giây để xác nhận. Đặt `CC_VOICE_LOG_USAGE=1` để ghi log kích thước và thời gian xác nhận của từng bản cập nhật đã áp dụng. Độ trễ và chi phí token với nhà cung cấp thật chưa được đo.
