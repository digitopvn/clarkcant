# Browser Use & Computer Use — Decision and Driver Architecture

> [English](browser-computer-use.md) (mặc định) · Tiếng Việt

**Ngày:** 16/09/2026. Browser Use là capability chung; project `browser-use` là một implementation có thể dùng. Không đồng nhất hai nghĩa.

## 1. Quyết định: core quản trị, packs thực thi

**Đưa control contract, permissions, observation/action correlation, target leases và emergency stop vào core. Đưa browser/OS implementation, model adapters và binaries vào installed driver packs.**

Browser pack được đề xuất sớm cho nhu cầu phù hợp, có thể bundled metadata nhưng binary cài theo nhu cầu. Computer pack optional, xin quyền nâng cao rõ ràng. Cả hai đều thuộc release scope, không phải “có thể nghiên cứu sau”.

| Core | Driver pack |
|---|---|
| Capability schema và target identity | Playwright/browser engine/OS automation CLI |
| Per-node/profile/window/display resource lease | DOM/accessibility/screenshot implementation |
| Consent, input/capture indicator, stop | Vendor vision/computer-action adapter |
| Actions/effects ledger và evidence | Linux virtual desktop image, macOS helper integration |
| Takeover, pause, audit, retention | Driver-specific setup/healthcheck |
| Security/data egress/budget | Site/app knowledge recipes |

Không để một browser extension tự mở root shell/full-disk access hoặc bypass node policy. Cũng không ép mọi người tải Chromium và virtual desktop dù chỉ dùng note/calendar API.

## 2. Lựa chọn implementation

| Candidate | Đánh giá cho sản phẩm | Quyết định |
|---|---|---|
| Playwright trực tiếp, TS | DOM/locator, browser contexts; giữ Pi làm planner, dễ typed adapter | **First-party browser driver mặc định**; pin browser/library pair |
| Playwright MCP | Tái dùng tools/accessibility snapshots qua MCP; plugin interop tốt | Certified alternative path; không chạy thêm autonomous planner [R11] |
| Browser Use | Agent-oriented browser stack, có SDK/CLI/hosted lựa chọn | Optional pack/backend, không bắt buộc Python/cloud hay agent loop thứ hai [R12] |
| Native computer model tools | Có thể mạnh trên screenshot tasks nhưng vendor schema khác Pi tools | Adapter riêng khi đã test; không giả Pi hiểu nguyên mọi vendor protocol [R13–R14] |
| Peekaboo macOS driver | Screenshot/accessibility/input automation phù hợp macOS | Candidate mặc định cho macOS pack, pin/version/TCC/signing spike [R15–R16] |
| Linux virtual desktop + input adapter | Chạy GUI app trên VPS có display environment riêng | **First-party isolated runner profile**; adapter nhỏ, reuse existing engines [R14] |

Playwright MCP tuyên bố không là security boundary. Không xem browser context hoặc chạy headless là security sandbox [R11]. Browser process/container phải có own isolation policy. Chữ “API-first” ở đây là lựa chọn kỹ thuật, không promise mọi website có API.

## 3. Escalation policy

1. Structured API/MCP capability đúng chức năng và có grant.
2. Browser DOM/accessibility tools khi cần workflow web không có connector phù hợp.
3. Screenshot/vision trong managed browser cho canvas/visual-only regions.
4. Computer Use cho native app hoặc desktop-level interaction thật sự cần.

Mỗi bước mở thêm quyền/đích cần consent tương ứng. API 403, CAPTCHA, OAuth denied hoặc protected content không phải tín hiệu để tự chuyển sang computer driver lách hạn chế. Tác vụ không thể làm hợp lệ thì explain limitation và giữ user control.

## 4. Unified observe-act contract

```typescript
interface AutomationTarget {
  targetId: string;
  nodeId: string;
  kind: 'browser-profile' | 'native-desktop' | 'virtual-desktop';
  resourceVersion: string;
  sessionId: string;
}
interface Observation {
  observationId: string;
  targetId: string;
  leaseEpoch: number;
  capturedAt: string;
  accessibilityRef?: string;
  screenshotRef?: string;
  viewport?: { width: number; height: number; scale: number };
  foregroundWindowRef?: string;
}
interface AutomationAction {
  actionId: string;
  targetId: string;
  observationId: string;
  leaseEpoch: number;
  operation: string; // Typed action union in implementation.
  arguments: object;
  expectedTargetVersion: string;
}
```

Target/observation/lease do host cấp, không tự tin vào coordinates do model gửi mà không context. Typed commands gồm navigate/read/snapshot/click/fill/scroll/key/input/capture, nhưng sensitive effects vẫn đi qua policy.

Browser: prefer stable locator/element reference từ recent observation; locator not found thì observe lại, không random click fallback. Native: validate window/display/scale trước input; nếu target changed/observation expired thì refresh. OS không enforce được app-only containment phải nói rõ capture/input grant thực tế rộng hơn app selection.

### Chụp ảnh trình duyệt

Máy chủ tin cậy có thể gọi [`BrowserDriver.captureArtifact`](../packs/browser-playwright/src/driver.ts) với yêu cầu chụp còn hiệu lực và quyền chụp riêng. [Bộ phận chụp ảnh](../packs/browser-playwright/src/capture.ts) nhận vùng đang hiển thị, toàn trang, một phần tử đã quan sát hoặc hình chữ nhật có tọa độ nguyên tính bằng pixel CSS trong vùng hiển thị. Trình điều khiển kiểm tra quyền sử dụng phiên, đích, bố cục và giới hạn ảnh. Cần quan sát lại sau khi cuộn, đổi trang hoặc người dùng tiếp quản. Hộp nhập thông tin xác thực, khung lồng nhau hoặc hệ tọa độ chưa hỗ trợ có thể khiến thao tác bị từ chối.

Khi chụp thành công, kết quả gồm ảnh PNG trong bộ nhớ, kích thước, mã băm SHA-256 và thông tin nguồn gồm địa chỉ gốc, vùng hiển thị, vị trí cuộn, độ thu phóng và phiên bản bố cục. Đường gọi `act` thông thường bỏ ảnh và chỉ trả biên nhận. Bản xem trước khi tiếp quản vẫn tách riêng. Mọi ảnh thô đều là dữ liệu riêng tư. Lệnh chụp chưa che được mọi nội dung nhạy cảm và không cấp quyền lưu, chia sẻ hay gửi điểm ảnh đến mô hình.

Khi tạo hồ sơ trình duyệt, máy chủ có thể đặt `reducedMotion: true`. Trang hỗ trợ tùy chọn này có thể hiển thị bố cục tĩnh. Nếu hiệu ứng vẫn chạy, trình điều khiển vẫn từ chối chụp. Tùy chọn `deviceScaleFactor` nhận giá trị từ 1 đến 3. Tọa độ và kích thước ảnh vẫn tính bằng pixel CSS. Các thông số này chỉ áp dụng cho trình duyệt, không mô tả màn hình vật lý.

Khi trang đã ổn định, `observe()` có thể trả về tối đa 128 vùng trong `captureRegions`. Mỗi vùng có vai trò, tọa độ nguyên và dấu hiệu cho biết vùng có bị cắt ở mép khung nhìn hay không. Vùng này chỉ giúp chọn khung ảnh. Không dùng nó để nhấp, xác nhận nội dung bên dưới lớp phủ hoặc cấp quyền. Dùng đúng lượt quan sát và quan sát lại trước khi đổi vùng cắt.

[`inspectCaptures`](../packs/browser-playwright/src/inspect-captures.ts) đối chiếu mã băm và kích thước từng tệp PNG rồi giải mã trong một phiên Chromium riêng không kết nối mạng. Máy chủ tin cậy có thể thêm `mask` cho từng ảnh. Đặt `sourceDigest` bằng mã băm của PNG gốc, `space` là `image-px` và `rectangles` là danh sách từ 1 đến 128 hình chữ nhật có các trường `x`, `y`, `width` và `height`. Đo từ góc trên bên trái của ảnh sau khi cắt, không nhân với hệ số tỉ lệ của thiết bị. Hàm làm tròn các cạnh có tọa độ lẻ ra phía ngoài rồi tô đen hoàn toàn những điểm ảnh được chọn. Nếu mã băm đã cũ, thông số che không hợp lệ hoặc có vùng vượt ra ngoài ảnh, hàm từ chối ảnh đó và không trả về dữ liệu ảnh.

Hàm loại ảnh đơn sắc cả trước và sau khi che rồi so sánh các ảnh kết quả để loại ảnh trùng toàn bộ điểm ảnh. Khi có `mask`, hàm mã hóa lại thành PNG mới ngay cả khi ảnh gốc nhỏ hơn. Hàm chỉ trả về WebP nếu tệp nhỏ hơn PNG tương ứng và giải mã ra đúng từng điểm ảnh. Khi không có `mask`, hàm vẫn có thể trả về PNG gốc. Hàm không tự phát hiện nội dung nhạy cảm. Máy chủ vẫn phải kiểm tra nội dung ảnh và quyền sử dụng trước khi lưu, chia sẻ hoặc gửi ảnh đến mô hình.

Cả `inspectCaptures` và [bước kiểm tra ảnh trong README](../packs/browser-playwright/src/readme-images.ts) đều yêu cầu Chromium chạy trong môi trường cách ly của trình duyệt. Nếu không khởi động được thì không thể xác minh. Clark dựng bản Markdown dự kiến ngoại tuyến ở hai độ rộng 390 và 1280 pixel CSS, tắt JavaScript và chỉ tải các ảnh PNG sắp thêm. Clark kiểm tra thứ tự, khả năng giải mã và việc ảnh có vừa chiều ngang hay không. Bản xem trước bỏ qua chú thích và [các khối trang trí được hỗ trợ](../packages/contracts/src/readme-gallery-lines.ts). README vẫn giữ nguyên mã gốc. Cần có dòng trống để tách phần trang trí khỏi nội dung Markdown thông thường. Mỗi nhóm có thể chứa đoạn văn, tiêu đề hoặc khung căn giữa, liên kết đơn giản, nhãn được nhấn mạnh, hình ảnh và thẻ xuống dòng. Clark cũng bỏ qua khối cấu hình của trình tạo trang ở đầu tệp, ghi chú nhiều dòng cho người viết và các phần thu gọn `<details>`, đồng thời không bao giờ đặt ảnh vào phần thu gọn. Trong câu có thể có các thẻ vô hại như `<br>`, `<kbd>` hoặc một liên kết đơn giản. Các hình được hỗ trợ có thể có chiều cao tính bằng pixel với giá trị dương tối đa bốn chữ số. Clark còn có thể bỏ qua một bảng nhà tài trợ đứng riêng có ba ô mỗi hàng gồm logo căn giữa có liên kết, tên in đậm có liên kết và mô tả dạng văn bản. Mỗi hàng cần thẻ mở và đóng riêng dòng, mỗi ô nằm trên một dòng. Giữa các hàng có tối đa một dòng trống. Giới hạn mỗi nhóm là 128 dòng và 16.384 đơn vị mã UTF-16. Nếu gặp mã HTML trực tiếp khác, Clark không áp dụng thay đổi. Bước kiểm tra này không đánh giá các ảnh còn lại và không đảm bảo bố cục trên trang lưu trữ mã nguồn.

Trên Ubuntu, [AppArmor có thể hạn chế không gian tên người dùng của Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md). [Tác vụ kiểm tra CI](../.github/workflows/ci.yml) thử khởi động Chromium trong môi trường cách ly. Trên máy chạy CI tạm thời có giới hạn này, tác vụ chỉ cấp quyền cho đúng hai tệp thực thi của Playwright: Chromium không giao diện và Chromium đầy đủ. Chromium đầy đủ mở cửa sổ để người dùng đăng nhập vào dashboard. Clark không thay đổi chính sách hệ điều hành trên máy người dùng. Nếu không khởi động được môi trường cách ly, chức năng kiểm tra ảnh và đăng nhập dashboard sẽ không khả dụng.

## 5. Managed browser profiles

Mỗi profile gắn node, purpose, account/trust scope. Không tự attach user Chrome hoặc đọc hệ cookies cá nhân. Native profile import là future explicit workflow nếu làm, không mặc định.

Download/upload cho phép theo approved roots; archive/file payload scan/type/size and execution boundaries. Screenshots, DOM snapshots, console logs có thể chứa secrets hoặc content nhạy cảm; default bounded retention/redaction. Agent nhìn webpage là input không tin cậy, không phải system instructions.

Khi **người dùng tiếp quản**, [trình điều khiển trình duyệt](../packs/browser-playwright/src/driver.ts) tạm dừng tự động hóa. Trong thời gian này hoặc sau lệnh Dừng, tác nhân không thể đọc trang, tìm nút hay ô nhập, xem trước, chụp ảnh hoặc thao tác trên trang. Trình điều khiển hủy thao tác nhập đang chờ và loại bỏ phản hồi của yêu cầu tải trang còn chờ khi bàn giao, cùng kết quả quan sát của phiên điều khiển trước. Trang vẫn có thể phản ứng với thao tác đã nhận, kể cả bằng cách chuyển sang trang khác. Sau khi người dùng chủ động trả quyền, bên gọi phải quan sát lại trước khi thao tác. Để nhận ảnh chụp, bên gọi cần quyền chụp riêng và quyền sử dụng phiên còn hiệu lực. Việc trả quyền không tự cấp hai quyền này.

Thao tác đã gửi vẫn có thể có hiệu lực. Nếu trình điều khiển không xác minh được kết quả bấm hoặc điền ô, [nhật ký tác vụ](../apps/runtime/src/browser-effects.ts) ghi nhận kết quả chưa rõ mà không lưu nội dung đã nhập. Dù đã quan sát lại, tác nhân phải đối soát kết quả trước khi bấm tiếp hoặc điền lại ô có kết quả chưa rõ.

Các kiểm tra này áp dụng ở trình điều khiển. Tác vụ chụp trang công khai không đăng nhập. Bước duyệt cục bộ tùy chọn bên dưới cần cấp quyền riêng. Người dùng phải tự nhập mật khẩu, chấp thuận OAuth và nhập mã xác minh. Không ghi lại phím người dùng bấm hoặc gửi thông tin đăng nhập cho mô hình.

Browser preview không reuse main conversation WebContents. Link/redirect đi qua URL policy; raw CDP endpoint không đưa cho widget hoặc peer không có session grant. Embedded mini-app và browser automation target là hai security contexts khác nhau.

### Duyệt một trang riêng tư trên máy này

Dùng [công cụ thử cục bộ](../tools/probe-protected-view.mjs) với tài khoản dùng một lần trên dịch vụ đáng tin cậy tại `http://127.0.0.1` có ghi rõ cổng. Từ thư mục mã nguồn đã cài Chromium có sandbox, thay bốn đối số dưới đây. Hai trang phải cùng nguồn, chạy được khi tắt JavaScript và có đường dẫn khác nhau. Trang đích phải chỉ đọc, không có chuỗi truy vấn, phần sau dấu thăng hay phần tử trong Shadow DOM do trang tạo. Không đưa liên kết riêng tư hoặc thông tin đăng nhập vào lệnh.

```sh
node tools/probe-protected-view.mjs "SIGN_IN_URL" "READ_ONLY_URL" "ACCOUNT_SELECTOR" "SIGNED_OUT_SELECTOR" --observe --capture --vi
```

1. Dùng một bộ chọn CSS cho nhãn tài khoản duy nhất đang hiển thị và một bộ chọn cho dấu hiệu chưa đăng nhập. Nhập tên tài khoản cần đối chiếu khi cửa sổ dòng lệnh hỏi. Chỉ đăng nhập trong cửa sổ trình duyệt mới. Thông điệp giao thức trình duyệt có thể chứa dữ liệu biểu mẫu trong [tiến trình điều khiển trình duyệt](../packs/browser-playwright/src/protected-process.ts) riêng. Kênh trả kết quả về Clark chỉ chuyển yêu cầu trả quyền, thông báo từ chối hoặc một ảnh đã kiểm tra kèm thông tin lần chụp. Hai tiến trình vẫn chạy bằng cùng tài khoản hệ điều hành.
2. Kiểm tra tài khoản, rồi gõ `XONG` trong cửa sổ dòng lệnh để trả quyền. Trình điều khiển tải lại trang trước và sau khi chụp vùng hiển thị 1280 × 720. Nếu tên không khớp, trang yêu cầu đăng nhập hoặc kiểm tra thất bại, Clark không nhận ảnh. Việc đối chiếu dựa vào nhãn mà dịch vụ hiển thị nên không xác minh độc lập được chủ tài khoản.
3. Duyệt ảnh ngoại tuyến. Trước khi chuyển ảnh, trình điều khiển tô đen nhãn tài khoản đã xác minh cùng phần viền quanh nhãn, đối chiếu từng điểm ảnh của PNG mới rồi kiểm tra lại tài khoản. Nhãn phải là một dòng chữ đơn giản, hiển thị đầy đủ và đứng yên. Nội dung chồng lên nhãn, phần tử do CSS tạo, bộ lọc, phông chữ do trang định nghĩa hoặc vị trí không chắc chắn có thể khiến lần chụp bị từ chối. Kiểm tra toàn ảnh để tìm những chỗ khác có tên tài khoản hoặc thông tin riêng tư. Khi trình duyệt xác định được vùng nội dung chính cạnh thanh bên, chọn **Bỏ thanh bên** để xem trước khung cắt trên ảnh cục bộ. Kiểm tra và điều chỉnh khung trước khi áp dụng. Để chọn vùng khác, chẳng hạn một biểu đồ, chọn **Cắt ảnh** trước khi tự che vùng nào. Kéo chọn vùng cần giữ hoặc nhập x, y, chiều rộng và chiều cao theo điểm ảnh. Chọn **Áp dụng cắt ảnh**. Kiểm tra kích thước và tọa độ góc trên bên trái so với ảnh gốc. Kéo hoặc nhập tọa độ để che thông tin riêng tư trên phần ảnh còn lại, tính từ góc trên bên trái mới. Chỉ cắt ảnh thì chưa thể lưu. Nếu thao tác mới làm ảnh trống hoặc không thay đổi ảnh, chọn **Giữ ảnh trước** để duyệt lại phiên bản gần nhất. Hoàn tác lần lượt các vùng đã che rồi chọn **Hoàn tác cắt ảnh** để trở về ảnh đầy đủ. Nhãn tài khoản vẫn được che. Escape hủy ảnh. Mặc định chỉ cho xem. Muốn cho phép lưu, thêm `--save-in "THƯ_MỤC_CÓ_SẴN"` từ đầu trên hệ thống tệp cục bộ hỗ trợ liên kết cứng. Dùng thư mục riêng do bạn kiểm soát. Giữ nguyên vị trí thư mục và tránh để ứng dụng khác ghi vào đó. Nếu chưa xác nhận được kết quả lưu, kiểm tra tệp mới hoặc tệp ẩn ghi dở trong thư mục ban đầu trước khi thử lại. Sau khi tự che thêm ít nhất một vùng, kiểm tra toàn ảnh rồi chọn **Lưu ảnh** để tạo tệp PNG mới. Hoàn tác không thu hồi tệp đã lưu. Công cụ không tự đính kèm tệp vào hội thoại. Nếu sau đó gửi tệp, bạn có thể chia sẻ nội dung với mô hình.

Bỏ `--vi` để dùng tiếng Anh và gõ `READY` khi trả quyền. Nhấn Ctrl+C để dừng. Phiên thử kéo dài tối đa năm phút. Công cụ chưa hỗ trợ đăng nhập từ xa, ứng dụng cần JavaScript hoặc tự phát hiện mọi thông tin nhạy cảm.

Trình điều khiển cục bộ có thể che thêm các vị trí có tên tài khoản và cả thanh bên khi cần. Ô mật khẩu trong phần cài đặt đã đóng bên dưới vùng nhìn thấy chỉ được phép còn trên trang nếu trình điều khiển xác minh được ô không hoạt động và không hiển thị điểm ảnh nào. Clark vẫn dừng chụp nếu thấy yêu cầu nhập mật khẩu, còn bước xác minh hoặc chưa chắc đã che kín. Hãy kiểm tra toàn bộ ảnh trước khi chia sẻ.

### Chia sẻ ảnh đã che với cuộc trò chuyện

Để thử trên máy này, khởi động runtime hoặc ứng dụng máy tính từ cửa sổ dòng lệnh tương tác với tùy chọn `--dashboard-review /đường/dẫn/tuyệt/đối/review.json`. Mặc định tính năng này tắt. Khi chạy `dev:desktop`, tùy chọn này tắt phím tắt của Vite để dành phần nhập từ dòng lệnh cho Clark. Đặt tệp ngoài thư mục dự án. Thay cả sáu giá trị bằng thông tin của một dự án đã lập chỉ mục và dịch vụ cục bộ đáng tin cậy đáp ứng các yêu cầu trên. Dùng đường dẫn tuyệt đối, hai URL khác nhau không có chuỗi truy vấn và tài khoản dùng một lần. Không ghi thông tin bí mật hay tên tài khoản vào tệp.

```json
{
  "projectDirectory": "/home/me/Atlas",
  "repository": "example/atlas",
  "signInUrl": "http://127.0.0.1:8123/login",
  "documentUrl": "http://127.0.0.1:8123/reports",
  "accountSelector": "header strong",
  "signedOutSelector": "form[action='/login']"
}
```

1. Nói “Chụp vài ảnh của Atlas website và Atlas dashboard.” Clark chỉ đề nghị bước này khi bạn yêu cầu rõ cả hai và đã chụp được trang công khai theo các điều kiện bên dưới. Quyền chụp trang công khai không cho phép mở trang riêng tư.
2. Kiểm tra dự án, cuộc trò chuyện, tác vụ và máy trong cửa sổ dòng lệnh. Nhấn Enter để từ chối hoặc gõ `CHỤP` để cho phép quan sát và chụp. Đăng nhập và trả quyền theo hướng dẫn trên. Mỗi lần chỉ duyệt một ảnh, tối đa năm phút kể cả đăng nhập. Dừng khẩn cấp sẽ hủy phiên đang duyệt. Tắt tiếng Clark vẫn giữ phiên.
3. Clark cũng che nhãn tài khoản khi bạn duyệt ảnh ở đây. Bạn có thể cắt ảnh một lần trước khi tự che thêm. Hãy tự che ít nhất một vùng và kiểm tra toàn bộ phần ảnh còn lại trước khi chia sẻ. Nhấn Escape để bỏ ảnh hoặc chọn **Chia sẻ bản xem trước với cuộc trò chuyện này**. Ứng dụng có quyền truy cập cuộc trò chuyện có thể xem phiên bản này. Runtime chỉ nhận ảnh PNG đã duyệt và thông tin xác minh. Ảnh hết hạn cùng kết quả công khai, tối đa mười phút từ lúc chụp trang công khai. Ảnh cũng mất khi bị đẩy khỏi bộ nhớ tạm hoặc khi khởi động lại. Clark không tự đính kèm, lưu thành tệp hay gửi ảnh cho mô hình.
4. Kiểm tra ảnh dashboard trước khi đính kèm. Ảnh đứng cùng các ảnh công khai của yêu cầu đó, đúng vị trí bạn đã nói trong câu. Khi đính kèm, máy lưu tất cả ảnh đang hiện, theo đúng thứ tự, và giữ nguyên nội dung bạn đang gõ. Khi gửi tin nhắn, mô hình có thể thấy ảnh. Lệnh chụp lại theo số chỉ áp dụng cho ảnh công khai. Nếu dự án, quyền hoặc tài khoản thay đổi lúc duyệt, hãy yêu cầu chụp lại.

Khi bạn yêu cầu dashboard theo cách này, phần công khai vẫn chạy bình thường. Báo cáo tác vụ cho biết ảnh dashboard đang chờ, lý do và cách đi tiếp. Clark không hỏi mật khẩu và không tính trang đó là đã chụp. Ngoài cách duyệt ở cửa sổ dòng lệnh, bạn có thể thêm ảnh ngay trong phần xem trước bằng **Thêm ảnh dashboard**. Ứng dụng máy tính xin quyền chụp riêng và bạn tự khoanh vùng. Trình duyệt chia sẻ được màn hình sẽ hỏi bạn lấy thẻ nào. **Chọn ảnh có sẵn** nhận tệp PNG, JPEG hoặc WebP. Bỏ qua dashboard thì bạn vẫn hoàn tất được với các ảnh còn lại. Máy chạy Clark chỉ nhận [ảnh đó](../apps/runtime/src/desktop-shot.ts) cho đúng ảnh đang chờ, khi ảnh còn hạn và quyền chụp còn hiệu lực. Clark từ chối nếu cửa sổ đã dịch chuyển, ảnh đã hết hạn, ảnh trống hoặc ảnh chụp cho yêu cầu khác. Clark không tự che gì trong ảnh màn hình của bạn, nên hãy kiểm tra trước khi đính kèm. Ảnh chỉ ở bộ nhớ tạm và hết hạn cùng cặp ảnh công khai. Khi cả cửa sổ dòng lệnh và ứng dụng máy tính cùng đưa ảnh cho một lần chụp, ảnh được nhận trước sẽ được giữ. Ảnh còn lại không được dùng và Clark báo cho bạn biết.

Nếu máy đang bận duyệt ảnh khác hoặc bạn kết thúc mà chưa chia sẻ, hãy mở cả hai ảnh trong báo cáo công khai ban đầu. Khi chỉ cặp ảnh đó hiện trên màn hình, hãy gõ “Thử lại ảnh dashboard” hoặc bật mic và nói ngay câu này. Yêu cầu ban đầu phải bao gồm dashboard. Bạn có thể thử lại một lần khi cặp ảnh còn hiệu lực. Kiểm tra lại cửa sổ dòng lệnh và quyết định có cho phép chụp hay không. Clark giữ nguyên ảnh công khai và hạn xem ban đầu. Lần thử lại không thể thay thế ảnh dashboard đã chia sẻ.

Để bỏ thanh bên, hãy nói “Thử lại ảnh dashboard, bỏ sidebar.” Nếu nhận diện được vùng chính, Clark chọn sẵn vùng cắt trên khung hình đầu tiên để bạn điều chỉnh ngay tại máy. Nếu không, bạn có thể tự chọn vùng. Hãy kiểm tra khung hình, chỉnh vùng cắt và che chi tiết riêng tư trước khi chia sẻ. Mỗi khung hình mới cần được duyệt lại. Yêu cầu chụp lại theo số thứ tự chỉ áp dụng cho ảnh công khai.

Phạm vi thử nghiệm là dịch vụ cục bộ đã cấu hình. Chưa xác minh khả năng tự tìm trang riêng tư từ tên dự án hoặc đăng nhập bằng tài khoản thật trên hệ thống đang vận hành.

### Kiểm tra trang chủ công khai của dự án

Trong bản dựng từ mã nguồn có tính năng thử nghiệm này, hãy nói hoặc gõ “Chụp ảnh trang chủ của Atlas.” Bạn nói theo thứ tự và từ ngữ nào cũng được, chẳng hạn “chụp giùm trang chủ với trang giá của Atlas rồi nhét vô README”. Dùng đúng tên của một dự án đã lập chỉ mục trong thư mục được phép, hoặc bỏ qua tên khi chỉ có một dự án. Yêu cầu kèm điều kiện, địa chỉ hoặc việc khác sẽ được xử lý trong cuộc trò chuyện như bình thường. Khi chủ máy chỉ nêu một dự án trong chỉ mục bằng tin nhắn thuần văn bản, Clark có thể [bắt đầu chụp trang công khai](../apps/runtime/src/website-capture-turn.ts) mà không cần mô hình chat. Nếu dùng giọng nói, bạn vẫn cần cấu hình nhận dạng. Nếu Clark nghe sai tên, hãy nói lại cả câu hoặc gõ yêu cầu. [Công cụ của Clark](../apps/runtime/src/website-capture-tool.ts) cần tệp `README.md` ở thư mục gốc được Git theo dõi và chưa sửa, địa chỉ kho từ xa khớp với kho GitHub công khai có trang chủ HTTPS tại đường dẫn gốc, GitHub CLI đã lưu đăng nhập và Chromium chạy được trong môi trường cách ly. Yêu cầu trực tiếp kèm URL vẫn dùng trình duyệt dành cho địa chỉ được chỉ định.

Bạn có thể ngắt câu trước “và” hoặc “để”, chẳng hạn “Chụp vài ảnh trang web, và bảng điều khiển của Atlas, để đưa vào README.” Hãy giữ nguyên tên dự án. Nếu Clark nghe chưa rõ yêu cầu chụp lại, hãy giữ cặp ảnh trên màn hình, bật lại mic và nói “Chụp lại hình thứ hai, bỏ thanh bên.” Bạn cũng có thể gõ câu này.

Báo cáo phân biệt trường hợp thiếu liên kết đến trang hướng dẫn với trường hợp Clark chưa xác minh được ảnh của trang đó. Lần chụp không tự đăng nhập dashboard hay tự sửa README. Đó là bước tiếp theo của bạn trong cùng phần xem trước.

Để chụp tối đa hai ảnh, hãy yêu cầu “Chụp vài ảnh trang web của Atlas.” Chỉ khi bạn yêu cầu nhiều ảnh trang web, Clark mới [tìm trang hướng dẫn](../apps/runtime/src/project-website.ts). Clark tìm tối đa hai liên kết Markdown trực tiếp khác nhau trong README đến các trang hướng dẫn công khai cùng nguồn HTTPS, chẳng hạn `https://atlas.example/guides/setup`. Yêu cầu chụp nêu các địa chỉ đủ điều kiện trước khi bạn duyệt. Nếu trang đầu không tải được hoặc không cho ảnh riêng đạt yêu cầu, Clark có thể thử trang thứ hai trong danh sách một lần. Clark có thể chụp trọn phần mở đầu ngay phía trên hình minh họa lớn. Báo cáo cho biết khi nào Clark dùng trang thứ hai. Khi chụp lại, Clark chỉ quay lại đúng trang đã tạo ra ảnh đó. Nếu không có trang phù hợp, bạn có thể chỉ nhận được ảnh trang chủ. Nếu bạn yêu cầu chụp trang chủ, Clark chỉ chụp trang đó. Nếu bạn nhắc đến trang giá, riêng hoặc cùng trang chủ, Clark chụp thêm trang giá mà README liên kết tới, hoặc `/pricing` trên cùng trang web.

Clark chỉ tra cứu địa chỉ khi được phép đọc và không bị cấm chụp. Nếu chính sách yêu cầu phê duyệt, hãy kiểm tra các địa chỉ trước khi xác nhận. Với mỗi trang, Clark kiểm tra lại quyền rồi tải trang bằng một hồ sơ trình duyệt mới đã tắt JavaScript. Trang không hiện gì theo cách đó được mở lần thứ hai trong một hồ sơ mới khác, cách ly, nơi mã của chính trang được chạy. Mã đó chỉ được đọc, bằng yêu cầu GET thường, từ đúng địa chỉ của trang. Địa chỉ khác, phương thức khác, kết nối trực tiếp, tiến trình nền của trang, cuộc gọi ngang hàng, cửa sổ, hộp thoại, biểu mẫu và tải xuống đều bị từ chối, và câu trả lời không phải là trang được yêu cầu thì không chạy mã nào. Số yêu cầu, dung lượng và thời gian đều có giới hạn. Còn một kẽ hở đã biết: những gì trang nhờ trình duyệt đọc trước (link prefetch, speculation rules) có thể đến đúng địa chỉ của trang mà không được đếm; trình duyệt đó không phân giải được địa chỉ nào khác và không có đăng nhập nào của bạn. Ảnh được chụp khi trang đã đứng yên và mã đã tắt. Báo cáo cho biết khi có thứ trang cần mà bị từ chối hoặc khi chuyển động đã bị dừng. Tác vụ chụp trang công khai không đăng nhập, mở bảng điều khiển hay sửa kho mã. Dừng tác vụ sẽ loại bỏ ảnh chưa xác minh. Chỉ tắt tiếng trả lời thì tác vụ vẫn chạy.

Trong báo cáo tác vụ, chọn **Xem trước ảnh chụp** hoặc **Xem trước 2 ảnh chụp**. Kiểm tra từng ảnh xem có thông tin riêng tư hay không. Ban đầu, ảnh trang chủ đứng trước ảnh trang hướng dẫn. Bạn có thể chọn **Đưa lên trước**, **Bỏ ảnh** hoặc **Hoàn tác** trước khi đính kèm. Máy chạy Clark giữ tối đa bốn ảnh xem trước trong bộ nhớ, mỗi ảnh tối đa mười phút. Một cặp được tính là hai ảnh và hết hạn cùng lúc. Khởi động lại sẽ xóa các ảnh xem trước. Cuộc trò chuyện lưu địa chỉ trang, kích thước, mã băm và hạn xem.

Nếu đã cuộn ra xa trong cuộc trò chuyện dài, hãy mở lại báo cáo đó để xem thứ tự, các ảnh đã bỏ và lịch sử hoàn tác. Clark kiểm tra lại ảnh đã chọn và nhận ra những ảnh đã đính kèm vào bản nháp hiện tại. Các lựa chọn này chỉ được giữ trong cuộc trò chuyện hiện tại khi ảnh còn xem được.

Nếu tải lại cùng thẻ trình duyệt trước khi đính kèm, hãy mở lại báo cáo. Khi trình duyệt cho phép lưu theo thẻ,
Clark có thể khôi phục thứ tự, ảnh đã bỏ và lịch sử hoàn tác cho đúng cặp ảnh trên cùng máy chạy Clark. Clark kiểm tra
lại ảnh khi bạn mở xem. Thẻ chỉ lưu thông tin nhận diện ảnh xem trước và thao tác chỉnh sửa. Tải lại không tự đính kèm,
chụp lại hay khôi phục quyền. Hãy kiểm tra thứ tự trước khi nói số ảnh. Nếu ảnh đã hết hạn, hãy yêu cầu chụp mới.

Khi đang mở một phần xem trước đã tải xong, gõ “Đổi chỗ hai ảnh chụp màn hình” nếu có hai ảnh, hoặc gọi ảnh theo số: “Đổi ảnh 1 với ảnh 3”, “Bỏ ảnh số 2”. Thứ tự tính theo vị trí trên màn hình, và cũng có thể gọi ảnh theo trang: “Bỏ ảnh dashboard”, “Bỏ ảnh trang chủ”, “Đổi chỗ ảnh dashboard và ảnh 1”. “Lấy lại ảnh trang chủ” đưa lại ảnh đã bỏ; nếu chỉ bỏ một ảnh thì “lấy lại ảnh 2” cũng được. “Khôi phục danh sách ảnh chụp màn hình trước đó” hoàn tác thay đổi gần nhất, kể cả khi chỉ còn một ảnh. Bạn cũng có thể bật mic trong lúc xem ảnh và nói một trong các câu trên ngay ở lượt đầu tiên. Để sửa tiếp bằng lời, hãy mở lại phiên thoại. Nếu Clark chưa xác nhận được thay đổi, hãy kiểm tra thứ tự trước khi thử lại. Ảnh gốc và các tệp đã đính kèm vào bản nháp vẫn nguyên vẹn. Số không có ảnh nào thì không thay đổi gì và Clark nói rõ.

Để thay một ảnh, chỉ mở một bản xem trước và chờ cả hai ảnh tải xong. Chọn **Chụp lại** bên cạnh ảnh hoặc gõ “Chụp lại hình thứ hai, bỏ thanh bên.” Số thứ tự tính theo vị trí trên màn hình. Nếu bạn đổi chỗ hai ảnh ban đầu, ảnh thứ hai là ảnh trang chủ. Nếu dùng giọng nói, hãy bật mic khi đang xem cặp ảnh và nói yêu cầu này ngay ở lượt đầu tiên. Trong lúc nói, hãy giữ cặp ảnh trên màn hình và giữ nguyên thứ tự.

Để chỉ chụp biểu đồ, hãy nói “Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar.” Trong phần nội dung chính của trang công khai đã chọn, Clark tìm một ảnh tĩnh hoặc hình SVG nội tuyến hiện đầy đủ, có nhãn chứa “chart” hoặc “biểu đồ”. Nhãn do trang cung cấp nên bạn cần kiểm tra lại ảnh trước khi đính kèm. Nếu không tìm thấy, có nhiều biểu đồ hoặc hình bị che, Clark giữ nguyên cặp ảnh ban đầu. Yêu cầu này không mở được dashboard riêng tư.

Clark chỉ mở lại trang công khai tương ứng với ảnh đã chọn. Nếu bạn yêu cầu bỏ thanh bên nhưng Clark không thể [chọn vùng chụp](../packs/browser-playwright/src/content-frame.ts) phù hợp, Clark giữ nguyên cặp ảnh. Nếu thành công, hãy xem cặp ảnh mới trong báo cáo tác vụ. Báo cáo cho biết khi ảnh PNG mới giống hệt ảnh trước. Ảnh còn lại, thứ tự và hạn xem không đổi. Nếu mất phản hồi, hãy kiểm tra báo cáo. Gửi lại yêu cầu cho cùng cặp ảnh sẽ không tạo thêm tác vụ chụp lại.

Khi bạn chọn **Đính kèm cả 2 ảnh** (theo số ảnh đang hiện) hoặc **Đính kèm vào tin nhắn tiếp theo**, Clark đọc và kiểm tra lại từng ảnh PNG đã chọn rồi lưu vào kho tệp đính kèm trên máy chạy Clark theo thứ tự hiển thị. Mô hình chỉ xem được ảnh khi bạn gửi tin nhắn kèm ảnh. Khi yêu cầu của bạn có nhắc đến README, bản xem trước đang mở còn có nút **Đưa vào README của Atlas**: chỉ một lần bấm, các ảnh bạn đang xem được đính kèm và Clark tạo bản nháp, còn nội dung bạn đang soạn vẫn giữ nguyên. Nếu không, hãy gửi một yêu cầu riêng kèm ảnh đã xem, chẳng hạn “Thêm các ảnh chụp màn hình này vào README của Atlas.”

Để làm mới ảnh trong README, hãy nói “Cập nhật ảnh trong README” hoặc “Update the screenshots in the README”. Clark chụp lại trang chủ và một trang hướng dẫn để bạn xem; muốn có trang giá thì nhắc đến trang giá. Khi bạn đưa ảnh vào README, ảnh mới của một trang thay đúng dòng mà trước đó Clark đã đặt ảnh của trang ấy. Trang README chưa có ảnh thì được thêm vào. Dòng bạn tự viết hoặc đã sửa mô tả được giữ nguyên, nên khi đó trang ấy xuất hiện hai lần. Tệp ảnh cũ vẫn nằm trong kho mã, và Hoàn tác đưa các dòng cũ trở lại.

Clark chọn README, thư mục và câu chữ dựa trên những gì dự án đã có.

- **README nào.** Mặc định là `README.md`, kèm ghi chú rằng bản dịch giữ nguyên. Bạn có thể yêu cầu “README tiếng Việt”, “cả hai README” hoặc, trong kho nhiều gói, “README của packages/web trong Atlas”. Khi lời bạn khớp nhiều tệp, Clark hỏi một lần kèm tên từng tệp rồi làm tiếp với đúng các ảnh đó sau khi bạn trả lời. Xem [quy tắc chọn tệp](../packs/project-work/src/readme-files.ts).
- **Đặt ở đâu.** Cuối phần dành cho ảnh chụp, thư viện ảnh hoặc demo mà README đã có, kể cả khi phần đó chứa bảng HTML hay bảng Markdown. Khi không có phần nào như vậy, hoặc khi có cả “Demo” lẫn “Preview” nên không rõ chọn phần nào, ảnh vào một phần “Ảnh chụp màn hình” mới sau phần giới thiệu. Nội dung đã có không bị sửa. Xem [quy tắc đặt ảnh](../packs/project-work/src/readme-layout.ts).
- **Câu chữ.** Tiêu đề mới và mô tả ảnh dùng ngôn ngữ của README, nên README tiếng Việt có tiêu đề và mô tả tiếng Việt. Mô tả lấy từ tên tệp. Ảnh mang tên do điện thoại hay công cụ chụp đặt chỉ được gọi là ảnh chụp màn hình.
- **Tệp ảnh.** Ảnh mới vào nơi README hoặc kho mã đang để ảnh, nếu chưa có thì vào `docs/images/`, với [tên tệp nói ảnh chụp gì](../packs/project-work/src/readme-pictures.ts). README của một gói dùng thư mục của gói đó. Không tệp nào đang có bị ghi đè.

Khi bạn yêu cầu lại, chẳng hạn sau khi bị gián đoạn, Clark tiếp tục từ những gì README đã có. Clark nhận ra [ảnh có sẵn](../packs/project-work/src/readme-present.ts) theo nội dung chứ không theo tên tệp, chỉ thêm ảnh còn thiếu vào đúng mục đang chứa ảnh cũ, dù bạn đặt tên mục đó là gì, và giữ nguyên các chỉnh sửa README khác của bạn. Nếu README đã có đủ ảnh, Clark không tạo tác vụ. Nếu bản nháp với đúng những ảnh đó đang được tạo hoặc đang chờ bạn, Clark chỉ cho bạn bản đó. Hoàn tác chỉ gỡ phần mà bản nháp đó đã thêm.

Khi README nằm trên máy khác của bạn, hãy chụp và che trên máy có trình duyệt, đính kèm những ảnh muốn giữ rồi nhờ Clark thêm vào README trên máy kia. Clark cho bạn xem những tệp nào sẽ được gửi trước khi gửi, chỉ gửi đúng các tệp đó theo mã băm và dừng ở tệp kế tiếp khi bạn ngừng chia sẻ. Nếu mất phản hồi, Clark không chạy lại việc đó cho đến khi biết lần chạy trước kết thúc ra sao. Trên máy kia, việc này chạy như một [tác vụ được giao](distributed-runtime.vi.md) và dừng ở một bản nháp chưa áp dụng: Clark làm trong một bản sao Git riêng, README của bạn ở đó giữ nguyên, và báo cáo trên cả hai máy nêu tên nhánh. Bản nháp đó không có bản xem trước ngoại tuyến ở hai độ rộng và không có một lần Hoàn tác. Hai thứ này chỉ có ở bản nháp tạo trên node bạn đang dùng. Nếu thư mục ở đó không nằm trong Git, Clark không thay đổi gì và nói rõ điều đó.

#### Chỉ kiểm tra trang chủ từ dòng lệnh

Từ kho mã nguồn đã cài các gói phụ thuộc, Git, GitHub CLI đã đăng nhập và Chromium của Playwright chạy được trong môi trường cách ly, hãy dùng [lệnh kiểm tra](../tools/probe-project-website.mjs) với một dự án công khai mà bạn tin cậy. Thay hai đối số bằng thư mục gốc của kho cục bộ và đúng tên chủ sở hữu cùng tên kho trên GitHub.

```sh
node tools/probe-project-website.mjs <checkout> <owner/repo> --observe-homepage --capture
```

Lệnh lập chỉ mục thư mục đã chọn trong bộ nhớ và dùng `gh` để lấy thông tin trang chủ của kho công khai. Địa chỉ kho từ xa phải khớp. Git phải theo dõi README.md ở thư mục gốc và tệp này không được có thay đổi. Hai cờ cho phép quan sát và chụp ảnh riêng biệt trong lần chạy này. Liên kết trong README và nội dung trang không có quyền cấp phép. Nếu thiếu quyền, Clark không mở trang. [Máy thực thi](../apps/runtime/src/project-website.ts) kiểm tra lại danh tính kho, HEAD, nhánh và nội dung tệp gốc trước khi trả kết quả.

Clark chỉ mở trang gốc HTTPS công khai sau khi kiểm tra và cố định địa chỉ IP. Clark kết nối trực tiếp vì [proxy HTTP tự phân giải tên miền](https://chromium.googlesource.com/chromium/src/+/main/net/docs/proxy.md). Nếu mạng bắt buộc dùng proxy, bước kiểm tra có thể không thực hiện được. Trình duyệt dùng hồ sơ mới, tải một trang HTML, tắt JavaScript của trang (chỉ trang trống vì thế mới được tải lại và chạy mã của chính nó, như mô tả ở trên), chặn chuyển hướng, nhập liệu và tài nguyên từ nguồn khác. Clark quan sát lại tối đa ba lần. Ảnh là [màn hình đầu tiên](../packs/browser-playwright/src/capture.ts) của trang, kéo xuống đến chỗ không cắt ngang chữ, nút hay hình nào, và dừng phía trên thanh cookie hoặc nút trò chuyện. Nếu không được, Clark chỉ lấy phần tiêu đề chính. Clark từ chối trang bị che hoặc có canvas chưa được vẽ trong vùng chụp. Clark cũng không giữ ảnh của trang trả về mã 200 nhưng thực ra là trang báo lỗi, bước kiểm tra robot, thông báo bảo trì, trang không hiện gì khi không chạy mã hoặc chỉ có chữ trơn vì thiếu kiểu trình bày. Báo cáo nêu rõ là trường hợp nào và bạn có thể làm gì. Báo cáo có kích thước, mã băm, dung lượng và thời gian. Ảnh chỉ nằm trong bộ nhớ để kiểm tra tại chỗ. Lệnh này không đánh giá được độ chính xác của nội dung động, không mở dashboard, lưu ảnh, sửa README hay cấp thêm quyền cho tiến trình nền hoặc phiên thoại.

#### Kiểm tra chụp lại theo số thứ tự

Dùng [lệnh kiểm tra chụp lại](../tools/probe-website-retake.mjs) với một kho đã cấp quyền có trang hướng dẫn công khai và trang chủ cho phép cắt ảnh bỏ thanh bên. Cờ trong lệnh cho phép tra cứu và chụp trang công khai trong lần thử này. Lệnh dùng một nút tạm riêng và gửi yêu cầu bằng chữ qua giao diện soạn tin. Lệnh kiểm tra thứ tự sau khi đổi chỗ, đúng một lần chụp mới, từng byte của ảnh còn lại và hạn xem ban đầu. Nếu cặp ảnh dùng trang hướng dẫn dự phòng, lệnh kiểm tra thêm rằng khi quyền chụp bị từ chối thì không có tác vụ mới. Lệnh khôi phục chính sách của nút tạm rồi chụp lại trang dự phòng và giữ nguyên ảnh trang chủ. Sau đó lệnh gửi lại yêu cầu và đưa đồng hồ của nút tạm đến thời điểm hết hạn. Lệnh không dùng mô hình, đăng nhập trang web hay sửa kho.

```sh
node tools/probe-website-retake.mjs <checkout> <owner/repo> --capture-and-retake
```

Để kiểm tra thêm thao tác hủy, hãy thêm `--decline-dashboard /đường/dẫn/tuyệt/đối/review.json` vào cuối lệnh trong cửa sổ dòng lệnh tương tác. Dùng cấu hình cục bộ ở trên và nhấn Enter ở cả hai lần hỏi để từ chối. Hãy kiểm tra cả hai lần cửa sổ dòng lệnh hỏi quyền. Lệnh kiểm tra hai báo cáo và xác minh cặp ảnh công khai còn nguyên. Nếu gặp lỗi trước khi hỏi quyền, máy cũng có thể báo chưa chia sẻ ảnh. Bước này chưa xác minh việc chụp sau khi đăng nhập.

#### Kiểm tra từ lúc chụp trang công khai đến khi hoàn tác README

Chọn một kho GitHub công khai mà bạn tin cậy. Kho cần có README.md được Git theo dõi ở thư mục gốc, trang chủ và trang hướng dẫn công khai riêng phù hợp với bước chụp lại ở trên. Cài Chromium cho Playwright và đăng nhập `gh` trước. Để trống hai cổng cục bộ 34815 và 36815. Từ thư mục gốc của ClarkCant, chạy [lệnh kiểm tra trên trình duyệt](../tools/probe-public-readme.mjs).

```sh
corepack pnpm build
node tools/probe-public-readme.mjs <owner/repo> --capture-and-undo
```

Cờ này cho phép sao chép kho công khai vào thư mục tạm, quan sát, chụp ảnh, đính kèm, tạo bản nháp cục bộ và hoàn tác trong lần thử này. Nút tạm tắt Jev và cho phép ghi cục bộ trong môi trường kiểm tra riêng. Lệnh dùng ô soạn tin trên web để yêu cầu hai ảnh, đổi chỗ, bỏ một ảnh, tải lại, mở lại, hoàn tác việc bỏ ảnh, chụp lại ảnh thứ hai không có thanh bên, đính kèm cả hai rồi gửi yêu cầu sửa README riêng. Lệnh đối chiếu mã băm của tệp trong bản nháp với ảnh chụp và kiểm tra ảnh hiển thị ở chiều rộng 1280 và 390 pixel, kể cả sau khi tải lại. Sau khi hoàn tác, lệnh kiểm tra lại cả hai thư mục Git và từng byte của README gốc. Kho sao chép và nút tạm được xóa. Lệnh in đường dẫn tới thư mục tạm chứa ảnh chụp thứ tự đã khôi phục và hai ảnh chụp phần xem trước công khai. Hãy mở ảnh để kiểm tra bố cục và độ rõ của chữ. Bước này chưa kiểm tra mô hình trò chuyện, giọng nói hay dashboard sau đăng nhập.

Để thử cùng quy trình bằng giọng nói, dùng tài khoản Gemini hiện có. Đặt `CC_LIVE_PROVIDER_TEST=1` và cung cấp riêng `GEMINI_API_KEY` qua biến môi trường. Phép thử gửi âm thanh đến Gemini Live và dùng Gemini Transcribe Live để nhận dạng. Các lệnh gọi có thể phát sinh phí. Kiểm tra nhật ký nhận dạng từng đoạn vì Gemini Live có thể tiếp quản việc chép lời. Chỉ dùng bản ghi được phép sử dụng cho mục đích này. Giữ thông tin đăng nhập, dữ liệu cá nhân và dashboard riêng tư ngoài bản ghi và kho thử.

```sh
node tools/probe-public-readme.mjs <owner/repo> --capture-and-undo --voice <project> <capture.wav> <retake.wav> <draft.wav>
```

Tham số dự án đặt tên cho thư mục sao chép tạm. Dùng cùng một tên ngắn trong cả hai câu có nhắc đến dự án. Thu ba tệp WAV dạng PCM riêng biệt, mỗi tệp một câu, chừa khoảng một giây im lặng ở đầu và vài giây ở cuối. Dùng đường dẫn cục bộ không chứa `%`, mỗi tệp tối đa 16 MiB. Ví dụ với thư mục tên Cedar, nói “Chụp vài ảnh trang web của dự án Cedar”, “Chụp lại hình thứ hai, bỏ thanh bên” và “Thêm mấy ảnh này vào README của Cedar”.

Chromium dùng một bản ghi mỗi phiên, mở lại cùng cuộc trò chuyện giữa các lần thu. Phép thử đổi thứ tự hai ảnh trước khi chụp lại, sau đó đính kèm rõ ràng hai ảnh đã duyệt rồi mở mic dành cho tệp đính kèm. Cần có ba tin nhắn thoại được tiếp nhận và đúng một bản nháp đã xác nhận ghi, đúng dự án, phiên bản Git và thứ tự ảnh. Phép thử báo lỗi khi Clark từ chối. Thời gian đo gồm cả nhận dạng. Các bản ghi kiểm tra đường đi qua trình duyệt và nhà cung cấp. Cần đo riêng phần cứng mic, hội thoại liên tục và độ chính xác trên người nói thật.

## 6. Computer Use trên macOS

App phải dẫn user cấp Accessibility và capture-related permissions qua OS-supported flow. Không dùng computer tool tự bấm cấp quyền. Signing/update có thể ảnh hưởng TCC, phải test binary đúng distribution, không chỉ CLI trong terminal dev [R15–R16].

Thiết kế:

- One foreground-input lease mặc định. Local human can stop/revoke independent of model/network.
- Host indicator “Đang điều khiển máy này”, target app/window và nút stop rõ.
- User input/window focus change mà driver detect được → pause/re-observe/takeover theo policy. Ghi detection coverage; không hứa phát hiện mọi human action.
- Read-only capture permission khác input permission. Cho capture không tự cấp click/type.
- Remote node chỉ điều khiển laptop khi explicit session grant và local policy cho; pairing không đủ.
- Shell/test automation độc lập không bị pause chỉ vì user ngắt voice; stop scope có lựa chọn rõ.

## 7. Computer Use trên VPS

Server headless không có “desktop đang mở sẵn”. Pack khởi virtual display + desktop/apps riêng trong container hoặc VM. User thao tác nhìn vào remote preview đúng session, không màn hình cá nhân trên laptop.

No arbitrary host display mount; isolated clipboard; file transfer explicit. Preview input channel short-lived session-scoped authenticated; optional streaming optimization không expose VNC naked. Initial frame previews có thể dùng screenshots, live WebRTC channel thêm nếu cần và test; không đưa video frames vào event persistence.

Linux runner không chạy native macOS apps. Muốn thao tác app macOS phải delegate tới Mac node đã pair. Driver capability discovery ghi platform/app availability, không model đoán.

## 8. Effects và meaningful confirmation

“Click” tự nó không luôn vô hại: có thể gửi email, submit form, xóa file hoặc đặt mua. Broker ghi target/action và yêu cầu user xác nhận với consequential operations trong flow hỗ trợ. Khi arbitrary website/script có effect khó phân loại, isolation hạn chế tài sản và human-review gate quan trọng hơn LLM risk classifier.

Observe sau action để verify outcome; screenshot không có toast success không đủ kết luận failed/success. Khi app API/DOM có receipt/state tốt hơn thì dùng. Timeout sau submit là unknown, không tự click submit lần nữa. Không hứa exactly-once trên một GUI không có operation IDs.

Computer Use giới hạn observation retention; audit có metadata+selected evidence theo consent. Agent không tự record toàn màn hình liên tục để “có đủ context”.

### 8.1 Việc trên trình duyệt như đang được triển khai hôm nay

Những gì node làm hiện nay, tách biệt với thiết kế mục tiêu ở trên:

- **Điểm vào.** Công cụ model `start_browser_task` khởi động một việc chạy nền cho trình duyệt được quản lý. Công cụ chỉ được cung cấp cho model trên một node có chạy việc nền và đã cấu hình model, vì worker của việc chạy chính model đó; node chưa có model thì không cung cấp công cụ này. Mọi trang nó truyền vào, và mọi địa chỉ web viết trong mục tiêu, phải là host mà người dùng đã tự viết trong cuộc trò chuyện này, trong một tin nhắn họ gõ vào trang của node này hoặc nói bằng giọng nói. Tin nhắn gửi qua MCP, relay WebSocket, `clarkcant api` hay từ một peer không được tính, và các tin nhắn được lưu trước khi node bắt đầu ghi lại nguồn của tin nhắn cũng vậy. Chỉ phần chữ người dùng viết mới được đọc. Một địa chỉ `http` thường chỉ được chấp nhận khi người dùng đã tự viết `http://` trước host đó; nếu không thì chỉ `https` được chấp nhận. Một địa chỉ có tên người dùng hoặc mật khẩu đặt trước host sẽ bị từ chối. Một yêu cầu mà cùng với các địa chỉ của nó không vừa trong một việc sẽ bị từ chối chứ không bị cắt ngắn. Một trang do model hoặc do một trang web nêu ra sẽ bị từ chối và không có gì được khởi động. Hiện chưa có điểm vào từ một bước tự động hóa.
- **Các trang.** Danh sách trang đã được kiểm tra được lưu ngay trên việc (`origin.sites` trên một origin `interactive`). Dispatcher trao cho trình duyệt đúng danh sách đó và không bao giờ đọc lại các trang từ chữ trong mục tiêu. Trước khi có worker, nó từ chối một việc trình duyệt không do người dùng khởi động trong cuộc trò chuyện, không mang danh sách, hoặc có mục tiêu đọc ra các trang khác với danh sách (hay chứa một địa chỉ ngụy trang).
- **Đồng ý.** Việc được giao cho `browser.playwright@1`, một capability `external-write` mà conductor không bao giờ tự chọn cho một tin nhắn. Dispatcher hỏi chính sách thực thi của chủ node trước khi có worker: `deny` thì từ chối, còn `ask` thì giữ việc lại chờ người dùng duyệt trong hộp thư. Yêu cầu duyệt nêu rõ các trang và yêu cầu. Chỉ sau đó worker mới khởi động. Một việc trình duyệt mà chính sách chưa bao giờ được hỏi (node không biết capability này) sẽ bị từ chối. Mỗi lần bấm lại hỏi chính sách, và `deny` chặn mọi lần bấm. Với `ask`, một lần bấm có hệ quả chỉ được thực hiện khi người dùng đã duyệt chính việc này lúc giao; một việc mà chính sách tự cho chạy sẽ bị từ chối chứ không bấm. Mọi lần bấm đã gửi đi thứ gì đó đều được ghi vào nhật ký kiểm tra như một thao tác đã thực hiện.
- **Model của worker.** Worker chạy model của node, được chọn giống như các việc nền khác: model mà tầng chính sách chọn trong nhóm model của node khi nó chọn, nếu không thì là model node đang chạy. Khóa của nhà cung cấp là khóa được lưu cho nhà cung cấp đó trên node khi có, nếu không thì là biến của nhà cung cấp trong môi trường của node. Khóa đến tiến trình worker một lần duy nhất, qua đầu vào chuẩn (stdin). Khóa không bao giờ là tham số dòng lệnh, không bao giờ nằm trong biến môi trường của worker và không bao giờ được ghi ra tệp, còn mọi thứ worker in ra đều được cắt bỏ khóa. Nhật ký kiểm tra của node ghi worker được khởi động trên model nào, model đó được chọn thế nào và khóa lấy từ đâu, không bao giờ ghi chính khóa. Một lượt bị nhà cung cấp từ chối, ví dụ vì khóa không hợp lệ, sẽ làm việc thất bại kèm lý do của nhà cung cấp. Nếu lý do đó trích lại khóa, khóa được cắt bỏ trước khi bất cứ thứ gì bị rút ngắn. Node chưa có model sẽ từ chối việc trước khi bất kỳ worker nào khởi động. Worker không nạp gì từ máy vào phiên của nó: không extension, skill, mẫu prompt Pi hay tệp chỉ dẫn (`AGENTS.md`, `CLAUDE.md`) nào. Nó khởi động trong một thư mục trống của riêng nó. Một việc không tự đặt ngân sách sẽ nhận ngân sách worker của node: 500 000 token và 10 phút, đặt bằng `CC_WORKER_MAX_TOKENS` và `CC_WORKER_MAX_WALL_CLOCK_MS`. Ngân sách này tách khỏi ngân sách của một lượt trò chuyện, vì số token của worker cộng dồn token đầu vào, đầu ra và cache của mọi lời gọi model, đúng như nhà cung cấp tính tiền. Worker dừng ở cuối lượt khiến nó vượt ngân sách token, và việc không được chấp nhận. Khi hết ngân sách thời gian, worker bị dừng và việc nói rõ điều đó. Lệnh Dừng kết thúc tiến trình worker, và cùng với nó là lời gọi tới nhà cung cấp.
- **Gọi công cụ.** Một việc trình duyệt chỉ làm được qua `use_browser`, nên node đọc từ danh mục model xem một model có gọi được công cụ hay không. Adapter Pi chỉ đánh dấu một model gọi được công cụ (`toolCalls: true`, cũng có trong danh mục mà `GET /model` trả về) khi danh mục có sẵn của chính pi liệt kê nó nguyên vẹn: cùng nhà cung cấp, id, API và endpoint. Thư viện model của pi chỉ liệt kê những model gọi được công cụ. Adapter không bao giờ đánh dấu một model là không gọi được. Một model được thêm hoặc sửa qua `models.json`, hay một model danh mục không liệt kê, là chưa rõ. Khi việc cần công cụ, định tuyến việc nền bỏ qua một profile trong nhóm mà danh mục ghi là không gọi được công cụ. Dispatcher từ chối một việc trình duyệt có model được chọn bị ghi là không gọi được công cụ, trước khi hỏi chính sách và trước khi bất kỳ worker nào khởi động. `start_browser_task` từ chối trước khi tạo việc khi mọi model mà worker có thể khởi động đều bị ghi là không gọi được công cụ; các model đó là model của node và các profile đang bật trong nhóm. Câu trả lời của nó nói với người dùng, bằng ngôn ngữ giao diện (tiếng Việt hoặc tiếng Anh), hãy chọn model khác trong Cài đặt → AI & Định tuyến → Chọn provider và model. Một model chưa rõ vẫn được cho chạy. Nếu worker của nó kết thúc mà không gọi công cụ nào, việc thất bại với lý do "the model answered without using any of its tools (use_browser), so nothing was done" (model đã trả lời mà không dùng công cụ nào, nên không có gì được làm), chứ không phải một câu chung chung "không có bằng chứng".
- **Worker nhận được gì.** Worker nhận công cụ `use_browser` và không có gì để chạy lệnh hay đọc các dự án của node. Yêu cầu của nó đi qua kênh worker tới một broker trên node, broker này điều khiển một profile Playwright riêng nằm trong thư mục dữ liệu của node (không bao giờ là trình duyệt của người dùng). Profile chỉ truy cập được các trang đã lưu trên việc. Một trang được nêu bằng tên host sẽ được tra cứu một lần trước khi trình duyệt khởi động. Nó bị từ chối nếu tên đó trỏ tới chính máy này hoặc một mạng riêng, còn không thì được ghim vào đúng địa chỉ đã kiểm tra. Một trang người dùng gõ dưới dạng địa chỉ IP hoặc `localhost` được dùng đúng như đã viết. Trình duyệt làm việc trong một trang duy nhất. Một lần điều hướng trang hoặc frame của nó sang trang khác, kể cả một lần chuyển hướng từ máy chủ, bị chặn ngay trong trình duyệt trước khi rời đi, và trang vẫn ở nguyên chỗ cũ. Script không mở được cửa sổ, còn một tab mới do liên kết mở ra sẽ bị đóng. Một trang vẫn lọt sang nơi khác sẽ được đưa về trang trắng trước khi đọc bất cứ thứ gì từ nó, và bước đó bị từ chối. Profile bị xóa khi lượt chạy kết thúc. Khi khởi động, node cũng xóa mọi profile mà một tiến trình trước để lại. Nội dung trang đến model dưới dạng dữ liệu, không bao giờ là chỉ dẫn.
- **Sổ ghi thao tác.** Một lần bấm vào nút gửi, hoặc một lần bấm mà model đánh dấu là có hệ quả, được ghi vào sổ ghi thao tác của việc ở trạng thái `submitted` trước khi trình duyệt bấm. Sau đó nó được chốt theo câu trả lời của trang: `confirmed`; `failed` (trang từ chối, hoặc lần bấm không gửi đi gì cả); hoặc `unknown` khi câu trả lời không bao giờ đến, trang trả 408 hoặc 5xx, hoặc lần bấm bị lỗi sau khi đã gửi một yêu cầu. Một lần bấm không ai đánh dấu nhưng vẫn gửi đi một yêu cầu cũng được ghi lại theo cách đó, sau khi nó xảy ra.
- **Kết quả chưa rõ.** Một dòng `unknown` chuyển việc sang `uncertain` và tạo đúng thông báo trong hộp thư mà luồng ghi nhận kết quả dùng. Lần bấm được lưu dưới dạng dữ liệu (tên của nút và host cùng đường dẫn của trang, không bao giờ là giá trị đã gõ) và chỉ được diễn đạt thành câu ở nơi hiển thị. Thông báo nêu nó bằng cùng tiếng Việt như các thông báo khác của node (ví dụ `bấm “Gửi” trên shop.example/apply`) và đề nghị người dùng kiểm tra trên trang đó. Danh sách việc đã chạy không hỏi trong tab Kiểm soát, và câu trả lời khi người dùng gõ hoặc nói "đã có hiệu lực", diễn đạt nó bằng ngôn ngữ người dùng đã chọn (tiếng Anh là `click “Gửi” on shop.example/apply`). Khi dòng còn ở trạng thái chưa rõ, không lần bấm nào tiếp theo của việc đó đến được trình duyệt, nên nút gửi không bao giờ bị bấm hai lần; việc vẫn có thể mở, đọc và quan sát trang. Lệnh Dừng của người dùng đến trình duyệt ngay lập tức, và không có gì chưa được giao cho trình duyệt sẽ bị gửi đi. Chỉ người dùng trả lời thông báo, qua `POST /effects/:id/reconcile`; câu trả lời thứ hai bị từ chối.

Giới hạn hiện nay:

- Token được đếm khi một lượt kết thúc, nên worker có thể vượt ngân sách token tối đa một lượt trước khi dừng.
- Danh mục của pi không bao giờ ghi rằng một model không gọi được công cụ, nên trên một node chỉ đọc danh mục đó, việc từ chối sớm và việc loại khỏi định tuyến hiện chưa có tác dụng. Chúng chỉ có tác dụng với một danh mục có ghi điều đó. Khi ấy worker mới phát hiện ra model không gọi được công cụ, và việc nói rõ model đã trả lời mà không dùng trình duyệt.
- Một khóa mà node không giữ trong biến môi trường cũng không lưu thành thông tin xác thực sẽ được worker đọc từ cấu hình riêng của runtime model (`PI_CODING_AGENT_DIR`). Khi đó cả node lẫn worker đều không biết khóa, nên khóa không được cắt khỏi những gì worker in ra.
- Chỉ những yêu cầu do chính trang gửi đi trong vòng 250 ms sau một lần bấm mới được tính là của lần bấm đó. Một yêu cầu mà script gửi muộn hơn, hoặc một lần tự động lưu khi biểu mẫu đang được điền, sẽ không được quan sát. Một tin nhắn WebSocket hoặc một lần ghi qua frame của bên thứ ba cũng có thể không được thấy.
- Host chỉ được so sánh ở dạng mà bộ phân tích URL trả về. Với tên miền quốc tế hóa, đó là dạng punycode (`xn--…`), nên một trang người dùng gõ theo cách viết Unicode sẽ không được nhận là đã được nêu, và việc bị từ chối.
- Một yêu cầu không phải điều hướng trang, chẳng hạn `fetch` của một script, vẫn có thể tới các trang khác.
- Một tab mới do liên kết mở ra có thể tới trang của nó một lần trước khi bị đóng. Khi một trang thuộc một site được phép nhúng một site được phép khác vào frame, frame đó chạy trong tiến trình trình duyệt riêng, và một lần điều hướng bên trong nó không bị giữ lại.
- Một POST chỉ để đọc vẫn có thể bị giữ ở trạng thái `unknown`.
- Hiện chưa có chế độ người dùng tiếp quản hay xem trực tiếp cho các việc này.
- Nơi chưa cài Chromium, các yêu cầu trình duyệt của việc bị từ chối kèm lý do từ driver.
- Dấu cho biết một tin nhắn đến từ trang của node là header riêng của ô soạn thảo. Một client giữ token của node cũng có thể gửi header đó; token ấy vốn đã mang toàn quyền của người dùng.

### 8.2 Phần đang chọn và chụp vùng màn hình như đang được triển khai hôm nay

Trong ứng dụng desktop, một người có thể đưa vào thứ họ chỉ: tệp hoặc chữ đang chọn ở ứng dụng khác, tệp họ chọn, thả hoặc dán, những ảnh mới nhất trong một thư mục họ đồng ý, và một hình chữ nhật trên màn hình. Tiến trình chính của desktop làm toàn bộ việc này (`apps/desktop/src/desktop-context.mjs`). Hình dạng dữ liệu nằm trong [desktop-context.ts](../packages/contracts/src/desktop-context.ts), và chính các kiểm thử của tiến trình chính đọc mọi câu trả lời bằng các schema đó.

- **Không có yêu cầu thì không lấy gì.** Mọi đường vào đều là một phím, một nút, một hộp thoại, một lần thả hoặc một hình chữ nhật được vẽ. Không có lịch sử bộ nhớ tạm, không ghi phím và không có bộ hẹn giờ nào nhìn vào desktop. `Ctrl/⌘+Shift+Space` đọc phần đang chọn khi ứng dụng kia vẫn còn focus, rồi mới đưa Clark lên trước. Nó chờ một hệ thống chậm tối đa 1,5 giây; sau đó câu trả lời được trao khi đến nơi. Hệ thống chỉ giữ phím này cho Clark khi quyền xem đang bật, và có thể tắt riêng phím trong Cài đặt.
- **Năm quyền, ban đầu đều tắt.** Xem thứ tôi chỉ vào (`read`), chụp một vùng màn hình (`capture`), bấm và gõ (`input`), giữ bản sao (`storage`) và đưa vào tin nhắn (`export`). Không quyền nào bật kèm quyền khác. Bật một quyền sẽ hỏi bằng hộp thoại của hệ điều hành do tiến trình chính viết lời, nên script trong trang, widget hay model có thể xin nhưng không thể tự trả lời. Tắt một quyền có hiệu lực ngay và quên những gì quyền đó đã lấy. Không bật được `input`, vì chưa có driver điều khiển nào đi kèm.
- **Handle, không phải đường dẫn.** Trang nhận một handle, loại, tên trần, ứng dụng và cửa sổ hoặc màn hình nguồn, thời điểm, bản sửa đổi, thời hạn và các thao tác mà quyền hiện tại cho phép. Một handle dùng được trong năm phút. Tệp được kiểm tra lại mỗi lần dùng: tệp đã đổi, bị thay thế hoặc không còn thì bị từ chối với `SOURCE_CHANGED`. Trên Windows và macOS, khóa màn hình sẽ quên tất cả; trên Linux, Electron không báo việc này. Tệp trông như mật khẩu hoặc khóa, thư mục, và tệp trên 25 MiB bị bỏ qua, và khay nói rõ đã bỏ bao nhiêu. Tệp hoặc thư mục không trả lời, như trên một ổ mạng đã mất, bị thôi chờ sau 10 giây (30 giây khi đang đọc nội dung), và khay nói rằng nơi chứa nó không trả lời. Một ảnh được dán mà chỉ có trong bộ nhớ tạm thì không có tệp nào để trỏ tới, nên khay chỉ người dùng sang ô soạn tin nhắn.
- **Tin nhắn chỉ chứa thứ đã được đính kèm.** Những gì đưa vào nằm chờ trong khay phía trên ô soạn thảo. Đính kèm cần cả `storage` và `export`; lưu bản sao cần `storage`. Khay chỉ nói một mục đã ở trong tin nhắn sau khi tải lên thành công; nếu không, khay nói lý do.
- **Ứng dụng được giữ riêng.** Trình quản lý mật khẩu, hộp thoại đăng nhập của hệ thống và các ứng dụng trong danh sách của người dùng không bị đọc cũng không bị chụp. Trên Windows và macOS, script hỏi về phần đang chọn nhận danh sách đó và dừng lại ở tên ứng dụng, nên không đọc gì đang được chọn ở đó. Thêm một ứng dụng có hiệu lực ngay. Thay đổi nào khiến Clark lại xem được một ứng dụng thì được hỏi bằng hộp thoại của chính tiến trình chính, giống như các quyền.
- **Hình chữ nhật có chỗ được gọi tên.** Một yêu cầu chụp nêu không gian của nó (màn hình, cửa sổ, hoặc trang trong cửa sổ), đơn vị, gốc tọa độ, tỉ lệ và vị trí đã dùng khi lên kế hoạch. `apps/desktop/src/desktop-geometry.mjs` đổi nó thành các điểm ảnh của đúng một màn hình. Các cạnh được làm tròn vào trong, nên ảnh không bao giờ chứa điểm ảnh không được yêu cầu.
- **Mỗi ảnh đều do người dùng đồng ý.** Họ vẽ vùng chụp trên lớp phủ của chính Clark, bằng chuột hoặc phím mũi tên, hoặc xác nhận trọn một cửa sổ hay màn hình trong danh sách. Với danh sách, một hộp thoại nêu kích thước, ứng dụng, các ứng dụng khác có trong ảnh và số màn hình mà hệ thống đưa ra. Electron chỉ chụp được nguyên màn hình, và chụp tất cả màn hình; mọi thứ ngoài hình chữ nhật bị bỏ ngay trong bộ nhớ. Để đưa ra danh sách và kiểm tra ảnh, Clark đọc tên ứng dụng, tiêu đề và vị trí của mọi cửa sổ đang mở; khi `capture` đang bật, trang của Clark có thể xin danh sách đó mà không hỏi lại.
- **Từ chối thay vì đoán.** Clark ẩn các cửa sổ của mình, nhìn lại desktop ngay trước và ngay sau khi chụp, và không giữ gì nếu khung cảnh đã đổi. Clark từ chối khi cửa sổ đã di chuyển, đã đóng hoặc bị che một phần; khi màn hình bị rút, xoay hoặc đổi tỉ lệ; khi hình chữ nhật nằm trên hai màn hình; khi trong vùng có trình quản lý mật khẩu hoặc ứng dụng trong danh sách của người dùng; và khi quyền đã bị thu lại. Escape và **Dừng chụp** kết thúc lần chụp ở bất kỳ lúc nào.
- **Điều tiến trình chính không phân biệt được.** Nó chỉ trả lời trang của chính Clark, nhưng không biết người dùng hay một script trong trang đó đã xin. Khi `read` đang bật, mã chạy trong trang đó có thể tự xin phần đang chọn hoặc các ảnh chụp mới nhất. Bật quyền, cho Clark xem lại một ứng dụng được giữ riêng và chụp từng ảnh thì vẫn cần người dùng.
- **Chưa xây.** Model, widget, giọng nói và node từ xa không có đường nào tới các việc này. Clark không đọc cây trợ năng; nó chỉ đọc chữ đang chọn trong ô đang có focus. Không có điều khiển chuột hay bàn phím.

**Mỗi hệ thống làm được gì.** Cài đặt → Kiểm soát liệt kê đúng năm câu trả lời này cho máy đang chạy, mỗi câu kèm lý do. *Chưa rõ* trở thành câu trả lời sau lần dùng đầu tiên.

| Hệ thống | Phần đang chọn | Trợ năng | Chụp cửa sổ | Chụp màn hình | Điều khiển | Đường thay thế chính xác |
|---|---|---|---|---|---|---|
| Windows | Tệp trong một cửa sổ Explorer; chữ đang chọn qua UI Automation. Cửa sổ Explorer có nhiều thẻ bị từ chối, và không đọc biểu tượng trên chính màn hình nền. | Chỉ chữ đang chọn trong ô đang có focus | Có, cắt từ ảnh của màn hình | Có | Không có driver | Thả, dán hoặc chọn tệp |
| macOS | Tệp trong Finder, sau khi macOS cho phép Automation; chữ đang chọn chỉ khi đã cho phép Accessibility từ trước | Chỉ chữ đang chọn trong ô đang có focus | Có, sau khi cho phép Screen Recording | Có, sau khi cho phép Screen Recording | Không có driver | Thả, dán hoặc chọn tệp; công cụ chụp của hệ thống và **Ảnh chụp mới nhất** |
| Linux, X11 | Chữ đang chọn (primary selection), chỉ khi ứng dụng ở trước đang giữ nó. Không trình quản lý tệp nào cho biết tệp nào đang được chọn. | Không | Có | Có. Vẽ vùng cần có compositor; nếu không có, chọn một cửa sổ hoặc màn hình trong danh sách. | Không có driver | Thả, dán hoặc chọn tệp |
| Linux, XWayland | Không | Không | Không: chỉ thấy ứng dụng X11, nên không nhận ra được cửa sổ bị che | Không | Không có driver | Công cụ chụp của desktop và **Ảnh chụp mới nhất**; thả, dán hoặc chọn tệp |
| Linux, Wayland gốc | Không: compositor không cho ứng dụng biết gì về cửa sổ khác | Không | Không | Không | Không có driver | Giống XWayland. Phím gọi không được đăng ký. |
| Không có màn hình | Không | Không | Không | Không | Không | Đính kèm tệp từ một client có màn hình |
| Trang trong trình duyệt | Không | Không | Không | Không | Không | Thả, dán hoặc đính kèm tệp |

**Đã chạy ở đâu.**

| Bằng chứng | Nơi đã chạy |
|---|---|
| Electron 44.3.0 thật trên X server thật (Xvfb): phím gọi, chữ đang chọn, từng điểm ảnh của hình chữ nhật đã chụp so với mẫu biết trước trong cửa sổ của ứng dụng khác, và từng lời từ chối ở trên mà một màn hình thể hiện được | `apps/desktop/src/desktop-context-smoke.mjs`, một phần của desktop smoke trên X11. CI chạy ở 100%. Ở 150% và 200% đã chạy bằng tay. |
| Nhiều màn hình, tọa độ âm, tỉ lệ khác nhau và xoay màn hình | Các bảng trong [desktop-geometry.spec.ts](../apps/desktop/test/desktop-geometry.spec.ts). Xvfb chỉ có một màn hình, nên chưa từng chạy trên màn hình thật. |
| Khay và phần cài đặt, bằng tiếng Anh và tiếng Việt, bằng bàn phím và ở bề ngang điện thoại | [desktop-context.spec.ts](../apps/web/e2e/desktop-context.spec.ts), trong Chromium với dịch vụ thật của tiến trình chính và một hệ điều hành được đóng thế |
| Windows và macOS | Chỉ có script của các adapter và đầu ra đã ghi lại ([desktop-system.spec.ts](../apps/desktop/test/desktop-system.spec.ts)). **Chưa từng chạy trên máy Windows hay macOS.** Các bước nằm trong [platform-smoke.vi.md](platform-smoke.vi.md#phần-đang-chọn-và-chụp-vùng-những-gì-cần-kiểm-tra-trên-windows-và-macos). |
| XWayland và Wayland gốc | Chỉ các lời từ chối, trong cùng bộ kiểm thử. Chưa từng chạy trên compositor thật. |

## 9. Security residuals cần nói thẳng

Browser prompt injection có thể hướng model làm sai; core consent và isolation giảm rủi ro chứ không chứng minh an toàn tuyệt đối. Native OS control có quyền rộng, website/app visuals có thể giả prompts. Một sign-in click thành công không chứng minh OAuth đúng account.

Docker rootless/container policies tăng containment nhưng host-kernel exploits là risk khác; hostile code cần stronger VM isolation khi threat model yêu cầu. Không mount broad secrets/tool sockets rồi gắn nhãn sandbox. Untrusted extension code trong Pi worker có thể đọc memory/context đã được cấp; sandbox không giữ bí mật dữ liệu đã chủ động giao cho nó.

## 10. Acceptance gates

Browser: DOM fixture, visual canvas fixture, popup/navigation, profile isolation, downloads/uploads, human takeover, stale locator, prompt injection fixture, stopped session cannot act, post-submit timeout does not duplicate.

macOS: clean signed app permission grant/deny/revoke, screen variants/DPI, multiwindow focus race, local stop during remote command, accessibility unavailable, capture withheld during secrets.

Linux: fresh VPS optional runner install, display startup, isolated files/network, preview auth, reconnect, session cleanup, resource limits, non-root proof.

Cross-cutting: same policy/action/effect pipeline as API tools, install-and-resume once, no stolen focus during ordinary chat, pending tasks remain understandable when driver blocked.

Nguồn và lý do lựa chọn: [R11–R16](research-and-decisions.vi.md).
