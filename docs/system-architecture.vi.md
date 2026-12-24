# Kiến trúc hệ thống v2 — ClarkCant

> [English](system-architecture.md) (mặc định) · Tiếng Việt

**Bản thiết kế:** 16/09/2026, cập nhật 16/12/2026 · **Trạng thái:** thiết kế; phần đã implement nằm trong `apps/` và `packages/` của repo này, và code là nguồn sự thật cho hành vi — tài liệu này giữ ranh giới, quyết định và nơi cư trú của từng phần. Sơ đồ tổng quan mới nhất: [system-architecture.png](system-architecture.png); ưu tiên sơ đồ khi khác phần mô tả, ngoại trừ các nhãn về vị trí hiển thị trong chat đã được [ADR-005](research/adr-005-voice-first-workspace.vi.md) thay thế.
**Phạm vi:** [scope-lock.md](scope-lock.vi.md). Tất cả API/types có tên `agent.*`, NodeLink và CapabilityPack bên dưới là contract đề xuất của app, không phải API chính thức của Pi/MCP.

## 1. Thay đổi kiến trúc cốt lõi

Cùng một nền tảng thực thi phục vụ bản máy tính và bản web. Bản máy tính có thể chạy độc lập hoặc kết nối với máy chủ. Máy chủ chạy cùng nền tảng mà không cần Electron. Việc ghép cặp các máy không cần tài khoản đám mây của ClarkCant.

Core không cố biến toàn bộ mạng thành một máy tính có filesystem và database chung. Mỗi node có danh tính, quyền, credentials và tài nguyên riêng. Sự liền mạch nằm ở giao tiếp, delegation và presentation; không nằm ở việc giấu mọi sự khác biệt hay tự copy secrets.

**Mục tiêu của không gian làm việc.** Giọng nói, vùng thao tác trực tiếp và khung chat tùy chọn với đầy đủ chức năng dùng chung cổng lệnh và các thao tác có kiểu xác định. Người dùng có thể gọi công việc từ Orb khi đóng chat. Mỗi cảnh tham chiếu hội thoại, lượt chạy, widget hoặc phiên bản bất biến của sản phẩm đã tạo bằng định danh có phạm vi. Vị trí góc nhìn, độ phóng to và lựa chọn thuộc về từng thiết bị. Ghi nhận lựa chọn lúc nhận yêu cầu rồi kiểm tra lại phiên bản, quyền được cấp và chủ sở hữu trước khi tác động. Giao diện được tạo có thể kết hợp các tính năng sẵn có nhưng không thể tự cấp quyền, hiện hộp phê duyệt đáng tin cậy hay tạo bộ máy thực thi thứ hai. Nút đã lưu được cảnh và kiểm tra tham chiếu ở mỗi lần dùng ([các route](open-interfaces.vi.md#không-gian-làm-việc-cảnh-và-tham-chiếu)); [canvas](open-interfaces.vi.md#canvas) hiển thị chúng trên hoặc cạnh cuộc trò chuyện.

Hướng đi kế tiếp — nhiều agent runtime thay thế được, khám phá năng lực, một lần đồng ý trước khi mở rộng phạm vi, việc định kỳ và tự cải thiện — được mô tả là **kiến trúc mục tiêu, chưa ship** trong [adaptive-substrate.vi.md](adaptive-substrate.vi.md). Sơ đồ dưới đây thể hiện giao diện hội thoại hiện có và các ranh giới thực thi.

## 2. Sơ đồ tổng quan

```mermaid
flowchart TB
  USER[Người dùng]
  subgraph CLIENTS[Conversation clients]
    DESK[Desktop shell - Electron]
    WEB[Web chat - React]
    PIN[Inline widgets and optional pins]
    MINI[Isolated mini-app host]
    DESK --- PIN
    WEB --- PIN
    PIN --- MINI
  end
  USER --> DESK
  USER --> WEB
  subgraph HOME[Home node of this conversation]
    GATE[Authenticated Command Gateway]
    CON[Conductor - Pi adapter]
    CORE[Task / Policy / Capabilities / Surfaces]
    AUTH[Auth broker / Credential vault]
    LIFE[Install and lifecycle supervisor]
    STORE[(SQLite / Outbox / Artifacts)]
    LOCAL[Local worker pool]
    GATE --> CORE
    CORE <--> CON
    CORE <--> STORE
    CORE <--> AUTH
    CORE <--> LIFE
    CORE --> LOCAL
  end
  DESK <-->|Local socket or HTTPS| GATE
  WEB <-->|HTTPS + WSS| GATE
  subgraph PEER[Paired execution node - VPS or desktop]
    NG[NodeLink gateway and policy]
    WORK[Pi workers / Tool services]
    BROWSER[Browser driver]
    COMPUTER[Optional desktop driver]
    DATA[(Node-local DB / Files / Credentials)]
    NG --> WORK
    WORK --> BROWSER
    WORK --> COMPUTER
    NG <--> DATA
  end
  CORE <-->|Scoped delegation / events / artifacts| NG
  PROVIDERS[LLM / Voice / Authorized services]
  CON <--> PROVIDERS
  WORK <--> PROVIDERS
  AUTH <--> PROVIDERS
  CLIENTS <-->|Authorized voice or call media| PROVIDERS
```

Media arrows không có nghĩa mọi widget được tự kết nối mọi provider. Network/media grants, SDK tokens, user gesture và quyền thiết bị đều được kiểm tra. Sơ đồ là biên chức năng; không triển khai mỗi box thành microservice.

## 3. Stack đã chọn

| Lớp | Quyết định | Căn cứ / ranh giới |
|---|---|---|
| UI chung | React + TypeScript + Vite | Cùng conversation components cho desktop và web; không phụ thuộc Node trong renderer |
| Desktop | Electron main/preload mỏng | OS dialogs, notifications, Keychain, local driver consent; không chứa scheduler |
| Runtime | Node.js LTS, TypeScript | Phù hợp Pi SDK và tool ecosystem; pin versions ở compatibility gate |
| Agent | Pi SDK qua duy nhất `pi-adapter` | Không fork agent loop; app quản lý tasks và resources riêng [R01–R04] |
| API | HTTP framework nhỏ hỗ trợ schemas + WebSocket | JSON over HTTPS, typed contracts; Fastify là implementation mặc định đề xuất |
| Local transport | Authenticated Unix socket | Không public listener mặc định trên desktop; có bridge vào cùng command handlers |
| Persistence | SQLite WAL per node + durable outbox/inbox | Mỗi DB một runtime writer; không remote/shared filesystem cho live SQLite |
| Blobs | Local content store với metadata/digest | Transfer có scope, hạn mức, retention; object storage adapter về sau |
| Contracts | Runtime schema validation + generated types | JSON Schema/Zod adapter; version negotiation, không chỉ TypeScript |
| Built-in widgets | Trusted React catalog, lazy chunks | Chart/table/form/map/calendar/editor… từ descriptors có schema |
| Mini-apps | Isolated origins/iframes, MCP Apps host adapter | UI tùy biến không ở privileged renderer; host-mediated actions [R06–R08] |
| Execution | Child processes + OS isolation khi cần | Process riêng không phải sandbox: lệnh, terminal do Clark mở và lệnh của worker được hệ điều hành giữ trong dự án của chúng ([§7.4](#74-autonomy-execution-policy-host-preflight-guardrail-và-secret-broker)); untrusted tool services chạy container/VM phù hợp |
| Linux delivery | Non-root OCI image + optional native bundle/service | Runtime không yêu cầu display; browser/virtual desktop tách images |
| Voice | Gemini Live (`gemini-live-1`) sau proxy WebSocket phía node | Browser không giữ credential provider, kể cả token ngắn hạn; [ADR-001](research/adr-001-gemini-live-provider.md) thay lựa chọn GPT-Live của blueprint [R29] |
| Connectivity | Reachable HTTPS hoặc private-network adapter | Tailscale là một lựa chọn đã có NAT traversal; không bắt buộc để dùng local [R28] |

Không đổi toàn bộ runtime sang Go/Rust chỉ vì có VPS: yêu cầu portability được giải quyết bằng headless boundary, packaging và OS adapters. Native helper chỉ dùng khi thực sự cần OS APIs, không là lần viết lại Pi thứ hai.

### 3.1 Pi Chord: thử nghiệm, không khóa dependency mù quáng

Chord trong ecosystem Pi có plugin facets, service/state/lifecycle primitives hữu ích để thử cho PackHost. Nhưng nó không thay thế NodeLink, auth, effect ledger hoặc protocol replay của app. Tài liệu hiện tại không quy định application wire envelope; không coi phần planned symmetric RPC là đã có. P0 thử Chord phía sau interface `FacetHost`; giữ implementation độc lập tối thiểu nếu compatibility chưa đạt. `node:vm` không phải sandbox bảo mật [R05, R27].

## 4. Ba mặt hoạt động

**Control plane:** commands, task revisions, approvals, capability discovery, install state, pin metadata. Durable, nhỏ, authenticated.

**Execution plane:** Pi worker, tool service, browser profile, OS driver, builds và API effects. Nằm ở node được chọn, có lease, cancel và budgets.

**Media/data plane:** audio live, video call, desktop frames, file blobs lớn. Dùng transport thích hợp, không đổ raw media vào SQLite/event replay hoặc conductor context. State có media session references, không phải từng frame.

Một remote task không có nghĩa audio phải đi vòng qua tất cả VPS. Client có thể thiết lập transport tới provider sau khi auth broker của node liên quan cấp credential tạm đúng loại.

## 5. Các entity và quyền sở hữu

| Entity | Ý nghĩa | Authority |
|---|---|---|
| Owner / Principal | Người dùng, client, node peer hoặc extension identity | Auth/policy của node nhận request |
| Node | Một runtime installation, có key identity và capability inventory | Chính node đó |
| Không gian làm việc và cảnh (mục tiêu) | Công việc và tham chiếu chung trong một ngữ cảnh | Một nút chủ quản siêu dữ liệu, mỗi thiết bị có chế độ xem riêng |
| Conversation | Timeline người dùng tương tác | Một home node tại một thời điểm |
| Task | Mục tiêu người dùng, revision, outcomes | Node tạo task; child task ở execution node có lineage |
| Run | Attempt cụ thể trên task revision | Execution node |
| Pi session | Agent context và session history | Một worker owner; không đồng thời ở nhiều nodes |
| Resource | Thư mục dự án, tệp, browser profile, desktop, integration account | Node nắm resource |
| Delegation | Phạm vi công việc và capabilities được ủy quyền | Sender grant + receiver policy, dùng phép giao |
| Surface snapshot | Response UI ở một thời điểm | Home conversation store |
| Widget instance | Mini-app có persistent state, actions, connections | Một instance owner node; user/account scoped |
| Pin | Tham chiếu instance và preference hiển thị | Home conversation/client preference |
| Connection | Authorized external account, scopes, health | Node giữ credentials và adapter |
| Capability install | Package/artifact versions, facets, granted resources | Node cài package |
| Effect | Tác động đã chuẩn bị/gửi/xác nhận hoặc chưa rõ | Execution node thực hiện effect |
| Artifact | Blob/dataset/evidence metadata | Node tạo; bản copy có lineage/digest |

Task, session, widget và connection có vòng đời khác nhau. Task hoàn thành không làm Spotify player hay note bị xóa. Session reload không là lệnh chạy lại action trên widget.

## 6. Process và distribution model

### Desktop distribution

- Electron renderer chạy sandboxed, `nodeIntegration: false`, `contextIsolation: true`, CSP và IPC sender validation. Main chỉ expose typed methods, không generic shell/IPC [R26].
- Runtime helper là chương trình riêng, attach/reconnect được. Đóng window giữ runtime nếu người dùng chọn keep-running; quit runtime khác với đóng UI.
- macOS integration helper thực hiện OS permissions, capture/input driver, credential store. Driver giữ identity/signature ổn định qua release để kiểm thử TCC.
- User có thể dùng desktop như thin client tới server mà không mở local code execution.

### Server distribution

- OCI image core chỉ chứa runtime/web static assets/required dependencies. Browser engine và virtual desktop là optional images/profiles.
- Chạy non-root; writable volume riêng; health/readiness; restart policy. Không mount Docker socket vào worker/tool container.
- Native Linux tarball với runtime bundled + service unit là đường khác cho operator không dùng Docker. Service account tối thiểu, explicit project roots và separate data directory.
- Không mở raw Pi RPC, CDP, VNC hay dev server ra Internet. Public exposure chỉ gateway đã có TLS/auth/rate limits.
- Web UI HTTPS là bắt buộc cho browser features yêu cầu secure context. Local loopback development khác production deployment.

Examples deploy trong implementation plan là templates cần substitute release artifact thực; không bịa registry image hoặc domain đã tồn tại.

## 7. Core services và PackHost

```text
Command Gateway
  -> Authenticate principal + validate schema/version
  -> Resolve conversation/task/widget/resource
  -> Deterministic handler OR conductor intent resolution
  -> Current-policy evaluation + required consent
  -> Durable transaction/outbox
  -> Local executor OR scoped NodeLink delegation
  -> Verify outcome / reconcile unknown effects
  -> Persist event + update conversation/widget/voice summary
```

Core giữ những bất biến mà extension không được thay: identity, permission, secret custody, task/effect state, resource locks, package generation activation, surface action ownership, install consent, budgets và emergency stop.

Pack đóng góp tools, instructions, presenters, custom widgets, drivers, auth/setup descriptors và onboarding recipes. Một pack không được tạo scheduler, global conversation store hoặc hidden root account riêng.

### 7.1 Capability registry

Mỗi capability có stable ID, package/version, execution node, input/output schema, resource kinds, compatibility, auth readiness, invocation route, cancellation, effect category và UI affordances. `installed`, `loaded`, `authenticated`, `authorized`, `healthy` là các trạng thái riêng.

Conductor mặc định chỉ thấy capability summary và danh sách tool chỉ-đọc ngắn mà node đăng ký cho Main Pi (`apps/runtime/src/node-tools.ts`); khi chọn một capability mới nạp schema/skill liên quan. Không dump toàn bộ MCP tools vào mọi lượt model. Dynamic tool activation của Pi có thể được dùng qua adapter khi phù hợp [R03].

Conductor không được có tool tự accept consent, đọc secret values hoặc patch core policy. Tool discovery metadata và mô tả MCP do bên ngoài cung cấp vẫn là untrusted input.

Service facet của package là một nguồn capability: node chạy nó trong container và chỉ đăng ký những tool mà manifest khai báo, với readiness mà host quan sát được (`apps/runtime/src/service-host.ts`). Binding của widget, tool `invoke_capability` của agent và voice đều tới đó qua một đường duy nhất, `invokeCapability`, nơi kiểm tra readiness, input schema của tool và execution policy trước khi bất cứ thứ gì chạy. Ranh giới và những gì chưa xây nằm ở [widget-development.vi.md §4](widget-development.vi.md#4-package-manifest).

### 7.2 Memory & Search: shared service, và Jev là lớp quyết định

Memory & Search là **service dùng chung trong runtime process**, sống qua Pi swap và không nằm trong worker. Nó gồm năm lớp theo sơ đồ: semantic retrieval (sqlite-vec, exact KNN), lexical retrieval (SQLite FTS5, BM25), structured filters (tasks, projects, source refs, thời gian, principal), local embeddings (E5-small quantized ONNX), và rank + verify (RRF, branches, live status). Corpus là Knowledge & History Store: bảng `messages`/summaries trong SQLite và Pi JSONL session của worker, đều đã qua redaction trước khi persist.

**Jev (TypeSafe System One) là lớp quyết định đặt sau retrieval.** Nó không tìm kiếm, không sinh nội dung và không cấp quyền. Hai đường dùng:

```text
Đường A — điều phối runtime:
  Main Pi cần giao việc → Session Manager liệt kê running runtimes/workers
  → structured filters (node, capability, lease, live status) → ≤N candidates
  → Jev Choice: "candidate nào phù hợp nhất cho intent này?" (+ option none)
  → host verify: lease còn sống, grant đủ, revision khớp → dispatch hoặc hỏi user

Đường B — tìm lại session/ngữ cảnh cũ:
  Main Pi/Context Builder có query → temporal parser + FTS5 + KNN (khi có)
  → RRF hợp nhất → top-K candidates (snippet + provenance)
  → Jev Choice: "kết quả nào đúng ý người dùng?" / Noul: "cần hỏi lại?"
  → host verify → đưa vào context hoặc trả câu hỏi làm rõ
```

```text
Đường C — tìm project/thư mục để mở pi session (Workspace & Project Finder):
  User: "thêm skill mới cho dự án agentkit đi"
  → Finder tra **project index cache** (SQLite): repos/folders đã quét trong approved roots,
    có tên, path, git remote, markers (.git, package.json, README, CLAUDE.md), mtime, last-used
  → cache miss/stale → quét bounded (approved roots, depth/ignore rules, cập nhật theo thời điểm sửa và địa chỉ Git origin)
  → lexical + structured (tên, alias, remote, recent-use) → ≤K candidates
  → Jev Choice: "project nào?" (+ none) → host verify: path tồn tại, thuộc approved roots, không leased
  → tạo WorkerBrief { goal, projectRoots:[path] } → start pi session + initial prompt
  → 0 candidate: hỏi user chọn thư mục; uncertain: một câu hỏi làm rõ (T19), không đoán
```

Main Pi dùng [bộ tìm dự án](../apps/runtime/src/project-finder.ts) cho mã nguồn, tài liệu, ảnh và các công việc khác. Thư mục gốc mặc định là **thư mục nhà của người dùng**. Danh sách loại trừ của hệ thống luôn có hiệu lực. Người dùng có thể điều chỉnh thư mục gốc và các mục loại trừ bổ sung qua trò chuyện. Mỗi nút cập nhật từng phần bộ nhớ đệm `project_index` khi khởi động và khi chưa tìm thấy dự án. Lần dùng gần đây và bí danh do người dùng đặt có trọng số cao hơn tên gần giống.

Khi quét, Clark bỏ qua liên kết thư mục và dừng ở các dấu hiệu nhận diện dự án đủ mạnh. Chỉ mục lưu siêu dữ liệu và dấu hiệu nhận diện. Để lấy địa chỉ Git `origin` nếu có, cả bước quét và bước đăng ký thư mục chỉ đọc tệp thường `.git/config` nằm trực tiếp trong dự án, có một liên kết và dung lượng tối đa 64 KiB. Nếu thiếu tệp, đường dẫn bị chuyển hướng hoặc không xác minh được tệp, Clark vẫn giữ dấu hiệu nhận diện và bỏ qua địa chỉ. Mỗi lần quét bổ sung đều so sánh địa chỉ, kể cả khi thời điểm sửa thư mục dự án không đổi.

**Dự án Git cục bộ được gọi đích danh.** Trước khi định tuyến tác vụ chung, [máy chủ](../apps/runtime/src/local-project-turn.ts) xử lý những yêu cầu nhận diện được của chủ máy qua ô soạn tin hoặc giọng nói. Clark kiểm tra cả hai cách đặt tên trong câu tiếng Anh như “fix the bug in project Atlas” và “fix the bug in the Atlas project”, kể cả khi đang trả lời yêu cầu khác. Tên hoặc bí danh phải khớp chính xác với một kho Git duy nhất đã lập chỉ mục và vẫn nằm trong phạm vi được phép. Khi tra cứu, Clark chỉ trả về đường dẫn tương đối hoặc hỏi lại. Ngay cả khi người dùng yêu cầu tìm dự án rồi chẩn đoán lỗi, bước này cũng dừng trước khi đọc mã hay khởi chạy tác vụ.

Khi người dùng hẹn giờ sửa tệp, mô hình chỉ có thể [tạo lịch cục bộ](../apps/runtime/src/model-turn.ts) cho đúng kho đó. Máy chủ kiểm tra lại kho mỗi lần thử và chỉ cho tạo một lịch cho mỗi yêu cầu, trừ khi nhận diện được nhiều khoảng chờ được nêu rõ. Chỉ tạo lịch lặp lại khi có yêu cầu rõ ràng. [Mỗi lần chạy](../apps/runtime/src/scheduled-project-scope.ts) vẫn cần quyền đọc và ghi cục bộ. Các kiểm tra này chỉ áp dụng cho những cách diễn đạt đã nhận diện được. Lượt tiếp theo và trường hợp chính thư mục gốc được phép bị thay thế vẫn cần được xử lý riêng; phạm vi mà một lệnh chạm tới khi đã chạy được giữ bằng cơ chế khác, không phụ thuộc cách diễn đạt ([§7.4](#74-autonomy-execution-policy-host-preflight-guardrail-và-secret-broker)).

Clark thường xử lý yêu cầu tìm dự án trên máy theo tên ngay trong ô soạn tin. Với câu “Find the Tools-for-Teams project”, Clark coi tên dự án là một từ khi xác định yêu cầu. Khi tra chỉ mục, Clark vẫn đối chiếu tên đầy đủ, kể cả dấu gạch nối, gạch dưới hoặc dấu chấm. Nếu yêu cầu đến mô hình, máy chủ chỉ cho phép `find_project`, hỏi làm rõ, dừng tác vụ và đọc tệp đính kèm trong chính tin nhắn đó. Giới hạn áp dụng từ lần gọi đầu tiên qua mọi lần thử lại, kể cả sau khi đã tìm thấy hoặc khi ứng dụng gửi kèm tham chiếu dự án qua API. Máy chủ đối chiếu mã tệp với yêu cầu đó trước khi gọi `read_attachment`. Yêu cầu mới chờ đến lượt riêng. Yêu cầu chụp trang web, chèn ảnh đã chọn vào README và lịch đã gắn với dự án vẫn đi theo luồng riêng.

Khi mô hình gọi [find_project](../apps/runtime/src/project-finder.ts), trong lúc chờ kết quả, máy chủ chỉ cho phép tra cứu tiếp trong phạm vi được duyệt, hỏi làm rõ hoặc dừng tác vụ. Chỉ một kết quả khớp chính xác, còn hợp lệ và không có ứng viên khác mới gỡ hạn chế của lần tra cứu đó. Nếu không tìm thấy, quét dở, chỉ có gợi ý dùng gần đây hoặc có nhiều lựa chọn, giới hạn vẫn áp dụng khi thử lại hay đổi mô hình trong cùng tin nhắn. Người dùng có thể yêu cầu tìm rộng hơn bằng tin nhắn mới. Cơ chế này không dừng công cụ đã chạy trước khi tra cứu. Nó quyết định thư mục nào được nói tới; còn lệnh chạm tới đâu từ thư mục đó thì do hệ điều hành giữ ([§7.4](#74-autonomy-execution-policy-host-preflight-guardrail-và-secret-broker)).

Máy chủ đánh dấu các thẻ hỏi thêm của lượt tra cứu bị giới hạn trong mã câu hỏi đã lưu. Khi người dùng trả lời qua thẻ bằng chữ hoặc giọng nói, Clark chỉ được tra dự án trong phạm vi đã duyệt, hỏi thêm hoặc dừng. Giới hạn vẫn giữ khi khởi động lại, hỏi lại hay đổi mô hình, kể cả khi câu trả lời khớp chính xác với một dự án. Khi người dùng chọn thư mục, máy chủ kiểm tra lại dự án trong chỉ mục và danh tính thư mục. Máy chủ đối chiếu đường dẫn nhập tay ngay trên máy với chỉ mục được phép. Nếu thư mục không còn, bị trùng hoặc bị thay thế, Clark đề nghị gửi lại yêu cầu. Khi xác minh được thư mục, Clark trả lời mà không cần mô hình. Với câu trả lời khác khi thiếu mô hình, Clark đề nghị thử lại. Không có tác vụ nào được tạo. Nút Dừng trong hội thoại bỏ câu trả lời bằng giọng nói còn chờ lượt trước và giữ thẻ câu hỏi mở. Máy chủ không đưa ra biểu mẫu nhiều trường vì biểu mẫu không giữ được giới hạn này. Thẻ cũ chưa được đánh dấu và tin nhắn độc lập không kế thừa giới hạn.

Khi một lựa chọn thư mục bị từ chối hoặc câu trả lời bị giới hạn cần mô hình nhưng mô hình chưa sẵn sàng, máy chủ đánh dấu phản hồi để xử lý câu sửa ngay trên máy. Nếu chủ sở hữu gõ hoặc nói ngay sau đó một lệnh thử lại ngắn, tên dự án hoặc đường dẫn trong ngoặc kép, Clark chỉ tra chỉ mục đã được duyệt. Nếu người dùng nói thêm câu riêng “Không chạy lệnh”, Clark vẫn xử lý lời sửa ngay trên máy. Máy chủ kiểm tra lại danh tính các thư mục đã lưu, kể cả sau khi khởi động lại. Nếu có lựa chọn đã cũ, Clark chỉ chấp nhận thư mục có danh tính trùng với một lựa chọn trên thẻ đó. Khi lời sửa bằng giọng nói phải chờ một lượt khác, Clark bỏ qua lời sửa nếu câu nhắc ban đầu không còn là phản hồi mới nhất. Khi người dùng sửa đường dẫn, hội thoại chỉ ghi nhận việc chọn thư mục. Thư mục được phép không nhất thiết phải là kho Git. Yêu cầu độc lập có phạm vi riêng.

Ngay sau khi Clark xác minh dự án hoặc thư mục, chủ sở hữu vẫn có thể nói “Ý mình là Cedar” hoặc “Thử lại”. Máy chủ tra chỉ mục được phép ngay trên máy và giữ thông tin định danh của các thư mục trên thẻ ban đầu. Mỗi phản hồi có mã riêng, kể cả khi tra cùng một dự án hai lần. Lời sửa đến muộn không thể áp dụng cho phản hồi mới. Một lời cảm ơn vẫn mở lượt trò chuyện bình thường.

Khi Clark đề nghị thử lại hoặc vừa xác minh dự án hay thư mục, người dùng có thể chọn một dự án từ danh sách `@` rồi gửi riêng lựa chọn đó để đính chính. Máy chủ đối chiếu câu nhắc tại thời điểm gửi, mã dự án, tên chính xác và thư mục hiện tại. Mã dự án phân biệt được hai thư mục có cùng đường dẫn tương đối dưới hai thư mục gốc đã duyệt. Nếu lựa chọn đã cũ, Clark không tự chuyển sang dự án trùng tên. Khi gửi kèm chỉ dẫn, người dùng bắt đầu một yêu cầu riêng.

Nếu không xác định được một dự án Git duy nhất khi tìm trên máy hoặc đặt lịch và không có thẻ câu hỏi, máy chủ đánh dấu câu trả lời trong mã tin nhắn. Ngay sau đó, chủ sở hữu có thể gõ hoặc nói tên ngắn, tên trong ngoặc kép, bí danh đã biết hoặc đường dẫn. Có thể nói “Ý mình là dự án Pine Forest” để sửa tên có nhiều từ hoặc đặt đường dẫn có dấu cách trong ngoặc kép. Máy chủ kiểm tra lại chỉ mục được phép và thư mục Git. Nếu tên bị trùng, thư mục không còn hoặc người dùng yêu cầu thử lại, Clark tiếp tục xử lý ngay trên máy. Clark chưa đặt lịch hay chạy tác vụ nào. Một yêu cầu riêng, chẳng hạn yêu cầu tìm rộng hơn, có lượt xử lý riêng.

Khi [run_command](../apps/runtime/src/node-tools.ts) hoặc [terminal_open](../apps/runtime/src/terminal-tools.ts) cần tra thư mục qua `where`, giới hạn trên có hiệu lực từ trước bước bất đồng bộ đầu tiên, kể cả lúc kiểm tra terminal có sẵn hay không. [Bộ tra thư mục cho lệnh](../apps/runtime/src/project-finder.ts) kiểm tra tên dự án đầy đủ, bí danh còn hiệu lực hoặc vị trí cụ thể được phép. Đường dẫn `~/` trong kết quả tìm kiếm chỉ đến một vị trí duy nhất trong chỉ mục dưới một thư mục gốc được phép. Nếu chỉ có gợi ý tìm kiếm, thư mục dùng gần đây, tên hiển thị trùng nhau hoặc lần quét chưa hoàn tất, Clark hỏi lại trước khi chạy lệnh. Cách xếp hạng khi mở phiên vẫn giữ nguyên. Xác định được thư mục chỉ gỡ giới hạn của lần tra cứu đó. Nếu cần hỏi lại hay tra cứu thất bại, giới hạn vẫn giữ cho tin nhắn hiện tại. Lệnh vẫn phải qua kiểm tra tài nguyên và quyền thực thi như thường lệ. Khi đã có `cwd` cụ thể, công cụ bỏ qua bước tra thư mục.

Ràng buộc bắt buộc cho lớp này:

- Jev chỉ thấy **state đã sanitize**: intent, và mỗi candidate là một mô tả ngắn có id opaque (không raw rows, không secret, không full transcript). State là object có tên trường, giới hạn kích thước; local-only mode tắt hẳn call ngoài.
- Output của Jev là **enum trong candidates host cung cấp**, luôn có `none`. Host validate `choice ∈ candidates`, áp ngưỡng confidence/margin, rồi **verify lại live status và authorization** trước khi hành động. Confidence không phải authority.
- Jev **không quyết định side effect**. Với đường A, Jev chọn target; dispatch vẫn đi qua command gateway, lease/epoch fencing và consent như mọi delegation khác. Với đường B, Jev chọn context; không có effect.
- Retrieval phải đúng trước. Jev chỉ có giá trị khi retrieval trả 2–K kết quả gần nhau; 0 hoặc 1 kết quả thì không gọi Jev. Nếu FTS/RRF thuần đã đủ tốt trên corpus thật (đo bằng calibration), lớp Jev được tắt bằng config, không gỡ code.
- Fallback khi Jev vắng/uncertain/timeout: rank thuần từ RRF; nếu vẫn mơ hồ, main Pi hỏi lại người dùng. Không trả kết quả fallback như thể Jev đã chọn.
- Deadline riêng cho Jev (đề xuất ≤2 s trong tổng ≤2.5 s cho search); 429/529/timeout là `unavailable` có reason, không retry storm.
- Telemetry: request id, model id thực tế trả về, duration, tokens, enum đã chọn, reason fallback. Không body, không prompt, không header.

Ba đường A/B/C dùng chung một adapter, một policy confidence và một fallback chain: Jev vắng/uncertain → rank thuần → một câu hỏi làm rõ. Lớp quyết định nay có bảy chỗ dùng, khác nhau chỉ ở tập candidate mà host đã lọc trước — hai chỗ dùng nữa, `guard.operation` và `route.model`, được mô tả ở §7.4 và §7.6 kèm trạng thái implementation theo phase:

| Đường | Câu hỏi | Code sở hữu |
|---|---|---|
| A — điều phối runtime | worker/instance nào cho intent này? | `decideRuntimeTarget` |
| B — tìm lại session/ngữ cảnh | kết quả nào đúng ý, hay phải hỏi lại? | `decideSearchResult` (+ Noul) |
| C — tìm project/thư mục | thư mục nào? | `decideProject` |
| D — rich widget | template/section nào cho surface này? | `selectTemplate`, `selectSections` |
| E — tin đến khi đang chạy | steer, interrupt hay background? | `decideTurnAction` |
| F — tập trung phần tóm tắt và bản ghi nhớ | trong 8 kết quả khớp nhất, cái nào lên đầu? (phải bật) | `decideContextFocus` |
| G — nhóm tool cho tin không gợi ý gì | một nhóm tool nào? (phải bật) | `decideToolFamily` |

A, B, C, E, F và G nằm ở `apps/runtime/src/jev-decider.ts`; D ở `apps/runtime/src/jev-selector.ts`, cùng adapter và cùng policy. E là một quyết định chứ không phải một quy tắc vì ba câu trả lời không thay thế được cho nhau: steer đổi việc đang làm, interrupt vứt nó đi, background tiêu thêm một call cho việc người dùng có thể không định tách ra. Khi không đủ chắc, E nghiêng về `interrupt` — hướng lấy lại được, thay vì hướng im lặng. Cấu hình và vận hành: [mini-app/jev-configuration.md](mini-app/jev-configuration.vi.md).

Jev là provider mặc định của vai trò quyết định này, không phải bản thân vai trò. Phần riêng của từng provider — endpoint, credential, model được ghim và cách mở envelope response của nhà cung cấp — nằm sau một interface adapter nhỏ (`DecisionProvider` trong `apps/runtime/src/decision-provider.ts`), với hai adapter là TypeSafe Jev và Cloudflare Clef trên Workers AI. Mọi điểm gọi ở trên dựng các lựa chọn, bước che dữ liệu và fallback trước khi adapter tham gia, rồi đọc lại cùng một câu trả lời System One, nên chọn Clef (chỉ qua cấu hình tường minh của người vận hành) chỉ đổi bên nhận payload, không bao giờ đổi những gì được đưa ra để chọn hay nơi một lời từ chối fallback về.

**Trạng thái đo được (2026-09-17).** Cấu trúc trên đã có trong repo, và ba con số quyết định cấu hình đã đo thay vì suy đoán:

| Lớp | Trạng thái | Số đo / lý do |
|---|---|---|
| Lexical (FTS5 + BM25) | **Mặc định đang dùng** | 96,8% trên corpus nhãn (Phase 8) |
| Jev cho search | Tắt bằng config, code còn nguyên | Calibration live `jev-1.13.0`: `rank` 31/34 vs `jev` 31/34 — không hơn thì không trả thêm một call mỗi lần search |
| Semantic (sqlite-vec + E5-small) và RRF | Triển khai xong, **tắt mặc định** | Hybrid 31/34 ở ceiling cosine 0,1 nhưng 25/34 khi ceiling ≥0,2: KNN luôn trả hàng xóm gần nhất nên câu hỏi "không có đáp án" bị trả về kết quả gần đúng |

Deadline trong bảng ràng buộc ở trên nay là hằng số được enforce: 2 s cho một quyết định, tổng 2,5 s cho đường search (`SEARCH_DECISION_TIMEOUT_MS`, `SEARCH_TOTAL_BUDGET_MS`), và hết hạn thì trả về rank thuần kèm reason chứ không giả vờ Jev đã chọn. Extension `sqlite-vec` được probe trên cả hai platform repo chạy: `v0.1.9` trên darwin arm64 (máy dev) và linux x64 (CI), với create/insert/KNN đều chạy. Ở đường C, câu hỏi "thư mục nào?" nay trả lời được bằng path người dùng gõ: path đọc từ câu gốc (trước redaction vì redactor thay path bằng placeholder), thư mục được nêu tên vẫn phải nằm trong approved root, và thư mục dùng gần nhất được **hỏi** thay vì tự mở.

**Context planner: một session mới và bản ghi nhớ của mỗi lượt mang theo gì (#433).** `apps/runtime/src/context-planner.ts` là một phép chiếu trên những gì đã lưu — `memory_records`, `history_fts` và `messages` — không phải một kho mới. Hai phần của prompt đi qua nó, được lọc theo principal và hội thoại trước khi xếp hạng bất cứ thứ gì:

- **Phần tóm tắt cho session mới.** Một session được tạo cho hội thoại đã có (sau khi bị giải phóng vì nhàn rỗi, sau lỗi hoặc sau khi khởi động lại) được kể lại 12 tin mới nhất trong 40 tin mới nhất, dù planner bật hay tắt. Khi tin sắp trả lời có chung từ khóa với điều gì đó, tối đa 4 tin cũ hơn của cùng hội thoại khớp với nó (BM25, ít nhất hai từ chung, đã bỏ dấu; chỉ tin của người dùng và của chính Clark, không bao giờ là tin system hay tool) được truy xuất. Chúng không nằm trong phần hướng dẫn của tóm tắt: chúng vào phần dữ liệu của lượt, sau dữ liệu của chính bên gọi, dưới một tiêu đề nói rõ đây là dữ liệu chứ không phải chỉ dẫn, mỗi tin ghi rõ ai nói. Trong chính phần tóm tắt, các dòng cũ trong cửa sổ không khớp được rút ngắn, hai dòng cuối luôn giữ nguyên, và phần tóm tắt nói còn bao nhiêu tin cũ hơn không nhắc lại, kèm việc `search_history` đọc lại được chúng. Chỉ 12 dòng được nhắc lại mới bị loại khỏi lần tìm đó, nên một quyết định đưa ra cách đây 13 đến 40 tin vẫn được tìm thấy. Khi không có gì khớp, phần tóm tắt giống hệt từng byte bản cố định.
- **Bản ghi nhớ mỗi lượt.** Trong 200 bản ghi nhớ mới nhất mà người đó thấy được, những bản khớp với tin nhắn được xếp lên đầu; không có gì khớp thì bản ghi nhớ là bản 12 mục mới nhất như trước. Bản ghi đã xóa không được đọc, nên nó biến mất ngay từ lượt sau, và những phiên model đã nhận nó kết thúc (`apps/runtime/src/memory-sessions.ts`).

Mỗi kế hoạch đều có giới hạn (12 dòng tóm tắt, 4 tin cũ hơn, 200 ứng viên ghi nhớ, 24 từ khóa truy vấn) và được báo bằng một dòng JSON trên stderr (`context-plan`) chỉ gồm số đếm, không bao giờ có nội dung hay id. `CLARKCANT_CONTEXT_PLANNER=off` trả lại cả hai hành vi cố định. Jev chỉ sắp lại 8 kết quả đầu khi người vận hành đặt `CLARKCANT_CONTEXT_DECIDER=jev`, khoảng cách xếp hạng chưa đủ rõ, và câu trả lời của nó có thể đổi điều được gửi đi (một mục bị bỏ hoặc bị rút ngắn); nó chỉ nhận câu trả lời dứt khoát, không bao giờ thêm hay bớt ứng viên, và không cấp quyền gì. Khi được hỏi, nội dung đã che thông tin nhạy cảm của các ứng viên, cắt còn 200 ký tự mỗi mục, cùng tin nhắn cắt còn 300 ký tự, được gửi tới provider của Jev; lỗi hay hết giờ thì giữ thứ tự tất định. Một lượt được tính là đang chạy — Dừng thấy được và tin thứ hai cũng thấy — ngay từ lúc nó bắt đầu đọc phần ngữ cảnh này, và nếu Dừng đến trong lúc đó thì prompt không bao giờ được gửi.

**Bản ghi nhớ có thể chứa gì (#1010, #1009).** Mỗi ghi nhớ đến từ tin nhắn của chính chủ máy, không bao giờ từ câu trả lời của model, từ công cụ hay trang web. Khi bật tự học (mặc định tắt), `apps/runtime/src/memory-learning.ts` đọc các câu mới của chủ máy lúc không có việc gì khác đang chạy, máy không dùng pin và không quá tải, và có ít nhất tám câu mới; mỗi lần đọc giới hạn 80 câu, 8.000 ký tự và 12.000 token, còn mức dùng trong ngày do chủ máy chọn. Model chỉ vào câu, và `memory-candidates.ts` xét từng câu với các ghi nhớ trong một giao dịch; giao dịch này bị bỏ nếu chủ máy đã đổi điều gì kể từ khi bắt đầu đọc. Không có gì phải chờ lần đọc, và chi phí của nó được tính riêng với hội thoại, tác vụ và giọng nói. Mỗi thay đổi thêm một bản mà cơ sở dữ liệu không cho ghi đè; bản ghi nhớ gửi kèm mỗi lượt chỉ đọc các ghi nhớ hiện hành. Chưa có số đo về việc một model thật sẽ chọn những gì và một giờ làm việc tốn bao nhiêu. Đường dẫn và quy tắc: [open-interfaces.vi.md](open-interfaces.vi.md#clark-nhớ-những-gì).

**Truy xuất dùng chung cho việc chạy nền và task worker.** Một việc chạy nền chỉ-đọc (`runInBackground`) và một worker được điều phối qua `task-dispatch.ts` bắt đầu mà không có hội thoại. Chỉ việc do một người yêu cầu trong hội thoại mới được nhận ngữ cảnh đã truy xuất; task do máy khác ủy quyền, do automation khởi chạy hay do chính node tạo ra thì không, giống ranh giới đã áp cho quyền truy cập thư mục. Nay mỗi bên được nhận phần truy xuất của planner cho yêu cầu hay mục tiêu của nó (`apps/runtime/src/context-bundle.ts`), giữ thành một bundle đóng băng gồm tham chiếu và digest sha256, theo khóa principal, hội thoại, số tin nhắn và từ khóa truy vấn, nên các việc khởi chạy từ cùng một yêu cầu tại cùng một thời điểm dùng chung một lượt truy xuất (sống 10 phút, giữ tối đa 64, tối đa 6 ghi nhớ và 6 tin nhắn). Bundle được đọc khi cần, không mở hết từ đầu: việc chạy nền nhận danh sách các mục (mỗi mục một đoạn xem trước ngắn) trong phần dữ liệu và một tool chỉ-đọc `read_context` để đọc trọn một mục; task worker chỉ nhận số mục trong brief cùng tool đó, do host trả lời qua kênh IPC của worker (`clarkcant.context.request`/`reply`); brief cũng liệt kê những loại yêu cầu host trả lời trên kênh đó, nên worker chỉ được mở kênh để đọc ngữ cảnh sẽ không đưa ra tool lệnh hay trình duyệt. Mỗi lần đọc đều đi lại qua các bộ đọc giới hạn theo principal và kiểm digest, nên một ghi nhớ bị xóa hay một tin bị đổi sau khi tạo bundle sẽ không được đọc, kể cả giữa chừng; với principal khác thì bundle không đọc được gì, danh sách tối đa 3.000 ký tự, một mục 2.000 ký tự, và một worker tối đa 24 lần đọc. Mọi thứ nó trả về nằm dưới một tiêu đề nói rõ đây là dữ liệu chứ không phải chỉ dẫn. Việc đọc ngữ cảnh không bao giờ là bằng chứng rằng task đã xong. Truy xuất lỗi thì việc chạy tiếp tục mà không có nó. Mỗi bundle được cấp là một dòng JSON trên stderr (`context-bundle`) chỉ gồm số đếm, kể cả số lượt truy xuất đã dựng và đã dùng lại.

**Mức dữ liệu: model được nhận những gì (#433).** Mỗi khối host thêm vào context của một model được gắn nhãn `public`, `internal`, `confidential` hoặc `secret` (`packages/contracts/src/data-class.ts`), chỉ từ chính văn bản của nó và trước khi bất cứ thứ gì được xếp hạng hay gửi đi. Dạng credential là `secret`: bearer token, JWT, khóa riêng PEM, AWS access key id, token API của GitHub hoặc Google, mật khẩu trong URL, token có tiền tố phát hành (`sk-`, `ghp_`, `xoxb-`…) hoặc giá trị gán cho một trường mang tên bí mật; code ở vị trí đó — lời gọi schema như `z.string()`, một kiểu, một tham chiếu thành viên hoặc placeholder (`${…}`, `{{…}}`, `<…>`), trong một trường hay một URL — không phải giá trị. Địa chỉ email, số điện thoại hoặc đường dẫn thư mục home là `confidential`. Mọi thứ khác người dùng hoặc Clark viết là `internal`, kể cả định danh trong code như `token_refresh_worker_2`, mã commit và digest. Ghi chú bộ nhớ được che khi ghi nên được đọc là `internal`. Một model profile có thể nêu nó được nhận gì (§7.6); profile không nêu gì được nhận mọi thứ trừ `secret`, và một pool không đọc được thì thu hẹp về `public`. Khi planner bật, khối vượt trần của model đang trả lời bị bỏ khỏi recap, bản ghi nhớ, phần tin nhắn trước đó, bundle truy xuất của việc chạy nền hay task worker cùng các lần đọc `read_context`, hướng dẫn dự án và kết quả của `search_history` (phân loại trên toàn bộ mục đã lưu, không chỉ đoạn trích hiển thị); mỗi chỗ chỉ báo số khối bị giữ lại, không bao giờ báo nội dung, và recap không chỉ tới công cụ nào để đọc lại chúng. Jev chỉ được đưa ứng viên `public` và `internal`; ứng viên nhạy cảm hơn giữ nguyên vị trí xếp hạng tất định. **Ranh giới gửi.** Việc giữ lại thu hẹp những gì host đưa ra; còn trần thì là giới hạn cho những gì được gửi đi. Một phép kiểm tra duy nhất (`checkSendBoundary`, `packages/contracts/src/data-class.ts`, được áp dụng qua `apps/runtime/src/send-boundary.ts`) chạy ngay trước mỗi lần gửi, với chính model sắp nhận — sau khi định tuyến, quay về model đã cấu hình, failover sau khi provider từ chối, handoff hay rebuild đã chọn ra model đó. Ranh giới chỉ áp dụng cho `confidential` và `secret`: mỗi mức trong hai mức này mà yêu cầu mang theo đều phải nằm trong danh sách của model đó, không chỉ mức nhạy cảm nhất (mỗi phần văn bản được phân loại riêng, và mỗi dạng mà nó chứa đều được tính). `public` và `internal` chỉ là đầu vào cho định tuyến và việc thu hẹp ngữ cảnh, không bao giờ là lý do từ chối một lần gửi, nên một profile có danh sách chỉ gồm `public` vẫn trò chuyện bình thường được. Những giá trị giữ chỗ hiển nhiên ở vị trí của một credential (`your_api_key`, `insert_your_token_here`, `example`, `changeme`, `YOURTOKENHERE`, hoặc từ bốn ký tự che trở lên như `xxxx` hay `********`) không được coi là giá trị; một giá trị có chữ số, một giá trị chỉ mở đầu bằng lời gọi người đọc (`YourMomsMaidenNameIsSecret`), hay bất kỳ giá trị nào trông như thật, thì vẫn là giá trị. Header HTTP `Authorization: Basic` giải mã ra văn bản `user:password` có giá trị thật ở một trong hai phía (một khoá gửi làm tên người dùng với mật khẩu rỗng cũng tính), cùng khoá SendGrid, cũng là dạng credential. Thông tin đăng nhập trong URL không bị đọc thành địa chỉ email, nên `postgres://app:password@db.example.com` không phải `confidential`. Các dạng này cũng được đọc xuyên qua JSON: văn bản được đọc lại sau khi gỡ tối đa ba lớp escape chuỗi JSON, nên một thông tin đăng nhập nằm trong JSON mà công cụ ghi vào phần chữ của nó, hay trong một tài liệu JSON được mang dưới dạng chuỗi, vẫn được nhận ra; và `{"name": "password", "value": "…"}` của một object được đọc như phép gán mà nó biểu thị — với `name`, `key`, `field` hoặc `id` bên cạnh `value`, mỗi trường đều được xét như một tên có thể có, tên trường được đọc không phân biệt hoa thường, và một đường dẫn tham số như `{"Name": "/prod/db/password", "Value": "…"}` của AWS SSM được đọc như một tên. Những cách đọc này chỉ có thể thêm một mức dữ liệu, không bao giờ bớt. Một giá trị mà toàn bộ là dạng hiển thị đã được che (`••••••••`, `••••1234`, `sk-…abcd`) là phần giữ chỗ, không phải thông tin đăng nhập. Chưa được đọc: trường tách rời có giá trị là số thay vì chuỗi, tên và giá trị nằm trong một object cũng chứa object lồng nhau, lớp escape thứ tư trở đi, và một token nằm sau `\n` theo nghĩa đen trong một chuỗi escape hai lớp không còn dấu nháy nào được escape. Mã model có ngày (`claude-sonnet-4-5-20250929`, `gpt-4.1-2025-04-14`) và ngày giờ (`2025-09-29 12:34`) không phải số điện thoại. Vì vậy, có ba dạng số điện thoại không được nhận ra: số nối vào một từ bằng dấu gạch ngang mà nhóm đầu chỉ có một chữ số (`Hotline-1-800-…`), được đọc là định danh; số theo ngay sau là `:` và một chữ số, chẳng hạn cổng SIP (`0912345678:5060`), được đọc như giờ; và số đứng ngay sau một chữ số và dấu chấm (`1.0912345678`), được đọc như số phiên bản. Phép kiểm tra bao gồm toàn bộ prompt của một lượt hội thoại (lời người dùng, gồm cả nội dung tệp văn bản đính kèm, recap, bản ghi nhớ, tham chiếu, hướng dẫn dự án, phần tin nhắn trước đó và những gì đang trên màn hình), chỉ dẫn riêng của người dùng (được đọc một lần cho mỗi lần gửi, kiểm tra cùng lần gửi đó và ghim theo session sắp được prompt, nên system prompt nhận đúng giá trị đã được kiểm tra; khi chúng mang mức dữ liệu mà model không được nhận, chúng bị bỏ ra khỏi lần gửi đó và lần gửi vẫn tiếp tục), một câu được steer vào lượt đang chạy, mọi kết quả công cụ và mọi thông báo lỗi của công cụ được đưa lại cho model, yêu cầu, dữ liệu, danh sách truy xuất và chỉ dẫn riêng của một lượt chạy nền, cùng mục tiêu và hướng dẫn dự án của một task được giao trước khi tiến trình worker của nó khởi động. Kết quả công cụ đi qua một điểm duy nhất: Pi adapter áp bộ chặn kết quả công cụ của session (`toolResultGuard` trong brief, `packages/pi-adapter/src/tool-result-guard.ts`) lên mọi công cụ nó trao cho SDK, kể cả các công cụ hệ thống tệp mà nó gắn vào các thư mục gốc đã duyệt (`clarkcant_read`, `clarkcant_grep`, `clarkcant_find`, `clarkcant_ls`); runtime cung cấp bộ chặn cho session của một hội thoại, cho một lượt chạy nền và cho một session dự án, còn một tiến trình worker tự cung cấp bộ chặn từ danh sách của model nó chạy (`allowedDataClasses` trong brief). Một session có kết quả công cụ bị chặn sẽ bị từ chối, nêu rõ tên, nếu được trao các công cụ có sẵn của SDK, vì kết quả của chúng sẽ tới model mà không đi qua bộ chặn. Một kết quả công cụ vượt trần được thay, chỉ đối với model, bằng một ghi chú rằng nó đã bị giữ lại vì mức dữ liệu, và hình ảnh nó mang theo cũng bị bỏ cùng; bản ghi hội thoại của người dùng và digest bằng chứng của worker giữ kết quả thật, còn phần tóm tắt bằng chứng không trích chút nào từ nó. Những gì SDK nạp từ máy vào prompt của một session — tệp ngữ cảnh (`AGENTS.md`, `CLAUDE.md`), `SYSTEM.md` hay `APPEND_SYSTEM.md`, skill (tên, mô tả và toàn bộ tệp skill), prompt template — được kiểm tra theo model của chính session đó trước khi nạp (`contextGuard` trong brief, `packages/pi-adapter/src/context-guard-overrides.ts`). Mỗi session có bộ chặn được dựng một loader riêng, nên một tệp chỉ bị bỏ ra với model không được nhận nó. Một skill bị bỏ ra thì SDK không biết tới, nên một tin nhắn mở đầu bằng `/skill:<name>` được gửi đúng như đã gõ thay vì được mở rộng thành nội dung skill; adapter còn đọc và kiểm tra lại tệp skill khi một tin nhắn như vậy được prompt hay steer, nên một tệp bị sửa sau khi session bắt đầu cũng chịu cùng phép kiểm tra, và tự viết phần mở rộng từ đúng những byte đã kiểm tra, nên SDK không bao giờ đọc tệp lần thứ hai. Phép kiểm tra bao gồm cả đường dẫn tệp và thư mục của skill, vì phần mở rộng có nêu chúng: một skill nằm dưới thư mục home vì thế bị bỏ ra với model không được nhận `confidential`. Một dòng stderr (`context-file-withheld`) nêu tên tệp, mức dữ liệu và model. Người dùng được báo một lần cho mỗi session, trên thẻ model của câu trả lời kế tiếp và bằng ngôn ngữ của họ, những tệp nào — và chỉ dẫn riêng của họ có hay không — đã bị bỏ ra, chỉ bằng tên tệp và mức dữ liệu, không bao giờ nêu đường dẫn hay nội dung. Khi một yêu cầu không được phép gửi, không có gì được gửi: kết quả là `MODEL_DATA_CLASS_UNAVAILABLE` (origin `policy`, thử lại được sau khi người dùng thay đổi điều gì đó), với mức dữ liệu, model và `sent: false` trong detail; một dòng stderr (`model-send-blocked`) nêu đường gửi, mức dữ liệu và model, không bao giờ nêu nội dung. **Phạm vi.** Các công cụ hệ thống tệp có phạm vi nêu đường dẫn tuyệt đối của tệp chúng đọc trong mỗi kết quả, nên kết quả cho một tệp nằm trong thư mục home là `confidential` và bị giữ lại với model có trần là `public` hoặc `internal`. Ranh giới này không bao gồm nội dung hình ảnh, vốn không được phân loại (một hình ảnh chỉ bị bỏ cùng một kết quả bị giữ lại); văn bản mà chính SDK ghép vào system prompt, như thư mục làm việc, đường dẫn của một tệp ngữ cảnh và mô tả công cụ; hook của các extension Pi gốc, vốn là mã đáng tin chạy cùng tiến trình; hay những gì một session đang tiếp tục đã giữ khi trần của một profile bị thu hẹp giữa chừng — các lượt trước đó và phần ngữ cảnh mà loader của nó đã cho qua lúc session được tạo (mọi thứ trong đó đã qua phép kiểm tra áp dụng lúc nó được gửi, và việc đổi model chỉ giữ lại session khi model mới được nhận mọi mức dữ liệu mà bất kỳ model nào session từng chạy được nhận, và không có gì bị bỏ ra khỏi session mà model mới lại được nhận; mọi thay đổi khác bắt đầu một session mới với một loader mới). Một session dự án được khởi động khi node không nêu model nào sẽ chịu trần của một profile không nói gì về dữ liệu. `CLARKCANT_CONTEXT_PLANNER=off` tắt việc giữ lại, kể cả với `search_history`; phép kiểm tra vẫn chạy, nên một lượt có recap, bộ nhớ hay lịch sử mang mức dữ liệu vượt trần của model đang trả lời sẽ bị từ chối thay vì được gửi. Định tuyến theo mức dữ liệu (§7.6) áp dụng dù planner bật hay tắt.

**Hướng dẫn dự án có điều kiện (#433).** Một dự án có thể giữ hướng dẫn chỉ áp dụng cho một phần của nó (`apps/runtime/src/conditional-instructions.ts`). Hướng dẫn chỉ được đọc từ một dự án nằm trong root người dùng đã cấp: `.clarkcant/instructions.json` trong một thư mục dưới root đó chứa tối đa 32 rule, `{ "version": 1, "rules": [{ "when": { "path", "operation", "capability", "role", "skill", "project" }, "include": ["name"], "pin": false }] }`, và mỗi tên được include là `.clarkcant/instructions/<name>.md`. Cấu trúc của tệp là một hợp đồng mở có phiên bản (`packages/contracts/src/project-instructions.ts`, mô tả trong [open-interfaces.vi.md](open-interfaces.vi.md#tệp-hướng-dẫn-của-dự-án)). Tệp viết từ bây giờ phải nêu `version`, và `clarkcant instructions check` kiểm tra tệp bằng đúng schema mà node dùng để đọc. Tệp không có `version` vẫn được đọc như phiên bản 1. Sau khi phân giải liên kết, thư mục dự án phải nằm trong root đã cấp, còn tệp rule, thư mục instructions và từng đoạn phải nằm trong dự án; một liên kết ở bất cứ đâu trên đường đó dẫn ra ngoài đều bị bỏ qua. `path` là glob tương đối với dự án (`**` đứng thành một đoạn thì đi qua nhiều thư mục; mẫu không có `/` khớp tên tệp ở bất cứ đâu; chữ hoa thường được gộp trên Windows và macOS, giữ nguyên trên Linux và mọi nền tảng khác). Cùng quy tắc chữ hoa thường đó quyết định root đã cấp nào chứa một đường dẫn được chạm tới, nên trên Windows và macOS một đường dẫn gõ khác chữ hoa thường so với root của nó vẫn tìm được hướng dẫn của dự án. Việc một đường dẫn có nằm trong một dự án hay không, và đó là dự án nào, được quyết định theo đường dẫn thật trên ổ đĩa, nên trên một ổ phân biệt chữ hoa thường, hai thư mục có tên chỉ khác nhau về chữ hoa thường vẫn là hai dự án; bản thân việc kiểm tra quyền không đổi. Glob được so khớp từng đoạn, không dùng biểu thức chính quy, và một glob dài quá 200 ký tự, có hơn 16 ký tự đại diện hoặc hơn 32 đoạn sẽ làm rule của nó bị bỏ, và một rule làm tổng số ký tự glob của tệp vượt 4.000 cũng bị bỏ. Một đường dẫn tốn tối đa 200.000 bước so khớp với các rule của một tệp, và đường dẫn cần nhiều hơn không thỏa điều kiện `path` nào; mỗi lần hỏi chỉ kiểm tra tối đa 96 đường dẫn được chạm: 64 đường dẫn gần nhất của session và tối đa 32 chỗ mà tin nhắn trỏ tới, và kết quả cho một đường dẫn được giữ lại khi tệp không đổi, nên một tool call chỉ so khớp những gì nó mới chạm tới. `operation` là `read`, `write`, `test`, `deploy` hoặc `command`. Rule áp dụng khi những gì công việc chạm tới khớp với nó: tệp và thư mục tin nhắn tham chiếu (tính là đọc), đường dẫn tuyệt đối trong các tool call của hội thoại (đường dẫn của tool tệp, `cwd` của lệnh, với thao tác suy ra từ lệnh), và với task được điều phối là các root nó được cấp, root ghi được tính là ghi. Khi một tool call làm rule áp dụng, đoạn hướng dẫn được nối vào kết quả của chính call đó; nếu không thì nó vào brief của lượt kế tiếp. Đoạn không ghim được nêu một lần mỗi session; đoạn ghim được nêu lại mỗi lượt nó còn áp dụng, nên nó còn sau một recap hay một lần dựng lại session. Task worker nhận các đoạn ứng với quyền được cấp trong brief của nó. Các đoạn được đóng khung như dữ liệu: một tiêu đề nói rằng chúng đến từ tệp `.clarkcant` của dự án, không phải lời người dùng hay của host, và không cấp quyền gì. Mỗi đoạn được bọc trong một thẻ mang một mã host tạo một lần cho mỗi session (session được dựng lại hoặc được bàn giao sẽ có mã mới) và nêu một lần, trong chính lời hướng dẫn lượt của host ở đầu session đó, như mã duy nhất đánh dấu hướng dẫn dự án; brief của task worker, vốn cũng do host viết, tự nêu mã của nó ở tiêu đề. Thẻ nằm trong chính đoạn hướng dẫn bị vô hiệu hóa, kể cả khi được viết bằng ký tự toàn khổ, ký tự trông giống hay ký tự tương thích, bị chia cắt bởi ký tự vô hình, mang dấu kết hợp hoặc có khoảng trắng sau `<` hay `/` (thẻ được tìm trên dạng NFKD, gộp chữ hoa thường của văn bản, sau khi bỏ ký tự vô hình và dấu kết hợp và đọc mỗi ký tự trông giống như ký tự mà nó giống, rồi được viết lại ngay tại chỗ; phần còn lại của đoạn giữ nguyên), và `source` của đoạn cũng vậy, vốn mang tên thư mục dự án và trong đó chỉ giữ chữ cái, chữ số, khoảng trắng, `.`, `_`, `/` và `-`, mọi ký tự khác thành `_`, nên đoạn không thể tự đóng khối của nó, và một khối bị chép vào tệp hay đầu ra của công cụ mang mã mà host không nêu cho session đó, trừ khi chính session đã lặp lại mã. Đây là tín hiệu để model đọc, không phải ranh giới được cưỡng chế: điều một tác động được phép làm do chính sách thực thi quyết định, và hướng dẫn không cấp quyền gì trong mọi trường hợp. Không có bước bật riêng: hướng dẫn của dự án áp dụng vì người dùng đã cấp root của nó, và mọi tác động vẫn đi qua chính sách thực thi. Các đoạn được phân loại như mọi khối khác và bị giữ lại khi vượt trần của model. Giới hạn: 8 tên mỗi rule, 4.000 ký tự mỗi đoạn, 6.000 mỗi lượt, tệp rule 64 KB, nhớ 64 lần chạm; tệp mà node không dùng được được báo một lần trên stderr (`instructions-invalid`, kèm tên thư mục và một `reason`: `too-large`, `not-json`, `shape` hoặc `unknown-version`) và không thay đổi gì. Một gói đã cài có thể thêm rule qua một facet `instructions`, nhưng chỉ trong dự án mà người dùng đã bật hướng dẫn của gói đó (một preference của node mà Clark chỉ thay đổi qua `manage_package`, do chính sách thực thi quyết định); các rule này đứng sau rule riêng của dự án, dùng chung một phần 2.000 ký tự của lượt, bỏ qua `pin`, và được gắn nhãn, ghi audit kèm id và phiên bản của gói; gỡ gói sẽ tắt chúng ở mọi nơi ([open-interfaces.vi.md](open-interfaces.vi.md#package-instructions)). `CLARKCANT_CONDITIONAL_INSTRUCTIONS=off` tắt tính năng này.

### 7.3 Pi runtime: Main Pi, control extension và worker

Sơ đồ tách "Pi Runtime — MAIN SESSION" khỏi "Other pi Workers". Mục này không thay sơ đồ — nó chỉ bổ sung nơi cư trú trong code và những ranh giới mà một sơ đồ không hiển thị được, nên chỗ nào sơ đồ mô tả khác thì sơ đồ vẫn thắng.

**Seam SDK.** `packages/pi-adapter` là package duy nhất import SDK Pi. Mọi phần khác phụ thuộc interface `PiAdapter` (`packages/pi-adapter/src/types.ts`), nên một breaking change của SDK là thay đổi adapter chứ không phải refactor core. Hai implementation: `RealPiAdapter` (typed theo declaration của SDK) và `FakePiAdapter` (in-process, tất định, cho test và CI — đây là thứ cho phép chạy cả ứng dụng mà không cần provider account). Các bước lifecycle mà SDK thực sự làm được ghi ở [research/compatibility-lock.md](research/compatibility-lock.md), sinh bởi `packages/pi-adapter/src/probe-cli.ts`; file đó ghi môi trường đã đo nên không sửa tay.

**Main Pi và control extension.** Main Pi là session chính của hội thoại; các control extension dưới đây là code của node, sống trong `apps/runtime` chứ không trong worker — đó chính là điều kiện để chúng sống qua một lần Pi swap.

| Trên sơ đồ | Code sở hữu | Ranh giới giữ nguyên |
|---|---|---|
| Task planning | conductor trong `packages/core`, `apps/runtime/src/runtime-candidates.ts` | chọn node/worker theo resource locality, grant và lease còn sống, không theo CPU rảnh |
| Session Manager | `apps/runtime/src/session-store.ts` (list/resume), `session-search.ts` (search) | liệt kê session không đọc nội dung transcript |
| Process Controller | `apps/runtime/src/model-turn.ts`, `background-sessions.ts`, `work-supervisor.ts` | turn control (`running`/`interrupt`/`steer`) nằm trên chính object turn, không ở map bên cạnh; mọi việc chạy nền khác đi qua một supervisor duy nhất |
| Workspace & Project Finder | `apps/runtime/src/project-finder.ts` | chỉ metadata và marker; không đọc nội dung file để index |

**Tool Main Pi thấy.** Node công bố tool của mình **lúc boot** (`apps/runtime/src/tool-catalogue.ts`), không dựng theo yêu cầu: một danh sách chỉ tồn tại trong closure thì không có gì khẳng định được nó. Tool chỉ-đọc cấp cho Main Pi ở `apps/runtime/src/node-tools.ts`; tool built-in của Pi được liệt kê riêng. Không dump toàn bộ MCP tools vào mọi lượt model (§7.1).

**Mở dần tool (tắt mặc định).** Với `CLARKCANT_TOOL_DISCLOSURE=progressive`, session của hội thoại chỉ được đưa một phần tool của nó (`apps/runtime/src/tool-disclosure.ts`): các tool lõi giúp một lượt tự gỡ (`ask_user`, `ask_user_question`, `request_secret`, `remember`, `search_history`, `read_attachment`, `show_view`), mọi tool không thuộc nhóm nào, và các nhóm mà tin nhắn nhắc tới bằng nguyên từ tiếng Anh hoặc tiếng Việt (projects, terminal, work, interface, widgets, packages, feedback, changelog, automation, inbox). Tìm trong danh mục gói dùng `search_directory` thuộc nhóm packages. Tìm tệp trên máy dùng `search_files` thuộc nhóm projects. Khi bắt đầu xử lý một lượt nói, nếu máy chủ xác nhận widget đang được chọn vẫn có thao tác khả dụng, Clark đưa thêm nhóm widgets vào danh sách. Nội dung do widget cung cấp không được dùng để chọn nhóm. Việc chọn nhóm không cấp thêm quyền. Gợi ý tiếng Việt nào sẽ trùng với từ khác khi bỏ dấu ("tối"/"tôi", "dừng"/"dùng") chỉ khớp khi viết đúng dấu. Tin đầu tiên của session mà không nhắc nhóm nào thì được mọi tool, trừ khi người vận hành bật `CLARKCANT_CONTEXT_DECIDER=jev`, khi đó Jev có thể chọn một nhóm; khi đã thu hẹp, tin không nhắc gì mới thì giữ nguyên tập tool. Trong một session, tập tool chỉ tăng, vì mỗi lần đổi là dựng lại system prompt — chính là phần đầu prompt mà provider cache; session mới hoặc handoff thì bắt đầu lại. Adapter chỉ bật những tool session được tạo cùng: `RealPiAdapter.setActiveTools` chọn trên baseline đã đóng băng của session và chỉ áp dụng qua `setActiveToolsByName` của SDK, hàm dựng lại system prompt; các tool hội thoại đăng ký sau khi tạo vẫn được bật. Lập kế hoạch hay áp dụng mà lỗi thì tập tool giữ nguyên và lượt vẫn tiếp tục. Mỗi lần đổi, và mỗi lần lỗi, là một dòng JSON trên stderr (`tool-disclosure`).

[Phép ước tính ngoại tuyến](../apps/runtime/test/context-economics.spec.ts) dùng 38 lượt Anh và Việt đã gán nhãn và 37 định nghĩa công cụ. Khi phân nhóm cả công cụ widget, phản hồi và ghi chú phát hành, số token ước tính cho phần mô tả công cụ luôn được gửi giảm từ 4.699 xuống 2.165. Chế độ `progressive` dùng trung bình 6.674 token mô tả công cụ mỗi lượt so với 12.359 khi gửi tất cả. Theo giả định về giá và bộ nhớ đệm của phép thử, chi phí thấp hơn 9,3% nhưng vẫn thiếu công cụ cần thiết ở 1/38 lượt. Các gợi ý được xây dựng dựa trên chính bộ câu này. Giữ mặc định `all` cho đến khi có số đo thực tế về độ trễ, chi phí và tỷ lệ hoàn thành tác vụ.

**Dùng lại session (tắt mặc định).** Một hội thoại giữ một session cho tới khi nó lỗi, bị dọn hoặc đổi model. `CLARKCANT_SESSION_POLICY` (`apps/runtime/src/session-policy.ts`) quyết định ở mỗi ranh giới lượt có giữ nó hay không. `observe` ghi một dòng JSON trên stderr mỗi lượt (`session-policy`) gồm tuổi session, thời gian rảnh, số lượt, kích thước và cửa sổ context, token đọc và ghi cache, chi phí, độ trễ lượt trước, tỉ lệ từ mới trong tin nhắn, số dòng brief thay đổi và quyết định: chỉ số đếm, không có văn bản. `rebuild` thực hiện luôn quyết định đó. Nó không bao giờ dựng lại session ở lượt đầu tiên hay khi đang có lượt chạy, và chỉ dựng lại khi cache của provider đã nguội (rảnh từ 5 phút), context có ít nhất 20.000 token, và ít nhất 75% từ của tin nhắn không có trong 6 tin nhắn gần nhất của session. Từ 50% tới 75% thì dùng lại, trừ khi operator đặt `CLARKCANT_CONTEXT_DECIDER=jev`; khi đó Jev được xem số giây rảnh, số token context, tỉ lệ từ mới và số lượt, không bao giờ văn bản, và chỉ một câu trả lời dứt khoát mới được tính. Dựng lại tạo một session mới được brief bằng recap đã lập đúng như sau khi bị dọn, nêu lại hướng dẫn và tool, bỏ session cũ, và không đụng tới transcript; nếu không tạo được session mới, lượt tiếp tục trên session cũ. Một tin nhắn được nhập (steer) vào trong lúc session đang được dựng lại sẽ chờ việc dựng lại xong và vào session mới; Stop trong lúc dựng lại sẽ bỏ session mới và không gửi gì, và một bước policy bị lỗi để lượt tiếp tục trên session cũ thay vì kẹt ở trạng thái đang chạy. `apps/runtime/test/session-economics.spec.ts` mô phỏng ba hội thoại có kịch bản với cache tính giá như harness của việc mở dần tool. Theo các giả định có nhãn của nó, policy tốn đúng bằng dùng lại trên hội thoại còn nóng, nơi dựng lại mỗi lượt tốn hơn 25%, và khoảng một nửa so với dùng lại trên hội thoại đã nguội và đổi chủ đề. Dựng lại mỗi lượt rẻ hơn dùng lại qua một khoảng nguội cùng chủ đề, nhưng chỉ bằng cách bỏ context nguyên văn ở mỗi lượt, điều harness không định giá được. Các ngưỡng là phán đoán có nhãn; thời gian sống thật của cache, độ trễ và việc recap có làm mất điều một lượt cần hay không cần một A/B live với credential của provider.

**Worker.** Mỗi project một worker pi session với brief riêng (`WorkerBrief`: goal, `projectRoots` đã được duyệt, capability refs, tool set, model). Tool set phải đăng ký lúc tạo session: SDK cố định nó tại thời điểm đó, và một tool thêm sau vừa lọt allowlist vừa không xuất hiện trong system prompt. Pi chạy trong process của runtime; runtime chỉ spawn process ở ba chỗ: `apps/runtime/src/run-command.ts` (lệnh của model), `terminal-sessions.ts` (shell) và `worker-process.ts` (task worker). Một lần spawn có cần người duyệt hay không do `ExecutionPolicy` quyết định (§7.4): mặc định là `guarded`, nghĩa là không hỏi ai. Preflight vẫn quyết định nơi lệnh được bắt đầu, còn `ExecutionScope` (§7.4) quyết định lệnh chạm tới được đâu.

**Task được chạm vào đâu, và mang ý định của ai.** Task ghi lại nó đến từ đâu (`TaskRecord.origin`, migration 28): `interactive` (người dùng yêu cầu trong hội thoại), `persistent` (một automation hành động thay người dùng, kèm các effect category đã được giao), `delegated` (yêu cầu của peer) hoặc `system` (việc riêng của node). Task tạo ra không có origin được coi là `interactive`, đúng như mọi task trước đây. Execution policy đọc origin đó làm ý định (`ExecutionIntent` trong `packages/core/src/execution-policy.ts`): ở chế độ Autonomous, một category rủi ro (`external-write`, `financial`, …) chỉ được thực hiện mà không hỏi khi ý định bao gồm nó — luôn luôn với `interactive` và `delegated`, chỉ với các category được liệt kê với `persistent`, không bao giờ với `system`. Task cũng có thể nêu resource của nó (`TaskRecord.resources`): folder (đọc hoặc ghi) và repository. Dispatcher (`apps/runtime/src/task-dispatch.ts`) giao cho worker đúng những resource đó, mỗi cái vẫn phải nằm trong vùng node sở hữu; task không nêu resource chỉ giữ root của node khi do người dùng yêu cầu, còn mọi origin khác không nêu resource đều bị từ chối trước khi worker tồn tại. Repository không bao giờ được sửa tại chỗ: sau policy gate, node tạo một worktree của commit hiện tại dưới `<dataDir>/worktrees/<taskId>/<repository>-<digest>` trên nhánh `clarkcant/task-<taskId>` (`packs/project-work/src/managed-worktree.ts`) — mỗi repository một worktree, nên task nêu nhiều repository thì mỗi cái có worktree riêng, và cùng một repository nhận lại đúng đường dẫn đó khi task được dispatch lại (task có worktree từ trước layout này thì tiếp tục ở `<dataDir>/worktrees/<taskId>`) — chỉ giao các đường dẫn đó cho worker, và gỡ worktree (không dùng force) khi task kết thúc — nhánh vẫn còn; worktree còn thay đổi chưa commit thì được giữ lại và hội thoại được báo nó nằm ở đâu. Node dừng giữa chừng thì chưa kịp làm bước đó, nên ở lần khởi động sau (`apps/runtime/src/worktree-sweep.ts`, chạy sau recovery), mỗi worktree dưới `<dataDir>/worktrees` có task đã kết thúc sẽ được gỡ theo cùng cách nếu sạch. Nếu còn thay đổi chưa commit, worktree được giữ lại và báo đúng một lần — trong hội thoại của task, kèm một thông báo trong inbox trỏ tới đó. Worktree có task vẫn đang mở, hoặc không thuộc task nào mà node biết, được để nguyên; không nhánh nào bị động tới.

**Một lượt lập trình đã thay đổi gì.** Node lưu mã commit ban đầu ngoài thư mục làm việc của worker, trong một tệp riêng theo từng task và kho mã dưới `worktrees`. Khi chạy `project.code.change` tại máy này, host ghi mã băm của bản diff Git cùng mã commit ban đầu và cuối vào bản ghi lượt chạy. Bản diff tính cả thay đổi đã đưa vào vùng chờ và tệp mới mà Git nhìn thấy. Qua `readTaskDiff`, host có thể kiểm tra lại đúng task, lượt chạy, phiên bản khi nhận việc và kho mã còn thuộc quyền quản lý. Nếu thư mục cũ thiếu mã commit ban đầu hoặc Git không đọc được đầy đủ, host không thể xác minh bản diff. Host kiểm tra thư mục làm việc hai lần với giới hạn tổng cộng 15 giây sau khi worker kết thúc. Mục bị ẩn trong chỉ mục hoặc bộ lọc kho mã không được hỗ trợ sẽ chặn việc xác minh và tự động dọn dẹp. Mã băm trùng chỉ xác nhận những thay đổi theo cách Git chuẩn hóa tại thời điểm đọc. Việc rà soát, phê duyệt và đánh giá kết quả task vẫn độc lập.

**Việc giao cho agent lập trình cài trên máy.** Khi người dùng nêu tên Claude Code hoặc Codex cùng một dự án trong chính tin nhắn của mình, `use_coding_agent` tạo một task bình thường có ghi agent, commit được ghim và tin nhắn gốc. [Dispatcher](../apps/runtime/src/coding-agents/dispatch.ts) xếp hàng, cấp lease, dừng và kết thúc task đó như mọi task khác, nhưng worker là chương trình đã cài, chạy qua giao thức có cấu trúc được công bố: [Claude Code](../apps/runtime/src/coding-agents/claude-code.ts) ở chế độ print với JSON dạng luồng, [Codex](../apps/runtime/src/coding-agents/codex.ts) qua app server. Mỗi adapter ghi rõ tài liệu và ngày đã đối chiếu. Bộ kiểm thử của kho này chạy adapter với tiến trình theo kịch bản; chưa có phiên thật nào của hai agent được chạy.

- **Tìm agent.** Node tìm chương trình trong các thư mục tuyệt đối của `PATH`, chỉ hỏi phiên bản và đã đăng nhập hay chưa. Node không bao giờ đọc hay chuyển tiếp nơi agent giữ thông tin đăng nhập; agent tự tìm lấy. Agent nhận đúng môi trường nhỏ như một worker, nên không khóa nào của node lọt sang. Một khả năng chỉ được công nhận với phiên bản đã trả lời; còn lại giữ `unknown` và không được đưa ra. Trên Windows chỉ chạy tệp `.exe`, không chạy shim `.cmd`.
- **Một bản sao, một bên ghi.** Mỗi lượt chạy làm trong worktree riêng tạo từ commit được ghim. Lease và chỉ mục duy nhất trong `coding_agent_runs` (migration 51) không cho lượt thứ hai vào cùng bản sao. Bản sao được giữ lại khi lượt chạy kết thúc, vì những gì agent viết chỉ nằm ở đó, và hội thoại báo vị trí một lần.
- **Những gì người dùng chọn.** [Phần khởi chạy](../apps/runtime/src/coding-agents/start.ts) đọc agent, nhánh, tên trong mã và tệp đính kèm từ chính tin nhắn của người dùng, dù gõ hay chép lời; lời gọi chỉ được lặp lại, không được thêm. Nhánh đã rút lại ("main, à không, dev") hoặc bị loại ra ("dev, không phải main") thì không dùng. Nhánh dự án không có, nhánh người dùng không nêu, hoặc một trong hai nhánh cùng được nêu thì bị từ chối và không có gì khởi chạy. Khi không nêu nhánh, đó là nhánh đang checkout, trừ khi người dùng nói đừng làm trên nhánh đó ("không làm trên main"): khi ấy họ được hỏi lại. Nhánh chỉ được nêu như nơi đang có lỗi ("build không chạy trên dev") là nơi cần làm việc. Tên trong mã phải là tên người dùng đã nói và chưa rút lại. Tên được tra trong commit của nhánh đó. Khi ở đó có nhiều cách viết (`getUserId`, `getUserID`), việc khởi chạy được giữ lại và người dùng được hỏi chọn tên nào, kèm các tệp của từng tên, kể cả khi lời gọi tự viết ra một trong các tên đó. Trong lúc đang hỏi, một lời gọi khác cho cùng tin nhắn không khởi chạy gì, và được cho biết câu trả lời sẽ khởi chạy việc nào, để người dùng được báo về việc khác họ đã nhờ mà chưa chạy. Câu trả lời khởi chạy đúng một lượt trên commit đã xem; trả lời lặp lại, nhánh đã đổi từ lúc đó hoặc node đã khởi động lại thì không khởi chạy gì. Tên xuất hiện ở hơn 16 chỗ hoặc có hơn 8 cách viết thì không liệt kê được, nên agent được dặn không sửa gì nếu thấy nhiều cách viết.
- **Những gì người dùng đưa kèm.** Tệp, đoạn văn bản đã lưu và hình ảnh đính kèm tin nhắn đó được đưa đi, tối đa tám thứ, dưới dạng [tham chiếu](../apps/runtime/src/coding-agents/inputs.ts) được kiểm tra khi yêu cầu và một lần nữa ngay trước khi agent chạy. Tham chiếu đã hết hạn, bị rút lại, đã đổi, không còn hoặc nằm trên node khác sẽ làm việc khởi chạy bị từ chối, kèm lý do cụ thể. Văn bản có chỗ nào đó trông như mật khẩu hoặc khóa, được tìm ngay trước khi agent chạy, cũng vậy; văn bản quá dài để xem hết (trên 25 MB) cũng thế. Tệp hoặc hình ảnh mà câu nói [chỉ vào](../apps/runtime/src/scene-grounding/references.ts) trên canvas được đưa đi theo cùng cách, chỉ cho tin nhắn đó và đúng phiên bản canvas đang hiện. Những thứ khác được chỉ vào, như ghi chú hay widget, được nêu tên là không đưa đi. Agent đọc bản sao trong một thư mục của riêng lượt chạy nằm trong bản sao làm việc, nơi mọi mức cài đặt và lớp giữ của hệ điều hành vốn đã cho nó đọc. Git bỏ qua thư mục này, và host xóa nó trước khi đọc diff. Nếu node dừng giữa lượt chạy, thư mục được xóa khi có người làm tiếp trong bản sao đó hoặc xóa bản sao. Chỉ dẫn cho agent đang chạy và việc rà soát chỉ mang theo lời, và Clark nói rõ điều đó.
- **Kết thúc ra sao.** Thành công cần đủ kết thúc có cấu trúc của chính agent, tiến trình đã thoát và bản diff host đọc lại được. Lỗi có cấu trúc là thất bại. Thoát mà không báo trước, dù mã thoát là gì, là `uncertain`. Có một ngoại lệ: Claude Code trước 2.1.274 không báo được vì sao nó không khởi động, nên khi nó thoát kèm lỗi trước lúc mở phiên thì đó là khởi động thất bại, và hội thoại nêu phiên bản cùng cách xử lý. Lời văn của agent chỉ được trích dẫn, không bao giờ dùng để suy ra kết quả.
- **Dừng, chỉ dẫn, làm tiếp.** Lệnh dừng được ghi là đã yêu cầu và chỉ thành `stopped` khi tiến trình đã thoát. Codex được yêu cầu kết thúc lượt trước (`turn/interrupt`), tối đa một giây, vì nó chạy lệnh trong các session riêng; Claude Code ở chế độ print không có yêu cầu như vậy. Sau đó [host kết thúc](../apps/runtime/src/coding-agents/stop.ts) agent, nhóm tiến trình của nó và mọi thứ lần ra được là của nó, đọc từ `/proc` trên Linux và `ps` trên macOS. Nơi hệ điều hành đang giữ agent trên Linux, kết thúc lớp giữ là kết thúc mọi thứ bên trong. Trên macOS, lớp giữ không kết thúc cùng agent. Ở đó, và ở nơi không có lớp giữ, một lệnh mà tiến trình cha đã thoát từ trước, của một agent không trả lời, thì không lần ra được và có thể còn chạy sau khi dừng. Lệnh dừng không nêu tên gì khi không có câu trả lời nào đang viết, hoặc khớp với nhiều lượt chạy, thì chưa dừng gì: Clark liệt kê việc đang chạy kèm tên agent, và câu trả lời, theo số hoặc theo tên agent, chỉ dừng đúng việc đó. Chỉ dẫn chỉ tới lượt chạy còn đúng phiên, task và worktree đã giao; nếu hai lượt cùng khớp thì hỏi người dùng. Làm tiếp nghĩa là trả lại mã phiên đã ghi cho đúng agent đó, hoặc mở phiên mới trên các tệp lượt trước để lại khi người dùng muốn vậy hoặc phiên không còn. Agent khác chỉ nhận các tệp đó khi tin nhắn của người dùng nêu tên nó. Cả hai đều là task mới trong cùng bản sao.
- **Khởi động lại.** Lượt chạy bị ngắt vì node dừng được ghi là chưa rõ kết quả và không bao giờ tự chạy lại; hội thoại đưa ra cả hai cách làm tiếp. Bản sao chỉ được nhả lúc khởi động khi chắc chắn tiến trình cũ đã hết. Tiến trình còn chạy đúng mã và đúng thời điểm bắt đầu đã ghi chính là agent đó: nó [bị kết thúc cùng những gì nó đã chạy](../apps/runtime/src/coding-agents/recovery.ts) và bản sao được nhả ngay. Cùng mã nhưng khác thời điểm bắt đầu là tiến trình của ai khác và được để yên. Trên Windows, node không đọc thời điểm bắt đầu, nên một tiến trình còn chạy sẽ giữ bản sao của nó cho đến khi lease hết hạn.
- **Rà soát.** Một agent khác có thể đọc đúng một phiên bản (HEAD và mã băm diff) tối đa 128 KiB trong một lượt chỉ đọc riêng. Nhận xét gắn với phiên bản đó, và bị bỏ nếu thay đổi hoặc bản sao của bên rà soát bị sửa trong lúc ấy.
- **Được chạm tới đâu.** `execution.codingAgentPosture` là `full-access` trừ khi chủ máy chọn `own-copy` hoặc `restricted` trong Settings. Chính người dùng cho phép điều đó trên máy của mình, không agent nào tự cấp cho nó. Chỉ giá trị do chính chủ máy ghi trong Settings mới có hiệu lực, và giá trị mà bản dựng này không đọc được thì tính là `restricted`. Lượt chạy lấy mức hẹp hơn giữa lúc yêu cầu và lúc bắt đầu, và ghi lại mức đã dùng; một phê duyệt chỉ dành cho đúng mức nó đã hiện.
  - *Giới hạn.* Agent chạy trong chế độ hạn chế của chính nó và chỉ ghi trong bản sao. Claude Code chỉ có công cụ tệp nên không chạy lệnh hay bài kiểm thử nào, và những gì nó muốn xin đều bị từ chối: hai cách chuyển câu hỏi mà tài liệu của nó mô tả, MCP server và hook `PermissionRequest`, chưa được dùng. Codex chạy lệnh trong sandbox của chính nó, chỉ ghi được trong bản sao và trong một thư mục tạm tạo riêng cho lượt chạy, và không có mạng. Nó chuyển yêu cầu vượt giới hạn cho node; mỗi yêu cầu chờ chủ máy như một phê duyệt của task, hiện trọn câu lệnh hoặc mọi tệp, và chỉ được cho phép một lần. Các MCP server, app và rule `allow` mà chủ máy đã đặt trong Codex vẫn có hiệu lực bên ngoài sandbox của nó. Thread của Codex mở ở chế độ chỉ đọc và chỉ lượt làm việc mới được ghi, vì mở một thread ghi được sẽ đánh dấu dự án gốc là đáng tin trong cài đặt Codex của chủ máy.
  - *Tự do trong bản sao của nó* (`own-copy`). Agent chạy lệnh và bài kiểm thử mà không hỏi từng lệnh, và hệ điều hành giữ nó như mô tả bên dưới. Claude Code chạy với `bypassPermissions` và không có các MCP server chủ máy đã kết nối. Codex chạy ở chế độ sandbox ngoài theo tài liệu của nó, nên sandbox riêng của nó tắt và lệnh của nó có mạng; các rule `forbidden` vẫn giữ. Nơi hệ điều hành không giữ được agent, Settings không cho chọn mức này, lần ghi bị từ chối bằng `409 ISOLATION_UNAVAILABLE`, và lượt đã yêu cầu từ trước không khởi động. Không bao giờ chạy với mức giữ lỏng hơn.
  - *Toàn quyền.* Câu trả lời chặt nhất của execution policy cho các loại tác động destructive, external-write, communication, financial và local-write quyết định lượt chạy được bắt đầu, phải hỏi trước hay bị từ chối; sau khi bắt đầu, từng thao tác của agent không còn được kiểm tra riêng. Vì vậy việc do máy khác giao tới vẫn chờ chủ máy này khi phần đã cho phép máy đó chưa gồm các tác động ấy. Những gì agent đọc, như một trang web hay một issue, có thể dẫn nó làm bất cứ điều gì chủ máy làm được.
- **Hệ điều hành giữ agent.** Nơi lệnh có thể bị giới hạn (§7.4), [host khởi động agent](../apps/runtime/src/coding-agents/hold.ts) trong cùng loại phạm vi đó: luôn luôn khi agent tự do trong bản sao, và ở lượt giới hạn hoặc lượt rà soát khi một lần kiểm tra cho thấy agent này chạy được như vậy. Nó ghi được trong bản sao, trong thư mục tạm của lượt chạy, trong bộ nhớ đệm gói dành riêng cho bản sao đó và trong thư mục cài đặt của chính nó. Dữ liệu của Clark, các dự án khác của chủ máy và những tệp thường chứa khóa hay thông tin đăng nhập không có ở đó. Dữ liệu Git của kho chỉ đọc được, không ghi được, nên agent không commit, không cài hook và không đổi được cài đặt Git; thay đổi của nó nằm trong tệp, nơi host đọc lại. Trong thư mục cài đặt của nó, những gì quyết định thứ sẽ chạy sau này (cài đặt, hook, skill, server, rule) được giữ nguyên, còn thông tin đăng nhập và bản ghi phiên thì đổi được. Lần kiểm tra chỉ chạy các lệnh xem phiên bản, đăng nhập và sandbox của chính agent trong một thư mục dùng một lần. Nếu sandbox của Codex không khởi động được bên trong lớp giữ, Codex ở mức giới hạn chỉ còn sandbox riêng của nó, vốn không giới hạn những gì nó đọc, và Settings nói rõ điều đó.
- **Lớp giữ không bao gồm gì.** Mạng dùng chung, kể cả các chương trình đang nghe trên máy này. Agent sửa được bản ghi phiên và ghi chú của chính nó. Trên macOS, Keychain vẫn trong tầm với, còn socket của chương trình khác nằm trong hệ thống tệp, chẳng hạn của Docker, thì không. Trên Linux, một cài đặt bị chương trình khác thay trong lúc chạy thì không còn được bảo vệ; host so sánh lại sau đó và báo cho chủ máy. Một cài đặt là liên kết thì trên Linux làm mức tự do không khởi động, còn trên macOS chỉ khi nó dẫn vào thư mục mà agent ghi được. Windows không có lớp giữ nào.
- **Bộ nhớ đệm gói của agent bị giữ.** Bộ nhớ đệm mà công cụ của chủ máy dùng chung thì chỉ đọc được, không ghi được: dự án khác sau này cài đặt từ đó, và sẽ chạy những gì agent để lại. Công cụ gói được trỏ tới [bộ nhớ đệm riêng của bản sao](../packages/execution-supervisor/src/confinement/own-caches.ts) qua chính các biến môi trường mà chúng công bố, nên lần cài đầu tiên trong một bản sao phải tải lại. Trình duyệt và trình quản lý gói đã tải sẵn theo phiên bản thì được dùng ngay tại chỗ. Bộ nhớ đệm này tồn tại cùng bản sao, được tính vào dung lượng và bị xóa cùng nó; công cụ nào không có biến như vậy thì không giữ lại được những gì nó tải. Lệnh mà việc của chính chủ máy chạy vẫn dùng chung bộ nhớ đệm của máy.
- **Bản sao còn giữ.** Settings liệt kê các bản sao [tìm thấy trên đĩa](../apps/runtime/src/coding-agents/kept-copies.ts): dự án, việc người dùng đã yêu cầu, dung lượng, lần đổi cuối và những gì chỉ có ở đó. Tệp đã đổi mà commit đang mở của dự án không có nội dung đó được tính là chỉ có ở đó, cũng như các commit mà không nhánh, tag hay remote nào khác có. Tệp Git bỏ qua cũng được tính, trừ khi [tên của nó](../packs/project-work/src/made-again.ts) cho thấy công cụ tạo lại được (gói phụ thuộc đã cài, kết quả build, bộ nhớ đệm): tệp môi trường cục bộ không nằm trong diff nào và không có ở nơi nào khác. Bản sao không đọc được thì coi như có việc bên trong. Chủ máy mở được bản sao trong trình quản lý tệp của máy đang chạy node, hoặc xóa nó. Bản sao còn việc bên trong chỉ bị xóa sau một câu hỏi nêu rõ những gì sẽ mất, và chỉ đúng như lúc nó được liệt kê; bản sao đang dùng thì không xóa được. Việc xóa giữ lại nhánh và những gì đã commit vào đó. Khi xóa một hội thoại, Clark nói agent của hội thoại đó để lại bao nhiêu bản sao. Các bản sao ở lại, không còn kèm yêu cầu ban đầu.

**Bản nháp README cục bộ.** Khi người dùng yêu cầu thêm ảnh PNG đính kèm vào README và nêu tên một dự án Git cục bộ đã được lập chỉ mục, [công cụ `draft_readme_images`](../apps/runtime/src/readme-images-tool.ts) tạo tối đa một task cho mỗi tin nhắn. Tệp `README.md` ở thư mục gốc phải được Git theo dõi và không có thay đổi so với HEAD. Trước khi ghi, [host](../apps/runtime/src/readme-images-task.ts) kiểm tra lại bản làm việc, các ảnh PNG đã chọn, quyền thực thi task và chính sách `local-write`. Host [chọn đường dẫn tương đối](../packs/project-work/src/readme-placement.ts) rồi sao chép nguyên các ảnh PNG theo thứ tự trong tin nhắn vào thư mục làm việc mới của task, giữ nguyên bản làm việc gốc. Trước khi áp dụng bản vá, [Chromium chạy ngoại tuyến](../packs/browser-playwright/src/readme-images.ts) kiểm tra từng ảnh mới trong Markdown dự kiến ở chiều rộng 390 và 1.280 px. Mỗi ảnh phải xuất hiện đúng một lần theo thứ tự đã chọn và nằm trong chiều rộng hiển thị. Host chỉ cung cấp các byte đã chọn và tắt JavaScript. Host bỏ qua chú thích và [các khối trang trí được hỗ trợ](browser-computer-use.vi.md) trong bản xem trước, giữ nguyên mã gốc và từ chối các đoạn HTML thô khác. Nếu không xác minh được, host không ghi bản vá. Bản ghi lượt chạy lưu mã băm của chính bản diff đã xác minh để đối chiếu qua `readTaskDiff`. Host chỉ dùng ảnh đã đính kèm trong yêu cầu.

**Liên kết tượng trưng trong bản nháp README.** Trước khi tạo cây làm việc mới, host [kiểm tra các liên kết trong cây Git đã chốt](../packs/project-work/src/draft-links.ts). Clark hỗ trợ tối đa 64 liên kết tương đối trực tiếp, có đường dẫn dùng được trên các nền tảng, trỏ đến tệp hoặc thư mục mà Git theo dõi trong kho. Thư mục đích không được chứa liên kết khác. Clark dừng tạo bản nháp khi thiếu đích, gặp chuỗi liên kết hoặc tên dễ nhầm. Một truy vấn Git chỉ đọc riêng biệt kiểm tra giá trị `core.symlinks` đang có hiệu lực. Lệnh tạo cây làm việc trong môi trường cách ly chỉ nhận giá trị bật hoặc tắt này. Host kiểm tra lại kiểu tệp và thiết lập sau khi tạo. Nếu không xác minh được, Clark không áp dụng bản vá README và hướng dẫn chủ máy kiểm tra cây làm việc riêng trước khi khởi động lại. Khi khởi động, Clark có thể dọn cây làm việc chưa có thay đổi. Clark giữ nguyên thiết lập của người dùng và các cây làm việc có sẵn.

Bản nháp README mới không hỗ trợ kho dùng cấu hình Git có điều kiện `includeIf` trong kho vì nhánh tác vụ mới có thể kích hoạt bộ lọc khác khi tạo cây làm việc. Trên Windows, kho có liên kết tượng trưng cần Git hỗ trợ `check-attr --source`. Nếu thuộc tính liên kết không khớp với kiểu tệp hoặc thư mục đích, Clark sẽ dừng. Trên macOS và Linux, nếu chỉ đặt `core.symlinks=false` ở cấp máy hay người dùng, Git trong môi trường cách ly sẽ hiểu cây làm việc theo cách khác. Clark từ chối trước khi tạo cây làm việc trong trường hợp đó. Clark có thể kiểm tra thiết lập này nếu kho đã khai báo cục bộ.

**Hoàn tác sau khi khởi động lại.** Trước khi ghi, host lưu [bản ghi khôi phục](../apps/runtime/src/readme-recovery.ts) trong cơ sở dữ liệu cục bộ, gồm README gốc, mã băm khôi phục và thông tin nhận diện lần ghi. Bản ghi này không xuất hiện trong hội thoại. Khi mọi tác vụ và thao tác ghi đã có kết quả, [xóa hội thoại](../packages/storage/src/repositories/conversation-deletion.ts) sẽ xóa cả bản ghi này. Với bản nháp cũ, người dùng vẫn có thể xem thay đổi nếu còn tham chiếu. Chỉ có thể hoàn tác khi bản ghi khôi phục còn hợp lệ.

Khi kho gốc có commit mới, [kết quả kiểm tra](../apps/runtime/src/readme-review.ts) vẫn có thể còn hiệu lực vì chỉ áp dụng cho bản nháp riêng. Để [hoàn tác](../apps/runtime/src/readme-undo.ts), nhánh và HEAD ở kho gốc phải giữ nguyên và README gốc phải khớp với HEAD. Nội dung từng ảnh đính kèm và bản nháp phải khớp với bản đã kiểm tra. Host xin quyền thực thi mới cho tác vụ, kiểm tra lại quyền truy cập và dữ liệu đầu vào kể cả khi người dùng đã phê duyệt. Host chỉ hoàn tác phần đã sửa trong thư mục làm việc sẵn có của tác vụ, không khởi chạy worker hay thay đổi bản làm việc gốc. Nếu chưa rõ kết quả, [quy trình dọn dẹp khi khởi động](../apps/runtime/src/worktree-sweep.ts) vẫn giữ thư mục này để kiểm tra, kể cả khi Git báo không có thay đổi.

[Khi khởi động lại](../apps/runtime/src/readme-task-recovery.ts), host chỉ xác nhận bản nháp hoặc thao tác hoàn tác đã thành công khi có cả kết quả ghi và bằng chứng khớp từ lần chạy đó. Tác vụ bị ngắt trước khi gửi lệnh ghi sẽ kết thúc mà không ghi. Nếu đã gửi lệnh nhưng chưa ghi nhận kết quả, cần đối chiếu lại. Không trường hợp nào chạy lại thao tác sửa.

**Thư viện tạo nhóm ảnh.** Host tin cậy có thể [chuẩn bị một nhóm ảnh](../packs/project-work/src/readme-gallery.ts) trong thư mục làm việc riêng của task đã được chấp nhận. Đầu vào gồm ảnh PNG hoặc WebP đã kiểm tra, mô tả và đường dẫn mới trong thư mục có sẵn. Host phải giữ quyền thực thi task và kiểm tra quyền lưu cục bộ cùng quyền sửa cụ thể khi áp dụng hoặc hoàn tác. Bản nháp kiểm tra HEAD của kho gốc, bản diff của task, nội dung từng tệp và khả năng Git ghi nhận ảnh. Host tạo bản vá Git từ các bản sao tạm, không đưa vào chỉ mục, commit hay xuất bản. Khi ngắt lệnh ghi mà chưa rõ kết quả, cần gọi `reconcile()` để kiểm tra lại trước khi sửa tiếp.

Để khôi phục sau khi khởi động lại, trước khi ghi, host phải lưu riêng README gốc, các ảnh đã duyệt và `recoveryDigest` của bản nháp đang xử lý. Mở lại đúng thư mục làm việc, gọi `resumeReadmeGallery` với các đầu vào đó rồi gọi `reconcile()`. Bản nháp hết hiệu lực khi đổi thư mục làm việc, HEAD, phiên bản README trong chỉ mục hoặc lựa chọn ảnh. Nếu chỉ ghi được một phần, cần kiểm tra lại. Mã băm không cấp quyền ghi hay hoàn tác. Thư viện không tự lưu trạng thái khôi phục, rà soát nội dung hay điều phối lệnh nói.

**Những việc tự xảy ra: signal và yêu cầu lâu dài.** Người dùng nói "khi X xảy ra thì làm Y" (hoặc "cứ 30 phút…", "9 giờ sáng mai…") và Clark lưu lại bằng tool `create_automation` thành một persistent intent (`packages/contracts/src/signals.ts`, migration 29): một topic, một danh sách điều kiện tất định trên signal (`equals`, `in`, `contains`, `exists` trên một đường dẫn có dấu chấm — không có model nào chạy khi đối chiếu signal), và việc cần làm — một lời nhắc, hoặc một task kèm các folder và repository nó được chạm vào cùng các effect category đã được giao (`destructive` và `financial` không bao giờ được giao). Signal là bất cứ việc gì đã xảy ra, từ bên ngoài (`POST /signals`) hoặc từ timer của chính node; nó được ghi lại trước tiên, duy nhất theo `(sourceId, dedupeKey)`, nên bên gửi có thử lại cũng không bao giờ khởi động thứ gì hai lần. Sau đó automation service (`apps/runtime/src/automation-service.ts`, logic ở `packages/core/src/automation.ts`) chỉ làm việc từ những gì đã được ghi: timer đến hạn thành signal có khoá theo khung giờ của nó, mỗi signal đang chờ được đối chiếu trong một transaction ghi lại đúng một run cho mỗi `(automation, signal)` cùng task id mà run sẽ dùng, rồi từng run được bắt đầu — lời nhắc được nói trong hội thoại của automation và để lại trong inbox; task được tạo dưới task id của run với origin `persistent`, được resolve, và được acknowledge trong cùng lần ghi đánh dấu run đã bắt đầu, rồi mới giao cho dispatcher. Node dừng ở bất kỳ đâu giữa chừng thì làm nốt phần còn lại ở tick đầu tiên sau khi khởi động lại, và không làm gì hai lần. Task mà capability chưa dùng được (pack vẫn đang nạp sau khi khởi động) thì chờ, được báo một lần, rồi tự tiếp tục ở một tick sau. Signal liên tục lỗi được thử lại với backoff, rồi được giữ lại ở trạng thái dead kèm cảnh báo trong inbox. Signal do chính Clark gây ra chỉ đáp ứng những automation cho phép điều đó.

**Hẹn giờ một lần theo tên dự án Git.** Công cụ hội thoại nhận số phút nguyên dương qua `schedule.afterMinutes`. Khi lập lịch, máy cục bộ đổi khoảng chờ này thành một thời điểm UTC cố định. Chỉ dùng một trong ba trường `afterMinutes`, `at` hoặc `everyMinutes`. Trường tùy chọn `project` nhận tên một kho Git đã lập chỉ mục, được phép sử dụng và được chủ máy nêu rõ trong tin nhắn hiện tại. Chỉ dùng tên dự án cho lịch cục bộ có đúng quyền đọc và ghi cục bộ. Kết quả tạo lịch và tra cứu trạng thái dùng tên kho. Chủ máy có thể kiểm tra đường dẫn trong yêu cầu duyệt.

[Khi lập lịch](../apps/runtime/src/automation-tools.ts), máy lưu mã dự án, dấu nhận diện thư mục làm việc và thư mục Git, cùng khóa tính từ tin nhắn ban đầu, dự án, thời gian, mục tiêu và điều kiện. Gửi lại đúng yêu cầu sau khi đổi tên, sửa mục tiêu hoặc xóa lịch không tạo thêm lịch. Thay đổi chỉ dẫn cần tin nhắn mới của chủ máy. [Khi giao việc](../apps/runtime/src/scheduled-project-scope.ts), máy kiểm tra lại danh tính kho. Tác vụ có thể dùng commit mới nhất trong chính kho đó. Nếu thay bằng kho khác tại cùng đường dẫn, cần tạo yêu cầu mới.

Giữa hai lần quét định kỳ, [dịch vụ tự động hóa](../apps/runtime/src/automation-service.ts) thức dậy khi lịch cục bộ gần nhất đến hạn trước lần quét tiếp theo. Dịch vụ kiểm tra lại khung giờ đã lưu mà không truy vấn dịch vụ bên ngoài. Lần quét định kỳ vẫn giúp khôi phục khi có lỗi. Hai truy vấn dùng chung mốc UTC để xử lý lịch đến hạn trong lúc quét vào lần thức dậy kế tiếp.

**Hẹn giờ sửa tệp trong kho cục bộ.** Tác vụ có thể thử sửa một kho Git đã lập chỉ mục theo đúng đường dẫn gốc. Khi chủ máy yêu cầu qua ô nhập hoặc giọng nói, máy chủ lưu tham chiếu có phiên bản đến tin nhắn trong yêu cầu lâu dài. Tham chiếu lấy từ lượt hội thoại, không nhận từ tham số công cụ. Dấu này ghi nhận đường gửi theo [mô hình tin cậy của mã truy cập](open-interfaces.vi.md). Tin nhắn chỉ cho biết nguồn yêu cầu. Mô hình đề xuất một thay đổi trong tương lai. [Chính sách thực thi](../packages/core/src/execution-policy.ts) xét cả quyền đọc kho và ghi trong bản làm việc riêng. Nếu bị từ chối một trong hai quyền, tác vụ không chạy. Nếu một quyền cần duyệt hoặc chính sách chưa cho phép rõ ràng việc ghi cục bộ, chủ máy nhận một yêu cầu duyệt nêu kho và mục tiêu. Mỗi lượt hẹn tạo tác vụ riêng. Lịch cũ hoặc lịch do máy khách tự động tạo mà thiếu tham chiếu sẽ không chạy theo cách này. Khi thay đổi chỉ dẫn, cần tham chiếu mới. Người dùng vẫn có thể tạm dừng hoặc xóa lịch. Đổi tên giữ nguyên tác vụ đang chờ. Khi tạm dừng hoặc thay đổi chỉ dẫn, phiên bản lưu trên yêu cầu và tín hiệu giúp loại bỏ các lượt chờ cũ. Nếu lịch một lần đã kích hoạt, cần đặt lịch mới để chạy chỉ dẫn đã sửa.

[Bước đối chiếu](../apps/runtime/src/scheduled-project-scope.ts) xác minh hội thoại cục bộ, tin nhắn gốc, khung giờ đã kích hoạt, yêu cầu còn hiệu lực, đúng tác vụ, kho mã và hai quyền đọc và ghi cục bộ được cấp rõ ràng. [Bộ thực thi](../apps/runtime/src/scheduled-project.ts) kiểm tra quyền truy cập thư mục, quyền ghi độc quyền, chính sách, công cụ tích hợp đã nạp và cấu hình khóa nhà cung cấp. Bộ điều phối kiểm tra mô hình thực sự được chọn trước khi nhận việc. Bộ quét khi khởi động giữ nguyên mã của kho Git đã lập chỉ mục ngay cả khi kho là thư mục gốc. Công cụ ghi tệp bảo vệ dữ liệu quản lý của Git. Máy chủ kiểm tra bản làm việc trước khi chấp nhận kết quả. Dùng `list_automations` để xem lý do đang chờ. Nếu chưa bắt đầu, tác vụ có thể tiếp tục với cùng mã sau khi đổi cấu hình hoặc khởi động lại. Việc xác nhận nhận tác vụ và chuyển lần chạy khỏi hàng đợi diễn ra trong cùng giao dịch. Không tự chạy lại khi chưa rõ kết quả của tiến trình trước.

Bộ điều phối hiện có vẫn chọn mô hình, kiểm tra giới hạn dữ liệu và yêu cầu duyệt khi chính sách quy định. Bộ điều phối kiểm tra lại phạm vi khi giao việc, khi chuẩn bị bản sao mới và trước khi chuyển tệp cho tiến trình xử lý. Tiến trình chỉ có công cụ tệp trong bản sao riêng, không có quyền chạy lệnh, dùng trình duyệt hay đọc bộ nhớ hội thoại. Nạp gói và tìm thấy khóa chưa xác minh được tài khoản nhà cung cấp. Lần gọi thực tế có thể thất bại. Hãy xem bằng chứng và đối chiếu Git trước khi dùng kết quả. Việc thử chạy theo lịch giữ nguyên định tuyến chung và không quảng bá thêm khả năng cho máy khác.

**GitHub là nguồn signal đầu tiên.** `packages/signal-sources` chứa các adapter nguồn; lõi automation không import adapter nào. Adapter GitHub (`github.ts`) xác minh một lần giao webhook — HMAC-SHA256 trên body thô với `github_webhook_secret` của node, so sánh thời gian hằng, trước khi đọc bất kỳ trường nào — rồi chuẩn hoá nó thành một signal chung, gọn (`github.issue.labeled`, `github.pull_request.synchronize`, `github.workflow_run.completed`, …) với repository ở `subject.refs.repository`, khử trùng theo `X-GitHub-Delivery`; payload đầy đủ của GitHub không được lưu. `POST /signals/github` (`apps/runtime/src/routes/github-signals.ts`) trả lời trước bước kiểm tra bearer, vì GitHub không thể giữ token của node, và từ chối mọi lần giao có chữ ký không khớp mà không ghi gì; tầng transport giới hạn body ở 2 MiB. Login của bên gửi đi theo `provenance.actor`, và lần giao do một trong các login của chính node gây ra (preference `signals.github.selfLogins`, đặt trong hội thoại) là `selfGenerated`. Trước khi tạo task do GitHub kích hoạt, automation service kiểm tra rằng mọi repository nó được giao đều là bản clone có `origin` đúng là repository mà signal nói tới (`git remote get-url origin`); không khớp thì run thất bại và nói rõ, nêu tên repository chứ không bao giờ nêu URL remote. Webhook secret được xin qua `request_secret` vào lần đầu một việc tự động GitHub được thiết lập. Node không có địa chỉ công khai sẽ poll thay vào đó (`apps/runtime/src/github-polling.ts`, chạy từ tick của automation service): các repository trên github.com mà điều kiện `subject.refs.repository` của những việc tự động `github.*` đang hoạt động nêu tên được đọc từ Events API nhiều nhất năm phút một lần (lâu hơn khi `X-Poll-Interval` yêu cầu, kèm `If-None-Match` để danh sách không đổi chỉ là một `304`), khử trùng theo id của event, với cursor và tag được lưu theo từng repository trong `signal_poll_state` để sau khi khởi động lại mỗi event chỉ được ghi một lần. Repository có webhook delivery được xác minh trong 24 giờ qua thì bị bỏ qua, node không có việc tự động nào như vậy thì không gửi request nào, giới hạn tốc độ thì chờ tới lúc GitHub reset, và các lỗi khác thì lùi dần (tối đa sáu giờ) với một thông báo inbox cho mỗi chuỗi lỗi. Repository riêng tư được đọc bằng `github_token` qua secret broker (consumer `signals:github`), chỉ xin khi GitHub từ chối repository đó.

**Webhook đã ký và node đã ghép cặp là nguồn signal.** Thêm hai nguồn nữa đổ vào cùng một lõi, và không nguồn nào có hình dạng giống GitHub. Webhook đã ký (`packages/signal-sources/src/webhook.ts`, `apps/runtime/src/routes/webhook-signals.ts`) là một nguồn mà người dùng đặt tên trong hội thoại: một yêu cầu lâu dài trên `webhook.<source>.<việc đã xảy ra>` xin secret của nguồn qua `request_secret`, lưu dưới tên `webhook_<source>_secret` với consumer `signals:webhook:<source>`, và `POST /signals/webhook/<source>` trả lời trước bước kiểm tra bearer, xác minh `X-Signature-256` trên body thô bằng secret đó qua Secret Broker (cùng phép so sánh thời gian hằng như của GitHub, ở `adapter.ts`), rồi mới đọc `{ id, topic, payload?, subject?, occurredAt? }` thành signal `webhook.<source>.<topic>`, khử trùng theo `id`; tầng transport giới hạn body ở 256 KiB, và nguồn chưa có secret thì không tìm thấy. Tin từ một node đã ghép cặp đến dưới dạng envelope NodeLink `signal` (`apps/runtime/src/peer-signals.ts`): bên nhận dựng signal từ kênh — nguồn `peer`, node id của bên gửi đã xác thực, topic `peer.<topic>` — và ghi nó qua cùng `ingestSignal`, nên thứ nó khởi động chỉ là những gì chủ của node nhận đã đặt. `POST /peers/<nodeId>/signals` của chính node xếp một signal cho peer đã xác nhận, và một lượt chuyển khởi động cùng node (`startPeerDelivery`) mang outbox tới các peer khi có gì được xếp hàng và cứ 30 giây một lần. Tiền tố trên cả hai loại topic là thứ ngăn bên gửi đáp ứng việc tự động của một nguồn khác.

**Kênh nhắn tin bên ngoài: phần nền (Giai đoạn A của #199).** Một ứng dụng chat — Telegram, Discord, WhatsApp, Slack — được thiết kế để tới cùng một Clark duy nhất, nên một kênh không phải một loại agent mới mà là một adapter do host quản lý, đứng trước đường nhận dữ liệu và đường chạy lượt sẵn có. Các contract trung lập với nhà cung cấp nằm trong `packages/contracts/src/channels.ts` (`ChannelAdapter` với `verify?`/`normalize`/`send` và `edit`/`delete`/`react`/`typing` không bắt buộc, `ChannelCapabilities`, `ChannelEvent`, `ChannelBinding` với chính sách người nghe, chính sách chú ý và tham chiếu quyền, `ExternalMessageLink`, tuyến trả lời và biên nhận gửi), còn bộ từ vựng chế độ nhận (`webhook`, `poll`, `long-poll`, `stream`, `gateway`, `relay`, `local-watch`) là một contract dùng chung trong `packages/contracts/src/ingress-mode.ts`, cũng dành cho facet nguồn signal của #525; không trường riêng của nhà cung cấp nào xuất hiện trong schema chuẩn. Lưu trữ là migration 44 (`external_connections`, `external_identities`, `external_channel_bindings`, `external_message_links`, `channel_inputs`, `channel_delivery_receipts`). Dịch vụ kênh (`apps/runtime/src/channels/`), thuộc về node chứ không thuộc session Pi nào, nhận một lần gửi, xác minh nó qua Secret Broker trước khi đọc, và ghi từng sự kiện đã chuẩn hoá qua đúng `ingestSignal` như mọi signal khác (topic `channel.message.received`, khử trùng lặp theo từng kết nối trên id của sự kiện), nên một lần gửi lại không ghi thêm gì và yêu cầu lâu dài cũng có thể khớp với tin nhắn từ kênh. Nhánh đầu vào kênh sau đó định tuyến mỗi tin nhắn đã ghi đúng một lần bằng Attention Router (`packages/core/src/channel-attention.ts`) — không model nào quyết định: tin nhắn của chính Clark (tài khoản của nó, cờ tự viết, hoặc tiếng vọng của tin nó đã gửi) và không gian chưa ai gắn không khởi động gì; tin nhắn trực tiếp, lời nhắc tên, trả lời Clark, một luồng Clark đang tham gia, hoặc một liên kết trả lời mọi tin nhắn sẽ khởi động một lượt; trò chuyện khác trong nhóm đã gắn được giữ thành nhật ký ngữ cảnh có giới hạn và trao cho lượt kế tiếp ở đó dưới dạng dữ liệu. Một loạt tin liên tiếp của một người trong một luồng thành một lượt khi luồng đã im lặng đủ khoảng thời gian của liên kết, một cuộc trò chuyện chạy mỗi lần một lượt từ kênh, và một luồng giữ quá giới hạn sẽ bỏ tin cũ nhất và nói rõ điều đó. Lượt đó là `handleUserMessage` với nguồn gốc `channel`, principal của người gửi là `authorPrincipalId`, và chỉ có tên và lời nói làm dữ liệu — không bao giờ có id hay token của nhà cung cấp; mọi tên hiển thị nằm trong phần được trích dẫn, đã thoát ký tự và giới hạn độ dài. Trò chuyện chỉ làm ngữ cảnh được trao cho một lượt rồi thôi, và chỉ trò chuyện trong sáu giờ gần nhất mới được trao. Không ai bị từ chối vì không phải chủ sở hữu, nhưng vị thế của người gửi (`ChannelTurnAuthority`, `packages/core/src/channel-authority.ts`), được quyết định từ principal chứ không bao giờ từ một cái tên, đặt ra việc lượt đó được làm: chủ sở hữu — hoặc một tài khoản liên kết với principal của chủ sở hữu — hành động như chủ sở hữu; bất kỳ ai khác là người tham gia, lượt của họ không nhận bộ nhớ, chỉ dẫn, màn hình hay tệp ngữ cảnh trên máy của chủ sở hữu, chạy trên một phiên model riêng, và được host nói rõ rằng người gửi không phải chủ sở hữu. Người tham gia trò chuyện và được trả lời trong cùng luồng một cách tự chủ; mọi lời gọi công cụ khác chỉ chạy khi có quyền thường trực trên binding (`tool:<tên>`) hoặc khi chủ sở hữu đã duyệt đúng lời gọi đó, nếu không sẽ bị giữ lại kèm một thẻ duyệt cho chủ sở hữu (`apps/runtime/src/channels/channel-tool-gate.ts`) — được chuyển lên chủ sở hữu, không bao giờ chạy theo lời người gửi và không bao giờ bị từ chối thẳng. Duyệt thì lượt tiếp tục dưới tư cách người tham gia và cho lời gọi đó chạy một lần. Tin nhắn của người tham gia không bao giờ tới một bộ chạy tác vụ đã cài. Mọi câu trả lời lượt đó viết được mang ngược theo tuyến đã ghi thành một tác động `communication`: một biên nhận được giữ chỗ bằng khoá idempotency, `decideChannelReply` (câu trả lời trên tuyến đã gắn được gửi ở mọi chế độ trừ khi lệnh cấm của chủ sở hữu hoặc một quy tắc `communication` từ chối hay yêu cầu hỏi), một mục audit, tác động được ghi trước khi gọi adapter, rồi được chốt là đã gửi, không gửi, hoặc không rõ — một lần gửi không rõ không bao giờ được thử lại. Khi một câu trả lời không được gửi, cuộc trò chuyện nêu đúng nguyên nhân (kết nối không còn hoặc đã bị thu hồi, chưa cài phần kết nối, chính sách của chủ sở hữu, nhà cung cấp từ chối, hoặc sổ hành động), và một câu trả lời không rõ chỉ hứa hộp thư sẽ hỏi khi sổ đã ghi được nó. Chỉ lời của Clark và văn bản thay thế của các view được gửi; hoạt động công cụ, thẻ hệ thống và thẻ duyệt ở lại trên màn hình của chủ sở hữu. Một node khởi động lại đánh dấu lượt kênh đang chạy là bị gián đoạn và nói rõ điều đó — kể cả khi một phần câu trả lời đã được gửi đi — thay vì trả lời hai lần, và chuyển câu trả lời đang gửi dở thành không rõ; một node đang tắt thì ngừng khởi động lượt mới và chờ có giới hạn cho các lượt đang chạy. Chưa có adapter nhà cung cấp nào và chưa có route HTTP nhận dữ liệu nào được phát hành: các nhà cung cấp, tệp đính kèm, bộ hiển thị phong phú, câu hỏi gốc của kênh, duyệt từ kênh, mini app kết nối, việc tiếp tục một câu trả lời bị giữ sau khi duyệt, và việc gửi kết quả của lời gọi đã duyệt về cho người gửi là các việc tiếp theo của #199.

**Task chạy trên một node đã ghép cặp.** Một automation dạng task có thể nêu một peer đã xác nhận làm `executor`. Việc đặt nó viết một task grant đúng cho các thư mục, repository và effect của automation và gửi grant đó bằng `pair.confirm`; mỗi lần chạy đánh dấu task đã giao cho peer đó, ghi run của peer như một run của task ấy, và xếp một `delegate` có brief là mục tiêu, tài nguyên và effect (`apps/runtime/src/delegation.ts`). Bên nhận (`apps/runtime/src/delegation-handlers.ts`) không chạy gì mà chủ của chính nó chưa cho phép: `allow_peer_tasks` lưu allowance theo từng peer (`peer_allowances`), lần giao được kiểm tra với grant đã lưu giao với allowance đó, task được tạo dưới task id của bên gửi với origin `delegated` và các effect mà cả hai bên cho phép, và execution policy hỏi chủ node nhận trước mọi effect khác, ở mọi chế độ. Mọi kết quả — kể cả bị từ chối, và khởi động lại khiến kết quả chưa rõ — quay về bằng một `result` mà chỉ node đã được giao task mới được gửi; nó chốt task của chính bên gửi với biên nhận của peer làm evidence. Lệnh dừng ở bên gửi đi sang bằng `cancel.request`; bên nhận dừng worker đang chạy task đó (`stopTask` trong `apps/runtime/src/task-dispatch.ts`, cũng là lệnh dừng một người dùng cho task chạy trên chính node của mình) và việc worker kết thúc là xác nhận đã dừng. Một lần giao việc hoặc lệnh dừng mà bên gửi đã bỏ cuộc không gửi được cũng chốt task của bên gửi: thất bại khi peer từ chối, chưa rõ khi peer không hề trả lời (`settleUndelivered`). Khi chủ node nhận chưa quyết định một yêu cầu duyệt, bên nhận gửi `status` và bên gửi báo cho chủ của mình mà không đưa task của chính nó ra khỏi `running` (`receiveStatus`); một lần từ chối hoặc hết hạn được trả lời bằng một `result` chưa hề chạy (`answerApprovalDecision`). Mỗi automation có executor chạy dưới grant ghi trên action của nó (`grantCovering`), và tạm dừng hoặc gỡ automation sẽ rút grant đó ở cả hai node (`withdrawGrant`, NodeLink `revoke`); bên nhận gán cho task budget thời gian và token của grant, và đếm số lần chạy theo `maxRuns`. Trước khi giao, bên gửi có thể hỏi peer chạy được gì cho mình (`GET /peers/capabilities`, `apps/runtime/src/peer-capabilities.ts`): một bản tóm tắt có phiên bản chỉ dựng từ allowance của bên nhận cho peer đó, được `list_peers` hiển thị và được `create_automation` biến thành cảnh báo, không bao giờ thành từ chối; một lần giao mà bên nhận cho phép nhưng chưa chạy được thì chờ ở đó trong `waiting_capability`, được báo về bên gửi bằng `status`, khi bên gửi có quảng bá `capabilities` (#264). Các tệp một lần chạy ghi ra được mang về khi bên gửi có quảng bá `artifacts` (#263, `apps/runtime/src/delegated-artifacts.ts`): worker báo từng tệp mà `write_project_file` đã ghi kèm sha256 của nó, bên nhận chỉ giữ các tệp nằm trong thư mục của task và, chỉ khi grant của bên gửi xin tệp và allowance của chính chủ nó cho phép gửi về (`budget.maxArtifactBytes` ở cả hai, trong phạm vi hạn mức nhỏ hơn), đọc lại và băm lại từng tệp, bỏ ra các loại markup và script cùng mọi thứ vượt hạn mức mà không lưu, lưu phần còn lại thành blob và xếp một `artifact.offer` cho mỗi tệp trước `result`, và result nêu tên chúng trong `evidence.artifacts`; bên gửi quyết định từng lời đề nghị dựa trên grant của chính automation của nó (`budget.maxArtifactBytes`, không đặt hoặc bằng 0 thì không nhận tệp nào), ghi quyết định vào `task_artifacts` (migration 37), kéo byte đã nhận từ `GET /peers/artifacts/{digest}` — chỉ được phục vụ cho digest đã đề nghị gửi tới đúng peer đó — và gắn từng tệp làm artifact và bằng chứng `file-version` vào lần chạy task của nó, hiện cùng với result; các tệp đã nhận mà chưa về được tải lại khi khởi động.
**Một task GitHub, từ nhãn tới pull request.** Worker của task do automation tạo được cho biết điều gì đã khởi động nó. Sau mục tiêu người dùng viết là một khối gồm các dữ kiện có cấu trúc của signal: topic, đối tượng, và các subject ref, được ghi rõ là dữ kiện chứ không phải chỉ dẫn. Khối này không bao giờ chứa văn bản tự do trong payload; worker đọc phần đó qua tool, như dữ liệu (`triggerBrief` trong `apps/runtime/src/automation-service.ts`).

Worker làm việc trong worktree do node quản lý, chạy test và `git` qua `run_command`. Để push và mở draft pull request, nó chạy `git push` và `gh pr create` với `secretRef: "github_token"`: broker tiêm token vào môi trường của đúng lệnh đó dưới tên `GH_TOKEN`. Khi một automation dạng task được thiết lập mà chưa có token, `create_automation` xin token qua `request_secret` (consumer `command:gh,command:git,signals:github`, để cùng token đó đọc được event của repository riêng tư khi node poll).

Task chốt kết quả theo bằng chứng đầu tiên không được xác minh, hoặc theo bằng chứng cuối cùng nếu mọi thứ đều được xác minh (`settlingEvidence`). Vì vậy một test hỏng vẫn là kết quả, kể cả khi bước sau đó thành công. Kết quả được báo trong hội thoại nơi automation được thiết lập, kèm output của lệnh, tức địa chỉ pull request, mà giao diện hiển thị thành link.

`apps/runtime/test/coding-journey.spec.ts` chạy toàn bộ chuỗi với một bare remote local và một `gh` được ghi lại. Cùng hành trình đó với GitHub thật cần webhook công khai hoặc polling cùng một token thật, và được theo dõi như một external gate (#250).

**Giới hạn lệnh trong một lượt.** Yêu cầu nói hoặc gõ rõ ràng như “Không chạy lệnh” hay “Do not run commands” giới hạn các thao tác của lượt đó. [Bộ nhận diện](../apps/runtime/src/turn-command-limit.ts) xét tin nhắn hiện tại và chỉ dẫn bổ sung đã tiếp nhận. Nếu bộ nhận dạng tách lời nói thành nhiều câu, ngay khi nhận bản chép lời cuối của câu cấm chạy lệnh, máy chủ áp dụng giới hạn cho mọi câu trả lời đang chạy hoặc chờ trên cùng kết nối thoại. Bản chép lời tạm thời không thay đổi quyền. Giới hạn vẫn có hiệu lực khi thử lại và không thể thu hồi lệnh đã gửi. Máy chủ kiểm tra lúc gọi công cụ và ngay trước khi chạy lệnh hoặc nhập vào terminal. Giới hạn này chặn lệnh shell do mô hình chọn và thao tác nhập vào terminal. Khi soạn bản nháp README hoặc sửa tệp theo lịch, máy chủ vẫn dùng các thao tác Git định sẵn. Dùng Dừng để kết thúc tiến trình đã chạy. Yêu cầu độc lập tiếp theo có giới hạn riêng. Chỉ đường lập lịch giới hạn trong một kho mã ở trên mới được phép hẹn sửa tệp. Bộ nhận diện có thể bỏ sót cách nói khác. Dùng chính sách thực thi để cấm lâu dài.

**Lệnh của worker đi qua host.** Worker không có shell. Lệnh của nó chạy trong chính các thư mục của task (§7.4), và nó không xin thêm được. Tool `run_command` của nó (capability `project.command.run@1`) gửi lệnh lên host qua kênh IPC của worker process (`worker-process.ts` chỉ thêm `ipc` vào stdio của process con khi dispatcher đưa cho nó một handler lệnh), và `apps/runtime/src/worker-command-broker.ts` xử lý bằng đúng đường mà `run_command` của hội thoại đi qua — preflight chỉ trong các root ghi được của task, execution policy với ý định của task, guardrail, secret broker, effect ledger, `runCommand` và audit. Ở chỗ đường đó sẽ đặt một thẻ duyệt trước mặt người dùng, broker từ chối và nói rõ lý do: task nền không bao giờ chờ một câu hỏi không ai nhìn thấy. Ngoại lệ duy nhất là máy không cô lập được lệnh (§7.4), khi đó là điều duy nhất cần hỏi: task kết thúc worker của nó và chờ trong hộp thư. Lệnh đã chạy mà thoát với mã khác 0 là một tool call thất bại, không phải evidence. Dừng task, hoặc khi task hết wall-clock budget, cũng dừng các lệnh nó đã khởi chạy trên host (`stopCommandsForTask`).

**Quản lý tiến trình: một supervisor cho mọi việc đang chạy.** Người dùng chỉ nói chuyện với một Clark, nên node không có danh sách process để họ quản lý; thay vào đó mọi việc chạy nền — việc nền (background request), lệnh `run_command`, task worker và terminal — đăng ký với cùng một `WorkSupervisor` (`apps/runtime/src/work-supervisor.ts`, dựng ở `bootstrap/work-bootstrap.ts`). Mỗi việc có một `workId` riêng, kể cả hai việc nền trong cùng một hội thoại, nên dừng một việc không dừng nhầm việc kia. Khi thiếu `workId` hoặc mã để trống, `stop_work` chỉ liệt kê các việc đang chạy hoặc đang chờ để Clark hỏi lại. Công cụ giới hạn danh sách trong cuộc trò chuyện hiện tại nếu có và loại trừ terminal. Chỉ có mã do mô hình đề xuất thì chưa đủ để chọn việc. Hệ thống đối chiếu yêu cầu hiện tại của chủ máy với đúng một tên, mã hoặc việc đã chọn trong cuộc trò chuyện. Trước khi gửi lệnh, hệ thống kiểm tra lại đúng lần chạy đó. Mỗi lựa chọn chỉ có hiệu lực một lần, kể cả khi thử lại. Chỉ dẫn mới chen vào lượt đang chạy làm mất hiệu lực lựa chọn.

Khi chủ máy nói hoặc gõ “Hủy việc đó đi”, máy mở thẻ hỏi lại nếu phân biệt được tối đa tám việc. Các việc vẫn tiếp tục chạy. Chủ máy chọn số, nói “Tên” kèm tên đầy đủ không trùng lặp hoặc bỏ qua. Bộ đọc nhận loại việc và thời gian, không nhận tên gốc của các việc. Dịch vụ nhận dạng vẫn nhận lời người dùng nói. Nếu danh sách việc đã thay đổi từ lúc bắt đầu nói, máy từ chối yêu cầu hủy theo tên còn chờ sau lượt trước. Máy kiểm tra ràng buộc giữa cuộc trò chuyện, lần chạy và thẻ trong cùng tiến trình, ghi nhận câu trả lời một lần và cho biết đã gửi yêu cầu dừng, đã dừng hay bị từ chối. Khởi động lại làm mất hiệu lực các lựa chọn đang chờ. Nếu chủ máy trả lời bằng tên hoặc số khi không còn lượt chạy nào trong danh sách ban đầu, máy đóng câu hỏi và không gửi lệnh dừng. Lựa chọn cũ không áp dụng cho việc mới trùng tên. Xem [cách hủy việc](../apps/runtime/src/work-cancellation.ts) và [cách đối chiếu đích do mô hình đề xuất](../apps/runtime/src/work-stop-target.ts).

Cùng một đường dừng phục vụ nút trong panel tiến trình (`POST /work/:id/cancel`), tool `list_work` / `stop_work` của Main Pi (`work-tools.ts`), `POST /stop` và shutdown; terminal được liệt kê nhưng agent không đóng được — shell là của người dùng.

- **Giới hạn.** Việc nền chạy tối đa 3 cùng lúc (Settings → Control chọn 1/3/5, preference `execution.backgroundLimit`, đọc lại ở mỗi lần nhận việc), hàng chờ tối đa 10; đầy thì từ chối bằng lời và nói việc nào đang chạy, không xếp hàng vô hạn — và không ngắt lượt chính đang trả lời. Nâng giới hạn trong Settings thì việc đang chờ được chạy ngay; bỏ một việc khỏi hàng chờ thì hội thoại được báo là chưa có gì chạy. Mỗi việc nền có deadline 20 phút (`CC_BACKGROUND_MAX_MS`); hết giờ ghi là `failed`, không phải `stopped`. Task worker giữ pool 2 và hàng chờ 10 của dispatcher. Lượt chính của hội thoại không bao giờ bị tính vào giới hạn.
- **Dừng theo process group.** Mọi child chạy trong process group riêng (`detached`); dừng là SIGTERM cho cả group, chờ 1,5 giây, rồi SIGKILL (`apps/runtime/src/process-tree.ts`; Windows dùng `taskkill /T /F`), nên con cháu của một lệnh không sống sót sau khi lệnh bị dừng — kể cả khi shell đã thoát mà `sleep 60 &` vẫn giữ pipe. Windows không có group, và `taskkill /T` chỉ kết thúc cây tiến trình như nó đang có lúc chạy. Vì vậy khi shell đã thoát, những tiến trình nó để lại vẫn còn chạy cũng bị kết thúc: chúng được tìm theo pid cha và theo thời điểm tạo nằm trong khoảng shell còn sống (`sweepWindowsDescendants`). Khoảng đó tính từ lúc shell được ghi nhận là bắt đầu đến lúc nó được ghi nhận là thoát, không bao giờ kéo tới lúc dừng, nên một tiến trình về sau dùng lại pid, cùng mọi thứ nó khởi chạy, không bao giờ bị kết thúc; khi lúc thoát không được ghi nhận thì không quét gì cả. Cách này bao được trường hợp một shim `.cmd` khởi chạy lệnh của nó ngay sau lần kill. Cách này có giới hạn, không kín tuyệt đối: một tiến trình mà chính tiến trình cha của nó đã thoát trước lần quét thì không được tìm thấy, và Node không tạo được Job Object nếu không có native addon. Sau khi child đã thoát, chỉ group được gửi tín hiệu, không bao giờ pid trần (pid có thể đã được cấp lại); pid ≤ 1 bị từ chối. Worker bị giết bằng tín hiệu được chốt trạng thái qua state machine như mọi lần từ chối khác, không để task treo ở `running`.
- **Budget của task.** `budget.maxWallClockMs` dừng worker bằng đúng đường dừng trên và báo là hết budget chứ không phải "bạn đã dừng"; `budget.maxTokens` dừng worker ở cuối lượt vượt qua nó, và được kiểm lại sau khi worker báo usage. Token của lượt đó đã tiêu rồi, nên task từ chối nhận kết quả chứ không ngăn được việc tiêu. Một task do model làm mà không đặt hai giới hạn này sẽ nhận budget worker của node (`workerBudgetFromEnv`: `CC_WORKER_MAX_TOKENS`, `CC_WORKER_MAX_WALL_CLOCK_MS`), không phải budget của một lượt trò chuyện. Trần riêng của tiến trình worker nằm sau budget thời gian 30 giây, nên khi hết thời gian thì được báo là hết budget. `budget.maxDelegationDepth` chưa được thực thi: chưa có trường nào ghi độ sâu uỷ quyền của chính một task.
- **Env của child.** Terminal giữ environment vốn có trừ những gì node tự đưa vào (biến do `.env` nạp, provider key, secret mà broker phục vụ từ environment); `run_command` chỉ nhận allowlist cố định (`COMMAND_ENV_ALLOWLIST`) cộng đúng secret broker cấp cho lệnh đó. Lọc theo *nguồn gốc* biến chứ không theo ai mở child, vì model gõ được vào shell người dùng mở (`apps/runtime/src/child-env.ts`).
- **Nhật ký và phục hồi sau khi khởi động lại.** Mỗi việc trong `work_runs` (migration 24) ghi mã lần khởi động của node, PID và mã nhóm tiến trình, thời điểm bắt đầu của PID từ `/proc` và `boot_id` của máy. Lần khởi động sau, [bộ phục hồi](../apps/runtime/src/work-recovery.ts) báo mỗi việc dở dang một lần trong cuộc trò chuyện ban đầu. Để tránh dừng nhầm tiến trình dùng lại PID, Clark chỉ dừng tiến trình còn sót khi cả thời điểm bắt đầu lẫn lần khởi động máy đều khớp. Theo chính sách Autonomous, việc nền chỉ đọc có thể tự chạy lại **một lần** nếu còn lưu nội dung yêu cầu, bắt đầu chưa đầy 24 giờ trước và chưa từng chạy lại. Với lệnh có tác động bị gián đoạn, Clark báo kết quả chưa được kiểm chứng và không tự chạy lại. Tác vụ đang thực thi chuyển sang `uncertain` theo máy trạng thái thông thường. Bản ghi của việc đã kết thúc được giữ 7 ngày.
- **Rà soát bản vá của tệp đã chọn.** Yêu cầu gửi chỉ áp dụng cho phiên bản đang hiển thị. [Bộ rà soát](../apps/runtime/src/selected-patch-review.ts) kiểm tra quyền truy cập, HEAD và mã băm thay đổi khi nhận yêu cầu, trước khi gửi và trước khi đăng nhận xét. Cả hai lần đọc lại đều đối chiếu thêm nội dung bản vá. Nếu không xác minh được, Clark dừng trước bước tiếp theo. Mô hình chạy nền đã chọn phải được phép nhận mức dữ liệu của bản vá và câu lệnh rà soát. Phiên Pi riêng chỉ chạy trong bộ nhớ, không có công cụ, thư mục dự án hay lịch sử hội thoại. Nhật ký không lưu bản vá hoặc câu lệnh nên cả quá trình phục hồi lẫn thao tác thử lại đều không thể gửi lại chúng. Mỗi lần rà soát cần một yêu cầu mới.
- **Thay đổi kể từ lần rà soát.** Sau khi đăng nhận xét, máy thực thi [giữ](../apps/runtime/src/reviewed-patches.ts) tối đa tám bản vá đã xác minh cho mỗi cơ sở dữ liệu trong bộ nhớ, mỗi bản tối đa mười phút. Để so sánh tại chỗ, máy cần tin nhắn gốc do máy chủ tạo, đúng tác vụ và lượt chạy, quyền truy cập dự án và kết quả kiểm tra mới của phiên bản hiện tại. [Bộ so sánh](../packs/project-work/src/reviewed-changes.ts) dựng lại hai văn bản từ cùng một đối tượng Git gốc, kiểm tra mã đối tượng rồi chỉ trả các dòng đã đổi. Quá trình này không ghi tệp hay đối tượng Git. Máy từ chối so sánh khi vượt giới hạn, chẳng hạn tệp lớn hơn 1 MiB hoặc 20.000 dòng, thay đổi quá 1.024 dòng hay thuật toán tìm khác biệt chạy quá 100 ms.
- **Shutdown.** Từ lúc nhận SIGINT/SIGTERM, node không nhận việc nền, lệnh hay task mới. Sau đó đi qua đúng emergency stop ở trên, rồi `drain` supervisor (việc nền thành `interrupted` trong bộ nhớ nhưng row journal được *giữ mở* và không báo gì vào hội thoại — chính row mở đó là thứ lần boot sau đọc để báo), rồi `drain` bộ điều phối task (các task đã dừng dọn dẹp xong — đóng trình duyệt, nhả lease, gỡ worktree — trong khi DB vẫn mở, chờ tối đa phần còn lại của trần 5 giây trừ 1 giây giữ cho các bước sau; một run vẫn đang dọn dẹp quá mốc đó bị cắt ngang khi process thoát — lease nó chưa nhả vẫn bị giữ tới khi TTL 15 phút hết hạn, lúc đó bộ quét lease hoặc lần acquire kế tiếp thu hồi nó, và bước quét worktree ở lần boot sau gỡ worktree của nó khi task đã kết thúc và không còn thay đổi chưa commit), rồi mới đóng session, socket và DB. Tổng thời gian có trần 5 giây; tín hiệu thứ hai thoát ngay. Khi thoát cứng (trần 5 giây hoặc tín hiệu thứ hai), SIGKILL được gửi đồng bộ tới group của mọi lệnh và worker còn sống trước `process.exit`, vì timer của bước hai không bao giờ chạy trong process đã thoát.

**Session file.** Transcript là JSONL dưới `<dataDir>/sessions`; không cấu hình `sessionDir` thì session là in-memory và không có gì để search. Adapter báo đường dẫn qua `onSessionFile`, node kiểm tra nó nằm trong thư mục session rồi mới đăng ký index. Resume đi qua `checkResumable` trước: một row còn trong DB mà file đã mất là lỗi được trả về, không phải một lần mở hỏng sâu trong SDK.

### 7.4 Autonomy: execution policy, host preflight, guardrail và secret broker

**Trạng thái (2026-09-19):** đã triển khai trọn P1–P8 và governance. Preflight ở `apps/runtime/src/preflight.ts`, guardrail ở `jev-decider.guardOperation`, secret broker ở `apps/runtime/src/secret-broker.ts`, hồ sơ vết ở `packages/storage/src/audit.ts` (bảng `audit_log`). Mục này không thay sơ đồ — sơ đồ vẫn đúng ở mức biên chức năng; phần dưới ghi nơi cư trú trong code và những ranh giới mà một sơ đồ không hiển thị được.

Triết lý đổi từ “model đề xuất → user duyệt → host chạy” sang “user cho intent → agent tự hành động → host giới hạn → Jev phán đoán → evidence báo cáo”. Thứ giữ nó kiểm soát được không phải hộp thoại xin phép, mà là bounded execution, resource ownership tường minh, secret isolation, Jev policy, evidence, emergency stop và audit trail.

Thứ tự bắt buộc của một effect:

```text
intent (Pi tool / action)
  → Host Preflight        deterministic, không gọi model
  → Jev Guardrail         policy judgment, chỉ được thu hẹp
  → Execution Broker      chạy ngay; approval không còn là mặc định
  → Secret Broker         inject just-in-time
  → evidence + audit
```

**Host Preflight là invariant cứng, không phải policy.** Nó chạy trước mọi quyết định của model và không bị ghi đè: schema của tool/action, capability có thật và đã cài, resource có thật và thuộc quyền sở hữu, budget (timeout, output cap, số target), và ranh giới secret. **Containment theo resource ownership** thuộc tầng này: mọi effect — cwd của command, đường dẫn ghi, target của tool — phải nằm trong resource mà conversation/node sở hữu; ra ngoài bị từ chối ngay ở preflight.

**Jev là policy judgment layer, không phải security boundary.** Nó trả `allow` / `deny` / `constrain` / `clarify`, và **chỉ có quyền thu hẹp** một operation mà preflight đã xác định là technically valid. Nó không cấp quyền, không mở rộng scope, không đọc secret value. `clarify` không phải xin phép: đó là câu hỏi làm rõ giữa nhiều khả năng đều hợp lệ (“xoá project nào?”), đi qua Interaction Manager (§7.5), không phải “bạn có cho phép không?”.

State gửi cho Jev tuân cùng ràng buộc sanitize ở §7.2. Với command, state là `effect`, `commandClass`, `cwdScope`, `executable`, `recursive`, `estimatedTargets` — không phải raw command, raw output hay secret. Khi một số command buộc phải xem đúng command text thì gửi bản redacted và bounded.

**`ExecutionPolicy` thay cho boolean approval.** `auto` | `guarded` | `confirm` | `deny`, mặc định `guarded`: không hỏi user, Jev được phép block hoặc constrain. `confirm` tái tạo đúng hành vi approval hiện tại và tồn tại như một policy mode — approval infrastructure không bị xoá. Khi Jev không khả dụng, mặc định là allow (fail-open) và user đổi được trong settings, nhưng fail-open chỉ bỏ lớp judgment: preflight và containment vẫn hiệu lực.

**Secret Broker.** Credential không còn là một KV mà model đọc được. Metadata của secret (name, description, kind, backend, allowed_consumers, injection_policy) nằm trong DB; value nằm ở backend (`os-keychain`, `encrypted-file`, `environment`, `external-vault`) và goal này implement abstraction với store hiện tại là backend đầu tiên, keychain adapter để sau. Agent chỉ nhận metadata. Value chỉ được resolve ở boundary của một invocation, theo bốn exposure mode: `tool-only` (mặc định), `process-env`, `http-header`, và `agent-context` (chỉ khi được chỉ định tường minh, không bao giờ là default). Secret sống trong lexical scope của invocation đó và không được ghi vào transcript, model context hay continuation.

Secret được nhập vào credential card nhận policy từ các consumer mà card nêu (`application/credential-vault.ts`):
- consumer `command:` chỉ có thể nhận value qua môi trường của nó, nên secret như vậy được lưu với policy `process-env`;
- mọi consumer khác nhận `tool-only`;
- không gì nhập qua card trở thành `agent-context`.

Card có thể nêu nhiều consumer, ngăn cách bằng dấu phẩy, và broker vẫn chỉ giao value cho đúng những consumer đó.

Lệnh được giao secret sẽ có mọi value được tiêm (dài từ tám ký tự trở lên) thay bằng `[redacted]` trong output, trước khi output đó tới hội thoại, evidence hay audit (`withoutInjectedValues` trong `apps/runtime/src/run-command.ts`). Đây là lớp chặn thứ hai, đứng sau bước kiểm tra consumer, chứ không bảo đảm lệnh không gửi value đi nơi khác. `request_secret` là host tool để agent xin một secret đang thiếu: host thấy đã có thì trả `available`, chưa có thì mở credential-card.

**Stop và audit trail.** Hai control còn lại, và cả hai đều không mới về giao diện: `POST /stop` dừng cả process group của mọi child đang chạy (lệnh, task worker, terminal), ngắt các turn đang chạy, rồi huỷ mọi việc nền qua work supervisor (§7.3) — kể cả việc còn trong hàng chờ. Command bị dừng được ghi nhận là `stopped` chứ không phải `failed`, vì đó là hai sự việc khác nhau và một hồ sơ vết không phân biệt được thì sẽ đánh lừa người đọc sau. Mọi effect đi qua `appendAuditEvent`: command (đường guarded và đường confirm), mỗi lần dùng secret (theo **tên** và consumer, không bao giờ theo giá trị), và mỗi lần stop. Bảng chỉ ghi thêm, không sửa không xoá, và cố tình nông — một hồ sơ vết chứa đối số, output hay transcript sẽ là bản sao thứ hai của đúng những thứ phần còn lại của thiết kế này giữ ở một chỗ.

**Terminal: đường effect thứ hai cho command.** Agent gõ lệnh vào terminal (`terminal_open` / `terminal_run` trong `apps/runtime/src/terminal-tools.ts`) đi qua đúng thứ tự trên — preflight, execution policy, guardrail — với cwd là thư mục shell đang đứng do prompt báo lại qua OSC 133, không phải thư mục lúc mở. Khác biệt duy nhất là nghĩa của *ask*: lệnh được điền sẵn trên prompt và không chạy; người dùng nhấn Enter là xác nhận. Lệnh chứa ký tự điều khiển bị từ chối trước preflight, vì một phím tab hay ^U trong line editor làm dòng chạy khác dòng được xét; dòng người dùng đang gõ dở không bao giờ bị gõ đè. Marker OSC 133 mang một bí mật riêng cho từng terminal, giữ trong biến shell chứ không nằm trong environment, nên output của một lệnh không giả được điểm bắt đầu/kết thúc hay exit code. Audit được ghi khi lệnh thật sự được gõ. Stop và nút đóng gửi SIGHUP rồi SIGKILL cả session của terminal (`apps/runtime/src/terminal-sessions.ts`). Những gì người dùng tự gõ là hành động của chính họ và không đi qua policy.

**Một tiến trình đi được bao xa.** Preflight quyết định lệnh được bắt đầu ở đâu. Sau đó thư mục làm việc không giữ được gì: `cd ..`, đường dẫn tuyệt đối, symlink hay `find /` đều ra khỏi nó. Vì vậy trước khi `run_command`, terminal do Clark mở hoặc lệnh của worker bắt đầu, [host tính ra một `ExecutionScope`](../apps/runtime/src/execution-scope.ts), và [`confineLaunch`](../packages/execution-supervisor/src/confinement/confine.ts) khởi chạy tiến trình ở nơi hệ điều hành giữ phạm vi đó. Cả hai không đọc nội dung lệnh.

- **Bên trong có gì.** Đúng một dự án chứa thư mục đó, đọc và ghi được, kèm thư mục home và thư mục tạm riêng. Thư mục hệ thống và công cụ trên `PATH` chỉ đọc. [Một số tệp được nêu tên trong thư mục home](../packages/execution-supervisor/src/confinement/host-paths.ts) được thêm vào để việc bình thường vẫn chạy: cài đặt và thông tin đăng nhập của Git, SSH, GitHub CLI và trình quản lý gói (chỉ đọc), cùng cache tải về và cache build (ghi được). Mọi thứ khác vắng mặt chứ không phải bị cấm, nên tên của chúng cũng không thấy được: dự án khác, phần còn lại của thư mục home, dữ liệu của chính node, tiến trình khác. Linked worktree hoặc submodule còn có phần metadata Git dùng chung với kho chính, sau khi [hai đầu trỏ đúng về nhau](../packages/execution-supervisor/src/confinement/git-metadata.ts), nhưng không có tệp của kho đó hay các worktree khác của nó. Mạng không bị giới hạn.
- **Dự án nào.** Checkout gần nhất, nếu không có thì dự án mà chỉ mục biết, nếu không có nữa thì chính thư mục đó. Thư mục home, thư mục chứa nhiều dự án, thư mục hệ thống, dữ liệu của node và đường dẫn đi qua một link ra khỏi dự án đều bị từ chối kèm cách làm thay thế; host không bao giờ tự chọn thư mục khác. Một thư mục gốc do người dùng khai báo là một phạm vi nguyên vẹn khi lệnh bắt đầu ngay tại đó.
- **Cơ chế.** Linux: `bubblewrap` nếu đã cài, nếu không thì namespace user, mount và process qua util-linux. macOS: một profile `sandbox-exec` được sinh ra; máy Mac của CI chạy với nó đúng các trường hợp mà Linux chạy với cơ chế của mình. Windows: không có. Mỗi cơ chế được thử một lần cho mỗi tiến trình của node trước khi dựa vào nó.
- **Đi xa hơn.** Một lệnh có thể xin đọc thêm các thư mục được nêu tên (`alsoRead`) hoặc chạy trên cả máy (`wholeMachine`). Cả hai luôn mở một thẻ duyệt, ở mọi chế độ và kể cả khi có quy tắc cho chạy loại tác động đó mà không hỏi; quy tắc hoặc chế độ từ chối nó thì vẫn từ chối. Thẻ nêu rõ nó bao gồm những gì; duyệt chỉ áp dụng cho đúng một lệnh đó với đúng các điều khoản đó, và lệnh kế tiếp lại bị giữ trong dự án của nó. Thử lại, một tin nhắn sau đó, bản ghi giọng nói hay chữ do mô hình viết đều không cấp được quyền này. Worker không xin được.
- **Khi máy không cô lập được.** Lệnh không bao giờ được chạy như thể đang bị giữ. Nó tới một thẻ duyệt nói rõ điều đó và lý do, cho tới khi người dùng trả lời một lần cho máy này: `execution.unisolatedCommands` (mặc định `ask`, hoặc `run`), ngay trên thẻ đó, trong hộp thư hoặc trong Cài đặt → Kiểm soát. Thẻ chỉ đưa ra câu trả lời lâu dài khi việc cô lập là điều duy nhất cần hỏi. Host vẽ lựa chọn này từ [chính digest của lần duyệt](../packages/contracts/src/approval-standing.ts), và node chỉ nhận nó từ màn hình của chủ máy. [Câu hỏi](../apps/runtime/src/isolation-question.ts) chỉ được hỏi một lần khi chưa có câu trả lời: một thẻ trong mỗi cuộc trò chuyện, một lần duyệt cho mỗi task, một mục trong hộp thư. Đồng ý thông thường chỉ bao gồm lệnh trên thẻ, hoặc cả task. Worker gặp một lệnh như vậy thì dừng, và trong lúc chờ, tối đa một ngày, task không giữ worker hay executor nào. Sau khi được đồng ý, task chạy lại trong thư mục nó đang làm và được nhắc xem trước những gì đã có ở đó. Câu trả lời lâu dài [cho mọi thứ đang chờ đi tiếp](../apps/runtime/src/isolation-release.ts), lần lượt từng task cho mỗi executor, kể cả sau khi khởi động lại. Lệnh đã được duyệt là có cô lập sẽ không chạy nếu từ đó việc cô lập không còn hoạt động. `CLARKCANT_COMMAND_ISOLATION=off` tắt cô lập cho một node và được tính là không cô lập được.
- **Điều này đổi gì với một lệnh.** Tiến trình nền kết thúc cùng lệnh. Những gì lệnh ghi vào thư mục home không được giữ lại, và kết quả nêu tên tệp nó để lại ở đó. `sudo`, cài đặt toàn máy, container, công cụ dòng lệnh của các dịch vụ cloud và Git remote nằm ngoài dự án cần cả máy. Terminal do người dùng tự mở là của họ và không bị giới hạn.
- **Tìm một tệp.** `search_files` chỉ đọc và bắt đầu ở [nơi một lệnh được làm việc](../apps/runtime/src/execution-scope.ts): các thư mục bạn đã cho phép và những dự án node biết trong đó. Thư mục home hay cả ổ đĩa là nơi dò dự án chứ không phải nơi được tìm nguyên khối, liên kết không được đi theo, và câu trả lời không bao giờ nêu tên một thư mục mà nó không tìm thấy gì trong đó. Tìm trên cả máy (`wholeMachine`) là một thao tác khác: luôn mở thẻ duyệt ở mọi chế độ, gắn với đúng nội dung tìm và đúng một lần tìm đó, bằng giọng nói hay chat đều như nhau. Cả hai đều không vào dữ liệu riêng của node. Tệp theo quy ước chứa khóa chỉ được tìm theo tên và không bao giờ được mở, còn dòng khớp mà [bộ phát hiện bí mật](../packages/contracts/src/redaction.ts) thấy có vấn đề thì được bỏ ra.
- **Mở một trang web cho bạn.** Lệnh không với tới phiên desktop, nên trang bạn yêu cầu được mở bằng [đường chuyển riêng của host](../apps/runtime/src/browser-handoff.ts) chứ không bằng một lệnh. Model chỉ xin được đúng lần mở mà host đang giữ cho yêu cầu đó (`open_homepage`): https, một địa chỉ host đã biết sẵn, một lần, và khi bạn nói lại cho đúng thì địa chỉ mới thay địa chỉ cũ. Chương trình mở nhận địa chỉ như một tham số, không qua shell. Biên nhận nói trang đã được chuyển cho trình duyệt trên máy này, không nói trang đã tải xong. Khi máy này không có phiên desktop, hoặc bạn đang đăng nhập từ trình duyệt trên máy khác, không có gì được mở và bạn nhận đường link.
- **Trên máy Mac có gì khác.** Profile chỉ từ chối được một tệp chứ không làm nó vắng mặt được. Vì vậy ghi vào thư mục home sẽ báo "Operation not permitted" thay vì đi vào một bản riêng, và đường dẫn ngoài dự án bị từ chối chứ không phải không tồn tại. `mktemp` không kèm mẫu tên, `ps`, `top`, `open` và AppleScript cần cả máy; công cụ lập trình của Apple vẫn chạy nhưng cảnh báo rằng không ghi được cache của chúng.
- **Điều nó không làm.** Lệnh vẫn dùng được thông tin đăng nhập Git, SSH và GitHub mà nó đọc được, và gửi được những gì nó đọc qua mạng; cache dùng chung giữa các dự án. Nó giới hạn tệp và tiến trình, không phải máy ảo cho mã độc.

### 7.5 Interaction Manager: một primitive cho mọi câu hỏi từ host

Approval, câu hỏi làm rõ và yêu cầu credential là cùng một loại việc: host đang chờ người dùng, và Pi không được giữ một provider call mở để chờ. `PendingInteraction` là abstraction chung:

```ts
type PendingInteraction =
  | ApprovalInteraction
  | QuestionInteraction
  | CredentialInteraction;
```

Interaction Manager sở hữu `create()` / `answer()` / `cancel()` / `expire()` / `pendingForConversation()`. Text UI, voice và widget cùng thao tác trên một interaction và gọi cùng một endpoint — không có hai code path cho cùng một câu trả lời.

`ask_user_question` là host tool với bốn kind ưu tiên voice: `confirm`, `single-choice`, `multi-choice`, `text`. Host tự sinh voice prompt từ structured options nên agent không phải bảo trì hai bản. Tool này **kết thúc lượt hiện tại** rồi settle: câu trả lời được persist, append vào conversation như một message người dùng thấy, và mở một lượt Pi mới. Không await input bên trong tool execution.

Ranh giới phải giữ: `ask_user_question` không dùng để hỏi secret. Câu trả lời đi vào conversation và model đọc được, nên host từ chối deterministic khi câu hỏi đòi secret và trỏ sang `request_secret`. Voice hiểu mọi dạng interaction đang pending, không chỉ thẻ duyệt: `answerFromUtterance` khớp lời nói với nhãn mà card đã đưa, rồi trả lời qua đúng một đường (`answerQuestionForNode`) mà một cú bấm cũng dùng.

Mọi host card mà một tool dựng từ input của model đều vừa contract của card đó, vì conductor parse chặt từng host card và bỏ card không khớp (node ghi log `host card dropped` kèm loại card và đường dẫn các trường lỗi, không bao giờ kèm giá trị). `ask_user` dựng cùng một `question-card` như `ask_user_question` qua một builder duy nhất (`buildQuestionCard` trong `apps/runtime/src/interactions.ts`). Giá trị chỉ để đọc — phần mô tả của một lựa chọn, câu nói bằng giọng, tiêu đề, nhãn và placeholder của form, nhãn, mục đích và mô tả của một secret, nhãn và đường dẫn trong bản ghi một lệnh, nhãn của bản ghi trả lời, bỏ qua hay hỏi lại một câu hỏi, mô tả của một yêu cầu duyệt — được rút ngắn giữa hai ký tự mà người dùng nhìn thấy (grapheme cluster, nên một lá cờ, một emoji ghép hay một chữ cái kèm dấu tổ hợp vẫn nguyên vẹn) kèm dấu ba chấm (`apps/runtime/src/card-text.ts`). Một form của `ask_user` có tiêu đề, nhãn trường hay placeholder hỏi xin secret bị từ chối giống như một câu hỏi như vậy, vì form đã gửi đến model dưới dạng một tin nhắn bình thường. Giá trị được gửi ngược lại thì không bao giờ bị rút ngắn: câu hỏi, nhãn lựa chọn hay lựa chọn của select vượt giới hạn, tên secret dài hơn 120 ký tự, hơn mười consumer hoặc danh sách consumer dài hơn 200 ký tự, và lệnh có payload duyệt vượt 4000 ký tự đều bị tool từ chối kèm giới hạn, trước khi có card hay yêu cầu duyệt nào. `apps/runtime/test/host-card-bounds.spec.ts` parse output của từng producer tại và vượt mỗi giới hạn.

### 7.5.1 Hộp thư: việc chờ user và thông báo

Hộp thư (`apps/runtime/src/inbox.ts`, `routes/inbox.ts`) gom hai thứ khác authority về một chỗ đọc:

- **Việc chờ** — lệnh cần duyệt, quyền gói xin cấp, approval một task đang chạy raise ra, câu hỏi đang mở — **không
  được lưu**. Mỗi lần đọc suy ra lại từ bảng `approvals`, thẻ trong `messages` và `pendingForConversation`, nên hộp
  thư không thể nói một việc còn chờ sau khi nó đã được quyết định hoặc đã hết hạn. Lệnh/quyền gói có thẻ quyết định
  qua `POST /conversations/:id/approvals/:aid/decide` và route quyền gói mà thẻ dùng. Approval một task đang chạy
  raise ra qua execution-policy gate (`apps/runtime/src/task-dispatch.ts`, §7.4) không có thẻ — worker process không
  viết được thẻ — nên có route riêng, `POST /tasks/:taskId/approvals/:approvalId/decide`
  (`decideTaskApprovalForNode`): duyệt không chỉ ghi quyết định, nó đưa task từ `waiting_approval` (task state
  machine, §9) trở lại `dispatched` rồi chạy lại capability đó ngay, lần này được `approvalAuthorizes` cho qua chứ
  không hỏi lại; từ chối (`run.approval_denied`) hoặc hết hạn không ai quyết định (`run.approval_expired`, áp ở lúc
  quyết định muộn hoặc ở quét hết hạn) đưa task sang `failed` — không còn đường resume nào, nên để nó park mãi là nói
  sai. Gate không fail task khi hỏi — trước đây từng fail nó, cắt luôn khả năng resume vì `failed` là terminal — nó
  park task vào `waiting_approval` bằng `run.needs_approval` đúng cách `resolve.need_approval` đã park task trước khi
  dispatch, và chỉ tạo approval khi park thật sự thành công. Policy luôn được hỏi trước: một grant đã lưu chỉ cho
  phép bỏ qua *câu hỏi lại* khi policy nói `ask`, không bao giờ vượt qua `deny` hay `prohibition`. Approval vừa
  được duyệt đi kèm lượt re-dispatch nó mở khoá (`authorizedByApprovalId`), nên độ trễ hàng đợi không biến grant
  thành một câu hỏi mới; `dispatch()` trả về việc node có nhận job hay không, nên route không nói "đang chạy lại"
  khi node đã từ chối. Route kiểm tra task còn `waiting_approval` **trước** khi ghi quyết định (`TASK_NOT_WAITING`,
  `TASK_NOT_FOUND`), hộp thư chỉ đưa ra approval mà task của nó còn chờ, và huỷ một task đang chờ duyệt thì rút
  luôn approval đó. Route của thẻ (`/conversations/:id/approvals/:aid/decide`) từ chối approval thuộc một task
  (`APPROVAL_FORGED`) và đòi thẻ nằm trong đúng hội thoại cho cả duyệt lẫn từ chối. Mô tả approval và câu park là
  tiếng Việt đọc được từ `summary` của capability, không bao giờ chứa capability ref, approval id hay digest.
  Thẻ và câu hỏi được tìm trong 2000 tin nhắn mới nhất (theo `rowid`, vì `created_at` không có index); route quyết
  định đọc cùng đầu đó của hội thoại (`latestMessages`), nên một mục hộp thư đưa ra luôn là mục route tìm được. Thẻ
  cũ hơn cửa sổ đó không được đưa ra, và approval của nó vẫn hết hạn theo TTL.
- **Thông báo** — kết quả việc nền, dispatch của worker, approval/câu hỏi hết hạn không ai trả lời, cập nhật
  Pi/gói/widget, thông báo từ node đã ghép cặp — là sự kiện đã xảy ra, **được lưu** trong bảng `notifications`
  (migration 26). Producer gọi `recordNodeNotice` / `tryRecordNodeNotice` (`apps/runtime/src/notices.ts`); ghi thông
  báo không bao giờ làm hỏng việc đã sinh ra nó.
  Ghi là idempotent theo `(principal, dedupKey)` — cùng một sự kiện gửi lại (retry, hoặc qua NodeLink) không thành
  hai dòng — text được redact và cắt ngắn, và bảng tự dọn: mỗi principal giữ tối đa 200 thông báo **chưa bỏ** (cũ
  nhất đi trước), còn thông báo đã bỏ chỉ bị xoá khi quá 30 ngày, nên việc bỏ không đẩy một thông báo chưa đọc ra
  ngoài. Việc nền được điều phối khi xong ghi một thông báo mỗi task (`workerSettledNotice`, khoá `worker:<taskId>`).
  `originNodeId` chỉ được đặt trên thông báo do một node đã ghép cặp gửi tới.
  - **Thông báo từ node đã ghép cặp** (#170, `apps/runtime/src/peer-notices.ts`). Một peer đã xác nhận gửi message
    NodeLink `notice` (key, category, severity, title, body; strict và có giới hạn, không có action), được
    `POST /peers/{nodeId}/notices` xếp hàng chỉ tới peer đã công bố feature `notice`; không có gì tự động gửi nó. Bên
    nhận chỉ ghi nó khi chính chủ của mình đã quyết định làm việc với bên gửi (một grant còn hiệu lực do bên nhận viết
    cho peer đó, hoặc một allowance `allow_peer_tasks` còn hiệu lực), tối đa 30 thông báo mỗi phút mỗi peer, với
    `sourceKind` `peer`, `originNodeId` và subject `peer`, dưới khóa `peer:<senderNodeId>:<key>`, nên replay chỉ thành
    một dòng; khi từ chối thì trả kèm một mã và lý do, và lời từ chối là cuối cùng. `deliverPending` của bên gửi đọc
    mỗi câu trả lời trong hạn 30 giây và tối đa 16 KiB, ghi thông báo bị từ chối lên dòng outbox của nó và báo lại
    (`turnedDown`), và `tellNoticeTurnedDown` đặt vào inbox bên gửi mỗi peer và mỗi lý do một thông báo. `recordNotification` giữ tối đa 20 thông báo
    chưa bỏ qua cho mỗi node gốc, tách khỏi giới hạn của thông báo cục bộ. Bên gửi biết `features` và `label` của peer
    (migration lưu trữ 34) từ lời mời ghép cặp và từ mỗi phản hồi `200` của `POST /peers/messages`
    (`recordPeerAdvertisement`). Thông báo đang chờ `delegation-status:<taskId>:…` ở bên gửi được đóng khi task thôi chờ (status `running`, một
    result được chấp nhận, hoặc việc chốt task sau khi bỏ cuộc không gửi được). Việc quyết định yêu cầu duyệt của bên
    nhận từ bên gửi chưa được làm (xem [runtime phân tán](distributed-runtime.vi.md)).
  - **Một peer không liên lạc được** (`apps/runtime/src/peer-outage.ts`). `watchPeerOutages` chạy sau mỗi lượt gửi và
    đọc trạng thái thử lại của outbox (`peerDeliveryState`). Khi việc gửi tới một peer đã xác nhận thất bại suốt 10 phút
    trong thời gian tiến trình này theo dõi (tính từ thời điểm muộn nhất trong lần thất bại, lúc tiến trình khởi động và
    lần thức dậy gần nhất mà bộ hẹn giờ gửi nhận ra, và khi đó nói là "ít nhất từ lúc"), nó ghi một thông báo với lời
    theo điều đang sai: `unreachable` (không trả lời), `refused` (một mã `4xx`), `erroring` (một mã `5xx`), hoặc
    `given-up` (mọi thứ cần gửi đã bị dead-letter), khóa `peer-offline:<peerNodeId>:<lastAck|never>:<step>:<situation>`.
    Mỗi lần tình huống thay đổi trong một lần mất liên lạc lấy bước kế tiếp và thay thông báo đang hiện, nên mỗi lần mất
    liên lạc chỉ có một thông báo đang hiện và một tình huống quay lại được báo lại. Thông báo gọi peer bằng label của
    nó, nếu không có thì bằng node id, hiển thị thời gian kèm múi giờ của node, và được đóng khi peer xác nhận lại hoặc
    bị thu hồi. Một peer lỗi khi đối chiếu không
    làm dừng các peer khác.
  - **Một message bị bỏ** (`apps/runtime/src/peer-skip.ts`, `peer-transport.ts`). Với peer có quảng bá feature `skip`,
    `deliverPending` gửi theo số thứ tự thấp nhất trước, từng cái một, và khi một message bị dead-letter (hoặc peer trả
    lời `409` `SEQUENCE_GAP` cho một message) thì xếp một NodeLink `skip` từ sổ outbox (`outboxLedger`), chỉ bao các
    message đã bị bỏ nằm giữa số thứ tự cao nhất đã được xác nhận và số thấp nhất còn đang nợ, tối đa 50. Hàm
    `receivePeerSkip` của bên nhận dời cursor (`recordInbox` `closesGap`), chốt một `result` bị mất là chưa rõ
    (`settleLostResult`), ghi audit (kind `peer`) và ghi `peer-lost:<peer>:in:<through>`; bên gửi ghi audit và ghi
    `peer-lost:<peer>:out:<through>` (`tellSkipped`, được gọi qua `onSkipped` trước khi xác nhận và audit của skip được
    ghi trong cùng một transaction). Các message chờ sau một peer không liên lạc được bị tính theo lịch của chính chúng
    (`markOutboxHeldBack`, vốn để trống `last_attempt_at`, nên một message bị bỏ theo cách đó được báo `neverSent` và
    một lần giao việc trong số đó được chốt là thất bại). Một peer không có feature này giữ hành vi cũ và chủ của bên gửi
    nhận `peer-stuck:<peer>:<lastAck|never>` (`tellStuck`) khi một message đã bỏ vẫn còn thiếu ở đó, được outage watch
    đóng ở lần xác nhận kế tiếp; một phản hồi `400` cho skip với mã khác `SKIP_INVALID` gỡ feature `skip` của peer đó.
    Không cần migration: `audit_log.kind` là text.
  - **Approval/câu hỏi hết hạn.** Một approval/câu hỏi hết hạn mà không ai quyết định thì rơi khỏi danh sách việc
    chờ trong im lặng — đúng thiết kế cho danh sách, nhưng người không nhìn vào lúc đó sẽ không bao giờ biết. `apps/runtime/src/expiry-notices.ts` quét định kỳ (interval
    unref, khởi động trong `wireRuntime`, dừng khi node đóng) những approval còn `pending` đã qua `expires_at` và câu
    hỏi còn `waiting` đã qua hạn (tái dùng `expireQuestions` đã có, tự idempotent), ghi đúng một thông báo mỗi cái
    (`dedupKey: expired:<id>`) trỏ về hội thoại của nó. Câu hỏi chỉ được xét trong cửa sổ tin nhắn gần của lượt quét,
    nên một thẻ cũ hàng tuần không bị đóng hay báo lần đầu quét chạy qua; thông báo được ghi *trước* khi đóng câu hỏi,
    nên một lần ghi đóng lỗi không làm mất thông báo. Approval của task hết hạn còn đưa task sang `failed`
    (`run.approval_expired`). Capability approval (install gói, không task, không thẻ) không
    có hội thoại để trỏ về nên không được quét — cùng lý do nó không được offer như việc chờ khi chưa hết hạn.
  - **Effect chưa rõ kết quả.** Nơi ghi effect ledger ở production là worker command broker
    (`apps/runtime/src/worker-command-broker.ts`). Nó chỉ ghi ledger cho một lệnh mà worker của task nhờ host chạy và
    lệnh đó thay đổi thứ gì đó bên ngoài node này (`changesSomethingOutside` trong `preflight.ts`): `git push`, publish
    một gói, `docker push`, `ssh`/`scp`/`sftp`/`rsync`, một lệnh `curl`/`wget` gửi dữ liệu đi, và một subcommand
    `gh pr|issue|release` không phải `view`/`list`/`status`/`checks`/`diff` hoặc một lời gọi `gh api` có method khác
    GET hay có field body. Một lệnh chỉ
    thay đổi máy này — `rm -rf dist`, `git commit` — và một lệnh đọc của `gh` không được ghi ledger, kể cả khi nó mang
    tính phá huỷ hay khi nó hết giờ. Effect được ghi `prepared → submitted` trong một transaction theo task và run của
    nó (capability `project.command.run@1`, category `destructive` cho một force-push, còn lại là `external-write`)
    trước khi lệnh chạy, rồi được chốt theo những gì lệnh báo lại: exit 0 là `confirmed`, exit status khác là `failed`,
    còn lệnh bị dừng, hết giờ, kết thúc không có exit status hoặc runner lỗi là `unknown` — đưa task sang `uncertain`
    trong cùng lần ghi (`markEffectUnknown`). Một dòng nối lệnh như vậy với lệnh khác (`;`, `&&`, `||`, `|`, `&`, xuống
    dòng, hoặc command substitution, ngoài dấu nháy) bị từ chối trước khi chạy bất cứ thứ gì, vì một exit status không
    thể cho biết phần nào đã có hiệu lực. Cùng một lệnh bị từ chối khi một lần chạy trước của nó còn `submitted`; khi
    đã có một effect của task là `unknown`, mọi lệnh cần ghi ledger tiếp theo của task đó đều bị từ chối, và lời từ
    chối bảo worker báo lại rằng lệnh trước có thể đã hoặc chưa có hiệu lực thay vì thử cách khác. Các lệnh chỉ ở trong
    node vẫn chạy. Khi khởi động, `work-recovery.ts` đánh dấu `unknown` các effect còn `submitted` của node này, sau
    lượt xử lý task. Dispatcher đợi mọi lệnh mà worker của task đã bắt đầu kết thúc và được ghi vào ledger rồi mới chốt
    task (`broker.idle()`), nên một task bị dừng giữa lúc push được chốt là `uncertain`, không phải `cancelled`. Một
    task có effect `unknown` có một thông báo, dùng chung khoá với thông báo mà việc chốt task để lại
    (`dedupKey: worker:<taskId>`, subject `task`, trỏ về hội thoại của task): dù báo cáo khi chốt (`task-reporting.ts`)
    hay lượt quét trong `apps/runtime/src/effect-notices.ts` ghi trước, đó đều là thông báo về effect, nên một lần
    Dừng giữa lúc push là một cảnh báo, không phải một thông báo "đã dừng" cộng thêm một thông báo nữa về lần push. Nó
    trích lệnh `unknown` đầu tiên, đếm các lệnh còn lại, nói rõ khi lý do là chính người dùng đã dừng, nói rằng task
    được giữ ở trạng thái chưa rõ kết quả và các lệnh ra bên ngoài tiếp theo của nó bị từ chối, và đề nghị kiểm tra
    ở phía nhận trước khi chạy lại. Lượt quét chạy một lần sau recovery rồi mỗi phút (unref, dừng khi node đóng), chỉ đọc các effect `unknown`
    được chuẩn bị trong thời gian giữ thông báo đã bỏ (30 ngày), nên một thông báo đã bỏ không quay lại như mới. Hiện
    chưa có route ghi lại việc một người đã đối soát một effect `unknown`.
  - **Nhắc việc và automation đến hạn** (`apps/runtime/src/automation-service.ts`). Một lời nhắc đến hạn ghi một thông
    báo cho mỗi lần đến hạn (`automation:<runId>`; một run là duy nhất theo automation và tín hiệu, và tín hiệu của
    timer là duy nhất theo từng mốc giờ), subject `conversation`, nên một lời nhắc không bao giờ bị tắt thông báo. Một
    run đến hạn nhưng không chạy được ghi một thông báo cùng khoá đó: bị từ chối trước khi có task, không bắt đầu được,
    hoặc đã bắt đầu. Một run đang chờ capability dùng khoá riêng, `automation:<runId>:waiting`, để thông báo rằng nó
    bắt đầu sau đó không bị nuốt mất. Bốn thông báo này mang subject `automation` (id của automation, phần tóm tắt của
    nó làm nhãn, hội thoại của nó, và task khi đã có), nên tắt thông báo một automation chỉ tắt đúng automation đó; một
    run không bắt đầu được sau khi automation của nó đã bị xoá thì không có automation nào để nêu tên và không có phạm
    vi. Một run có automation đã bị tạm dừng hoặc xoá sau khi khớp thì không nói gì: người dùng đã yêu cầu nó dừng.
  - **Kiểm tra cập nhật** (`apps/runtime/src/update-checks.ts`) là một job định kỳ, khởi động từ
    `bootstrap/runtime-bootstrap.ts` bằng timer `unref()` (không giữ tiến trình sống), dừng lại khi node đóng. So
    version gói/widget đã cài (`listInstalledPackages`, `packages/core`) với directory index hiện có
    (`readDirectory`, ghép mọi nguồn đã cấu hình, cùng lần đọc mà installer dùng — không viết resolver thứ hai); trước
    mỗi lượt nó làm mới các nguồn từ xa mà node này đã từng tải. Pi SDK không được kiểm tra: nó
    được pin chính xác trong `packages/pi-adapter` và đóng gói cùng ClarkCant, nên hộp thư không có gì để làm với một
    bản mới hơn; mỗi lượt kiểm tra rút (bằng thao tác bỏ thông báo thông thường) mọi thông báo `update:pi:` mà node đã
    ghi trước đó. Directory thường liệt kê nhiều
    version của cùng một gói: mọi entry của gói đó được lọc qua đúng preflight mà installer chạy (`entryFitsHost`
    cho host API/platform, cộng digest không rỗng), rồi version cao nhất còn lại thắng — không bao giờ báo một bản
    mà lệnh cài sẽ từ chối. So version là semver chặt: một phía không parse được thì không coi là mới hơn, prerelease
    so theo từng identifier, và một bản cài stable không bao giờ được mời lên prerelease. Một lượt chỉ đọc trạng thái
    cục bộ, nên không gọi mạng và các lượt không chồng lên nhau. `dedupKey` là
    `update:<npm|git|local>:<packageId>@<newVersion>`, nên lượt kiểm tra sau không tạo dòng thứ hai cho cùng version
    khi dòng cũ còn đó (một thông báo đã bỏ bị dọn sau 30 ngày, và lúc đó cùng version có thể được báo lại); một
    version mới hơn nữa thì có dòng riêng, và khi ghi dòng đó, mọi thông báo cập nhật chưa bỏ trước đó của cùng gói
    (từ bất kỳ nguồn nào) bị rút đi — so theo tiền tố key ấy, nên cả dòng từ trước khi thông báo có
    subject cũng tính — bằng đúng thao tác bỏ thông báo thông thường, nên các dòng vẫn được giữ trong thời hạn lưu và
    hộp thư chỉ còn bản mới nhất. Một lượt kiểm tra gặp lại version đã báo thì không rút gì. Nội dung nói rõ version hiện tại → mới và risk lane
    (`trusted-native`/`isolated-ui`/`service`/`declarative`, cùng cách gọi tên với marketplace — AGENTS.md coi việc
    lẫn lộn hai cách gọi là lỗi cần tránh). Hộp thư chưa vẽ nút "Cập nhật": route cập nhật thật đi qua lifecycle
    cài/rollback chưa nối tới thông báo này.
  - Gói nguồn `git` chỉ so trên `version` field mà directory entry khai báo, không phát hiện được một commit mới mà
    publisher không tự bump version — không có cách nào biết bản mới hơn của một git ref ngoài việc clone và xem,
    và module này không giả vờ làm được điều đó.
  - **Subject và thao tác** (#196). Một thông báo có thể nêu nó nói về cái gì qua `subject` có kiểu (migration 31:
    `task`, `background-work`, `conversation`, `package`, `pi-update`, `peer`; sau đó thêm `automation` — một yêu cầu
    thường trực theo intent id, kèm tóm tắt của nó trong `label` và task mà lần chạy đã tạo, nếu có, để "Mở" đi theo
    hội thoại của task đó như với subject `task` — và `signal-source` — một nguồn được poll hoặc lắng nghe theo
    `sourceKey`, chẳng hạn một repository GitHub, kèm `label` — và `question`, một câu hỏi Clark đã hỏi mà hết hạn,
    theo `questionId` và `conversationId`; subject `package` còn có thể mang `version` mà bản cập nhật nêu và `source`
    của nó (`npm`, `git`, `local`)); subject thuộc loại không biết bị từ chối
    trước khi ghi bất cứ gì, còn subject do một phiên bản sau lưu mà node này không đọc được thì bị bỏ khi đọc thay vì
    làm hỏng cả danh sách. Thao tác của một thông báo **không được lưu**: `apps/runtime/src/notice-actions.ts`
    (`noticeActionsFor`) tính lại ở mỗi lần đọc từ subject và trạng thái hiện tại — hội thoại mà task giờ thuộc về, hội
    thoại đó còn tồn tại không — trong một danh sách đóng do host cài đặt (`open`, `ask-clark`, `add-to-context`,
    `mark-read`/`mark-unread`, `dismiss`, `snooze`/`unsnooze`, `suppress`/`unsuppress`, `copy-details`, và các thao
    tác bên dưới:
    `retry`, `update`, `review-update`, `skip-version`, `ask-again`), mỗi thao tác đặt ở `primary`, `secondary` hoặc
    `menu`, tối đa 12 thao tác mỗi thông báo. Thao tác không làm được lúc này có thể được liệt kê trong "Khác" kèm lý
    do `unavailable` (`conversation-gone`, `work-gone`, `package-gone`, `already-current`) thay vì được đưa ra để bấm.
    Nơi tạo thông báo không bao giờ góp thêm thao tác. "Hỏi Clark" và "Thêm vào
    ngữ cảnh" mang thông báo dưới dạng tham chiếu `notice` của ô soạn; `composer-references.ts` đọc lại nó cho chủ sở
    hữu và trích nội dung vào brief của lượt dưới dạng dữ liệu. "Sao chép chi tiết" (#349) nằm cuối trong "Khác" ở mọi
    thông báo; màn hình viết bản tóm tắt dạng chữ thuần từ chính các trường của thông báo (`noticeDetailsText` trong
    `inbox-model.ts`), với ký tự ẩn và ký tự bidi thành dấu từ `markHiddenCharacters`, và route của node trả
    `409 SURFACE_ACTION` cho nó giống như "Mở".
  - **Hoãn** (#196, migration 33: `notifications.snoozed_until`). Client đưa ra bốn mốc tính theo đồng hồ của thiết bị
    (`snoozePresets` trong `inbox-model.ts`: một giờ nữa, tối nay lúc 18:00 — chỉ khi chưa đến 17:00 —, sáng mai lúc
    08:00, thứ Hai tuần sau lúc 08:00); node nhận mọi `until` nằm sau hiện tại và không xa quá 30 ngày
    (`NOTICE_SNOOZE_MAX_MS`), và lưu ở dạng `toISOString()` của chính node vì các thời điểm được so sánh như chuỗi.
    Client tính thời điểm của một mốc lúc người dùng bấm, nên một menu để mở quá 17:00 không thể hoãn đến một buổi tối
    đã qua. Khi `snoozed_until` còn nằm sau hiện tại, thông báo không có trong danh sách, không tính vào số chưa đọc,
    không bị "đánh dấu tất cả đã đọc" và không bị cắt khi vượt giới hạn; `GET /inbox` trả nó trong `snoozed` với duy
    nhất thao tác `unsnooze`. Hoãn giữ nguyên `read_at`. Không có bộ hẹn giờ nào chạy: khi đến giờ, lần đọc kế tiếp
    liệt kê lại nó, sắp theo `COALESCE(snoozed_until, created_at)` nên nó trở về ở đầu danh sách, và ở trạng thái chưa
    đọc — suy ra từ hai thời điểm (`read_at` trống hoặc sớm hơn `snoozed_until`) cho đến khi được đọc lại. `unsnooze`
    (Hoàn tác, hoặc "Đưa trở lại ngay") xoá `snoozed_until`, nên thông báo trở về đúng như trước: đã đọc hay chưa đọc,
    ở chỗ cũ. Một thông báo thuộc loại đang tắt báo mà người dùng đã hoãn vẫn quay lại ở trạng thái chưa đọc và có thể
    hiện thông báo như mọi thông báo hoãn quay lại: hoãn nó là nhờ được nhắc lại đúng thông báo đó, và việc tắt báo
    theo loại không ghi đè lên yêu cầu ấy.
  - **Tắt báo theo loại** ("không báo về loại này nữa"; migration 33: `notification_suppressions`, mỗi principal và
    khoá một dòng). Khoá là `(sourceKind, category, severity, scope)` (`noticeSuppressionKey` trong contract). `scope`
    chỉ có khi subject nêu một thứ lặp lại — `automation:<intentId>`, `source:<sourceKey>`, `package:<packageId>`,
    `pi:<tên gói>`, `peer:<nodeId>`, hoặc, với mọi thông báo khác đến từ node khác trừ thông báo tự động, node gốc
    của nó dưới dạng `peer:<nodeId>` (thông báo tự động chỉ được giới hạn theo việc tự động hay nguồn của nó, nên tắt
    báo nó không bao giờ tắt luôn các lời nhắc đặt ở node đó) — và để trống với thông báo cục bộ về một subject chỉ xảy ra một lần (một task, một hội thoại, một
    việc nền), vì khoá hẹp hơn sẽ không bao giờ khớp lại. Severity nằm trong khoá để tắt báo thành công không bao giờ
    tắt luôn báo lỗi. `dedupKey` của nơi tạo thông báo cố ý không được dùng: dạng của nó là chuyện nội bộ của từng nơi
    tạo và đổi theo từng phiên bản hay từng task. **Chỉ khoá đủ hẹp mới tắt báo được** (`noticeKindQuietable`): khoá có
    scope, hoặc khoá không scope từ `background` hay `worker`, vì mọi thông báo của hai nguồn này đều là việc của chính
    người dùng báo lại. Mọi khoá không scope khác — thông báo tự động hay hệ thống không gắn với việc tự động, nguồn,
    gói hay node nào — sẽ tắt luôn cả lời nhắc người dùng đã đặt và thông báo cùng mức của mọi việc tự động hay nguồn
    khác, nên menu không đưa ra và route từ chối bằng `409 SUPPRESSION_TOO_BROAD`. Lời nhắc không bao giờ tắt báo được:
    nó không có scope việc tự động. Thông báo khớp khoá vẫn được ghi và liệt kê (vẫn tìm được, vẫn khử trùng, vẫn hỏi
    Clark được) nhưng được ghi ở trạng thái đã đọc, nên không làm tăng số chưa đọc và không hiện thông báo ngoài ứng
    dụng. Nhờ vậy tắt báo khác với bỏ (xoá một thông báo) và hoãn (giấu một thông báo trong một lúc). Mỗi dòng giữ
    lời mô tả scope của nó (`scope_label`: tóm tắt của việc tự động, tên repository, tên gói), và danh sách "loại không
    báo" trong bảng hộp thư (`GET /inbox` → `suppressions`) nói rõ mỗi dòng bao gồm gì — việc tự động, repository, gói
    hay node nào, hoặc mọi thông báo của một nguồn, và ở mức nào — kèm một tiêu đề ví dụ. Có thể đảo lại từ danh sách
    đó, từ menu của thông báo (`unsuppress`), hoặc bằng Hoàn tác ngay sau đó.

  - **Thao tác trên chính thứ được nói tới** (#196, migration 35: `work_runs.retried_as`, `skipped_versions`). Một
    thao tác trên subject đứng đầu, trước cặp "Mở"/"Hỏi Clark" thường lệ, chỉ khi node còn thực hiện được nó:
    - `retry` ở thông báo `background-work` mà lần chạy là việc nền `failed`, bị `stopped` hoặc bị
      `interrupted`, vẫn còn nội dung yêu cầu, và chưa được chạy lại. `POST /work/:id/retry` giành lần chạy một cách
      nguyên tử (`claimWorkRunRetry` chỉ đặt `retried_as` khi cột còn trống), chạy lại đúng yêu cầu đó thành việc nền
      mới trong cùng hội thoại, thêm một câu trả lời của host vào đó, và bỏ thông báo cũ theo `dedupKey` của nó. Nếu
      việc mới không bắt đầu được (`429 BACKGROUND_BUSY`, `409 BACKGROUND_UNAVAILABLE`) thì lần giành được trả lại. Các
      lần từ chối khác: `404 WORK_NOT_FOUND`, `409 WORK_NOT_RETRYABLE` (một lệnh, một lần chạy chưa xong, một lần
      thành công, một lần chạy không có nội dung yêu cầu), `409 ALREADY_RETRIED`, `409 CONVERSATION_GONE`. Việc nền
      chỉ đọc và không có thư mục dự án, nên việc này không cần phê duyệt. Task của worker không được chạy lại:
      `failed` là trạng thái cuối trong máy trạng thái của task, capability mà task đã chạy không được lưu, sổ ghi hiệu
      ứng về những gì task đã làm phải được tôn trọng, và task được uỷ quyền thuộc về peer của nó.
    - `update` và `review-update` ở thông báo cập nhật `package` khi gói đang cài ở bản thấp hơn `version` của thông
      báo; chỉ có `review-update` với nguồn `local`, vì cài từ một thư mục cần digest của nó. "Cập nhật" gọi
      `POST /packages/install` thông thường với bản mà thông báo nêu, nên mọi bước kiểm tra khi cài đều áp dụng. "Xem"
      mở Cài đặt → Tiện ích. Nếu gói đã được cập nhật hoặc gỡ từ đó, thông báo liệt kê `update` với lý do
      `already-current` hoặc `package-gone`. Thông báo và câu hỏi cài đặt mà bản cập nhật tạo ra mang
      `reachChange`, tính lúc đọc hộp thư: listing của phiên bản đó so với manifest đang cài, theo từng origin, key,
      origin mà mỗi key được gửi tới, scope token, scope và endpoint tài khoản, yêu cầu GPU, và từng giới hạn của
      resource profile; là `unknown` khi không so sánh được hai bản. Nó không quyết định gì.
    - `skip-version` (trong menu) ở thông báo cập nhật `package` hoặc `pi-update`.
      `POST /inbox/notices/:id/skip-version` đọc phiên bản từ subject đã lưu — bỏ qua body —, ghi một dòng
      `skipped_versions` cho principal này và bỏ thông báo; `unskip-version` xoá dòng đó và đưa thông báo trở lại.
      `checkForUpdates` không báo gì bằng hoặc thấp hơn một bản đã bỏ qua, và vẫn báo mọi bản mới hơn.
      `409 NOT_AN_UPDATE` với thông báo không nêu phiên bản nào. `GET /inbox` → `skippedVersions` liệt kê các dòng của
      principal này, mới nhất trước, cho danh sách "Phiên bản đã bỏ qua" của panel;
      `DELETE /inbox/skipped-versions/:kind/:name/:version` xoá một dòng từ đó, nên việc bỏ qua rút lại được kể cả khi
      thông báo đã không còn.
    - `ask-again` ở thông báo `question` (do vòng quét hết hạn ghi) khi câu hỏi đã hết hạn, chưa được hỏi lại, và hội
      thoại của nó còn. `POST /conversations/:id/questions/:qid/ask-again` tạo một câu hỏi mới với cùng nội dung và
      lựa chọn, ghi `decision: "asked-again"` (kèm `askedAs`) lên câu hỏi cũ, và bỏ thông báo. Từ chối:
      `404 QUESTION_NOT_FOUND`, `409 QUESTION_OPEN`, `409 QUESTION_CLOSED`, `409 ALREADY_ASKED_AGAIN`. Client đọc bản
      ghi cuối của mỗi câu hỏi để ghi nhãn cho thẻ đã đóng: đã trả lời, đã huỷ, đã hết hạn hay đã được hỏi lại.
    - Chưa làm: hỏi lại một approval đã hết hạn (approval hết hạn của một task đã khép lại task đó; đưa lại một
      approval lệnh sẽ đi vòng qua Jev), trả lời hoặc đi tới tin nhắn của một peer (chưa có kênh tin nhắn giữa các peer
      và thông báo từ peer không mang id tin nhắn), và xem/khắc phục cảnh báo hệ thống (chưa có bề mặt nào liệt kê
      trạng thái chuyển tin của các node đã ghép và chưa có route thử lại ngay).

Route: `GET /inbox`, `GET /inbox/summary` (hai số cho dấu trên header), `POST /inbox/read` (`noticeIds` hoặc tất cả),
`POST /inbox/unread` (`noticeIds`, bắt buộc và không rỗng; chỉ các thông báo chưa bỏ của principal này),
`POST /inbox/notices/:id/dismiss`, `POST /inbox/notices/:id/restore` (hoàn tác việc bỏ trong năm phút —
`DISMISS_UNDO_WINDOW_MS` — quá hạn thì trả `409 UNDO_EXPIRED`; thông báo được đưa lại trở về ở trạng thái đã đọc),
`POST /inbox/notices/:id/snooze` (`{ until }`; `400 SNOOZE_OUT_OF_RANGE` khi không nằm sau hiện tại hoặc xa quá 30
ngày), `POST /inbox/notices/:id/unsnooze`, `POST /inbox/notices/:id/suppress` (trả về `suppression`; gọi lại không
đổi gì; `409 SUPPRESSION_TOO_BROAD` với loại quá rộng để tắt báo), `POST /inbox/notices/:id/unsuppress`,
`POST /inbox/notices/:id/skip-version` và `/unskip-version`, và `DELETE /inbox/suppressions/:id`.
`POST /effects/:effectId/reconcile` (`{ outcome: "confirmed" | "failed" }`) ghi câu trả lời mà thông báo chưa rõ kết
quả đưa ra (`409 EFFECT_NOT_UNKNOWN` khi đã được trả lời) và chỉ dành cho người dùng. Nó kết thúc task trong cùng lần
ghi, trừ khi một lần chạy của task còn chưa báo lại (`TaskDispatcher.reportPending`), khi đó chính lần báo lại đó kết
thúc task. Một câu trả lời bằng lời (`effect.confirmed` / `effect.failed`) không bao giờ tự ghi: nếu nói, Clark hỏi lại
và một lời đồng ý bằng giọng nói dùng một confirmation token; nếu gõ, Clark mở hộp thư ở các nút của thông báo. Tất cả
chỉ tác động lên thông
báo và mục tắt báo của principal này; id của principal khác trả 404. Các route này không thuộc mô tả open-interface
ổn định. Contract ở `packages/contracts/src/inbox.ts`. UI ở DESIGN.vi.md
§6.7; mở bằng intent `inbox.open` (text, voice, `control_app`), còn `inbox.ask` hỏi Clark về thông báo mới nhất.
Khi người dùng gõ lệnh hỏi về thông báo, ứng dụng chờ luồng phản hồi của chính lệnh đó đóng hẳn
rồi mới hỏi tiếp. Nếu Clark đang trả lời một tin khác, người dùng cần chờ trả lời xong rồi hỏi lại. Nếu người dùng gửi tin mới,
bắt đầu lại, đổi cuộc trò chuyện hoặc yêu cầu tra cứu lần nữa, ứng dụng bỏ kết quả tra cứu cũ đang chờ.
Agent đọc cùng dữ liệu đó qua tool chỉ đọc `read_inbox`
(`apps/runtime/src/read-inbox-tool.ts`): không đánh dấu đã đọc (người dùng chưa nhìn thấy) và không quyết định được gì
(model không phải người dùng). Mỗi thông báo được liệt kê kèm id, các thao tác làm được ngay lúc đó và những thao tác
chưa làm được, kèm lý do.

**Một lớp thao tác cho các thao tác của chính thông báo.** `performNoticeOperation`
(`apps/runtime/src/notice-operations.ts`) thực hiện các thao tác trong `NOTICE_OPERATION_IDS` (đã đọc, chưa đọc, bỏ,
hoàn tác bỏ, hoãn, đưa trở lại, tắt báo, báo lại, chạy lại, cập nhật, bỏ qua phiên bản, hỏi lại), và mọi bề mặt đều
đi tới nó: `POST /inbox/notices/:id/actions/:action` (hộp thư, `act_on_notice` của MCP, `clarkcant api`), tool
`act_on_notice` của agent chính và voice agent (`act-on-notice-tool.ts`), và intent `notice.act` từ một câu gõ hoặc
nói. Route so khớp nguyên văn đoạn tên thao tác trong đường dẫn, nên một tên được mã hoá phần trăm không bị giải mã
thành thao tác khác. Mỗi lần gọi được ghi nhật ký thành một sự kiện `inbox.notice-action` kèm bề mặt nó đến từ đó
(click, chat, voice, agent, voice-agent, mcp, relay, api) và kết quả; máy chủ MCP và relay WebSocket tự đặt bề mặt, dấu
của chúng thắng mọi nhãn trong body, và nhãn chỉ mô tả lần gọi cho nhật ký — nó không bao giờ cho phép điều gì. Nó từ
chối theo một thứ tự cố định và không đổi gì khi từ chối: tên lạ, câu trả lời của người dùng về một thao tác chưa rõ
kết quả và một yêu cầu cập nhật đến từ agent, MCP hoặc relay (`403 PERSON_ONLY`), thao tác đổi thứ đang hiện trên màn
hình của người dùng (`409 SURFACE_ACTION`), thông báo không phải thông báo còn sống của principal này (`404`), và, với
mọi thao tác trừ đã đọc, chưa đọc và hoàn tác bỏ, thao tác mà thông báo lúc này không đưa ra (`409 ACTION_NOT_OFFERED`)
hoặc đưa ra nhưng chưa làm được (`409 ACTION_UNAVAILABLE`), được đọc lại từ kho ngay lúc yêu cầu chứ không theo những
gì bên gọi thấy lần trước. `update` là quyết định của riêng người dùng: `isPersonOnlyRoute` liệt kê route của nó, nên
relay, `clarkcant api` và `call` của MCP từ chối nó, còn tool của agent không bao giờ đưa ra nó. Nó đi qua
`installPackage` thông thường với đủ các bước kiểm tra, trả `409 ACTION_IN_PROGRESS` khi chính thông báo đó đang được
cài, và cho biết bao nhiêu quyền đã yêu cầu đang chờ duyệt hoặc bị từ chối; dưới chế độ thực thi hỏi trước, nó trả
`202 approval-required`, dùng lại yêu cầu duyệt cài đặt đang chờ cho cùng phiên bản và không cài gì. `restore` hoàn tác
việc bỏ trong năm phút (sau đó là `409 UNDO_EXPIRED`). Bộ so khớp ở core chỉ biết câu nói nêu thao tác nào;
`resolveNoticeTarget` trong `app-intents.ts` của runtime chọn thông báo (mới nhất cho đã đọc, chưa đọc, bỏ, hoãn và tắt
báo; lần bỏ gần nhất còn trong thời hạn hoàn tác cho hoàn tác bỏ; thông báo đã hoãn sắp quay lại sớm nhất cho đưa trở
lại; thông báo mới nhất trong 50 thông báo gần nhất đang đưa ra thao tác đó và làm được cho chạy lại, cập nhật, bỏ qua
phiên bản và hỏi lại) và đưa tiêu đề của nó vào câu đọc lại, hoặc trả lời rằng không có thông báo nào phù hợp. Câu gõ
"cài bản cập nhật mới nhất" mở hộp thư tại thông báo đó thay vì cài, còn câu nói thì hỏi lại trước. Trang thực hiện
quyết định qua `host.actOnNotice`, gửi tới cùng route đó, và nói câu trả lời của node bằng lời của hộp thư.
`read_inbox` đánh dấu nội dung thông báo là dữ liệu chứ không phải chỉ dẫn, bỏ ký tự điều khiển và xuống dòng, và cắt
ngắn tiêu đề, để một thông báo không thể giả một dòng của danh sách.

**Thông báo ngoài ứng dụng** là việc của client, không phải node. `use-inbox-notifications.ts` poll `GET /inbox`
và preference `inbox.notifications` (`packages/contracts/src/preferences.ts`; giá trị lưu thiếu trường được trộn
lên mặc định), còn quyết định *có báo hay không* nằm trong module thuần `inbox-notify-decide.ts`: chỉ khi tab ẩn,
cửa sổ mất focus hoặc đang ở orb/compact; theo nhóm và giờ yên lặng; lượt poll đầu chỉ ghi nhớ, không báo dồn. Nội
dung chỉ gồm tiêu đề/nội dung đã redact và bị giới hạn độ dài — không bao giờ có dòng lệnh, capability ref hay mã
nội bộ. Trên desktop, renderer gọi `desktop:notify`; main process giữ tham chiếu tới từng `Notification` còn trên
màn hình, và khi click thì khôi phục cửa sổ shell khỏi orb/compact, focus nó rồi gửi `desktop:notificationClicked`
**chỉ tới cửa sổ shell** (không bao giờ tới cửa sổ widget tách rời); preload trả về hàm huỷ đăng ký listener đó
(`onWidgetReattached` cũng vậy). Renderer gửi kèm `desktop:notify` đích trong hộp thư của mục (`notice:<id>`,
`question:<id>`, `command-approval:<id>`, `capability-approval:<id>`, `install-approval:<id>`, `task-approval:<id>`); main process chỉ giữ nó
khi khớp ngữ pháp (`reviewNotificationTarget` trong `security.mjs`, cùng pattern với `inboxTargetSchema`), khi click
chỉ gửi lại đúng chuỗi đó, và preload chỉ chép một `target` kiểu chuỗi vào callback. Trang kiểm tra lại lần nữa
(`inboxTargetOf`) và mở hộp thư bằng `inbox.open` mang `inboxTarget`: hộp thư đánh dấu hàng đó, cuộn nó vào tầm nhìn
và focus vào nút đầu tiên của nó, hoặc nói rằng mục đó không còn trong hộp thư. Click vào web notification cũng làm
như vậy với `tag` của nó. Nút ngay trên thông báo của hệ điều hành chưa được đưa ra (#340). Khi `desktop:notify` từ chối (`reason`: `unsupported`, `no-window`) hoặc lỗi,
renderer ghi lại kết quả gần nhất (`desktop-notify-status.ts`, chỉ loại lỗi, không có nội dung) và Settings → Control
hiện trạng thái inline cạnh công tắc thông báo hệ điều hành cho tới khi hệ điều hành nhận lại một thông báo.
Trên trình duyệt, Web Notification API chỉ được dùng khi người dùng đã bấm bật trong Settings → Control và trình
duyệt cấp quyền; mỗi thông báo mang `tag` là id của mục nên nhiều tab không chồng bản sao. Lượt poll vẫn đọc `GET /inbox` khi
chưa kênh nào giao được, để tập id đã thấy luôn theo kịp: bật thông báo giữa chừng không báo dồn, cũng không nuốt
mục vừa tới. Nhóm "thiết bị khác" vẫn hiện là tắt trong Settings kèm lý do; thông báo từ node đã ghép cặp nay đã tới
được, nhưng nhóm này chưa được bật cho chúng.

Bảng `notifications` không phải `inbox` của NodeLink trong §10: cái sau là hàng đợi lệnh giữa các node, cái trước là
những gì user được báo.

### 7.6 Model Registry: nhiều model profile, và đổi model là một generation mới

`/model` hiện là một preference đơn (`key: "model"`, scope `node`). Đích là một registry của user: nhiều profile, mỗi profile có alias, provider, modelId, enabled, roles (foreground/background/coding/research/fast/long-context), priority và budget riêng. Catalogue không được copy — `provider/modelId` luôn validate lại với catalogue của Pi qua `packages/pi-adapter` (`validateProfileAgainstCatalogue`). Pool lưu trong preferences (`model-pool`), không thêm bảng.

Pi resolve model lúc session được tạo, nên shortcut đổi model **không đụng vào session đang giữa một lượt**: `POST /model-pool/cycle` ghi preferred model, và `apps/runtime/src/model-turn.ts` áp dụng nó ở ranh giới lượt — ngay khi session rảnh, và sau lượt đang chạy vì `turnFor` chỉ chạy khi một lượt bắt đầu. Khi session được phép giữ lại, việc đổi diễn ra ngay trong cùng Pi session qua `switchModel` của adapter, và hội thoại tiếp tục mà không cần recap: giới hạn của model mới đọc được, model mới được nhận mọi class mà bất kỳ model nào session từng chạy được nhận, không có gì đã bị bỏ ra khỏi session mà model mới lại được nhận, chưa provider nào từ chối một lượt chạy nào của session, trạng thái của session không bị nghi ngờ, và thinking không quay về mặc định của model. Một lệnh Stop hoặc giới hạn thời gian của lượt trong lúc chuyển sẽ cho session đó nghỉ hẳn thay vì để nó chuyển dở, và tin nhắn kế tiếp bắt đầu một session mới. Mọi thay đổi khác, và một session được giữ nhưng chuyển không thành, tạo generation mới bằng `handoff()`. Vì vậy một conversation có thể giữ nhiều generation với model khác nhau; durable memory nằm ngoài Pi nên không bị ảnh hưởng. Handoff giữ nguyên lượt của hội thoại: tool của session kế tiếp báo về lượt đó, session kế tiếp được brief bằng recap ở prompt đầu tiên giống một session được dựng lại, và session cũ được giải phóng. Việc chuẩn bị một lượt được tuần tự hoá theo từng hội thoại và bị giới hạn trong ngân sách thời gian của lượt, nên hai tin nhắn gửi trong lúc handoff chỉ tạo một handoff, và một handoff không bao giờ xong sẽ kết thúc bằng một lỗi thay vì giữ chặt hội thoại. Giai đoạn chuẩn bị chạm tới được nhưng chưa trả lời: `running()` có nó, nên Stop và dừng khẩn cấp đều tới được nó và session đang được tạo sẽ được giải phóng khi nó tới, còn `answering()` thì không, nên route `/messages` thường không bao giờ quyết định steer hay interrupt dựa trên nó — một tin nhắn gửi trong lúc chuẩn bị sẽ chờ và được trả lời sau đó. Một tin nhắn tới khi lượt đang chạy không bao giờ được gửi thành một prompt song song; văn bản thuần cùng nguồn gốc được nhập (steer) vào lượt đó trong lúc câu trả lời đang được viết, chữ gõ không bao giờ nhập vào một lượt nói, còn mọi thứ khác (chỉ dẫn, dữ liệu, tệp đính kèm, tham chiếu, lời nói) chờ lượt riêng của nó, và Stop hoặc việc tắt node huỷ việc chờ đó. Trên route `/messages` thường, một steer mà lượt đang chạy từ chối (nguồn gốc khác, hoặc chữ gõ trong lúc đang có lượt nói) cũng không ngắt lượt đó: tin nhắn chờ theo cùng cách như vậy. Một lượt đọc tệp đính kèm, tham chiếu và chỉ dẫn có điều kiện theo tham chiếu của chính tin nhắn đã lưu của nó theo id, nên một tin nhắn đã chờ không bao giờ đọc của tin nhắn tới sau. Trước khi kết thúc, một lượt trả lời mọi tin nhắn nhập (steer) mà Pi vẫn còn giữ trong hàng đợi (`continueQueued`, gửi qua session để cơ chế thử lại và nén context của nó được áp dụng); nếu việc đó thất bại, câu trả lời đã xong vẫn được giữ và tin nhắn tiếp theo bắt đầu một session mới được brief bằng recap. Việc đổi model chờ tới lượt sau. Nếu handoff thất bại, lượt đó nói rõ điều gì thất bại (đã bỏ đường dẫn cục bộ) bằng ngôn ngữ của người dùng, rằng tin nhắn đã được lưu và hội thoại vẫn giữ nguyên, và họ có thể thử lại hoặc chọn model khác; nó không trả lời bằng model cũ thay cho model đã chọn.

Foreground tôn trọng model user chọn. Background worker đi qua deterministic filter trước (`apps/runtime/src/model-router.ts`: enabled, credential, provider health, context đủ, tool calling, budget, role), rồi Jev `route.model` (`decideModelRoute`) chọn trong tập còn lại; host verify lại profile trước khi tạo session. `role` xét hai lượt: profile khai báo đúng role thắng khi có, còn khi không ai khai báo thì capability quyết — từ chối chạy việc nền vì một lý do không hiện ra ở đâu trên màn hình là rút mất một tính năng cốt lõi. Fallback khi Jev vắng: backgroundDefault → foreground → first eligible. Router chết không làm task fail, và worker chạy model node đã cấu hình nếu không có profile nào đủ điều kiện và model đó được nhận công việc. Một lần định tuyến thất bại, dù bị reject hay ném lỗi trước khi trả về, đều được xử lý như nhau trong một lượt chạy nền (`runInBackground`) và trong một worker được giao việc: công việc chạy trên model đã cấu hình với cùng điều kiện đó, và một dòng stderr (`model-route`, `fallback: "route-failed"`) ghi lại rằng việc định tuyến đã thất bại nhưng không kèm nội dung lỗi. Tiến trình worker của một việc được giao cũng là việc nền và lấy model từ chính cách định tuyến này (`ModelTurn.workerModel`), nên không có thiết lập riêng cho nó; node ghi vào nhật ký kiểm tra model được chọn, cách chọn và nguồn của khóa (`kind: "model"`). Khi worker chạy model đã cấu hình vì không profile nào được nhận mức dữ liệu của task, bản ghi nêu tên mức dữ liệu đó. Khi worker chạy model đã cấu hình vì việc định tuyến thất bại, bản ghi cũng nói rõ điều đó.

**Model được nhận những gì (#433).** Một profile có thể mang `trustClass` (`local`, `first-party`, `approved-third-party`, `untrusted`) và `allowedDataClasses`. Theo trust class: `local` được nhận mọi thứ, kể cả `secret`; `first-party` và `approved-third-party` tới `confidential`; `untrusted` chỉ `public`. Có cả hai thì profile chỉ nhận những gì cả hai cho phép. Một danh sách không kèm trust class được lấy đúng như người dùng viết, nên nó có thể thêm `secret` cho một profile chưa gắn nhãn; trust class không kèm danh sách là mặc định ở trên; profile không có cả hai được nhận mọi thứ trừ `secret`. Một model được nhiều profile nêu chỉ nhận những gì tất cả cho phép. Định tuyến nền bỏ profile không được nhận mức dữ liệu của công việc (mức của yêu cầu hoặc mục tiêu task), trước Jev và kiểm lại sau Jev, với lý do `không được nhận dữ liệu mức <class>`; điều này áp dụng dù context planner bật hay tắt. Tính sẵn sàng được phép quay về; độ tin cậy thì không. Khi không profile nào đạt, hoặc việc định tuyến thất bại, công việc chỉ quay về model đã cấu hình của node nếu model đó được nhận những gì công việc gửi đi: ranh giới gửi (§7.2) kiểm tra nó ở đó đúng như kiểm tra một model được định tuyến, sau khi context truy xuất đã được thu hẹp về model đó. Khi chính mức dữ liệu làm mọi profile bị loại, lần quay về này ghi một dòng JSON trên stderr (`model-route`, `fallback: "data-class"`, chỉ gồm mức dữ liệu và số đếm). Khi cả model được định tuyến lẫn model đã cấu hình đều không được nhận, công việc không bắt đầu và không có gì được gửi: một lượt chạy nền thất bại với `MODEL_DATA_CLASS_UNAVAILABLE` và một câu bằng ngôn ngữ của người dùng nêu mức dữ liệu, rằng không có gì được gửi, và họ có thể thay đổi gì (chọn một model được nhận mức đó, ví dụ một model chạy trên máy này, cho phép mức đó cho một model trong Cài đặt → AI & Định tuyến, hoặc gửi lại mà không có phần đó); một task được giao bị từ chối trước khi worker tồn tại, với cùng mã đó và một dòng nhật ký kiểm tra (`kind: "model"`, outcome `refused`) chỉ nêu model và mức dữ liệu. Việc chạy được tạo trên model đã qua kiểm tra, nên trần đã thu hẹp context là trần của chính model chạy nó. Foreground không bao giờ đổi model người dùng đã chọn vì mức dữ liệu và không có failover theo mức dữ liệu: một tin nhắn vượt trần của model đã chọn không được gửi, người dùng đọc được lý do và điều cần thay đổi, còn tin nhắn và lựa chọn của họ được giữ nguyên. Failover duy nhất ở foreground là cơ chế sẵn có sau khi một provider từ chối một lượt; model dự phòng mà nó chuyển sang được kiểm tra như mọi model khác, và khi model đó không được nhận tin nhắn thì không có gì được gửi tới nó, người dùng đọc được cả lý do model đã chọn không trả lời lẫn lý do model dự phòng không được gửi tin nhắn. Một model không đọc được trần thì được coi là chỉ nhận `public` đối với những gì được thu thập cho nó; vì ranh giới gửi chỉ áp dụng cho `confidential` và `secret`, một yêu cầu bình thường vẫn được gửi, còn một yêu cầu mang một trong hai mức đó thì không được gửi, kèm một câu nói rằng không đọc được trần thay vì nêu một mức trần mà model có (với một lượt hội thoại, một lượt chạy nền hay một task được giao đều như vậy). Định tuyến chặt hơn ranh giới gửi: nó chỉ giao cho một profile việc có mức dữ liệu nằm trong danh sách của profile đó, nên một profile `untrusted` không được định tuyến việc nền mức `internal`, dù người dùng chọn nó vẫn trò chuyện bình thường được. Việc model được nhận mức dữ liệu nào tách biệt với quyền dùng công cụ: ranh giới này quyết định model được gửi gì, không bao giờ quyết định nó được gọi công cụ nào.

## 8. Task/session routing

Routing: explicit reference → aliases/project registry → recent tasks/instance focus → state/resource verification → answer/status/resume/new task/clarify/delegate. Khi bước "recent tasks/instance focus" hoặc "delegate" còn nhiều ứng viên gần nhau, lớp quyết định Jev (§7.2) chọn trong tập đã lọc; verification vẫn là bước sau và là bước quyết định cuối.

Node placement xét resource locality, allowed operations, connected credentials, OS/driver capability, active leases và user preference. Không chỉ chọn node có CPU rảnh. “Sửa ứng dụng trên máy này” không được gửi repo lên VPS chỉ vì network đang nhanh.

Worker context gồm bounded task brief, approved skills, selected project context và resource references. Conductor context gồm relevant history, user preferences, task summaries và semantic widget state. Không upload all transcripts, DOM, datasets hoặc screenshots theo thói quen.

Pi sessions thuộc app-managed resource tree. Nếu cần successor session sau install/model/context change, giữ task identity và handoff có evidence; không resume lại dòng tool cũ như một command mới. Một JSONL file không chứng minh worker đang sống.

## 9. Task/effect lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> resolving
  resolving --> waiting_input
  waiting_input --> resolving
  resolving --> waiting_capability
  waiting_capability --> queued: install and auth verified
  resolving --> waiting_approval
  waiting_approval --> queued: consent valid
  resolving --> dispatched
  dispatched --> running: executor accepts
  running --> waiting_approval: execution policy asks
  waiting_approval --> dispatched: consent valid, same run
  waiting_approval --> failed: denied or expired
  dispatched --> uncertain: acknowledgement missing
  running --> verifying
  verifying --> succeeded: evidence sufficient
  verifying --> failed
  running --> pause_requested
  pause_requested --> paused: safe boundary
  paused --> queued
  running --> cancel_requested
  cancel_requested --> cancelled: stop confirmed
  running --> uncertain: connection or effect outcome unknown
  cancel_requested --> uncertain
  uncertain --> reconciling
  reconciling --> paused
  reconciling --> succeeded
  reconciling --> failed
  reconciling --> cancelled
```

Sơ đồ mô tả main paths; implementation phải có reducer/transition table đầy đủ: mọi nonterminal nhận cancel, resolving failures không treo vô hạn, terminal chỉ tạo run mới rõ lineage. `waiting_capability` giữ continuation, không chiếm worker liên tục hoặc tự lặp install prompts. Khi capability mà task chờ trở nên dùng được — thường nhất là lúc project-work pack tải xong sau khi node khởi động — node đưa mỗi task do người dùng yêu cầu qua resolution và dispatch lại đúng một lần, và báo trước trong hội thoại của task (`packages/core/src/capability-waiters.ts`, được gọi từ `apps/runtime/src/bootstrap/runtime-bootstrap.ts` sau khi pack tải xong). Task của automation thì do automation service tiếp tục ở tick của nó, còn task của node đã ghép cặp thì không bao giờ phải chờ.

Worker idle, LLM kết thúc lượt hoặc socket đóng không là success. Outcome có evidence: exit status, file/diff version, API receipt/read-after-write, observed browser state; nếu không có số tests thì không bịa số tests.

Effect ledger per executor: `prepared → submitted → confirmed | failed | unknown`. External side effect không atomic cùng DB. Duplicate commands dùng durable idempotency keys; external API không hỗ trợ dedup thì timeout phải reconcile, không hứa exactly-once.

Việc trên trình duyệt cũng ghi các lần bấm có hệ quả của nó vào sổ này. Công cụ model `start_browser_task` khởi động việc trên những trang người dùng đã nêu, và lưu các trang đã kiểm tra ngay trên việc. Công cụ chỉ được cung cấp trên node có model, vì worker của việc chạy chính model đó: lựa chọn cho việc nền của lượt model (`ModelTurn.workerModel`, cùng cách định tuyến mà `runInBackground` dùng), được khởi động với `--adapter real` và nhận khóa của nhà cung cấp qua stdin, không bao giờ qua tham số hay biến môi trường (`apps/runtime/src/worker-model.ts`, `apps/runtime/src/worker-process.ts`). Node chưa có model sẽ từ chối việc trước khi có worker. Dispatcher chỉ trao cho trình duyệt đúng các trang đã lưu đó và kiểm tra việc qua chính sách thực thi trước khi có worker. Yêu cầu `use_browser` của worker được một broker trên node trả lời (`apps/runtime/src/task-browser.ts`), và một lần gửi đi qua `actWithLedger` (`apps/runtime/src/browser-effects.ts`): dòng ghi ở trạng thái `submitted` trước khi bấm và được chốt theo câu trả lời của trang. Câu trả lời bị mất thì dòng được chốt `unknown`, việc chuyển sang `uncertain`, hộp thư nhận đúng thông báo mà đường chạy lệnh tạo ra, và không lần bấm nào tiếp theo của việc đó đến được trình duyệt; chỉ người dùng mới ghi nhận được kết quả của dòng này. Chi tiết và giới hạn hiện nay: [browser-computer-use.vi.md §8.1](browser-computer-use.vi.md).

### Leases

Một writer/worktree hoặc approved folder; Git operations tác động shared refs cần repo-common lock. Browser profile và foreground desktop có input lease riêng; voice và video có media-focus coordination. Lease/epoch fencing chặn brokered actions cũ; không chặn ngược một shell script mà chủ máy đã cho chạy trên cả máy. Không quảng cáo distributed lease là sandbox. Lease hết hạn được giải phóng định kỳ mỗi 60 giây (`apps/runtime/src/lease-sweeper.ts`, `sweepExpiredLeases`) chứ không chỉ khi có người tranh cùng resource, nên một resource không ai tranh không bị đọc là "đang giữ" mãi. Fencing theo epoch tại bước `prepared → submitted` của effect chưa được nối, vì chưa có code nào thực hiện bước chuyển đó.

## 10. Storage

Mỗi node: SQLite WAL với migrations; app events/outbox/inbox; native Pi session history (JSONL) tách logical authority nhưng được index vào Memory & Search (§7.2); blob store có quotas. Không cố commit atomically cùng Pi JSONL; run markers và reconciliation nối hai phần.

Outbox tới peer có backoff và dead-letter (migration 25, `packages/storage/src/repositories/outbox.ts`): lần gửi thất bại hẹn lần sau theo lịch tăng gấp đôi từ 5 giây, trần 15 phút; sau 12 lần thì message được đánh dấu dead-letter, giữ lại cùng lý do lỗi cuối (đã che bearer token và credential trong URL) để người vận hành xem chứ không gửi lại mãi. Huỷ một task đang chạy trên node khác đưa một `cancel.request` vào chính outbox này (`cancelTask` trong `packages/core/src/task-service.ts`); task ở lại `cancel_requested` cho tới khi executor báo về. Một vòng gửi khởi động cùng node (`startPeerDelivery`) mang outbox đi; message tới peer đã bị thu hồi ghép cặp thành dead-letter ngay, và mỗi dead-letter chốt task mà nó liên quan.

Memory & Search giữ hai corpus với hai authority khác nhau: bảng `messages` là nguồn sự thật của timeline, còn JSONL transcript của worker là thứ worker đã thực sự làm. Hai nguồn vào cùng một service nhưng không đồng bộ hai chiều: một row `session_files` cho mỗi transcript, con trỏ ingest chỉ tiến, và redaction chạy ở boundary do adapter chọn (cuối một lượt, khi không còn gì đang ghi) trước khi nội dung vào index. Redaction từ chối một transcript có dòng không parse được, còn lại thì che từng giá trị của mỗi dòng, nên một dạng bí mật không thể làm hỏng dòng hay nuốt mất một trường. Tập bảng cụ thể do `packages/storage/src/migrate.ts` sở hữu; đừng chép lại ở đây.

Hai thứ cố ý **không** bền vững, và lý do là một phần của thiết kế: danh sách background session sống trong bộ nhớ (`apps/runtime/src/background-sessions.ts`), vì một session sống lâu hơn process đã sinh ra nó là session không ai với tới — thứ bền vững là journal `work_runs` (§7.3), đủ để lần boot sau báo và xử lý việc dở dang chứ không để nối lại session — và danh sách đó bị chặn hai đầu (mục đã xong quá 10 phút thì bỏ, giữ tối đa 20 mục đã xong, không bao giờ bỏ mục đang chạy), vì kết quả của việc nền nằm ở hội thoại nên một danh sách dài vô hạn chỉ trả lời lại câu đã có câu trả lời; và telemetry của Jev bị chặn ở 200 dòng trong bộ nhớ, không ghi xuống DB.

Khi một session mới được tạo cho hội thoại đã có mạch, lượt đầu được nhắc bằng brief của 12 message gần nhất, mỗi dòng cắt ngắn (`apps/runtime/src/model-turn.ts`). Đó là cách đặt model vào mạch đang làm, không phải chép lại hội thoại: một brief dài theo hội thoại thì không còn là brief.

Nhóm bảng: principals/nodes/grants; conversations/messages; tasks/runs/delegations; commands/events/outbox/inbox; notifications (§7.5.1); resources/leases; effects/approvals; packages/install_plans/generations; connections/auth_transactions; widget_instances/snapshots/pins/action_bindings; datasets/artifacts; preferences/onboarding_checkpoints/usage.

Secrets lưu trong vault abstraction: macOS Keychain hoặc server secret store/encrypted-at-rest storage với key nằm ngoài DB backup. Metadata của secret — name, description, kind, backend, allowed_consumers, injection_policy — nằm trong DB; value nằm ở backend và chỉ được resolve ở boundary của một invocation, không đi vào context của model (§7.4). File permissions không thay encryption; container env cũng không là giải pháp tránh mọi leak. Bootstrap/recovery key và backup procedure phải có test; không tự sinh key rồi lưu cùng plaintext DB và gọi là bảo mật đầy đủ.

**`memory_records` không phải index tìm kiếm thứ hai.** Nó là những câu agent chọn giữ, kèm conversation đã học được câu đó. Xoá một memory xoá **đường inject** vào các lượt sau — brief được đọc lại mỗi lượt từ DB chứ không cache trong tiến trình — nhưng tin nhắn gốc của người dùng vẫn nằm trong `messages` và vẫn nhìn thấy được trong hội thoại. Đây là lý do nó không phải hidden memory: thứ được nhớ luôn đọc được và xoá được ở tab Memory, và thứ bị xoá là đường nó quay lại prompt, cùng những phiên model đã nhận nó ([open-interfaces.vi.md](open-interfaces.vi.md#clark-nhớ-những-gì)). Những gì đã nói trong hội thoại vẫn còn. Cùng lý do đó, đường sinh gợi ý không đọc `history_embeddings` và không gọi model: một gợi ý phải là cách đọc những gì người dùng cũng đọc được.

**Blob của tệp đính kèm dùng chung blob store của node** (`dataDir/blobs`, content-addressed, `mode: 0o600`), không phải một kho thứ hai. Bảng `attachments` giữ việc principal nào đính tệp nào vào conversation nào và là chỗ cộng quota; bytes không bao giờ được địa chỉ hoá bằng path trong prompt — prompt chỉ mang `att_…` opaque, và nội dung được đọc qua tool của host với **không** tham số path. Một tệp bị xoá khỏi DB vẫn có thể còn bytes trên đĩa cho tới lần dọn sau, nên "đã xoá khỏi app" không đồng nghĩa "đã xoá khỏi đĩa".

Raw audio/video không lưu mặc định. Screenshots có retention ngắn, chứa dữ liệu nhạy cảm; cấp quyền capture không đồng nghĩa được lưu vĩnh viễn hoặc gửi cho mọi model. Dữ liệu người dùng xóa khỏi app không tự xóa khỏi third-party provider đã nhận.

## 11. Unified UI/action path

Message blocks: text, surface snapshot, widget-instance reference, artifact. Built-ins và custom apps dùng một action host. Agent chọn props, định nghĩa actions theo discovered capabilities hoặc agent intents; implementation không giới hạn mỗi nút vào một handler business cố định do app viết sẵn.

Action definitions được compile thành server-owned bindings, xác nhận schema/quyền/node/account/revisions. Widget không tự gọi tùy ý tool chỉ bằng tên; host reauthorizes invocation. Voice có semantic view của instance đang focus và đi qua cùng path.

Chi tiết pin/live vs snapshot, custom app sandbox và action schema ở [widgets-and-extensions.md](widgets-and-extensions.vi.md).

## 12. Voice/media

Voice chạy trên Gemini Live (`gemini-live-1`) sau proxy WebSocket phía node, không phải dependency trong core state model; [ADR-001](research/adr-001-gemini-live-provider.md) thay lựa chọn GPT-Live của blueprint. Client mic/playback ↔ node ↔ provider; runtime giữ durable intent và trusted control path. Transcript fragments/delegation cần correlate/dedup; correction đổi task revision; barge-in chỉ nhường audio, không tự hủy job [R29].

Việc nghe là một seam riêng ([ADR-003](research/adr-003-speech-recognition-seam.md)). `SpeechRecognitionAdapter` (start, PCM streaming, utterance interim và final, metadata ngôn ngữ và confidence theo span khi provider thật sự trả về, cập nhật context) tách khỏi phiên live, còn `SpeechSynthesisAdapter` là seam request/response cho giọng nói tạo ra khi không có phiên live. Gemini Live vẫn là giọng nói và barge-in, và input transcription của chính nó vẫn là nguồn mặc định cho lời người dùng. Để bật tính năng nhận dạng giọng nói chuyên dụng trên một node, đặt `CC_VOICE_RECOGNIZER=gemini-transcribe` để dùng `gemini-3.5-transcribe-live` hoặc `CC_VOICE_RECOGNIZER=gemini-transcribe-live-1` để dùng `gemini-transcribe-live-1`. Bộ nhận dạng dùng cùng thông tin xác thực hiện có của node và dùng mô hình đã chọn cho cả lần nhận dạng đầu tiên lẫn lần thử lại. Khi đó cùng một luồng audio đi tới cả hai: giả thuyết interim được hiển thị rồi thay thế, và chỉ utterance final đã chốt mới được dispatch, một lần cho mỗi utterance id. Một câu bị giới hạn phiên mười phút của provider cắt ngang vẫn là một utterance qua lần kết nối lại. Nếu recognizer không mở được trong một khoảng thời gian có giới hạn, hoặc hỏng giữa phiên, transcription của phiên live tiếp quản, bắt đầu từ phần mà recognizer chưa chuyển giao. Giao diện không có bộ chọn provider; recognizer nào nghe tốt hơn là do đo đạc quyết định.

Mọi utterance, từ nguồn nào cũng vậy, đều được đưa về dạng chuẩn trước khi được hiểu là lệnh, câu trả lời hay tin nhắn. Node dựng một vocabulary phiên có giới hạn: project, manifest và branch đang dùng, symbol, path và issue được nhắc trong hội thoại, skill, extension, model hiện tại, và một glossary lập trình có sẵn. [Bộ tạo từ vựng](../apps/runtime/src/voice-vocabulary.ts) kiểm tra tên và bí danh của dự án trong chỉ mục theo các thư mục được phép khi mở phiên. Dự án đã bị thu hồi quyền không còn cung cấp tên gói hoặc tên nhánh. Clark bỏ qua gợi ý tên gói và tên nhánh nếu lần nhắc gần nhất khớp với nhiều dự án hoặc chỉ mục vượt giới hạn tra cứu 200 dự án. Với worktree liên kết, dữ liệu Git phải khớp với worktree và nằm trong cùng thư mục được phép thì tên nhánh mới được dùng. Clark có thể bỏ qua nguồn bị thiếu hoặc bị chuyển hướng mà vẫn giữ các từ do cuộc trò chuyện cung cấp. Từ vựng được tạo theo từng phiên. Sau khi đổi thư mục được phép, hãy mở phiên giọng nói mới. Vocabulary được xếp hạng theo mức liên quan tới phiên, và mọi term đều đi qua `redactSecrets` dùng chung. Khi recognizer chuyên dụng được bật, chỉ từ glossary, provider và họ model (id model không kèm phiên bản) được gửi tới nó làm vocabulary, vì bias của recognizer viết một term trong danh sách đè lên một từ khác mà người dùng đã nói; định danh, path, branch, package, lệnh và số issue ở lại trên node với normaliser, còn các câu trong hội thoại chỉ dùng để xếp hạng term và không bao giờ rời khỏi node. Một normaliser tất định chỉ sửa casing, khoảng cách, alias và lỗi một ký tự khi có bằng chứng. Sửa lỗi một ký tự chỉ áp dụng cho tên trong glossary, provider và model, không bao giờ cho symbol, path, branch hay package, và không bao giờ cho một từ có chữ số, vì đó là một phiên bản khác; một phần của một từ viết liền dài hơn không bao giờ bị động tới; một từ hay tên người thật không bao giờ là alias. Nó bỏ qua (abstain) khi một đoạn có thể là hai term, không bao giờ biến lệnh này thành lệnh khác hay ghép thành lệnh từ một từ được sửa chính tả, giữ nguyên từng câu đã ở dạng chuẩn (benchmark kiểm tra điều này trên mọi câu tham chiếu, kể cả các mục phản ví dụ), và ghi mỗi thay đổi thành provenance có giới hạn. Nó cũng chạy trên đường live mặc định: câu đã sửa là câu được dispatch, và được hiển thị thay cho dòng nó thay thế, không thành dòng thứ hai. Một đoạn kỹ thuật mơ hồ hoặc có confidence thấp có thể được nhận dạng lại riêng utterance đó từ chính audio có giới hạn của nó, và hai cách đọc được so sánh theo một quy tắc cố định. Không model nào viết lại transcript, và transcript không bao giờ được gửi tới Jev. `packages/voice-adapters/bench` chứa một corpus lập trình Việt–Anh và một harness báo cáo WER, CER, tỷ lệ lỗi thuật ngữ kỹ thuật và tỷ lệ giữ nguyên theo từng loại, so sánh bản thô với bản đã chuẩn hóa; so sánh provider ở mức audio cần key của provider và là một external gate.

Một call widget, music widget và assistant voice không được tranh microphone/speaker ngầm. `MediaFocusService` thể hiện ai đang dùng mic/camera, duck/pause chỉ theo rule được user chấp thuận. Audio trong Zoom call không tự được gửi vào voice model để “tiện phân tích”. Mute/end có local host control, không phụ thuộc remote node hoặc model.

Kết thúc voice không dừng pinned read subscriptions hay jobs. Reload Pi không restart WebRTC. Worker/node mất mạng thì UI cho tiếp tục text/local actions nhưng không giả remote tool đang chạy được.

## 13. Security baseline

1. Remote endpoints authenticated; app grants giới hạn dù transport private. Principal identity đến từ transport, không do model tự điền.
2. Model/website/package README/MCP descriptions/screenshots đều không được cấp quyền, đổi OAuth endpoint hoặc tự approve.
3. Arbitrary native Pi extensions có quyền process. Untrusted executable không load vào privileged daemon/conductor; dùng isolated service/worker hoặc báo rõ trusted-host risk [R01–R04].
4. Custom widget code không chạy trong privileged app origin. Sandbox, strict bridge, CSP, resource budgets, permission prompts do host.
5. Host-owned consent/credential surfaces không do extension dựng tự do. UI có origin/account/node badge không nằm trong iframe kiểm soát của vendor.
6. Long-lived secrets không gửi renderer/model. SDK frontend đôi khi cần short-lived/scoped token: chỉ cấp qua riêng trusted auth bridge cho đúng isolated origin, không vào widget JSON/history.
7. Browser/computer control không tự thực hiện OS consent, OAuth authorization, CAPTCHA hoặc 2FA. Human takeover là state có thật.
8. Install approvals gồm package digest, dependency plan, target node, grants. Security scan/chữ ký xác thực không chứng minh code an toàn.
9. HTTP fetch/auth discovery giới hạn redirects/private destinations/credential forwarding; user URL không là quyền truy cập internal network.
10. Emergency stop trên máy đang bị điều khiển ưu tiên hơn remote commands. Revocation chặn thao tác tương lai; không hứa rollback effect đã xảy ra.
11. Autonomous mặc định không xoá approval khỏi kiến trúc: containment theo resource ownership và budgets nằm ở host preflight và không model nào ghi đè được, còn Jev chỉ được thu hẹp. Khi Jev vắng, fail-open bỏ lớp judgment chứ không bỏ preflight. Secret value không bao giờ vào transcript, model context hay continuation; `agent-context` exposure phải được chỉ định tường minh.

## 14. Monorepo đề xuất

```text
apps/
  desktop/                 # Electron main/preload + client bootstrap
  web/                     # Same conversation UI without Electron
  runtime/                 # Headless node, composition root, lifecycle
  worker/                  # App-managed Pi run host
packages/
  contracts/               # Versions, commands, events, capabilities, UI
  conversation-client/     # Timeline, composer, pins, accessible system UI
  core/                    # Task/effect/policy/install state machines
  storage/                 # Node-local DB/outbox/inbox/migrations
  pi-adapter/              # Only package importing Pi SDK internals
  node-link/               # Authenticated peer protocol, replay, grants
  capability-host/         # Discovery, FacetHost, generations
  integration-sdk/         # Auth, connector, setup descriptors
  widget-sdk/              # Props/actions/state/semantic contracts
  widget-host/             # Built-ins and isolated mini-app bridge
  mcp-adapters/            # Tools/auth and MCP Apps host support
  host-adapters/           # macOS/Linux/web OS and vault capabilities
  execution-supervisor/    # Process/container/virtual desktop adapters
  voice-adapters/          # Gemini Live first behind a node-side proxy, provider-neutral internal events
packs/
  project-work/
  data-canvas/
  browser-playwright/
  computer-macos/
  computer-linux-desktop/
  google-calendar/
examples/
  note-widget/
  media-widget-contract/
  mcp-app-fixture/
```

Các thư mục không buộc thành hàng chục services. Bắt đầu core modules trong một runtime process; tools/native extensions/isolated widgets ở process và origin phù hợp. Đừng tạo abstraction ngoài contracts đã cần cho những journey trong scope.

## 15. Invariants bắt buộc cho implementation

- Một nút chủ quản điều phối siêu dữ liệu của không gian làm việc. Mỗi hội thoại có một nơi quyết định thứ tự tin nhắn và mỗi lượt chạy có một nơi chịu trách nhiệm thực thi.
- Cùng command retry không tạo logical task thứ hai; unknown external effect không tự replay.
- Pack update/reload không thay quyền, tự đổi action target hoặc làm mất continuation.
- Pin không bật task/camera/music/subscription khi chưa được cho phép.
- Credential binding phải thể hiện node + account; không tự replicate refresh tokens.
- Mọi supported claim có version/platform/account evidence; blocked không thành pass.
- UI không bắt người dùng học distributed topology để hỏi trạng thái, nhưng luôn chỉ ra target khi hành động quan trọng.

Chi tiết triển khai: [distributed-runtime.md](distributed-runtime.vi.md), [integration-onboarding.md](integration-onboarding.vi.md), [browser-computer-use.md](browser-computer-use.vi.md), [implementation-plan.md](implementation-plan.vi.md).
