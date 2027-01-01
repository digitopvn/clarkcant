# Changelog — superseded product constraints

[ADR-005](research/adr-005-voice-first-workspace.md) supersedes the v2 rule requiring a
visible conversation. Voice, canvas and optional full chat share one workspace.
The B09 lifecycle and consent requirements below still apply from any view.

[ADR-005 bằng tiếng Việt](research/adr-005-voice-first-workspace.vi.md) thay quy tắc v2
bắt buộc hiển thị hội thoại. Giọng nói, vùng thao tác trực tiếp và khung chat tùy chọn
với đầy đủ chức năng cùng dùng một không gian làm việc. Các yêu cầu về vòng đời và
sự đồng ý ở B09 bên dưới vẫn áp dụng cho mọi chế độ xem.

## Unreleased

- In Settings, the sections that need Save (autonomy, the model, the model pool) now say when a change is not saved yet. Turning personal instructions on or off no longer puts back older text.
- Trong Cài đặt, các phần cần bấm Lưu (tự chủ, model, danh sách model) nay báo khi thay đổi chưa được lưu. Bật hoặc tắt chỉ dẫn riêng không còn ghi đè lại nội dung cũ.

- A detached widget window now grows or shrinks to fit the widget when the widget asks, unless you have sized the window yourself.
- Cửa sổ widget đã tách nay tự cao lên hoặc thấp xuống theo yêu cầu của widget, trừ khi bạn đã tự chỉnh kích thước cửa sổ.

- In Vietnamese, a refused or failed request is now said in Vietnamese for the common cases (lost connection, unreadable answer, missing item, stale view, emergency stop and others). A reason the node wrote for one particular case is still shown as it was written.
- Bằng tiếng Việt, yêu cầu bị từ chối hoặc lỗi nay được nói bằng tiếng Việt ở các trường hợp thường gặp (mất kết nối, câu trả lời không đọc được, mục không còn, màn hình đã cũ, dừng khẩn cấp và một số trường hợp khác). Lý do node viết riêng cho một trường hợp vẫn hiện đúng như node viết.

- You can leave "Deny everything" from Settings → Control. Opening the theme list no longer reopens it later, backup copies are not listed as projects, and the Devices panel notices a computer that stopped pairing.
- Bạn có thể rời "Từ chối tất cả" ngay trong Cài đặt → Kiểm soát. Mở danh sách chủ đề không còn làm nó tự mở lại, bản sao lưu không bị liệt kê thành dự án, và mục Thiết bị nhận ra máy đã ngừng ghép cặp.

- Say "just show the icon", "pop the chart out into its own window" or "stop everything". Settings → Control has an emergency stop and lists of what cannot be undone and what can. Selected text offers "Continue from here".
- Bạn có thể nói "chỉ hiện biểu tượng", "tách widget ra cửa sổ riêng" hoặc "dừng khẩn cấp". Cài đặt → Kiểm soát có nút dừng khẩn cấp, danh sách việc không hoàn tác được và thay đổi hoàn tác được. Đoạn được bôi chọn có thêm "Tiếp từ đây".

- Voice Mode acknowledges requests such as cancelling one booking in the focused widget when no background job could be the target. Job cancellation and stopping playback keep their existing behavior.
- Khi không có tác vụ nền nào có thể là đích của yêu cầu, chế độ thoại ghi nhận ngay những câu như “Hủy một chỗ” trong tiện ích đang chọn. Cách hủy tác vụ và ngắt lời vẫn giữ nguyên.

- Marketplace search gives Clark the exact package identifiers behind the results so it can show the Install card without guessing a name.
- Khi tìm trên Marketplace, Clark nhận đúng mã gói trong kết quả để hiện thẻ Cài mà không phải đoán tên.

- Linked tables and charts use the same editable inputs. Opening a self-contained table no longer updates unrelated task and calendar data. The [Seat Ledger example](../examples/seat-ledger/README.md) shares five local actions across buttons, voice and chat.
- Bảng và biểu đồ liên kết dùng chung dữ liệu có thể sửa. Khi mở một bảng độc lập, Clark không còn cập nhật dữ liệu công việc và lịch không liên quan. [Ví dụ Sổ chỗ](../examples/seat-ledger/README.md) dùng chung năm thao tác cục bộ cho nút bấm, giọng nói và chat.

- Widget previews use the selected width inside the frame and pass theme and motion settings to the widget. Self-contained widgets no longer need to demonstrate a blocked service they do not use.
- Khung xem trước widget dùng đúng chiều rộng đã chọn và chuyển tùy chọn giao diện, chuyển động cho widget. Widget độc lập không còn phải mô phỏng tình huống một dịch vụ mà nó không dùng bị chặn.

- The note example saves and restores its own state without asking for extra permissions. The widget guide explains how to handle Enter and button clicks in an isolated frame.
- Tiện ích ghi chú mẫu lưu và khôi phục trạng thái riêng mà không yêu cầu thêm quyền. Hướng dẫn tạo widget giải thích cách xử lý phím Enter và thao tác bấm nút trong khung cách ly.

- A saved tool asks again when replacement data needs a currency conversion. Titles selected for export stay tied to the original part even when you omit another part.
- Khi dữ liệu mới cần đổi tiền, công cụ đã lưu sẽ hỏi lại tỷ giá. Tiêu đề được chọn để xuất vẫn thuộc đúng thành phần ban đầu khi bạn bỏ thành phần khác.

- Switching a monthly view to a week updates both the live data and Clark’s description. Tables can read a date from a shared column without changing the original text in other views.
- Khi chuyển từ tháng sang tuần, cả dữ liệu trực tiếp và phần mô tả của Clark đều cập nhật theo tuần. Bảng có thể đọc ngày từ cột dùng chung mà vẫn giữ nguyên văn bản gốc ở các khung xem khác.

- The Widget Library reads installed widgets once when it opens. Search recognizes host cards. Extensions offers a retry if the installed list cannot be read.
- Thư viện widget đọc danh sách widget đã cài một lần khi mở. Tìm kiếm nhận diện cả thẻ của ứng dụng. Khi không đọc được danh sách gói đã cài, mục Tiện ích cho phép thử lại.

- When you unpair a computer, Clark marks an unanswered handover as unknown even if its retry timer was just reset.
- Khi bạn ngừng ghép cặp, Clark đánh dấu việc chưa có hồi đáp là chưa rõ kết quả, kể cả khi vừa đặt lại thời gian chờ gửi lại.

- On a tablet, the first tap after dragging a crop now attaches the selected region. The original picture stays on the device until you choose to upload it.
- Trên máy tính bảng, bạn chỉ cần chạm một lần sau khi kéo chọn để đính kèm vùng ảnh. Ảnh gốc vẫn ở trên máy cho đến khi bạn chọn tải lên.

- Clark checks which coding agent you named and binds applying or undoing a change to its reviewed Git checkout. Recovery keeps a copy reserved until its old processes are confirmed stopped.
- Clark kiểm tra đúng coding agent bạn gọi và chỉ áp dụng hoặc hoàn tác thay đổi tại đúng thư mục, nhánh và commit đã xem. Khi khôi phục, Clark giữ riêng bản làm việc đến khi xác nhận các tiến trình cũ đã dừng.

- Clark checks outstanding image requests across the entire history. After Stop, a missing reply from a paired computer keeps work blocked until Clark can verify what happened.
- Clark kiểm tra yêu cầu chỉnh ảnh chưa rõ kết quả trong toàn bộ lịch sử. Sau khi bạn yêu cầu dừng, nếu máy đã ghép cặp mất liên lạc, Clark chờ xác minh kết quả trước khi cho chạy lại.

- Clark checks ambiguous spoken references and the current workspace before editing. Slow phone replies can update the screen, and late file reads keep newer edits intact.
- Clark kiểm tra lại đích khi lời nói mơ hồ và kiểm tra không gian hiện tại trước khi sửa. Điện thoại nhận được phản hồi chậm, còn tệp đọc xong muộn không ghi đè nội dung vừa nhập.

- Interrupted upgrades verify the backup before proceeding. Pilot reports check completion by group and show the build used for speech measurements.
- Khi cập nhật bị gián đoạn, Clark kiểm tra bản sao trước khi tiếp tục. Báo cáo thử nghiệm kiểm tra tỷ lệ hoàn thành của từng nhóm và ghi bản dựng dùng để đo giọng nói.

## Historical record of v1 constraints superseded in v2

> **Note on provenance.** This file is listed in `docs/manifest.json` and linked from
> `docs/README.md` as required reading, but it was absent from the document set as
> delivered. The content below was **reconstructed** from the ADR table in
> [`research-and-decisions.md`](research-and-decisions.md) §2 and the scope changes recorded
> in [`scope-lock.md`](scope-lock.md) §3. It is grounded in those documents rather than
> newly invented, but it is a reconstruction and not the original file. The
> `docs/manifest.json` entry for this path was updated to match the reconstructed content,
> and the substitution is recorded in the manifest's `reconstructed` field.

v1 constrained the product to a desktop application with a helper process. v2 makes the
runtime the product and the desktop shell one client of it. The entries below are the
constraints v2 removes, and the decision that removes each one.

## Constraints that no longer apply

| v1 constraint | v2 decision | ADR |
|---|---|---|
| Desktop-only; a server would be a later port of the helper | Portable Node runtime with a shared web UI and an optional Electron shell | B01 |
| A cloud account of the application developer was required to run more than one node | Nodes pair directly; two nodes do not require a vendor account | B01, B04 |
| One writable authority implied a shared database | Each node owns its own database; continuity comes from delegation and presentation | B02 |
| A generic agent protocol was expected to carry UI, state and permissions | Native NodeLink for the application; MCP and MCP Apps for interoperability | B03 |
| NAT traversal, relay and cryptography were to be built in-house | Reachability is HTTPS or an existing private-network adapter; app-level pairing and grants are the part that is built | B04 |
| Integrations lived inside the core application | Core keeps authority, state and lifecycle; domain and OS features are packs | B05 |
| Each button needed application-authored business logic | Agent-defined actions: view, invoke, agent intent, and bounded workflow | B06 |
| Widgets were a fixed, application-shipped catalog | Rich catalog plus isolated custom mini-apps and MCP Apps | B07 |
| Pins were a view over the active task or session | Pinned instances have their own lifecycle, independent of tasks and sessions | B08 |
| `npm install` was considered an adequate installation story | Research, consent, staged install, test, activate, reload and resume through chat | B09 |
| Browser automation required a second agent loop or a hosted backend | Playwright primitives with Pi remaining the planner | B10 |
| Computer Use could be researched later | One macOS driver and one Linux virtual-desktop driver are release scope | B11 |
| Integrations were assumed to connect without an application identity | An auth broker and a reference Calendar connector, with registration and verification as explicit gates | B12 |
| Onboarding was a questionnaire | Guided setup or clearly labelled quick play | B13 |
| A composition toolkit would be adopted wholesale, or rejected outright | A version-pinned optional Chord spike behind `FacetHost` | B14 |
| Native mobile, a marketplace and cross-owner federation were in scope | Deferred; the foundation release is still large without building every business layer | B15 |

## Constraints v1 got right and v2 keeps

These were **not** relaxed. They are restated here because the entries above change so much
that it would otherwise be easy to read them as removed:

- Authority comes from the authenticated transport, never from a field inside a payload.
- A model, a website, a package README, an MCP description or a screenshot never grants a
  permission, changes an OAuth endpoint, or approves its own effect.
- Long-lived credentials do not reach the model, the transcript, or an ordinary renderer.
- A worker going idle, an LLM finishing a turn, or a socket closing is not success. Only
  recorded evidence is.
- An external effect whose outcome is unknown is never silently retried.
- Custom UI code does not run in the privileged application origin.
- Browser and computer control never completes an OS consent, an OAuth authorization, a
  CAPTCHA or a second factor on the user's behalf.
- Claims about supported platforms and integrations carry version, platform and account
  evidence, or they are reported as blocked.

## Superseding the plan itself

v1's milestone plan is replaced by the P0–P10 dependency graph in
[`implementation-plan.md`](implementation-plan.md) §2. The order is by dependency rather
than by screen, so no milestone waits on a finished UI.
