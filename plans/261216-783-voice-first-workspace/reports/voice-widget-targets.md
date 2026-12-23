# Đổi bảng khi nói, rà soát bản vá và khôi phục ảnh

Trong hai lượt thử bằng giọng tổng hợp trên Chromium, đổi từ bảng A sang B giữa câu không làm đổi bộ lọc nào. Chỉ khi nói lại, B mới đổi từ tuần sang tháng. Với bản vá Git, Clark đã phân biệt được nhận xét cũ và nhận xét khớp bản mới sau khi tải lại. Báo cáo ngày 18/12/2026 của [#783](https://github.com/digitopvn/clarkcant/issues/783) ghi nhận các bản đã gộp đến [`8a9b962d`](https://github.com/digitopvn/clarkcant/commit/8a9b962d849c48450c391321aa167e4c68fc7733).

## Thử trong năm phút

Dùng Node 22.19 trở lên trong dòng 22 hoặc Node 24. Chạy `ak host gate -- corepack pnpm install --frozen-lockfile` và cài Chromium nếu cần bằng `ak host gate -- corepack pnpm exec playwright install chromium`. Chọn một tình huống dưới đây. Để thử bằng mic, chạy `corepack pnpm dev:desktop` với [hồ sơ thử đã cấu hình giọng nói](../../../docs/voice-live-provider.vi.md).

### M1–M3 · Đổi đích giữa câu hoặc trước khi duyệt

1. Tạo hai bảng tổng quan công việc theo tuần. Mở A, bật mic, thu nhỏ phần thoại và nói “Xem theo tháng”. Sau những từ đầu, chuyển sang B trước khi Clark chốt câu. Chờ thông báo chọn lại. Nói lại cả câu, kiểm tra B hiển thị tháng rồi mở lại A để kiểm tra tuần.
2. Trong bảng tính thử, nhập `0.25` vào B2 và `0.5` vào C3. Chọn B2, nói “Format this as a percentage” rồi chọn C3 khi Clark còn nhận dạng. Cả hai ô phải giữ nguyên. Đợi vùng chọn ổn định và nói lại. Chỉ C3 hiện 50%. Hoàn tác một lần phải khôi phục cách hiển thị.
3. Nếu chính sách yêu cầu duyệt, đổi vùng chọn hoặc lưu một thay đổi sau khi thẻ hiện ra. Duyệt thẻ cũ không được định dạng ô nào. Chọn lại B2 và đợi bảng lưu xong, vùng chọn ổn định ở B2. Gửi yêu cầu mới rồi duyệt khi vùng chọn vẫn giữ nguyên. B2 phải hiện 25%.

Để thử bằng kịch bản cục bộ, chạy `ak host gate -- corepack pnpm test:e2e voice-widget-action.spec.ts` hoặc `ak host gate -- corepack pnpm test:e2e widget-perform.spec.ts image-generator.spec.ts`.

[Hai lượt đo trên Windows tại `d7b81656`](https://github.com/digitopvn/clarkcant/issues/788#issuecomment-7829354202) dùng giọng Microsoft An đọc hai câu cách nhau bảy giây. Mỗi phiên ghi nhận đúng một sự kiện thao tác thành công trên B. Thời gian tính từ bản chép cuối của từng câu, chưa gồm nhận dạng. Mốc hiển thị có độ trễ lấy mẫu.

| Dịch vụ | Câu đầu đến thông báo bỏ qua | Câu sau đến khi thấy B theo tháng |
| --- | ---: | ---: |
| Gemini 3.5 Transcribe Live | 8 ms | 99 ms |
| Gemini 3.8 Live | 14 ms | 707 ms |

- [#962](https://github.com/digitopvn/clarkcant/pull/962) `50a822f5` giữ đích từ lúc phát hiện giọng nói hoặc nhận những từ đầu tiên. [#960](https://github.com/digitopvn/clarkcant/issues/960#issuecomment-7828004680) ghi cả trường hợp rời bảng rồi quay lại. [#965](https://github.com/digitopvn/clarkcant/pull/965) `d7b81656` kiểm tra lại khi mô hình gọi công cụ muộn. Trước đó, [#961](https://github.com/digitopvn/clarkcant/issues/961#issuecomment-7829242706) ghi sáu ca có thể định dạng sai đích và một ca tạo thẻ duyệt.
- [#968](https://github.com/digitopvn/clarkcant/pull/968) `6b71d022` chặn [thẻ duyệt cũ ở #964](https://github.com/digitopvn/clarkcant/issues/964#issuecomment-7829685052), kể cả khi máy chủ chưa nhận vùng chọn mới.
- [#974](https://github.com/digitopvn/clarkcant/pull/974) `6d69eb81` xử lý [lệnh chạy ngay ở #971](https://github.com/digitopvn/clarkcant/issues/971#issuecomment-7830363247). Trước đó C3 từng đổi thành 50% ngay ở câu đầu. Đổi và lưu mô tả giữa câu “Tạo ảnh” từng tạo thêm một việc. Sau khi sửa, không có việc hay lượt gọi dịch vụ ảnh mới cho đến khi yêu cầu lại. Cả 38 ca Chromium đạt với lời nói, mô hình và dịch vụ ảnh được kiểm soát cục bộ. Máy chủ vẫn không thấy bản nháp chưa gửi.

### M2 · Chọn tệp, xem và rà soát đúng bản vá

Dùng `@` chọn [kho thử có nhánh `dev`](selected-pi-edit.md), mở **Tra tên mã bằng giọng nói** và nói “Sửa get user ID trên nhánh dev.” Kiểm tra lời nhắc hiện cả `src/account.ts` và `src/profile.ts`. Chọn `getUserID` trong tệp thứ hai. Đóng phiên tra tên và kiểm tra chưa có tác vụ sửa. Mở mic thường và nói “Ask Pi to edit the selected file to return null if the profile is missing.”

Khi Pi hoàn tất, chọn **Đối chiếu phiên bản Git**, rồi dùng Enter mở **Xem bản vá hiện tại**. Để thử riêng bước xem, ẩn bản vá, sửa tiếp trong bản sao thử và mở lại. Clark phải yêu cầu đối chiếu lại. Lặp lại với thay đổi HEAD. Tải lại không được chạy Pi lần nữa.

- [#972](https://github.com/digitopvn/clarkcant/pull/972) `fe01aa58` khôi phục tên tệp bị thiếu sau #959. [Lượt đầu ở #970](https://github.com/digitopvn/clarkcant/issues/970#issuecomment-7830127744) nghe thành “chi nhánh dev” và không giao việc. Lượt sau hiện đủ hai đường dẫn. Từ bản chép cuối đến phản hồi đầu mất 517 ms khi chọn và 1.033 ms khi giao việc.
- Ở [#975](https://github.com/digitopvn/clarkcant/pull/975) `eaf7adda`, [ba bản vá trong #969](https://github.com/digitopvn/clarkcant/issues/969#issuecomment-7830544374) đều khớp với Git và mở trong 523–560 ms. Clark từ chối mở bản vá sau 694 ms khi nội dung đổi và 548 ms khi HEAD đổi. Pi chỉ sửa một lần, dùng 4.360 token, ước tính 0,000524136 USD riêng cho lượt sửa. Kho gốc không đổi. Xem bản vá không gửi mã cho mô hình hay phê duyệt thay đổi.

#### Rà soát hai lần trên cùng một tệp

Với [mô hình nền đã cấu hình](../../../docs/voice-live-provider.vi.md#giao-việc-riêng-cho-pi), mở bản vá A sau lượt sửa. Chọn **Rà soát bản vá này**. Chỉ lúc đó Clark mới gửi bản vá đã đối chiếu đến một phiên Pi riêng, không có công cụ. Nhấn Enter lặp lại, ẩn rồi mở bản vá khi đang chờ. Chỉ một yêu cầu được gửi.

Chờ nhận xét A rồi sửa tiếp và commit trong bản sao thử để tạo B. Tải lại và đối chiếu. Nhận xét A phải được đánh dấu đã cũ. Mở B, yêu cầu rà soát lại và kiểm tra nhận xét mới khớp B. Thử **Dừng rà soát** ở lượt tiếp theo. Mỗi lần Pi đọc thay đổi so với commit gốc. Nhận xét không phê duyệt hay áp dụng thay đổi.

Ở [#979](https://github.com/digitopvn/clarkcant/pull/979) `8a9b962d`, [lượt thử #976](https://github.com/digitopvn/clarkcant/issues/976#issuecomment-7831455553) trên Chromium mất 81,74 giây cho toàn hành trình với hai câu tổng hợp qua Gemini 3.5 Transcribe Live, Git và Pi `deepseek-flash`. Đã thử ở 390 và 1.280 px. Chi phí ước tính dưới đây chưa gồm thoại.

| Lượt Pi | Thời gian | Token | USD |
| --- | ---: | ---: | ---: |
| Sửa tệp | 8.263 ms | 4.181 | 0,0004584 |
| Rà soát A | 7.627 ms | 1.129 | 0,0010596 |
| Rà soát B | 12.136 ms | 1.541 | 0,0015378 |

Khi tệp đổi sau lúc gửi, Clark bỏ nhận xét và vẫn ghi nhận 1.123 token, ước tính 0,001038 USD. Sau ba lần mất phản hồi trạng thái, nhấn Enter tra lại đúng lượt mà không gửi lại bản vá. Nhật ký ghi hai lượt rà soát hoàn tất, một lượt dừng và một lượt thất bại. Kho nguồn và nhánh chính không đổi. [Hướng dẫn song ngữ](https://github.com/digitopvn/clarkcant-web/pull/240) đã lên staging.

### M4 · Tải lại sau khi bỏ ảnh

Với `gh` đã đăng nhập và hai cổng 34815, 36815 còn trống, chạy `ak host gate -- corepack pnpm build` rồi `node tools/probe-public-readme.mjs mrgoonie/multix-cli --capture-and-undo`. Lệnh dùng văn bản trên bản sao tạm. Có thể thay kho bằng `vitest-dev/vitest`. Để thử [ba câu bằng lời](voice-capture-and-stop.md), xem [cách dùng ba tệp WAV](../../../docs/browser-computer-use.vi.md#kiểm-tra-từ-lúc-chụp-trang-công-khai-đến-khi-hoàn-tác-readme).

[#977](https://github.com/digitopvn/clarkcant/pull/977) `2622ae96` khôi phục thứ tự sau khi đổi chỗ hai ảnh, bỏ ảnh thứ hai rồi tải lại cùng thẻ. Bản xem trước vẫn đóng và không tự đính kèm. Khi mở lại trong hạn xem, chỉ còn ảnh hướng dẫn. Trước đây cả hai ảnh hiện lại. Hoàn tác phải khôi phục cặp ảnh theo thứ tự đã đổi. Chụp lại ảnh thứ hai phải giữ nguyên từng byte của ảnh đầu.

[Hai lượt ở #973](https://github.com/digitopvn/clarkcant/issues/973#issuecomment-7830907632) đều tạo đúng một bản nháp, hiển thị ảnh đúng thứ tự ở 390 và 1.280 px rồi hoàn tác sạch. Multix với giọng tổng hợp qua Gemini 3.5 Transcribe Live mất 90,00 giây. Vitest bằng chữ mất 96,25 giây. Hai kho khác nhau nên không dùng để so tốc độ nhập. Một lượt thoại trước đó chưa tạo được bản nháp khớp ở câu thứ ba, chưa rõ nguyên nhân.

## M0 · Phạm vi hồi quy và bước tiếp theo

Hai lượt `corepack pnpm verify:full` trên Windows ở #962 và #968 đều thoát với mã 0. Mỗi lượt có 79 ca tích hợp đạt, 40 ca đơn vị và sáu ca Chromium bị bỏ qua, một ca chưa triển khai.

| Bản đã kiểm tra | Đơn vị đạt | Chromium đạt | Thời gian |
| --- | ---: | ---: | ---: |
| [`1687b032`, cùng cây Git với #962](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7828958767) | 10.225 | 619 | 36 phút 17 giây |
| [`6b71d022`, #968](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7830324339) | 10.250 | 622 | 40 phút 39 giây |

CI ban đầu của #962 lỗi khi chụp chữ trên macOS và đặt lại tùy chọn trên Chromium. Chạy lại cùng commit thì đạt. [#967](https://github.com/digitopvn/clarkcant/pull/967) `6509ac1e` chỉ sửa bộ thử. [#966](https://github.com/digitopvn/clarkcant/issues/966#issuecomment-7829423672) ghi 15/15 lượt Chromium và 40/40 ca chụp đạt trên Windows. Số ca và tải máy khác nhau giữa hai lần hồi quy. Cả hai đều có trước #972, #974, #975 và #977. Riêng #977 có 140 kiểm thử tập trung, 15 quy tắc và bản dựng đạt. Vite vẫn cảnh báo gói lớn.

[#979 đã qua 20 kiểm tra](https://github.com/digitopvn/clarkcant/issues/976#issuecomment-7831455553). Bản được rà soát độc lập `008d61f9` và bản gộp `8a9b962d` có cùng cây Git `9f9005dc`. Trên `main`, 201 kiểm thử trong tám tệp, 15 quy tắc và bản dựng đều đạt. Vẫn còn cảnh báo kích thước gói. [Lượt hồi quy Windows](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7831766566) trên cùng cây Git mất 42 phút 52 giây. Đạt 10.294 kiểm thử đơn vị và 79 tích hợp. Có 40 ca đơn vị bỏ qua và một ca chờ triển khai. Chromium có 616 ca đạt, hai lỗi, sáu bỏ qua và sáu chưa chạy. Hai bộ Chromium cùng dùng cổng 8881 khiến dịch vụ ảnh không khởi động được một lần. Chạy riêng bảy ca ảnh đều đạt trong 68,16 giây. [#983](https://github.com/digitopvn/clarkcant/issues/983) ghi nhận lệnh định dạng đến trước thông tin chọn B2 khoảng 21 ms. Clark từ chối khi duyệt và giữ nguyên giá trị. [CI macOS](https://github.com/digitopvn/clarkcant/actions/runs/50232790973) lần đầu lỗi khi tạo bản nháp README trước bước thử Hoàn tác.

Các hạng mục sản phẩm đang kiểm tra tiếp.

- [#978](https://github.com/digitopvn/clarkcant/issues/978) cần chặn lệnh đã rút lại và hiểu đúng câu sửa từ tuần sang tháng. Đã tái hiện lỗi khi phân tích câu trên máy, chưa có bằng chứng dịch vụ ảnh bị gọi.
- [#980](https://github.com/digitopvn/clarkcant/issues/980) xử lý cách nghe “chi nhánh dev” trong chế độ tra tên mã. Một lượt trước đó ở #976 nghe thành cụm này và không giao việc.
- [#981](https://github.com/digitopvn/clarkcant/issues/981) cần che nhãn tài khoản đã xác minh trước khi chuyển ảnh cho chủ máy xem trên môi trường thử cục bộ. Vẫn cần chủ tài khoản duyệt ảnh dashboard thật sau đăng nhập.

[UX-15](https://github.com/digitopvn/clarkcant/issues/795#issuecomment-7831467143) còn thiếu so sánh trực tiếp nội dung A với B, phối hợp Claude Code với Codex và điều khiển phiên. [Ma trận nghiệm thu](../verification.md) giữ mở cả 20 hành trình, gồm cử chỉ khi bố cục đổi, máy thứ hai và độ trễ từ lúc người thật dứt lời. [#868](https://github.com/digitopvn/clarkcant/issues/868) vẫn chặn phát hành.
