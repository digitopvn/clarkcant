# Thời gian và chi phí Pi trên mỗi ảnh trong bản nháp README

Trong lần thử Multix có cả website và dashboard, ba ảnh trong bản nháp khớp mã băm và đúng thứ tự ở 390 và 1.280 px. Các bước đã đo mất tổng cộng 79.062 ms, bình quân 26.354 ms mỗi ảnh. Chương trình thử điều khiển đăng nhập và che ảnh trên máy cục bộ. [UX-20](../verification.md) vẫn chờ người thật duyệt ảnh riêng tư.

## Ba lượt thử trước [#887](https://github.com/digitopvn/clarkcant/pull/887)

Mỗi dòng dùng số ảnh khác nhau đã kiểm tra trong bản nháp làm mẫu số. Khi chụp lại, thời gian vẫn gồm lần chụp đầu. Chỉ ảnh được giữ lại mới tính vào số ảnh. Các tổng dưới đây bỏ qua khoảng trống giữa các bước nên chưa cho biết toàn bộ thời gian chờ của người dùng.

| Lượt thử | Số ảnh | Các bước đã đo (ms) | Bình quân (ms/ảnh) | Pi ước tính (USD/phiên) | Pi ước tính (USD/ảnh) |
| --- | ---: | --- | ---: | ---: | ---: |
| 13 · Multix công khai | 2 | 25.803 + 15.033 = 40.836 | 20.418 | 0,00735 | 0,003675 |
| 18 · Vitest công khai | 1 | 19.961 + 15.425 = 35.386 | 35.386 | 0,00938 | 0,00938 |
| 31 · Multix và dashboard cục bộ | 3 | 44.150 + 15.151 + 4.640 + 15.121 = 79.062 | 26.354 | 0,00701538 | 0,00233846 |

- Lượt 13 tính từ bản chép cuối của giọng tổng hợp đến khi có hai ảnh công khai. Lượt 18 bắt đầu bằng văn bản. Ở cả hai lượt, số hạng thứ hai đo từ khi gửi yêu cầu tạo bản nháp bằng chữ đến khi có kết quả.
- Lượt 31 đo lần lượt việc chụp hai ảnh công khai, chụp lại một ảnh bằng giọng tổng hợp, duyệt và che ảnh dashboard, rồi tạo bản nháp. Mốc 15.151 ms bắt đầu khi mở mic và đã gồm 6.654 ms sau bản chép cuối. Hoàn tác mất thêm 12.105 ms.

## Giới hạn của ước tính

Đã đối chiếu các mốc thời gian trong nhật ký với [báo cáo bàn giao](continuity.md). Mỗi lượt có một tệp phiên Pi riêng được tạo trong thời gian thử. [Pi ghi chi phí lũy kế theo phiên](../../../packages/pi-adapter/src/types.ts), nên mỗi dòng dùng một ước tính từ báo cáo bàn giao. Chưa xác minh được hóa đơn hoặc chi phí riêng của từng ảnh. Chi phí nhận dạng giọng nói và vận hành máy chưa được đo.

[Hai lượt tạo bản nháp sau #887](direct-readme-drafts.md) bắt đầu khi đã có sẵn bốn ảnh và không cần mô hình hội thoại để giao tác vụ. Hai lượt đó vẫn dùng dịch vụ giọng nói và được đo riêng. Ba mẫu lịch sử trên chưa đủ để tính p95 hay kết luận [#800](https://github.com/digitopvn/clarkcant/issues/800) đã hoàn tất.
