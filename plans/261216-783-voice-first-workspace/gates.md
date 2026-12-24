# Những phép thử chỉ chủ dự án chạy được

Mười một phép thử dưới đây cần giọng người thật, máy thứ hai, tài khoản có tính tiền, thiết bị hoặc người dùng. Không phép thử tự động nào thay được. Tệp này nói cách chuẩn bị và những chỗ dễ sai. Câu hỏi của từng phép thử nằm trong [`tools/evidence/gates.ts`](../../tools/evidence/gates.ts) và được in ra bằng lệnh.

## Cách chạy một phép thử

1. Lấy đúng bản cần thử vào một bản clone trên máy thử: `git fetch --tags origin`, `git checkout <thẻ>`, rồi `node tools/setup.mjs --data-dir ../clark-thu`. Chạy `pnpm evidence` ngay trong bản clone đó. Bản ghi giữ mã commit của nó, nên kết quả của bản khác không tính cho bản này.
2. `pnpm evidence gate` in danh sách. `pnpm evidence gate <tên>` in những thứ cần có, lệnh cần chạy và các câu hỏi, bằng tiếng Việt. Thêm `--lang en` nếu người thử đọc tiếng Anh.
3. Trả lời ngay trong cửa sổ lệnh. Mỗi câu trả lời được giữ ngay, nên cứ bấm Ctrl+C để nghỉ rồi chạy lại đúng lệnh đó để làm tiếp, kể cả hôm sau. Đổi sang bản khác thì phải làm lại từ đầu.
4. Nếu máy thử không gõ lệnh được, dùng `--form <tệp>` để lấy tờ câu hỏi, điền rồi đọc lại bằng `--answers <tệp>`.
5. Bỏ trống câu chưa làm. Bản ghi sẽ viết “chưa làm”, không tính là đạt.
6. `pnpm evidence summary` gộp mọi bản ghi vào một trang.

Để đỡ phải chuẩn bị nhiều lần, có thể làm chung những phép thử cần cùng một thứ:

| Chuẩn bị một lần | Làm được |
|---|---|
| Máy Windows, thêm màn hình thứ hai | `windows`, `displays` |
| Máy thử có Claude Code, Codex và các khoá có mức trần | `live-agents`, `paid-images`, `paid-models`, `real-dashboard` |
| Máy chủ có tên miền | `two-hosts`, `phone-and-tablet` |
| Máy Mac | `macos` |
| Hẹn người, nhiều ngày | `real-speech`, `people` |

Bản ghi nằm trong `.data/evidence/` trên máy của bạn và không vào kho mã. Đừng ghi tên người, tên máy, khoá hoặc đường dẫn riêng vào câu trả lời. Công cụ chỉ báo điều đã thấy. Bạn đọc bản ghi rồi tự quyết định một tình huống đã đạt chưa, và ghi điều đó vào [sổ đối chiếu](../../docs/conformance-traceability.md).

## Giọng nói thật · `real-speech`

1. `pnpm evidence speech script` in cách chia 12 người nói. Bốn người thuộc nhóm để riêng: không nghe và không chỉnh gì theo giọng của họ cho tới lúc chấm.
2. Nếu có danh sách người nói khác, đưa vào bằng `--speakers <tệp>`. Mỗi người chỉ có mã, giọng và nhóm. Danh sách nối mã với tên giữ trên giấy.
3. Mỗi người ký [bản đồng ý](../../tools/evidence/speech/consent.vi.md) ([tiếng Anh](../../tools/evidence/speech/consent.en.md)) trước khi thu. Điền các phần trong ngoặc trước.
4. `pnpm evidence speech script --recordings <thư mục riêng>` viết tờ câu cho từng người. Thư mục phải nằm ngoài kho mã.
5. Thu bằng micro thật, WAV 16 bit, 16 kHz, một kênh. Câu nào ghi “loa đang phát” thì mở loa thật. Thu bằng điện thoại thì đổi định dạng bằng `ffmpeg -i <bản thu> -ac 1 -ar 16000 -c:a pcm_s16le <tên trong tờ câu>.wav`. Cả bộ là 684 câu, mỗi người đọc từ 48 tới 82 câu; chấm được cả khi mới có một phần, và báo cáo nêu phần còn thiếu.
6. Mở bản cần thử với nhà cung cấp giọng nói của bạn và một hồ sơ mới. `speech play --set held-out` phát từng câu đúng tốc độ. Bước này gửi bản thu tới nhà cung cấp và có tính tiền. Đặt mức trần trước.
7. Trong `turns.json`, ghi `true` hoặc `false` vào `completed` và `wrongTarget` cho từng lượt bạn đã xem. Công cụ không đoán hai ô này. Câu cần một tình huống có sẵn, như “cái bên trái”, thì phải thử trong ứng dụng rồi ghi lại.
8. `speech score` in kết quả theo từng nhóm. Thêm `--recognizer` nếu muốn đo riêng phần nhận dạng.

`turns.json` và thư mục dữ liệu của hồ sơ thử đều chứa lời người nói. Giữ kín cả hai như bản thu và xoá đúng ngày đã hẹn. Báo cáo của `speech score` chỉ có số đếm và từ trong tờ câu.

Khi một người rút lại: xoá bản thu của người đó, các lượt của họ trong `turns.json`, hồ sơ thử đã nghe họ và báo cáo cũ trong `.data/evidence/speech/`, rồi chấm lại. Lượt nào không còn bản thu thì không được tính.

Với cách chia 12 người, mỗi giọng trong nhóm để riêng chỉ có một người. Báo cáo ghi rõ nhóm nào chỉ nói về một người. Hỏi người đó trước khi đưa con số cho ai khác xem.

## Hai máy độc lập · `two-hosts`

Cần một máy chủ có tên miền và chứng chỉ TLS thật. Hai cửa sổ trên cùng một máy không tính. Chuẩn bị cách ngắt mạng của riêng máy kia, vì phép thử quan trọng nhất là mất câu trả lời giữa chừng. Đếm số lần việc đã chạy trên chính máy chủ, không đếm trên màn hình.

## Dịch vụ ảnh có tính tiền · `paid-images`

Chọn dịch vụ và đặt mức trần. Dùng tấm ảnh không có người quen. Ghi số dư trước và sau. Con số quyết định là hoá đơn của dịch vụ: số lần tính tiền phải bằng số lần bạn yêu cầu.

## Tài khoản thật của bảng điều khiển · `real-dashboard`

Tự đăng nhập khi Clark đưa trình duyệt. Không đọc mật khẩu và không gõ vào khung chat. Xem ảnh đã che trước khi duyệt, vì ảnh trong README là công khai. Để thử lúc hết hạn, đăng xuất khỏi mọi thiết bị trong trang tài khoản.

## Claude Code và Codex thật · `live-agents`

Quyết định trước mức quyền ở Cài đặt → Kiểm soát → Agent được phép làm gì, vì mức đó đổi kết quả. Nếu bạn không đổi thì agent có toàn quyền trên máy, nên hãy dùng máy không có gì để mất. Dùng một dự án Git nhỏ không có gì riêng tư. Đếm số lần chạy trong lịch sử của từng tác nhân rồi so với số yêu cầu đã nói.

## Người dùng · `people`

Năm người lập trình và năm người không lập trình, mỗi người một mã như P01, và một người dùng trình đọc màn hình hằng ngày. Đừng giúp, đừng chỉ chỗ bấm. Nếu phải giúp thì ghi là không tự làm xong.

### Cách viết đề bài để riêng

Đề bài chỉ có ích khi người làm Clark chưa thấy.

1. Tự viết, hoặc nhờ người không tham gia dự án viết. Đừng nhờ tác nhân đang làm dự án này viết hoặc sửa.
2. Mỗi đề nêu điều người đó cần, không nêu cách làm. Tránh các từ có trong Clark như “canvas”, “widget” hay “công cụ”.
3. Mỗi đề có đủ bốn phần: ghép hai nguồn dữ liệu, đổi cách nó hoạt động, lưu lại, rồi dùng với dữ liệu khác.
4. Viết trước thế nào là xong, trong một câu mà người ngoài cũng chấm được.
5. Chọn lĩnh vực không có trong [20 tình huống](verification.md) và không có trong tờ câu giọng nói.
6. Viết dư vài đề. Đề nào đã lộ, kể cả trong một lần thử nháp, thì bỏ.

Giữ đề ở chỗ riêng, ngoài kho mã, ngoài issue và ngoài cuộc trò chuyện với tác nhân. Trong bản ghi chỉ viết số lượng và mã. Sau khi công bố kết quả, đề đã dùng không còn là đề để riêng nữa.

## Windows · `windows` và macOS · `macos`

Chưa có bộ cài. Mở ứng dụng từ bản clone bằng `pnpm dev:desktop --data-dir ../clark-thu`. Lệnh này mở cả Clark lẫn cửa sổ, nên tắt Clark đang chạy trước. Đóng cửa sổ là tắt ứng dụng.

Chạy trước phần máy tự kiểm tra được: `pnpm evidence platform`. Lệnh này kiểm tra việc giữ lệnh trong thư mục, các phần nối với hệ điều hành và phép tự kiểm tra của ứng dụng, ngay trên máy của bạn. Hai máy của GitHub cũng làm được việc đó bằng `gh workflow run platform-evidence.yml --ref <nhánh hoặc thẻ>`, nhưng chỉ sau khi tệp này có mặt trên `main`, vì GitHub chỉ cho chạy tay một workflow có trên nhánh mặc định. Khi đó tải bản ghi về rồi chép vào `.data/evidence/records/` để trang tổng hợp đọc được.

Phần còn lại cần người ngồi trước máy. Phép tự kiểm tra của ứng dụng chỉ thử lấy vùng chọn và chụp màn hình trên X11, nên trên Windows và macOS hai việc này chỉ có bạn kiểm được. Trên macOS, gỡ quyền ghi màn hình và quyền trợ năng trước khi bắt đầu để thấy lại hộp thoại.

## Điện thoại và máy tính bảng thật · `phone-and-tablet`

Mở qua https từ mạng khác với máy ở nhà, ví dụ mạng di động. Khung giả lập trong trình duyệt không tính. Phiên đăng nhập chỉ tự hết sau một tuần không dùng, nên để thử lúc hết phiên, đăng xuất điện thoại từ máy tính ở Cài đặt → Thiết bị & Giọng nói.

## Màn hình, âm thanh và điện năng · `displays`

Cần hai màn hình khác tỉ lệ, một cái nằm bên trái màn hình chính. Đo CPU và GPU trong năm phút khi không ai chạm vào máy, và đóng các ứng dụng khác.

## Chạy mô hình có tính tiền · `paid-models`

Dùng yêu cầu để riêng, viết theo cách ở trên. Ghi giá từ hoá đơn của nhà cung cấp, không lấy số ước tính của Clark. Phần bộ nhớ cần chạy đúng một ngày bình thường.
