# Thử phản hồi thoại và các phần Beta ngày 21/12/2026

Chủ sản phẩm đã nghiệm thu Alpha M0–M4. Bản Windows dùng thử tại `bb8cca93` gồm [phản hồi thoại và điều hướng](https://github.com/digitopvn/clarkcant/pull/1053), các phần Beta đầu tiên đã gộp tới `54c88f51` và [phép đo giọng nói](https://github.com/digitopvn/clarkcant/pull/1061). Sau khi sao lưu, đã mở lại hồ sơ cũ và kiểm tra cửa sổ ở trạng thái “Sẵn sàng”, chờ người dùng bật mic. Chưa đủ bằng chứng nghiệm thu toàn bộ Beta hay phát hành theo [#796](https://github.com/digitopvn/clarkcant/issues/796).

## Thử Voice Mode trong năm phút

Từ bản mã nguồn đã chọn, làm theo [hướng dẫn cài đặt](../../../docs/installation.vi.md). Chạy `corepack pnpm install --frozen-lockfile` rồi `corepack pnpm dev:desktop`. Dùng mô hình và quyền đã cấu hình. Trong PowerShell có thể đặt `$env:CC_VOICE_PREPARE_REPLY='1'` trước khi khởi động để chuẩn bị kết nối đọc lúc bắt đầu nói. Kết nối chưa dùng cũng có thể tiêu hao hạn mức. Gỡ biến và mở lại để trở về cách kết nối khi cần.

1. Chủ động bật mic. Hỏi “Vì sao bầu trời màu xanh?” rồi hỏi một câu khác. Nghe lời ghi nhận ngắn trước câu trả lời. Trong Chat, kiểm tra lời ghi nhận không làm phát sinh thêm tin nhắn hoặc tác vụ.
2. Nói “Mở Google lên đi.” Khi Clark còn xử lý, nói “À không, Facebook đi.” Nghe lời xác nhận đổi đích. Nếu sửa trước khi gửi lệnh, trình duyệt mặc định chỉ nhận Facebook. Sau khi lệnh đã gửi, Clark không thể thu hồi thao tác. Kiểm tra tab thật.
3. Ngắt lời và thử tắt tiếng Clark. Việc đang chạy phải được giữ nguyên. Bật lại tiếng và hỏi tiến độ. Kết thúc phiên khi xong.

Trước đây lời ghi nhận phụ thuộc vào cách nói về trang web và phải chờ hàng đợi. Tên dịch vụ đơn lẻ còn bị chuyển cho công cụ duyệt nền cần địa chỉ tường minh. Bản sửa tách lời ghi nhận khỏi hàng đợi. Lời nói tạm thời không cấp quyền hoặc thực thi. Yêu cầu mở trang chủ đã biết của chủ máy dùng đích cố định và chính sách lệnh hiện có. Một câu “Đúng rồi đó” không tự cấp thêm quyền duyệt trang.

| Lượt đo trong quá trình phát triển | Kết quả | Giới hạn |
| --- | --- | --- |
| Hai câu hỏi bằng tiếng Việt tổng hợp, Gemini Live 1 và Pi | Chờ bản chép cuối mất 1.949 và 2.134 ms đến âm thanh đầu tiên. Ghi nhận khi ngừng nói mất 1.889 và 1.904 ms. Chuẩn bị kết nối sớm giảm còn 1.494 và 1.466 ms. | Mỗi cách chỉ đo hai lượt từ cuối câu đến tín hiệu âm thanh. Chưa đo loa, mic thật hoặc p95. Lời ghi nhận khác câu trả lời hữu ích. |
| Đổi đích qua trình duyệt mặc định trên Windows | Một lần bàn giao Facebook, không gửi Google, đã thấy tiêu đề đúng trong Chrome. | Lượt khác thử hai câu gộp vào một bản chép, đã từ chối có chủ đích tại ranh giới hệ điều hành. Không tính là lần mở thành công. |
| Sau khi gộp tại `5800701e` | 499 kiểm thử và 5 hành trình Chromium đạt. | Chromium dùng thiết bị và bộ điều hợp thử nghiệm. Không thay cho đo bằng nhà cung cấp thật trên phiên bản cuối. |

## Đo riêng lời ghi nhận và câu trả lời

Ở `17988dfa`, thử một câu tiếng Việt tổng hợp qua Chromium với Gemini Live 1, Pi và DeepSeek. Yêu cầu mở thẻ AI và định tuyến trong Cài đặt. Tính từ lúc ước lượng người nói dứt lời, trình duyệt nhận văn bản ghi nhận sau 879 ms, khung PCM ghi nhận đầu tiên có tín hiệu sau 1.271 ms và bản chép cuối sau 1.705 ms. Trang xác nhận đúng thẻ sau 28.599 ms. Trình duyệt nhận văn bản trả lời sau 32.584 ms và khung PCM trả lời đầu tiên có tín hiệu sau 33.694 ms. Có tiến độ công cụ trước câu trả lời. Bài nghe thử giọng trong Cài đặt dùng chế độ chạy riêng và không chạy ở lượt này.

Lời ghi nhận chỉ cho biết Clark đã nghe. Khi đo phản hồi hữu ích, không dùng mốc 1.271 ms thay cho kết quả. Một lần phát âm thanh tổng hợp không đo được p95, độ trễ loa thật hoặc chất lượng ngắt lời qua mic. Cách chạy lại nằm trong [hướng dẫn thử nhà cung cấp](../../../docs/voice-live-provider.vi.md).

## Kiểm tra sau tích hợp

- M5 đã vào `main` qua [#1060](https://github.com/digitopvn/clarkcant/pull/1060) tại `54c88f51`. Cả 9 ca Chromium về ảnh riêng tư đều đạt trên mã đã gộp. Trong lần thử Electron Windows riêng, sau khi lấp vùng và đổi tương phản, ảnh giữ nguyên qua năm lần thu gọn và mở lại. Hoàn tác hai lần khôi phục đúng 3.072 điểm ảnh. Thao tác thả tệp dùng sự kiện DOM, chưa thử kéo từ Explorer.
- M6 đã vào `main` tại `ad79481f`. Trong lần thử mới tại `f24dbe8c`, gõ yêu cầu thuê xe bằng tiếng Anh ngay trong Chat Chromium. Pi và DeepSeek Flash chỉ có công cụ `show_view`. Một yêu cầu từ Chat tạo thanh trượt ngay trong trang, chi phí SDK ước tính 0,00476 USD. Kéo từ 6 lên 9 cho xem trước 153 USD mà chưa ghi. Áp dụng rồi mở lại vẫn là 153 USD. Hoàn tác về 102 USD. Tổng cộng hai lần ghi.
- M7 đã vào `main` tại `32a25eb2`. M8 đã vào `main` tại `14d8ce96`. Ba ca tích hợp hai tiến trình Pi đều đạt trên mã M8 đã gộp. Nối lại phiên thoại vẫn giữ đúng hai tác vụ. Dừng tiếng giữ cả hai chạy. Khi hủy theo số, chỉ tác vụ đã chọn dừng. Dừng khẩn cấp ngắt cả hai. Các ca này dùng âm thanh và phản hồi mô hình kiểm thử cục bộ.
- Hai bản `2f9d8186` và `bb8cca93` có cùng cây Git `e4c9291c`. Đã chạy 1.201 kiểm thử trong 32 tệp cùng 73 ca Playwright, gồm 53 hành trình Chromium và 20 ca phát lại sự kiện đo thời gian. Trên `bb8cca93`, đã chạy lại 20 ca đo, kiểm tra kiểu, lint các tệp thay đổi và 15 kiểm tra bất biến. Đây là phạm vi hồi quy của các thay đổi, chưa phải toàn bộ bộ kiểm thử phát hành.

## Thử từng phần Beta và đối chiếu với các nhánh trước

Mỗi phần dùng cùng lệnh khởi động trên đúng nhánh. Dùng hồ sơ riêng và ảnh hoặc kho Git thử nghiệm. Thử từng phần trong khoảng năm phút. Không coi các phiên bản riêng là một bản Beta đã tích hợp.

- **M5 · [#786](https://github.com/digitopvn/clarkcant/issues/786)**. Trên `codex/beta-orb`, dùng hồ sơ mới. Thả PNG lên Orb, đổi độ tương phản, thu gọn rồi mở lại. Thử lấp vùng và hoàn tác. Trên Windows với Electron 44.3.0, bản `cf25dd19` vẽ lại Orb qua năm lần mở, giữ chỉnh sửa qua một lần thu gọn rồi mở lại và không gửi ảnh. Hai lần khởi động lạnh không còn bản nháp. 36 ca Chromium và 720 kiểm thử đạt. Lần mở lại đầu tiên ở mức hiển thị 150% tăng 2 × 4 điểm hiển thị. Còn thiếu thao tác kéo từ Explorer, OAuth và thiết bị thật ngoài Windows.
- **M6 · [#789](https://github.com/digitopvn/clarkcant/issues/789), [#1055](https://github.com/digitopvn/clarkcant/pull/1055)**. Thử “Tạo thanh trượt từ 1 đến 16 xe, ban đầu 6 xe, giá 17 USD mỗi xe. Tính tổng tiền và cho biết đã đủ đúng 9 người chưa.” Ở `81647293`, DeepSeek chỉ tạo hai thẻ trạng thái. Sau khi mô tả rõ khả năng sẵn có, yêu cầu bằng tiếng Anh trên `0c95ad76` tạo một đồ thị. Chi phí SDK ước tính 0,00561 USD trong 15,819 giây. Ở bản sao dữ liệu, gắn lại chính bố cục đã sinh để thử trong Chromium. Kéo đến 9 để xem trước 153 USD, áp dụng, tải lại rồi hoàn tác về 102 USD. Chỉ có hai lần ghi. Lượt gọi mô hình trực tiếp chưa chứng minh luồng thoại trọn vẹn hay đồng bộ âm thanh theo UX-08.
- **M7 · [#793](https://github.com/digitopvn/clarkcant/issues/793), [#1054](https://github.com/digitopvn/clarkcant/pull/1054)**. Mở ảnh PNG thử nghiệm, chọn vùng nhỏ trên nền đơn giản, xem trước, áp dụng rồi hoàn tác. Khi xuất, kiểm tra ảnh gốc. Một lần lấp vùng 88 × 26 mất 179 ms trên ảnh thật, mã băm ảnh gốc giữ nguyên. Cần kiểm tra thêm giao diện Mini-app, xử lý muộn và cấp quyền riêng cho dịch vụ ngoài theo #321.
- **M8 · [#795](https://github.com/digitopvn/clarkcant/issues/795), [#1056](https://github.com/digitopvn/clarkcant/pull/1056)**. Chạy hai yêu cầu Pi chỉnh hai tệp đã chọn. Gõ “Thêm unit test cho ./legacy.js” khi tên tệp trùng với tệp trong thư mục con. Kiểm tra đúng một bản vá nhận yêu cầu, xem thay đổi trước khi áp dụng. Thử Pi với hai bản sao Git độc lập trong quá trình phát triển có chi phí ước tính 0,00161 USD. Kiểm tra từ chối sau khi đổi nhánh hoặc thu hồi quyền dùng nhà cung cấp thử nghiệm cục bộ. Chưa có đủ bằng chứng cho Claude Code, Codex, khôi phục phụ thuộc hoặc mic thật.

Tài liệu Việt–Anh trên nhánh `dev` của trang hướng dẫn nằm ở [#261](https://github.com/digitopvn/clarkcant-web/pull/261) và [#262](https://github.com/digitopvn/clarkcant-web/pull/262). Giữ riêng bằng chứng phát hành trong [ma trận](../verification.md).
