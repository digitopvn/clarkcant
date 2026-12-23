# ClarkCant — Thiết kế không gian làm việc

> [English](README.md) (mặc định) · Tiếng Việt

**Ngày:** 16/09/2026 · **Trạng thái:** blueprint thiết kế. Repo này đã có bootstrap implementation: hành vi thật do code trong `apps/` và `packages/` sở hữu, trạng thái verify nằm ở [conformance-traceability.md](conformance-traceability.md) và `README.md` ở gốc repo.

## Quyết định sản phẩm

**Một Clark, một không gian làm việc liền mạch.** Giọng nói là cách tương tác chính. Người dùng có thể chỉnh kết quả trực tiếp, tạo và biến tấu ứng dụng nhỏ, hoặc mở chat với đầy đủ chức năng bất cứ lúc nào. Mọi hành trình cốt lõi đều phải có cách thực hiện mà không cần nói. Bản máy tính, bản web và các máy ghép cặp dùng chung nền tảng thực thi.

[ADR-005](research/adr-005-voice-first-workspace.vi.md) thay quy tắc về vị trí hiển thị trong chat của bản thiết kế v2 và đối chiếu các tiêu chí nghiệm thu với mục tiêu mới. Quyết định này không tự bật giao diện mới hay thay đổi bằng chứng hiện có.

## Đọc theo thứ tự

Trước khi sửa UI/UX, đọc [DESIGN.vi.md](../DESIGN.vi.md) để giữ đúng định hướng tương tác. Quy trình làm việc cho agent nằm trong [AGENTS.md](../AGENTS.md); bằng chứng và giới hạn triển khai nằm trong [conformance-traceability.md](conformance-traceability.md).

1. [Scope lock](scope-lock.vi.md): mục tiêu, IN/OUT và các quyết định thay v1.
2. [System architecture](system-architecture.vi.md): stack, process, domain, contracts, security và dữ liệu.
3. [Distributed runtime](distributed-runtime.vi.md): cài VPS, pairing, remote delegation, disconnect/recovery.
4. [Widgets & extensions](widgets-and-extensions.vi.md): rich catalog, agent-defined actions, custom mini-apps, pin và lifecycle.
5. [Widget developer standard](widget-development.vi.md): authoring contract, SDK UX, conformance, package/publish flow và directory metadata.
6. [Cài đặt](installation.vi.md): installer cross-platform, onboarding tương tác, Docker và VPS có HTTPS. [Integration & onboarding](integration-onboarding.vi.md): research/install/auth/reload, Google Calendar, quick play và setup theo nhu cầu. [Phát hành](releases.vi.md): một phiên bản Clark, SemVer từ Conventional Commits, kênh stable/beta, dữ liệu ghi chú phát hành và changelog; [ký phát hành](release-signing.vi.md) cho maintainer; [ADR-004](research/adr-004-desktop-packaging.vi.md) cho đề xuất đóng gói.
7. [Browser & Computer Use](browser-computer-use.vi.md): core/pack boundary, driver, node targeting và takeover.
8. [Implementation plan](implementation-plan.vi.md): dependencies, work packages, gates, acceptance scenarios.
9. [Research & decisions](research-and-decisions.vi.md): kết quả kiểm chứng upstream, lựa chọn/rejected alternatives, nguồn.
10. [Jev selector](mini-app/jev-configuration.vi.md): vận hành và privacy của lớp quyết định — chọn TypeSafe Jev hay Cloudflare Clef, cấu hình, phần gửi ra ngoài, telemetry, fallback.
11. [ADR-001 — Gemini Live cho voice](research/adr-001-gemini-live-provider.md) và [P0.1 compatibility lock](research/compatibility-lock.md): quyết định thay thế blueprint, và lifecycle Pi SDK đã đo thật.
12. [Giao diện mở](open-interfaces.vi.md) ([English](open-interfaces.md)): API, MCP, WebSocket, CLI cho ứng dụng bên thứ ba và công cụ AI.
13. [Changelog](CHANGELOG.md): những ràng buộc cũ đã bị thay thế.
14. [Nền tảng agent thích ứng](adaptive-substrate.vi.md) ([English](adaptive-substrate.md)): **kiến trúc mục tiêu, chưa ship** — runtime fabric, khám phá năng lực, đồng ý mở rộng phạm vi, việc định kỳ, delivery và tự cải thiện, cùng ranh giới giữa phần lõi sở hữu và phần thay thế được.

Các JSON trong [examples](examples/) chỉ minh họa **contract riêng của app**, không phải wire protocol chính thức của Pi/MCP/A2A, cũng không phải cấu hình chạy được trước khi app được implement.

## Ưu tiên tài liệu

Yêu cầu người dùng mới nhất → scope-lock → system-architecture → tài liệu chuyên đề → implementation-plan. Bộ v2 **thay thế**, không cộng chồng lên scope v1. Ảnh UI cũ là tham khảo thị giác; không khóa topology, navigation hoặc lời hứa bảo mật.

[DESIGN.vi.md](../DESIGN.vi.md) sở hữu định hướng UI/UX; [system-architecture.png](system-architecture.png) được ưu tiên khi có khác biệt với phần mô tả, ngoại trừ các nhãn về vị trí hiển thị trong chat đã được ADR-005 thay thế. Đây là các nguồn thiết kế, không phải bằng chứng tính năng đã phát hành. Đặc biệt, Autonomous là policy mục tiêu; đường thực thi command hiện tại vẫn dùng approval, xem [model-turn.ts](../apps/runtime/src/model-turn.ts) và [gateway.ts](../apps/runtime/src/gateway.ts).

## Scope phát hành

- Desktop client đầu: macOS Apple Silicon; shared web client cho node server.
- Runtime headless: Linux VPS; OCI image trước, gói Node runtime đi kèm + service installer sau trong cùng release gate.
- Các node cùng owner ghép nối, trao đổi task/message/artifact/status; không cần đồng bộ DB đa chủ.
- Widget tích hợp, ứng dụng nhỏ chạy cách ly và MCP Apps giữ cùng định danh khi chuyển giữa các chế độ xem và mục ghim.
- Có thể thiết lập, cài đặt, xác thực và tải lại khi mở hoặc đóng chat, với yêu cầu đồng ý và giới hạn khôi phục như cũ.
- Browser Use và Computer Use là capability quan trọng, driver đóng gói extension; quyền và vòng đời nằm trong core.
- Voice dùng chung task/action model; mobile native và marketplace thương mại chưa nằm trong release này.

## Kiểm tra CI theo phạm vi thay đổi

Workflow [CI](../.github/workflows/ci.yml) giữ các gate verify, secret scan, browser E2E và desktop smoke. [Bộ phân loại](../tools/ci-test-scope.mjs) chỉ rút gọn các bước của job verify khi toàn bộ diff thuộc danh sách văn xuôi được phép hoặc `docs/manifest.json`; invariants vẫn chạy. Những gate còn lại không bị bộ phân loại này bỏ qua. Diff có code, đường dẫn chưa biết, thiếu base hoặc lỗi phân loại vẫn chạy đầy đủ.

Một lần chạy workflow thủ công (`gh workflow run ci.yml -f e2e_specs="apps/web/e2e/connected-app.spec.ts" -f e2e_repeat=5`) có thể giới hạn job browser E2E vào các spec được chọn, mỗi spec là một đường dẫn hoặc `path:line`, và lặp lại từng test được chọn với retry bị tắt. Khi cả hai input để trống, job chạy toàn bộ bộ test một lần, giống như khi push.

Các thay đổi có code vẫn chạy toàn bộ Vitest trên cả hai phiên bản Node; không chọn test theo package vì nhiều ràng buộc an toàn đi xuyên package. Lệnh kiểm tra hành trình và yêu cầu hoàn tất thay đổi UI nằm trong [AGENTS.md](../AGENTS.md); CI đã có browser E2E và desktop smoke, nhưng fixture không chứng minh provider thật hoạt động. Kết quả BLOCKED phải được đọc cùng điều kiện còn thiếu.

Các suite live chỉ chạy khi bật opt-in. Khi đã bật mà thiếu credential/model hoặc không nhận được bằng chứng từ provider, smoke/calibration thất bại với lý do `BLOCKED`, không chuyển sang PASS nhờ fallback. [Live smoke](../apps/runtime/test/jev-live.spec.ts), [Clef live smoke](../apps/runtime/test/clef-live.spec.ts) và [calibration](../apps/runtime/test/jev-calibration-live.spec.ts) sở hữu điều kiện thực thi; một HTTP lỗi chung không chứng minh từ chối đúng model.

Chạy `node tools/scan-secret-history.mjs` để kiểm tra lịch sử Git đã tải đầy đủ; [script quét](../tools/scan-secret-history.mjs) sở hữu các mẫu nhận diện và giới hạn đầu ra. Phạm vi gồm các phiên bản tệp còn truy cập được trong lịch sử, kể cả tài liệu và tệp đã xóa; đây là kiểm tra theo mẫu, không chứng minh mọi loại bí mật đều được phát hiện. Clone nông hoặc kho Git không đọc được làm kiểm tra thất bại. Kết quả chỉ nêu mã đối tượng và loại mẫu, không in giá trị bí mật.

## Bốn câu không được quảng cáo sai

“Cài package xong” không đồng nghĩa “integration dùng được”. “Local-first” không đồng nghĩa “dữ liệu không rời máy”. “Đóng UI” không đồng nghĩa “dừng việc trên VPS”. “Có chữ ký/iframe/container” không đồng nghĩa “an toàn tuyệt đối”.

Các nguồn [R01–R30](research-and-decisions.vi.md#4-nguồn-chính-thức) xác nhận primitive upstream. Kiến trúc, giới hạn, protocol và milestone cụ thể là quyết định thiết kế của bộ tài liệu, không phải tính năng đã có sẵn trong Pi.
