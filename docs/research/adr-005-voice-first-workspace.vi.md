# ADR-005 — Một Clark, một không gian làm việc liền mạch

> [English](adr-005-voice-first-workspace.md) (mặc định) · Tiếng Việt

**Đã chốt định hướng sản phẩm** theo [#783](https://github.com/digitopvn/clarkcant/issues/783)
và [#784](https://github.com/digitopvn/clarkcant/issues/784). Việc triển khai và mở tính năng
cho người dùng cần bằng chứng riêng. [Bảng đối chiếu](../conformance-traceability.md) ghi lại
phạm vi đã kiểm thử.

## Quyết định

Giọng nói là cách chính để giao việc cho Clark. Người dùng có thể chỉ vào kết quả,
chỉnh một phần ngay trên vùng làm việc và tiếp tục sau. Khung chat vẫn có đủ chức năng,
mở khi cần. Nếu bắt buộc mở lịch sử hội thoại, mỗi thao tác lại cần thêm một bước
điều hướng và tin nhắn hiện tại dễ bị coi là đối tượng đang chọn. Tách giọng nói thành
ứng dụng riêng sẽ khiến cùng một việc có nhiều định danh và dễ chạy trùng khi thử lại.

Quyết định này thay yêu cầu của bản thiết kế v2 buộc mọi kết quả xuất hiện trong tin
nhắn của trợ lý, kể cả các nhãn “Conversation is the app” và ví dụ về cách trả kết quả
trên [sơ đồ kiến trúc](../system-architecture.png). Giữ nguyên ranh giới thực thi và
tin cậy trong sơ đồ. Vẫn cho phép thiết lập, điều khiển và xem kết quả qua chat, kể cả
lệnh bắt đầu bằng dấu gạch chéo. [Quyết định về nhà cung cấp giọng nói](adr-001-gemini-live-provider.md) giữ nguyên.

## Hệ quả

- Khi đóng chat, người dùng có thể gọi danh sách công việc từ Orb, thao tác trực tiếp
  trên vùng làm việc và xem hoặc dừng đúng lượt chạy. Khi không thể hoặc không muốn
  nói, họ hoàn thành cùng hành trình bằng văn bản và các điều khiển hỗ trợ tiếp cận.
  Vẫn cần sự đồng ý theo quy định của ứng dụng và nền tảng.
- Lập trình viên và người dùng phổ thông đều phải tự tạo được công cụ tương tác,
  kết hợp dữ liệu từ các nguồn đã cấp quyền, sửa từng phần, lưu và biến tấu với dữ liệu
  mới. Bố cục và liên kết sao chép không cấp quyền. Khi sử dụng, kiểm tra lại đối tượng,
  phiên bản và quyền. Ứng dụng chủ giữ các điều khiển đặc quyền.
- Mỗi ngữ cảnh làm việc có một nút chủ quản điều phối siêu dữ liệu. Mỗi cảnh tham
  chiếu các hội thoại, lượt chạy, từng widget cụ thể và phiên bản sản phẩm
  đã tạo. Mỗi nút giữ quyền thực thi và quản lý tài nguyên của mình. Đổi góc nhìn trên
  thiết bị không chuyển việc, lặp lại tác động hay bật mic khác. Xem
  [các mô hình triển khai](../distributed-runtime.vi.md).
- Mở rộng môi trường thực thi và định dạng widget hiện có. Giữ lịch sử, bản nháp,
  mục ghim, quyền và sản phẩm đã tạo khi nâng cấp hoặc quay lại bản trước. Kiểm tra
  đường trở về chat sau khi tắt giao diện mới. Không tự động chuyển người dùng sang giao diện mới.

## Tiêu chí nghiệm thu và trách nhiệm

Đây là **các điều kiện phát hành bổ sung**. Mã tiêu chí cũ giữ nguyên bằng chứng và
kiểm tra an toàn. Cột bên phải đối chiếu yêu cầu cũ về vị trí hiển thị với
[các tình huống đề xuất](https://github.com/digitopvn/clarkcant/issues/796).

| Kiểm tra giữ lại | Điều cần chứng minh thêm |
| --- | --- |
| V01, V16, J1, T44, T62–T63 | UX-01, UX-02, UX-06, UX-16. Bắt đầu khi chưa có mic hoặc tài khoản, hoàn thành thao tác bằng công cụ hỗ trợ tiếp cận khi đóng chat rồi mở lại với đầy đủ lịch sử và bản nháp. |
| V17, T64–T68, T73 | UX-03, UX-04, UX-05, UX-18. Áp dụng câu lệnh đã sửa đúng một lần cho lựa chọn ban đầu. Phân biệt tắt mic, ngắt lời, hủy đúng việc và dừng khẩn cấp. |
| V07–V13, J2, J3, J5, T20–T52 | UX-07–UX-10. Tạo và dùng lại công cụ, hoàn tác một thay đổi, kiểm tra lại quyền và bảo đảm chỉ một nơi điều khiển widget đang hoạt động. |
| V02–V06, V18, J4, T01–T19, T69–T72 | UX-11–UX-15. Kết nối lại, giải quyết xung đột bản nháp, xem đúng phiên bản và xác minh không có thao tác trùng lặp hay trái phép trên các máy độc lập. |
| V14–V15, J6, T53–T61 | UX-17, UX-19, UX-20. Xác minh lựa chọn và vùng chụp chính xác, sự đồng ý, tiếp quản và khôi phục. UX-19 chỉ áp dụng cho tính năng đánh số tùy chọn. |

Kiểm tra [bàn phím](../../apps/web/e2e/accessibility.spec.ts) và
[thư viện widget](../../apps/web/e2e/widget-library.spec.ts) bảo vệ khả năng truy cập ô
soạn thảo và trạng thái khi mở chat. [Kiểm tra điều khiển bằng giọng nói](../../apps/web/e2e/voice-control.spec.ts)
dùng nhà cung cấp theo kịch bản. Các kiểm tra này chưa chứng minh hành trình khi đóng
chat hay khả năng nhận giọng nói thật. Tách [kiểm thử nhà cung cấp](../../apps/web/e2e/voice-live-provider.spec.ts),
thiết bị thật và các máy độc lập khỏi bằng chứng mô phỏng.

#209 tiếp tục phụ trách tính liên tục, #507 phụ trách năng lực thực thi, #764 phụ trách
tương tác thời gian thực và #772/#778 phụ trách độ tin cậy của các điều khiển. #796 quản lý
bằng chứng phát hành, gồm khả năng tự hoàn thành của cả hai nhóm và khôi phục khi
tắt giao diện làm việc mới.

## Phụ lục: bố cục sân khấu là mặc định ([#1135](https://github.com/digitopvn/clarkcant/issues/1135))

Bố cục sân khấu ([#1121](https://github.com/digitopvn/clarkcant/issues/1121)) đưa quyết định này lên màn hình: Orb ở
giữa, kết quả ở hai bên, và chat là ngăn kéo chứa đúng lịch sử và composer đó. Khi còn thiếu phần, nó phải tự chọn
mới bật. Nay nó là mặc định, nên hệ quả ở trên về việc không tự động chuyển người dùng sang giao diện mới không còn
áp dụng cho bố cục này: bản cài chưa ai chọn bố cục sẽ vẽ sân khấu sau khi cập nhật. [DESIGN.vi.md](../../DESIGN.vi.md)
§6.1 mô tả cách nó hoạt động.

- Bố cục cổ điển vẫn là lựa chọn được hỗ trợ trong Cài đặt → Trải nghiệm, bằng một câu nói hoặc gõ, bằng `/layout`,
  hoặc do agent đổi. Lựa chọn đã lưu được giữ nguyên. Đây là đường quay về mà hệ quả ở trên yêu cầu kiểm thử.
- Đây là một bố cục, không phải ứng dụng thứ hai. Lịch sử, bản nháp, mục ghim, quyền, việc đang chạy, định dạng widget
  và các hành động có kiểu đều như nhau ở cả hai, và đổi bố cục không chạy lại gì hay cấp thêm quyền nào.
- Hành trình kiểm tra hành vi phải đúng ở cả hai bố cục. Mặc định bộ kiểm thử trình duyệt chạy chúng trên sân khấu, còn
  `CC_E2E_LAYOUT=classic` chạy đúng các hành trình đó trên bố cục cổ điển (CI chạy lượt này cho thay đổi đang đi vào `main`); các hành trình `stage-*.spec.ts` kiểm tra sân
  khấu khi chat đóng.
- Việc đổi mặc định không thêm bằng chứng nào về giọng nói thật, thiết bị thật hay các máy độc lập. Các tiêu chí
  nghiệm thu ở trên vẫn còn hiệu lực cho những phần đó.
