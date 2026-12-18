# Bàn giao #783 ngày 18/12/2026

Tạm dừng theo yêu cầu sau khi lưu hai nhánh. Bản tích hợp gần nhất đã kiểm tra là [521e54de](https://github.com/digitopvn/clarkcant/commit/521e54de0b83776c683c2787843539f74862d708). Chưa đủ điều kiện phát hành. Không triển khai production, phát hành hay mua hạ tầng. [EPIC](https://github.com/digitopvn/clarkcant/issues/783) và [ma trận](../verification.md) vẫn giữ 17 issue con mở, 10 đang thực hiện và 7 chưa gắn trạng thái. Chưa nghiệm thu phát hành hành trình nào trong 20 hành trình.

## Tiến độ ước tính

Mỗi mốc có trọng số bằng nhau. Các số tròn thể hiện đánh giá kỹ thuật từ các phần chạy được, phần còn thiếu và độ phủ kiểm thử. Chúng không phải tỷ lệ tiêu chí đã nghiệm thu. Trung bình M0–M4 khoảng 66%, toàn bộ khoảng 35%.

| Mốc | Ước tính | Phần đã có và việc còn lại |
| --- | ---: | --- |
| M0 | 85% | [Baseline](baseline.md), ADR-005 và [kế hoạch](../plan.md) đã có. Cần đủ số đo đa nền tảng. |
| M1 | 60% | Có thoại Việt/Anh, sửa ý, ngắt tiếng, xử lý mã phân biệt hoa thường. Cần người nói thật, đo p95 và khắc phục lỗi nhận sai ngôn ngữ. |
| M2 | 55% | [Pi sửa trên bản riêng](selected-pi-edit.md), chạy lệnh, xem và soát bản vá. Chưa gộp so sánh A/B. Thiếu điều khiển Claude Code và Codex. |
| M3 | 65% | [Chọn bốn ảnh, lập bản nháp và hoàn tác](direct-readme-drafts.md). Còn chỉ trỏ theo thời điểm và quyền trên nhiều ứng dụng, màn hình. |
| M4 | 65% | [Đã chụp web công khai, xem README và hoàn tác](public-capture-and-voice.md). Còn lượt website và dashboard thật có quyền, chụp lại bỏ sidebar và xác minh trên dự án khác. |
| M5 | 45% | Orb thu nhỏ và mở lại trên Windows. Còn khởi động lần đầu, quyền mic và thử trên macOS/Linux. |
| M6 | 35% | [Ảnh, bản đồ, chi phí](linked-survey.md) và sửa biểu đồ bằng lời. Còn luồng sáng tạo chưa biết trước và đầu vào chỉnh được. |
| M7 | 40% | [Chỉnh ảnh cục bộ](voice-photos.md), so sánh và hoàn tác. Còn phân nhánh kết quả đến muộn và phục hồi khi chưa rõ phí. |
| M8 | 25% | [Hai tác vụ Pi và hủy đúng đích](two-workers.md), [chi phí một lần chạy](worker-usage.md). Còn phụ thuộc, điều hướng và phục hồi nhiều tác nhân lập trình. |
| M9 | 5% | Có nền widget. Chưa xác minh 30 khung, đánh số, giữ tiêu điểm và trình đọc màn hình. |
| M10 | 5% | Có thành phần tái sử dụng. Còn lưu, mở lại, thay nguồn và cấp lại quyền cho ứng dụng do người dùng tạo. |
| M11 | 10% | Có runtime và web. Còn hành trình máy chủ độc lập, xác thực và khôi phục. |
| M12 | 5% | Có NodeLink. Còn hai máy thật, quyền chủ sở hữu, mất kết nối và chống thực thi lặp. |
| M13 | 5% | Đã thử một số giao diện hẹp. Còn điện thoại, máy tính bảng, camera và chuyển phiên thật. |
| M14 | 15% | Có ma trận và các lần hồi quy. Thiếu bộ giọng tự nguyện, số liệu từng nhóm, bảo mật và 20 hành trình đầy đủ. |

## Chứng cứ và giới hạn

- [#982](https://github.com/digitopvn/clarkcant/issues/978#issuecomment-7832165898) xử lý rút lệnh, sửa biểu đồ đúng đích. [#984](https://github.com/digitopvn/clarkcant/issues/980#issuecomment-7832200934) giữ đúng tên dự án. [#986](https://github.com/digitopvn/clarkcant/issues/983#issuecomment-7832363760) đợi vùng chọn đã lưu. [#987](https://github.com/digitopvn/clarkcant/issues/981#issuecomment-7832892093) che tên tài khoản trên máy chủ thử cục bộ. [#988](https://github.com/digitopvn/clarkcant/issues/868#issuecomment-7832750096) giới hạn tìm dự án kèm tệp và tham chiếu.
- [Sự cố phạm vi](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7798381685) còn chặn phát hành ở [#868](https://github.com/digitopvn/clarkcant/issues/868). Lệnh cấm đến muộn, công cụ liệt kê tên ngoài dự án và gửi tên về nhà cung cấp, kể cả tên tệp môi trường. Không có bằng chứng đọc nội dung bí mật. Chưa biết hết phạm vi. Chỉ thử với môi trường cô lập. Không cấp quyền đọc rộng.
- [Lần chạy Windows đầy đủ đã qua](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7830324339) ở 6b71d022. [Lỗi sau đó](https://github.com/digitopvn/clarkcant/issues/796#issuecomment-7831766566) vẫn cần chạy lại toàn bộ. Tại 521e54de, 10.417 unit test đạt, 40 bỏ qua, 1 todo, 79 tích hợp đạt. Chủ động dừng sau 216 ca Chromium đạt theo yêu cầu tạm dừng. Không kết luận toàn bộ đã qua.
- Trên [#991](https://github.com/digitopvn/clarkcant/issues/991), một giây im lặng từng được tính 0 ms. Bản sửa loại cả ba phiên thiếu kết quả cuối, thoát mã 1. Bốn WAV tổng hợp cho mỗi mô hình đều có kết quả. Độ trễ từ hết âm thanh tới bản chép lời cuối p50/p95 lần lượt là 337/344 ms với 3.5 và 327/469 ms với phiên bản 1. Mỗi bên khớp 3/4 câu và 4/4 lần nhắc nhánh. Cả hai bị cảnh báo từ vựng ở câu sửa ý, mã thoát 3. Cần kiểm tra cách chấm cụm “get user ID” giữa hai cách viết hoa. Không đổi mô hình mặc định. Đây không phải p95 phản hồi của Clark.

## Thứ tự tiếp tục

1. Kiểm tra lại [PR #990](https://github.com/digitopvn/clarkcant/pull/990) của [#989](https://github.com/digitopvn/clarkcant/issues/989), nhánh `codex/795-changes-since-review` tại `a0f24217`. Đã rà soát và 20 kiểm tra CI đạt khi tạm dừng. Nếu đầu nhánh vẫn đúng và chính sách cho phép, gộp rồi cài lại bằng `corepack pnpm install --offline --frozen-lockfile`. Xác minh so sánh và đảo thay đổi trước và sau commit, dùng bản tích hợp. [Tài liệu #245](https://github.com/digitopvn/clarkcant-web/pull/245) đã vào dev.
2. Hai kho đều có nhánh `codex/991-transcription-measurements`. [Mã #991](https://github.com/digitopvn/clarkcant/commit/8948f10fbf3f1e4525733b2a61effaa445f86cbf) qua 78 test, ESLint tập trung và TypeScript gốc. [Tài liệu Anh/Việt](https://github.com/digitopvn/clarkcant-web/commit/a1e7b2b364a8a6cebeff89d0a9843137a54195c3) chưa gộp. Đọc lại báo cáo lỗi từ vựng, cập nhật ADR-003, rà soát độc lập, chạy hồi quy, mở PR tới main và dev tương ứng. Xác minh trên mã đã gộp trước khi đóng issue.
3. Dùng `ak host gate -- corepack pnpm verify:full` khi các cổng thử, gồm 8881, còn trống. Kiểm tra lại #983. Giữ #796 mở cho tối thiểu 200 câu của ít nhất 12 người có đồng ý. Ưu tiên #868 và bằng chứng #800 trên tài khoản được phép. #402 và #520 chi phối tác nhân lập trình ngoài Pi. Không chạy lại công việc gây tác động khi chưa kiểm tra trạng thái.
