# Độ trễ giọng nói ngày 17/12/2026

Cả bảy lượt đều trả đúng đích. Chưa lượt nào xác minh được phản hồi hữu ích trong 1,5 giây. Chưa đủ dữ liệu để kết luận p95 hoặc thay cấu hình mặc định. Tiếp tục giữ mở [#796](https://github.com/digitopvn/clarkcant/issues/796) và [#788](https://github.com/digitopvn/clarkcant/issues/788).

## Cách đo

Dùng [bài thử qua mic](../../../docs/voice-live-provider.vi.md) với `CC_LIVE_VOICE_TIMING=1` trên Windows, Chromium, nhánh `codex/796-voice-latency` từ `b695e750`. Mỗi lượt mở phiên mới, phát một tệp WAV tổng hợp, quan sát âm thanh thực trên kết nối và kiểm tra kết quả trên giao diện. Mô hình hội thoại là DeepSeek Flash. Nhật ký xác nhận Gemini 3.8 Live hoặc Gemini 3.5 Transcribe Live. Cấu hình chọn lọc bật `CLARKCANT_TOOL_DISCLOSURE=progressive`. Chạy cùng bản ghi cho từng cặp so sánh. Các bộ kiểm thử khác cũng dùng máy này.

Bảng ghi mili giây từ lúc ước tính dứt lời. Khi mở Cài đặt, cột kết quả ghi thời điểm máy chủ xác nhận trang đã thực hiện đúng lệnh mở thẻ AI. Khi chọn ảnh 4 rồi 1 trong bốn ảnh, cột này ghi thời điểm đầu tiên văn bản chứa đúng hai tên theo thứ tự. Âm thanh là khối phản hồi đầu tiên vượt ngưỡng sau văn bản cuối. Chưa đo lúc người nghe hiểu được câu trả lời. Chi phí chỉ gồm số liệu sử dụng mô hình do Pi ghi, chưa gồm Gemini. Nhật ký cục bộ dùng tên `latency-<lượt>.log` và `cost-<lượt>.log`.

| Lượt | Yêu cầu | Nhận dạng | Bản chép cuối | Kết quả | Văn bản cuối | Âm thanh | Token Pi | USD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| vi-default-1 | Thẻ AI | Live | 1096 | 8666 | 10172 | 10795 | 47683 | 0,007193 |
| vi-progressive-1 | Thẻ AI, chọn lọc | Live | 1101 | 8641 | 10514 | 11130 | 37683 | 0,005884 |
| en-default-1 | Thẻ AI | Live | 1166 | 9274 | 10762 | 11345 | 47503 | 0,005918 |
| en-progressive-1 | Thẻ AI, chọn lọc | Live | 1239 | 10321 | 12029 | 12813 | 35566 | 0,005613 |
| vi-transcribe-1 | Thẻ AI | Transcribe | 1351 | 10011 | 12302 | 12851 | 47560 | 0,005933 |
| vi-pick-1 | Tên ảnh | Transcribe | 1440 | 9208 | 9823 | 10467 | 22341 | 0,006514 |
| en-pick-1 | Tên ảnh | Live | 5879 | 15644 | 16604 | 17250 | 22413 | 0,005435 |

## Quyết định tiếp theo

- Chọn lọc giảm 10.000 token ở lượt Việt và 11.937 token ở lượt Anh. Xác nhận mở thẻ nhanh hơn 25 ms ở lượt Việt nhưng chậm hơn 1.047 ms ở lượt Anh. Giữ nguyên mặc định. Thử lại theo thứ tự ngẫu nhiên trên máy ít tải trước khi đánh giá hiệu quả.
- Hai biên nhận ảnh đến sau bản chép cuối 8 và 7 ms. Phần lớn thời gian chờ câu trả lời vẫn nằm sau biên nhận. Cần đo riêng thời gian mô hình bắt đầu trả lời và thời gian tổng hợp giọng. Kiểm tra cả hiện tượng bản chép tiếng Anh trễ 5.879 ms.
- Đây là phép đo kỹ thuật với đầu vào tổng hợp. Đợt thử có người thật cần tối thiểu 12 người, 200 câu, giữ riêng nhóm người để đánh giá và đối chiếu với [ma trận nghiệm thu](../verification.md).

## Chi phí chuẩn bị lượt đầu trên Windows

Ngày 17/12/2026, [#849](https://github.com/digitopvn/clarkcant/issues/849) tách bước nạp tài nguyên của Pi khỏi thời gian nhận giọng và thời gian chờ mô hình. Với 104 mẫu loại trừ kỹ năng, Pi 1.0.2 gọi lại bộ biên dịch mẫu cho từng tên tệp và thư mục. Trong bốn tiến trình chạy theo thứ tự gốc, sửa, sửa, gốc, mỗi tiến trình tạo ba phiên có bộ lọc ngữ cảnh mà không gửi yêu cầu cho mô hình. Chỉ bước xét quy tắc mất 1.156–1.296 ms ở bản gốc và 40–58 ms khi biên dịch mỗi mẫu đúng một lần trong một lần quét. Cả 12 lần đều xét 267 tài nguyên và bật 163 tài nguyên ở bước này.

Bản vá gắn với đúng phiên bản trong [cấu hình pnpm](../../../pnpm-workspace.yaml). Chỉ giữ mẫu đã biên dịch trong một lần tự tìm tài nguyên. Mỗi đường dẫn vẫn được xét riêng, kể cả thư mục cha của SKILL.md. Mỗi phiên vẫn nạp lại cấu hình, tiện ích, quyền và dữ liệu hiện hành. Khi nâng Pi, kiểm tra lại [quy tắc chọn kỹ năng](../../../packages/pi-adapter/test/skills.spec.ts) và bỏ bản vá nếu bản mới đã giải quyết chi phí này. Không nạp sớm tiện ích có thể thực thi mã.

### Đối chiếu danh mục thật

Dùng Node 24.20.0 và Corepack pnpm 12.4.2. Cài bằng `corepack pnpm install --frozen-lockfile` trong hai cây mã. Cây đối chứng dùng Pi gốc trên nền `3ccdcba8`. Chạy đoạn sau từ cùng thư mục dự án, truyền hai đường dẫn tuyệt đối qua biến môi trường. Phép thử đọc danh mục cá nhân và dự án với tiện ích bị tắt như trong bộ chọn kỹ năng. Không ghi tên hay nội dung kỹ năng.

```js
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const adapters = [];
for (const root of [process.env.BASE, process.env.CANDIDATE]) {
  const entry = pathToFileURL(join(root, "packages/pi-adapter/src/real.ts"));
  const { RealPiAdapter } = await import(entry);
  const adapter = new RealPiAdapter({ cwd: process.cwd() });
  await adapter.availability();
  adapters.push(adapter);
}
let first;
for (let i = 0; i <= 12; i++) {
  for (const index of i % 2 ? [1, 0] : [0, 1]) {
    const start = performance.now();
    const before = process.cpuUsage();
    const list = await adapters[index].skills();
    const cpu = process.cpuUsage(before);
    const ms = performance.now() - start;
    if (!list.length) throw Error("Empty catalog");
    first ??= list;
    try { assert.deepStrictEqual(list, first); }
    catch { throw Error("Catalog changed"); }
    console.log(i, index, list.length, ms, cpu.user + cpu.system, process.memoryUsage().rss);
  }
}
```

Bỏ cặp khởi động. Cả 12 cặp đổi thứ tự luân phiên đều trả cùng 173 mục, cùng thứ tự và phiên bản. Trung vị thời gian thực lần lượt là 1.272,25 và 142,30 ms. Trung vị mức giảm theo cặp là 1.130,60 ms, khoảng bootstrap 95% từ 1.118,90 đến 1.202,75 ms khi lấy mẫu lại 10.000 lần. Trung vị CPU của tiến trình giảm từ 1.281,5 xuống 156 ms. Cả hai dùng chung tiến trình, RSS 314.640–356.052 KiB, nên không suy ra mức tiết kiệm bộ nhớ. Đây là kết quả trên một cấu hình có nhiều quy tắc loại trừ.

### Lượt nói có tác nhân

Đo với cùng tệp tiếng Anh, Gemini Live và DeepSeek trên hồ sơ thường dùng. [Cách chạy](../../../docs/voice-live-provider.md) yêu cầu tài khoản đã cấu hình. Cả hai lần đều qua control_app, xác nhận đúng thẻ AI trong Chromium và có âm thanh trả về. Các số sau tính bằng mili giây.

| Khoảng đo | Gốc | Có bản vá |
| --- | ---: | ---: |
| Bắt đầu nạp đến khi có danh sách đường dẫn | 2.533 | 152 |
| Nạp tiện ích | 5.081 | 3.996 |
| Tổng nạp tài nguyên trước khi chọn mô hình | 7.779 | 4.277 |
| Gửi yêu cầu đến quyết định điều khiển | 2.710 | 2.442 |
| Hết lời ước tính đến bản chép cuối | 1.196 | 1.218 |
| Hết lời ước tính đến xác nhận từ trang | 12.046 | 8.250 |
| Hết lời ước tính đến khung âm thanh trả về | 14.530 | 11.115 |

Mỗi bản chỉ có một lượt mạng. Lần gốc trước thay đổi dừng khi đang kết nối của #848. Thời gian nạp tiện ích và mạng cũng khác nhau nên chưa thể quy mức giảm toàn hành trình cho bản vá hoặc kết luận đạt p95. Với hồ sơ Pi tạm không nạp các tiện ích cá nhân, ba lần trả lời nhanh đều mất tiếng. [#850](https://github.com/digitopvn/clarkcant/issues/850) theo dõi riêng lỗi đó.
