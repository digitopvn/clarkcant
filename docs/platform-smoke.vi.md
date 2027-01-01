# Smoke chỉ chạy được trên macOS

> [English](platform-smoke.md) (mặc định) · Tiếng Việt

Tài liệu này tồn tại vì ba thứ trong dự án **không kiểm được trên máy Windows đã dùng để phát triển**, và cách xử lý
đúng là nói ra chứ không phải im lặng bỏ qua. Không có mục nào ở đây được ghi là "đã pass".

**Điều kiện còn thiếu: một máy macOS có màn hình thật (và một người ngồi trước nó để trả lời hộp thoại của hệ
điều hành).** [CI](../.github/workflows/ci.yml) có chạy trên một runner macOS được cung cấp sẵn: bộ unit test cùng
các trường hợp cô lập lệnh, công cụ làm widget và các hành trình trình duyệt của theme mẫu. Không ai ngồi trước máy đó để trả lời hộp thoại, và smoke của
desktop shell không nằm trong những gì nó chạy, nên nó không thay thế được phần bên dưới.

[Platform evidence](../.github/workflows/platform-evidence.yml) là một workflow khác, chỉ chạy khi có người bấm, và không
merge nào phải chờ nó. GitHub chỉ cho bấm khi tệp đó đã có trên `main`; trước lúc đó hãy dùng `pnpm evidence platform`. Nó chạy các trường hợp cô lập lệnh, các spec nối với hệ điều hành của desktop và smoke của desktop
shell trên máy macOS và Windows được cung cấp sẵn, rồi tải lên một bản ghi cho mỗi hệ, gồm tên các phép kiểm tra và kết
quả của từng phép. `pnpm evidence platform` làm cùng việc đó trên máy trước mặt bạn. Phần smoke đọc vùng chọn và chụp cửa
sổ của ứng dụng khác chỉ có cho X11, nên bản ghi viết phần đó là chưa chạy trên cả hai hệ.

## Ba thứ không kiểm được ở nơi khác

1. **TCC (quyền riêng tư của macOS).** Quyền ghi màn hình và micro do hệ điều hành sở hữu, và hộp thoại xin quyền
   chỉ xuất hiện trên macOS. Trên Windows, node báo `needs-permission` — đúng, nhưng đó là *cùng một trạng thái* được
   tạo bởi một hệ điều hành khác, nên nó không chứng minh được đường macOS.
2. **Window bounds trên macOS.** `electron . --smoke-test` đọc `getBounds()` và `getMinimumSize()` từ cửa sổ thật.
   Windows có tracking floor riêng của nó; macOS (NSWindow) có cái khác, nên con số 20×50 trong
   `COMPACT_MIN_SIZE` chỉ được xác nhận trên Windows cho tới khi có người chạy trên macOS.
3. **Wake-word detector local.** Bản ship hiện tại **không có** detector nào, và toggle trong Settings không dùng
   được kèm lý do (phase 8). Nếu một ngày có detector dùng AVFoundation/on-device thì nó cũng chỉ chạy được trên
   macOS, nên đây là chỗ phải kiểm lại — hiện tại không có gì để kiểm, và đó là lý do nó nằm trong danh sách này chứ
   không phải trong một test bị skip.

Việc giữ lệnh trong dự án của nó không nằm trong danh sách này: runner macOS của CI chạy các trường hợp đó với
`sandbox-exec` thật, và báo lỗi khi nó không giữ được. Lệnh bên dưới chạy lại chúng trên bản macOS mà CI không có.

## Lệnh cho người vận hành macOS

```bash
# 1. Cài đặt
corepack enable
pnpm install

# 2. Smoke của desktop shell — mong đợi: exit 0 và JSON có "failed": []
#    Nó cũng mở một cửa sổ thứ hai tới một home khác, và kiểm tra rằng cửa sổ đó không nhận được gì của ứng dụng.
pnpm --filter @clarkcant/app-desktop run smoke

# 3. Node chạy thật, để nhìn cửa sổ
node apps/runtime/src/main.ts --data-dir ./.data --label macos-smoke

# 4. Bộ e2e đầy đủ (cần port trống)
pnpm test:e2e

# 5. Toàn bộ cổng kiểm tra
pnpm verify:full

# 5b. Lệnh được giữ trong dự án của nó — mong đợi: các trường hợp chạy với "sandbox-exec" và đạt
pnpm exec vitest run packages/execution-supervisor/test/confinement-held.spec.ts apps/runtime/test/command-canary.spec.ts
```

Hai chỗ cần bàn tay người, vì chúng là hộp thoại của hệ điều hành:

```bash
# 6. Phiên desktop: mở một phiên điều khiển màn hình, rồi bật quyền cho ClarkCant
#    System Settings → Privacy & Security → Screen Recording → ClarkCant → bật
#    Sau đó chạy lại (2) và xác nhận phiên chuyển từ "needs-permission" sang "available".
#    Card phải nói rõ quyền thuộc hệ điều hành, và node không tự cấp được.

# 7. Voice: bật micro cho ClarkCant
#    System Settings → Privacy & Security → Microphone → ClarkCant → bật
#    Rồi chạy: pnpm exec playwright test apps/web/e2e/voice.spec.ts
```

## Khi có kết quả

Ghi lại vào PR hoặc vào mục này: phiên bản macOS, phiên bản Electron, output JSON của smoke, và bounds mà
`getMinimumSize()` trả về. Nếu `COMPACT_MIN_SIZE` sai trên macOS thì đó là một finding, và sửa nó là việc của một
change riêng — không phải chỉnh con số cho vừa máy.

## Windows: một lần dừng bảo đảm được gì

Mục này không phải smoke thủ công. Nó chạy trên runner Windows của CI, và được ghi ở đây vì bảo đảm trên Windows khác
với macOS và Linux.

- **Trên macOS và Linux,** lệnh dừng gửi tín hiệu cho cả process group của lệnh. Group đó gồm cả tiến trình con mà
  shell khởi chạy sau lúc dừng.
- **Trên Windows,** lệnh dừng chạy `taskkill /T /F`, và lệnh này kết thúc cây tiến trình của lệnh như nó đang có lúc
  đó. Khi shell đã thoát, những tiến trình nó để lại vẫn còn chạy cũng được tìm ra và kết thúc. Chúng được tìm theo pid
  cha và theo thời điểm tạo nằm trong khoảng shell còn sống. Vì vậy khi một shim `.cmd` (các wrapper `gh` và `pnpm`)
  khởi chạy lệnh của nó ngay sau lần kill, lệnh đó vẫn bị dừng.
  - Khoảng sống đó tính từ lúc shell được ghi nhận là bắt đầu đến lúc nó được ghi nhận là thoát, không kéo tới lúc
    dừng. Vì vậy một tiến trình về sau dùng lại pid của shell, cùng mọi thứ nó khởi chạy, không bao giờ bị kết thúc.
    Khi lúc thoát không được ghi nhận thì không tìm gì cả.
  - `apps/runtime/test/process-tree.spec.ts` kiểm điều này trên Windows: "stopping a command a .cmd shim started, on
    Windows".
- **Điều Windows không bảo đảm.** Một tiến trình mà chính tiến trình cha của nó đã thoát trước lần tìm đó thì không
  còn mối liên kết sống nào về lệnh, và không được tìm thấy. Ví dụ là tiến trình cháu của một shim mà tiến trình con
  của shim đã thoát trước. Một Job Object sẽ tới được nó, nhưng Node không tạo được Job Object nếu không có native
  addon.

## Service container trên macOS và Windows: được phủ bằng smoke nền tảng thủ công

Service của một package chỉ chạy bên trong một Linux container (`apps/runtime/src/service-container.ts`). CI kiểm
ranh giới đó trong container thật trên Linux với ba engine: Docker rootful (job `verify`), Docker rootless
(`service container (rootless docker)`) và Podman rootless (`service container (rootless podman)`). Job `verify` chạy
bộ test thêm một lần bằng root, cho node chạy bằng root, khi đó service là một user khác với node. Cùng bộ test đó
cũng chạy trên runner macOS và Windows của CI, nhưng ở đó nó không tìm thấy engine nào nên skip các test chạy container
thật. Vì vậy trên hai hệ điều hành này, các engine được **phủ bằng smoke nền tảng thủ công**, không phải bằng CI.

Các máy chạy CI trên Linux thử tải [ảnh dịch vụ đã ghim](../apps/runtime/src/service-container.ts) từ
[bộ nhớ đệm Docker Hub công khai của Google](https://cloud.google.com/artifact-registry/docs/pull-cached-dockerhub-images).
Các engine kiểm tra cùng mã băm và có thể tải trực tiếp từ Docker Hub khi cần.
[Cấu hình này](../.github/workflows/ci.yml) chỉ áp dụng cho CI. Bạn không cần cài đặt thêm trên máy cá nhân.

**Vì sao không chạy trong CI.** Docker Desktop và Podman machine đều chạy Linux container bên trong một máy ảo Linux.
Runner macOS do GitHub cung cấp chạy trên Apple silicon và không có ảo hóa lồng nhau, nên máy ảo đó không khởi động
được. Docker trên runner Windows do GitHub cung cấp chỉ chạy Windows container, còn WSL 2, thứ cả hai engine dùng trên
Windows, cần ảo hóa lồng nhau mà runner đó không có. Không dùng runner tự host cho việc này.

**Điều kiện còn thiếu: một máy macOS hoặc Windows đã cài Docker Desktop hoặc Podman machine.**

Chạy bộ test một lần cho mỗi engine. Mỗi lúc chỉ được có một engine trả lời. Node thử Docker trước Podman, nên hãy
thoát Docker Desktop trước khi chạy với Podman.

```bash
# Một lần: cài đặt
corepack enable
pnpm install

# Docker Desktop. Trên Windows, chuyển nó sang Linux containers trước.
docker version --format '{{.Server.Os}}'     # mong đợi: linux
pnpm exec vitest run --reporter=verbose apps/runtime/test/service-container-engine.spec.ts apps/runtime/test/service-container.spec.ts

# Podman machine, khi Docker Desktop đã thoát
podman machine init                          # một lần
podman machine start
podman info --format '{{.Host.Security.Rootless}}'   # mong đợi: true
docker version                               # mong đợi: lỗi, để node tìm thấy Podman
CC_EXPECT_ROOTLESS_PODMAN=1 pnpm exec vitest run --reporter=verbose apps/runtime/test/service-container-engine.spec.ts apps/runtime/test/service-container.spec.ts
```

Trên Windows PowerShell, đặt biến trước lệnh cuối bằng `$env:CC_EXPECT_ROOTLESS_PODMAN = "1"`, và xóa nó sau đó bằng
`Remove-Item Env:CC_EXPECT_ROOTLESS_PODMAN`.

Mong đợi: mọi test trong "a service container on a real engine", "a service's provider key on a real engine" và "the
media render package's service on a real engine" đều pass. Chỉ hai test giới hạn tài nguyên được phép bị skip, và chỉ
khi engine báo rằng nó không áp dụng giới hạn; hãy ghi lại test nào. Ở lần chạy với Podman,
`CC_EXPECT_ROOTLESS_PODMAN=1` sẽ khiến bộ test thất bại nếu Podman không báo rằng các giới hạn được áp dụng.

Trên hai hệ điều hành này, chính lần chạy đó là phép kiểm tra duy nhất cho những chỗ container có thể ghi: probe yêu
cầu `/run`, `/var/tmp` và `/dev` là chỉ-đọc, `/dev/shm` không tồn tại (Docker) hoặc chỉ-đọc (Podman), `/tmp` và thư mục
riêng là hai mount duy nhất ghi được, và không thứ gì ghi vào `/tmp` chạy được. Test media render đọc log driver mà
engine ghi cho service đang chạy và yêu cầu nó là `none`. Podman machine nhận các cờ này (`--log-driver none`,
`--read-only-tmpfs=false`) qua client từ xa, thứ mà CI không chạy tới.

Ghi lại vào PR hoặc vào mục này: hệ điều hành và phiên bản của nó, engine và phiên bản của engine, cùng output verbose
của bộ test. Một lỗi là một finding cho change riêng của nó. Đừng chỉnh test cho vừa máy.

## Lần đầu mở ứng dụng máy tính và ảnh nháp riêng tư

Dùng hồ sơ mới chưa lưu vị trí cửa sổ. Kiểm tra ứng dụng khởi động với Orb im lặng và tiêu điểm bàn phím
đặt trên Orb. Nhấn Enter để mở màn hình chào, sau đó thử thả ảnh PNG trực tiếp lên Orb khi đã thu nhỏ.
Cả hai cách đều phải mở được cửa sổ mà không yêu cầu quyền micro hay tài khoản. Mở lại khi đã lưu vị trí
cửa sổ và kiểm tra ứng dụng trở về cửa sổ bình thường.

Trên màn hình chào, chọn **Chỉnh một tấm ảnh**, thả tệp hoặc dán ảnh. Thử tối đa bốn ảnh PNG,
JPEG hoặc WebP tĩnh, mỗi ảnh không quá 25 MiB. Chỉnh một ảnh, xuất bản sao và kiểm tra ảnh gốc vẫn nguyên vẹn. Kiểm tra các thay đổi
vẫn còn sau khi chọn **Bắt đầu** rồi mở và đóng Cài đặt trong cùng cửa sổ. Khay ảnh trên máy tách biệt với
tệp đính kèm tin nhắn. Dán vào ô soạn tin vẫn đính kèm tệp. Kiểm tra khay không gửi ảnh đi và các chỉnh sửa
tương ứng sẽ mất khi bỏ một ảnh, bỏ tất cả ảnh khỏi khay, tải lại trang hoặc đóng cửa sổ. Hãy xuất bản sao trước.

## Cửa sổ trên Linux: X11, Wayland gốc và Hyprland

Các chế độ cửa sổ (normal, expanded, compact, orb), ghim, focus, thu nhỏ và toàn màn hình đều đi qua một bộ điều khiển
ngữ nghĩa trong desktop shell (`apps/desktop/src/window-controller.mjs`). Shell chọn backend theo phiên desktop
(`apps/desktop/src/window-session.mjs`) và báo lựa chọn đó trong `desktop:getStatus` qua `window.backend`,
`window.session` và `window.backendReason`. Mỗi câu trả lời về cửa sổ còn liệt kê những phần đã yêu cầu hệ thống cửa
sổ làm (`applied`) và những phần phiên này không làm được (`unsupported`), nên client không bao giờ hiển thị kích thước,
vị trí hay ghim chưa hề xảy ra.

Thử cửa sổ thật với một bản nháp có tệp đính kèm. Khi chưa mở phiên thoại, chọn **Thu nhỏ về Orb** trên thanh tiêu đề. Trong bản dựng hỗ trợ chọn chế độ cửa sổ theo tên, cuộc trò chuyện vẫn được giữ và Orb trở thành nút mở lại. Nhấn phím cách hoặc Enter hay chạm vào Orb. Kiểm tra đúng cuộc trò chuyện, bản nháp, tệp đính kèm và con trỏ trong ô soạn tin. Việc đổi kích thước không được yêu cầu quyền micro. Thử lại khi đang nói và dùng nút trên thanh thoại thu gọn để trở về mà không mở phiên mới. Bản ứng dụng cũ có thể chỉ hỗ trợ thanh thu gọn.

Trong bản có nút **Cài đặt** trên Orb, nhấn Tab từ nút mở lại rồi nhấn Enter. Kiểm tra cửa sổ
đủ rộng để thao tác trong Cài đặt và ô soạn tin không cản trở. Nhấn Escape để quay lại Orb.
Tiêu điểm phải trở về nút Cài đặt và micro vẫn tắt. Khi phiên thoại đang chạy trên Orb hoặc
thanh thu gọn, nói “Mở Settings”. Kiểm tra vẫn dùng được nút micro và nút Kết thúc. Thử đóng
Cài đặt khi phiên thoại còn chạy, rồi thử kết thúc phiên trước khi đóng. Ở lần sau, Orb phải
giữ im lặng. Nếu hệ điều hành từ chối mở rộng cửa sổ, kiểm tra lý do hiển thị và các nút còn
dùng được. Nếu người dùng đã đổi chế độ cửa sổ, ưu tiên lựa chọn mới nhất.
Thử cả trường hợp kích thước cửa sổ đã lưu quá nhỏ. Nếu cửa sổ khôi phục rộng dưới 320 hoặc
cao dưới 360 điểm ảnh, kiểm tra lời giải thích và các nút ban đầu. Mở rộng, kéo cửa sổ lớn
hơn rồi mở lại Cài đặt. Kiểm tra rằng tắt tiếng trả lời vẫn giữ nguyên trạng thái micro.

So sánh kích thước và vị trí thực tế sau nhiều lần mở lại. Trên Windows ở mức thu phóng 150%, Electron 44.3.0 có thể làm tròn kích thước lệch một điểm ảnh độc lập với thiết bị trong lần mở lại đầu tiên. Hãy kiểm tra riêng xem sai lệch có tích lũy hay không.

Mỗi loại phiên Linux hiện được gì:

- **X11 và XWayland** (một phiên Wayland chạy với `--ozone-platform=x11`): cùng hình học Electron như macOS và
  Windows. Ứng dụng đặt kích thước, vị trí cửa sổ và giữ nó luôn ở trên. CI chạy smoke desktop dưới Xvfb ở
  mức thu phóng 100, 125, 150 và 200% (`pnpm --filter @clarkcant/app-desktop run smoke:scales`), nên đây là đường Linux
  duy nhất có kiểm thử tự động. Dưới XWayland, compositor vẫn có thể ghi đè vị trí hoặc thứ tự xếp chồng;
  điều đó chưa được đo.
- **Wayland gốc**, mặc định của Electron từ bản 38 khi phiên là Wayland: compositor quyết định cửa sổ nằm ở đâu, và
  không có giao thức chuẩn nào cho ứng dụng giữ cửa sổ của mình trên các cửa sổ khác. Shell vẫn gửi đầy đủ vị trí và
  kích thước, nhưng chỉ kích thước có tác dụng. Mọi câu trả lời về chế độ đều ghi `position` là không hỗ trợ. Yêu cầu
  ghim bị từ chối kèm lý do đó và không bao giờ được gửi đi, và thanh điều khiển cửa sổ ẩn nút ghim. Một compositor xếp lát (tiling) cũng có thể bỏ qua kích thước của cửa sổ đang xếp lát; câu trả lời
  báo kích thước cửa sổ thực sự có.
- **Hyprland**: có một adapter (`apps/desktop/src/hyprland-window-controller.mjs`) ánh xạ các chế độ sang dispatcher
  của Hyprland qua socket yêu cầu của nó. Compact và orb cho cửa sổ nổi (floating) ở kích thước của chúng, orb còn ghim
  cửa sổ (hiện trên mọi workspace), và expanded phóng to tối đa. Ghim cho cửa sổ nổi rồi ghim. Thu nhỏ bị từ chối, vì
  Hyprland không có trạng thái thu nhỏ. **Adapter này chưa được kiểm chứng: nó có unit test với một socket giả, và chưa
  ai chạy nó trên một phiên Hyprland hay Omarchy thật.** Vì vậy nó tắt theo mặc định. Nó chỉ chạy khi được yêu cầu bằng
  `--window-backend hyprland` hoặc `CLARKCANT_WINDOW_BACKEND=hyprland`, và chỉ khi `HYPRLAND_INSTANCE_SIGNATURE` chỉ
  tới một Hyprland đang chạy. Lỗi IPC đầu tiên trả cửa sổ về cho hình học Electron (với các giới hạn Wayland gốc ở trên)
  trong suốt phần còn lại của phiên, và các câu trả lời sau đó mang `degradedFrom`.

**Điều kiện còn thiếu: một máy Linux chạy Hyprland (ví dụ Omarchy) có màn hình thật.** Để kiểm adapter ở đó:

```bash
corepack enable
pnpm install
# 1. Smoke của shell trên backend mặc định. Mong đợi: exit 0 và "failed": []; dưới Wayland gốc, mục kiểm tra ghim là
#    "a pin this desktop cannot honour is refused".
pnpm --filter @clarkcant/app-desktop run smoke
# 2. Một cửa sổ thật dưới backend Hyprland; stderr sẽ nói nếu nó bỏ Hyprland giữa chừng.
CLARKCANT_WINDOW_BACKEND=hyprland pnpm dev:desktop
# 3. Thử nút thu nhỏ về Orb, mở lại, ghim và toàn màn hình. Mở công cụ nhà phát triển (Ctrl+Shift+I) rồi thử
#    await window.clarkcant.setWindowMode("compact"), sau đó "expanded" và "normal".
#    Sau mỗi bước, ở terminal thứ hai, đọc xem Hyprland báo gì về cửa sổ:
hyprctl clients -j | jq '.[] | select(.title == "clarkcant") | {floating, pinned, fullscreen, at, size}'
```

Ghi vào PR hoặc vào mục này: phiên bản Hyprland (`hyprctl version`), phiên bản Electron, JSON của smoke, và với mỗi chế
độ là mục tương ứng trong `hyprctl clients`. Một chỗ không khớp là một phát hiện cho thay đổi riêng của nó.

## Phần đang chọn và chụp vùng: những gì cần kiểm tra trên Windows và macOS

Mỗi hệ thống làm được gì, và đến nay đã chứng minh được gì, nằm trong
[browser-computer-use.vi.md §8.2](browser-computer-use.vi.md#82-phần-đang-chọn-và-chụp-vùng-màn-hình-như-đang-được-triển-khai-hôm-nay).
CI chứng minh đường Linux X11 trong desktop smoke. Các adapter cho Windows và macOS mới chỉ được kiểm thử với đầu ra đã
ghi lại, và smoke của shell không chạy tới chúng.

**Điều kiện còn thiếu: một máy Windows và một máy Mac, mỗi máy có người ngồi trước màn hình, và một trong hai máy có hai
màn hình khác tỉ lệ, trong đó một màn hình đặt bên trái màn hình chính.**

Mở ứng dụng bằng `pnpm dev:desktop` cùng một thư mục tệp thử dùng xong bỏ. Trong Cài đặt → Kiểm soát, bật **Xem thứ tôi
chỉ vào**, **Chụp một vùng màn hình** và **Giữ bản sao**. Mỗi quyền phải hỏi bằng hộp thoại của hệ thống, và không quyền
nào được bật kèm quyền khác. Sau đó kiểm tra trên từng hệ thống:

1. Chọn hai tệp trong Explorer hoặc Finder rồi bấm `Ctrl/⌘+Shift+Space`. Khay phải nêu tên hai tệp đó và không có đường
   dẫn nào. Trên macOS, lần đầu sẽ hỏi quyền Automation; hãy từ chối một lần và xem lời từ chối có chỉ nơi cho phép không.
2. Chọn chữ trong Notepad hoặc TextEdit rồi bấm phím lần nữa. Trên macOS việc này cần Accessibility đã được cho phép từ
   trước; nếu chưa, không được có gì xin quyền đó.
3. Trên Windows, mở hai thẻ trong một cửa sổ Explorer rồi bấm phím. Mong đợi: lời từ chối đề nghị thả hoặc chọn tệp.
4. Vẽ một vùng trên từng màn hình, lưu bản sao và so với ảnh chụp của chính hệ thống ở cùng chỗ. Lặp lại ở 100%, 125% và
   150%, và khi một màn hình được xoay dọc. Mọi điểm ảnh phải khớp, và không cạnh nào được lộ cửa sổ bên cạnh.
5. Chọn **Cửa sổ hoặc màn hình…**, chọn một cửa sổ, và di chuyển nó khi hộp thoại đang mở. Sau đó che một phần bằng cửa sổ
   khác. Sau đó rút màn hình đang chứa nó. Mong đợi mỗi lần: một lời từ chối, và khay không có gì.
6. Mở một trình quản lý mật khẩu đè lên vùng chụp. Mong đợi: một lời từ chối.
7. Trên macOS, thu lại quyền Screen Recording khi Clark đang chạy. Mong đợi: lời từ chối nêu đúng quyền đó, và **Máy này
   làm được gì** hiển thị điều đó.
8. Khóa màn hình khi khay đang có đồ, Orb đang nghe và Clark đang đọc câu trả lời. Mở khóa sau một lúc. Mong đợi: tiếng
   ngừng ngay khi khóa, sau đó khay trống, micro và giọng nói vẫn tắt cho đến khi bật micro. Lặp lại với chế độ ngủ.

Ghi lại trong PR hoặc trong mục này: hệ thống và phiên bản, các màn hình kèm tỉ lệ và vị trí, phím gọi mất bao lâu, và kết
quả từng bước. Sai khác là phát hiện cho một thay đổi riêng.

## Vì sao không có test bị skip

Một test `skip` trên máy này sẽ khiến bộ kiểm tra nói "xanh" trong khi thứ nó định kiểm chưa từng chạy. Thứ đúng
là: không có test nào tồn tại cho ba mục đầu trong phần "Bốn thứ không kiểm được ở nơi khác", và tài liệu này nói rõ
điều kiện còn thiếu cùng cách chạy chúng ở nơi chạy được. Bộ test service container là ngoại lệ đã nêu ở trên: nó có
tồn tại, chạy trong CI ở mọi nơi có engine trả lời, và chỉ skip ở nơi không có engine nào, điều mà lần chạy thủ công
trong phần "Service container trên macOS và Windows" phủ.
