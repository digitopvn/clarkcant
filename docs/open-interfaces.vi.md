# Giao diện mở — API, MCP, WebSocket, CLI

> [English](open-interfaces.md) (mặc định) · Tiếng Việt

Actually you don't need to read this — thật ra bạn không cần đọc tài liệu này: khi node đang chạy, cứ hỏi Clark
(`clarkcant ask "làm sao kết nối Cursor với bạn?"`).

ClarkCant được thiết kế theo tiêu chuẩn mở để bất kỳ ứng dụng bên thứ ba hay công cụ AI nào cũng làm việc được với
cùng một Clark mà người dùng đang trò chuyện. Mọi bề mặt dưới đây đều do một node runtime phục vụ, cùng origin, cùng
bước kiểm tra ai đang gọi, và đều kết thúc ở cùng một gateway handler (`apps/runtime/src/gateway.ts`). Không có stack business
logic thứ hai: một MCP tool, một frame WebSocket hay một lệnh CLI đều là một request tới route mà caller HTTP cũng gọi
được, nên kiểm tra, từ chối và audit trail giống hệt nhau ở mọi nơi.

| Bề mặt | Tiêu chuẩn | Endpoint | Code |
|---|---|---|---|
| REST API | HTTP/JSON, OpenAPI 3.1 | `/openapi.json` | `apps/runtime/src/routes/*` |
| Streaming | Server-Sent Events | `POST /conversations/{id}/messages/stream` | `routes/conversations.ts` |
| Sự kiện | Server-Sent Events, hoặc đăng ký trên `/ws` | `GET /events` | `routes/events.ts`, `node-events.ts` |
| MCP | Model Context Protocol, Streamable HTTP | `POST /mcp` | `routes/mcp.ts` |
| MCP (stdio) | Model Context Protocol, stdio | `clarkcant mcp` | `apps/cli/src/cli.ts` |
| WebSocket | frame JSON, `clarkcant.ws.v1` | `/ws` | `apps/runtime/src/api-socket.ts` |
| CLI | – | `clarkcant` | `apps/cli` |
| Discovery | JSON | `/.well-known/clarkcant.json` | `apps/runtime/src/open-interfaces.ts` |

Test: `apps/runtime/test/open-interfaces.spec.ts`, `apps/cli/test/cli.spec.ts`.

## Kết nối

- URL mặc định `http://127.0.0.1:8765`. Node chỉ bind loopback trừ khi được cho biết địa chỉ mạng được bảo vệ thế nào:
  có TLS phía trước, hoặc là một mạng riêng (xem [cài đặt](installation.vi.md#máy-chủ-không-màn-hình-và-trình-duyệt)).
- Mọi route trừ `/health`, `/.well-known/clarkcant.json`, `/openapi.json`, chính trang giao diện và `/web-session` đều
  cần `Authorization: Bearer <token>`.
  Token là `localToken` trong `<data-dir>/identity.json` (mặc định `~/.clarkcant`, Docker `/data/identity.json`).
  Thiếu token và sai token nhận cùng một `401 UNAUTHENTICATED`.
- Lời từ chối là JSON: `{ "code": "SOME_CODE", "message": "..." }`.
- Không có thông tin xác thực hợp lệ thì một request mang được tối đa 256 KiB. Quá mức đó, request nhận `401` của chính
  route, hoặc `413 PAYLOAD_TOO_LARGE` ở nơi việc đăng nhập không giúp gì. Tải tệp lên vẫn có giới hạn riêng, lớn hơn, khi
  node đã biết người gọi, và webhook có chữ ký có giới hạn của nó. Dòng request không nêu đường dẫn nào, như `GET //`, nhận
  `400 BAD_REQUEST_TARGET`.
- Node chỉ mở socket ở `/ws`, `/voice` và `/terminal`. Yêu cầu WebSocket tới đường dẫn khác nhận `404 NO_SOCKET_HERE` và kết
  nối bị đóng. Mỗi socket đóng với `4401` nếu không ai đăng nhập trong 10 giây, và một frame gửi tới `/voice` hoặc `/ws` mang
  được tối đa 256 KiB (`/terminal`: 64 KiB); frame lớn hơn làm socket đóng với `1009`.

### Trình duyệt đăng nhập thế nào

Trang trong trình duyệt không bao giờ nhận token đó. Nó đổi một mã dùng một lần từ `clarkcant web code` lấy một phiên của
riêng mình ([cài đặt](installation.vi.md#cho-trình-duyệt-đăng-nhập-và-đăng-xuất) là hướng dẫn cho người dùng).

| Method | Path | |
|---|---|---|
| GET | `/web-session` | trình duyệt này đã đăng nhập chưa: `{ signedIn: false, protocol, ended }` hoặc `{ signedIn: true, protocol, proof, session }` |
| POST | `/web-session` | `{ version, code, label? }` — đổi mã lấy phiên |
| DELETE | `/web-session` | đăng xuất trình duyệt này |
| GET | `/web-sessions` | các trình duyệt đang đăng nhập; token của chủ máy còn nhận được `openAt`, địa chỉ mà thiết bị khác mở được, hoặc `null` |
| DELETE | `/web-sessions?keep=current` · `/web-sessions/{id}` | đăng xuất mọi trình duyệt, mọi trình duyệt khác (`keep=current`), hoặc một trình duyệt |
| POST | `/web-sessions/codes` | `{ label? }` — một mã, các liên kết chứa mã đó, và `ref`, tên của mã mà không để lộ mã; chỉ dành cho token của chủ máy |
| GET | `/web-sessions/codes/{ref}` | `{ state }`: `waiting`, `used` hoặc `expired`; `404` `CODE_NOT_FOUND`; chỉ dành cho token của chủ máy |
| DELETE | `/web-sessions/codes/{ref}` | rút lại một mã chưa dùng: `{ state }` là `withdrawn`, hoặc `used` khi đã muộn; chỉ dành cho token của chủ máy, và không bao giờ cho một giao diện cho máy |
| GET | `/environment` | node này có gì để làm việc: thư mục dự án, lệnh, terminal, model, giọng nói, có màn hình hay không, và các node đã ghép đôi |

- **Hai nửa.** Khi đăng nhập, node đặt một cookie mà script không đọc được (`HttpOnly`, `SameSite=Strict`, thêm `Secure` và
  tiền tố `__Host-` ở địa chỉ HTTPS) và trả về một `proof` mà trang giữ trong bộ nhớ và gửi làm bearer. Mỗi request cần
  cả hai, nên request do một trang khác kích hoạt dù mang theo cookie vẫn bị từ chối. Hãy giữ cookie kín như mật khẩu:
  `GET /web-session` trả proof cho ai có cookie, nhờ vậy trang tải lại vẫn dùng tiếp được. Trình duyệt gửi cookie tới mọi
  cổng của cùng một tên máy, nên ở địa chỉ `http://` (loopback hoặc mạng tin cậy), mọi server khác dưới cùng tên đó đều
  nhận được cookie. Socket gửi proof trong frame đầu tiên.
- **Dùng được ở đâu.** Chỉ ở địa chỉ mà node nhận trình duyệt, tức loopback, origin công khai đã khai báo hoặc địa chỉ trên
  mạng tin cậy, và chỉ từ trang do chính node phục vụ. Trường hợp khác nhận `403 HOST_REFUSED` hoặc `403 ORIGIN_REFUSED`
  khi đăng nhập, và `401` ở mọi nơi còn lại.
- **Mã.** Dùng một lần, trong 10 phút. Các lời từ chối là `WEB_CODE_UNKNOWN`, `WEB_CODE_USED` và `WEB_CODE_EXPIRED` (`403`),
  và `WEB_SIGN_IN_THROTTLED` (`429`, kèm `retryAfterSeconds`) sau 5 lần sai trong một phút từ một client. Node phân
  biệt client bằng địa chỉ, nên proxy phía trước phải thêm địa chỉ của trình duyệt vào `X-Forwarded-For`.
- **Phiên.** Phiên kết thúc sau 7 ngày không dùng, 30 ngày sau khi đăng nhập, hoặc khi bị đăng xuất, và những gì nó đang mở
  kết thúc theo: câu trả lời đang stream dừng lại và socket đóng với `4401`. Sau đó các request nhận `401 SESSION_ENDED` kèm `reason`. Node chỉ lưu hash của mã và cookie.
- **Trình duyệt không làm được gì.** Route dành cho chương trình giữ token của chủ máy, cho node đã ghép đôi hoặc cho webhook
  có chữ ký trả lời trình duyệt bằng `403 OWNER_TOKEN_REQUIRED`. `apps/runtime/src/routes/access.ts` liệt kê từng nhóm route,
  và nhóm nào không có trong đó thì đóng với trình duyệt.
- **Phiên bản.** `protocol` là khoảng phiên bản mà node nói được. Trang và node không có phiên bản chung sẽ nói rõ bên nào cần
  cập nhật (`409 WEB_SESSION_VERSION_UNSUPPORTED`).
- **Đường dẫn.** Request của trình duyệt nêu một đường dẫn trên thiết bị của người dùng (`~/…`, `C:\…`, `/Users/…`) làm thư
  mục cần mở, hoặc trong một tin nhắn một dòng, nhận `422 LOCAL_PATH_NOT_ON_NODE`. Node không tìm nó trên ổ đĩa của mình.
  Tin nhắn nói rõ đường dẫn nằm trên máy chủ hoặc trên máy chạy Clark thì được cho qua, và mọi tin nhắn dài hơn một dòng
  cũng vậy.
- **Tải lên.** `POST /attachments` nhận `uploadId` do client chọn (8 đến 80 chữ cái, chữ số, dấu chấm, gạch ngang hoặc gạch
  dưới). `DELETE /attachments/uploads/{uploadId}` huỷ lần tải lên đó dù đã xong hay chưa, và không để lại bản ghi hay tệp.

## REST

`/openapi.json` là tài liệu OpenAPI 3.1 mô tả các route của gateway, có schema cho mỗi câu trả lời JSON và cho những
body mà route kiểm tra. Tài liệu được sinh từ các contract Zod (`packages/contracts/src/api/`). Đối tượng trong câu trả
lời vẫn cho phép thêm trường mới. Một route có mặt trong đó chưa chắc đã ổn định: các mục bên dưới nói rõ route nào còn
có thể thay đổi. Phần cốt lõi của bề mặt ổn định là:

| Method | Path | Body |
|---|---|---|
| GET | `/node` | – — danh tính của node, `model` đã cấu hình, và `clarkVersion`: phiên bản Clark node đang chạy, hoặc `"unknown"` khi bản build không đọc được hồ sơ của chính nó (xem [Đọc câu trả lời của node](#đọc-câu-trả-lời-của-node)), và `commandIsolation`: `{ available: true, mechanism }` khi máy này giữ được lệnh trong dự án của nó, hoặc `{ available: false, gap }` với `gap` là một trong `platform`, `not-installed`, `refused`, `turned-off` |
| GET | `/changelog?since=` | – — phiên bản Clark này thay đổi gì, đọc từ ghi chú phát hành đi kèm bản build (không cần mạng, chỉ đọc); `since` chỉ giữ các phiên bản sau một phiên bản như `1.4`; bản chạy từ mã nguồn có thêm `notesCover`, commit và ngày mà ghi chú dừng lại; `400` khi giá trị không phải phiên bản, `503 CHANGELOG_UNAVAILABLE` khi bản build không có ghi chú đọc được ([phát hành](releases.vi.md)) |
| GET / POST | `/backups` | – — các bản sao được giữ cùng dữ liệu của node này, mới nhất trước, mỗi bản kèm lệnh khôi phục nó; `POST` tạo một bản trong lúc node đang chạy và trả về `201` cùng bản đó, `409 BACKUP_RUNNING` khi một bản khác đang được tạo. Chỉ `clarkcant backup restore` khôi phục được, khi node đã dừng ([sao lưu](installation.vi.md#sao-lưu-và-khôi-phục)) |
| GET / POST | `/conversations` | `{ title? }` |
| POST | `/conversations/{id}/delete` | `{ deletionPermit? }` — xoá trên bề mặt của người dùng; policy có thể hỏi hoặc từ chối |
| POST | `/conversations/{id}/messages` | `{ text, attachmentIds?, references?, websiteReview?, turnScene? }` — chờ câu trả lời |
| POST | `/conversations/{id}/messages/stream` | như trên, trả về dạng SSE: `delta`, `reasoning`, `tool-start`, `tool-end`, `host-control`, `widget-perform`, `turn-targets`, `error`, `done` |
| POST | `/conversations/{id}/stop` | `{ source? }` — dừng câu trả lời đang viết; giữ phần đã viết, gắn nhãn đã dừng; trả về `{ stopped }` |
| GET | `/conversations/{id}/timeline?after=N` · `?before=N` · `?window=latest`, mỗi kiểu kèm `&limit=` | – một trang của hội thoại; xem [Đọc một hội thoại dài](#đọc-một-hội-thoại-dài) |
| POST | `/conversations/{id}/questions/{questionId}/answer` | `{ text?, optionIds?, confirmed? }` |
| POST | `/conversations/{id}/questions/{questionId}/cancel` | – |
| POST | `/signals` | `{ source, topic, subject?, payload, occurredAt, dedupeKey, provenance? }` — báo một việc vừa xảy ra; `202` đã ghi, `200` đã ghi từ trước |
| POST | `/signals/github` | một lần giao webhook của GitHub, ký bằng webhook secret thay cho token — xem bên dưới |
| POST | `/signals/webhook/{source}` | `{ id, topic, payload?, subject?, occurredAt? }` ký bằng secret của nguồn đó thay cho token — xem bên dưới |
| POST | `/signals/package/{packageId}/{source}` | lượt gửi của nhà cung cấp tới nguồn tín hiệu của một package đã cài, ký bằng secret của nguồn đó — xem bên dưới |
| GET | `/automations` | – những việc tự động đã đặt trong hội thoại, kèm các lần chạy gần nhất |
| POST | `/automations/{intentId}/state` | `{ state: active \| paused \| removed }` – chỉ người dùng |
| GET | `/suggestions?language=vi\|en` | – những gì gợi ý ở màn hình bắt đầu, viết theo `language`, hoặc theo ngôn ngữ giao diện đã lưu nếu không có |
| GET | `/composer/suggestions?trigger=/\|@&q=&conversationId=&kind=project` | – những gì ô soạn tin gợi ý sau `/` hoặc `@` |
| POST | `/stop` | – dừng khẩn cấp |

Một việc tự động trong `GET /automations` có thể mang `schedule.calendar` (`rrule`, `timezone`, `startAt`, `endAt`, `misfire`, `jitterMinutes`; lịch theo chu kỳ cũng có thể mang `jitterMinutes`) và `envelope` (`resources`, `allowedEffects`, `executor.nodeIds`, `deliveryTargets` loại `inbox` hoặc `channel`, và `connections` cho loại sau): xem [system-architecture.vi.md](system-architecture.vi.md). Mỗi phần tử của `recentRuns` có `state` là `pending`, `started`, `reminded`, `failed` hoặc `skipped`; `skipped` là lần chạy đang chờ được đóng mà không chạy, không phải thất bại.

Một tin nhắn mang tối đa 20.000 ký tự (đơn vị UTF-16). Tin dài hơn bị từ chối với `413 MESSAGE_TOO_LONG` và không phần
nào được lưu: node không bao giờ cắt tin nhắn. Phần mô tả trong lệnh `/report` gõ tay mang tối đa 4.000 ký tự.

```bash
TOKEN=$(jq -r .localToken ~/.clarkcant/identity.json)
ID=$(curl -s -X POST localhost:8765/conversations -H "authorization: Bearer $TOKEN" | jq -r .conversationId)
curl -N -X POST localhost:8765/conversations/$ID/messages/stream \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"text":"xin chào"}'
```

Ở cả hai đường gửi tin nhắn, khi nhận ra yêu cầu tìm dự án cục bộ như “Tìm dự án Git Atlas”,
Clark chỉ tìm trong các thư mục đã được phép. Chỉ nêu tên dự án qua API thông thường chưa đủ để
lên lịch sửa tệp. Khi máy chủ chưa xác minh đích, mô hình có thể tìm dự án, hỏi lại, dừng hoặc đọc
tệp đính kèm trong chính tin nhắn đó. Clark kiểm tra giới hạn này trước khi chọn công cụ chạy tác vụ.
Nếu chưa có mô hình, Clark hướng dẫn thử lại trong ứng dụng và không đưa tác vụ vào hàng đợi.
Muốn tìm rộng hơn, hãy gửi yêu cầu riêng và nêu rõ phạm vi. Clark vẫn kiểm tra quyền như thường lệ.

Sau khi chủ máy trả lời câu hỏi về dự án trong ứng dụng, có thể gõ hoặc nói ngay “Ý mình là Atlas”
để Clark kiểm tra lại danh sách dự án trong phạm vi được phép. Nếu mô hình gặp lỗi khi trả lời,
chủ máy cũng có thể nói “Thử lại” rồi nêu tên dự án. Cả hai cách đính chính đều không khởi chạy
tác vụ. Sau khi mô hình trả lời, lời chào sẽ bắt đầu lượt mới. Khi cuộc trò chuyện đã chuyển sang
lượt khác, câu hỏi trước có thể hết hiệu lực.

Event `host-control` là agent yêu cầu trang thay đổi một thứ gì đó (mở Settings ở một tab, đổi model, mở chế độ
giọng nói). Khi do agent yêu cầu, decision của event mang một `controlId`, và trang trả lời bằng
`POST /app-intents/host-control/{controlId}` `{ ran, say }` sau khi đã thực hiện xong hoặc không thực hiện được.
Agent nhận đúng câu trả lời của trang, nên chỉ nói app đã thay đổi khi trang báo là đã làm; nếu không có câu trả lời
trong vài giây, agent được báo là hành động chưa được xác nhận. Mỗi `controlId` chỉ được trả lời một lần (lần thứ hai
nhận `404 HOST_CONTROL_NOT_EXPECTED`), và route `/messages` thường không bao giờ chờ câu trả lời. Bản ghi audit của
một hành động agent yêu cầu khi đang trả lời một câu nói có `source: "voice-agent"`, khác với lệnh do chính người dùng
nói (`source: "voice"`).

Event `widget-perform` là Clark nhờ một widget đang hiện trên trang thực hiện một trong các hành động mà gói của nó
cung cấp (`offeredActions`, [widget-development.vi.md §10.3](widget-development.vi.md#103-hành-động-clark-thực-hiện-actionsperform1)).
Node đã kiểm tra xong: binding, input so với schema đã khai báo, và chính sách thực thi của người dùng. Node chỉ gửi
event này trên một yêu cầu stream mang `x-clarkcant-widget-perform: 1`, tức phiên bản mà trang chạy được. Mọi bên gọi
khác không được gửi event nào, và lần thực hiện bị từ chối ngay với `FRAME_NOT_MOUNTED`. Điều này bao gồm route
`/messages` thường, MCP, relay và `clarkcant api`.

`request` của event là `{ v: 1, performId, instanceId, actionBindingId, action, input }`. Trang chuyển nó cho frame
đang được mount và trả lời bằng `POST /app-intents/widget-perform/{performId}` với một trong các dạng dưới đây. Khi
widget đang mở trong cửa sổ desktop riêng, host desktop chuyển lần perform tới cửa sổ đó và tự gửi câu trả lời này, với
cùng nội dung:

- `{ status: "done", output? }`;
- `{ status: "refused", by: "page" | "widget", code, message }`;
- `{ status: "no-answer", message }`.

`by: "page"` chỉ được chấp nhận với các mã của chính trang, như `FRAME_NOT_MOUNTED`, `FRAME_DETACHED` (widget đang
mở trong cửa sổ desktop riêng và host desktop cũ hơn cơ chế chuyển lần perform tới đó), `SURFACE_GONE`, `PERFORM_UNREADABLE` và `PERFORM_VERSION_UNSUPPORTED`. Trang không đọc được yêu cầu, hoặc nhận một phiên bản khác, vẫn
trả lời theo `performId` của nó. Lời từ chối của widget tới Clark dưới dạng `WIDGET_REFUSED`, với mã của widget trong
`detail.widgetCode` và lý do của chính widget, khi widget có nêu, trong `detail.widgetMessage`. Cả hai là lời của
widget, không phải của host: bề mặt nào hiển thị hoặc đọc chúng lên đều trích dẫn chúng như lời của widget.

Mỗi `performId` chỉ được trả lời một lần; lần thứ hai nhận `404 WIDGET_PERFORM_NOT_EXPECTED`. Không có gì được xếp hàng
chờ về sau. Nếu không có câu trả lời trong 8 giây, hoặc trang báo `no-answer`, lần thực hiện được ghi là chưa rõ kết quả
và không được thử lại. Route báo cáo chỉ dành cho người dùng, giống route báo cáo host-control.

Khi chính sách thực thi muốn hỏi trước, câu trả lời là một thẻ phê duyệt của host. Khi quyết định thẻ đó tại
`POST /conversations/{id}/approvals/{approvalId}/decide` với cùng header, lần thực hiện đã được duyệt có thể được chuyển
cho trang này. Khi đó câu trả lời của quyết định mang `perform` (yêu cầu), và trang báo cáo theo cùng cách. Một yêu cầu
quyết định không có header thì phê duyệt mà không gửi gì, và biên nhận nói rõ điều đó. Nếu widget, trạng thái đã lưu
và vùng chọn đã báo cho host vẫn giữ nguyên,
yêu cầu lặp lại khi thẻ còn chờ trả về `202` với `approvalRequired.approvalId` của thẻ đó và `alreadyWaiting: true`.
Nếu đích thay đổi, cần yêu cầu mới. Nếu đích hiện tại không còn khớp hoặc thẻ cũ chưa có thông tin kiểm tra đích,
host ghi nhận quyết định duyệt nhưng không trả về `perform`. Yêu cầu `perform` đã duyệt và lệnh `perform` chạy ngay qua giọng nói đều mang `approvalTarget` gồm
`stateRevision` và mã `selectionRef` do host của frame tạo (null khi chưa báo vùng chọn). Trang phải giữ nguyên
đối tượng này khi chuyển lệnh sang cửa sổ tách riêng. Nếu phát hiện thay đổi muộn, trang báo `refused` với
`by: "page"` và `WIDGET_TARGET_STALE` trước khi hỏi frame. Nếu thiếu xác nhận hỗ trợ `actions.approval@1`, host trả về
`WIDGET_TARGET_UNSUPPORTED`. Trình đọc cũ kiểm tra chặt sẽ từ chối trường mới.
Biên nhận hướng dẫn cách thử lại.
Một hội thoại giữ tối đa 8 thẻ perform đang chờ
(`429 PERFORM_CARDS_WAITING`), và input dài hơn 1.200 ký tự khi viết dạng JSON bị từ chối (`413 PERFORM_INPUT_TOO_LONG`)
vì thẻ hiện toàn bộ input.

Trang của chính node gửi `x-clarkcant-surface: composer` kèm các tin nhắn người dùng gõ vào đó, và node lưu giá trị
này thành `surface` của tin nhắn; một tin nhắn nói bằng giọng được chính node lưu với `surface: "voice"`. Một tin nhắn
gửi không kèm header (MCP, relay WebSocket, `clarkcant api`, một script) được lưu mà không có surface. Chỉ tin nhắn có
surface mới được tính là lời của chính người dùng ở những chỗ điều đó quan trọng, chẳng hạn các trang mà một việc trên
trình duyệt được phép thao tác; mọi giá trị khác của header đều bị bỏ qua.

### Có gì thay đổi: luồng sự kiện của node

`GET /events` là một luồng Server-Sent Events duy nhất cho cả một trang hay một chương trình, để không nơi nào phải hỏi
vài giây một lần. Nó chỉ nói rằng có thứ đã đổi, không nói đổi gì: bên đọc đọc lại route thông thường. Một frame mang
nhiều nhất là id của một hội thoại.

Client web và desktop theo dõi cùng luồng này bằng frame `subscribe` trên [`/ws`](#websocket), không dùng route này:
trình duyệt chỉ cho sáu kết nối HTTP/1.1 tới một origin, tính chung mọi tab và cửa sổ, nên sáu trang cùng giữ
`GET /events` sẽ khiến mọi request khác phải chờ. Vì vậy reverse proxy đứng trước node phải chuyển tiếp nâng cấp
WebSocket trên `/ws`; nếu không, trang sẽ hỏi theo chu kỳ.

```
id: 3f9c01aa-4
event: ready
data: {"v":1,"resumed":false,"cursor":"3f9c01aa-4"}

id: 3f9c01aa-5
event: conversation.updated
data: {"v":1,"type":"conversation.updated","conversationId":"conv_…"}
```

| Sự kiện | Đọc lại |
|---|---|
| `inbox.changed` | `/inbox`, `/inbox/summary` |
| `work.changed` | `/work`, `/background-sessions`, `/terminals` |
| `conversation.updated` | timeline của `conversationId`, hoặc của mọi hội thoại đang mở khi không có |
| `workspace.changed` | scene của workspace trên canvas (`/workspace/scenes/:sceneId`) và `contents` của nó |
| `model.changed` | `/node`, `/readiness` |
| `readiness.changed` | `/readiness`, và dịch vụ của widget còn đó hay không |
| `emergency-stop.changed` | `GET /stop`, và những việc đang chạy |

- `ready` đến đầu tiên. Với `resumed: false` thì đọc lại mọi thứ. Khi kết nối lại, gửi `id` cuối cùng đã đọc trong
  `Last-Event-ID` (hoặc `?after=`); nếu node còn giữ những gì xảy ra sau đó (512 sự kiện, giữ khi trong phút vừa qua
  còn người nghe, không bao giờ qua lần khởi động lại) thì nó trả `resumed: true` và phát lại.
- Cứ 15 giây có một frame chú thích để giữ kết nối. Thay đổi được gom trong khoảng 0,3 giây; những gì chỉ thời gian làm
  đổi, như hết hạn tạm ẩn hay một yêu cầu phê duyệt hết hạn, được nhận ra trong khoảng 5 giây.
- Chỉ token của chủ sở hữu hoặc trình duyệt đã đăng nhập được đọc, và luồng của trình duyệt kết thúc cùng phiên của nó.
  Token của node khác bị từ chối. Một node giữ nhiều nhất 64 luồng (`TOO_MANY_EVENT_STREAMS`).
- Request chuyển tiếp (`clarkcant api`, MCP) bị từ chối với `403 EVENT_STREAM_NOT_RELAYED`, vì nó sẽ không bao giờ được
  trả lời. Chương trình trên `/ws` thì [đăng ký](#websocket).
- Ứng dụng web giữ một luồng. Nó chỉ hỏi theo nhịp khi không có luồng, chẳng hạn với node cũ, và thả luồng của trang
  đang ẩn trừ khi trang đó còn có thể hiện thông báo.

### Điều khiển công việc nội bộ trên máy

Khi đang trò chuyện bằng giọng nói, hãy gọi riêng “Clark ơi” để nghe câu đáp ngắn. Khi bạn nói “Để mình nghĩ”, Clark sẽ im lặng chờ. Các câu này không thay đổi công việc hay quyết định đang chờ và không thể bật micro. Phần nhận dạng và phát giọng nói vẫn dùng nhà cung cấp đã cấu hình.

Khi đã bật giọng nói, hãy hỏi riêng “Đang làm tới đâu rồi?”. Ngay cả khi tác nhân đang bận, máy kiểm tra những việc đang chạy hoặc chờ mà máy xác minh được trong cuộc trò chuyện hiện tại. Clark cũng có thể báo đang xử lý câu trả lời hoặc chờ xác nhận. Lượt hỏi tiến độ chỉ hiển thị tạm thời, không giao thêm việc, trả lời thay người dùng hay thay đổi dự án đã chọn. Câu hỏi nêu tên một việc cụ thể hoặc gửi kèm tệp vẫn theo luồng xử lý thông thường. Số việc được đọc lên không xác nhận rằng công việc trên máy khác đã kết thúc.

Ứng dụng dùng hai đường dẫn này để xem và dừng công việc, `clarkcant work` cùng `list_work` và `stop_work` của MCP cũng vậy. Cả hai có trong `/openapi.json` và có thể thay đổi.

| Phương thức | Đường dẫn | Kết quả |
|---|---|---|
| GET | `/work` | Liệt kê công việc trên máy này. Dùng đúng `workId` trong danh sách để dừng một việc. Terminal không có lệnh nào đang chạy mang `idle: true`. |
| POST | `/work/{id}/cancel` | Trả về `200 { workId, outcome }` với `requested`, `stopped`, `dequeued` hoặc `already-ended`. `requested` cho biết bên thực thi đã nhận yêu cầu. Đọc lại danh sách công việc hoặc trạng thái tác vụ để xác nhận kết quả. Mã không tồn tại trả về `404 WORK_NOT_FOUND`. Nếu mã trùng, máy trả về `409 WORK_AMBIGUOUS` và không gửi lệnh dừng. Nếu không xác nhận được yêu cầu, máy trả về `409 WORK_STOP_FAILED`. |

### Cái gì giúp được: capability graph

Một truy vấn chỉ đọc trên những gì node đã biết, dành cho chủ node: capability đã đăng ký, tool của chính node, package đã cài cùng MCP server do chúng chạy, skill và extension của pi, project đã lập chỉ mục còn nằm trong thư mục được phép (chỉ tên, không đường dẫn), coding agent cài trên máy, công cụ dòng lệnh lập trình quen thuộc tìm thấy trên PATH, và những gì node đã ghép cặp cho biết là sẽ chạy cho node này, cùng những gì các thư mục package đã cấu hình liệt kê. Tool `find_capabilities` của agent, `/capabilities <từ khóa>` trong ô soạn tin, `clarkcant capabilities <từ khóa>` và route này cùng hỏi một chỗ.

| Method | Đường dẫn | Kết quả |
|---|---|---|
| GET | `/capabilities/graph?need=&limit=&furthest=` | `{ version, need?, candidates, matched, providers }`. |

- Mỗi ứng viên là một `CapabilityCandidate`: nguồn, dạng, mức sẵn sàng, readiness khi registry có lưu, những gì còn cần, và provenance (provider, origin, trust). Bản ghi của registry, tool, service và coding agent là `verified` (host tự quan sát); mô tả package và câu trả lời của peer là `publisher-claimed`; mục skill và extension là `unverified`. Mục project là `verified`.
- Mục từ thư mục (`dprov_directory`) lấy từ cùng thư mục tổng hợp mà `search_directory` đọc: Marketplace, các feed trong `CC_DIRECTORY_MARKETPLACES` và tệp `CC_DIRECTORY_INDEX`. Truy vấn graph chỉ đọc các bản sao đã có trên node và không bao giờ tải, nên nguồn chưa từng được tải sẽ không liệt kê gì và được đếm trong ghi chú của báo cáo; `search_directory` và việc cài đặt mới làm mới feed. Mỗi package chưa cài xuất hiện một lần, với mức `publisher-claimed`. `acquisition` chỉ có khi nguồn là phiên bản npm chính xác hoặc commit git qua https. Branch, khoảng phiên bản, host không tương thích hoặc, từ feed, tag git hay kho mã ở địa chỉ riêng tư viết trực tiếp sẽ cho `unavailable` kèm lý do, và `search_directory` không đưa nút Install cho các trường hợp từ feed hoặc không ghim phiên bản. Mục trỏ tới thư mục, và tag phiên bản trong tệp chỉ mục của bạn, được để cho `search_directory`. Tên miền không được phân giải ở bước này. Việc cài đặt vẫn đi qua thẻ Install của `search_directory`, nơi nguồn được phân giải lại và digest được kiểm tra.
- Không gì trong câu trả lời cấp quyền, bật, kết nối hay cài đặt. Không đọc giá trị thiết lập, credential, token hay đường dẫn file vào đó, và đoạn văn bản giống secret cùng đường dẫn trên máy (ví dụ trong lỗi của một service) được che đi.
- Công cụ dòng lệnh lập trình mà Clark chưa có adapter (`dprov_localclis`: `aider`, `cursor-agent`, `gemini`, `opencode`, `qwen`) được liệt kê khi có chương trình trùng tên trong một thư mục tuyệt đối của PATH trên node, đúng cách tìm trợ lý lập trình. Chúng không bao giờ được chạy, nên không biết phiên bản và trạng thái đăng nhập; chúng là `local`, `cli`, `unverified`, và không đường dẫn nào được báo ra.
- Những gì một coding agent tự có (`dprov_runtimeinventory`, nguồn `runtime`) chỉ được liệt kê với adapter có trait `skill-inventory`, `extension-inventory` hoặc `mcp-inventory` là `supported`. Chỉ đọc tên và mô tả, không bao giờ đọc lệnh, địa chỉ hay thiết lập, và không mở session nào. Mục của agent chưa đăng nhập là `needs-connection`. **Chưa adapter nào đang phát hành (Claude Code, Codex, Antigravity) khai các trait này**, nên trên node thật danh sách này còn trống cho tới khi một adapter được kiểm với lệnh liệt kê của chính agent đó bằng tài khoản đã đăng nhập.
- `need` được so khớp theo từ, không phân biệt hoa thường và dấu tiếng Việt; đây không phải tìm kiếm ngữ nghĩa và không dịch. Bỏ trống thì liệt kê tất cả.
- Giới hạn: mặc định tối đa 40 ứng viên (`limit`, tối đa 100), 8 giây, và `furthest` dừng ở một nguồn (`granted`, `local`, `runtime`, `peer`, `package`, `directory`; mặc định là tất cả). `providers` cho biết nguồn nào đã trả lời, lỗi, quá giờ hoặc bị bỏ qua, để danh sách ngắn không bị hiểu là đầy đủ. Không quét thư mục nào. Thẻ `/capabilities` nói loại của từng dòng bằng ngôn ngữ của người dùng; những gì package hay skill tự mô tả vẫn giữ nguyên lời của chúng.
- Node đã ghép cặp không đọc được route này. Nó chỉ có `GET /peers/capabilities`, theo mức chủ node cho phép.
- Quan hệ giữa các mục (tài nguyên nào cung cấp gì) chưa được lưu hay trả về, ngoài `provides` và `location`.
- Chưa tìm: tài nguyên khác của máy, công cụ dòng lệnh ngoài những tên nêu trên, plugin, skill hay MCP server bên trong runtime agent khác, endpoint MCP/WebMCP, tài liệu OpenAPI, registry của công cụ dòng lệnh và Internet. Tag và branch git chưa được phân giải thành commit.

### Việc gì có thể làm tốt hơn

Host tính các điểm yếu lặp lại từ bản ghi của chính nó khi được hỏi, dành cho chủ node. `/improvements` hoặc câu "xem đề xuất cải thiện" trong ô soạn tin, `clarkcant improvements` và route này trả cùng một câu trả lời. Việc đọc không lưu gì, không đổi gì và không hỏi model. Hành động theo một đề xuất là việc riêng: lệnh `/improvements work <id>` do chính chủ máy gõ tạo một task trên bản clone ClarkCant, chỉ nhằm push nhánh của nó và mở pull request nháp. Rào chắn lệnh không phải sandbox; bắt buộc phải có branch protection trên repository để chặn merge hay phát hành (xem [adaptive-substrate.vi.md](adaptive-substrate.vi.md)).

| Method | Đường dẫn | Kết quả |
|---|---|---|
| GET | `/improvements` | `{ version, checkedAt, windowDays, hypotheses, dismissed }`, tối đa 10; `dismissed` đếm số mục chủ máy đã ẩn bằng `/improvements dismiss <id>`. Mỗi mục có `signal`, `subject`, `evidence` (`count` trên `total`, from, to, tối đa 10 id bản ghi), `confidence` (lượng bằng chứng), `finding` và `proposedChange`. |

Các dấu hiệu và ngưỡng nằm ở [adaptive-substrate.vi.md](adaptive-substrate.vi.md).

### Không gian làm việc, cảnh và tham chiếu

Một không gian làm việc gồm các cảnh, và mỗi cảnh sắp xếp những thứ nằm ở nơi khác: một cuộc trò chuyện, một tác vụ, một
việc chạy nền, một widget, một phiên bản chính xác của artifact, hoặc một ghi chú. Mỗi mục nêu thứ nó hiển thị bằng mã và
node, và chỉ thêm vị trí, kích thước, thứ tự, nhóm, trạng thái ghim cùng những chữ người dùng viết lên đó. Vì vậy, gỡ một
mục khỏi cảnh, mở lại nó hay phát lại các thay đổi của cảnh không bao giờ dừng, khởi chạy hay lặp lại công việc nào.

[Canvas](#canvas) của ứng dụng hiển thị cảnh mặc định của không gian làm việc. Các route này nằm ngoài API ổn định được
công bố trong `/openapi.json`. Nội dung gửi và câu trả lời là các schema có phiên bản trong
`packages/contracts/src/workspace.ts`, `packages/contracts/src/scene-contents.ts` và
`packages/contracts/src/resource-references.ts`. Mỗi nội dung gửi tối đa 512 KiB.

| Phương thức | Đường dẫn | Nội dung gửi → kết quả |
|---|---|---|
| GET | `/workspace` | – → `{ workspace, scene }`. Không gian làm việc và cảnh mặc định còn trống được tạo ở lần hỏi đầu tiên; với người chưa từng hỏi, không có gì thay đổi. |
| GET | `/workspace/scenes/{sceneId}` | – → một ảnh chụp: `items`, `groups`, các `conflicts` đang mở, `lastLayout`, cùng `revision` và `cursor` tương ứng |
| GET | `/workspace/scenes/{sceneId}/contents` | – → `{ v: 1, sceneId, revision, items }`: mỗi mục đang hiển thị gì, để một màn hình gọi tên được ba mươi thứ mà không phải chạy ba mươi widget |
| GET | `/workspace/scenes/{sceneId}/changes?after={cursor}` | – → những gì hiện khác với cursor đó, dưới dạng trạng thái chứ không bao giờ là lệnh |
| POST | `/workspace/scenes/{sceneId}/commands` | `{ v: 1, clientId, after, commands }`, từ 1 đến 50 lệnh → `{ outcomes, revision, delta }`. `after` là cursor của cảnh mà client đang giữ. `delta` đưa cảnh đó lên trạng thái mới nhất, hoặc là `null` khi client cần một ảnh chụp mới. |
| POST | `/workspace/scenes/{sceneId}/conflicts/{conflictId}/resolve` | `{ v: 1, clientId, commandId, after, expectedRevision, choice }` → `{ conflictId, resolvedRevision, resolvedCursor, revision, delta }`. `choice` là `{ use: "current" }`, `{ use: "draft", commandId }` hoặc, với tiêu đề hay ghi chú, `{ use: "text", text }`. Chỉ người dùng được gọi route này: các [bề mặt máy](#mcp) bị từ chối với `403 PERSON_ONLY`. |
| GET, PUT | `/workspace/scenes/{sceneId}/views/{clientId}` | PUT nhận `{ v: 1, camera, zoom, selection, focusItemId, collapsedGroupIds }` → `{ view, savedAt }`. Đây là góc nhìn riêng của một màn hình: nó không làm đổi revision nào, và không màn hình nào khác nhận được. Node giữ 32 góc nhìn dùng gần đây nhất cho mỗi cảnh. |
| GET | `/workspace/references` | – → `{ references }`, những tham chiếu người dùng đã giữ lại |
| POST | `/workspace/references` | `{ v: 1, clientId, kind, resourceId, source, symbol?, revision?, label?, operations?, ttlMs? }` → `201 { reference, kept }` |
| POST | `/workspace/references/check` | `{ v: 1, nodeId, handle, revision, operation }` → `{ reference, kept }` khi hiện được phép dùng cho thao tác đó |
| POST | `/workspace/references/{handle}/keep` | – → `{ reference, kept: true }`; tham chiếu không còn hết hạn |
| DELETE | `/workspace/references/{handle}` | – → `{ handle, revoked: true }` |
| PUT | `/workspace/screens/{clientId}` | `{ v: 1, shape, attended, conversationId, voice, notifies, notices? }` → `{ v: 1, others, tells, told, movedTo }`. Trang đang mở thỉnh thoảng báo mình đang làm gì và nhận lại các màn hình khác của người dùng đang làm gì. |
| POST | `/workspace/screens/{clientId}/take-over` | `{ v: 1, shape }` → cùng câu trả lời như trên. Người dùng nói tiếp ở đây; màn hình đang giữ micro được báo qua `movedTo` và nhả micro ra. |
| DELETE | `/workspace/screens/{clientId}` | Trang đã đóng. |

**Màn hình.** `shape` là `phone`, `tablet` hoặc `desktop`. `tells` chỉ đúng trên nhiều nhất một màn hình: màn hình hiện thông
báo vừa tới. `notices` nêu tên những thông báo vừa tới ở đó, và `told` trả lại những cái mà màn hình khác đã hiện trong
nửa giờ qua, kể cả khi màn hình đó đã đóng. Node cũ không trả `told` và không nhận `notices`. `voice` đúng khi ở đó đang có cuộc nói chuyện, kể cả
lúc tắt micro. `PUT` không bao giờ giành cuộc nói chuyện: nếu nó bật `voice` khi màn hình khác đang giữ, câu trả lời nêu
màn hình đó trong `movedTo`. Chỉ `take-over` mới chuyển. Đây là thông tin hiện diện, chỉ giữ trong bộ nhớ và bị quên 75 giây sau khi trang ngừng báo; sau 15 giây nó không
còn được coi là màn hình người dùng đang ở đó, nên một trang bị tắt đột ngột chỉ làm thông báo tới muộn chứ không làm mất. Nó không bắt đầu
lượt nào, không duyệt gì và không mang vị trí, độ phóng hay lựa chọn. Chỉ màn hình của người dùng mới dùng được:
các [bề mặt máy](#mcp) bị từ chối với `403 PERSON_ONLY`. Nội dung gửi nằm trong
`packages/contracts/src/workspace-screens.ts`.

**Revision và cursor.** `revision` đếm số thay đổi đã thực hiện trên một cảnh, dùng để hiển thị và so sánh. Nó không cho
biết đó là những thay đổi nào: một node được khôi phục từ bản sao lưu cũ hơn sẽ đếm tiếp từ đó và cấp lại đúng những số ấy
cho các chỉnh sửa khác. `cursor` cho biết điều này: nó chỉ đúng một revision của đúng một lịch sử. Client giữ cursor đã
nhận và gửi lại nguyên vẹn; chỉ node mới biết cảnh của mình đã từng ở đó hay chưa.

**Lệnh.** `item.add`, `item.move`, `item.resize`, `item.reorder`, `item.pin`, `item.rename`, `note.edit`, `item.remove`,
`item.group`, `item.ungroup`, `group.rename`, `layout.apply` và `layout.undo`. Mỗi lệnh mang một `commandId` do client
chọn và một `base`, là cursor của cảnh người dùng đang nhìn thấy. Các lệnh trong một yêu cầu chạy theo thứ tự, và mỗi lệnh
thành công hay thất bại riêng:

- `applied`: đã xong. `changed: false` nghĩa là vốn đã như vậy; `skippedItemIds` nêu những mục mà bố cục hay nhóm để yên.
- `conflict`: một phần hoặc toàn bộ lệnh gặp một chỉnh sửa mới hơn và được giữ làm bản nháp trong các xung đột được nêu. Phần còn lại đã được áp dụng.
- `rejected`: không có gì thay đổi, vì lý do trong `code`, chẳng hạn `ITEM_REMOVED` hoặc `TARGET_UNKNOWN`.

Gửi lại một `commandId` sẽ nhận đúng kết quả lần đầu và không thay đổi gì, dù lần này gửi kèm `base` nào. Cùng mã đó cho
một chỉnh sửa khác, hoặc từ một `clientId` khác, là `IDEMPOTENCY_KEY_REUSED`.

**Hai màn hình cùng lúc.** Chỉnh sửa ở những phần khác nhau của một mục, chẳng hạn tiêu đề và ghi chú, không bao giờ đụng
nhau. Chỉnh sửa một phần đã thay đổi sau `base` không ghi đè lên phần đó: cảnh vẫn hiển thị giá trị mới hơn, và một
xung đột giữ cả hai cho tới khi có người chọn. Nó giữ một bản nháp cho mỗi `clientId`, là bản mới nhất, nên các trang hay
trình soạn thảo mở cùng lúc cần mỗi nơi một `clientId` riêng. Một xung đột chỉ được giải quyết một lần, theo `revision` của xung đột mà
người dùng đã thấy (`expectedRevision`) trong cảnh họ thấy nó (`after`): `409 CONFLICT_CHANGED` khi có giá trị hay bản nháp
mới hơn vừa tới hoặc cảnh đó không nằm trong lịch sử của node, `409 CONFLICT_ALREADY_RESOLVED` khi người khác đã giải quyết.
Bố cục để yên các mục đã ghim và các mục đã được di chuyển từ sau `base`; bố cục gần nhất hoàn tác được một lần.

Một chỉnh sửa thông thường cũng có thể kết thúc xung đột: nó thay bản nháp của chính màn hình đó, viết đúng nội dung của
một bản nháp, hoặc bỏ mục đó đi. Chỉ màn hình của người dùng được làm vậy. Khi một yêu cầu từ [bề mặt máy](#mcp) sẽ bỏ đi
bất kỳ bản nháp nào đang chờ, kể cả bản nháp do chính nó gửi, cả yêu cầu bị từ chối với `403 PERSON_ONLY` và không phần
nào được áp dụng.

**Một mục đang hiển thị gì.** `contents` mô tả từng mục từ bản ghi của chính node, không cấp quyền, không khởi chạy và không
lưu gì. `look` là loại của mục, dùng cho biểu tượng và cho những từ như "tấm ảnh". `name` và `summary` là chữ của chính nó,
`null` khi không có. `headings`, với thứ có bảng, là tên các bảng và các cột. `state` là `ready`, `missing`, `disabled` (gói của nó đang không chạy), `incompatible` (node này chưa vẽ
được) hoặc `elsewhere` (máy khác đang giữ). `live` cho biết nó có nội dung mà mỗi lúc chỉ một nơi được sở hữu. Với tác vụ và
việc chạy nền, `activity` cho biết việc đang tới đâu; `unsure` là tác động ra bên ngoài chưa ai xác nhận, không phải đã xong
cũng không phải thất bại. `computer` nêu tên máy khác đang chạy hoặc được giao việc đó, và không có mặt khi là máy này. `conversationId` và `conversationTitle` cho biết nó tới từ đâu, `changedAt` là lúc nó thay đổi.

**Bắt kịp thay đổi.** Node giữ 5.000 lệnh mới nhất của mỗi cảnh, tối đa 30 ngày. `410 CURSOR_EXPIRED` nghĩa là các thay đổi
từ cursor đó không có trong lịch sử của node: chúng không còn được giữ, hoặc node đã quay về một bản sao lưu cũ hơn sau khi
cấp cursor, kể cả khi revision của node nay đã vượt revision của client. Lời từ chối nêu đường dẫn `snapshot` để đọc thay
thế. Một chỉnh sửa có `base` không nằm trong lịch sử đó được xét như thể người dùng chưa thấy gì của cảnh, nên nó không
thay thế gì: ở chỗ khác với nội dung đang có, nó chờ trong một xung đột với nguyên những chữ người dùng đã viết, còn bố cục
thì để yên các mục. Một lệnh gửi lại sau khi bản ghi của nó đã mất được xét theo `base` như mọi lệnh khác, còn một lần thêm
mục cũ đến vậy bị từ chối với `BASE_EXPIRED`. Node không tự đẩy thay đổi của cảnh: client phải hỏi lại.

**Máy chủ quản.** Mỗi không gian làm việc có một node chủ quản, và chỉ node đó sắp thứ tự các thay đổi. Ghi ở nơi khác nhận
`409 AUTHORITY_HELD_ELSEWHERE` kèm `homeNodeId`. Một mục có thể hiển thị thứ nằm trên node đã ghép đôi và giữ nguyên mã của
node đó; node chưa ghép đôi là `TARGET_NODE_UNKNOWN`.

**Tham chiếu.** Một tham chiếu cho biết người dùng đã chỉ vào thứ gì, trên node nào, từ màn hình nào, ở phiên bản nào, trong
bao lâu, nhạy cảm đến đâu và tối đa được làm gì với nó. `handle` là chuỗi ngẫu nhiên thay cho mã riêng của tài nguyên. Tham
chiếu có hiệu lực 10 phút nếu không yêu cầu khác, tối đa 24 giờ, và mất khi node khởi động lại; chỉ tham chiếu được người
dùng giữ lại mới được ghi xuống. Tham chiếu không phải là quyền: mỗi lần dùng, node tra lại tài nguyên, phiên bản và những
gì đang được phép. Các loại node đọc được là `conversation`, `task`, `background-work`, `widget-instance`, `artifact`,
`attachment` và `code-symbol`. Chỉ vào thứ không tồn tại nhận `404 RESOURCE_NOT_FOUND`. Khi dùng một tham chiếu, node từ chối bằng một trong
các mã sau:

| Mã | Trạng thái | Ý nghĩa |
|---|---|---|
| `REFERENCE_WRONG_NODE` | 409 | Node khác đã cấp tham chiếu này. Không có gì ở đây được tra, kể cả thứ trùng tên. |
| `REFERENCE_UNKNOWN` | 404 | Node này chưa từng cấp tham chiếu đó cho người này, hoặc đã quên khi khởi động lại. |
| `REFERENCE_REVOKED` | 410 | Người dùng đã thu hồi. |
| `REFERENCE_EXPIRED` | 410 | Đã hết thời hạn. |
| `REFERENCE_NOT_ALLOWED` | 403 | Thao tác đó hiện không được phép. |
| `REFERENCE_GONE` | 410 | Thứ được chỉ tới không còn nữa. |
| `REFERENCE_STALE` | 409 | Thứ được chỉ tới đã thay đổi từ lúc đó. |
| `REFERENCE_KIND_UNSUPPORTED` | 400 | Node không đọc được loại đó. |

**Trong client.** `GatewayClient.workspace` thực hiện các lời gọi này, và `createSceneStore` trong
`packages/conversation-client/src/workspace/` giữ một cảnh cho một màn hình: hiển thị chỉnh sửa ngay, gửi theo thứ tự, giữ
lại khi không liên lạc được với node và bắt kịp thay đổi trước khi gửi tiếp. Sau `CURSOR_EXPIRED`, nó đọc ảnh chụp rồi gửi
lại các chỉnh sửa đang chờ: chỉnh sửa nào mà phần liên quan vẫn đúng như người dùng đã thấy thì được áp dụng, còn lại thì
hỏi. Giao diện vẫn dùng số: `revision` mà store hiển thị chính là số được đưa lại làm `baseRevision`, và store tự tìm ra
cursor. Số đó không bao giờ dùng cho hai cảnh, nên sau khi khôi phục nó có thể lớn hơn số của node. Các trang trong cùng một
trình duyệt dùng chung các chỉnh sửa đang chờ; một chỉnh sửa được hai trang cùng gửi chỉ thực hiện một lần và được ghi nhận
là xong ở cả hai.

### Canvas

Canvas đặt kết quả, widget, tệp, tác vụ, hội thoại và ghi chú vào nơi người dùng tự sắp xếp. Đó là một cách xem cảnh mặc
định, nằm trên cuộc trò chuyện, hoặc nằm cạnh chat khi cửa sổ rộng từ 1080 px (960 px trên màn hình cảm ứng). Đóng canvas không huỷ việc gì và giữ
nguyên những gì đang viết dở. Mỗi lúc một widget chỉ được vẽ ở một nơi: chat và canvas dùng chung một bản đang chạy của
widget có nội dung sống, nên chuyển qua lại không tải lại widget và không chiếm thêm quyền sở hữu thứ hai.

Mọi cách yêu cầu đều đi tới cùng một nhóm app intent, qua `POST /app-intents`, câu gõ hoặc câu nói, `/canvas` và công cụ
`control_app` của agent:

Cửa sổ và ứng dụng chủ có thêm ba ý định. `window.orb` thu cửa sổ desktop về Orb ("chỉ hiện biểu tượng").
`widget.detach` bấm Tách trên widget tách được duy nhất đang hiện ("tách widget ra cửa sổ riêng"); không có hoặc có nhiều
thì báo rõ. `work.stop-all` là dừng khẩn cấp ("dừng khẩn cấp"): chỉ người dùng gọi được, nguồn agent và `control_app`
không gọi được. Khi người dùng gõ câu này trong ô soạn tin, node tự thực hiện lệnh dừng, trả lời đã dừng những gì và
không trả về `appIntent`; cùng câu đó gửi từ MCP, relay hay một client API thì bị từ chối và không dừng gì.

Các ý định của canvas:

| Intent | Tác dụng |
|---|---|
| `canvas.open` | Mở canvas. `canvasPlace` là `beside` (cạnh chat) hoặc `instead` (thay chỗ chat); bỏ trống thì mở ở chỗ người dùng để lần trước. |
| `canvas.add` | Đặt kết quả mới nhất của hội thoại lên canvas |
| `canvas.focus` | Mở riêng một mục: theo `canvasItemId`, hoặc theo mô tả trong `canvasQuery` ("ảnh hồi nãy"). Khi lời nói chưa đủ rõ, xem bên dưới. |
| `canvas.select` | Chọn những gì `canvasQuery` nói: tên, số thứ tự đọc, một khoảng, một ngoại lệ ("2 đến 5 trừ 3") |
| `canvas.back` | Quay lại mục đã xem trước đó |
| `canvas.overview`, `canvas.arrange`, `canvas.group`, `canvas.undo-layout` | Xem toàn bộ, sắp gọn, nhóm các mục đang chọn, trả lại cách sắp xếp trước. `canvasItemIds` có thể nói rõ các mục cần nhóm hoặc chọn, thay cho lựa chọn hiện tại hay lời nói. |
| `canvas.undo`, `canvas.redo` | Trả lại thay đổi gần nhất mà màn hình này đã làm trên canvas, hoặc thay đổi mới hơn bên trong một bản xem ghép (qua `data.undo` của bản xem đó), và làm lại thay đổi đó. Những gì trả lại được giữ theo tab, nên tải lại trang vẫn còn. Thứ đã đổi kể từ đó thì để nguyên và có lời báo. |
| `canvas.ungroup` | Tách nhóm đang được chọn |
| `canvas.view` | Nhìn gần hơn (`canvasView` là `in`), nhìn từ xa hơn (`out`), hoặc dời góc nhìn sang `left`, `right`, `up`, `down`; chỉ trên màn hình này |
| `canvas.remove` | Lấy các mục trong `canvasItemIds` ra khỏi canvas. Nội dung của chúng vẫn còn ở nơi nó được lưu. |
| `canvas.change` | Làm mọi việc trong một yêu cầu theo đúng thứ tự, và hoàn tác được trong một lần: `canvasSteps`. Chỉ Clark gửi intent này, cho người đã yêu cầu. Xem [bên dưới](#một-yêu-cầu-trọn-vẹn-cho-canvas). |
| `lens.open`, `lens.close` | Đánh số mọi thứ đang thấy có thể mang số, và cất các số đi. Dùng được cả trong hội thoại, không cần canvas. |
| `lens.choose` | Lấy `lensNumbers` làm toàn bộ lựa chọn cho nhóm số mà `lensId` chỉ tới. |
| `lens.divide` | Đặt chín ô có số lên một thứ không có phần nào bên trong để đánh số: thứ đang được chọn, hoặc đúng một số trong `lensNumbers` của `lensId`. Hai trường này có cả hai hoặc không có trường nào. |
| `lens.undo` | Trả lại lựa chọn trước |

Khi canvas đang ở trước mặt, câu nói không cần gọi tên canvas: "phóng to", "hoàn tác", "gom lại" hay "dọn gọn lại" đều là nói
về canvas. Gọi tên một thứ để tới đó ("mở bảng lương", "take me to the map") hay lấy nó ra ("xóa bảng lương") cũng vậy, khi
đúng một thứ khớp hết các từ, dù nó nằm ở đâu trên canvas; và chọn hay gom mọi thứ cùng loại ("chọn tất cả ảnh", "group the
notes") cũng thế. Trong hội thoại, những lời đó là một lượt bình thường, trừ khi có nhắc tới "canvas".

**Khi lời nói chưa đủ rõ.** Node tìm điều người dùng nói trong tên, phần tóm tắt, tên bảng và tên cột. Khi đúng một mục khớp
hết các từ đó thì mục đó được mở, không hỏi model nào. Khi nhiều mục khớp ngang nhau, hoặc còn từ không khớp ("báo giá Việt
Đức" khi canvas chỉ có báo giá Hoà Phát), câu nói đi tiếp thành lượt bình thường như vốn có. Ở lượt đó Clark gọi được `control_app`; với lời chưa rõ, công cụ này trả về một danh sách có
giới hạn (nhiều nhất 30 mục: id, tên, loại và mô tả ngắn, dưới dạng dữ liệu), rồi Clark mở một mục bằng `canvasItemId` hoặc
hỏi lại ý người dùng là mục nào. Danh sách chỉ gồm những gì chính canvas đang hiện. Một lần bấm hay lệnh `/canvas` thì nêu
những mục có thể là mục được nói tới, hoặc mục gần nhất, và không mở mục nào.

#### Một yêu cầu trọn vẹn cho canvas

Điều gì canvas không có sẵn câu để hiểu thì tới Clark, và yêu cầu nhiều việc cùng lúc cũng vậy. `control_app` cho Clark hai
loại để làm việc đó:

- `canvas.look` đọc những gì đang có và không đổi gì. Mỗi mục là một dòng dữ liệu: `canvasItemId`, con số người dùng thấy
  bên cạnh nó, tên, loại, mô tả ngắn, nhóm, vị trí ước chừng bằng lời và bằng toạ độ canvas, kích thước và có đang ghim hay
  không. Nhiều nhất 120 mục được liệt kê kèm vị trí.
- `canvas.change` nhận `canvasSteps`, từ 1 tới 20 bước theo đúng thứ tự cần làm. Các bước là `open`, `view`, `select`,
  `remove`, `move`, `size`, `front`, `back`, `pin`, `unpin`, `rename`, `note`, `group`, `ungroup` và `arrange`; cấu trúc của chúng nằm trong
  [`canvas-steps.ts`](../packages/contracts/src/canvas-steps.ts). Một bước gọi các mục bằng mã, bằng mã của nhóm, bằng tham
  chiếu của thứ người dùng vừa chỉ vào, hoặc bằng `all`, kèm `except` cho những gì giữ lại.

Node kiểm tra cả danh sách với canvas đúng như lúc đó, rồi màn hình kiểm tra lại. Nếu có một thứ không còn ở đó hoặc một
bước không làm được thì không làm gì cả, và Clark được cho biết đó là bước nào và đang có những gì để chọn. Thứ đang ghim
không bị dời hay đổi kích thước, trừ khi một bước trước đó bỏ ghim nó; `all` để yên những thứ đang ghim. Những gì màn hình
đã làm được gửi lại cho Clark bằng lời, và “hoàn tác” hoặc “undo” trong hai phút sau đó trả lại tất cả.

**Ai yêu cầu được.** Không việc nào ở đây chờ xác nhận, vì hoàn tác một lần là xong. Do đó danh sách, cùng `canvas.undo`
và `canvas.redo` của Clark (cái nào cũng có thể lấy mất đồ), chỉ được thực hiện trong lượt do con người bắt đầu ngay trên node này: gõ trong ứng dụng, nói, hoặc trả lời một câu hỏi của Clark.
`control_app` từ chối trong lượt của việc chạy nền, của nút trong một widget, của máy đã ghép đôi, của chương trình dùng API
hoặc MCP, và của coding agent. Câu trả lời chỉ được tính khi lượt đã hỏi câu đó cũng do con người bắt đầu: đồng ý với
một câu hỏi phát sinh từ các lượt kể trên không cho chúng thêm quyền gì. `POST /app-intents` không nhận `canvasSteps` từ bất kỳ ai. Nhật ký kiểm tra ghi lại loại bước
nào đã làm với mục nào, không ghi tên hay lời trong ghi chú.

`POST /conversations/:id/questions/:questionId/answer` đưa cho ứng dụng những gì Clark yêu cầu màn hình làm khi tiếp tục
công việc, trong `hostControl`: một danh sách quyết định, giống quyết định đi kèm câu trả lời của một tin nhắn. Bên gọi gửi
`Accept: text/event-stream`, như app vẫn làm, thì nhận từng quyết định thành một khung `host-control` ngay khi lượt còn đang
chạy, báo lại màn hình đã làm gì như với một tin nhắn dạng luồng, rồi nhận `done` kèm `{ ok, note, timeline }`, hoặc
`error` kèm `{ status, code, message }`.

**Widget mà chat chưa nhận được** vẫn ở trên canvas; canvas vẫn mở và nói rõ điều đó cho tới lần thử tiếp theo.

`experience.canvas` (mặc định bật; Settings › Trải nghiệm) tắt canvas. Mọi thứ trên đó được giữ nguyên, chat vẫn làm được
mọi việc như trước, `/canvas` không còn được gợi ý, và câu có nhắc tới canvas được trả lời bằng cách bật lại.

**Cho các phần khác của client.** `@clarkcant/conversation-client` xuất những gì ống ngắm, mục tiêu giọng nói, giao diện
điện thoại hay phần xuất ảnh cần, nên không phần nào phải đọc markup của canvas. Thứ tự đọc duy nhất mà danh sách, số để
nói, khoảng chọn, bàn phím và Clark dùng chung là `readingRuns` trong `@clarkcant/contracts`.

| Module | Dùng để |
|---|---|
| `canvas/semantic-bounds.ts` | `visibleBounds(root, options)` liệt kê những gì đang hiện trên màn hình thành từng thứ: `ref` không đổi khi thu phóng, sắp lại hay vẽ lại một hàng, kèm nhãn, loại và khung theo toạ độ `viewport`, `canvas` hoặc `scene`. `boundsOf` tìm lại một thứ. Dùng được cho cả canvas và hội thoại cùng các widget đang mở trong đó; widget đang mở mới là đối tượng, không phải bản nằm trong tin nhắn. Widget tự đánh dấu các phần của mình bằng `data-semantic-node="loại:mã"`. |
| `canvas/selection.ts` | Chọn theo khoảng, theo vùng khoanh và theo lời, chỉ dựa trên mã |
| `canvas/canvas-capture.ts` | `withoutChrome(canvas, take)` chạy `take` trong lúc viền chọn, tay nắm, số và thanh công cụ được ẩn |
| `canvas/canvas-results.ts` | `thingKey` và `CanvasResult`: những gì đặt được lên canvas, mỗi thứ một định danh |
| `workspace/turn-snapshot.ts` | Những gì trang này đang hiện, dưới dạng `TurnSnapshot`, và bộ nhớ ngắn về nó trong lúc micro đang mở |
| `lens/lens-numbering.ts` | Những gì được đánh số và theo thứ tự nào |

**Mã nguồn từ trình soạn mã.** Với loại `code-symbol`, `resourceId` là mã của dự án và `symbol` là
`{ path, name, lines: [đầu, cuối] }`: một tệp nằm trong dự án đó, tên của đoạn mã trong tệp, và nhiều nhất 2.000 dòng đếm
từ 1. `revision` là bắt buộc, vì số dòng không có nghĩa gì khi không biết đếm trên phiên bản nào: `sha256:` kèm giá trị
băm của đúng những dòng ấy ở dạng UTF-8, nối bằng ký tự xuống dòng và không có ký tự đó ở cuối, cũng không tính ký hiệu
thứ tự byte (BOM) mà tệp có thể có ở đầu, hoặc `commit:` kèm mã commit đầy đủ. Node tự đọc tệp, lần nào cũng đọc lại. Dự án phải nằm trong thư mục mà người dùng cho phép, và tệp phải nằm
trong dự án sau khi đã đi theo các liên kết. Thay đổi ở chỗ khác trong tệp không ảnh hưởng đến tham chiếu. Khi chính những
dòng đó đổi hoặc dời chỗ thì kết quả là `REFERENCE_STALE`, kể cả ngay lúc tạo; commit không có trong kho mã này thì là
`REFERENCE_GONE`.

Sau đó "sửa hàm này", "have Claude fix this function" và "mấy hàm này" nói về đoạn mã vừa được chỉ vào gần nhất, hoặc tất
cả những đoạn mà tham chiếu còn hiệu lực. Clark được cho biết dự án, tệp và các dòng, còn coding agent mà người dùng gọi
tên nhận đúng những dòng ấy làm một phần đầu vào. Nếu mã đã đổi trong lúc đó, Clark nói rõ và không bắt đầu gì. Những dòng
có chứa khóa bí mật thì không được đưa cho agent. Khi chưa chỉ vào đâu, câu nói được hiểu như trước.
Vì câu nói tiếp theo của người dùng tác động lên đoạn mã đó, chỉ họ được gửi `code-symbol`: các [bề mặt máy](#mcp) bị từ
chối với `403 PERSON_ONLY`, còn các loại khác vẫn mở cho chúng. Trình soạn mã gọi route này qua HTTP.
[`docs/examples/point-at-code.mjs`](examples/point-at-code.mjs) gửi một tham chiếu như vậy từ shell hoặc từ bất kỳ
trình soạn mã nào chạy được lệnh: `node docs/examples/point-at-code.mjs src/account.ts 12-30 getUserId`. Chưa có phần mở
rộng nào cho trình soạn mã.

### Câu nói đang chỉ vào cái gì

"Xóa cái bên trái", "compare this with the one before" và "mấy ảnh vừa chụp" nói về màn hình đúng lúc câu bắt đầu. Trang
đang được nhìn cho biết trên đó có gì, còn node xác định người dùng muốn nói tới cái nào. Cấu trúc dữ liệu nằm trong
[`turn-snapshot.ts`](../packages/contracts/src/turn-snapshot.ts).

Bản ghi màn hình nêu trang, cảnh và phiên bản của cảnh, rồi từng thứ đang thấy theo mã đã lưu, tên, phiên bản và khung của
nó, kèm lựa chọn hiện tại, mục đang mở, những gì vừa xem trước đó và những gì ghim vào tin nhắn. Trong đó không có hình
ảnh, không có đường đi của con trỏ và không có gì từ clipboard. Bản ghi chỉ nằm trong bộ nhớ cho một câu, hoặc tối đa hai
phút khi câu hỏi về câu đó còn chờ trả lời, và không bao giờ được lưu.

| Cách | Đi như thế nào |
|---|---|
| Gõ | `turnScene: { version: 1, snapshot, captures }` trong thân tin nhắn, lấy đúng lúc gửi. Phần này không đọc được thì coi như trang không nói gì. |
| Nói | `turnScene: { version: 1, clientId }` trong khung xác thực của `/voice`, và `turnSceneVersion: 1` trong `ready`. Node gửi `turn-scene-ask` kèm mẫu âm thanh mà tại đó tiếng nói bắt đầu, và trang trả lời `turn-scene` với những gì đã hiện lúc ấy. |
| Bấm trong lúc nói | `turn-press` khi nút hoặc ngón tay nhấc lên đúng chỗ đã nhấn xuống, kèm số mẫu âm thanh trước và sau đó. Cuối câu, `turn-presses-ask` được trả lời bằng `turn-presses-sent`. Chỗ con trỏ đi qua hay dừng lại không bao giờ được gửi, và lần bấm từ trang khác không được gộp vào câu. Kéo, cuộn, nhấn giữ ngón tay, chạm thêm ngón thứ hai và chạm để dừng danh sách đang trôi không tính là bấm. Danh sách trên điện thoại được coi như canvas. |
| Ảnh vừa chụp | `turn-captures-ask` được trả lời bằng `turn-captures` với mã của các tệp đã lưu cho hội thoại. Chỉ đọc thư mục ảnh chụp màn hình mà người dùng đã cho phép trong ứng dụng desktop. Chưa cho phép thì câu trả lời là `off` và không có gì bị xem. "Mấy ảnh vừa chụp" chỉ đọc ảnh trong 15 phút gần nhất, còn khi nói số lượng ("hai ảnh vừa chụp") thì tìm lại nhiều nhất là một ngày. Câu bảo đừng dùng ảnh ("đừng gửi ảnh vừa chụp") thì không tìm ảnh nào. "Đừng xóa ảnh vừa chụp, thêm vào README" thì có dùng ảnh, nên ảnh được mang theo. Khi không lấy được ảnh, Clark vẫn nhận câu nói, kèm lý do. |
| Ảnh chụp một thứ cụ thể | "Mấy ảnh trang giá vừa chụp" và "the pricing page shots I just took" mang theo `about` trong `turn-captures-ask`. Trang so những từ ấy với tên tệp của 12 ảnh mới nhất và với tiêu đề của cửa sổ được chụp, nếu lần chụp có lưu lại. Trang chỉ mang những ảnh có tên nói đúng như vậy. Khi tên ảnh chưa cho biết chắc hoặc không ảnh nào khớp, `refused` là `unsure`: nhiều nhất 8 ảnh được lưu cho hội thoại, tin nhắn gõ nêu chúng trong `turnScene.candidates` mà không mang theo ảnh nào, và Clark hỏi là ảnh nào, kèm từng ảnh có đánh số. "Số 2", "hai cái đầu" hoặc "tất cả" sẽ làm tiếp câu ban đầu. Không ảnh nào bị xem nội dung để quyết định, nên ảnh có tên không nói lên điều gì thì người dùng phải tự chọn. |

`turn-targets`, là một khung trên `/voice` và một sự kiện của luồng tin nhắn, cho biết đã hiểu là cái nào và vì sao:
`named`, `numbered`, `pressed`, `pinned`, `selected`, `open`, `place`, `before` hoặc `answered`, mạnh nhất đứng trước. Với
`asking`, câu trả lời là một câu hỏi về đúng thứ còn thiếu, và một câu đáp như "số 2" hoặc "ảnh số 2" sẽ làm tiếp câu ban đầu. Chỉ lời đáp
nói đúng cái nào mới được coi là câu trả lời: "đừng xóa ảnh núi" hay "gửi ảnh núi cho Nam" là câu mới, và câu hỏi được bỏ đi. Với `gone`,
thứ đó không còn hoặc đã đổi, và không có gì khác được dùng thay cho nó.

**Khi không chỉ vào đâu.** Một yêu cầu trọn câu cho canvas cũng có thể gọi thứ cần làm bằng tên ("xóa ảnh biển"), bằng thứ tự
hoặc kích thước ("mở cái thứ ba", "xóa ảnh to nhất"), bằng một góc, bằng thứ nằm cạnh nó ("ảnh bên cạnh cái này"), hoặc bằng
"nó" và "cái còn lại". Mọi từ trong tên phải khớp với thứ đó, nên câu nói về chuyện khác vẫn tới Clark. Câu hỏi ("bạn xóa
ảnh biển à?") và chữ "bỏ" chỉ đi với một cái tên cũng vậy, trừ khi có nói "khỏi canvas". "Xóa ghi chú về khách mời" là ghi
chú trên canvas trước mặt, và chỉ khi ở đó không có cái nào tên như vậy mới là điều Clark ghi nhớ. Câu nhờ điều canvas không
có sẵn câu để hiểu ("đổi tên cái này thành Ngân sách", "make this bigger") hoặc nhờ hai việc cùng lúc cũng tới Clark: khi đó
Clark nhận được những gì lời nói chỉ vào, rồi [thực hiện](#một-yêu-cầu-trọn-vẹn-cho-canvas).

**Khi đổi ý.** Trong câu "xóa cái bên trái, à nhầm, cái bên phải", chỉ cái sau cùng là cái cần xóa. "Thôi khỏi" hoặc "never
mind" ở cuối câu giữ nguyên mọi thứ. Trong hai phút sau khi một câu làm canvas thay đổi, "hoàn tác" hoặc "undo" trong cùng
cuộc trò chuyện, trên cùng màn hình, sẽ trả lại như trước, còn "à không, cái bên phải" thì trả lại rồi làm với đúng cái đó: intent khi ấy có thêm
`canvasInstead: true`. Vào lúc khác, hãy nói "hoàn tác trên canvas" hoặc "undo on the canvas".
Nói câu đó ở màn hình khác, kể cả màn hình chỉ có cuộc trò chuyện, thì ở đó không có gì bị hoàn tác: Clark báo rằng thay đổi
đã làm ở màn hình kia. Câu gọi đúng thứ đã bỏ ("lấy lại mục vừa xoá", "restore what I deleted") thì lấy lại thứ bị bỏ gần
nhất, dù sau đó đã đổi thêm gì: intent là `canvas.undo` kèm `canvasRemoval: true`. Khi câu đó được chuyển tới Clark,
`control_app` cũng yêu cầu được đúng như vậy.

Thay đổi trên canvas sinh ra từ đó là một app intent bình thường, còn điều nhờ Clark thì tới Clark dưới dạng dữ liệu về
những thứ ấy. Lời nhận xét không nhờ làm gì, như "cái này khó thật", cho Clark biết đang chọn gì mà không giới hạn câu trả
lời vào đó. Lời còn đang được nhận dạng không làm gì cả, và một câu hay một bản ghi màn hình nhận lại lần nữa không được
dùng lại.

**Các số.** Chỉ con người mới bật, chọn, trả lại hay cất các số; `control_app` không làm được. Khi các số đang hiện, bản
ghi màn hình có thêm `lens`: số nào nằm trên thứ nào, số đó còn đúng không, và đang chọn gì. "Lấy từ 3 tới 8 trừ số 6",
"2 and 7", "thêm số 9" và "bỏ số 4" chỉ thay đổi lựa chọn. "Xóa số 2" là một việc làm với thứ đó và qua đúng các bước
kiểm tra như "xóa cái này"; "xóa hết các số" chỉ cất các số đi, còn mọi thứ vẫn ở nguyên đó. "Xóa hết" chỉ nói về các mục đã chọn khi đang
chọn mục nào đó, và về mọi thứ khi chưa chọn gì. "Mục 3 của hợp đồng" nói về bản hợp đồng còn "hai năm" là khoảng thời gian, nên không câu nào chọn số. Số không có, số nói hai lần, hoặc số mà thứ của nó đã đổi hay đã ra khỏi tầm nhìn đều bị từ
chối kèm các số đang có, và không phần nào của câu được thực hiện. Một số không bao giờ chuyển sang thứ khác; đánh số
lại sẽ tạo nhóm số mới. Nhiều nhất 99 thứ được đánh số. Những gì nằm bên trong một tấm ảnh, một ứng dụng trong khung hay
một hình vẽ thì không có số, và trang nói rõ điều đó. Không chụp hình và không hỏi model nào.

**Một chỗ trong thứ đó.** `lens.divide` đánh số các ô của một thứ như vậy thành một nhóm số riêng, với cùng thời hạn, cách
hoàn tác và cách từ chối. Mỗi ô là một mục loại `region`, có `ref` gồm ref của chính thứ đó và một hình chữ nhật:
`item:…/region:640,0,320,240@1280x720` là vùng 320 x 240 pixel nguyên, bắt đầu từ 640,0, của một thứ rộng 1280 và cao 720. Với
ảnh, đó là kích thước thật của ảnh, thu lại để mỗi cạnh không quá 8.192 pixel; với thứ khác, đó là kích thước khi được bày ra.
Mục này mang phiên bản của thứ đó, và ô của một thứ đã đổi bị từ chối như mọi số khác. Khi một
thứ có nhiều ảnh, nhãn nói rõ các ô nằm trên ảnh nào, và các ô biến mất khi ảnh khác thế chỗ. "Ô 5" và "square 5" chỉ được hiểu là
số khi các ô đang hiện. Clark nhận thứ đó kèm `onlyPart`, gồm hình chữ nhật ấy và kích thước dùng để đo.
[`context-lens.ts`](../packages/contracts/src/context-lens.ts) quy định cách ghi này.

### Dòng này của một thay đổi

Ở màn hình xem từng dòng thay đổi của một agent, người dùng chỉ vào một dòng rồi nói hoặc gõ "dòng này". Hình dạng dữ
liệu nằm ở [`diff-anchor.ts`](../packages/contracts/src/diff-anchor.ts). Các đường dẫn này dành riêng cho người dùng:
yêu cầu có dấu `cli-api`, `mcp` hoặc `relay` nhận `403 PERSON_ONLY`.

- `POST /conversations/{id}/diff-anchor` với `{version: 1, binding, headSha, digest, taskId, lineId?}` cho biết đang mở
  thay đổi nào và, khi có `lineId`, đang chỉ dòng nào. Mã dòng là `patchLineId(digest, path, line)`. Node tự đọc bản vá
  của đúng phiên bản đó, qua cùng các bước kiểm tra như `selected-patch`, và giữ dòng nó tìm thấy ở đó. `anchored` trả
  dòng đó kèm nội dung; `watching` là chưa chỉ dòng nào; `changed` là thay đổi nay đã ở phiên bản khác, còn `no-line` là
  phiên bản này không có dòng đó. `changed`, `no-line` và `unavailable` bỏ luôn dòng đang giữ. Nội dung dòng do client
  gửi lên bị từ chối như mọi trường thừa khác (`400`).
- `GET` trả `line` đang giữ và kết cục của câu nói gần nhất về dòng đó (`heard`: `asking`, `sent`, `declined`, `stale`
  `unavailable` hoặc `expired`). `asking` chỉ được báo khi một tiếng "đúng" còn được nhận. `DELETE` quên cả hai. Chúng
  chỉ nằm trong bộ nhớ của node, tối đa mười phút.
- Khi đang mở một thay đổi, câu gõ hay câu nói có "dòng này" được đối chiếu với thay đổi tại đúng lúc đó. Chỉ một câu rõ
  ràng là một trong vài câu hỏi trọn vẹn ("what does this line do?", "giải thích dòng này") mới đi thẳng vào lượt của
  model, kèm dòng trong phần dữ liệu. Mọi câu khác được coi là yêu cầu: được đọc lại kèm dòng trước, và chỉ đi vào lượt
  của model sau khi người dùng nói "đúng"; nói "không" thì không sửa gì. Tiếng "đúng" chỉ được nhận khi câu đọc lại ấy
  vẫn là tin nhắn mới nhất của cuộc trò chuyện: bất cứ gì được ghi vào sau đó, của người dùng, một chương trình, một kênh,
  một widget hay chính Clark, đều kết thúc lời chờ, vì nó có thể đang hỏi chuyện khác. Một lệnh, một tin nhắn kèm tệp,
  việc trả lời một thẻ câu hỏi hay thẻ duyệt, `POST /conversations/{id}/stop` và dừng khẩn cấp (`POST /stop`) cũng vậy. Một từ để dừng
  ("stop", "cancel", "thôi") không bao giờ là câu trả lời mà vẫn dừng đúng thứ nó vốn dừng. Sau hai phút, "đúng" hay
  "không" đến muộn được host trả lời rằng câu hỏi đã hết hạn. Khi lời chờ đã kết thúc mà không có gì được ghi vào (nút
  "Không" của tấm xem hay đóng tấm xem, chỉ dòng khác, một lệnh dừng), tiếng "đúng" ngay sau câu đọc lại cũng do host
  trả lời rằng câu hỏi không còn chờ nữa. Node chỉ giữ câu đọc lại trong bộ nhớ, nên điều này không còn sau khi khởi động lại. Thay đổi đã khác đi thì bị từ chối kèm lý do.
- Yêu cầu sửa dòng mà kèm tệp, đính vào tin nhắn gõ hay chọn trong lúc nói, thì không được nhận: host trả lời là chưa làm
  gì, và tệp vẫn ở ô soạn tin. Một câu hỏi trọn vẹn về dòng đó gửi kèm tệp là một lượt bình thường. Yêu cầu sửa dòng gửi
  bằng `/background …`, có tệp hay không, cũng không được nhận: việc chạy nền chỉ mang theo chữ, nên host trả lời là chưa
  làm gì.

### Đọc một hội thoại dài

Một hội thoại có thể dài hơn rất nhiều so với lượng một lần đọc nên mang, nên route timeline trả về một trang tin nhắn,
cũ trước mới sau, chọn theo số thứ tự tin nhắn (sequence): thứ tự node lưu các tin nhắn của một hội thoại.

| Query | Trang |
|---|---|
| không có, hoặc `after=N` | các tin nhắn ngay sau sequence `N`; không có tham số nghĩa là `after=0`, trang route này vẫn luôn trả về |
| `before=N` | các tin nhắn ngay trước sequence `N`, để cuộn ngược lên |
| `window=latest` | các tin nhắn mới nhất, là thứ hiện ra khi mở lại một hội thoại |

Chỉ được dùng tối đa một trong ba kiểu trên, và `limit` quyết định cỡ trang: từ 1 đến 500, mặc định 200. `instances=a,b`
mang theo cả các widget đó của hội thoại này, dù tin nhắn nào hiển thị chúng; mã không thuộc hội thoại này bị bỏ qua. Mọi
giá trị khác bị trả về `400 INVALID_SCHEMA`.

Mọi timeline, dù từ route này hay đi kèm một câu trả lời khác, đều có `window`:

```json
{ "version": 1, "fromSequence": 1901, "toSequence": 2100, "hasOlder": true, "hasNewer": false, "sequences": [1901, 1902, "..."] }
```

Trang chứa mọi tin nhắn đã lưu có `fromSequence <= sequence <= toSequence`, và không chứa tin nhắn nào khác.
`sequences` cho biết sequence của từng tin nhắn theo đúng thứ tự của `messages`. `hasOlder` nghĩa là
`before=<fromSequence>` đọc được trang nối liền với trang này, và `hasNewer` nghĩa là `after=<toSequence>` cũng vậy. Hai
trang có khoảng chạm nhau hoặc chồng lên nhau gộp thành một khoảng, không tin nhắn nào lặp lại và không có khoảng trống.
Bên trong khoảng của chính nó, trang đọc sau là đúng, nên một tin nhắn đã bị xoá sẽ biến mất. Các trang không chạm nhau
thì không thể nối với nhau, và bên đọc biết được điều đó chỉ từ các con số.

`cursor` sự kiện mà timeline cũng mang theo là một con số khác. Nó cho biết bên đọc đã thấy những sự kiện nào, chứ
không phải đang giữ những tin nhắn nào, và không bao giờ là con trỏ trang.

Route này còn trả về `replying`: lúc này có câu trả lời nào đang được viết trong hội thoại hay không. Bên đọc không phải là
bên đã hỏi, chẳng hạn trình duyệt thứ hai, có thể nói rõ điều đó rồi đọc lại thay vì gửi tin nhắn thêm lần nữa.

Mọi câu trả lời có mang hội thoại đều trả về trang mới nhất của nó. Điều này áp dụng cho gửi tin nhắn, sự kiện SSE
`done`, hành động của widget, ghim, trả lời câu hỏi và thẻ, và phê duyệt. Câu trả lời của một hành động widget còn mang
theo instance vừa được thao tác, và mọi timeline đều mang instance của các widget đang ghim, dù tin nhắn của chúng nằm ở
đâu. Bên đọc đang giữ lịch sử cũ hơn gộp trang đó vào những gì nó đang giữ thay vì bắt đầu lại từ đầu.

### Ai đã yêu cầu: nguồn gốc của một lượt

Node cũng ghi lại ai đã bắt đầu mỗi lượt, thành `origin` của tin nhắn người dùng, ngay khi nhận tin nhắn. Giá trị này
được đọc từ những gì gateway đã biết, không bao giờ từ thân request:

| `origin` | Khi nào |
|---|---|
| `person` | trang của chính node gửi tin nhắn (`x-clarkcant-surface: composer`), tin nhắn được nói, hoặc người dùng trả lời một thẻ hay bấm một hành động widget trong trang |
| `mcp` | MCP `ask_clark`, gửi kèm `x-clarkcant-surface: mcp` |
| `relay` | relay WebSocket, gửi kèm `x-clarkcant-surface: relay` |
| `cli-api` | mọi người giữ token khác: `clarkcant api`, một script, hoặc mọi giá trị khác của header |
| `automation` | tác vụ của một tự động hoá đã lên lịch hoặc thường trực |
| `peer` | tác vụ một node khác uỷ cho node này |
| `channel` | một tin nhắn trên kênh nhắn tin bên ngoài được gắn với cuộc trò chuyện (chỉ dịch vụ kênh của node đặt giá trị này) |

Một hành động widget được bấm với `mcp`, `relay` hoặc `cli-api` ghi những gì nó viết là của Clark: giá trị nó nhập vào
một widget ghép được đánh dấu là giả định, không phải do người dùng đưa, và thay đổi được liệt kê là của Clark.

Một trường trong thân như `"origin": "person"` bị bỏ qua, nên một bề mặt máy không thể tự nhận là người dùng. Token là
ranh giới tin cậy, giống như với `surface`: người giữ token tự gửi header của ô soạn thảo được xem như chính trang.

Nguồn gốc được chuyển cho chính sách thực thi như một phần của ý định, và được ghi trên thẻ duyệt mà lượt đó tạo ra,
trên dòng của nó trong `GET /activity` (`origin`), và trong nhật ký audit. Mặc định nó không đổi quyết định nào: một
lượt do ứng dụng AI bắt đầu qua MCP được quyết định y như tin nhắn của chính người dùng. Người muốn chặt hơn đặt
`machineTurns` của chính sách thành `"ask"` (preference `execution.machineTurns`, hoặc Cài đặt → Kiểm soát → Yêu cầu
từ chương trình khác). Khi đó một lượt từ `mcp`, `relay` hoặc `cli-api` sẽ hỏi trước một tác động rủi ro
(`external-write`, `destructive`, `financial`, `communication`, `media-capture`) mà chính sách lẽ ra đã chạy. Quy tắc
từ chối hoặc lệnh cấm vẫn thắng; việc đọc, ghi cục bộ, lượt của chính người dùng, tự động hoá và node ngang hàng không
đổi.

Nguồn gốc đi theo công việc mà nó bắt đầu:

- Khi người dùng duyệt một thẻ do lượt của một chương trình tạo ra, lượt tiếp tục sau khi duyệt vẫn giữ nguồn gốc của
  chương trình đó. Người dùng chỉ duyệt đúng một tác động, không duyệt phần còn lại trong kế hoạch của chương trình, nên
  với `"ask"` bước rủi ro tiếp theo vẫn được hỏi lại. Dòng audit và hoạt động của tác động đã duyệt cũng giữ nguồn gốc.
  Không ai gõ tin nhắn người dùng mà lượt đó trả lời, nên node lưu nó kèm
  `hostWritten: { "kind": "host-continuation", "version": 1 }`. Client vẽ tin nhắn như vậy thành một dòng lặng lẽ của
  host bằng ngôn ngữ của chính client ("Đã duyệt — Clark tiếp tục") thay vì lời của người dùng, và xử lý y như vậy với
  mọi kind hoặc version nó không biết; tìm kiếm và phần tóm tắt cho phiên mới đều bỏ qua nó.
- Với `/voice`, trang có thể hiện bản chép tạm để người nói theo dõi. Khoảng lặng trên máy
  không thể gửi yêu cầu hoặc trả lời câu hỏi phê duyệt. Live chờ đoạn cuối của lời nói hoặc
  tín hiệu kết thúc lượt không bị ngắt từ nhà cung cấp. Bộ nhận dạng riêng có thể nối tiếp câu
  khi kết nối lại. Nếu hết thời gian chờ mà chưa có bản chép cuối, máy bỏ qua yêu cầu còn dở
  và chờ tín hiệu bắt đầu nói mới. Hãy nói lại cả câu, kể cả phần đính chính. Khi bộ nhận dạng
  gặp lỗi, máy chỉ xử lý ngay những câu Live đã chốt. Phần còn dở phải chờ tín hiệu kết thúc
  của chính câu đó. Bản chép dự phòng trong bộ đệm không được trả lời thẻ đang chờ hoặc yêu cầu
  dừng tác vụ. Hãy kiểm tra thẻ rồi trả lời lại. Mã và giá trị băm của đề nghị phê duyệt phải
  khớp với lúc bắt đầu nói. Khi bạn xác nhận lệnh ứng dụng, thao tác trên widget hoặc trả lời
  câu hỏi, Clark đối chiếu với câu hỏi lúc bạn bắt đầu nói. Nếu không có tín hiệu bắt đầu,
  Clark dùng thời điểm nhận được những từ đầu tiên. Nếu câu hỏi đã đổi, hãy xem câu hỏi
  hiện tại và trả lời lại. Trước khi ghi nhận lựa chọn đã xếp hàng, Clark đối chiếu lại với
  cuộc trò chuyện. Nếu nhận nhiều tín hiệu bắt đầu nói trước khi có chữ, Clark bỏ qua câu
  trả lời có thời điểm bắt đầu không rõ. Hãy chờ Clark hỏi xong rồi trả lời lại. Nếu vẫn
  gặp lỗi, hãy mở phiên thoại mới. Cơ chế này không phát hiện được từ mà nhà cung cấp đã
  nghe sai và chốt.
- Với lệnh thoại trực tiếp trên widget, [bộ xử lý](../apps/runtime/src/widget-voice-action.ts)
  đối chiếu câu nói với nhãn thao tác của widget đang được chọn. Nếu nhận ra bạn rút lại lệnh
  hoặc chưa chọn rõ một thao tác, Clark dừng ở đó, không gọi widget, yêu cầu phê duyệt hay
  chuyển lệnh cho agent. Hãy nói lại một lựa chọn. Câu “Xem theo tuần, à không, xem theo tháng”
  chọn tháng. Câu hỏi không liên quan vẫn có thể chuyển cho agent.
- Mỗi đoạn nhận dạng đầu vào của Gemini Live hoặc bản chép của bộ nhận dạng riêng (kể cả
  phần nối từ phiên trước) có thể dài tối đa 8.000 đơn vị mã UTF-16. Nếu vượt giới hạn này,
  cổng thoại thông thường gửi `denied` với mã `VOICE_INPUT_TOO_LONG` và kết thúc phiên.
  Hãy mở lại mic và nói ngắn hơn. Không tự gửi lại phần đầu câu hoặc chuyển sang bản chép
  khác của cùng đoạn âm thanh. Phiên chỉ dùng để sửa ảnh vẫn báo `VOICE_PHOTO_UNAVAILABLE`
  và giữ nguyên ảnh xem trước.
- Để theo dõi tiến độ trong Chat khi nói với Clark, gửi `progressVersion: 1` và `conversationId` trong khung
  xác thực của `/voice`. Khi `ready` trả về cùng phiên bản, mỗi khung [voice-progress](../packages/contracts/src/voice.ts)
  chứa mã hội thoại, `turnId` là mã tin nhắn đã lưu của người dùng và một sự kiện để hiển thị.
  Nếu người nói đổi đích của yêu cầu mở trang web trước khi gửi lệnh, Clark xác nhận bằng giọng nói.
  Khi khung xác thực có `progressRevisions: true`, sự kiện `revised` xóa bản nháp của cùng lượt đó.
  Nếu thiếu tùy chọn này, máy chủ gửi `end` rồi `begin`. Tải lại Chat để hiện câu sửa. Nếu lệnh đã
  chạy, Clark không thể thu hồi và sẽ đề nghị bạn nói lại yêu cầu.
  Sau khi nhận yêu cầu, máy chủ gửi `begin`, rồi lần lượt gửi từng phần văn bản, suy luận và thời điểm bắt đầu
  hoặc kết thúc mỗi lần gọi công cụ nếu có. Khung `end` kèm mã phản hồi đã lưu nếu có. Lúc đó hãy tải lại lịch sử.
  Xóa tiến độ tạm khi ngắt kết nối. Không chạy lại công cụ, thực thi lệnh hay đọc thành tiếng nội dung khung tiến độ.
  Phụ đề và lời thoại bỏ qua biên nhận chạy lệnh và ghi chú về mô hình. Chat vẫn giữ các chi tiết này.
- Nếu nhà cung cấp báo có `supportsPreview`, hãy lưu `voice.voiceName` trước. Mở kết nối riêng đến
  `/voice` và chỉ gửi `{ type: "auth", token, voicePreview: { version: 1, voiceName: "Kore" } }` với tên
  giọng đã lưu hoặc `null` để dùng mặc định của nhà cung cấp. Máy chủ cần có kênh thoại trống. Máy chủ
  đọc một câu cố định, gửi một mẫu PCM16 đơn kênh ở 24 kHz (tối đa tám giây) rồi đóng kết nối, hoặc
  gửi `denied`. Không thu hoặc gửi âm thanh từ mic khi nghe thử. Đóng kết nối để hủy mẫu đang chờ.
  Nghe thử không tạo tin nhắn. Phiên thoại tiếp theo dùng giọng đã lưu cho mọi câu trả lời.
- Khi `ready` có `trayVersion: 1`, gửi [`{ type: "tray", version: 1, items }`](../packages/contracts/src/context-tray.ts)
  mỗi khi số mục trong khay ngữ cảnh thay đổi. Máy chỉ dùng con số này để phân biệt “bỏ ảnh thứ hai” nói về khay với
  lời nói thường. Với phiên mở kèm `attachmentSelection`, thêm `attachmentIds`: chúng thay các tệp mà yêu cầu tiếp theo
  mang theo. Micro thường không bao giờ nhận thêm tệp theo cách này. Tin nhắn gõ và `POST /app-intents` mang cùng con số
  đó trong `trayItems`. Lệnh có `trayNumbered: true` khi vị trí được nói bằng số vẽ trên mục, “ảnh 2”.
- `tray.remove` nêu một mục trong `trayPosition` hoặc nhiều mục trong `trayPositions`, số âm được đếm từ cuối lên. Khi có
  `trayExcept`, đó là những mục được giữ lại, còn mọi `item` hoặc `picture` khác được bỏ ra. Ứng dụng bỏ tất cả những mục
  đã nêu, hoặc không bỏ mục nào nếu thiếu một mục. Ứng dụng chỉ đọc `trayPosition` sẽ không thấy vị trí nào trong lệnh này
  và phải hỏi lại là mục nào.
- Để báo trạng thái phát, gửi `playbackVersion: 1` trong khung xác thực của `/voice`. Khi `ready` có cùng phiên bản,
  đếm mọi khung âm thanh nhị phân nhận được trên kết nối đó,
  bắt đầu từ một. Khi không còn âm thanh chờ giải mã hoặc phát, gửi `{ type: "playback-drained", version: 1, through: count }`.
  **Tắt tiếng Clark** ngắt phát ngay trên máy, bỏ âm thanh đang chờ và vẫn đếm các khung đã bỏ.
  Biên nhận chỉ cho biết hàng đợi đã hết. Micro và phụ đề hoạt động độc lập với loa.
  Bật tiếng lại chỉ phát các khung mới. Màn hình thoại nhớ lựa chọn trong cùng cửa sổ.
  Tiếp tục đếm qua các lần ngắt. Khi nhận `playback-interrupted`, bỏ âm thanh đang chờ, kể cả phần giải mã xong muộn.
  Nhà cung cấp có thể chuyển sang nghe khi loa vẫn đang phát. Chỉ số đếm khớp mới báo cho máy biết hàng đợi đã hết.
  Biên nhận này không thể trả lời câu hỏi đang chờ hay dừng tác vụ. Với trang cũ, máy ước tính thời gian phát dựa trên
  độ dài âm thanh đã gửi.
- Để tra tên mã trong một dự án đã chọn, gửi [`projectSelection`](../packages/contracts/src/composer-references.ts)
  trong frame xác thực `/voice` trên máy với `version: 1`, cùng `conversationId`, `projectId`, `label` chính xác
  trong chỉ mục và `revision` là UUID mới cho lần chọn này. Không gửi kèm lựa chọn tệp hoặc trang web. Chỉ
  thu âm khi `ready` có `projectSelectionVersion: 1`. Máy kiểm tra quyền quản lý hội thoại, quyền đọc và ghi
  nhận commit đầu mỗi nhánh Git cục bộ. Khoảng lặng chưa đủ để kết thúc yêu cầu.
  Khi nhận `check-voice-project`, gửi lại `requestId` và `revision` trong `voice-project-current`. Chỉ đặt
  `current: true` ở lần kiểm tra đầu tiên nếu lựa chọn vẫn còn nguyên. Trường hợp khác trả về false. Hội
  thoại thay đổi, lựa chọn hết hạn sau hai phút, thiếu phản hồi hoặc sai phiên bản đều làm lần tra cứu mất
  hiệu lực. Khi nhận `VOICE_PROJECT_UNAVAILABLE`, không tự mở mic thông thường. Phiên này chỉ cho trả lời
  câu hỏi chọn cách viết. Tin nhắn đã nhận chứa lời nói và tham chiếu dự án kèm mã commit đã xác định trong trường `note`. Bản nháp ở lại trên thiết bị
  soạn tin và danh sách commit ở lại trên máy giữ kho Git.
  [Lệnh giao Pi sửa](voice-live-provider.vi.md#giao-việc-riêng-cho-pi) ngay sau câu trả lời có thể tạo
  [tác vụ](../packages/contracts/src/tasks.ts) tương tác với `symbolEdit.version` bằng 1. Chỉ máy chủ xác định
  nguồn tác vụ này. Máy gắn lệnh với mã lựa chọn ban đầu, mã phương án, tên phân biệt hoa thường, đường dẫn
  tương đối, commit đích, định danh dự án và nhánh cùng commit đang mở ở thư mục gốc. Mỗi lựa chọn tạo tối đa
  một tác vụ. Máy khách không thể truyền đường dẫn hoặc gửi nguồn tác vụ này để bắt đầu công việc.
- Trên màn hình chào, chọn **Chỉnh một tấm ảnh**, thả hoặc dán ảnh PNG, JPEG hay WebP tĩnh để mở bản nháp riêng tư. Cửa sổ này giữ
  tối đa bốn ảnh cùng các chỉnh sửa trong lúc thiết lập. Khay này không đính kèm ảnh hay mở micro.
  Hãy xuất bản sao trước khi bỏ ảnh, tải lại trang hoặc đóng cửa sổ.
- Ảnh chọn từ thiết bị này có nút chỉnh sửa trong ô soạn tin: PNG, JPEG hoặc WebP tĩnh, đã ở trên node hay còn chờ trong
  trình duyệt. Ảnh loại khác, như HEIC, AVIF, TIFF hay WebP động, bị từ chối kèm các loại có thể lưu lại để dùng. Khi có
  đúng một ảnh như vậy đã ở trên node và không có tham chiếu
  khác, gõ “Chỉnh ảnh này” để mở cùng bản xem trước. Gõ “Làm sáng ảnh này, xoá thùng rác bên cạnh” cũng mở
  bản xem trước và thực hiện ngay tại đó, giống hệt khi nói câu này với **Chỉnh bằng giọng nói**. Câu đó không
  được gửi thành tin nhắn. Lệnh phải nhắc đến ảnh hoặc hình. Nếu không, chẳng hạn “Tăng độ tương phản” bên cạnh một
  ảnh chụp màn hình, hoặc khi có đính kèm tệp không phải ảnh, câu đó là tin nhắn gửi Clark. Nếu có nhiều ảnh, hãy chọn
  ảnh cụ thể. Trong trình duyệt đã đăng nhập, tệp vừa chọn nằm lại ở đó cho tới khi bạn bấm Tải lên. Lệnh gõ trước lúc
  đó vẫn nằm trong ô soạn kèm lời nhắc.
  Độ sáng, độ tương phản, độ bão hòa, phần cắt vuông và vùng chọn tính bằng pixel ảnh gốc chỉ được lưu
  trên thiết bị này. **Cắt vuông** vẫn giữ các pixel bên ngoài: **Bỏ cắt** đưa chúng trở lại mà không mất những gì đã chỉnh
  sau đó. Bạn có thể hoàn tác và làm lại trên từng ảnh khi ảnh vẫn còn trong bản nháp.
  Hãy xuất bản sao PNG trước khi gửi, bỏ tệp hoặc tải lại trang. Tin nhắn vẫn dùng bản gốc. Muốn gửi
  bản đã chỉnh, hãy đính kèm riêng bản sao, hoặc khoanh một phần rồi bấm **Đính kèm riêng vùng này**: phần đó thành một
  tệp PNG riêng (hoặc JPEG nếu PNG vượt quá 25 MiB, bản sao xuất ra của ảnh lớn cũng vậy) cạnh ảnh gốc, có ghi cắt từ ảnh nào. Ảnh gốc vẫn đi cùng tin nhắn cho tới khi bạn bỏ ra. Ảnh nào cũng được tới 25 MiB, nên bản sao đã
  chỉnh luôn mở lại được. PNG tĩnh 8 bit, không xen kẽ, màu sRGB hoặc không gắn thông tin màu, không có EXIF, tối đa 8.192 pixel
  mỗi cạnh và 16.777.216 pixel tổng cộng được chỉnh trên chính pixel của tệp. Mọi PNG tĩnh khác, JPEG và WebP được đọc đúng
  như trình duyệt hiển thị và thu nhỏ cho vừa các giới hạn pixel đó; khung chỉnh ảnh nói rõ khi ảnh bị thu nhỏ. PNG tự ghi
  kích thước gấp hơn bốn lần giới hạn đó, tệp bị cụt và ảnh động bị từ chối.
  Bản desktop cần tên tệp mới và hệ thống tệp hỗ trợ liên kết cứng.
  Bản desktop cũ hoặc nơi lưu không hỗ trợ thao tác này sẽ từ chối lưu. Khi dùng trình duyệt,
  tệp được tải xuống theo cài đặt của trình duyệt.
- **Xóa vật thể** chạy trên thiết bị cho cả ảnh nháp riêng tư và ảnh đính kèm. Khoanh sát vật thể hoặc nhập tọa độ,
  chừa một phần nền bên ngoài. **Tạo bản xem thử** bắt đầu lấp vùng khoanh bằng màu xung quanh trong
  tiến trình nền. Công cụ phù hợp với nền đơn giản và chưa tự nhận diện vật thể. Quá trình chỉnh không
  gửi ảnh ra ngoài và không tính phí. Kết quả được giữ riêng theo từng ảnh, gắn với mã băm tệp gốc,
  phiên bản đầu vào, các điều chỉnh, vùng khoanh và mã băm điểm ảnh trước và sau khi xử lý. Bạn có thể
  tiếp tục chỉnh hoặc mở lại cùng bản nháp để so sánh. **Dùng bản này** áp dụng kết quả theo phiên bản
  đầu vào đã chọn. Hoàn tác khôi phục bản đang chỉnh ngay trước khi áp dụng. **Bỏ kết quả** giữ nguyên
  bản đang chỉnh. Khi bạn bấm dừng hoặc quá 30 giây, thiết bị dừng xử lý và không tự thử lại.
  Nếu chưa xác nhận được kết quả, đóng thông báo trước khi tạo yêu cầu mới.
  Mỗi lần khoanh tối đa 1.048.576 điểm ảnh. Mỗi ảnh giữ tối đa tám lần lấp vùng và 16 MiB dữ liệu vùng
  đã lấp, tính cả hoàn tác và làm lại. Khi đầy, xuất rồi mở bản sao để tiếp tục và giữ nguyên lịch sử cũ.
- **Xóa bằng dịch vụ ảnh** là lựa chọn thứ hai ở cùng chỗ, dành cho ảnh đính kèm có nền quá phức tạp với cách lấp
  trên thiết bị. Bạn cần lưu key trong Cài đặt → AI & Định tuyến → Chỉnh ảnh. Khi chưa có key, mọi thao tác trên thiết bị vẫn
  dùng được và khung này nói rõ còn thiếu gì. Trước lần gửi đầu tiên, khung nêu ảnh và phiên bản, dịch vụ nhận,
  những gì rời khỏi máy kèm kích thước và dung lượng, và giá niêm yết, hoặc nói là chưa biết giá. **Cho phép và gửi** ghi nhận một lần cho dịch
  vụ này, các lần sau chỉ cần một lần bấm. Bạn có thể xóa key và tắt quyền trong Cài đặt. Bản ảnh đang chỉnh và mặt nạ
  của vùng đã khoanh được gửi đi. Tên tệp, lời của bạn và cuộc trò chuyện thì không. Dịch vụ nhận PNG, nên với
  JPEG, WebP hoặc PNG chỉ trình duyệt đọc được, ứng dụng tạo một bản sao PNG của ảnh đúng như đang hiện. Ảnh đã cắt chỉ gửi
  phần đang hiện. Với ảnh lớn hơn cỡ dịch vụ nhận, hãy khoanh vật thể trước: chỉ phần quanh đó rời khỏi máy. Lần gửi nào,
  kể cả sau khi đã cho phép, cũng nói rõ là trường hợp nào. Bản sao được tạo trước khi hỏi, và đúng những byte đó được gửi:
  nếu ảnh hay vùng khoanh thay đổi giữa chừng thì không gửi gì và khung nói rõ điều đó. Clark chỉ dùng phần nằm trong
  vùng khoanh của ảnh trả về. Phiên bản đã gửi được giữ nguyên và tệp gốc không bao giờ thay đổi.
  Trong lúc chờ, bạn cứ chỉnh tiếp, đóng trình chỉnh ảnh hoặc làm việc khác. Kết quả đến muộn là một phiên bản
  riêng, tạo từ đúng bản đã gửi. Hãy so sánh rồi chọn **Dùng bản này** hoặc **Bỏ kết quả**. Hoàn tác đưa về bản đang chỉnh
  trước đó và không hoàn lại phí. Node giữ kết quả cho tới khi bạn bỏ: sau khi tải lại trang hoặc khởi động lại, ảnh
  được liệt kê phía trên ô nhắn tin cho tới khi bạn xuất hoặc bỏ. Khi mở cùng một ảnh trên hai màn hình, mỗi màn hình giữ
  chỉnh sửa riêng. Nếu một bên bỏ kết quả mà bên kia đang dùng, bên kia báo rằng chỉ còn ở đó giữ kết quả.
  Nếu không nhận được trả lời, kết quả được ghi là chưa rõ. Clark hỏi lại dịch vụ bằng mã yêu cầu của chính dịch
  vụ khi có mã, và không bao giờ tự gửi lại. **Gửi lại** là quyết định của bạn và nút này nói rõ có thể bị tính phí lần nữa.
  Các [route](#chỉnh-ảnh-qua-dịch-vụ-ảnh) giống nhau với mọi dịch vụ.
- **Chỉnh bằng giọng nói** chỉ dùng cho ảnh đính kèm. Tính năng này nghe một lệnh cho bản đang xem. Thử nói
  “Làm sáng ảnh này”, “Giảm độ tương phản 20”, “Đặt độ sáng 20”, “Độ bão hòa về 0”, “Cắt vuông”, “Xem ảnh gốc”, “Xem bản
  sửa”, “Hoàn tác” hoặc “Làm lại”. Một câu có thể yêu cầu tới bốn thay đổi: “sáng hơn một chút, tăng tương phản rồi cắt
  vuông”. Cả câu là một bước hoàn tác. Câu có phần chưa hiểu thì không thay đổi gì.
  Cách nói thường ngày đều dùng được ở cả hai ngôn ngữ, và tiếng Việt gõ không dấu cũng được: “ảnh hơi tối, làm sáng lên
  chút”, “make this picture a bit lighter”. Mức thay đổi mặc định là 10, “một chút” là 5, “thật nhiều” là 20. Câu hỏi về
  bức ảnh, hay yêu cầu về nền hoặc phần khác của trang, không phải lệnh chỉnh ảnh. Thanh trượt có giới hạn từ −100 đến 100. Giá trị vượt quá được đưa về
  đầu gần nhất, và câu trả lời nói đúng giá trị đã đặt. “Làm sáng ảnh này, xoá thùng rác bên cạnh” tăng độ sáng và mở công cụ
  khoanh vùng.
  “Xóa vật thể” chỉ mở công cụ khoanh vùng. Cả hai lệnh đều chưa chạy xử lý hoặc áp dụng kết quả.
  Với lệnh chưa hỗ trợ, Clark sẽ hỏi lại. Cùng câu đó khi gõ trong ô soạn, hoặc khi nhờ Clark trong hội thoại, trở thành
  cùng các chỉnh sửa có kiểu. Clark thực hiện bằng thao tác ứng dụng `photo.edit` (`photoEdits`) trên ảnh đang mở, đang đính
  kèm hoặc vừa gửi. Dừng mic vẫn giữ bản xem trước và công việc nền.
  Frame xác thực `/voice` chỉ có `type`, `token` và `photoEdit: { version: 1, revision }` với UUID mới.
  Dịch vụ nhận dạng nhận âm thanh từ mic. Yêu cầu không kèm ảnh, lịch sử trò chuyện, danh sách tệp
  hay mã hội thoại. Chỉ mở mic khi `ready` có `photoEditVersion: 1` và `willRecord: false`.
  Node gửi tối đa một `{ type: "photo-edit", version: 1, revision, edit }` rồi đóng kết nối, không lưu
  lượt hội thoại. Muốn nhận gợi ý khoanh vùng, đợi `photoRemovalVersion: 1` trong `ready` rồi gửi
  `{ type: "photo-removal", version: 1, revision }` đúng một lần với cùng mã phiên bản trước khi gửi
  âm thanh. Nếu một bên chưa hỗ trợ, kết quả vẫn là `clarify`.
  Muốn nhận mọi thứ trong một câu, đợi `photoEditsVersion: 2` trong `ready` rồi gửi
  `{ type: "photo-edits", version: 2, revision }` thay cho frame đó. Câu trả lời khi ấy là
  `{ type: "photo-edit", version: 2, revision, edits }` với một đến bốn mục `adjust` (tăng giảm), `set` (đặt giá trị), `crop` và,
  ở cuối, `select-removal`; hoặc một trong `undo`, `redo`, `before`, `after` và `clarify`. Client không yêu cầu vẫn nhận một lệnh
  phiên bản 1 như trước, và nhận `clarify` với câu mà phiên bản 1 không diễn đạt được: không bao giờ chỉ nhận một phần.
  Xem [cấu trúc dữ liệu](../packages/contracts/src/voice.ts). Chỉ áp dụng kết quả khi
  bản xem trước tương ứng vẫn đang nghe. Chỉnh thủ công, đóng hoặc ẩn bản xem trước, mất kết nối
  hoặc hết 30 giây đều dừng yêu cầu. Không tự thử lại, gọi công cụ hay xuất ảnh.
- Người dùng có thể chọn tệp cho một yêu cầu bằng giọng nói. Gửi `attachmentSelection: { version: 1, attachmentIds }`
  cùng mã hội thoại trong frame xác thực của `/voice`. Dùng từ một đến tám mã tệp đã tải lên, không trùng, theo thứ tự
  hiển thị. Ô soạn hiển thị ảnh thu nhỏ từ thiết bị khi bạn chọn, thả hoặc dán ảnh và tải bản gốc lên hội thoại.
  Nếu có từ hai tệp, bạn có thể dùng các mũi tên để đưa từng tệp lên trước hoặc ra sau, hoặc bỏ tệp không muốn gửi.
  Tin nhắn bằng chữ và **Hỏi bằng giọng nói** đều dùng thứ tự hiển thị lúc gửi. Đổi thứ tự không làm tệp tải lên lần nữa.
  Trước khi gửi âm thanh, kiểm tra `ready` có `attachmentSelectionVersion: 1`. Nút mic thông thường không gửi tệp.
  Lệnh ứng dụng, thao tác trên widget, câu trả lời cho yêu cầu xác nhận, câu hỏi đang chờ và bản chép lời tạm thời đều
  giữ nguyên tệp đã chọn. Yêu cầu đầu tiên gửi cho agent sẽ dùng các tệp này. Trong hai phút kể từ khi xác thực, node
  kiểm tra lại chủ sở hữu, hội thoại, thông tin tệp và mã băm nội dung. Nếu tệp không hợp lệ, phiên kết thúc mà không
  tự gửi lại riêng phần lời. Chỉ bỏ các mã tệp khớp với biên nhận `{ type: "attachments-used", attachmentIds }` sau khi
  lưu tin nhắn người dùng. Biên nhận chỉ xác nhận việc lưu. Đóng trước khi nhận tin nhắn thì ô soạn vẫn giữ tệp.
  Bản nháp gõ bằng chữ luôn được giữ riêng.
- Khi có ít nhất hai tệp sẵn sàng, bấm **Chọn tệp khi nói** rồi chọn từng tệp theo thứ tự mong muốn.
  Chọn lại để bỏ tệp. Di chuột hay chuyển tiêu điểm không thay đổi thứ tự. Các tệp còn lại vẫn ở ô soạn tin.
  Nếu hội thoại này có lệnh hay tác vụ đang chờ duyệt, bạn chưa thể dùng chế độ này. Node kiểm tra trước
  khi bắt đầu và kiểm tra lại trước khi dùng tệp. Việc chọn tệp không thể thay cho quyết định duyệt.
  Gửi `attachmentPickVersion: 1` cùng danh sách tệp trong `auth` và kiểm tra cả hai phiên bản trong `ready`
  trước khi mở mic. Mỗi `attachment-pick` có `version: 1`, `sequence` liên tiếp từ 1 đến 64, `attachmentId`,
  `selected`, `since` và `through`. Đếm số mẫu PCM 16 kHz đã gửi qua kết nối này. Dùng số mẫu đã chuyển
  trước sự kiện bấm nút làm `since`. Gửi số thứ tự đến luồng thu âm. Khi nhận lại số thứ tự trên cùng
  cổng truyền âm thanh, gửi lựa chọn kèm số mẫu hiện tại trong `through`. Cách này tính cả những khối
  đã thu nhưng còn chờ chuyển khi người dùng bấm. Node đối chiếu số mẫu và lấy khoảng từ `since` đến
  hết khối âm thanh sau khi nhận lại số thứ tự. Với mỗi lần bấm, kể cả
  khi bỏ chọn, toàn bộ khoảng đó phải nằm trong đoạn có tiếng nói đầu tiên do nhà cung cấp dịch vụ nhận dạng
  xác định. Node đối chiếu vị trí mẫu âm thanh đầu vào nên bản chép lời đến muộn không thể kéo dài đoạn này.
  Mốc bắt đầu và kết thúc đoạn nói không cho biết thời điểm của từng từ hay từng câu.
  Trong thời hạn hai phút ban đầu, cả thời gian thực và lượng âm thanh tính từ lần bấm đầu đều không được
  vượt quá 15 giây. Khoảng lặng không tự chốt yêu cầu. Nếu bản chép lời cuối cùng đến trước, node chờ tối đa
  bốn giây để nhận đủ hai mốc. Khi có cả bản chép lời và hai mốc, node gửi `freeze-attachment-picks`.
  Ứng dụng tự gửi lại phiên bản, số thứ tự và danh sách mã theo đúng thứ tự trong `attachment-picks-frozen`
  trong vòng bốn giây nếu khớp hoàn toàn. Chỉ `attachments-used` xác nhận đã lưu.
  Nếu thiếu mốc, mốc không rõ ràng, khoảng bấm vượt qua một mốc, có tin nhắn khác hay tương tác đang chờ,
  hoặc danh sách trống hay không khớp, node hủy yêu cầu với mã `VOICE_ATTACHMENTS_UNAVAILABLE`.
  Kết thúc, tắt mic hoặc mất kết nối trước khi hai bên thống nhất cũng hủy yêu cầu. Node không tự gửi lại
  riêng phần lời. Hãy xử lý yêu cầu đang chờ duyệt nếu có, rồi thử lại với các tệp vẫn còn trong ô soạn tin.
- Để sửa đích sau khi gửi ảnh PNG bằng giọng nói, hãy đợi Clark trả lời rồi nói, chẳng hạn “Thêm mấy ảnh vừa rồi
  vào README của Atlas.” Bạn có thể dùng lại ảnh một lần ở lượt nói kế tiếp trên cùng kết nối trong thời hạn hai
  phút ban đầu. Node kiểm tra lại tin nhắn gần nhất của người dùng, thứ tự tệp và nội dung từng ảnh. Không dùng lại
  ảnh khi có tương tác hoặc yêu cầu duyệt đang chờ, đã có tin nhắn khác của người dùng hoặc đã có tác vụ README
  cho yêu cầu đầu tiên.
  Nếu chấp nhận câu sửa, node lưu lại các tham chiếu trên tin nhắn mới và không gửi thêm biên nhận
  `attachments-used`. Nếu không thể dùng lại ảnh, hãy kiểm tra yêu cầu trước rồi chọn lại ảnh.
- Để tạo bản nháp README, hãy nêu tên một dự án Git cục bộ đã được lập chỉ mục, nhắc đến README và đính kèm
  [ảnh đã chọn](../apps/runtime/src/selected-images.ts) trong cùng một yêu cầu bằng chữ hoặc giọng nói. Gửi từ một
  đến tám ảnh PNG tĩnh theo thứ tự mong muốn, không trùng, không trống, tổng dung lượng tối đa 8 MiB. Chỉ host mới đặt
  trường tùy chọn [`TaskRecord.origin.readmeImages`](../packages/contracts/src/tasks.ts) trên tác vụ `interactive`.
  Phiên bản 1 gắn tin nhắn và dự án với kho mã, nhánh, HEAD, mã băm của lựa chọn và số ảnh. Các tham chiếu đến
  tệp đính kèm vẫn nằm trên tin nhắn theo đúng thứ tự. Thông tin này không cấp quyền ghi.
  Khi chủ máy yêu cầu trực tiếp, chẳng hạn “Thêm mấy ảnh này vào README của Atlas”, Clark dùng
  [tin nhắn đã nhận](../apps/runtime/src/readme-images-turn.ts) trước khi định tuyến đến mô hình ở cả hai
  API gửi tin nhắn và khi dùng giọng nói. Clark kiểm tra quyền đọc rồi xác minh lại ảnh đã chọn, kho Git
  và dự án đích trước khi xếp hàng tạo bản nháp trong bản sao riêng. Tác vụ vẫn cần quyền ghi cục bộ.
  Luồng này không cần mô hình trò chuyện. Giọng nói vẫn cần bộ nhận dạng. Chờ báo cáo để xác nhận kết quả.
  Bản nháp bị lỗi hoặc bị dừng cũng được báo bằng `task-summary-card`: `outcome` là `failed` hoặc `cancelled`,
  `evidence` là `not-verified`, không có `readmeReview`, và `summary` nói lý do, rằng bản gốc vẫn giữ nguyên và bước
  tiếp theo. Khi host không biết chỉnh sửa đã có hiệu lực hay chưa, `outcome` là `not-verified`.
  Duyệt quyền ghi không khôi phục quyền đọc đã thu hồi. Nếu chưa rõ đích, hãy nói “README của Atlas”
  và thay Atlas bằng tên chính xác của dự án.
- Khi [chụp trang web công khai](browser-computer-use.vi.md#kiểm-tra-trang-chủ-công-khai-của-dự-án),
  [thẻ kết quả](../packages/contracts/src/surfaces.ts) của host có trường `websitePreview` nếu có một ảnh hoặc
  `websiteShots` nếu có hai ảnh đã xác minh. Đọc hai phần tử `{ slot, preview }` theo thứ tự trong mảng.
  Ban đầu, `overview` (trang chủ) đứng trước `section` (trang hướng dẫn). Sau khi chụp lại, thứ tự có thể
  đảo ngược. Hai ảnh có mã băm khác nhau và hết hạn cùng lúc.
  Ứng dụng của người dùng gọi `POST /tasks/{taskId}/website-preview` riêng cho từng ảnh. Gửi nguyên đối tượng
  `websitePreview` hoặc từng `websiteShots[i].preview` trong phần thân yêu cầu (`version: 1`, `conversationId`,
  `digest`, `width`, `height`, `expiresAt`). Mỗi lần gọi trả về `image/png` với `Cache-Control: no-store`,
  mã `403` khi máy yêu cầu hoặc `410` khi ảnh đã hết hạn, không khớp hay không còn khả dụng.
  Trước khi tải tệp đính kèm lên, hãy đọc và kiểm tra lại từng ảnh PNG theo thứ tự người dùng đã chọn.
- Khi yêu cầu có nêu cả dashboard, thẻ kết quả có thêm [`protectedShot`](../packages/contracts/src/surfaces.ts):
  `shotId`, `conversationId`, `target`, `reason`, `headless`, `ways` và `expiresAt`. Trường này cho biết ảnh đó đang
  chờ người dùng, chưa phải ảnh đã chụp. Ứng dụng máy tính chụp một vùng kèm `shotId` để tham chiếu mang theo mã này,
  rồi gọi `POST /tasks/{taskId}/desktop-shot` với `version: 1`, `conversationId`, `shotId`, nguyên tham chiếu vùng chụp
  trong `ref`, số mili giây tham chiếu đó còn hiệu lực theo đồng hồ của chính máy chụp trong `remainingMs` và ảnh PNG
  trong `contentBase64` (tối đa 8 MiB). Node đếm lùi khoảng đó từ lúc ảnh đến lần đầu và không bao giờ so giờ của hai
  máy. [Host](../apps/runtime/src/desktop-shot.ts) trả `200`
  kèm `card` xem trước riêng. Gửi lại đúng ảnh đó sẽ nhận lại đúng thẻ cũ. Các mã từ chối: `400 INVALID_SCHEMA`,
  `403 CAPTURE_NOT_ALLOWED`, `403 PERSON_ONLY` khi máy yêu cầu, `409` với `SHOT_MISMATCH`, `CAPTURE_CHANGED`,
  `SHOT_TAKEN` hoặc `SHOT_BUSY`, `410` với `SHOT_NOT_WAITING` hoặc `CAPTURE_EXPIRED` và `422 CAPTURE_REFUSED` khi ảnh
  trống hoặc trùng. `SHOT_TAKEN` cũng có nghĩa là cửa sổ dòng lệnh đã chia sẻ ảnh cho lần chụp này trước.
- Khi người dùng yêu cầu chụp lại ảnh theo số thứ tự, gửi yêu cầu kèm
  [`websiteReview`](../packages/contracts/src/website-review.ts) qua `/messages` hoặc `/messages/stream`.
  Không gửi kèm tệp hay tham chiếu. Chỉ được có một bản xem trước trên màn hình và cả hai ảnh phải sẵn sàng.
  Gửi `version: 1`, `taskId`, `cardId`, `conversationId` và mã `revision` mới cho lần xem này. Liệt kê hai
  phần tử `{ slot, digest }` trong `shots` theo thứ tự hiển thị. Số thứ tự tính theo vị trí hiện tại, kể cả
  khi người dùng đã đổi chỗ hai ảnh. Nếu thiếu cặp ảnh hoặc cặp ảnh không còn hợp lệ, host sẽ hỏi lại.
- Với câu “Thử lại ảnh dashboard”, gửi cùng đối tượng `websiteReview` cho cặp ảnh công khai ban đầu còn hạn.
  Yêu cầu ban đầu phải bao gồm dashboard. Khi máy bận hoặc lần duyệt trước kết thúc mà chưa chia sẻ,
  người dùng được thử lại một lần trước khi ảnh hết hạn. [Host](../apps/runtime/src/dashboard-review.ts)
  kiểm tra lại quyền và hỏi lại người vận hành tại máy. Ứng dụng khách không thể tự duyệt việc chụp ảnh
  hay thay thế bản xem trước đã chia sẻ.
- Với [giọng nói](../apps/runtime/src/voice-session.ts), gửi cùng đối tượng `websiteReview` khi xác thực
  qua `/voice`, không kèm `attachmentSelection`. Chỉ gửi âm thanh khi `ready` có `websiteReviewVersion: 1`.
  Chỉ lượt nói đầu tiên được dùng cặp ảnh này. Khi nhận `freeze-website-review`, hãy trả lời trong hai giây
  bằng `{ type: "website-review-current", requestId, current }`. Gửi lại đúng mã yêu cầu và chỉ đặt `current`
  thành `true` nếu cặp ảnh vẫn hiển thị liên tục và không thay đổi. Phản hồi này không thể chọn cặp ảnh khác.
- Để sửa danh sách ngay trên trang, ứng dụng của người dùng có thể gửi thêm `websiteEdit` với `version: 1`
  và mã `revision` trong cùng khung xác thực. Dùng mã phiên bản của cặp ảnh `websiteReview` đang hiển thị.
  Khi còn một ảnh, bỏ trường chứa cặp ảnh và chỉ cho phép hoàn tác. Kiểm tra `websiteEditVersion: 1` trong
  `ready` trước khi bật tính năng sửa bằng lời. Nếu máy chủ chưa hỗ trợ, hãy dùng nút dưới ảnh. Phiên thoại
  và các lệnh chụp lại đã được hỗ trợ vẫn dùng được. Câu hỏi và yêu cầu phê duyệt đang chờ được ưu tiên.
  Chỉ lượt nói đầu tiên có thể thao tác trên bản xem trước.
- Khi nhận `freeze-website-edit`, trả lời bằng `{ type: "website-edit-current", requestId, current }` trong hai giây.
  Chỉ xác nhận khi danh sách vẫn hiển thị, chưa thay đổi và cho phép sửa. Kiểm tra lại khi nhận
  [`apply-website-edit`](../packages/contracts/src/website-review.ts) có cùng mã yêu cầu và phiên bản.
  Trong hai giây kể từ khi xác nhận, thực hiện tối đa một thao tác `swap`, `omit-first`, `omit-second` hoặc `undo`.
  Trả về `{ type: "website-edit-result", requestId, applied }`. Nếu thiếu phản hồi khớp, kết quả chưa xác định.
  Không tự gửi lại. Lệnh sửa và chụp lại dùng chung một lượt. Lệnh gõ trong ô soạn tin dùng cùng thao tác
  cục bộ với nút bấm. Cả hai cách đều không cấp quyền chụp, lưu hay chia sẻ ảnh.
- [Host](../apps/runtime/src/website-capture-task.ts) kiểm tra cả hai mã băm và kiểm tra lại quyền đọc,
  quyền chụp cho cả tác vụ gốc lẫn tác vụ chụp lại. `websiteReview` không cấp quyền truy cập. Mỗi thẻ nguồn
  chỉ cho phép một tác vụ chụp lại, kể cả khi gửi lại yêu cầu. Nếu thành công, dùng mã tác vụ trên thẻ mới
  để xem cả hai ảnh. Ảnh PNG còn lại, thứ tự hiển thị và hạn xem ban đầu đều được giữ nguyên.
- Kết quả tác vụ do máy chủ ghi có thể kèm một [mốc Git](../packages/contracts/src/surfaces.ts) cho mỗi kho
  trong `task-summary-card.gitObservations`. Bản nháp có ảnh giữ nguyên thẻ cũ. Gửi tham chiếu xem lại đến
  `POST /tasks/{taskId}/readme-review?includeGitObservation=1` để nhận `gitObservation` khi bản nháp
  đã thay đổi và vẫn còn đủ bằng chứng. Nếu bỏ tùy chọn này, phản hồi giữ nguyên định dạng cũ.
  Để đối chiếu, gửi nguyên một mốc từ một trong hai nguồn đến API dành riêng cho người dùng
  `POST /tasks/{taskId}/diff-status`. Mục này xác định cuộc trò chuyện, lần chạy cục bộ, phiên bản tác vụ khi
  được nhận, kho, commit gốc, HEAD, mã băm thay đổi và thời điểm ghi nhận. Trường thừa trả `400`. Yêu cầu có
  dấu `cli-api`, `mcp` hoặc `relay` nhận `403`. Phản hồi dùng `Cache-Control: no-store`.
  `current` và `stale` kèm `headSha`, `digest` và `observedAt` tại lần kiểm tra. Commit mới, thay đổi đã hoặc
  chưa đưa vào vùng chờ và tệp Git chưa theo dõi đều có thể làm kết quả cũ mất hiệu lực. Khi mất tham chiếu,
  thiếu quyền hoặc không đọc đủ, chỉ trả `unavailable`. Không suy ra mã đã được duyệt, kiểm thử đã qua hoặc
  đã có quyền gộp. Với bản nháp có ảnh, tùy chọn này xuất hiện khi việc kiểm tra README báo có thay đổi.
  Tác vụ lập trình tự động trên máy chỉ có kết quả đối chiếu khi đã chạy và lưu được bằng chứng.
  [Giới hạn hẹn giờ trên máy mới](https://github.com/digitopvn/clarkcant/issues/857) vẫn còn.
- Sau khi Pi sửa thành công một tệp đã chọn trên máy, hoặc một coding agent đã cài chạy thành công,
  `POST /tasks/{taskId}/diff-status?includeSelectedPatch=1` có thể trả thêm `canPreviewPatch: true`. Bỏ tùy chọn này để giữ phản hồi cũ. Khi người dùng yêu cầu xem,
  gửi `{version: 1, binding, headSha, digest}` đến API dành riêng cho người dùng `POST /tasks/{taskId}/selected-patch`.
  Dùng nguyên mốc Git trên thẻ gốc làm `binding`, lấy HEAD và mã băm từ lần đối chiếu mới nhất.
  Clark tự xác định tệp rồi kiểm tra lại quyền và Git. Trường thừa như đường dẫn sẽ trả `400`.
  Phản hồi dùng `no-store`. Chỉ `available` kèm `headSha`, `digest`, `observedAt` và bản vá UTF-8 đầy đủ
  trong `patch` so với commit gốc (tối đa 32 KiB). Ở commit gốc, bản sao chỉ được có một tệp sửa chưa đưa
  vào vùng chờ. Nếu đã commit, chỉ tệp đó được thay đổi và bản sao phải sạch. Với lượt chạy của coding agent,
  bản vá gồm mọi tệp nó đã đổi, kể cả tệp mới. Hãy đối chiếu lại khi nhận `changed`. Khi thiếu quyền, không đọc đủ hoặc gặp thay đổi ngoài phạm vi, API trả `unavailable`.
  Cả hai trường hợp đều không trả nội dung bản vá.
  Khi biết được lý do, bản vá `unavailable` kèm `why`: `too-large`, `not-text`, `staged` (phần đã vào vùng chờ khác với
  tệp) hoặc `repository` (trong bản sao có một kho Git khác). `diff-status` cũng trả `why: "repository"`.
- Với lượt chạy thành công của một coding agent đã cài, `diff-status?includeChanges=1` có thể trả `canBringIn: true`. Bỏ
  tùy chọn này để giữ phản hồi cũ. Khi đó có ba API dành riêng cho người dùng, nhận [chính mốc Git đó](../packages/contracts/src/coding-agent-changes.ts)
  làm `binding`; yêu cầu mang dấu `cli-api`, `mcp` hoặc `relay` nhận `403 PERSON_ONLY`, còn trường thừa trả `400`.
  - `POST /tasks/{taskId}/changes` với `{version: 2, binding}` không ghi gì. `available` liệt kê mọi tệp đã đổi và mức khớp
    với thư mục dự án lúc này (`ready`, `merged`, `same`, `conflict` hoặc `unsupported`), kèm dự án, nhánh đang checkout,
    `headSha`, `digest` và số tệp đã đưa vào trước đó (`brought`). Tệp `unsupported` kèm `why` (`repository`, `link`,
    `too-large`, `name` hoặc `in-the-way`), và tệp chỉ đổi tên kèm `renamedFrom` ở đường dẫn mới, `renamedTo` ở đường dẫn cũ.
    Phiên bản 2 còn trả về `destination` gồm mã kho `repositoryId`, `ref` đầy đủ của nhánh (null nếu HEAD tách rời)
    và `headSha` của đích. Gửi lại nguyên giá trị này. Phiên bản 1 vẫn đọc được như trước. Yêu cầu áp dụng phiên bản 1
    thiếu thông tin đích sẽ trả `changed` và không ghi gì. Xem lại bằng phiên bản 2 trước khi áp dụng.
  - `POST /tasks/{taskId}/changes/bring` với `{version: 2, binding, headSha, digest, destination, files?}` đưa đúng phiên bản đó vào thư mục
    làm việc của dự án, hoặc chỉ các `files` được nêu, chưa commit. `conflict` nêu các tệp bị vướng và nghĩa là chưa ghi gì,
    cũng như mọi trả lời khác ngoài `done`. Hãy lấy lại danh sách khi nhận `changed`.
  - `POST /tasks/{taskId}/changes/take-out` với `{version: 1, binding}` lấy ra những gì đã đưa vào từ bản sao đó. `left` nêu các
    tệp mà người dùng đã sửa tiếp, được giữ nguyên.
    Máy chủ kiểm tra lại đích đã lưu trước khi hoàn tác. Nếu nơi nhận đã đổi hoặc bản ghi cũ thiếu đích, máy chủ
    trả `changed` và giữ nguyên tệp. Hãy trở về nhánh và commit ban đầu trước khi thử lại. Với bản ghi cũ thiếu
    đích, hãy kiểm tra rồi hoàn tác thủ công.
  Mất phản hồi không cho biết đã ghi hay chưa: hãy đọc lại `changes`.
- Thêm `?includeReview=1` vào yêu cầu xem bản vá. Nếu máy chủ hỗ trợ rà soát, phản hồi `available`
  sẽ kèm `canReview: true`.
  Xem bản vá không gọi mô hình. Chỉ khi người dùng yêu cầu gửi bản vá đang hiển thị, hãy gọi
  `POST /tasks/{taskId}/review-selected-patch` với `binding` gốc, `version: 1` cùng `headSha` và `digest`
  của bản đang xem. [Máy chủ](../apps/runtime/src/selected-patch-review.ts) tự đọc bản vá từ Git.
  Trường thừa như đường dẫn hoặc nội dung bản vá sẽ trả `400`. Yêu cầu có dấu `cli-api`, `mcp` hoặc
  `relay` nhận `403`. Phản hồi `200` dùng `no-store`. Chỉ `queued` và `running` kèm `workId` để dừng qua
  `POST /work/{id}/cancel`. Hãy đối chiếu lại khi nhận `changed`. Thiếu quyền, bản vá ngoài phạm vi hoặc
  dịch vụ rà soát chưa sẵn sàng có thể dẫn đến `unavailable`. Nếu tác vụ đã có yêu cầu rà soát đang chờ
  hoặc đang chạy, hay hàng đợi đã đầy, API trả `busy`. Khi nhận `busy` hoặc mất phản hồi, hãy xem `GET /work`
  và cuộc trò chuyện trước khi tạo yêu cầu mới. Không tự gửi lại. Với lần rà soát còn trong nhật ký,
  `POST /work/{id}/retry` trả `409 WORK_NOT_RETRYABLE`.
- Để kiểm tra lượt đã nhận sau khi máy chủ khởi động lại, dùng `GET /work?includeFinished=1&conversationId=…&finishedWorkId=…`.
  Nếu bộ nhớ không còn lượt đó, máy chủ chỉ bổ sung các trường công khai của tác vụ nền đã kết thúc trên
  máy này trong đúng cuộc trò chuyện. Thiếu thông tin chưa đủ để kết luận tác vụ đã kết thúc.
- Máy chủ đăng `task-summary-card.patchReview` ở cuộc trò chuyện ban đầu. Hãy coi `findings` là văn bản
  thuần chưa được kiểm chứng (tối đa 8.000 đơn vị mã UTF-16). `model` là tên mô hình hoặc coding agent đã rà
  soát. Thiếu `tokens` nghĩa là bên rà soát không báo mức sử dụng. Đối chiếu cả `headSha` và `digest` từ lần
  kiểm tra Git mới với hai giá trị của bản đã rà soát. Trạng thái từ `diff-status` đối chiếu với bản sửa
  gốc, có thể cũ hơn bản đã rà soát.
- Để so sánh với lần rà soát đó, gọi `selected-patch?includeReview=1&sinceReview=<workId>` với
  nội dung yêu cầu như khi xem bản vá hiện tại. Mã hóa giá trị `workId` từ thẻ nhận xét (1–128 ký tự)
  cho URL. Trường tùy chọn `sinceReview` trong kết quả xem trước thành công mô tả phiên bản cũ.
  Cả `available` và `same` đều trả `workId`, `headSha` và `digest` của bản đó. Đối chiếu ba giá trị
  này với thẻ và các mã bên ngoài với lần kiểm tra hiện tại. Chỉ `available` bên trong có `patch`
  dạng văn bản thuần (tối đa 32 KiB) ghi những dòng đã đổi trong Git kể từ lần rà soát, không kèm
  dòng xung quanh. `same` nghĩa là văn bản trong Git giống nhau. Nhận xét cũ vẫn chỉ áp dụng cho
  phiên bản cũ. Nếu thiếu trường này hoặc bên trong trả `unavailable`, bạn vẫn xem được bản vá
  bên ngoài nhưng không có so sánh. Nếu bản làm việc thay đổi hoặc mất quyền khi đang đọc, máy
  chủ không trả bản vá nào.
- Chỉ khi yêu cầu so sánh, trạng thái bên ngoài `restored` có thể trả `headSha`, `digest`, `observedAt`
  và `sinceReview` ở trạng thái `available` với các dòng đã hoàn tác. Bên ngoài không có `patch`
  hay `canReview`. Bản làm việc phải sạch và nội dung tệp phải khớp từng byte với đối tượng Git gốc.
  Khi không xác minh được phần hoàn tác, bản sao sạch trả `unavailable`. Máy chủ giới hạn toàn bộ
  lượt đọc trong 26 giây.
- Bản nháp cục bộ đã xác minh có thể kèm [tham chiếu để xem thay đổi](../packages/contracts/src/surfaces.ts)
  trong `task-summary-card.readmeReview`. Cả [ba API dành riêng cho người dùng](../apps/runtime/src/routes/control.ts)
  đều dùng mã tác vụ gốc và chỉ nhận đúng đối tượng này (`version: 1`, `conversationId`, `runId`, `taskRevision`,
  `digest`). Trường `digest` là mã băm của bản diff Git đã xác minh. Nếu gửi thêm trường như đường dẫn, bạn sẽ nhận
  `400 INVALID_SCHEMA`. Yêu cầu qua MCP, WebSocket relay hoặc `clarkcant api` bị từ chối với mã `403 PERSON_ONLY`.
- `POST /tasks/{taskId}/readme-review` kiểm tra yêu cầu ban đầu, chủ sở hữu, chính sách đọc và dự án rồi đối chiếu
  thư mục làm việc riêng với bản diff đã lưu. Chỉ `current` trả về mã commit gốc `baseSha` cùng `code-diff-card`
  có thời điểm kiểm tra, các dòng README đã đổi và đường dẫn ảnh PNG theo thứ tự. Hãy kiểm tra lại sau khi sửa.
  Nếu bản diff đã đổi, kết quả là `stale`. Nếu tham chiếu không khớp, thiếu quyền hoặc cấu trúc không được hỗ trợ,
  kết quả là `unavailable`.
- Với bản nháp có ảnh đã được xác minh, sau thẻ kiểm tra của máy chủ có thể có hai khối văn bản thuần trong
  cùng tin nhắn. Mở **Vị trí bản nháp README** để xem thư mục và nhánh được ghi lại khi tạo xong bản nháp.
  Sau khi hoàn tác, hai giá trị này vẫn còn trong cuộc trò chuyện. Chúng không xác nhận thư mục còn tồn tại
  hay cấp quyền mở thư mục. Luôn hiển thị các cảnh báo khôi phục riêng.
- Để xem trước ảnh vừa thêm, gửi nguyên tham chiếu đến `POST /tasks/{taskId}/readme-preview`.
  [Phản hồi](../packages/contracts/src/surfaces.ts) dùng `version: 1` và `Cache-Control: no-store`.
  Chỉ `status: "current"` trả về mã băm `digest` của bản diff và danh sách `images` theo thứ tự. Mỗi mục có
  `path`, `alt`, `attachmentId`, `sha256` và `sizeBytes`. Chỉ tải nội dung tệp đính kèm qua API có xác thực.
  Không mở đường dẫn hay chạy HTML của dự án. Đối chiếu thứ tự đường dẫn với bản diff, kiểm tra dung lượng
  và SHA-256 của từng PNG rồi lấy lại danh sách. Chỉ hiển thị khi hai phản hồi khớp nhau. Ảnh phản ánh thời
  điểm đã ghi trên thẻ. Hãy kiểm tra lại sau khi sửa ở nơi khác. Bỏ ảnh khi đóng, ẩn trang, kiểm tra lại
  hoặc hoàn tác. Bản nháp đã đổi, mất quyền đọc, thiếu bản gốc để đối chiếu hoặc ảnh không còn khả dụng
  đều cho `status: "unavailable"`. Khi không xác minh được ảnh, bỏ bản so sánh cũ và kiểm tra lại. Nếu chỉ
  thiếu ảnh, vẫn có thể xem phần thay đổi vừa được xác minh.
- Chỉ hiển thị nút hoàn tác khi nhận `current` kèm `undoAvailable: true`. Có thể vẫn xem được bản nháp khi nhánh
  hoặc README gốc đã thay đổi. Sau khi dự án trở về trạng thái ban đầu, hãy kiểm tra lại trước khi hoàn tác.
  Gửi nguyên tham chiếu trên đến
  `POST /tasks/{taskId}/readme-undo`. Host kiểm tra lại bản nháp và áp dụng chính sách `local-write` hiện hành cho
  một tác vụ riêng. Xem thay đổi không cấp quyền phê duyệt, tạo commit hay gộp mã.
  API xem thay đổi và API hoàn tác đều có thể trả về `undoing` khi tác vụ đang chạy hoặc chờ duyệt. Chỉ `undone` mới xác nhận host
  đã khôi phục README và xóa các ảnh PNG vừa thêm trong bản sao riêng. Hãy đối chiếu mã băm trong phản hồi
  với tham chiếu. Chỉ `unavailable` không kèm mã băm.
- Mỗi bản nháp chỉ có một tác vụ hoàn tác. Gửi lại yêu cầu sẽ không chạy lại tác vụ, kể cả khi tác vụ thất bại.
  Nếu mất phản hồi, chọn **Kiểm tra lại README** để xem kết quả. Nếu vẫn chưa rõ kết quả ghi, hãy
  kiểm tra thư mục làm việc riêng trước khi sửa tiếp.
- Mỗi lần đọc tệp đính kèm để đưa vào lời nhắc, chạy `read_attachment`, hiển thị nội dung hoặc tải xuống, node đối chiếu
  dữ liệu với kích thước và mã băm SHA-256 đã lưu. Nếu tệp đã thay đổi hoặc bị mất, `GET /attachments/{id}/content`
  trả về `410 BLOB_MISSING`. Vẫn có thể xem thông tin tệp qua `GET /attachments/{id}`. Hãy đính kèm lại tệp để sử dụng.
- Chỉ riêng tệp cũng là một tin nhắn: `text` được để trống khi `attachmentIds` nêu ít nhất một tệp còn dùng được. Tin
  nhắn được lưu cùng các tệp, không có khối văn bản, không có lệnh nào được đọc từ nó, và khi đang có một lượt trả lời
  thì nó chờ lượt riêng của mình thay vì nhập vào hay thế chỗ lượt đang chạy. `text` trống mà không có tệp thì nhận
  `400 INVALID_SCHEMA`. Trường `text` vẫn bắt buộc, kiểu chuỗi.
- Đóng kết nối tới `/messages/stream` không dừng lượt đang chạy: câu trả lời vẫn được viết tiếp và lưu lại. Node không
  gửi yêu cầu `widget-perform` hay `host-control` nào cho bên gọi đã rời đi.
- Trên cả `/messages` và `/messages/stream`, `attachmentIds` được kiểm tra trước mọi thứ khác xử lý tin nhắn. Một tệp
  không còn dùng được, hoặc một `attachmentIds` không phải danh sách id, bị từ chối với `400 ATTACHMENT_NOT_AVAILABLE`
  trên mọi đường đi: lệnh gạch chéo (slash command), lệnh ứng dụng gõ bằng chữ, hay trên `/messages` một tin nhắn gửi
  trong lúc có lượt đang trả lời, khi đó lượt đang chạy được giữ nguyên. Một lệnh của host, dù là lệnh gạch chéo
  (`/new`, `/thinking`) hay lệnh gõ bằng chữ (như "mở cài đặt" hay "dừng lại"), nói về ứng dụng chứ không về tệp, nên
  vẫn được host trả lời kể cả khi tin nhắn có tệp đính kèm, và các tệp đó không được gắn vào tin nhắn nào. Điều này
  gồm cả một lệnh mà host nhận ra rồi từ chối, như xoá cuộc trò chuyện khi đang có câu trả lời chạy: lời từ chối là câu
  trả lời, và lượt đang chạy được giữ nguyên. Ngoại lệ duy nhất là `/background` có yêu cầu và có tệp đính kèm: yêu
  cầu của nó có thể nói về các tệp đó và việc chạy nền chỉ mang theo chữ, nên tin nhắn được lưu cùng tệp của nó và
  được trả lời thành một lượt, với đúng phần chữ đã gõ. Một `/background` không kèm yêu cầu luôn nhận hướng dẫn cách
  dùng. Một câu trông giống
  lệnh nhưng không khớp lệnh nào sẽ được trả lời là "không hiểu" khi không có tệp đính kèm; khi có tệp đính kèm, nó
  được lưu cùng các tệp đó và được trả lời thành một lượt. Client phân biệt hai trường hợp qua frame `done` của luồng:
  `resolution: "app-intent"` nghĩa là host đã trả lời một lệnh và không tệp nào được gắn; mọi giá trị khác nghĩa là
  tin nhắn đã được lưu cùng các tệp. Ô soạn thảo đi kèm giữ lại các chip tệp cho tin nhắn tiếp theo sau bất kỳ lệnh nào,
  với một ghi chú ngắn rằng lệnh không mang theo tệp, kể cả một lệnh bị từ chối hoặc bị huỷ. Bắt đầu lại, bằng lệnh hay
  bằng nút trên thanh đầu trang, sẽ bỏ các chip đó, nên chúng không bao giờ theo sang cuộc trò chuyện mới.
- `/settings` mở hộp thoại Settings mà nút bánh răng trên thanh đầu trang mở, và `/settings <tab>` mở nó ở tab đó.
  Một tab được gọi bằng id của nó (`experience`, `ai`, `control`, `extensions`, `devices`, `memory`, `developer`), bằng
  nhãn của nó đúng như bảng Settings hiển thị bằng tiếng Anh hoặc tiếng Việt, cả nhãn hay từng phần hai bên dấu "&"
  (`Bộ nhớ`, `giọng nói`, `AI & Routing`, `routing`), hoặc bằng những từ khác mà lệnh gõ "mở cài đặt" chấp nhận
  (`model`, `tab ai`, ...); câu gõ "mở tab bộ nhớ" cũng nhận đúng những tên đó. Câu trả lời mang quyết định
  `settings.open` hoặc `settings.tab` của chính host trong `appIntent` (trên `/messages/stream` là trong frame `done`),
  do cùng quyết định app intent mà câu gõ "mở cài đặt" đi tới đưa ra, và được ghi thành cùng sự kiện kiểm toán
  `app.intent` (`/new` cũng vậy, dưới dạng `nav.home`). Trang chạy quyết định đó qua bộ thực thi app intent của nó: vẫn
  là hộp thoại đó, không phải hộp thoại thứ hai và không chồng lên hộp thoại khác, cuộc trò chuyện và các chip tệp
  trong ô soạn thảo giữ nguyên, và khi đóng thì focus trở về ô soạn thảo. Một tab không tồn tại thì không mở gì cả và
  được trả lời bằng danh sách các tab theo nhãn của chúng trong ngôn ngữ của người dùng. Không model nào được hỏi.
- `POST /app-intents` với `text` đọc `/settings`, `/settings <tab>` và `/new` theo cùng cách đó, nên ô soạn thảo đi kèm
  gửi lệnh gõ trong lúc câu trả lời đang được viết tới đó và Settings mở ra (hoặc bắt đầu lại) ngay. `/new` không dừng
  câu trả lời đó: nó tiếp tục được viết trong cuộc trò chuyện vừa rời đi, mở lại được bằng `/sessions`, và `readBack`
  của quyết định nói rõ điều này, như ô soạn thảo đi kèm hiển thị. Mọi lệnh gạch chéo khác được trả lời `none` ở đó,
  vì nó được trả lời trong cuộc trò chuyện và phải chờ câu trả lời xong: ô soạn thảo đi kèm giữ nó trong bản nháp và
  nói rõ điều đó, giống như với mọi lệnh gạch chéo gõ trước khi tin nhắn đầu tiên tạo xong cuộc trò chuyện.
- Trên route `/messages` thường, một tin nhắn tới khi có lượt đang trả lời được quyết định ngay tại đó: nhập (steer) vào lượt
  đang chạy, ngắt lượt đó, hoặc chạy nền. `references` của nó được kiểm tra trước quyết định đó, nên một tham chiếu
  không còn dùng được bị từ chối với `400 REFERENCE_NOT_AVAILABLE` và lượt đang chạy được giữ nguyên. Một tin nhắn có
  nguồn khác hoặc tin nhắn gõ khi đang nói sẽ không nhập vào lượt đang chạy.
  Nếu lượt ban đầu kết thúc hoặc bị thay thế trong lúc chọn cách xử lý hay đang chờ kết quả nhập tin bị từ chối,
  máy chủ bỏ qua tin nhắn và trả về `409 TURN_FAILED`. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.
  Tin nhắn có tệp đính kèm và yêu cầu
  chụp trang web của dự án đã lập chỉ mục cần được lưu riêng. Cả hai đều không thể nhập vào lượt đang chạy hoặc
  chuyển sang chạy nền. Nếu bộ quyết định chọn cách xử lý không dùng được, tin nhắn sẽ chờ đến lượt riêng
  và giữ nguyên nguồn gốc cùng các tệp đính kèm. Bạn có thể bấm Dừng trong lúc chờ. Lượt đang chạy chỉ bị ngắt khi bộ quyết định chọn ngắt, khi tin nhắn mới có tham chiếu,
  hoặc khi chạy nền mà không có worker nào nhận. Tin nhắn được chuyển sang làn chạy nền được ghi vào nhật ký audit cùng
  nguồn gốc.
- Một lượt chỉ đang được chuẩn bị — phiên của nó còn đang được tạo, hoặc việc đổi model còn chưa xong — thì chưa trả
  lời. Stop vẫn chạm tới nó, nhưng tin nhắn mới không được quyết định dựa trên nó: tin nhắn đó không bao giờ dừng nó, và
  được trả lời sau nó như mục tiếp theo mô tả. Hai tin nhắn gửi liên tiếp ngay sau khi đổi model đều được trả lời.
- Mọi cách khác để bắt đầu một lượt (route streaming, phần tiếp tục sau khi duyệt, một câu hỏi đã được trả lời, giọng
  nói) không bao giờ gửi prompt thứ hai cho một lượt đang chạy. Văn bản thuần cùng nguồn gốc, không có tệp đính kèm, tham
  chiếu, chỉ dẫn hay dữ liệu có thể nhập vào lượt đang chạy, trừ lời nói và yêu cầu chụp trang web dự án. Khi đó,
  câu trả lời đó trả lời luôn tin nhắn này, và phản hồi của tin nhắn cùng event `done` của stream báo
  `resolution: "steered"` và không có message id nào (`clarkcant ask` báo điều này trên stderr). Chữ gõ không bao giờ
  nhập vào một lượt nói. Câu người dùng gõ không nhập vào một lượt không được đổi canvas (nút của widget, phần chạy tiếp
  sau khi duyệt): câu đó chờ và được trả lời trong một lượt riêng. Mọi tin nhắn khác chờ lượt đang chạy kết thúc rồi trở thành một lượt riêng, đọc tệp đính kèm và
  tham chiếu của chính nó. Một tin nhắn đang chờ giữ request HTTP (hoặc stream) của nó mở cho tới khi lượt của chính nó
  trả lời xong. Stop, dừng khẩn cấp hoặc node tắt đều kết thúc mọi tin nhắn còn đang chờ, nên không tin nhắn nào trong số
  đó được bắt đầu; thẻ trả lời của nó nói rằng nó đã được dừng trước khi bắt đầu và vẫn được lưu.
- Thao tác widget bị từ chối với `TURN_IN_PROGRESS` khi lượt của cuộc trò chuyện đang chạy hoặc đang được chuẩn bị; hãy
  bấm lại khi câu trả lời đã xong. Thao tác widget cho làn chạy nền không chờ lượt.

`machineTurns` là một phần của chính sách thực thi, và chỉ người dùng ghi được chính sách này: mọi route
`/preferences/execution.*`, `/undo` của chúng và `POST /autonomy` trả `403 PERSON_ONLY` khi gọi qua MCP, relay và
`clarkcant api` ([cài đặt nào là của người dùng](#mcp)). Hoàn tác `execution.machineTurns` chỉ đặt lại đúng lựa chọn
đó; nó trả về `undone: false` khi lần ghi chính sách gần nhất không đổi lựa chọn này.

`unisolatedCommands` là một phần của cùng chính sách đó, có preference riêng là `execution.unisolatedCommands`, với cùng
quyền truy cập và cách hoàn tác. Đây là điều chủ sở hữu quyết định về một lệnh trên máy không giữ được lệnh trong dự án
của nó ([một tiến trình đi được bao xa](system-architecture.vi.md#74-autonomy-execution-policy-host-preflight-guardrail-và-secret-broker)):
`ask`, mặc định, hỏi về từng lệnh ở mọi chế độ; `run` để chế độ và các quy tắc quyết định như với một lệnh được cô lập.
Nó không đổi gì ở nơi việc cô lập hoạt động, và không bao giờ áp dụng cho lệnh đã xin đọc thư mục khác hoặc chạy trên cả
máy.

Chủ sở hữu có thể đưa ra cùng câu trả lời đó kèm theo lời đồng ý. Một lần duyệt chỉ tồn tại vì lý do này có
`operationDigest` bắt đầu bằng `sha256:isolation-question:`, và cả hai route quyết định (`POST
/conversations/{id}/approvals/{approvalId}/decide` và `POST /tasks/{taskId}/approvals/{approvalId}/decide`) nhận
`"standing": "unisolated-commands"` bên cạnh `"decision": "granted"` cho nó. Mọi lần duyệt khác, hoặc lời từ chối, trả về
`409 STANDING_NOT_OFFERED` và không quyết định gì; yêu cầu được một bề mặt máy đánh dấu trả về `403 PERSON_ONLY`. Route
của task trả về `waitsItsTurn: true` khi task đã được cho phép và sẽ chạy khi task đang dùng cùng executor kết thúc.

Khi từ chối có thể gửi kèm `"note"`, lý do của người dùng (tối đa 500 ký tự), lý do này đến model trong lượt tiếp theo.
Một yêu cầu duyệt do lượt của model đưa ra, khi được trả lời, sẽ mở lượt đó. `POST /credentials` kèm `requestId` của một
thẻ khoá đang mở trả `resumed: true` khi đã mở một lượt. Tin nhắn không gửi được vì lớp dữ liệu có thể gửi lại bằng model
mà thẻ khôi phục nêu qua `POST /conversations/{id}/messages/{messageId}/retry-with-model` với `{"provider", "id"}`; route
trả `409` kèm `RETRY_NOT_OFFERED`, `RETRY_SUPERSEDED`, `RETRY_MODEL_CHANGED` hoặc `TURN_RUNNING`. Route này là của người dùng: chỉ nhận dấu composer của trang, mọi thứ khác trả `403 PERSON_ONLY`.
Một quyết định được trả lời ngay khi thao tác xong; lượt tiếp theo xuất hiện trong hội thoại, và không lượt nào như vậy
được mở khi lệnh dừng khẩn cấp còn hiệu lực. Hộp thư liệt kê thẻ
khoá đang mở là việc chờ loại `credential-request`.

Lượt `channel` khác với các bề mặt máy: người gửi là một người trên kênh bên ngoài, không phải người giữ token của node
này, và việc lượt đó được làm gì tùy vào người đó là ai. Node quyết định điều này từ principal mà tài khoản của người gửi
được ánh xạ tới, không bao giờ từ tên hiển thị hay nội dung tin nhắn:

- **Chủ sở hữu.** Tài khoản của chính chủ sở hữu, hoặc bất kỳ tài khoản bên ngoài nào được liên kết với principal của chủ
  sở hữu, hành động như chủ sở hữu: lượt đó có ngữ cảnh của chủ sở hữu và được quyết định bởi chính sách thực thi duy
  nhất như mọi lượt khác, không hỏi thêm.
- **Người tham gia.** Bất kỳ ai khác. Lượt đó không nhận bộ nhớ, chỉ dẫn cá nhân hay chỉ dẫn dự án, ngữ cảnh màn hình
  hay các tệp ngữ cảnh trên máy của chủ sở hữu, và chạy trên một phiên model riêng (phiên đã phục vụ chủ sở hữu không bao
  giờ được dùng lại cho nó). Host nói với model rằng người gửi không phải chủ sở hữu. Trò chuyện (trả lời trong cùng
  luồng, một khung xem hay một câu hỏi đặt vào đó) vẫn tự chủ; mọi lời gọi công cụ khác chỉ chạy khi một quyền thường trực trên binding bao gồm công cụ đó
  (`grantRefs`, mỗi mục dạng `tool:<tên>`) hoặc chủ sở hữu đã duyệt đúng lời gọi đó. Nếu không, lời gọi bị giữ lại,
  không có gì chạy, và chủ sở hữu được hỏi bằng một thẻ duyệt trong cuộc trò chuyện; duyệt thì lượt tiếp tục dưới tư
  cách người tham gia và cho đúng lời gọi đó chạy một lần. Việc quyết định một yêu cầu duyệt không bao giờ được mở cho
  người tham gia. Câu trả lời của Clark sau một lời gọi đã duyệt được gửi lại vào đúng cuộc trò chuyện đã hỏi; thẻ
  duyệt nói rõ điều đó.

Một quyền thường trực bao gồm một công cụ chứ không bao gồm tham số của nó, nên chỉ cấp được cho công cụ đọc một danh
sách cố định (`list_automations`, `list_peers`, `list_work`, `search_directory`). Quyền cho công cụ khác bị từ chối khi
ghi binding, và nếu đã được lưu từ trước thì không bao gồm gì cả.

Những gì lượt của người tham gia để lại trên màn hình vẫn giữ tư cách của người đó khi chủ sở hữu thao tác lên nó. Trả
lời câu hỏi, duyệt thẻ hay bấm nút `agent` của lượt đó lại mở một lượt của người tham gia, không phải lượt của chủ sở
hữu. Câu trả lời mang `participantBindingId`, chỉ node đặt. Lượt của người tham gia không hiện được biểu mẫu, nút gọi
thẳng một capability hay chạy workflow, hay khung xem một dataset mà node đang giữ, và không được cho biết có những
dataset nào. Trong các lượt sau của chủ sở hữu, điều người tham gia nói và được trả lời được gắn nhãn không phải chỉ
dẫn của chủ sở hữu.

Đối tượng mặc định của binding nhận mọi người trong không gian đã gắn; các quy tắc trên là thứ giữ cho điều đó an toàn.
Tin nhắn người dùng như vậy còn mang `authorPrincipalId` (principal mà người gửi trên kênh
được ánh xạ tới, để bản ghi phân biệt được nhiều người nói) và, khi nó trả lời một tin nhắn của cuộc trò chuyện này,
`inReplyToMessageId`. Cả hai đều không bắt buộc, chỉ node đặt, và không có trên mọi tin nhắn khác. Bản build này chưa
kèm nhà cung cấp kênh nào và chưa có route HTTP nào nhận dữ liệu từ kênh; phần nền được mô tả trong
[system-architecture.vi.md](system-architecture.vi.md) (§7.3, "Kênh nhắn tin bên ngoài").

### Model nào đã trả lời: ghi chú model

Mỗi lượt của model kết thúc bằng một `system-card` của host có `subject` là `"connection"`: ghi chú cho biết model nào
đã trả lời. Các `fields` của nó là những dòng để đọc, được viết bằng ngôn ngữ của chủ node lúc ghi. Cùng các dữ kiện đó
cũng nằm trên thẻ dưới dạng dữ liệu, nên client không bao giờ phải đọc nhãn của một dòng:
`modelNote: { "version": 1, "elapsedMs": <số nguyên ≥ 0>, "fallback"?: { "from": "<provider/model>" } }`.
`elapsedMs` là thời gian model đã dùng, đúng con số mà dòng thời gian hiển thị. `fallback` chỉ có khi một model dự phòng
trả lời thay cho model người dùng đã chọn, và `from` là tên model đã chọn. Thẻ được ghi trước khi có trường này thì không
có `modelNote`. Client gặp thẻ không có trường này, có version mà nó không biết, hoặc có ghi chú nó không đọc được, thì
quay về đọc các dòng.

### Xoá hội thoại

Lệnh gõ “xoá hội thoại này” và lệnh nói tương ứng cùng đi qua intent `conversation.delete` như capability REST.
`POST /conversations/{id}/delete` nhận `{}`. Policy thực thi hiện tại quyết định chạy, hỏi hay từ chối: chế độ tự trị
làm theo yêu cầu rõ ràng của người dùng; chế độ guarded/ask hoặc rule yêu cầu hỏi có thể trả `202` cùng
`{ deleted: false, decision: { kind: "needs-confirmation", intent, readBack, confirmationToken } }`. Trả lời bằng
`POST /app-intents/confirm` trên bề mặt của người dùng, gửi token và `decision: "granted" | "denied"`. Khi được duyệt,
decision có `intent.deletionPermit`; gửi nó về route xoá ban đầu. Quyền này ràng buộc với principal và đúng hội thoại,
hết hạn sau hai phút và chỉ được dùng một lần trong transaction xoá. Từ chối làm token xác nhận hết hiệu lực nhưng
không xoá dữ liệu. Policy được kiểm tra lại; rule từ chối mới luôn thắng quyền đã duyệt trước đó.

`200` báo `{ deleted: true, conversationId, attachments, artifacts, pendingFiles, readBack }`. `409` cùng
`{ deleted: false, decision: { kind: "refused", say } }` giải thích cái gì được giữ và bước tiếp theo. Task chưa kết
thúc, đang tạm dừng hoặc chưa rõ kết quả, lượt trả lời, công việc nền và thao tác widget còn đang xử lý kết quả đều
chặn việc xoá. Foreign key vẫn bật; các row của hội thoại, tệp đính kèm, mọi artifact widget (kể cả tệp đã cố định
nhưng chưa đính kèm), grant và hàng đợi dọn tệp commit cùng nhau. Tệp vật lý chỉ bị xoá sau commit; byte dùng chung
được giữ lại. Tệp đang khoá nằm trong hàng đợi dọn lúc khởi động/định kỳ; `pendingFiles` báo số tệp còn chờ.

Tệp phiên của chính model cho hội thoại đó cũng được xoá như vậy, cùng row của chúng và những gì đã lập chỉ mục từ
chúng. Tệp có từ trước khi node ghi lại nó thuộc hội thoại nào được nhận ra qua các tin nhắn mà nó trả lời; tệp không khớp
hội thoại nào, hoặc khớp hai hội thoại, được giữ nguyên.

Không giữ bản sao để Hoàn tác vì mục tiêu là giải phóng tệp và hạn mức. Bộ nhớ đã lưu, tài nguyên độc lập
và lịch sử kiểm toán/đồng bộ chỉ ghi thêm vẫn còn. Client chỉ chuyển sang hội thoại mới khi xoá thành công. Mất phản hồi
mạng nghĩa là chưa rõ kết quả, nên tải lại trước khi thử lại. MCP, relay WebSocket và `clarkcant api` từ chối route xoá
cùng route xác nhận bằng `403 PERSON_ONLY`; app intent do agent yêu cầu cũng không được xoá.

### Chỉnh ảnh qua dịch vụ ảnh

Mọi nơi yêu cầu đều dùng một cấu trúc `ImageEditRequest` trong [image-edits.ts](../packages/contracts/src/image-edits.ts).
Yêu cầu ghi mã băm của ảnh gốc đã đính kèm và của phiên bản đang chỉnh, vùng khoanh, các bước theo thứ tự đã tạo ra phiên
bản đó và kích thước ảnh cần nhận về, nên việc xảy ra sau đó không thể chuyển yêu cầu sang ảnh khác. Đầu vào luôn là PNG.
`source.copy.from` cho biết đó là bản sao do client tạo từ ảnh đang hiện, và tệp gốc thuộc loại nào; `part` cho biết bản đó
chứa những pixel nào của phiên bản khi không phải tất cả, và vùng khoanh nằm trong đó. Node tự đọc loại và kích thước của
tệp gốc, xoay theo EXIF và thu nhỏ giống client, rồi đối chiếu cả hai với yêu cầu và với PNG nhận được. Khi có gì không
khớp, node không gửi gì và trả lời `409 IMAGE_EDIT_SOURCE_MISMATCH`. Bản sao, phần ảnh và loại tệp gốc được giữ trong bản ghi
của lần chỉnh. Dịch vụ nằm sau
[`ImageEditProvider`](../apps/runtime/src/image-edits/provider.ts). Adapter duy nhất hiện có là
[FLUX Erase của Black Forest Labs](../apps/runtime/src/image-edits/bfl-erase.ts), đã kiểm thử với máy chủ giả lập cục bộ và
chưa chạy với dịch vụ trả phí.

| Method | Path | Body và câu trả lời |
|---|---|---|
| GET | `/image-edits/provider` | `{ offer, keySaved, allowed, refused }`. `offer` gồm dịch vụ, dữ liệu được gửi, giá và giới hạn kích thước. Không bao giờ có key. Với `?copies=1`, node nhận được bản sao và một phần ảnh trả thêm `copies: true`; nếu không có thì đừng gửi hai loại đó |
| PUT, DELETE | `/image-edits/key` | `{ provider, value }` để lưu. Đây là secret của host, chỉ adapter của dịch vụ đó đọc được. **Chỉ người dùng** |
| POST | `/image-edits` | `ImageEditRequest` — `202 { edit }`, hoặc `200 { edit }` khi `requestId` đã gửi trước đó và không được gửi lại. **Chỉ người dùng** |
| GET | `/image-edits?conversation=&attachment=` | `{ edits }`, mới nhất trước. Khi thiếu `copies=1`, các lần chỉnh có bản sao, một phần ảnh, phần cắt hay độ bão hòa được bỏ ra vì client cũ không đọc được |
| GET | `/image-edits/{requestId}` | `{ edit }`: đầu vào, vùng, các bước, trạng thái, phí và mã yêu cầu của dịch vụ |
| GET | `/image-edits/{requestId}/result` | Ảnh PNG kết quả, đã đối chiếu mã băm |
| POST | `/image-edits/{requestId}/check` | Hỏi lại một kết quả chưa rõ, không bao giờ gửi lại ảnh. **Chỉ người dùng** |
| POST | `/image-edits/{requestId}/decision` | `{ decision: "adopted" \| "exported" \| "discarded" \| "open" }`. **Chỉ người dùng** |

Quyền gửi là tùy chọn `images.editProvider`, dạng `{ provider, boundary }`, chỉ người dùng ghi được. Dịch vụ bắt đầu gửi thêm
dữ liệu khác thì phải công bố `boundary` mới và quyền cũ không còn hiệu lực. Chính sách thực thi vẫn áp dụng: mỗi lần chỉnh là
một effect `financial` có dữ liệu rời khỏi máy, và lệnh cấm sẽ chặn yêu cầu.

Yêu cầu và effect được ghi lại trước khi có dữ liệu rời máy, với trạng thái `submitting`, `running`, `ready`, `failed` hoặc
`unknown`. Mỗi ảnh chỉ có một yêu cầu chạy tại một thời điểm. Yêu cầu chưa rõ kết quả chỉ được gửi lại với `requestId` mới kèm
`retryOf`, và chỉ một lần: lần gửi lại thứ hai của cùng yêu cầu bị từ chối. Sau khi khởi động lại, node hỏi các yêu
cầu đã được nhận bằng mã của dịch vụ, còn yêu cầu đang gửi dở được ghi là
`unknown`. Kết quả sai kích thước hoặc sai định dạng bị từ chối, dù dịch vụ có thể đã tính phí.

### Công cụ đã lưu

Công cụ đã lưu là cách bố trí, cách nối và các đầu vào có kiểu của một mini-app, không kèm dữ liệu nó đã hiện, giữ lại để
người dùng mở với dữ liệu khác. Nội dung gửi và câu trả lời là các schema trong
[saved-tools.ts](../packages/contracts/src/saved-tools.ts); tệp xuất ra là
[saved-tool-file.ts](../packages/contracts/src/saved-tool-file.ts). Mọi công cụ thuộc về chủ của node.

| Method | Path | Nội dung gửi và câu trả lời |
|---|---|---|
| GET | `/saved-tools` · `/saved-tools/{id}?version=` | `{ tools }`, hoặc một công cụ kèm các phiên bản và việc node này có vẽ được nó không |
| POST | `/saved-tools/draft` | `{ instanceId }` — lưu mini-app đó thì giữ gì và bỏ gì; `contents` liệt kê các phần mã, diff, cây, sơ đồ và tài liệu; không lưu gì |
| POST | `/saved-tools` | Lưu. Phần trong `contents` bị bỏ ra trừ khi `keepContent` nêu tên; khi đó nội dung nó đang hiện được giữ trên node này. `409 SAVED_TOOL_WORDS_REPEAT_DATA` cho đến khi mỗi từ lặp lại giá trị dữ liệu được sửa hoặc được chọn giữ |
| POST | `/saved-tools/{id}/versions` · `/restore` · `/undo` | Mỗi lệnh thêm một phiên bản và không sửa phiên bản nào. Bắt buộc có `expectedVersion`; `409 SAVED_TOOL_CHANGED` khi đó không còn là phiên bản mới nhất |
| GET | `/saved-tools/{id}/diff?from=&to=` | Hai phiên bản khác nhau ở đâu |
| POST | `/saved-tools/{id}/preview` | `{ sources, bindings?, words?, allow? }` — cột nào vào trường nào, giá trị ví dụ, và còn gì chưa rõ; không lưu gì. Khi không mở được, `reasons` nêu lý do dưới dạng dữ liệu ([`SavedToolReason`](../packages/contracts/src/saved-tools.ts)) để client viết bằng ngôn ngữ của người dùng; `problems` là chữ tiếng Anh cho lập trình viên |
| POST | `/saved-tools/{id}/open` · `/variant` | Mở thành một view mới trong cuộc trò chuyện (một lần cho mỗi `requestId`), hoặc lưu cách khớp thành công cụ riêng không kèm dữ liệu. `409 SAVED_TOOL_NOT_READY` khi còn câu hỏi |
| POST | `/saved-tools/{id}/clone` · `/undelete`; DELETE `/saved-tools/{id}` | Nhân bản, xoá, lấy lại. Công cụ đã xoá lấy lại được trong 30 ngày; sau đó nó bị xoá hẳn khi có công cụ khác được lưu hoặc xoá |
| GET | `/saved-tools/{id}/export` | Tệp công cụ, không có các phần giữ nội dung riêng; `/variant` cũng bỏ chúng. `409 SAVED_TOOL_NOT_PORTABLE` nêu từng đường dẫn, token, thông tin cá nhân, dòng mẫu, mã hoặc liên kết trong đó, còn `409 SAVED_TOOL_NOTHING_PORTABLE` cho biết không còn phần nào để đưa vào tệp |
| POST | `/saved-tools/import/check` · `/import` | Đọc tệp và nói trong đó có gì, rồi mới giữ. Tệp đã bị sửa, quá lớn hoặc có trường lạ bị từ chối toàn bộ; tệp ở định dạng mới hơn chỉ hiện bằng chữ |
| GET | `/saved-tools/offers` | `{ offers, problems }`: các công cụ mà gói đã cài mang theo và người dùng chưa thêm, cùng những công cụ node này không đọc được |
| POST | `/saved-tools/offers` | `{ packageId, facetId, digest }` — giữ một bản của công cụ được đề xuất; gọi lại thì trả về đúng bản đó. `404 SAVED_TOOL_OFFER_UNKNOWN`; `409 SAVED_TOOL_OFFER_CHANGED` khi gói giờ chứa một phiên bản khác của công cụ |

Mọi thao tác ghi và việc xuất tệp là **chỉ dành cho người**. Cột ở đơn vị khác không bao giờ được đổi nếu người dùng chưa
cho tỉ giá, và hai cột hợp như nhau là một câu hỏi (`several`). Khi có nhiều `sources` mà chưa có binding, mỗi đầu vào được
đề xuất nguồn có nhiều cột trùng tên nhất; khi hai nguồn ngang nhau, hoặc không nguồn nào có, `sourceId` là `null` cho đến khi
người dùng chọn. Tệp xuất ra không kèm tiêu đề cột của dữ liệu khác (`knownAs`). Khi node không còn một phần, công cụ thành
`needs-replacement`: `versions` nhận `replace` để dùng phần khác thay được, hoặc `leaveOut` để dùng tiếp mà không có nó. Những
gì công cụ có thể đọc trên node (việc cần làm, lịch, ảnh) đều tắt ở mỗi lần mở cho đến khi `allow` nêu tên, và không bao giờ
được lưu.

Các app intent là `tools.open` và `tools.save`. Một câu nói hoặc gõ ("mở công cụ đã lưu …"), `/tools`, `/tools <tên>`,
`/tools save`, một lần bấm và `control_app` đều đi tới cùng một quyết định. Tên hợp với một công cụ thì mở trang của nó; hợp
với nhiều công cụ thì trả về `savedToolChoice` kèm câu hỏi và không mở cái nào. `tools.save` mở biểu mẫu cho mini-app nêu
trong `savedToolSource`, hoặc cái mới nhất, và tự nó không lưu gì. "Cái này" là mini-app người dùng đang mở hoặc đang
chọn: client nêu nó bằng `openMiniApp`, tức id của instance, trong `POST /app-intents` và trong tin nhắn gõ, và bằng
`{ type: "mini-app", instanceId }` trên socket giọng nói (không có `instanceId` khi không mở cái nào). Node kiểm tra đó là
mini-app của chính người dùng. Khi nó không còn, câu trả lời nói rõ điều đó và không lấy cái khác thay vào.

`words` liệt kê mọi từ đi theo công cụ. Trong đó có cả cột mà tên trong mã nói nhiều hơn nhãn, như `gia_an_phu` dưới nhãn
"Đơn giá", vì tên khách hàng có thể nằm ở đó mà không ai thấy; những tên thông thường như `price` thì không được liệt kê.
Sửa một tên như vậy sẽ đổi tên cột ở mọi nơi công cụ đọc nó: bảng, công thức, tổng, thứ tự, thay đổi đã lưu, biểu đồ và
các dòng mẫu.

### Thư viện

`GET /library?q=&kind=&sort=` trả `{ kinds, items, total, truncated, contentPartial, problems }`: những gì máy này đang giữ mà người dùng và Clark đã tạo hoặc đưa vào. Mục gồm công cụ đã lưu, tệp widget đã hoàn tất, tệp mà một tin nhắn mang theo, và widget đang được giữ thuộc một loại có quy tắc nêu tên nó. Mỗi mục có `kindId`, `title`, `updatedAt`, `sizeBytes` và `version` khi biết được, cùng `target` cho biết nó nằm ở đâu, không bao giờ là đường dẫn. Không có `q`, mỗi nơi máy lưu chỉ đưa ra 500 mục mới nhất, và `truncated` cho biết khi có mục bị bỏ lại. `sort` là `recent` (mặc định) hoặc `name` (theo tên, số được đọc như số; tối đa 2.000 mục mới nhất của mỗi nơi được xét trước khi lấy 200 mục). `q` khớp không phân biệt hoa thường và dấu và xét 2.000 mục mới nhất của mỗi nơi trước, nên `total` và `count` của từng loại tính trên các kết quả khớp trong số đó, và `truncated` cho biết khi có mục cũ hơn bị bỏ lại; `kind` chỉ thu hẹp `items`, vốn chứa tối đa 200 mục. `q` khớp tên, nếu không thì khớp nội dung: tệp văn bản (các kiểu text, Markdown, CSV, JSON và XML), những gì widget hoặc công cụ đã lưu hiển thị (`props`, `textAlternative`), trạng thái widget đã lưu, và tệp văn bản mới nhất mà trạng thái đó giữ. Mục như vậy có `matched: "content"`. PDF, ảnh và tệp văn phòng chỉ được tìm theo tên. Một lần tìm đọc tối đa 256 KiB mỗi tệp hoặc trạng thái widget đã lưu và khoảng 8 MiB nội dung tất cả; `contentPartial` cho biết khi có phần văn bản chưa được đọc. Không có nội dung nào được trả về. `problems` liệt kê các loại của package bị bỏ ra, mỗi mục có `packageId`, `kindId`, `code` và `message` chi tiết. Một loại chỉ có `create` khi lúc này máy tạo được. Danh sách được đọc từ bản ghi của chính máy ở mỗi yêu cầu và không có gì rời khỏi máy; tệp được mở qua các route artifact và attachment sẵn có. Route này gọi được với cùng token. Hình dạng nằm ở `packages/contracts/src/artifact-library.ts`; package thêm loại bằng [facet `artifact-kinds`](widgets-and-extensions.vi.md#library-kinds).

Mở một mục widget sẽ đưa cuộc trò chuyện của nó lên màn hình, đọc ngược tới tin nhắn chứa widget và cuộn tới đó; không ghim gì cả.

Ứng dụng mở thư viện khi gõ `/library`, khi nói trọn một câu như “mở tài liệu của tôi”, và với app intent `artifacts.open`, mà `control_app` của agent có thể yêu cầu.

### Clark nhớ những gì

Một ghi nhớ là điều chủ máy bảo Clark nhớ, tự viết trong Cài đặt, hoặc nói ra khi đang bật tự học ở chế độ nền. Một tên
đã sửa là cách viết mà chủ máy đã chỉnh lại, cùng một dự án được phép mà tên đó chỉ tới. Cấu trúc nằm trong
[memory.ts](../packages/contracts/src/memory.ts) và [memory-learning.ts](../packages/contracts/src/memory-learning.ts).

| Phương thức | Đường dẫn | Nội dung và câu trả lời |
|---|---|---|
| GET | `/memory` | Các ghi nhớ, mỗi mục có lời, phạm vi, ngày, `origin`, hội thoại nơi nó được nói ra và `earlier`, số bản trước bản này |
| DELETE | `/memory/{id}` | Xoá một ghi nhớ cùng mọi bản của nó |
| PUT | `/memory/{id}` | `{ text?, scope? }`. **Chỉ con người** |
| POST | `/memory/notes` | `{ kind, scope, text, conversationId?, projectId? }`. **Chỉ con người** |
| GET | `/memory/notes/{id}/revisions`, `/memory/names/{id}/revisions` | `{ revisions }`, mới nhất trước, tối đa 20 bản. **Chỉ con người** |
| POST | `…/revisions/{n}/restore` | Quay lại bản đó bằng cách thêm một bản mới. **Chỉ con người** |
| GET | `/memory/names` | Các tên đã sửa, và mỗi tên còn tìm ra dự án của nó hay không |
| POST, PUT, DELETE | `/memory/names[/{id}]` | Thêm, sửa hoặc quên một tên. **Chỉ con người** |
| GET | `/memory/learning` | Tự học đang bật hay không, vì sao lúc này chưa đọc, mức dùng hôm nay, lần đọc gần nhất kèm chi phí riêng, các bộ ghi nhớ trước đây, và số điều đã xoá |
| POST | `/memory/learning/check`, `/memory/learning/stop` | Đọc ngay, hoặc dừng lần đọc. **Chỉ con người** |
| POST | `/memory/versions/{n}/restore` | Quay lại một bộ ghi nhớ trước đây. **Chỉ con người** |
| GET, POST | `/memory/export`, `/memory/import` | Một tệp JSON. Dự án chỉ có tên, không có vị trí. **Chỉ con người** |
| POST | `/memory/forget-project` | `{ projectId }`: ghi nhớ về dự án, các bản trước của chúng và các tên đã sửa. **Chỉ con người** |

- **Chỉ lời của chính chủ máy.** Công cụ `remember` chỉ giữ một ghi nhớ khi tin nhắn của chủ máy nói điều đó, và từ
  chối nếu nó dựa vào kết quả công cụ, trang web, widget, người khác trong kênh, máy khác, chương trình dùng API hoặc câu
  trả lời của Clark. Phần trích dẫn, khối mã và văn bản dán vào trong tin nhắn không phải lời chủ máy; văn bản đi kèm yêu
  cầu dịch, tóm tắt hoặc trả lời nó cũng vậy. Khi tự học chưa bật, chủ máy còn phải yêu cầu nhớ. "Đừng nhớ điều này" áp
  dụng cho chính tin nhắn đó, và nếu nói ngay sau một tin nhắn thì cho cả tin trước: ghi nhớ vừa giữ từ đó bị xoá.
- **Quên bằng cách nói đó là chuyện gì.** "Quên chuyện mình thích trà đi", "xóa ghi nhớ về trà" hay "forget that I like tea",
  nói hoặc gõ, sẽ xóa đúng một ghi nhớ nói đủ những điều đó, và câu trả lời cho thấy ghi nhớ nào. Khi có thể là nhiều ghi
  nhớ thì chưa xóa gì, và các ghi nhớ ấy được nêu ra. Chỉ một từ chung chung ("quên chuyện deadline đi") thì được hỏi lại trước.
  Đây là câu trả lời của chính node cho người dùng: không hỏi mô hình nào, và Clark không xóa được ghi nhớ.
- **Không bao giờ giữ mật khẩu hay khoá.** `remember` cắt bỏ chúng trước khi lưu. Tự học, Cài đặt và tệp nhập bỏ cả câu,
  và cũng làm vậy với địa chỉ email, số điện thoại hoặc thư mục riêng. Mật khẩu nói bằng lời thường ("mã PIN của tôi là
  ...") bị `remember` và tự học từ chối; Cài đặt và tệp nhập chỉ nhận ra theo hình dạng.
- **Tự học tắt cho tới khi chủ máy bật**, bằng tuỳ chọn `memory.learning`,
  `{ mode: "off" | "on" | "paused", dailyTokens: 5000 | 20000 | 60000 }`. Khi đó mỗi lần đọc gửi những câu chưa đọc của
  chủ máy, kể cả câu nói trước khi bật, cùng các ghi nhớ liên quan, tới model chạy nền của node. Model không có công cụ nào và chỉ được chỉ vào một câu.
  Node đối chiếu từng lựa chọn với các ghi nhớ đúng vào lúc đó, và không bao giờ thay ghi nhớ mà chủ máy đã yêu cầu,
  tự viết hoặc đã sửa.
- **Tạm dừng nghĩa là "đừng lấy điều này".** Những gì chủ máy nói trong lúc tự học ở `paused` bị bỏ qua hẳn: không lần
  đọc nào về sau xét tới, và Clark cũng không tự giữ chúng sau khi tự học bật lại. Yêu cầu nhớ thì vẫn được. Những gì
  nói trước khi tạm dừng mà chưa đọc thì được đọc sau khi bật lại. `off` không bỏ qua gì: bật tự học lên là đọc cả
  những gì đã nói trước đó.
- **Lần đọc bị lỗi, bị dừng, hoặc gặp thay đổi của chủ máy trong lúc đọc thì không đổi gì cả.** Nếu chưa đọc được, `now`
  nêu lý do: chưa có đủ điều mới, đã dùng hết token trong ngày, máy đang chạy bằng pin, hoặc đang có việc chạy.
- **Đã xoá là xoá hẳn.** Chỉ còn một dấu không chứa lời nào, nên lần đọc sau, tệp nhập vào hay bộ ghi nhớ trước đây đều
  không mang nó trở lại. Chủ máy viết lại thì được. Hội thoại vẫn giữ tin nhắn gốc cho tới khi bị xoá, và bản sao lưu
  tạo trước đó vẫn còn ghi nhớ này.
- **Model cũng không giữ lại nó.** Một phiên model giữ những gì đã được gửi cho nó, trong bộ nhớ và trong một tệp dưới
  `sessions/`, nên node ghi lại mỗi phiên đã nhận những ghi nhớ nào, chỉ bằng mã chứ không bằng lời. Phiên đã nhận một
  ghi nhớ sẽ kết thúc khi chủ máy xoá ghi nhớ đó hoặc mọi thứ về dự án của nó, sửa lời của nó hoặc lấy lại lời cũ, hoặc
  quay về một bộ ghi nhớ không có nó: ngay lập tức nếu phiên đang rảnh, và khi trả lời xong nếu phiên đang trả lời. Tệp
  của phiên bị xoá cùng những gì đã lập chỉ mục từ tệp để tìm kiếm, và hội thoại tiếp tục trong một phiên mới dựng từ
  các tin nhắn của nó, như sau khi đổi model. Những gì đã nói trong các tin nhắn đó vẫn còn. Phiên chưa từng nhận ghi nhớ
  này thì chạy tiếp như cũ. Tệp phiên có từ trước phiên bản cơ sở dữ liệu 57 không có bản ghi như vậy nên không được tìm
  thấy.
- **Ghi nhớ không cấp quyền gì.** Tệp có kèm quyền sẽ bị từ chối, câu nói về việc Clark được làm gì mà không cần hỏi thì
  không được giữ, và không chỗ nào ở đây đọc hay đổi quyền.

### Báo lỗi và đề xuất tính năng

Báo lỗi hoặc đề xuất tính năng cho chính ClarkCant được gửi từ hội thoại, và chỉ tới repo chuẩn `digitopvn/clarkcant`:
đích đến lấy từ cấu hình tin cậy, không trường nào trong yêu cầu đổi được nó. `/report` một mình (hoặc chỉ kèm loại)
gọi Feedback Composer, một `feedback-card` do host sở hữu: Lỗi hay Tính năng, lời của người dùng, và mục "Những gì sẽ
được chia sẻ" mở ra khi cần. `/report bug ...`, `/report feature ...` (hoặc `lỗi`, `tính năng`) đi tới cùng service
báo cáo qua bộ xử lý lệnh slash; một câu nói với Clark và giọng nói đi tới đó qua công cụ model `report_feedback`. Các
cách này chỉ chuẩn bị: chúng hiện issue đúng như sẽ được gửi, kèm nút Create issue, và không gửi gì. Chỉ cú bấm của
người dùng trên thẻ đó mới gửi báo cáo; Clark, công cụ của nó và giọng nói đều không thể.

| Method | Path | Body và phản hồi |
|---|---|---|
| POST | `/feedback/reports` | `{ request, conversationId? }` — `201 { draft, diagnostics }`. Chuẩn bị và lưu bản nháp; chưa gửi gì |
| GET | `/feedback/reports/{reportId}` | `{ draft, status, publication? }` |
| POST | `/feedback/reports/{reportId}/publish` | `{ conversationId, intent?: "send" \| "check" \| "send-anyway", answers? }` — `{ publication, eligibility?, messageId, timeline }`, kèm thẻ kết quả ghi vào hội thoại. **Chỉ người dùng** |

`request` là `{ kind: "bug" | "feature", description, source, includeDiagnostics?, title?, subsystem?, bug?, feature?,
evidence?, error?, philosophy? }`. Phần nào không ai nói tới thì bị bỏ khỏi issue, và bước tái hiện không ai đưa ra
được ghi "Not known yet." Chẩn đoán an toàn được chia sẻ mặc định và có thể tắt: phiên bản ClarkCant, hệ điều hành và
kiến trúc, runtime, ngôn ngữ và cách nhập, phần liên quan, provider và model, cùng lỗi dưới dạng trích đoạn 300 ký tự
đã che bí mật với dấu vân 12 ký tự hex. Không thu thập transcript, system prompt, tệp, biến môi trường, log thô, đường
dẫn thư mục home hay thông tin đăng nhập, và mọi văn bản gửi ra ngoài đều qua bộ che bí mật dùng chung, thư mục home
được thay bằng `~`. Đề xuất tính năng kèm mức phù hợp triết lý (`aligned`, `aligned-with-constraints`,
`material-conflict`); luật của host và đánh giá của model được kết hợp, mức chặt hơn được giữ, và yêu cầu xung đột vẫn
được gửi đúng như người dùng nói.

Trước khi gửi, các issue đang mở và issue đóng trong 90 ngày gần nhất được tìm. Khớp mạnh với một issue đang mở (cùng
dấu vân lỗi, hoặc gần như cùng tiêu đề và mô tả) thì bình luận vào issue đó thay vì tạo issue mới.
`publication.status` chỉ là `published` sau khi đọc lại GitHub và thấy dấu ẩn `<!-- clark-report:rpt_... -->` của báo
cáo. `intent` mặc định là `send`; `answers` nêu thẻ mà cú bấm nằm trên, để từ đó thẻ ấy hiện là đã dùng, kể cả sau
khi tải lại. Lần ghi không nhận được phản hồi là `unknown`, và thẻ của nó có nút Kiểm tra lại (`intent: "check"`), chỉ
tìm dấu và không bao giờ gửi; kiểm tra một báo cáo chưa từng gửi trả `409 NOTHING_SENT`. Khi danh sách của chính GitHub
cho thấy không có dấu ít nhất hai phút sau lần thử (tính từ lúc thử gửi, không phải lần kiểm tra gần nhất), báo cáo
chuyển thành `failed` kèm `retryable`, và thẻ có nút Gửi lại, gửi nó lần đầu tiên. Không gửi gì khi chưa kiểm tra được
GitHub. Dấu được tìm trong các issue do tài khoản đã gửi lần ghi đó mở (`creator`: login từ `GET /user` được node
ghi lại lúc gửi, nên thay `github_token` sau đó cũng không làm mất báo cáo), tối đa ba trang 100 mục. Khi không có login
được ghi lại, node hỏi chủ hiện tại của token; token mà GitHub không cho biết chủ (như token cài đặt của GitHub App) thì
được quét không lọc. Login được giữ trên node và chỉ hiện lại cho chính chủ của nó trong liên kết tìm kiếm của trường
hợp không thể ngã ngũ bên dưới. Khi danh
sách đó vẫn dài hơn phạm vi đọc, hoặc sổ hiệu ứng không còn ghi lần thử, việc kiểm tra không thể ngã ngũ: báo cáo là
`unknown` kèm `inconclusive: { since, searchUrl, manualUrl }`, và thẻ ghi "Clark không thể biết GitHub đã giữ báo cáo
này hay chưa, và kiểm tra lại cũng không thay đổi được điều đó." Thay cho Kiểm tra lại, thẻ dẫn tới các issue mà tài khoản
đã gửi báo cáo mở từ lần thử (`author:<login>` trong `searchUrl`, hoặc `author:@me` khi không có login được ghi lại) và
trang tạo issue đã điền sẵn, cảnh báo rằng gửi lại có thể tạo bản trùng, và có nút Vẫn gửi
(`intent: "send-anyway"`, chỉ nhận cho báo cáo như vậy, nếu không thì `409 NOT_INCONCLUSIVE`), có thể gửi nó hai lần.
Một lần Vẫn gửi được bấm lại sau khi chính lần thử của nó đã đi thì chỉ được kiểm tra, như mọi báo cáo còn ở `publishing`
hay `unknown`. Một cú bấm nhận báo cáo ở trạng thái `publishing` trước khi node hỏi GitHub bất cứ điều gì, nên cú bấm thứ
hai chồng lên một lần gửi đang chạy trên node sẽ trả lời báo cáo đang ở đâu và không gửi gì.
Node không bao giờ tự gửi lại. Khi node khởi động, mọi báo cáo còn ở `publishing` hay `unknown` được kiểm tra theo cùng cách, và kết quả đã ngã
ngũ được ghi vào hội thoại của nó thành thẻ kết quả. Các trạng thái khác là `needs-access` (chưa có `github_token`; kèm
`manualUrl`, trang tạo issue của GitHub đã điền sẵn) và `refused`. Lần ghi là một hiệu ứng `external-write` trong sổ
hiệu ứng, và policy thực thi áp dụng cho cú bấm của người dùng: luật hay lệnh cấm từ chối thì báo cáo là `refused` và
không gửi gì, còn policy lẽ ra sẽ hỏi thì chính cú bấm là câu trả lời, và được ghi lại như vậy. Token là thông tin đăng
nhập GitHub người dùng đã đặt cho nguồn signal, đọc qua secret broker với consumer `feedback:github`. Các `@handle`
trong lời người dùng được vô hiệu hoá để việc gửi báo cáo không thông báo cho ai.

Báo cáo đã gửi kèm `eligibility`: Clark có được tự xử lý issue hay không. Các kiểm tra gồm repo, trạng thái mở, epic
(`suggestion: "plan-split"`), người được giao, nhãn in-progress, `external-gate` và `blocked`, pull request đang mở,
bình luận nhận việc, issue chặn còn mở được nêu trong nội dung, việc dở dang của chính Clark, và xung đột triết lý.
Trong bản này mọi báo cáo đều kết thúc `eligible: false` với `code: "handling-unavailable"`, vì backend chạy nền chuẩn
(#402) và hợp đồng phát hành (#508) mà nó cần chưa có; không có nút Handle nào. Node khởi động với `CC_GITHUB_FIXTURE=1`
gửi tới một GitHub trong tiến trình thay vì repo thật, dành cho bộ test trình duyệt.

Signal là cách mọi thứ bên ngoài hội thoại báo cho node biết một việc vừa xảy ra: một lần chạy CI, một script, một
dịch vụ của riêng bạn. Signal được ghi lại trước khi đối chiếu bất cứ thứ gì, rồi mới đối chiếu với những yêu cầu lâu
dài mà người dùng đã đặt bằng cách nói với Clark "khi X xảy ra thì làm Y". Topic là các từ chữ thường nối bằng dấu
chấm (`build.finished`); payload tối đa 64 KB; cùng một `(source.sourceId, dedupeKey)` gửi lại thì nhận `200` kèm
signal đã ghi từ trước, nên bên gửi có thử lại cũng không bao giờ khởi động công việc hai lần. Nguồn `timer` và
`system` là của chính node và bị từ chối với `403 SOURCE_RESERVED`. Việc tự động được tạo và sửa trong hội thoại; người dùng
cũng tạm dừng, chạy lại hoặc xoá được từ thẻ `/automations`. `GET /automations` chỉ để đọc.

**Các lệnh liệt kê.** `/processes`, `/automations` và `/projects` trả lời bằng một thẻ của host: việc đang chạy hoặc đang chờ kèm nút Dừng (cũng có trong `/sessions`), việc tự động (kèm lịch chạy bằng lời, múi giờ và lần chạy tới, theo ngôn ngữ giao diện, cùng giới hạn thời gian mỗi lượt và phần đã thu hẹp cho Hộp thư nếu có) với Tạm dừng, Chạy lại và Xoá (việc không còn lần chạy nào thì ghi đã xong và chỉ có Xoá, hoặc ghi chưa xong khi task của nó chưa kết thúc), và các dự án đã lập chỉ mục cùng thư mục được phép (chỉ đọc). `/inbox` và `/memory` mở hộp thư và phần Bộ nhớ trong Cài đặt. `/terminal [thư mục]` mở một shell ngay trong hội thoại, chỉ khi chính người dùng gõ hoặc nói (chương trình hay client khác bị từ chối, không mở gì), còn `/voice` bật giọng nói. Sau `@` có thể chọn một thông báo trong hộp thư để tham chiếu. Nói hoặc gõ trọn một câu như "xem việc tự động" hay "mở terminal" cũng được. Thẻ cho biết tình trạng tại lúc được hỏi. Nút Chạy lại của một việc sửa project theo lịch dùng được từ thẻ khi còn đọc được tin nhắn đã yêu cầu nó; nếu không, thẻ không đưa nút đó và nói lý do.

```bash
curl -X POST localhost:8765/signals -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{
  "source": { "kind": "external", "provider": "ci", "sourceId": "ci:my-repo" },
  "topic": "build.finished",
  "subject": { "type": "build", "id": "812" },
  "payload": { "status": "failed" },
  "occurredAt": "2026-09-29T08:00:00.000Z",
  "dedupeKey": "build-812"
}'
```

GitHub gửi tới `POST /signals/github` mà không cần token của node: webhook của repository (content type
`application/json`) ký mỗi lần giao bằng một secret mà node giữ dưới tên `github_webhook_secret`, và lần giao nào có
`X-Hub-Signature-256` không khớp thì bị từ chối `401`, không ghi gì. Clark xin secret đó qua form secret do host sở hữu
vào lần đầu một việc tự động GitHub được thiết lập, nên giá trị không bao giờ đi vào hội thoại. Lần giao đã xác minh trở
thành một signal — `github.issue.labeled|opened|edited`, `github.pull_request.opened|synchronize`,
`github.issue_comment.created`, `github.pull_request_review_comment.created`, `github.workflow_run.completed`,
`github.check_suite.completed`, cùng các action khác của những event đó — với repository ở `subject.refs.repository`,
khử trùng theo `X-GitHub-Delivery`. Việc do chính các login GitHub của node gây ra (preference
`signals.github.selfLogins`) được đánh dấu tự gây ra và không khởi động gì, trừ khi việc tự động yêu cầu điều đó; và
một task chỉ bắt đầu trong bản clone cục bộ có `origin` đúng là repository mà signal nói tới. Body quá 2 MiB bị từ chối
`413`.

Node mà GitHub không gọi tới được sẽ tự poll thay vào đó, không cần thiết lập gì. Mỗi repository trên github.com mà
một việc tự động `github.*` đang hoạt động nêu qua `subject.refs.repository` (`equals`, hoặc từng tên của `in`) được
đọc danh sách Events API thành cùng loại signal — issue, pull request và comment của chúng; CI run vẫn cần webhook —
khử trùng theo id của event. Mỗi repository được poll nhiều nhất năm phút một lần, hoặc thưa hơn khi `X-Poll-Interval`
của GitHub yêu cầu, kèm `If-None-Match` để danh sách không đổi chỉ là một `304`; khi bị giới hạn tốc độ, node chờ tới
lúc GitHub reset. Cursor và tag được lưu theo từng repository, nên sau khi khởi động lại node đi tiếp từ chỗ đã dừng và
mỗi event chỉ được ghi một lần. Repository đã có webhook delivery được xác minh trong 24 giờ qua thì không bị poll, và
node không có việc tự động nào như vậy thì không gửi request nào. Repository công khai không cần token; repository
riêng tư được đọc bằng `github_token` khi người dùng đã lưu nó cho consumer `signals:github`. Một lần bị từ chối, hoặc
ba lần lỗi liên tiếp, để lại đúng một thông báo trong inbox, và repository được thử lại với thời gian chờ tăng dần (tối
đa sáu giờ), hoặc ngay lập tức khi token được lưu lại. Việc tự động gắn với `subject.refs.host` khác được để cho webhook.

Bất cứ thứ gì khác ký được một request đều có thể gửi tới `POST /signals/webhook/{source}`, cũng không cần token của
node. Người dùng đặt tên nguồn khi thiết lập một yêu cầu lâu dài trên topic `webhook.<source>.<việc đã xảy ra>`, và
Clark xin secret dùng chung của nguồn đó qua cùng form do host sở hữu, lưu dưới tên `webhook_<source>_secret` chỉ cho
nguồn đó. Bên gửi ký body thô bằng secret này — `X-Signature-256: sha256=<hex HMAC-SHA256>` — và gửi
`{ "id": "build-812", "topic": "build.failed", "payload": { "branch": "main" } }`; node ghi signal
`webhook.<source>.build.failed`, khử trùng theo `id`. Topic luôn được gắn tiền tố tên nguồn, nên bên gửi không thể làm
lần giao của mình trông như của GitHub hay của một nguồn khác. Chữ ký thiếu hoặc sai bị từ chối `401` và không ghi gì,
nguồn chưa có secret trả `404`, và body quá 256 KiB bị từ chối `413`.

```bash
BODY='{"id":"build-812","topic":"build.failed","payload":{"branch":"main"}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | sed 's/^.* //')
curl -X POST localhost:8765/signals/webhook/deploys -H 'content-type: application/json' \
  -H "x-signature-256: sha256=$SIG" -d "$BODY"
```

<a id="package-signal-sources"></a>
Một package đã cài có thể khai báo nguồn tín hiệu ([widgets and extensions](widgets-and-extensions.vi.md#signal-sources)). Lượt gửi của nguồn đi tới `POST /signals/package/{packageId}/{source}`, không cần token của node: JSON riêng của nhà cung cấp, ký bằng HMAC-SHA256 trong header và tiền tố mà package khai báo (ký trên phần thân, hoặc trên thời điểm gửi cùng phần thân khi package khai `verify.timestamp`; thời gian lệch quá năm phút trả `401`). Node ghi `package.<packageId>.<source>.<event>`, khử trùng theo id của sự kiện lấy từ phần thân đã ký. Nó trả `202` khi đã ghi, `200` cho lượt gửi lại hoặc sự kiện mà nguồn không phát, `401` khi chữ ký sai, `404` khi không có nguồn đó hoặc chưa đặt secret, và `413` khi vượt 256 KiB. Sau 30 lần từ chối (`401` hoặc `404`) từ một địa chỉ trong một phút, node trả `429` trước khi đọc bất cứ thứ gì; các bên gửi sau cùng một proxy dùng chung địa chỉ đó. Id sự kiện dạng số quá lớn để đọc chính xác bị từ chối `400`. Id và tham chiếu của đối tượng chỉ được giữ khi là một định danh, không có khoảng trắng hay xuống dòng. Nguồn khai `ingress: "poll"` không có địa chỉ nhận (`404`): node tự hỏi bên cung cấp và ghi cùng các topic ([nguồn được hỏi định kỳ](widgets-and-extensions.vi.md#signal-sources)).

Một node đã ghép cặp báo cho node kia biết việc vừa xảy ra bằng `POST /peers/{nodeId}/signals` `{ id, topic, payload?,
subject?, occurredAt? }` trên gateway của chính nó, với token của chính nó. Signal được xếp vào outbox và chuyển tới peer
dưới dạng message NodeLink `signal`; peer ghi nó thành `peer.<topic>` từ node mà kênh đã xác thực nói là bên gửi, nên
chính các yêu cầu lâu dài trên peer quyết định nó khởi động gì, nếu có. Xem [runtime phân tán](distributed-runtime.vi.md).

Một node đã ghép cặp đưa một thông báo vào inbox của chủ node kia bằng `POST /peers/{nodeId}/notices` `{ id, title,
body?, category?, severity? }` trên gateway của chính nó, với token của chính nó (`202` đã xếp hàng; `404`
`PEER_UNKNOWN` khi peer chưa được ghép cặp và xác nhận; `409` `NOTICES_UNSUPPORTED` khi peer chưa cho biết nó nhận
thông báo, kèm lời dặn gửi cho peer đó một thứ gì trước hoặc cập nhật nó; `400` cho mọi trường hợp khác). Hiện route này là nguồn tạo duy nhất: không node nào tự gửi thông báo, nên
các công cụ cục bộ — CLI, một client MCP, một automation — dùng nó để báo cho một Clark đã ghép cặp và chịu nhận. Nó đi
dưới dạng message NodeLink `notice` với payload là `notice` `{ key, category, severity, title, body? }` — một object
strict: title tối đa 120 ký tự, body tối đa 500, key tối đa 160, và không gì khác, nên không có trường nào cho action,
subject hay liên kết. Bên nhận chỉ ghi nó khi chính chủ của mình đã chọn làm việc với bên gửi — một grant còn hiệu
lực do bên nhận viết cho peer đó, hoặc một allowance còn hiệu lực dành cho nó; grant do bên gửi viết không tính — và
tối đa 30 thông báo mỗi phút từ một peer. Nếu không, nó trả `accepted: false` kèm một `code` (`PEER_NOT_ALLOWED`, `RATE_LIMITED`,
`NOTICE_UNREADABLE`, `NOTICES_OFF`) và một `reason`, và câu trả lời đó là cuối cùng: bên gửi không gửi lại, ghi nó lên
dòng outbox, và đặt vào inbox của chính chủ mình mỗi peer và mỗi lý do một thông báo, nói điều gì không tới, vì sao, và
điều gì sẽ thay đổi được việc đó. Thông báo được ghi là của peer (`sourceKind` `peer`, `originNodeId`, subject `peer`) dưới
khóa `peer:<senderNodeId>:<key>`, nên gửi lại hay replay vẫn chỉ là một thông báo; nội dung được coi là dữ liệu (bỏ ký
tự điều khiển, ký tự bidi và ký tự độ rộng bằng không); mỗi peer giữ tối đa 20 thông báo chưa bỏ qua, cái cũ nhất đi
trước, mà không đẩy thông báo của chính node hay của peer khác ra; và việc có thể làm với nó do host bên nhận tự xác
định như với mọi thông báo khác.

Mọi phản hồi `200` từ `POST /peers/messages` đều mang `features` (những gì node trả lời nhận thêm ngoài các envelope
cơ bản; hiện là `["notice", "skip", "capabilities", "artifacts", "routing"]`) và `label` (tên nó tự gọi mình), và phản hồi `409` `SEQUENCE_GAP` cũng vậy
(`{ code, expected, received, features, label }`). Bên gửi ghi cả hai cho peer đó, chỉ từ câu trả lời cho một thứ nó đã
giao qua kênh đã xác thực; lời mời ghép cặp cũng có thể mang `features`. Feature lạ bị bỏ, label được làm sạch và cắt
còn 64 ký tự, và một peer chưa cho biết gì — một bản dựng có trước thay đổi này — không được gửi thông báo hay skip cho
tới khi một câu trả lời nói nó nhận. Bên gửi chỉ đọc tối đa 16 KiB của một câu trả lời, trong hạn 30 giây của lần giao;
câu trả lời vượt một trong hai bị bỏ qua, và message vẫn được xác nhận khi mã của nó là `200`.

Một node có quảng bá `capabilities` trả lời `GET /peers/capabilities` cho một peer đã ghép cặp, với peer token dẫn xuất
của peer đó (mọi trường hợp khác là `401` `UNAUTHENTICATED`), bằng `{ version: 1, allowed, waits, capabilities: [{
ref, ready }] }` — một object nghiêm ngặt, tối đa 32 mục, chỉ dựng từ allowance mà chủ node đó đặt cho peer hỏi: các capability ref
mà allowance bao và việc node hiện có chạy được từng ref không; `allowed: false` với danh sách rỗng khi không có
allowance. `waits` cho biết một lượt chạy peer hỏi giao sang mà node chưa bắt đầu được sẽ chờ ở đó (`true`) hay bị từ
chối ngay (`false`: node chưa nghe rằng peer có quảng bá `capabilities`), và cảnh báo lúc thiết lập chỉ nói lượt chạy
sẽ chờ khi nó là `true`. Không có thư mục, capability khác hay lý do nào trong đó. Bên hỏi chờ tối đa 5 giây, từ chối redirect, và bỏ
nguyên câu trả lời không khớp đúng schema; `list_peers` và `create_automation` có `executor` dùng nó để hiển thị và cảnh
báo, không bao giờ để từ chối. Khi một lần giao phải chờ một capability trên node nhận, và bên gửi có quảng bá
`capabilities`, bên nhận gửi message NodeLink `status` có payload `{ taskState: "waiting_capability", taskRevision,
message, capabilityRef }`, rồi cùng payload đó với `taskState: "running"` khi task bắt đầu chạy. Việc chờ không có giới hạn thời gian; cả hai chủ node được báo khi nó bắt đầu chờ, và bên gửi có
thể dừng nó. Bên gửi không quảng bá `capabilities` thì bị từ chối ngay như trước.
Envelope vẫn ở phiên bản giao thức 1; chính feature được quảng bá là thứ đánh phiên bản cho route và các status này. Xem
[distributed runtime](distributed-runtime.md).

Với một bên gửi có quảng bá `artifacts`, node đã chạy một task được giao đề nghị gửi lại từng tệp mà worker của nó ghi,
mỗi tệp trong một message NodeLink `artifact.offer` riêng cho `taskId` đó, xếp hàng trước `result`: payload `{ artifact:
{ artifactId, digest, sizeBytes, mimeType, classification, originNodeId }, digest, sizeBytes, classification, name }`,
trong đó `name` là đường dẫn của tệp tương đối với thư mục nơi nó được ghi (tối đa 200 ký tự, được coi là dữ liệu).
`evidence.artifacts` của `result` nêu đúng các tệp đó dưới dạng `[{ artifactId, digest, name, sizeBytes, mimeType }]` —
tối đa 8 tệp, mỗi tệp tối đa 4 MiB, digest dạng `sha256:<64 hex>`. Bên gửi trả lời từng lời đề nghị là `accepted` hay
không kèm `reason`, chỉ dựa trên grant của chính chủ nó cho task đó: `budget.maxArtifactBytes` của grant, tính dồn qua
các tệp của task, trong đó không đặt hoặc bằng 0 thì không nhận tệp nào. Sau đó nó kéo tệp đã nhận từ `GET
/peers/artifacts/{digest}` bằng peer token dẫn xuất của nó; node đề nghị chỉ phục vụ một digest cho đúng peer nó đã đề
nghị (`401` khi không có peer token, `404` trong mọi trường hợp khác, giống như một digest không biết) và chỉ khi điều cho phép việc đó còn hiệu lực (`403`
`GRANT_REVOKED`, `410` `GRANT_EXPIRED`), và bên gửi không đọc quá kích thước đã đề nghị và kiểm tra digest trước khi lưu. Node đề nghị chỉ gửi tệp khi grant của bên gửi cho task
đặt hạn mức byte lớn hơn 0 và allowance của chính chủ nó cho bên gửi đó cũng đặt một hạn mức (`allow_peer_tasks` nhận
`maxArtifactBytes`, 0 đến 16 MiB; không đặt thì là không có), cả hai đều bao gồm lớp `internal`, và trong phạm vi hạn mức
nhỏ hơn. Nó bỏ mọi đường dẫn worker báo nằm ngoài các thư mục của task, không bao giờ đề nghị gửi loại markup hay script,
và nêu tên từng tệp nó bỏ ra trong lời nhắn của `result` mà không lưu tệp đó. Các MIME type bị chặn được so khớp sau khi
chuyển về chữ thường và bỏ tham số. `create_automation` nhận `maxArtifactBytes` (0 đến 16 MiB,
chỉ khi có `executor`). Bên gửi không quảng bá `artifacts` không được đề nghị tệp nào. Envelope vẫn ở phiên bản giao
thức 1; feature được quảng bá là thứ đánh phiên bản cho các lời đề nghị và `evidence.artifacts`.

Màn hình của chính người dùng ghép hai node và giao việc cho một node. Các route này nhận token của người đó; những route
bắt đầu hoặc thay đổi điều gì (`POST /peers/invites`, `/peers/join`, `/peers/{nodeId}/confirm`, `/mesh/tasks`) từ chối một
giao diện cho máy. `PUT` và `DELETE /peers/{nodeId}/allowance` cũng vậy.

- `GET /peers` trả về `{ self: { nodeId, label, fingerprint, endpoint? }, peers }`. `POST /peers/invites` `{ endpoint? }`
  trả về `{ invite, code }`, và `POST /peers/join` `{ code, endpoint? }` dùng mã đó ở node kia: `201` `{ self, peer }` với
  peer còn chưa được xác nhận, `400` `CODE_UNREADABLE` hoặc `ENDPOINT_NEEDED`, `409` `OWN_INVITE`, `FINGERPRINT_MISMATCH`,
  `COMPARISON_MISSING`, `INVITE_UNKNOWN`, `INVITE_EXPIRED` hoặc `INVITE_ALREADY_CLAIMED`, `502` `UNREACHABLE` hoặc `REFUSED`.
  Mỗi peer có `comparison`, con số mà cả hai màn hình hiện, hoặc `null` khi bản dựng của node kia không hiện số nào.
  Trong `GET /peers`, mỗi peer còn có `worksHere`, `{ places: [{ name, readOnly }], until }`: những nơi chủ node này cho nó
  chạy việc, hoặc `null` khi chưa cho ở đâu.
  `POST /peers/{nodeId}/confirm` nhận `comparison` mà người dùng đã thấy (kể cả `null` đó) và `fingerprint`; một giá trị
  không còn là giá trị hiện tại thì nhận `409` `COMPARISON_MISMATCH` hoặc `FINGERPRINT_MISMATCH`. Thiếu `comparison`
  khi peer có con số thì nhận `400` `COMPARISON_NEEDED`. Giữa các node, `POST /peers/claim` với `compares: true` được trả lời kèm một `salt` ([cách tạo con số](distributed-runtime.vi.md#4-bootstrap-và-pairing)).
- `PUT /peers/{nodeId}/allowance` cho việc của một node đã ghép chạy ở đây: `{ places: [{ path, readOnly }] }`, từ một tới
  tám thư mục, thay cho những gì đã cho phép trước đó, hoặc `{ restore: true }` để lấy lại những gì vừa rút. Nó cho đọc, và
  cho sửa tệp ở nơi `readOnly` là false, không gì hơn. `DELETE` rút lại. Cả hai trả về `{ worksHere, stopped, going }`:
  `stopped` đếm các task chưa bắt đầu và nay sẽ không chạy, `going` đếm các task đang chạy hoặc đang chờ duyệt và vẫn đi
  tiếp. `GET` trả về `{ worksHere, projects }`, các thư mục có thể đưa ra. Thư mục là, chứa hoặc nằm trong thư mục dữ liệu của node này thì bị từ chối (`400` `FOLDER_HOLDS_DATA`). Những gì chỉ lời nói mới cho được (làm ra bên ngoài, gửi tệp về) được giữ lại, và `worksHere` cho biết bằng `actsOutside` và `returnsFiles`. Từ chối: `404` `PEER_UNKNOWN` hoặc `NOTHING_ALLOWED`, `409` `NOTHING_TO_RESTORE`, `422`
  `LOCAL_PATH_NOT_ON_NODE`, `403` `PERSON_ONLY`.
- `POST /mesh/tasks` bắt đầu một task trên node phù hợp (`meshTaskRequestSchema`: `conversationId`, `goal`, `resources`,
  và tuỳ chọn `node`, `inputs`, `keepHere`, `acceptedCost`, `maxArtifactBytes`, `sceneItemId`): `201` khi nó đã được giao
  hoặc chạy ở đây, `202` kèm `approvalId` khi nó chờ người dùng đồng ý với điều kiện, `409` kèm mã lý do khi nó không chạy
  ở đâu. `POST /mesh/route` nhận cùng body, trả về `decision` và không bắt đầu gì. `inputs` là các phiên bản chính xác,
  `{ artifactId, digest, placeIn? }`.
- `GET /mesh/tasks?conversationId=` và `GET /mesh/tasks/{taskId}` cho biết task ở đâu, node của nó nói gì lần cuối và điều
  đó đã cũ bao lâu. `POST /mesh/tasks/{taskId}/reconcile` hỏi lại node đó bằng chính id ấy và không bắt đầu gì.

Giữa các node, node có quảng bá `routing` trả lời `POST /peers/readiness`, `GET /peers/tasks/{taskId}` và
`GET /peers/scene-items/{itemId}` của một peer đã ghép cặp với token dẫn xuất của peer đó; nó chỉ nói về việc mà node hỏi
đã giao cho nó hoặc đang chạy giúp nó. Envelope vẫn ở phiên bản giao thức 1.

NodeLink đánh số thứ tự mọi envelope một node gửi cho một peer, và peer từ chối mọi thứ nằm sau một chỗ hổng bằng `409`
`SEQUENCE_GAP`. Khi bên gửi bỏ một message sau 12 lần thử thất bại, một peer có quảng bá `skip` được gửi một message
NodeLink `skip` thay cho nó; envelope vẫn ở phiên bản giao thức 1, và chính feature được quảng bá là thứ đánh phiên bản
cho nó. (Message của một ghép cặp đã bị thu hồi cũng bị bỏ, nhưng không có gì, kể cả skip, được gửi tới một peer đã bị
thu hồi.) Payload của nó là `skip` `{ through, lost: [{ sequence, messageId, kind, taskId? }] }` — một object chặt:
`through` bằng chính `sourceSequence` của envelope (vị trí của message cuối cùng nó bỏ, nên nó không bao giờ vượt qua
một message chưa gửi), `lost` liệt kê từ 1 tới 50 message đã bị bỏ theo thứ tự tăng dần, cái cuối cùng nằm đúng ở
`through`, không cái nào có kind `skip`, và `taskId` phải có dạng id; mọi thứ khác bị từ chối cả khối bằng `400`
`SKIP_INVALID`. Bên gửi chỉ bao các message đã bỏ nằm trên số thứ tự cao nhất mà peer đã xác nhận và dưới số thấp nhất
còn đang nợ, mỗi lần một skip, và gửi đủ số skip mà một chuỗi dài hơn cần trước khi gửi lại bất cứ thứ gì chỗ hổng sẽ
từ chối. Bên nhận chỉ xử lý một skip nằm trước con trỏ của nó, dời con trỏ tới `through`, và trả lời `accepted: true`
kèm `from` (số thứ tự đầu tiên nó chưa nhận), `through` và `settled` (các task nó đã giao cho bên gửi mà `result` bị mất
đã được chốt là chưa rõ); một lần gửi lại được trả lời từ inbox của nó, và một skip mà mọi số thứ tự nó bao rốt cuộc
đều đã tới được trả lời `200` `status: "stale"` với `code` `SKIP_STALE`, không thay đổi gì. Bên gửi chỉ xác nhận một
skip khi đã đọc được câu trả lời đó: nó báo cho chủ trước, rồi ghi xác nhận cùng audit event của nó trong một lần, nên
một câu trả lời không đọc được, hay một lần sập, sẽ khiến skip được gửi lại và câu trả lời cho lần gửi lại chỉ báo một
lần. Cả hai bên ghi một audit event loại `peer` và đặt một thông báo vào inbox của chủ mình (khóa
`peer-lost:<peerNodeId>:out|in:<through>`) nói cái gì thất bại, cái gì được giữ và các task liên quan sẽ ra sao trước
khi liệt kê cái gì bị mất, nên danh sách mới là phần bị rút gọn cho vừa; bên nhận báo cho chủ tối đa 30 lần một phút cho
mỗi peer. Một node không có handler cho skip trả lời `400` `UNSUPPORTED_KIND` và không quảng bá nó; bên gửi có skip bị
trả lời `400` với bất kỳ mã nào khác `SKIP_INVALID` ghi nhận peer đó không nhận skip (cho tới khi một câu trả lời quảng
bá `skip` lại), bỏ skip đó và báo ghép cặp đang bị kẹt. Với một peer không quảng bá `skip`, việc giao vẫn như trước, và
chủ của bên gửi được báo một lần cho mỗi quãng không có xác nhận (`peer-stuck:<peerNodeId>:<lastAck|never>`) rằng ghép
cặp đang bị kẹt cho tới khi thiết bị đó cập nhật, nhưng chỉ khi một message đã bỏ vẫn còn thiếu ở đó; `409` kế tiếp từ
một peer đã cập nhật mang `skip`, và skip được gửi ngay sau đó. Với một peer nhận skip, các message đi theo số thứ tự
thấp nhất trước và từng cái một, nên những gì chờ sau một message bị từ chối không bị từ chối theo.

Task của một yêu cầu lâu dài cũng có thể chạy trên một node đã ghép cặp. Việc này được đặt trong hội thoại, không qua
một route: chủ của node gửi nêu peer làm executor của task, và chủ của node nhận nói peer đó được chạy gì ở đó (thư
mục, repository, effect). Hai node trao đổi grant, lần giao (`delegate`), câu trả lời (`result`) và lệnh dừng
(`cancel.request`) bằng message NodeLink; bên nhận chỉ chạy task trong phạm vi cả hai cho phép, và mỗi chủ node nghe
kết quả trong hội thoại của chính mình. Trong lúc task chờ chủ node nhận duyệt, bên nhận báo điều đó bằng `status`
(`taskState` là `waiting_approval`, rồi `running` khi đã được cho phép), và chủ node gửi được báo mà không được đưa
quyền quyết định. Tạm dừng hoặc gỡ automation sẽ rút grant riêng của nó bằng `revoke` (`grantId`, `reason`), và chỉ
bên gửi grant mới gửi được message này. Giới hạn thời gian cho mỗi lần chạy, đặt khi tạo automation
(`maxMinutesPerRun`), đi theo grant dưới dạng `budget.maxWallClockMs`, và bên nhận dừng lần chạy khi hết thời gian;
`maxRuns` và `maxTokens` của grant cũng được giữ theo cách đó. Automation dạng task chạy trên chính node này cũng nhận
giới hạn đó: nó được giữ trong envelope của intent, đặt lên task của mỗi lần chạy, và worker bị dừng khi hết thời gian. Giới
hạn token mỗi lần chạy (`maxTokensPerRun`, từ 1.000 đến 10.000.000) được giữ theo cùng cách và đi theo dưới dạng
`budget.maxTokens`; lần chạy vượt quá bị dừng và không được chấp nhận.

Một tin nhắn có thể mang theo những gì người dùng chọn sau `/` hoặc `@` trong ô soạn tin dưới dạng `references`:
`{ "version": 1, "items": [...] }`, tối đa 8 mục, mỗi mục là một trong `skill { skillId, source, revision }`,
`project { projectId }`, `file|folder { projectId, path }` (đường dẫn tương đối trong dự án, không bao giờ là đường dẫn
tuyệt đối), `mcp-server { serviceKey }`, `conversation { conversationId }`, `background-work { workId }` hoặc
`notice { noticeId }`, tất cả đều có `label`. Node kiểm tra lại từng mục lúc gửi — kỹ năng vẫn còn ở đúng revision,
đường dẫn vẫn nằm trong dự án sau khi đi theo liên kết, dự án vẫn nằm trong các thư mục được phép, thông báo vẫn còn trong
hộp thư — và một tham chiếu không còn đúng sẽ khiến cả tin nhắn bị từ chối với `400 REFERENCE_NOT_AVAILABLE`, nêu rõ tên
tham chiếu đó, trước khi bất cứ thứ gì được lưu. Những gì hợp lệ được giữ trên tin nhắn của người dùng thành block
`reference` và được đưa vào lượt trả lời bằng đường dẫn tương đối trong dự án; chỉ dẫn của kỹ năng được đưa vào lượt đó.
Tham chiếu là con trỏ, không phải quyền: đọc, chạy hay thay đổi thứ nó trỏ tới vẫn đi qua các bước kiểm tra thường lệ
của node.

`GET /composer/suggestions` là thứ lấp đầy bộ chọn: các lệnh gạch chéo của node, rồi đến kỹ năng, sau `/`; dự án, dịch
vụ, hội thoại (theo tiêu đề, hoặc theo phần đầu tin nhắn đầu tiên khi tiêu đề chỉ là tên mặc định của client) và việc nền
sau `@`; một thư mục của dự án sau `@<dự án>/`. Tối đa 8 dòng, xếp theo khớp chính xác, rồi khớp đầu, rồi khớp một phần,
rồi theo loại (lệnh, kỹ năng; hoặc dự án, dịch vụ, hội thoại, việc nền), thứ dùng gần đây lên trước, gõ dấu hay không đều
được. `kind=project` sau `@` chỉ liệt kê dự án, tối đa 20, cho danh sách dự án trên tiêu đề của bố cục sân khấu. Khi chưa
gõ gì sau `/` hoặc `@`, mỗi loại đều có phần dòng của mình, và phần một loại không dùng hết thì nhường cho
các loại khác, nên `/` trống luôn liệt kê kỹ năng dù node có bao nhiêu lệnh. Kỹ năng được ghi vào bản nháp thành
`/<tên>`, hoặc thành `/skill:<tên>` khi `/<tên>` sẽ bị đọc thành một lệnh gạch chéo của node, nên tin nhắn mang kỹ năng
tên `new` là kỹ năng đó chứ không bao giờ là lệnh `/new`; gõ `/skill:` sau dấu gạch chéo thì chỉ liệt kê kỹ năng. Dòng
không chọn được sẽ nói lý do trong
`disabledReason`. Dịch vụ được gọi bằng id mà gói của nó đặt và
chỉ mang trạng thái (đang chạy, đang lỗi, chưa chạy), không bao giờ kèm thứ nó được khởi động cùng hay lý do nó lỗi;
`serviceKey` của nó còn gắn với thế hệ gói đang chạy nó, nên một bản cập nhật làm tham chiếu cũ hết hiệu lực.

`/model` (và `/model <từ khoá>`, là thứ bộ chọn tìm trước tiên) trả lời bằng một `command-card` có `picker` là
`{ "kind": "model" }` và `rows` rỗng. Bản thân thẻ không đóng băng danh sách nào: client vẽ bộ chọn từ `GET /model`
(danh mục model và model đang dùng) và `GET /providers/auth` (provider nào đã đăng nhập), có ô tìm kiếm, bộ lọc theo
provider và dấu đánh dấu model đang dùng. Mở thẻ không thay đổi gì. Một model chỉ được áp dụng khi người dùng xác nhận,
qua `POST /model` — cùng đường kiểm tra theo danh mục mà phần Cài đặt dùng — và nó trả lời từ tin nhắn tiếp theo
(`applies: "next-session"`), hoặc từ lần khởi động node sau với node chưa chạy model nào (`"next-start"`). Model của
provider chưa đăng nhập vẫn được hiện nhưng không áp dụng được cho tới khi provider đó đăng nhập: chính `POST /model`
từ chối model đó bằng `409 CAPABILITY_NOT_AUTHENTICATED`, nên API và `clarkcant api` gặp cùng quy tắc với bộ chọn (provider
không có trong danh sách đăng nhập thì không cần đăng nhập, và khi không đọc được danh sách thì chỉ kiểm tra theo danh
mục). Khi một lần đăng nhập
trên thẻ `/login` (hoặc trong Cài đặt → AI & Định tuyến) hoàn tất, thẻ nêu tên provider, đọc lại cả hai danh sách thay vì cho rằng đăng nhập là đã có model,
rồi đề nghị chọn model của provider đó ngay trong cùng bộ chọn, hoặc giữ model đang dùng; provider chưa hiện là đã đăng
nhập, hoặc không có model nào, được nói rõ kèm cách kiểm tra lại. Bản ghi của thẻ — trong bản ghi hội thoại, trong kết
quả tìm kiếm — không vẽ bộ chọn.

Bản thân việc đăng nhập — từ thẻ `/login` hay Cài đặt → AI & Định tuyến — đi qua các route chỉ dành cho người dùng: `POST /providers/:id/sign-in { method }` (`oauth` hoặc `api_key`) bắt đầu lần đăng nhập của
chính provider, hoặc trả về lần đang chạy cho provider đó; `GET /providers/sign-ins/:id` cho biết nó đang ở đâu (một
trang cần mở, một mã, một câu hỏi, hoặc nó kết thúc ra sao); `POST /providers/sign-ins/:id/answer { value }` chuyển câu
trả lời của người dùng tới provider mà không giữ lại; `POST /providers/sign-ins/:id/cancel` kết thúc nó; và
`POST /providers/:id/sign-out` xoá thông tin đăng nhập pi đã lưu. `GET /providers/sign-ins` trả về `{ "signIns": [...] }`,
các lần đăng nhập vẫn đang chạy hoặc đang chờ (tối đa một cho mỗi provider), để một bề mặt được mở lại — một tab Cài đặt
được chuyển về, một trang được tải lại — hiện lần đăng nhập đúng chỗ người dùng để lại, thay vì đưa ra các nút sẽ âm thầm
tiếp tục nó; thẻ `/login` chỉ hiện mỗi lần đăng nhập ở hàng mới nhất. Lần đăng nhập nằm trong bộ nhớ và bị bỏ sau mười
phút không có câu trả lời.

`GET /coding-agents` tìm các coding agent mà node này biết cách chạy và trả về
`{ posture, isolation, agents: [{ descriptor, state, held? }] }` ([contract](../packages/contracts/src/coding-agents.ts)). `descriptor` là
một `RuntimeDescriptor`; khả năng ghi `unknown` là chưa xác lập và không được đưa ra cho người dùng. `state` là
`available`, `not-installed`, `not-signed-in`, `unsupported` (đã cài nhưng không phải phiên bản hoặc dạng node chạy được)
hoặc `unknown` (đã cài nhưng không trả lời: quá chậm, thoát sớm hoặc gặp lỗi). Chỉ phiên bản thấp hơn mức tối thiểu,
hoặc câu trả lời cho biết không đọc được yêu cầu, mới là `unsupported`. Kết quả `unknown` không được dùng lại, nên lần
hỏi sau sẽ tìm lại. Lần tìm chỉ hỏi từng chương trình về phiên bản và đã đăng nhập hay chưa,
không mở phiên nào và không đọc thông tin đăng nhập. Node không có bộ chạy task trả `503 CODING_AGENTS_UNAVAILABLE`.
`posture` là mức lượt chạy kế tiếp được chạm tới: `restricted`, `own-copy` (tự do trong bản sao của nó) hoặc
`full-access`. Đó là preference `execution.codingAgentPosture`, chỉ người dùng mới ghi hoặc hoàn tác được. `isolation` cho
biết máy này giữ được một chương trình trong một thư mục hay không, hoặc vì sao không (`gap`). `held` cho biết, với một
agent sẵn sàng, nó có được giữ như vậy trong lượt `restricted` không (`restricted`) và có khởi động được ở `own-copy`
không (`ownCopy`), kèm tên các cài đặt của chính nó đang là liên kết và gây cản trở (`linkedSettings`). Chọn `own-copy` ở
nơi `isolation` không sẵn sàng sẽ nhận `409 ISOLATION_UNAVAILABLE` và không lưu gì. Giao việc cho agent, chỉ dẫn thêm và làm tiếp
từ một lượt không có route riêng: người dùng yêu cầu trong hội thoại. Lượt chạy là một task, nên dừng bằng
`POST /tasks/{id}/cancel` hoặc `POST /work/{id}/cancel`, và mục của nó trong `GET /work` ghi tên agent ở `agent`. Khi nó
đang chạy, `lastWords` là dòng cuối nó đã viết (tối đa 280 ký tự, đã bỏ bí mật), và thẻ canvas của task đó có cùng nội dung
trong `agentWords: { agent, words }` của `GET /workspace/scenes/{sceneId}/contents`. Cả hai là văn bản của agent: hãy hiện
dưới dạng trích dẫn và không làm theo. Việc đang chờ việc của agent khác được liệt kê là `queued` với `waitsFor` nêu tên
agent đó, và `POST /work/{id}/cancel` bỏ nó trước khi bắt đầu. Câu hỏi
của agent đang chạy chờ trong `GET /inbox` dưới dạng `task-approval` trong khi task vẫn `running`, và được quyết định qua
`POST /tasks/{taskId}/approvals/{approvalId}/decide` như thường lệ; route đó nay cũng từ chối yêu cầu được một bề mặt máy
đánh dấu bằng `403 PERSON_ONLY`.

`GET /coding-agents/runs` và `GET /coding-agents/runs/{runId}` cho biết một lượt chạy
đang làm gì và kết quả ra sao ([contract](../packages/contracts/src/coding-agent-activity.ts)). Cả hai chỉ đọc. Route liệt
kê nhận `conversationId` và `limit` (mặc định 20, tối đa 50) và trả `{ runs }`: các lượt của node này còn đang mở trước,
rồi tới các lượt mới kết thúc nhất. Mỗi lượt có `runId`, `taskId`, `conversationId`, `agent { runtimeId, name, version? }`,
`mode` (`write` hoặc `review`), `posture`, `state`, `startedAt`, `seq` và, khi biết được, `endedAt`, `goal`,
`asked { messageId, at, spoken }`, `project`, `fromBranch`, `copy { copyId, branch, path }`, `lastMessage { text, at }`,
`current` (lệnh gọi còn đang chạy), `plan { done, total, current? }` và
`changes { fileCount, added, removed, observedAt, final }`. Route thứ hai trả
`{ run, events, cursor, more, dropped, plan?, changes? }` và nhận `after` (`cursor` của lần đọc trước, lần đầu là 0) cùng
`limit` (mặc định 200, tối đa 500); `more` cho biết đọc tiếp ngay sẽ còn nữa. `events` là những gì thay đổi sau `after`,
theo thứ tự thay đổi: mục `kind: "message"` là lời của chính agent (`question: true` khi nó hỏi người dùng một điều không
ai trả lời được), mục `kind: "tool"` là các lệnh gọi của nó, với `tool`, `name`, `status` (`running`, `ok`, `failed`,
`declined` hoặc `unknown`) và, khi agent báo, `title`, `target`, `files`, `output` (phần cuối output của lệnh, hoặc lý do
lệnh gọi thất bại), `exitCode`, `durationMs` và `endedAt`. Một mục thay đổi sẽ được trả lại với cùng `id`; `position` là
vị trí của nó trong lượt. `plan` là danh sách bước của chính agent, `changes` là các tệp trong bản sao của lượt kèm số
dòng, cả hai đều trả đầy đủ mỗi lần. Node đọc `changes` từ bản sao, so với commit mà bản sao được tạo ra, nên một lượt làm
tiếp trên bản sao cũ sẽ gồm cả những gì đã có sẵn; lượt `review` không có. Mỗi lượt giữ 400 mục cuối và `dropped` đếm số
còn lại. Văn bản được che bí mật và giới hạn độ dài trước khi lưu, đường dẫn trong bản sao được ghi tương đối so với bản
sao, và không lưu nội dung tệp hay diff. Phần nào agent không báo thì không có: Claude Code chỉ báo output của lệnh khi
lệnh kết thúc và không báo mã thoát. Lượt Claude Code ở `restricted` không có công cụ chạy lệnh hay giữ danh sách bước nên
không báo cả hai, và một số model của nó không giữ danh sách ở mức quyền nào. Lượt không tồn tại trả
`404 RUN_NOT_FOUND`, query sai trả `400 INVALID_SCHEMA`. Lượt chạy và những gì nó báo bị xóa cùng hội thoại của chúng.

Ứng dụng vẽ hai route này cùng `GET /work` thành một thẻ cho mỗi agent trên sân khấu, và một màn xem riêng cho một lượt
chạy. Màn đó mở bằng `/agents`, bằng một câu nói trọn vẹn như “xem các agent”, và bằng app intent `agents.open`, mà
`control_app` của agent có thể yêu cầu. Nút Dừng ở đó là `POST /work/{taskId}/cancel`, mỗi lần một việc.

`GET /coding-agents/copies` liệt kê các bản sao làm việc mà những agent đó để lại trên máy của node, bản đổi gần nhất
trước: `{ copies, omitted }`, tối đa 200. Mỗi bản có `copyId`, `project`, `path`, `inUse`, `bytes` (ít nhất chừng đó khi
`bytesExact` là false) và một `digest`, cùng `goal`, `agent`, `branch`, `changedAt` và `onlyHere`
(`{ files, commits, ignored, ignoredWork }`, những gì dự án không có) khi biết được. `ignoredWork { count, names }` là các
tệp Git bỏ qua mà không công cụ nào tạo lại, kèm năm tên đầu tiên; `ignored` cho biết còn tệp khác, như kết quả build. Thiếu `onlyHere` nghĩa là không ai đọc được trong
đó có gì, và được coi là có việc bên trong. `POST /coding-agents/copies/{copyId}/open` mở nó trong trình quản lý tệp của
máy đó, hoặc trả `409 OPEN_UNAVAILABLE`. `POST /coding-agents/copies/{copyId}/remove { digest, discard }` xóa nó cùng những
gì bên trong và giữ lại nhánh của nó. Route này từ chối bằng `404 COPY_NOT_FOUND`, hoặc `409` với `COPY_IN_USE`,
`COPY_CHANGED` (không còn là bản sao đã được liệt kê với `digest` đó), `COPY_HOLDS_WORK` (có thứ chỉ nằm ở đó và `discard`
là false) hoặc `COPY_NOT_REMOVED`. Cả hai route `POST` là của người dùng.

Các route hộp thư có trong `/openapi.json` và có thể thay đổi: `GET /inbox`
(những gì đang chờ người dùng, các thông báo, các thông báo đang hoãn, các loại đang tắt báo và các phiên bản đã bỏ
qua), `GET /inbox/summary`,
`POST /inbox/read` và `/inbox/unread`, với từng thông báo là `POST /inbox/notices/:id/<action>` trong đó action là
`dismiss`, `restore`, `snooze`, `unsnooze`, `suppress`, `unsuppress`, `skip-version` hoặc `unskip-version`, và
`DELETE /inbox/suppressions/:id` cùng `DELETE /inbox/skipped-versions/:kind/:name/:version` (`package` hoặc `pi`, mỗi phần
được URL-encode) để rút lại một lần bỏ qua từ danh sách, kể cả khi thông báo của nó đã không còn.
`snooze` nhận `{ "until": "<ISO instant>" }`, nằm sau hiện tại và không xa quá 30 ngày (nếu không thì
`400 SNOOZE_OUT_OF_RANGE`); thông báo rời khỏi danh sách và số chưa đọc, rồi quay lại ở trạng thái chưa đọc khi đã qua
thời điểm đó; `unsnooze` đưa nó trở lại ngay, đã đọc hay chưa đọc như trước khi hoãn. `suppress` tắt báo loại của thông
báo cho principal này: các thông báo cùng loại về sau vẫn được liệt kê nhưng đến ở trạng thái đã đọc và không hiện thông
báo. Chỉ loại đủ hẹp mới tắt báo được, tức loại gắn với một việc tự động, một nguồn tín hiệu, một gói, một node, hoặc
việc nền của chính người dùng; loại khác sẽ tắt luôn cả lời nhắc và thông báo của mọi việc tự động khác, nên route từ
chối bằng `409 SUPPRESSION_TOO_BROAD` và `actions` của thông báo không bao giờ đưa ra thao tác này. `skip-version`
ngừng báo cập nhật cho principal này về phiên bản mà thông báo đã lưu nêu, và mọi bản cũ hơn, rồi bỏ thông báo; body
nào gửi kèm cũng bị bỏ qua, thông báo không nêu phiên bản thì trả `409 NOT_AN_UPDATE`, và `unskip-version` hoàn tác
việc đó. Mỗi route chỉ tác động lên thông báo của chính principal gọi nó.
`POST /effects/:effectId/reconcile` với `{ "outcome": "confirmed" | "failed", "source"?: "click" | "chat" | "voice" }`
ghi nhận điều người dùng thấy về một thao tác chưa rõ kết quả (một lệnh do task chạy, hoặc một biểu mẫu mà việc trên
trình duyệt đã gửi nhưng trang không bao giờ trả lời), tức câu trả lời mà thông báo chưa rõ kết quả đưa ra
thành hai nút: `404 RESOURCE_NOT_FOUND` với effect thuộc task của principal khác, của node khác, hoặc không tồn tại,
`409 EFFECT_NOT_UNKNOWN` khi nó không còn ở trạng thái chưa rõ; route này chỉ dành cho người dùng, như bên dưới.
`source` là nhãn do bên gọi gửi để cho biết câu trả lời được đưa ra ở đâu và được lưu đúng như vậy, không phải
nguồn gốc đã xác minh; ai trả lời là principal đã xác thực. `actions` của một thông báo (tối đa 12) cũng có thể đưa
ra thao tác trên chính thứ được nói tới, mỗi thao tác có route thật phía sau: `retry` là `POST /work/:id/retry` (chạy
lại một lần việc nền bị lỗi, bị dừng hoặc bị gián đoạn trong cùng hội thoại nếu còn lưu nội dung yêu cầu), `ask-again` là
`POST /conversations/:id/questions/:questionId/ask-again` (hỏi lại một câu hỏi đã hết hạn thành câu hỏi mới),
`update` là `POST /packages/install` thông thường với phiên bản mà thông báo nêu, và `review-update` mở Cài đặt.
`turn-on-parts` (trên thông báo có subject `{ kind: "package-parts", packageId, version }`) cài lại version đang cài để
bật các facet mà lần cài đã bỏ qua. Thao tác này chỉ dành cho người dùng như `update`, đi qua cùng chính sách thực thi,
và không dùng được với lý do `package-gone`, `already-on` hoặc `listing-changed`. Thông báo đó, và mục
`install-approval` mà nó tạo ra, mang `newParts`: `{ parts: [{ kind, id, lane }], lane, reach? }`.
Thông báo cập nhật gói còn mang `reachChange` khi gói đã được cài: phạm vi tiếp cận mà listing của phiên bản được nêu
có so với manifest đang cài, dạng `{ verdict: "wider" | "narrower" | "unchanged", profile?, gpu?, origins, secrets,
keyDestinations, browserTokens, connectionScopes, connectionEndpoints }`, mỗi tập là `{ added, removed, addedMore?,
removedMore? }` với tối đa 32 mục mỗi danh sách và phần còn lại được đếm, `keyDestinations` là từng cặp (key, origin) mà
một key được gửi tới, và `profile` gồm tên hai mức tài nguyên kèm từng giới hạn có đổi; hoặc `{ verdict: "unknown" }`
khi gói đang được cài ở phiên bản khác và không so sánh được hai bản (`packages/contracts/src/reach-change.ts`). Thông báo
còn mang `unreadFields` (`{ count, names }`) khi listing của phiên bản được nêu có những trường node này không đọc được
và đã bỏ đi, để thay đổi được hiển thị không bị coi là toàn bộ những gì listing nói. Yêu cầu duyệt lệnh hoặc tác vụ đang chờ
mang `leftOut` (`command`, `description` hoặc `changes`) khi mục đó không chứa đủ những gì quyết định bao trùm; khi ấy điện
thoại không cho duyệt. Web
client đọc `GET /inbox` theo từng mục, nên một mục không khớp hợp đồng bị bỏ ra và được đếm, thay vì làm hỏng cả hộp
thư. Thao
tác được liệt kê kèm `unavailable` (`conversation-gone`, `work-gone`, `package-gone`, `already-current`) nói rõ vì
sao lúc này không làm được. Hình dạng dữ liệu ở `packages/contracts/src/inbox.ts`; hành vi được mô tả trong
[system-architecture.vi.md](system-architecture.vi.md) ở phần hộp thư.

Các route theme có trong `/openapi.json` và có thể thay đổi. `GET /themes` trả
về `{ themes, problems, unchecked }`: Clark Default đứng đầu, rồi đến mọi theme mà facet `themes` của các gói đã cài
cung cấp, mỗi theme kèm `themeRef` (`package:<package id>#<theme id>`) và nơi cung cấp (package id, phiên bản, digest,
trust lane và source tier); `problems` nêu tên từng theme không qua được kiểm tra, còn `unchecked` nêu từng gói đã cài
mà node này không đọc được tệp. Theme có màu không qua được bài kiểm tra tương phản mà Clark Default phải qua
(`requiredPairs` trong `packages/design-tokens/src/contrast.ts`) cũng là một `problems`, kèm danh sách `contrast` gồm
các cặp màu không đạt, và không được liệt kê để chọn. Mỗi cặp là `{ scheme, foreground, background, ratio, minimum }`:
chế độ màu, tên hai token màu, tỉ lệ đo được làm tròn hai chữ số thập phân và tỉ lệ cần đạt. Theme đọc được nhưng làm
một trạng thái được bảo vệ khó phân biệt (nguy hiểm với cảnh báo hoặc thành công, một trạng thái với chữ thường, vòng
tiêu điểm với các đường viền khác, chữ bị vô hiệu với chữ bình thường, đường viền với thẻ hoặc nền trang, chữ, màu
trạng thái, màu nhấn hay vòng tiêu điểm trên bề mặt có hiệu ứng hoặc trên nền trang dưới lớp nền và ánh sáng theo con
trỏ, hay một Orb mặc định có ánh sáng chìm vào nền trang) cũng là một `problems` theo cùng cách, nhưng kèm danh sách
`protected`: mỗi mục là `{ scheme, check, first, second, value, minimum }`, trong đó `check` là một trong
`status-distinct`, `status-vs-text`, `focus-vs-border`, `disabled-distinct`, `edge-visible`, `surface-readable` hoặc
`orb-visible`, còn `value` là khoảng cách cảm nhận (OKLab ΔE × 100), hoặc tỉ lệ tương phản với `surface-readable`.
`first` là tên một token màu, hoặc `"orb"` với `orb-visible`, mục đo ánh sáng sáng nhất mà Orb của theme thêm vào so
với `canvas`. Các trường `message` là tiếng Anh, dành cho log; client diễn đạt lỗi cho người đọc từ `code`, `contrast`
và `protected`, và diễn đạt một `code` nó không biết bằng một câu chung. `GET /appearance` trả về thứ trang
cần vẽ: `selectedRef` (preference `experience.themeRef`, được chọn bằng `PUT /preferences/experience.themeRef`
`{ "value": "<themeRef>" }`), `appliedRef`, tài liệu `theme` đã kiểm tra (`null` với Clark Default), `provider` của
nó, và `fallback` `{ code, message, contrast?, protected? }` khi lựa chọn không vẽ được — `THEME_NOT_INSTALLED`,
`THEME_INVALID`, `THEME_LOW_CONTRAST` (mã duy nhất kèm `contrast`), `THEME_PROTECTED` (mã duy nhất kèm `protected`),
`THEME_UNAVAILABLE` hoặc `THEME_UNKNOWN` — khi đó Clark Default được vẽ và `selectedRef` vẫn được giữ, nên cài lại gói
là theme quay lại. Khi ghi `experience.themeRef`, tham chiếu được kiểm tra trước: tham chiếu mà node này không vẽ được
sẽ bị từ chối bằng `409` kèm đúng mã, lý do và `contrast` hoặc `protected` đó, và không có gì được lưu. Node
không đẩy thay đổi gói về client: client đọc lại `/appearance` sau khi chính nó thay đổi một gói và khi cửa sổ được
nhìn lại. Hình dạng dữ liệu ở `packages/contracts/src/themes.ts`.

`GET /appearance?themeRef=<tham chiếu đã encode>` phân giải chủ đề đã kiểm tra để preview chỉ đọc, không ghi
preference. Tham chiếu sai hình dạng trả `400`; chủ đề không có trả fallback thường. Diện mạo cá nhân thêm
`customization: { accent, density, font, codeFont }` khi có: accent là `null` hoặc `{ dark: "#RRGGBB", light: "#RRGGBB" }`, density
là `comfortable | compact`, font là `null` hoặc một profile phông chữ thân (`clark | system | serif | rounded | mono | inter | geist`,
áp dụng cho cả nội dung và tiêu đề), codeFont là `null` hoặc một profile phông mono (`clark | typewriter | jetbrains | geist-mono`);
`null` giữ phông của chủ đề. Ghi qua preference đã đăng ký `experience.accent`, `experience.density`, `experience.font`
và `experience.codeFont`.
Màu nhấn phải qua kiểm tra cả hai chế độ và trạng thái bảo vệ trước khi ghi (cả khi chọn chủ đề với màu nhấn đã lưu);
từ chối trả `409`, giữ nguyên dữ liệu. `customizationFallback` nói vì sao bản cập nhật đã cài làm màu nhấn cũ không
an toàn; màu của chủ đề được vẽ và preference cũ vẫn giữ. Compiler sở hữu các lựa chọn này, nên renderer iframe và
detached nhận cùng snapshot có giới hạn. `experience.recentThemes` chứa tối đa sáu tham chiếu khác nhau, cập nhật
nguyên tử cùng một lần ghi chủ đề đã đăng ký.

Widget nhận `AppearanceSnapshot` công khai đã phân giải thay vì phản hồi theme thô này. Bridge v2 có thể mang
`appearance` trong init kèm `appearance@1`, rồi gửi
`{ kind: "appearance.changed", nonce, revision, appearance }` có revision trùng khớp, được kiểm tra source/nonce.
SDK không phụ thuộc DOM cung cấp `appearance.current()` / `subscribe(handler)` với snapshot đóng băng sâu; không có
lệnh ghi state hay cấp capability đi kèm. Relay bootstrap/event của desktop tách cửa sổ mang cùng revision đã kiểm
tra và không mang thông tin xác thực. Định nghĩa widget có thể khai báo `appearanceMode: "adaptive" | "fixed"`
(thiếu nghĩa là thích ứng); directory có thể mang `widgetAppearance: [{ id, mode }]` như khai báo khám phá, không phải
nguồn cấp quyền, và mỗi dòng của card `marketplace-results` lặp lại chúng theo cùng schema đó. Xem [cách viết widget và tương thích bridge](widget-development.vi.md#diện-mạo-appearance1).

Tài liệu theme khai báo `appearanceApi.min` là 2 còn có thể chọn phần còn lại của diện mạo, luôn bằng tên hoặc số có
giới hạn và không bao giờ bằng CSS: `typography` (bộ phông và độ đậm tiêu đề), `border`, `shadow`, `motion` (tốc độ và
đường cong; giảm chuyển động vẫn là không chuyển động dù theme nói gì), `icons`, `radius.field`, `recipes` (một recipe
do host sở hữu cho mỗi nút, thẻ, ô nhập, hộp thoại, nhãn và ô soạn tin), `effects` (nền: lưới chấm, lưới kẻ, đường quét,
hạt hoặc giấy; lớp hoàn thiện bề mặt: kính, phát sáng nhẹ, giấy hoặc hạt; mỗi hiệu ứng có cường độ trong giới hạn) và
`orb` (một preset Orb mặc định kèm màu tùy chọn, chỉ dùng khi người dùng chưa tự chọn Orb). Trường, recipe hay hiệu ứng
lạ, hoặc giá trị ngoài giới hạn, đều bị từ chối. Các app intent về diện mạo là `appearance.set-theme` (`themeRef`),
`appearance.set-color-scheme` (`colorScheme`: `light`, `dark` hoặc `system`), `appearance.reset` (Clark Default, theo
hệ thống) và `appearance.open-theme-gallery`. `POST /app-intents` và `control_app` của agent đều nhận chúng; theme được
đối chiếu với các theme của node này và bị từ chối bằng một câu nói rõ khi không vẽ được. Không intent nào hỏi xác nhận.

`POST /inbox/notices/:id/actions/:action` là route duy nhất cho các thao tác của chính một thông báo, dù ai yêu cầu:
hộp thư, một câu gõ hoặc nói, agent chính và voice agent, `act_on_notice` của MCP và `clarkcant api`. Thao tác là
một trong `mark-read`, `mark-unread`, `dismiss`, `restore`, `snooze`, `unsnooze`, `suppress`, `unsuppress`, `retry`,
`update`, `skip-version`, `ask-again` hoặc `turn-on-parts` (`NOTICE_OPERATION_IDS`), so khớp đúng như được gửi: đoạn đường dẫn này không
bao giờ được giải mã phần trăm, nên một tên đã mã hoá như `%75pdate` nhận `400 UNKNOWN_ACTION`, không thành `update`.
Body là `{}`, hoặc mang `until` (một ISO instant, chỉ cho `snooze` và bắt buộc ở đó) và `source` (`click`, `chat`
hoặc `voice`: người dùng đã yêu cầu bằng cách nào, được ghi lại cùng thao tác; đây là nhãn, không phải nguồn gốc đã
xác minh). Trừ `mark-read` và `mark-unread`, node đối chiếu thao tác với `actions` của thông báo ngay lúc đó và từ chối
mọi thứ khác mà không đổi gì: `400 UNKNOWN_ACTION` với tên không phải thao tác của thông báo, `403 PERSON_ONLY` với
`reconcile-confirmed` và `reconcile-failed` (câu trả lời của người dùng, có route riêng bên dưới), `409 SURFACE_ACTION`
với `open`, `ask-clark`, `add-to-context`, `review-update` và `copy-details` (chúng đổi thứ đang hiện hoặc đang giữ trên
màn hình của người dùng, nên chỉ màn hình đó làm được), `404 RESOURCE_NOT_FOUND` với thông báo đã mất, đã bị bỏ hoặc thuộc principal khác,
`409 ACTION_NOT_OFFERED` khi thông báo lúc này không đưa ra thao tác đó, và `409 ACTION_UNAVAILABLE` kèm mã `reason`
(`conversation-gone`, `work-gone`, `package-gone`, `already-current`) khi thao tác được liệt kê nhưng lúc này không làm
được; client diễn đạt lý do đó cho người đọc, còn `message` tiếng Anh là để ghi log. `restore` là hoàn tác của
`dismiss`: nó đưa trở lại một thông báo bị bỏ trong năm phút vừa qua (`NOTICE_DISMISS_UNDO_WINDOW_MS`), trả `done` với
thông báo chưa bị bỏ, và `409 UNDO_EXPIRED` khi đã quá thời hạn đó. **`update` và `turn-on-parts` chỉ dành cho người dùng**: chúng cài mã và
cấp những gì gói yêu cầu, nên relay WebSocket, `clarkcant api` và MCP từ chối route này với `403 PERSON_ONLY`
(`isPersonOnlyRoute`), `act_on_notice` của MCP không đưa ra nó, và node từ chối bằng cùng mã đó khi `act_on_notice` của
một agent nêu tên nó. Trang của chính người dùng đi tới nó từ nút Cập nhật của thông báo, hoặc từ một yêu cầu bằng giọng
nói mà người dùng đã xác nhận. Một `update` thứ hai cho cùng thông báo trong lúc bản trước đang cài nhận
`409 ACTION_IN_PROGRESS`. `update` trả nguyên các lời từ chối của route cài đặt, và `202` với
`{ "outcome": "approval-required", "approvalId", "version" }` khi chế độ thực thi của người dùng yêu cầu hỏi trước khi
cài; khi đó không có gì được cài, và yêu cầu lần nữa trong lúc approval đó còn chờ nhận lại đúng `approvalId` đó.
Approval đó chờ trong hộp thư dưới dạng một mục `install-approval`, nơi người dùng quyết định nó (xem bên dưới). Còn
lại là `200` với `{ noticeId, action, outcome: "done" }` cùng
những gì thao tác tạo ra (`snoozedUntil`, `workId` kèm `state` và `position`, `version` kèm `pendingCapabilities` và
`deniedCapabilities` cho một bản cập nhật đã cài, `questionId`); `retry` và `ask-again` gỡ thông báo cũ, nên yêu cầu
lần thứ hai nhận `404`. Mọi thao tác, bị từ chối hay không, đều được ghi thành một sự kiện `inbox.notice-action` kèm
bề mặt đã yêu cầu nó và kết quả. Các route theo từng thao tác ở trên vẫn trả lời như trước.

Các tệp mà widget giữ theo tham chiếu (`artifacts@1`, [widget-development.vi.md §10.1](widget-development.vi.md#101-tệp-theo-tham-chiếu-artifacts1))
nằm trong `/openapi.json`. Mọi câu trả lời mang một `ArtifactRef` (`{ v, artifactId, kind, mimeType, sizeBytes, name,
digest? }`), các byte, hoặc một lời từ chối có mã nêu rõ điều gì sai (`packages/contracts/src/artifacts.ts`). Không
câu trả lời nào mang đường dẫn.

| Method | Path | Body / câu trả lời |
|---|---|---|
| GET | `/artifacts/{artifactId}` | – artifact, kèm `artifactRef` của nó nếu là tệp một widget đang giữ; của principal khác thì `404 ARTIFACT_NOT_FOUND` |
| GET | `/artifacts/{artifactId}/content` | – các byte của một artifact đã cố định, cho nút Mở của host; `409 ARTIFACT_NOT_FINALIZED` khi nó còn đang được ghi |
| POST | `/artifacts/{artifactId}/export` | `{ suggestedName? }` — Lưu thành…: các byte dưới dạng tải xuống, theo một tên tệp chứ không bao giờ là đường dẫn. **Chỉ người dùng** |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts` | `{ mimeType, name? }` — một artifact `working` mà instance này được ghi; `201 { artifactRef }` |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/pick` | `{ name, mimeType, contentBase64, accept? }` — một tệp người dùng chọn qua giao diện của host, cấp cho instance này. **Chỉ người dùng** |
| GET | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}` | – ref, nếu grant của instance này vẫn còn hiệu lực |
| GET | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/content?offset=&length=` | – `{ artifactRef, offset, eof, contentBase64 }`, tối đa 262.144 byte |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/chunks` | `{ offset, contentBase64 }` — tối đa 262.144 byte, bắt đầu đúng chỗ artifact đang kết thúc |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/finalize` | – cố định các byte sau khi đối chiếu chúng với kiểu đã khai báo |
| POST | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}/attach` | `{ name? }` – `201 { artifactRef, attachmentRef }` qua luồng đính kèm; người dùng gửi nó cùng tin nhắn kế tiếp. `name` là tên tệp widget đề xuất, được node làm sạch, giống như node làm sạch tên riêng của artifact khi không có `name` (`name` không phải chuỗi sẽ nhận `400 INVALID_SCHEMA`). Lần đính kèm đầu tiên quyết định tên: đính kèm lại cùng artifact đó sẽ trả về đúng tệp đính kèm ấy, dù đề xuất `name` nào |
| DELETE | `/conversations/{id}/widgets/{instanceId}/artifacts/{artifactId}` | – bỏ một tệp instance này đã tạo, cùng byte của nó trừ khi một tệp đính kèm hoặc bản ghi khác vẫn trỏ tới; tệp của instance khác là `403 ARTIFACT_NOT_CREATOR` |
| GET | `/conversations/{id}/widgets/{instanceId}/draft` | – `{ version, draft?, baseRevision?, savedAt? }`: những gì đã gõ vào ghi chú hoặc form mà chưa lưu. **Chỉ người dùng** |
| PUT | `/conversations/{id}/widgets/{instanceId}/draft` | `{ expectedVersion, draft, baseRevision? }`, `draft: null` để bỏ; `200 { version }`, hoặc `409 DRAFT_CHANGED` kèm bản đang giữ. Chỉ `canvas.note@1` và `canvas.form@1` (`400 DRAFT_UNSUPPORTED`). Bản nháp của form có thể ghi `awaitingApproval`, là lần phê duyệt mà các giá trị đã gửi đang chờ; khi việc đó đã chạy, lần đọc kế tiếp sẽ bỏ bản nháp. **Chỉ người dùng** |
| PUT | `/conversations/{id}/pins/{pinId}/refresh-policy` | `{ refreshPolicy: "on-open" \| "bounded-interval" }` — quyền thường trực người dùng cấp để một view đã ghim được cập nhật, và thu lại quyền đó. **Chỉ người dùng** |
| PUT | `/conversations/{id}/pins/{pinId}/display-mode` | `{ displayMode: "compact" \| "expanded" }` — mở một view đã ghim, hoặc đưa nó về kệ ghim. Pin và quyền cập nhật vẫn giữ nguyên; node nhớ pin được mở từ kệ và đánh dấu `fromShelf` trong timeline |
| POST | `/conversations/{id}/pins/{pinId}/refresh` | – `{ allowed, nextInMs? }`: view đã ghim có được tự đọc lại lúc này không, tối đa 15 phút một lần cho mỗi pin; không có quyền thì `{ allowed: false }`. **Chỉ người dùng** |

**Trên bề mặt máy, năm route ghi đi qua chính sách thực thi.** Tạo, ghi chunk, chốt, đính kèm và bỏ tệp là việc của
widget. App của chính người dùng vẫn gọi chúng như trước. Khi MCP, relay WebSocket hoặc `clarkcant api` mang một lời gọi
như vậy, một AI client hoặc một máy từ xa sẽ ghi với tư cách widget, nên node quyết định từng lần ghi theo chính sách thực
thi của người dùng (`packages/contracts/src/machine-surfaces.ts`,
`apps/runtime/src/application/machine-artifact-writes.ts`). Mỗi lần ghi là một hiệu ứng `local-write`, trừ việc bỏ một
tệp không phải tệp đang ghi dở do chính bên yêu cầu đó bắt đầu (cùng kết nối relay, hoặc cùng bề mặt với MCP và `clarkcant api`): việc này có thể xoá bản duy nhất của người dùng, nên nó là
`destructive`, và được hỏi ở chế độ Guarded, và vì không ai trong hội thoại yêu cầu nó, cả ở chế độ Autonomous. Khi người dùng đã chọn được hỏi về các lượt từ bề mặt máy (`machineTurns: "ask"`), mỗi lần ghi được quyết định như một lượt do bề mặt đó yêu cầu: khi đó một lần bỏ tệp `destructive` vẫn được hỏi kể cả khi có quy tắc cho chạy hiệu ứng destructive, và thẻ nói rõ ai đã yêu cầu.

- **Chính sách cho chạy** (Autonomous, hoặc Guarded khi không có quy tắc nào hỏi): lần ghi chạy và trả lời như trên.
- **Chính sách hỏi** (Hỏi mỗi lần, một quy tắc yêu cầu hỏi, hoặc một lần bỏ tệp `destructive`): không có gì được ghi.
  Một thẻ phê duyệt do host sở hữu được thêm vào hội thoại của widget, viết bằng ngôn ngữ của người dùng, và bên gọi nhận
  `202 { outcome: "approval-required", approvalRequired: { approvalId }, operation, message }`. Chỉ người dùng quyết
  định thẻ đó, trên route quyết định chỉ dành cho người dùng; relay và `clarkcant api` từ chối route này với
  `403 PERSON_ONLY`, còn MCP không có công cụ nào cho nó. Mỗi thẻ là cho một tệp, không bao giờ cho từng chunk, và không
  bao giờ chứa byte. Duyệt một lệnh tạo sẽ tạo tệp và cấp một quyền ghi trên tệp đó: các chunk và lệnh chốt của nó chạy
  mà không cần thẻ khác trong 15 phút. Một chunk hoặc lệnh chốt cho một tệp đang ghi dở đã có sẽ hỏi cùng quyền ghi đó,
  và được gửi lại khi người dùng duyệt. Quyền này kết thúc khi tệp được chốt, bị bỏ hoặc hết hạn. Ai giữ quyền này tuỳ
  vào những gì node phân biệt được: qua relay WebSocket, chỉ đúng kết nối đã yêu cầu (node cấp cho mỗi socket một mã
  riêng); lời gọi MCP và các lần chạy `clarkcant api` không mang danh tính riêng của từng client, nên ở đó là mọi client
  của bề mặt đó, không chỉ client đã yêu cầu. Thẻ và biên nhận của nó nói rõ điều này, trước và sau khi người dùng quyết
  định. Đính kèm và bỏ tệp được hỏi từng lần một. Một biên
  nhận (`widget_artifact_write`, có `args.approvalId` và `args.artifactId`, hoặc `args.code` khi thất bại) trả lời mọi
  thẻ đã được quyết định, kể cả thẻ không còn chạy được vì widget đã rời hội thoại, chính sách đã đổi, tệp đã thay đổi
  hoặc thẻ đã bị sửa. Hỏi lại đúng việc đó sẽ nhận lại thẻ đang chờ; quá 8 thẻ đang chờ từ một bề mặt trong một hội
  thoại, câu trả lời là `429 APPROVALS_PENDING`. Số đếm này được giữ trong bộ nhớ, nên khởi động lại sẽ đặt lại nó;
  các thẻ đã có trong hội thoại vẫn chờ người dùng.
- **Chính sách từ chối** (một quy tắc từ chối loại hiệu ứng đó, hoặc lệnh cấm trên toàn node): `403 POLICY_REFUSED`,
  không có gì được ghi.

Một kiểu nội dung không phải media type, hoặc một mã artifact không do node cấp, bị từ chối trước khi có thẻ nào được
hiển thị, cũng như mọi thứ mà broker vốn sẽ từ chối. Mọi lần ghi do bề mặt máy mang tới đều được ghi vào nhật ký kiểm
toán (loại `widget-artifact`) cùng bề mặt (`mcp`, `relay` hoặc `cli-api`), instance widget, mã artifact, thao tác và
quyết định. Lần ghi mà chính sách cho chạy cũng có một bản ghi hoạt động sau khi broker chấp nhận nó. Cả nhật ký kiểm
toán lẫn hội thoại đều không bao giờ chứa byte của tệp. Bề mặt được đọc từ header `x-clarkcant-surface` mà các bề mặt
của chính node đặt (`clarkcant api` gửi `cli-api`); một trường trong body không bao giờ đặt được nó, và một frame
WebSocket cũng không. Một yêu cầu qua HTTP thuần không có header đó là chính token của người dùng hành động trực tiếp,
như app của người dùng, và không đi qua kiểm tra chính sách; bất kỳ bên gọi HTTP nào cũng có thể thêm header này, nên nó
chỉ có thể khiến một lần ghi phải đi qua chính sách, không bao giờ giúp lần ghi bỏ qua chính sách. Các route đọc vẫn dùng
được trên mọi bề mặt. Save As và bộ chọn tệp vẫn chỉ dành cho người dùng.

Các job của package mà widget theo dõi (`jobs@1`, [widget-development.vi.md §10.2](widget-development.vi.md#102-job-chạy-lâu-jobs1))
có trong `/openapi.json`. Một lần bấm vào binding có capability chạy dưới dạng job trả về một JobRef (`job_…`) thay vì
chờ service; các route này đọc và dừng job đó. JobRef là con trỏ, không phải quyền: node chỉ trả lời khi chính một
invoke binding của instance này đã khởi động job, trong hội thoại này, cho cùng principal, package generation và
capability. Mọi trường hợp khác, kể cả một ref không tồn tại, đều là `404 JOB_NOT_FOUND`
(`packages/contracts/src/jobs.ts`).

| Method | Path | Body / câu trả lời |
|---|---|---|
| GET | `/conversations/{id}/widgets/{instanceId}/jobs` | – `{ jobs: [...] }`, mới nhất trước và tối đa 20: các job mà chính các invoke binding của widget này đã khởi chạy, để widget được mount lại tìm thấy job đang chạy. Mỗi mục có cùng các trường như `job` của route một job và qua cùng phép kiểm tra chủ sở hữu; instance không thuộc cuộc trò chuyện là `404 INSTANCE_UNKNOWN`. Trong frame, đây là `jobs.list()`, được mở như một extension riêng của bridge, `jobs.list@1`, bên cạnh `jobs@1` |
| GET | `/conversations/{id}/widgets/{instanceId}/jobs/{jobId}` | – `{ job: { jobId, status, progress?, resultRefs, output?, error?, createdAt, startedAt?, endedAt? } }`; tệp là `ArtifactRef`, không bao giờ là đường dẫn |
| POST | `/conversations/{id}/widgets/{instanceId}/jobs/{jobId}` | – huỷ request tới service, `202 { accepted, jobId }`; job đã kết thúc là `409 JOB_NOT_RUNNING` và vẫn đọc được |

Node không có job host trả lời `503 JOB_UNAVAILABLE`. `POST /stop` cũng huỷ các job package đang chạy và đếm chúng
trong `stopped.jobs`.

Route liệt kê không bị giới hạn trong các bề mặt của riêng người dùng, theo thiết kế, giống các route một job bên cạnh
nó (`packages/contracts/src/machine-surfaces.ts` không nêu route nào trong số đó). Một client máy, như client MCP hoặc
relay, có thể liệt kê các job của một instance, output và các `ArtifactRef` của chúng mà không cần biết trước JobRef.
Nó không biết thêm gì mà nó không đọc được từng job một, và không đọc được byte của tệp qua các route này.

Token trình duyệt mà frame yêu cầu (`tokens@1`, [widget-development.vi.md §14.3](widget-development.vi.md#143-token-trình-duyệt-tokens1))
có trong `/openapi.json`. Chrome của host yêu cầu token thay cho frame mà nó đã mount, kèm session id ngẫu nhiên nó cấp
cho lần mount đó. Token chỉ được cấp cho nhà cung cấp và scope mà package của widget đã khai báo trong `browserTokens`
của facet UI, và chỉ khi node có adapter cấp được token có phạm vi cho các scope và thời hạn đó (30–3600 giây, 900 giây
khi request không nêu thời hạn). Request bị từ chối chứ không bao giờ bị thu hẹp. Node chỉ giữ token id của nhà cung
cấp và ghi audit nhà cung cấp cùng kết quả với loại `browser-token`, không bao giờ ghi giá trị
(`packages/contracts/src/browser-token.ts`).

| Method | Path | Body / câu trả lời |
|---|---|---|
| POST | `/conversations/{id}/widgets/{instanceId}/browser-tokens` | `{ session, request: { provider, scopes, ttlSeconds? } }` — `{ token: { provider, token, scopes, expiresAt } }`. Chỉ người dùng gọi được |
| DELETE | `/conversations/{id}/widgets/{instanceId}/browser-tokens/{session}` | – `{ ended: true, revoked }`; token của phiên được thu hồi nếu nhà cung cấp hỗ trợ, và request sau đó cho phiên này là `409 TOKEN_SESSION_ENDED` |

Các lời từ chối: `403 TOKEN_PROVIDER_NOT_DECLARED` hoặc `TOKEN_SCOPE_NOT_DECLARED`, `409 TOKEN_PACKAGE_NOT_ACTIVE`
hoặc `TOKEN_SESSION_ENDED`, `422 TOKEN_PROVIDER_UNSCOPED`, `TOKEN_SCOPE_NOT_SUPPORTED` hoặc `TOKEN_TTL_TOO_LONG`,
`502 TOKEN_ISSUE_FAILED`, và `503 TOKEN_PROVIDER_UNAVAILABLE` trên node không có adapter cho nhà cung cấp đó. ClarkCant
chưa kèm adapter cho nhà cung cấp nào. Node khởi động với `CC_BROWSER_TOKEN_FIXTURE=1` đăng ký các nhà cung cấp fixture
chạy trong tiến trình cho bộ test trình duyệt và trả lời `GET /browser-token-fixture/issued`; không có biến này, route
đó trả `404`. Node khởi động với `CC_UPDATE_CHECK_FIXTURE=1` trả lời `POST /update-check-fixture/run` bằng cách chạy
kiểm tra cập nhật gói một lần (`{ packageUpdates }`), để bộ test trình duyệt được đề nghị cập nhật sau khi cài; không có
biến này, route đó trả `404`.

Phía bridge (`tokens@1`) chỉ được đề nghị trong `init.extensions` cho frame có package đã khai báo token trình duyệt.
`token.request` được trả lời bằng `token-result`; SDK và phiên frame của host từ chối `state.update`,
`semantic.publish` hoặc `actions.invoke` có chứa token đã cấp với `TOKEN_NOT_ALLOWED`.


Mọi route của instance đều được kiểm tra lại theo grant của instance đó. Ref là con trỏ, không phải quyền, nên một
grant đã hết hạn (`403 ARTIFACT_GRANT_EXPIRED`) hoặc bị thu hồi (`403 ARTIFACT_GRANT_REVOKED`) sẽ chặn ngay lời gọi
kế tiếp. Kích thước, kiểu và hạn mức theo quy tắc đính kèm (`413 ARTIFACT_TOO_LARGE`, `415 ARTIFACT_TYPE_MISMATCH`,
`409 ARTIFACT_QUOTA_EXCEEDED`), và một instance giữ tối đa 128 MiB trong hạn mức đó
(`409 ARTIFACT_INSTANCE_QUOTA_EXCEEDED`), tính các tệp nó đã tạo và các tệp đính kèm nó làm từ chúng nhưng không tính
các tệp người dùng đã chọn cho nó. Đính kèm một tệp đã được đính kèm sẽ trả về đúng tệp đính kèm đó.
Tên tệp trong `Content-Disposition` được gửi theo RFC 6266: một `filename` ASCII và tên thật dưới dạng UTF-8 mã hoá
phần trăm trong `filename*`. Ký tự điều khiển bidi bị bỏ khỏi cả hai, dấu phần trăm thành `_` trong tên ASCII, và
một tên dài hơn 120 ký tự được rút ngắn ở phần trước phần mở rộng, phần mở rộng luôn được giữ.

**Listing đến từ đâu.** Directory mà một node tìm và cài từ đó được ghép từ các nguồn: file index mà
`CC_DIRECTORY_INDEX` trỏ tới, từng feed trong `CC_DIRECTORY_MARKETPLACES`, các package đi kèm ứng dụng (bật trừ khi
`CC_BUILTIN_PACKAGES=off`), và ClarkCant Marketplace chính thức (bật trừ khi `CC_OFFICIAL_MARKETPLACE=off`); thứ tự ưu tiên, cách làm mới và định dạng feed nằm ở
[metadata directory](widget-development.vi.md#18-directory-metadata). Card `marketplace-results` mang
`origin: { kind, label }` trên mỗi dòng khi card chứa nhiều nguồn (`kind` là `local-file`, `custom-marketplace`,
`bundled` hoặc `official-marketplace`), và `sources: [{ kind, label, state, fetchedAt?, reason? }]` cho mỗi nguồn chưa trả lời đầy
đủ (`state` là `stale`, `not-fetched`, `unreachable`, `unsupported` hoặc `unreadable`). Mỗi dòng còn mang `sourceId`
(`local`, `bundled`, `official` hoặc `custom-<hash>`), được nút Cài gửi lại. Hash của feed tự cấu hình không tính phần query của
địa chỉ, nên đổi token vẫn giữ nguyên id. `search_directory` nhận thêm `packageId` tuỳ chọn và
khi đó liệt kê mọi version của gói đó kèm thông tin chi tiết. `POST /packages/install` làm mới một nguồn từ xa một lần
khi listing không có trong bản sao của node, trả `404 NOT_IN_DIRECTORY` có nêu tên nguồn nào chưa trả lời, và
`409 DIRECTORY_UNREADABLE` khi không đọc được nguồn nào hoặc file index bị hỏng. Route nhận thêm `sourceId` tuỳ chọn:
nguồn mà người dùng đã chọn khi bấm Cài trên một dòng. Không có nó, route trả `409 DIRECTORY_SOURCE_UNREAD` khi một
nguồn đứng trước không đọc được, và `409 DIRECTORY_SOURCE_CHANGED` khi gói đang được cài từ một nguồn khác. Có nó,
route trả `409 DIRECTORY_SOURCE_CHANGED` khi giờ đây một nguồn khác sở hữu listing đó. Node ghi nguồn lên generation
đã cài (`directorySource`), và thông báo cập nhật chỉ đến từ chính nguồn đó; generation được cài trước khi nguồn được
ghi lại được coi là cài từ file index. Các bản build của [phiên phát triển widget](#phiên-phát-triển-widget) trên node được
liệt kê trước mọi nguồn khác dưới nguồn riêng của chúng, `widget-dev` (kind `widget-dev`), và chỉ trên node này, không
bao giờ xuất hiện trong kết quả tìm kiếm: một lần cài có `sourceId` chỉ tới nguồn khác sẽ trả
`409 DIRECTORY_SOURCE_CHANGED` thay vì lấy bản build của phiên có cùng id và version. Một yêu cầu chấp thuận cài đặt giữ nguồn sở hữu listing lúc người dùng được hỏi,
và `POST /packages/approvals/{id}/decision` với `granted` trả `409 DIRECTORY_SOURCE_CHANGED` khi lúc đó một nguồn khác
đã sở hữu listing. Một listing từ marketplace được cài qua đúng những bước kiểm tra như listing từ file.

Quyết định đó còn có thể nêu `candidateId`, một trong các phương án mà câu hỏi đưa ra, và `scope` (`once` là mặc định, `task` hoặc `standing`). `GET /packages/consents` liệt kê các lần đồng ý `task` và `standing` còn hiệu lực, và `POST /packages/consents/{consentId}/revoke` thu hồi một lần ([khoảng trống khả năng](adaptive-substrate.vi.md)).

**Kết quả theo gói, và những gì đã cài.** Một lần tìm không có `packageId` khớp theo gói chứ không theo phiên bản: tối
đa 10 gói, mỗi gói kèm các phiên bản được liệt kê, mới nhất trước, trong phạm vi 50 dòng. Card hiển thị một dòng cho mỗi
gói và nguồn, gập các phiên bản khác bên dưới, và đọc `GET /packages` để nói node đã có gì: khi card được vẽ, sau khi
client này đổi một gói, và khi người dùng quay lại cửa sổ, vì node không đẩy thay đổi về gói. Route đó cho mỗi gói đã cài
`listing: { displayName?, listingId, sourceId, update? }` — tên của gói, id mà một thư mục liệt kê nó, nguồn của nó và
một phiên bản mới hơn từ chính nguồn đó mà chạy được trên máy này — và cho mỗi gói có thể khôi phục một `displayName`
khi còn thư mục liệt kê nó.

**Thêm một widget đã cài.** `GET /packages/widgets` nêu tên mỗi gói (`installedAs`, `displayName`, `sourceKind`) và
đánh dấu widget chạy trong khung mà node đang chạy từ gói đó bằng `placement`: `direct`, hoặc `ask-clark` khi widget cần
một giá trị hay một nút gọi service mà chỉ Clark điền được. `POST /packages/widgets/place`
`{ "conversationId", "widgetId", "packageId", "requestId" }` là nút **Thêm vào cuộc trò chuyện** của thư viện: cùng cách
đặt như `place_widget` của Clark, được ghi thành một tin nhắn của chính node. Route trả `201 { conversationId,
messageId, instanceId }`, và `200` với cùng câu trả lời khi request được lặp lại; `404 CONVERSATION_NOT_FOUND`;
`409 WIDGET_CHANGED` khi gói đó không đang chạy widget, `409 WIDGET_NEEDS_INPUT` hoặc `409 WIDGET_NOT_PLACED`. Route này
chỉ dành cho người dùng.

**Cài một gói chỉ dành cho người dùng.** `POST /packages/install` `{ "packageId", "version" }` là route mà nút Cài
của chính ứng dụng và thao tác `update` của một thông báo gọi; không tool nào của agent cài gói từ thư mục (tool quản lý
gói chỉ liệt kê, gỡ, khôi phục và quay lại bản trước), và relay WebSocket, `clarkcant api` cùng MCP từ chối route này với
`403 PERSON_ONLY`. Tool duy nhất của agent đi tới đường cài là `develop_widget`
([phiên phát triển widget](#phiên-phát-triển-widget)). Tool này chỉ chạy trong một lượt do chính người dùng gửi. Nó
theo dõi không gian widget riêng của Clark và những thư mục chính người dùng đã chọn
([thư mục nào](#phiên-phát-triển-widget)), và chính sách quyết định các lần cài của nó như đề xuất của chính Clark.

**Mỗi widget id một chủ, mỗi gói một nguồn.** Một widget id chỉ thuộc về một package đã cài trên một node. Cài, khôi phục
và quay lại bản trước trả `409 WIDGET_ID_TAKEN`, nêu cả hai package, khi chúng sắp nhận mới một id mà package đã cài khác
đang giữ; gỡ package đó thì id được trả lại. Các package cài trước khi có luật này có thể trùng id: mỗi package vẫn cập
nhật được, và package cài trước sở hữu id, nên gỡ package đó thì các widget đó chuyển offline, còn gỡ package kia thì
chúng vẫn chạy. Widget mà node cũng có sẵn thì vẫn là của node: instance do node tạo được node tự vẽ, không vẽ trong
frame của package, và vẫn còn khi gỡ một package khai báo id đó. Cài đè lên một package đã cài chỉ được chấp nhận từ đúng
tên npm hoặc kho git mà tệp của nó được lấy về (nếu không, trả `409 PACKAGE_SOURCE_CHANGED`, trên cả đường cài trực tiếp
lẫn đường chấp thuận, và kiểm tra lại lúc kích hoạt generation), và cả lần kiểm tra cập nhật lẫn danh sách đã cài chỉ đề
xuất từ nguồn đó. Một thư mục trên máy này có thể thay, hoặc được thay bằng, bất kỳ nguồn nào. Những gì package để lại
cũng thuộc về nguồn của nó: widget bị lần gỡ chuyển offline và state của chúng chỉ trở lại với lần cài sau, **Roll
back** chỉ tới được bản trước, service chỉ nhận lại thư mục dữ liệu riêng của nó, key lưu cho package chỉ được gửi cho
nguồn đó và kết nối tài khoản chỉ được nguồn đó dùng ([widget development](widget-development.vi.md)), theo đúng luật
này. Một lần cài từ thư mục ở giữa không đổi chủ của những thứ đó, nên nguồn cài sau nó không nhận được gì của nguồn
khác. Generation ghi lại nguồn (`fetchedFrom`); với lần cài cũ hơn, nguồn
được đọc từ plan đã chấp thuận, và lần cài không xác định được nguồn thì không nhận npm hay git nào cho tới khi gỡ. Một
lần cài git cũ từ địa chỉ có chứa mật khẩu hoặc token được khớp theo đúng địa chỉ đó; nếu thông tin đăng nhập đã đổi
trước lần cài package đầu tiên trên phiên bản này, node không thể biết đó vẫn là kho ấy và coi là nguồn khác.

Với một gói được liệt kê bằng đường dẫn trên máy này, node sao chép các tệp của nó vào bộ nhớ đệm gói
(`<dataDir>/package-cache/local/<sha256>`) và tính digest của bản sao (`digestOfDirectory`, cùng digest mà một lần
fetch git hay npm tính), nên request không cần client gửi digest nào. Bản sao được dựng trong một thư mục tạm, tính
digest từ chính những byte đã ghi ở đó, rồi mới được đổi tên thành tên theo nội dung của nó; cài lại đúng những byte đó
thì dùng lại bản sao đã có. Việc sao chép không làm node bị đứng trong lúc chạy. Card `marketplace-results` mang digest
của các tệp trong `contentDigest` của mỗi listing cục bộ, tính lúc node liệt kê chúng, và nút Cài gửi lại nó dưới dạng
`{ "contentDigest" }`. Nếu bản sao khác với nó (các tệp đã đổi kể từ lúc danh sách được tạo, kể cả trong lúc lần cài
đang sao chép chúng), lần cài bị từ chối với `409 DIGEST_MISMATCH` kèm lý do nói rõ điều đó và bảo người dùng tìm lại;
không có gì được cài, được hỏi hay được lưu vào bộ nhớ đệm, và card đánh dấu dòng đó là đã đổi thay vì mời bấm lại đúng
lần cài vừa bị từ chối. Một request không có `contentDigest` (card có từ trước khi có trường này, hoặc thao tác `update`
của một thông báo) cài các tệp như chúng đang có lúc request tới: node liệt kê lại đường dẫn sau khi sao chép, và nếu
có tệp hay thư mục nào đổi kích thước, thời điểm sửa đổi hay định danh trong lúc đang được sao chép, lần cài bị từ chối
với `409 DIGEST_MISMATCH` kèm lý do nói rõ điều đó, nên một bản sao không bao giờ là hỗn hợp của hai phiên bản. Gói đã
cài chạy từ bản sao, không phải từ đường dẫn: các tệp, frame, widget, theme và service của nó được đọc từ snapshot mà
generation của nó ghi lại (`snapshotDigest` trên generation và trong `GET /packages`), nên những chỉnh sửa sau này ở
đường dẫn không bao giờ được chạy cho tới khi gói được cài lại; lần cài lại sao chép và kiểm tra các tệp từ đầu rồi kích
hoạt một generation mới. Nếu ngược lại listing thay đổi dưới một gói đã cài (cùng phiên bản được liệt kê lại với một
`digest` khác, hoặc một phiên bản khác được liệt kê), cả bản sao lẫn đường dẫn đều không được phục vụ cho listing đó:
`GET /packages/:id/:version/files/…`, route frame và lần đọc widget của cuộc hội thoại trả về `409 NOT_INSTALLED` cho
tới khi gói được cài lại, và các widget của nó vẫn giữ trạng thái. Một đường dẫn không sao chép được các tệp bị từ chối
với `400 LOCAL_SOURCE_UNREADABLE`: không đọc được, chứa symbolic link, junction hay hard link (thứ mà bản sao từ chối
thay vì đi theo; trên mọi nền tảng, một tệp bị thay bằng link hay một tệp khác sau khi đã được liệt kê cũng bị từ chối),
hoặc quá lớn để xác minh (hơn 5.000 tệp, 5.000 thư mục, thư mục lồng sâu 64 cấp hay 64 MiB, giới hạn giữ cho các digest
của một lần tìm kiếm rẻ; khi đó card không mang `contentDigest` cho nó, và lời từ chối nêu giới hạn đã vượt). Những gì
không bản đóng gói nào của thư mục đem theo thì bị bỏ khỏi bản sao, digest và các giới hạn đó, dù viết hoa hay viết
thường: thư mục `node_modules` ở bất kỳ đâu, `.git` ở gốc, và những tệp `clark widget publish` ghi trong `dist/`. Gói có
manifest khai báo một facet chạy mã trên node này (isolation `service` hoặc `trusted-native`) thì giữ `node_modules`, vì mã
đó nạp những gì tác giả đóng kèm; `node_modules/.bin`, nơi npm đặt các link, vẫn bị bỏ. Một bản sao mà node không ghi được vào bộ nhớ đệm của chính nó (đĩa đầy, thư mục bộ nhớ đệm không có
quyền ghi, một lần đổi tên mà Windows liên tục từ chối) bị từ chối với `503 PACKAGE_CACHE_UNAVAILABLE` kèm lý do nói rằng
các tệp không bị thay đổi và hãy thử lại. Các kiểm tra này chạy trước khi chính sách thực thi quyết định, nên một người
có chế độ sẽ từ chối lần cài vẫn nhận `409`, `400` hay `503` thay vì `403 POLICY_REFUSED`; bản sao mà một lần cài bị từ
chối hay đang chờ hỏi đã tạo vẫn nằm trong bộ nhớ đệm và được dùng lại. Bản ghi `effect.executed` của một lần cài cục bộ
nêu bản sao mà nó chạy (`files sha256:…` trong phần mô tả). Plan và generation của một lần cài cục bộ mang `digest` của
listing; client nào gửi `{ "localDigest" }` thì tự đặt định danh đó như trước, và lần cài của nó vẫn chạy từ một bản
sao. Một gói đã cài từ đường dẫn trước khi có snapshot vẫn đọc đường dẫn của nó cho tới khi được cài lại; không có gì bị
chuyển đổi hay bị xoá. Các thư mục tạm mà một lần cài bị dừng giữa chừng để lại trong bộ nhớ đệm được một lần cài sau
xoá khi chúng đã cũ hơn một giờ; ngoài ra bộ nhớ đệm gói không có cơ chế dọn rác, với snapshot cũng như với artifact git
và npm, nên một snapshot không còn generation nào dùng vẫn nằm trên đĩa cho tới khi bộ nhớ đệm được xoá bằng tay.

Gói có manifest khai báo một facet thuộc loại mà node này không biết sẽ được cài mà không có facet đó
([phát triển widget §4](widget-development.vi.md#4-package-manifest)). Generation của nó ghi facet đó vào
`skippedFacets` (`[{ kind, id?, isolation? }]`), `GET /packages` lặp lại trường này trên gói, và `lane` của gói ở đó tính
cả lane mà facet khai báo, hoặc `trusted-native` khi facet không nêu lane nào, giống như lúc cấp capability. Mọi nơi đọc
gói đã cài đều để facet đã ghi ra ngoài trong generation đó, kể cả trên một node sau này được cập nhật để hiểu loại ấy,
Cài lại cùng version đang chạy sẽ nhập vào lần cài đó, còn khôi phục một gói đã gỡ thì mang bản ghi trở lại; chỉ một lần cập nhật lên version khác, hoặc gỡ rồi cài mới, mới xoá bản ghi. Bản ghi mà node không phân tích được được báo là `"unreadable"`, được tính là `trusted-native`, và khiến mọi nơi đọc coi gói là không đọc được. Bước cài từ chối với `400 HOST_API_MISMATCH` manifest mà chính `hostApi` của
nó không bao gồm node này, và thông báo `409 DECLARED_REACH_MISMATCH` nói rõ khi phạm vi tiếp cận trong listing có thể
tính cả những facet node không đọc được.

Facet `skills`, `prompts`, `setup`, `driver` và `voice` được cài rồi không được nạp. `GET /packages` nêu những phần
như vậy của một gói trong `notLoaded` (ví dụ `["skills", "prompts"]`), và mục `install-approval` trong inbox mang
cùng trường đó; cả hai bỏ trường này khi mọi phần đều được nạp.

Khi chế độ thực thi của người dùng yêu cầu hỏi trước khi cài, route trả `202` với
`{ "code": "APPROVAL_REQUIRED", "approvalId" }` và không cài gì. Câu hỏi đó chờ trong `GET /inbox`, ở `waiting`, dưới
dạng `{ "kind": "install-approval", approvalId, packageId, version, displayName, riskTier, permissions, description,
operationDigest, requestedAt, expiresAt, directorySource?, reach?, reachChange?, unreadFields?, notLoaded? }`:
`directorySource` (`{ id, kind, label }`) là nguồn liệt kê artifact, câu hỏi được gắn với nguồn đó; `permissions` là những quyền mà listing nói gói xin,
`reach` là những gì gói tiếp cận ngoài vùng cách ly, `reachChange` (với bản cập nhật của gói đã cài) là những gì phiên
bản đó thêm hoặc bỏ so với bản đang cài, cùng dạng như trên thông báo cập nhật, `unreadFields` (`{ count, names }`) là
các trường listing mang mà node này không đọc được và đã bỏ đi, được đếm đủ và chỉ nêu tên khi là đường dẫn định danh thuần, tối đa 8 tên (cùng trường này có trên mỗi dòng
`marketplace-results` và trên thông báo cập nhật package; xem
[directory metadata](widget-development.vi.md#18-directory-metadata)), còn `operationDigest`
là digest của artifact được liệt kê mà câu hỏi nói tới. Mục này chỉ được liệt kê khi thư mục vẫn còn liệt kê đúng
artifact đó; một gói hay phiên bản được phát hành lại từ đó bị bỏ ra, và cài lại nó sẽ hỏi về chính nó ở hiện tại.
Người dùng quyết định bằng `POST /packages/approvals/:id/decision`
`{ "decision": "granted" | "denied", "digest": "<operationDigest>" }`, cùng route chỉ dành cho người dùng dùng để quyết
định capability của gói. `denied` trả `200` `{ decision, packageId, version }` và không cài gì. `granted` chạy lại
đúng lần cài đó, với mọi kiểm tra của nó, gắn với digest đó: một listing có digest đã đổi kể từ lúc hỏi bị từ chối với
`409 DIGEST_MISMATCH` trước khi quyết định bất cứ điều gì, và approval vẫn ở trạng thái chờ. Với một gói được liệt kê
bằng đường dẫn trên máy này, câu hỏi còn ghim nội dung các tệp của nó lúc hỏi (`digestOfDirectory`, cùng digest mà một
lần fetch git hay npm tính); nếu các tệp đó đổi sau khi hỏi thì câu hỏi không còn được liệt kê, và Duyệt bị từ chối với
cùng `409 DIGEST_MISMATCH` kèm lý do, không cài gì; cài lại sẽ hỏi về các tệp như hiện tại, và một đường dẫn không đọc
được tệp bị từ chối ngay lúc hỏi (`400 LOCAL_SOURCE_UNREADABLE`). Một chính sách giờ cấm cài
vẫn từ chối (`403 POLICY_REFUSED`); thành công trả `200` với `{ decision: "granted", installed: { packageId, version },
generationId, state, pendingCapabilities, deniedCapabilities }`. Quyết định trên một digest khác là
`409 APPROVAL_FORGED`, quyết định lần hai là `409 APPROVAL_ALREADY_DECIDED`, và quyết định sau hạn mười phút là
`409 APPROVAL_EXPIRED`. Approval không ai quyết định kịp được lượt quét định kỳ của node chốt là hết hạn, kèm một thông
báo rằng chưa có gì được cài. Mọi kết quả (`asked`, `installed`, `denied`, `expired`, `refused` hoặc `failed`, kèm mã)
đều được ghi thành một sự kiện `package.install-approval`.

### Phiên phát triển widget

Một phiên soạn trực tiếp cho một gói widget nằm trong một thư mục trên node này: thư mục được theo dõi, mỗi thay đổi đọc
được thành một gói trở thành một generation bất biến, và generation đó được cài qua đúng đường cài ở trên rồi hiện trong
cuộc hội thoại bằng frame widget dùng trong bản chính thức. Dạng dữ liệu là `widgetDevSessionViewSchema` và
`widgetDevSessionCreateSchema` (`packages/contracts/src/widget-dev-session.ts`).

| Route | Tác dụng |
|---|---|
| `POST /widget-dev/sessions` `{ "root", "conversationId"?, "widgetId"? }` | Bắt đầu theo dõi `root` (đường dẫn tuyệt đối trên node). Trả `201` kèm phiên sau khi lần dựng đầu tiên đã chạy và đã được kích hoạt trong phạm vi chính sách cho phép. Có `conversationId` thì widget được đặt vào đó (ghim mở) ngay khi một generation chạy. Bắt đầu một thư mục đã có phiên bị dừng sẽ tiếp tục chính phiên đó. |
| `GET /widget-dev/sessions` | `{ sessions: [...] }`. |
| `GET /widget-dev/sessions/:id` | Một phiên: `latest` (bản dựng tốt mới nhất), `running` (generation node đang chạy), `activation` (`active`, `awaiting-approval` kèm `approvalId`, `refused` kèm `code` và `message`, hoặc `none`), `lastBuild` (kèm `diagnostics` khi lỗi), `showingLastKnownGood`, `placed`, và với phiên đã dừng là `stopReason` (`requested`, `watch-failed`, `folder-gone`, `capacity` hoặc `root-refused`, lý do có thể kèm `stopCode`; xem bên dưới). Việc đọc không thay đổi gì: nó không dựng, không cài và không theo một câu trả lời. Phiên tự theo câu trả lời từ hộp thư trong khoảng hai giây. |
| `GET /widget-dev/sessions/:id/fixtures` | `{ generation?, fixtures: [{ id, props }] }`: các fixture của bản dựng đang chạy, `default` đứng đầu, để xem thử các trạng thái của widget. Khi không có gì đang chạy thì không có `generation` và danh sách rỗng. Việc đọc không thay đổi gì. |
| `DELETE /widget-dev/sessions/:id` | Dừng theo dõi (`stopReason: "requested"`). Generation đang chạy vẫn được cài và vẫn hiển thị ở nơi nó đã được đặt. |
| `POST /widget-dev/sessions/:id/rebuild` | Dựng thư mục ngay. `409 SESSION_STOPPED` với phiên đã dừng. |
| `POST /widget-dev/sessions/:id/place` `{ "conversationId", "widgetId"? }` | Đặt widget đang chạy vào một cuộc hội thoại. |
| `POST /widget-dev/chosen-folders/forget` `{ "root" }` | Thu hồi lựa chọn một thư mục của người dùng (`widgetDevFolderForgetSchema`): lựa chọn đó không còn cho Clark bắt đầu phiên trong thư mục đó, hay trong các thư mục bên trong nó, nữa. Trả `{ root, forgotten, stillCoveredBy? }`; `forgotten: false` khi thư mục chưa được chọn, nên bấm hai lần cũng không sao. `stillCoveredBy` nêu một thư mục Clark vẫn được phát triển và chứa thư mục này (một thư mục khác đã chọn, hoặc một giá trị `workspace.roots` người dùng đã ghi), nên Clark vẫn có quyền ở đó cho tới khi thư mục đó cũng bị thu hồi. Các phiên và những gì chúng chạy vẫn giữ nguyên. Chỉ người dùng được gọi. |

**Đọc view của phiên.** Ứng dụng desktop và một node trên máy khác được cập nhật riêng, nên ứng dụng đọc view của phiên
(`readNodeView` trong `packages/contracts/src/node-view-read.ts`) một cách khoan dung: một trường ở cấp trên cùng mà
nó không biết, do một node mới hơn ứng dụng gửi, bị bỏ qua và không bao giờ được chuyển tiếp, còn dòng trạng thái cạnh
widget và thẻ `develop` nói rằng node mới hơn và một số điều node gửi không được hiển thị. Mọi trường ứng dụng biết vẫn
giữ nguyên các giới hạn của nó, nên một giá trị ứng dụng không biết trong một trường như vậy (một `stopReason`,
`status`, `state` của activation, `verdict` hay `trigger` mới) vẫn làm view bị từ chối. Một trường lạ nằm trong
`activation`, `latest`, `running`, `lastBuild` hoặc `placed` cũng vẫn làm view bị từ chối: `activation`, `latest` và
`running` mang trạng thái kích hoạt, phê duyệt và phạm vi truy cập mà ứng dụng không được hành động dựa trên một phần
của chúng, còn `lastBuild` và `placed` mang trạng thái bản dựng và vị trí đặt widget. Các yêu cầu gửi tới node, và các
phiên node ghi và lưu, vẫn chặt. Vì một ứng dụng cũ hơn bỏ qua một trường mới ở cấp trên cùng và chỉ kèm lời báo
chung, trạng thái phê duyệt hay phạm vi truy cập không bao giờ được thêm vào view thành một trường mới ở cấp trên cùng;
nó nằm trong một đối tượng lồng nhau đọc chặt, hoặc dạng của view đổi theo cách mà ứng dụng cũ hơn từ chối.

Các lần từ chối: `400 ROOT_NOT_ABSOLUTE`, `400 ROOT_NOT_A_FOLDER`, `404 ROOT_NOT_FOUND`, `403 ROOT_UNREADABLE`,
`404 CONVERSATION_NOT_FOUND`, `404 SESSION_NOT_FOUND`, `409 TOO_MANY_SESSIONS`, `409 NOT_ACTIVE`, `400 NO_SUCH_WIDGET`,
`409 NOT_PLACED` và `503 WIDGET_DEV_UNAVAILABLE`:

- `403 ROOT_UNREADABLE` dành cho thư mục vẫn còn đó nhưng không đọc được, chẳng hạn khi phần mềm diệt virus đang giữ nó;
  thông báo ghi rõ lỗi, ví dụ `EPERM`.
- `409 TOO_MANY_SESSIONS` dành cho phiên đang chạy thứ chín trên node, hoặc cho kho lưu đã giữ 256 phiên mà phiên nào
  cũng vẫn đang chạy bản đã dựng. Các phiên đã dừng cũ hơn và không còn chạy gì sẽ bị quên trước để lấy chỗ.
- `409 NOT_ACTIVE`, `400 NO_SUCH_WIDGET` và `409 NOT_PLACED` dành cho lần đặt khi chưa có gì chạy, khi gói không khai báo
  widget đó, hoặc khi widget không đặt được.
- `503 WIDGET_DEV_UNAVAILABLE` dành cho node không chạy phiên phát triển, hoặc đang đóng.

**Thư mục nào.** `root` được phân giải thành đường dẫn thật (đi theo liên kết tượng trưng và junction) trước khi kiểm:

- `400 ROOT_NOT_LOCAL` từ chối đường dẫn chia sẻ mạng hoặc đường dẫn thiết bị của Windows (`\\host\share`, `\\?\…`,
  `\\.\…`).
- `400 ROOT_IN_DATA_FOLDER` từ chối thư mục dữ liệu của node, mọi thư mục nằm trong nó và mọi thư mục chứa nó. Ngoại lệ
  duy nhất là không gian widget của Clark, `<dataDir>/widget-workspace`.
- Một phiên người dùng bắt đầu trên route này được theo dõi mọi thư mục cục bộ khác.
- Một phiên người dùng bắt đầu trên route này đánh dấu thư mục của nó là thư mục họ đã chọn (`chosenByPerson` trong kho
  phiên của node, và trong view của phiên). Dấu này chỉ được đặt khi đường dẫn đưa ra chính là thư mục đó như nó được
  phân giải lúc ấy: một đường dẫn qua liên kết hoặc junction, hay một đường dẫn đã dẫn tới thư mục khác lúc được bấm,
  vẫn bắt đầu phiên ở nơi đường dẫn đó dẫn tới nhưng không đánh dấu gì, nên một liên kết bị tráo sau khi thẻ được vẽ
  không cấp quyền gì. Lựa chọn này gồm thư mục đó và mọi thư mục bên trong nó. Bắt đầu lại phiên đó vẫn giữ dấu này, và
  Clark tiếp tục phiên đó về sau cũng vậy. Cả một ổ đĩa (gốc của hệ thống tệp hoặc của ổ đĩa) hay chính thư mục home
  không bao giờ được đánh dấu: một phiên vẫn có thể chạy ở đó, nhưng Clark không giữ quyền lâu dài với nó.
- Một thư mục đã chọn được giữ dưới đường dẫn thật nó có lúc người dùng bắt đầu, cùng với mã thiết bị và mã tệp của chính
  thư mục đó (`chosenFolderId` trong kho phiên). Nếu về sau đường dẫn đó dẫn tới nơi khác (thư mục bị thay bằng một
  liên kết hoặc junction, bị chuyển đi hoặc bị xoá), hoặc chứa một thư mục khác (được tạo ở đó sau khi thư mục đã chọn
  không còn), lựa chọn không còn được tính, nên cả một liên kết bị tráo lẫn một thư mục được tạo vào chỗ đó đều không mở
  rộng được nó (trong giới hạn của mã thư mục, xem bên dưới). Nó vẫn được liệt kê, với trạng thái không tìm thấy, để
  người dùng thu hồi; nếu chính thư mục đó trở lại đúng đường dẫn đó (được chuyển về), lựa chọn lại được tính. Một lựa
  chọn được lưu từ trước khi mã thư mục được giữ thì không có mã: nó nhận mã của thư mục được tìm thấy ở đường dẫn đó vào
  lần đầu tiên có thư mục ở đó, và từ đó chỉ gắn với thư mục ấy. Một thư mục mới ở đường dẫn đó được chọn khi chính
  người dùng bắt đầu nó, và lần bắt đầu ấy ghi lại mã của nó (kể cả với một phiên vẫn đang chạy ở đó).
- **Giới hạn của mã thư mục.** Mã này chỉ phân biệt được các thư mục khi hệ thống tệp không cấp lại đúng mã đó cho một
  thư mục tạo sau. NTFS (Windows) cấp mã mới cho một thư mục được tạo lại. Một số hệ thống tệp có thể cấp cho một thư
  mục bị xoá (không phải bị chuyển đi) rồi được tạo lại ở cùng đường dẫn đúng mã của thư mục đã xoá, và khi đó nó được
  tính là thư mục đã chọn:
  - Các hệ thống tệp trên Linux như ext4 có thể cấp lại một mã tệp đã được giải phóng vào bất kỳ lúc nào về sau, không
    chỉ ngay lập tức: chẳng hạn cho một lần `git clone` mới vào cùng đường dẫn vào ngày hôm sau. Trên Linux và macOS
    node giữ thư mục đang theo dõi ở trạng thái mở, nên điều này không xảy ra khi có phiên đang theo dõi nó; nó có thể
    xảy ra giữa các phiên hoặc khi node đang dừng.
  - Trên Windows, ổ FAT32 và exFAT (chẳng hạn USB) không giữ mã tệp lâu dài, nên một thư mục được tạo lại ở cùng đường
    dẫn có thể nhận cùng mã. Trên Windows không có gì giữ thư mục ở trạng thái mở, nên điều này có thể xảy ra ngay cả khi
    có phiên đang theo dõi nó.

  Không có tín hiệu thứ hai nào được thêm vào: thời điểm tạo của thư mục không mịn hơn một nhịp đồng hồ của hệ thống
  tệp (trên ext4, một thư mục bị xoá rồi tạo lại trong cùng một nhịp có cùng mã và cùng thời điểm tạo), và ở nơi không
  đọc được nó, Node trả về thời điểm thay đổi, vốn đổi mỗi khi có tệp được thêm hay xoá. Hãy thu hồi một thư mục trước
  khi xoá nó nếu không muốn một thư mục khác tạo ở đó thừa hưởng lựa chọn.
- Người dùng thu hồi một lựa chọn bằng `POST /widget-dev/chosen-folders/forget`, nút **Thu hồi** trên thẻ mà
  `/develop forget` trả về, hoặc cùng thẻ đó do Clark hiện khi được hỏi bằng lời (thao tác `folders` của
  `develop_widget`). Thu hồi không dừng phiên đang chạy. Một thư mục nằm trong một thư mục đã chọn khác, hoặc trong một
  giá trị `workspace.roots`, vẫn được dùng qua thư mục đó, và câu trả lời nói rõ điều này.
- Một phiên Clark bắt đầu bằng `develop_widget` được theo dõi không gian widget, nơi Clark dựng khung một widget mới,
  một thư mục người dùng đã chọn (hoặc một thư mục nằm trong đó), hoặc một thư mục nằm trong tùy chọn `workspace.roots`
  do chính người dùng ghi. Các thư mục gốc mặc định có sẵn (thư mục home và ổ đĩa node đang chạy) và giá trị do Clark ghi
  đều không được tính, và một phiên Clark bắt đầu không bao giờ đánh dấu thư mục của nó là đã chọn. Mọi thư mục khác bị
  từ chối với `403 ROOT_NOT_OWNED`, bằng ngôn ngữ của chủ máy, và không có gì được bắt đầu. Khi đó câu trả lời của tool
  mang một thẻ lệnh `develop` do host vẽ, mời người dùng phát triển thư mục đó; Clark chỉ báo cho họ biết thẻ ở đó.
- **Chọn một thư mục.** `/develop` (hoặc `/develop <thư mục>`, hoặc hỏi bằng lời, khi đó Clark dùng thao tác `choose`
  của `develop_widget`) trả về cùng thẻ lệnh `develop` do host sở hữu: một dòng cho thư mục được đề xuất, một dòng để
  chọn thư mục khác, các thư mục đã được chọn, và các phiên gần đây của node, trong đó phiên đã dừng có thể được phát
  triển lại. Dòng đề xuất nêu thư mục mà đường dẫn dẫn tới lúc thẻ được vẽ, và nói rõ khi nó khác đường dẫn được đưa ra;
  lần bấm gửi đường dẫn chuẩn đó, và nó chỉ được đánh dấu là đã chọn nếu lúc bấm nó vẫn chính là thư mục đó. Đường dẫn
  không tìm thấy, không đầy đủ, hoặc trỏ tới thư mục chia sẻ qua mạng hay thiết bị thì không có nút, chỉ có một ghi chú
  nói lý do. Thao tác của mỗi dòng là `{ "kind": "develop-folder", "root"? }`, còn
  của một thư mục đã chọn là `{ "kind": "develop-folder-forget", "root" }`. Thẻ tự nó không
  bắt đầu gì: một lần bấm trong chính client của người dùng gọi `POST /widget-dev/sessions` với quyền chủ động của người
  dùng, nên không agent, widget hay bề mặt máy nào tự chọn được thư mục cho mình. Khi không có `root`, ứng dụng desktop
  mở hộp chọn thư mục của hệ điều hành. Ở nơi hộp đó không trả lời được (trình duyệt, node chạy trên máy khác, hộp chọn
  không mở được như trên một desktop Linux không có file chooser portal), dòng đó hỏi đường dẫn đầy đủ của thư mục trên
  máy đang chạy node và nói rõ lý do.
- Khi node khởi động lại, thư mục của mỗi phiên đang chạy được kiểm lại theo người đã bắt đầu phiên, nên một thư mục
  Clark bắt đầu vẫn chạy chừng nào nó còn là lựa chọn của người dùng hoặc còn nằm trong tùy chọn `workspace.roots`.

**Gói nào.** Một phiên chỉ chạy các gói có facet nằm trong frame widget hoặc là dữ liệu (`isolated-ui` và
`declarative`). Lần dựng một gói có facet dịch vụ, công cụ hoặc native sẽ lỗi với một chẩn đoán mang mã
`FACET_LANE_UNSUPPORTED`; hãy cài gói như vậy theo cách thông thường. Lần dựng của một phiên cũng bị từ chối, không cài
và không liệt kê gì, khi id gói của nó thuộc về một thứ khác trên node:

- `PACKAGE_LISTED`: thư mục gói đã cấu hình liệt kê cùng id và phiên bản.
- `PACKAGE_IN_OTHER_SESSION`: một phiên khác đang phát triển id đó, hoặc vẫn đang chạy một bản dựng của nó.
- `PACKAGE_INSTALLED_OTHERWISE`: id đó đã được cài từ nơi khác.

Các mã này xuất hiện dưới dạng `activation.state: "refused"` kèm mã.

Mỗi generation được đặt tên theo digest nội dung các tệp của nó, được sao chép vào bộ nhớ đệm gói và chỉ được liệt kê
cho riêng node này (`<dataDir>/widget-dev/sessions.json`). Không có index, npm hay Marketplace nào tham gia, và không có
gì được phát hành.

**Những gì được dựng.** Thư mục `node_modules` ở gốc bị loại khỏi digest, bản sao và việc theo dõi, với mọi kiểu chữ hoa
thường, giống như `.git`. Những tệp `clark widget publish` ghi trong `dist/` cũng bị loại khỏi digest và bản sao, và các
thư mục `node_modules` sâu hơn cũng vậy, trừ khi gói khai báo facet dịch vụ hoặc native. Đầu ra đã dựng khác trong `dist` vẫn được giữ. Một lần dựng không lấy được các tệp sẽ lỗi với một
mã chẩn đoán, và generation đang chạy vẫn giữ nguyên:

- `FILES_TOO_LARGE`: thư mục chứa hơn 5.000 tệp hoặc 64 MiB. Lần dựng vẫn bị từ chối cho tới khi bớt tệp.
- `FILES_LINK_REFUSED`: thư mục chứa một liên kết mà bước sao chép từ chối, tức một liên kết tượng trưng hoặc junction
  trỏ ra ngoài thư mục, hoặc một tệp có liên kết cứng thứ hai. Lần dựng vẫn bị từ chối cho tới khi xoá liên kết hoặc
  chép thứ nó trỏ tới vào thư mục.
- `FILES_UNREADABLE`: không đọc hoặc sao chép được các tệp, chẳng hạn vì chúng thay đổi trong lúc sao chép. Lần lưu tiếp
  theo sẽ dựng lại.

**Dọn dẹp.** Sau mỗi lần cài, phiên xóa những gì các generation đã bị thay thế để lại: bản ghi generation và bản sao của
chúng trong bộ nhớ đệm gói. Phiên giữ generation đang chạy, mọi bản dựng đang chờ một câu hỏi, và generation bị thay thế
mới nhất, tức generation mà thao tác quay lại bản trước sẽ trở về.

**Kho lưu.** Nếu không đọc được `sessions.json`, tệp được chuyển sang một bên thành
`sessions.json.unreadable-<thời điểm>` và node bắt đầu mà không có phiên nào; tệp không bao giờ bị ghi đè.

**Khi việc theo dõi dừng.** Một phiên mà thư mục không còn theo dõi được sẽ được đánh dấu là đã dừng, kèm lý do, thay vì
vẫn hiện là đang chạy:

- `watch-failed`: bộ theo dõi bị lỗi; thư mục không xem được liên tục trong 30 giây vì một lý do khác "không tìm
  thấy" (xem bên dưới); thư mục mang một file id mới ở hơn 30 lần xem liên tiếp, không có lần xem nào ở giữa thấy nó
  không đổi; hoặc, sau một lần khởi động lại, thư mục không đọc được (`ROOT_UNREADABLE`). Nhật ký của node ghi rõ lỗi, ví
  dụ `EPERM`.
- `folder-gone`: thư mục đã bị xoá hoặc đổi tên và không trở lại trong vòng 2 giây, đường dẫn không còn là một thư mục,
  hoặc đường dẫn giờ dẫn tới một thư mục khác qua một liên kết tượng trưng hay junction (ở chính thư mục hoặc ở một
  thư mục phía trên nó). Node kiểm tra thư mục ít nhất mỗi giây một lần và trước mỗi lần dựng, vì Windows không báo gì
  khi một thư mục đang được theo dõi bị xoá. Chỉ lỗi "không tìm thấy" mới được tính: một thư mục không xem được vì lý
  do khác, chẳng hạn phần mềm diệt virus hoặc trình lập chỉ mục đang giữ nó (`EPERM`, `EBUSY`), vẫn giữ phiên đang chạy
  và được kiểm tra lại, tối đa 30 giây lỗi liên tục; sau đó phiên dừng với lý do `watch-failed`. Lý do này cũng dùng
  khi thư mục không còn sau một lần khởi động lại.
- `capacity`: node đã theo dõi tám thư mục lúc tiếp tục các phiên.
- `root-refused`: sau một lần khởi động lại, thư mục không qua được bước kiểm mà một lần bắt đầu thực hiện. Những gì
  phiên đã chạy vẫn tiếp tục chạy. `stopCode` trong view của phiên cho biết bước kiểm nào, và dòng trạng thái, dòng của
  phiên trên thẻ `develop` cùng những gì Clark được báo đều nói điều gì giúp được trong từng trường hợp:
  - `ROOT_NOT_OWNED`: một phiên do Clark bắt đầu có thư mục nằm ngoài không gian widget và mọi thư mục người dùng đã
    chọn, chẳng hạn một thư mục đã chọn bị xoá (hay bị chuyển đi) rồi được tạo lại ở cùng đường dẫn trong lúc node dừng.
    Thư mục ở đó không phải thư mục đã chọn, nên Clark không được phép tự theo dõi nó. Chính lần bắt đầu của người dùng
    (**Phát triển lại**) chọn thư mục đang ở đường dẫn đó; chép dự án vào không gian widget cũng được.
  - `ROOT_NOT_LOCAL` hoặc `ROOT_IN_DATA_FOLDER`: thư mục giờ dẫn tới một thư mục chia sẻ qua mạng hoặc đường dẫn thiết
    bị, hoặc chứa hay nằm trong thư mục dữ liệu của node. Không lần bắt đầu nào được theo dõi nó, nên chọn lại nó cũng
    bị từ chối và dòng đó không có nút **Phát triển lại**; người dùng chép dự án vào không gian widget hoặc một thư mục
    dự án khác trên máy rồi phát triển từ đó.

  `stopCode` không bắt buộc. Một phiên dừng từ trước khi node giữ trường này thì không có nó, và một mã client không
  biết chỉ được nói bằng lý do, kèm lời khuyên đúng cho mọi trường hợp. Một trường ở cấp trên cùng mới hơn ứng dụng thì
  bị bỏ qua và ứng dụng nói rằng node mới hơn (xem **Đọc view của phiên** ở trên). Một ứng dụng dựng trước cách đọc
  khoan dung đó, bao gồm mọi ứng dụng cũ hơn `stopCode`, thì từ chối cả view. Mọi ứng dụng cũng từ chối một view có
  trường mới hơn nằm trong `activation`, `latest`, `running`, `lastBuild` hoặc `placed`, hoặc có một giá trị ứng dụng
  không biết trong một trường nó biết, chẳng hạn một `stopReason`, `status` hay trạng thái kích hoạt mới. Trong những
  trường hợp đó, ứng dụng nói mỗi bên đang chạy Clark phiên bản nào và, khi node mới hơn, đề nghị cập nhật ứng dụng
  (xem [Đọc câu trả lời của node](#đọc-câu-trả-lời-của-node)); hãy giữ ứng dụng desktop ở cùng bản dựng với node mà nó
  kết nối tới, kể cả một node trên máy khác.
  Mã này là điều bước kiểm tìm thấy ở lần khởi động lại đó và không được kiểm lại khi phiên vẫn dừng; một lần bắt đầu
  kiểm thư mục như nó đang có lúc ấy.

  **Hạ phiên bản.** `sessions.json` cũng được đọc bằng một schema chặt. Một bản dựng cũ hơn một trường mà kho đang giữ,
  chẳng hạn `stopCode` hay `chosenFolderId`, thấy cả tệp không khớp, chuyển nó sang
  `sessions.json.unreadable-<thời điểm>` và khởi động không có phiên nào (xem **Kho lưu** ở trên). Tệp không mất gì,
  nhưng các phiên, và các thư mục người dùng đã chọn, không được thấy cho tới khi một bản dựng biết các trường đó đọc
  lại tệp (chuyển nó về bằng tay).

Một thư mục vẫn còn đó nhưng mang định danh khác không làm phiên dừng. Node so sánh device và file id của thư mục với
những giá trị lúc bắt đầu theo dõi; khi chúng khác nhau, thư mục đã được tạo lại ở cùng đường dẫn (chẳng hạn bởi
`rm -rf out && build`), hoặc hệ thống tệp đã cấp cho nó một id mới (một số ổ FUSE và ổ mạng làm vậy). Node theo dõi thư
mục hiện nằm ở đường dẫn đó và dựng nó, giống như khi dựng một thay đổi đã lưu, và ghi id cũ lẫn id mới vào nhật ký.

Một thư mục không có ở đó khi node xem, vì một lần dựng đã xoá nó mà chưa tạo lại, sẽ được tìm lại trong 2 giây trước
khi phiên dừng. Trong lúc đó không có lần dựng mới nào bắt đầu, và không lần dựng nào bị báo là thất bại: một lần dựng
đang chạy khi thư mục biến mất, một lần lưu, hoặc một lần dựng lại được yêu cầu trong 2 giây đó sẽ chờ, và thư mục được
dựng một lần khi nó trở lại. Một lần dựng lại sẽ trả về chính lần dựng đó. Một lần dựng cần lâu hơn 2 giây để tạo lại
thư mục sẽ làm phiên dừng với lý do `folder-gone`, và một lần dựng lại đang chờ sẽ trả lời rằng thư mục đã không còn.

Một thay đổi mà nền tảng báo cho một thư mục bên trong gói, thay vì cho một tệp, không khởi động lần dựng nào. Windows
báo một thay đổi như vậy vào lần đầu một lần dựng liệt kê một thư mục vừa được tạo, còn một tệp được thêm, xoá hay lưu
thì được báo bằng chính tên của nó. Trong khoảng một giây sau khi một thư mục được tạo lại bắt đầu được theo dõi lại,
một lần dựng thấy các tệp giống hệt lần dựng trước sẽ không được báo: macOS có thể báo những lần ghi đã tạo ra thư mục
sau khi việc theo dõi bắt đầu. Một lần lưu trong khoảng đó làm thay đổi tệp, nên vẫn được dựng và được báo.

Một thư mục được chọn qua một liên kết hay junction được theo dõi ở đường dẫn thật mà nó dẫn tới lúc phiên bắt đầu. Một
thư mục được tạo lại chỉ được tính khi đường dẫn của nó vẫn phân giải về đúng đường dẫn thật đó. Trên Windows và macOS,
hai đường dẫn chỉ khác nhau về chữ hoa chữ thường được coi là một khi không có thư mục nào trên đường dẫn là liên kết.
Một liên kết được tráo vào ở thư mục hoặc phía trên nó dẫn tới một thư mục không ai chọn, nên phiên dừng với lý do
`folder-gone`. Một lần dựng thấy đường dẫn dẫn tới nơi khác ngay trước hoặc ngay sau khi chép tệp sẽ thất bại với
`FILES_LINK_REFUSED`.

Trong mọi trường hợp, generation đang chạy vẫn tiếp tục chạy.

**Sự đồng ý.** Chính sách quyết định mỗi lần cài theo một **phạm vi đồng ý** thay vì theo artifact. Phạm vi là id gói
cùng mọi thứ bản dựng ràng buộc về phạm vi tiếp cận của nó:

- reach đã khai báo và tài nguyên;
- lane của facet, và từng facet theo loại, id và lane;
- quyền;
- các capability mà gói yêu cầu.

Câu hỏi cài trong `GET /inbox` mang phạm vi đó làm `operationDigest`, và được quyết định bằng
`POST /packages/approvals/:id/decision` thông thường với giá trị đó. Một lần dựng sau có cùng phạm vi được cài theo
approval đó mà không hỏi lần hai. Một lần dựng có phạm vi đã đổi, rộng hơn hay hẹp hơn, là một câu hỏi mới, và
generation trước nó vẫn chạy trong lúc chờ.

Ý định mà một lần cài thực hiện tùy vào người bắt đầu phiên:

- Một phiên người dùng bắt đầu trên route này cài như yêu cầu của chính họ.
- Một phiên Clark bắt đầu bằng `develop_widget` cài như đề xuất của chính Clark. Chế độ có kiểm soát hỏi trước, trừ khi
  một quy tắc cho phép ghi cục bộ; chế độ luôn hỏi thì hỏi; chế độ tự chủ thì chạy.

Một chế độ không hỏi thì chạy mọi lần dựng, như với mọi lần cài. Khi một lần dựng như vậy tiếp cận nhiều hơn lần trước
và không ai được hỏi, node nói điều đó trong cuộc hội thoại của phiên kèm những gì nó thêm vào. Mỗi lần cài được ghi lại
như mọi lần cài khác (`effect.executed`, kèm đúng các tệp).

Một lần dựng không đọc được thành gói (manifest hỏng, định nghĩa widget không parse được, không có facet widget) không
tạo generation nào: `lastBuild.ok` là `false` kèm tối đa 32 `diagnostics`, generation đang chạy vẫn chạy, và
`showingLastKnownGood` là `true`. Điều này cũng đúng khi một lần dựng mới hơn đang chờ người dùng hoặc đã bị từ chối.

Lần đọc trực tiếp của một widget đang chạy generation của một phiên, `GET /conversations/:id/widgets/:instanceId/live`,
mang `development: { sessionId }`, và `frame.document` của nó nêu tên generation, nên client mount lại frame (và chỉ
frame) khi một generation mới chạy; instance, state và migration của nó là những thứ thông thường. Mã widget không bao
giờ được cho biết nó đang ở trong một phiên.

`POST /widget-dev/sessions`, `/:id/rebuild` và `/:id/place` cài mã. Relay WebSocket, `clarkcant api` và MCP từ chối
chúng với `403 PERSON_ONLY`, và chính route cũng từ chối như vậy với mọi yêu cầu được một bề mặt máy đánh dấu.
`POST /widget-dev/chosen-folders/forget` cũng bị từ chối như vậy: thu hồi một thư mục đã chọn là việc của người dùng,
giống như chọn nó. Đọc và dừng một phiên vẫn gọi được ở mọi nơi.

Trong cuộc hội thoại, tool `develop_widget` của Clark (`start`, `choose`, `folders`, `status`, `rebuild`, `place`,
`stop`) điều khiển cùng các phiên đó. Tool chỉ bắt đầu, dựng lại hoặc đặt widget trong một lượt do người dùng gửi; một
lượt do bề mặt máy, tác vụ tự động hoặc máy ngang hàng gửi không làm được những việc này. `choose` và `folders` chỉ cho
người dùng thấy thẻ `develop` (một thư mục để chọn, hoặc các thư mục đã chọn, mỗi thư mục có nút **Thu hồi**); cả hai
đều không bắt đầu hay thu hồi gì. `choose` đưa ra một lựa chọn lâu dài nên cũng chỉ chạy trong lượt do người dùng gửi;
`folders` chỉ thu hẹp quyền và chạy được trong mọi lượt.

Lời gọi action của widget, `POST /conversations/{id}/widgets/{instanceId}/actions`, nhận một body được route kiểm bằng
`actionInvocationSchema` (`packages/contracts/src/widgets.ts`); body nằm ngoài schema nhận `400 INVALID_SCHEMA`, và một
`invocationId` bắt đầu bằng `view-state:` cũng vậy, vì tiền tố này dành riêng cho bản ghi của chính node. Một `variant`
tuỳ chọn chọn loại lời gọi. Không có `variant` là lời gọi thường, được trả về kết quả cùng timeline của cuộc hội thoại.
`"view-state"` là lần ghi chỉ-state cho trạng thái phát của trình phát do host giữ (`canvas.video@1`, `canvas.audio@1`),
và bắt buộc kèm `sequence`: một số nguyên dương tăng theo mỗi lần ghi của trình phát, kể cả qua các lần tải lại trang,
không vượt quá đồng hồ của node quá một ngày (host gửi `max(thời điểm hiện tại tính bằng mili giây, giá trị trước + 1)`).
Lần ghi này qua cùng các bước kiểm tra chủ sở hữu, binding, revision, digest và input, rồi trả
`200 { variant, duplicate, instanceId, revision, stateRevision, state }`, không kèm timeline, không đổi revision của
instance và chỉ giữ một bản ghi invocation cho mỗi binding. Lần ghi có `sequence` không mới hơn giá trị node đã nhận gần
nhất, kể cả lần thử lại hay một id cũ bị phát lại, không ghi gì và được trả `duplicate: true` (kèm `stale: true` khi đó là
lần ghi cũ hơn) cùng state và revision node đang giữ. `sequence` không kèm variant, hoặc variant không kèm `sequence`,
nhận `400 INVALID_SCHEMA`; mọi binding khác nhận `400 UNSUPPORTED_ACTION`, và mọi giá trị `variant` khác nhận
`400 INVALID_SCHEMA`. Xem [phát triển widget §8.11](widget-development.vi.md#811-widget-media-và-trạng-thái-semantic).

`framePress` (tuỳ chọn, chuỗi tối đa 64 ký tự) là tên của lần bấm mà chính trang của node đã thấy người dùng thực hiện bên trong frame đang vẽ widget. Các lời gọi gửi cùng một tên đứng trên cùng một lần bấm, và một lần bấm chỉ cho một lời gọi có thay đổi dữ liệu chạy mà không hỏi. Node chỉ đọc trường này từ request mang dấu composer của trang; với mọi bên gọi khác, và khi không có trường này, lời gọi tới binding do frame vẽ được quyết định như không có lần bấm ([widgets and extensions §8.2](widgets-and-extensions.vi.md#82-lời-gọi-từ-script-của-frame)). Trường này không ảnh hưởng tới widget do host vẽ.

Nút lưu của ghi chú là view operation `note.save` với input `{ body, baseRevision }`, trong đó `baseRevision` là revision
đã lưu mà chữ đó được gõ đè lên. Giá trị cũ hơn revision của ghi chú nhận `409 NOTE_CHANGED` và không lưu gì.

Một lời gọi thường gọi tới capability của service trả `200 { outcome: "done", output, structuredContent? }` cùng các
trường ở trên. `output` là phần chữ service trả về, như trước. `structuredContent` là trường bổ sung, tuỳ chọn: object
JSON mà service trả về trong `structuredContent` của MCP, khi node giữ lại nó. Node bỏ nó, và ghi lý do vào `output`,
khi nó không phải JSON thuần có giới hạn (sâu tối đa 32 tầng và 16.384 giá trị, không có khoá `__proto__`,
`constructor` hay `prototype`), khi JSON của nó dài hơn 65.536 ký tự, hoặc khi nó không khớp `outputSchema` mà service khai
báo cho tool. Đây là dữ liệu của service, không bao giờ là chỉ dẫn và không bao giờ thành thẻ, và một `invocationId`
lặp lại được trả lại đúng giá trị đó. Tool `invoke_capability` của agent và lệnh nói đi tới cùng lời gọi capability
và nhận cùng giá trị. Tệp vẫn là `ArtifactRef` ([phát triển widget §6](widget-development.vi.md)). Client bỏ qua
trường này thấy đúng phản hồi như trước.

Các route khác (settings, packages, widgets, peers…) vẫn gọi được với cùng token nhưng chưa thuộc mô tả ổn định và
có thể thay đổi.

### Đọc câu trả lời của node

Ứng dụng desktop và một node trên máy khác được cập nhật riêng, nên ứng dụng đọc câu trả lời của node theo một trong hai
cách (`readNodeView` và `readNodeViewList` trong `packages/contracts/src/node-view-read.ts`):

- **Khoan dung.** Câu trả lời mà cấp trên cùng không ràng buộc điều gì: một trường ở cấp trên cùng mà ứng dụng không
  biết, do một node mới hơn gửi, bị bỏ qua và không bao giờ được chuyển tiếp. Mọi trường ứng dụng biết vẫn giữ nguyên
  các giới hạn của nó, và mọi đối tượng nằm trong một trường như vậy vẫn được đọc chặt.
- **Chặt.** Câu trả lời mang một phê duyệt, một quyết định hay điều Clark còn truy cập được ngay ở cấp trên cùng: chỉ
  một trường ứng dụng không biết cũng làm nó bị từ chối, vì bỏ trường đó có thể đổi điều người dùng phê duyệt hay điều
  họ được cho biết. Câu trả lời của một hành động trên thông báo là câu trả lời khoan dung duy nhất có nêu một phê
  duyệt (`approvalId`, cùng hai con số `pendingCapabilities` và `deniedCapabilities`). Điều đó an toàn vì không có gì
  được phê duyệt từ câu trả lời này: phê duyệt chỉ là con trỏ tới một mục đang chờ, và người dùng quyết định trên mục
  đó, mục mà hộp thư đọc chặt.

| Câu trả lời | Cách đọc | Phần vẫn chặt, và điều ứng dụng nói |
|---|---|---|
| `GET /inbox`: câu trả lời, từng thông báo và từng thông báo đang tạm ẩn | khoan dung | Từng mục đang chờ vẫn chặt, và bị bỏ ra rồi được đếm khi không đọc được, như trước. `subject`, `actions`, `reachChange`, `unreadFields` và `newParts` của một thông báo vẫn chặt; thông báo bị chúng từ chối thì bị bỏ ra và được đếm. Hộp thư nói rằng node mới hơn và một số điều node gửi không được hiển thị. |
| `GET /inbox/summary` | khoan dung | Cả hai con số. Dấu đếm trên thanh đầu không nói; hộp thư mà nó mở thì nói. |
| `POST /inbox/notices/{id}/actions/{action}` | khoan dung | `action`, `outcome` và `state`. Không nói rằng node mới hơn khi chỉ có một trường bị bỏ qua. Một lần từ chối nói rằng node đã trả lời nhưng ứng dụng không đọc được node đã làm gì; với một bản cập nhật, nó đề nghị xem hộp thư, nơi hiện bản cài đang chờ phê duyệt. |
| `POST /effects/{id}/reconcile` | khoan dung | `outcome` và `settled`. Không nói khi chỉ có một trường bị bỏ qua. Một lần từ chối nói rằng node đã ghi nhận câu trả lời nhưng ứng dụng không đọc được phần node trả lời thêm. |
| `GET /memory`: danh sách và từng mục | khoan dung | `counts`, nên một loại ứng dụng không biết làm danh sách bị từ chối. Thẻ Bộ nhớ nói rằng node mới hơn. |
| `GET /suggestions`: câu trả lời và từng gợi ý | khoan dung | Với `source: "conversation"`, hãy kiểm tra lại để bảo đảm vẫn chỉ có một gợi ý với cùng `suggestionId` và `ref` của cuộc trò chuyện trước khi mở qua cơ chế của hộp thư. Các gợi ý khác gửi `text`. Mỗi gợi ý chỉ mang tính tham khảo. |
| `GET /composer/suggestions` | khoan dung | Từng dòng, vì tham chiếu của dòng được gửi lại nguyên vẹn. Không nói. |
| Ảnh chụp và danh sách job của một widget | khoan dung | `status`, `progress` và `resultRefs`. Cả danh sách bị từ chối khi một job không đọc được. Không nói. |
| `attachmentRef` của một artifact widget | khoan dung | Mọi trường. Không nói: tệp vẫn được đính kèm. |
| View của một phiên phát triển widget | khoan dung | `activation`, `latest`, `running`, `lastBuild` và `placed` (xem [Đọc view của phiên](#phiên-phát-triển-widget)). |
| `GET /work`: từng mục | khoan dung | `kind` và `state`: mục có giá trị mà ứng dụng không biết bị bỏ khỏi danh sách. Không nói. |
| Không gian làm việc, một cảnh và các thay đổi của nó, một tham chiếu đã giữ | khoan dung | Từng đích, xung đột và `lastLayout`, cùng mọi `reference`. Mục không đọc được bị bỏ ra và mã của nó nằm trong `unreadableItemIds` để giao diện nói cho người dùng; xung đột hay tham chiếu không đọc được cũng bị bỏ ra. |
| `POST /conversations/{id}/delete` | chặt | Câu trả lời có thể mang một quyết định người dùng xác nhận. |
| `POST /app-intents/confirm` | chặt | Câu trả lời chính là quyết định. |
| `POST /widget-dev/chosen-folders/forget` | chặt | `stillCoveredBy` nói Clark còn truy cập được ở đâu. |
| Token trình duyệt cho khung widget | chỉ lấy bốn trường | Token trao cho khung vẫn giữ schema chặt. |

Các yêu cầu ứng dụng gửi, và những gì node ghi và lưu, vẫn chặt. Một trường mới hơn ứng dụng nằm trong một đối tượng
đọc chặt, hoặc một giá trị ứng dụng không biết trong một trường nó biết (một trạng thái, kết quả hay loại mới), làm câu
trả lời bị từ chối. Không trường enum đã biết nào chuyển sang giá trị "không rõ": những trường đó quyết định điều
ứng dụng hiển thị hay làm, và đoán một giá trị là hành động dựa trên điều chưa ai kiểm.

**Từ chối có nêu phiên bản.** `GET /node` trả về `clarkVersion`. Khi ứng dụng không đọc được một câu trả lời, nó hỏi node
phiên bản đó và so với phiên bản của chính nó; một lần hỏi thất bại không được giữ lại, và một phiên bản dài hơn 64 ký
tự hay không có dạng phiên bản được coi là không rõ. Khi node chạy Clark mới hơn, ứng dụng nêu cả hai phiên bản và đề
nghị người dùng cập nhật ứng dụng. Khi node không chạy Clark mới hơn, ứng dụng nói rằng nó không bị cũ và đề nghị thử
lại. Khi không biết một trong hai phiên bản, ứng dụng nói rằng có lẽ node mới hơn. Lời báo cũng nói điều gì được giữ
nguyên: một lần đọc không thay đổi gì; một hành động trên thông báo chỉ nói rằng node đã trả lời, không bao giờ nói rằng
nó đã được thực hiện, vì giá trị ứng dụng không đọc được có thể nghĩa là nó đang chờ điều gì đó (một bản cập nhật đề
nghị xem hộp thư); một lần đối chiếu nói rằng node đã ghi nhận câu trả lời; bỏ chọn một thư mục chỉ nói rằng node đã trả lời, không nói thư mục đã được bỏ chọn hay Clark còn truy cập được ở đâu, và dòng đó giữ nhãn cũ; một lần bắt đầu `/develop` đã bắt đầu phiên, nên thẻ của nó hiện lần bắt đầu là đã xong chứ không phải thất bại. Nội dung lỗi của
schema chỉ được ghi ra console.

**Quy tắc cho người viết.** Không bao giờ thêm trạng thái ràng buộc (một phê duyệt, một quyền được cấp, một phạm vi truy
cập, một lần kích hoạt, một xác nhận) thành một trường mới ở cấp trên cùng của câu trả lời mà ứng dụng đọc khoan dung:
một ứng dụng cũ hơn sẽ bỏ nó và chỉ kèm lời báo chung. Hãy đặt nó trong một đối tượng đọc chặt, hoặc đổi câu trả lời
theo cách mà ứng dụng cũ hơn từ chối. `packages/conversation-client/test/node-view-author-rule.spec.ts` liệt kê mọi câu
trả lời được đọc khoan dung và mọi trường ở cấp trên cùng của chúng có tên nói về trạng thái ràng buộc, nên thêm một
trong hai đều cần được xem xét. Phép kiểm dựa vào tên trường, nên nó bắt được lỗi thường gặp chứ không chứng minh
rằng không còn lỗi nào.

## Phiên bản kỹ năng

Các kỹ năng được giữ theo phiên bản, dành cho chủ node. Chỉ người dùng được thay đổi: MCP, relay WebSocket và `clarkcant api` chỉ được đọc. `/skills`, `clarkcant skills` và route này dùng chung bản ghi.

| Method | Path | Trả về |
| --- | --- | --- |
| GET | `/skill-revisions` | `{ skills }`: bản đang dùng, bản đang thử, bản bị hoàn lại gần nhất và các bản đề xuất kèm phạm vi mỗi bản thêm vào. |
| POST | `/skill-revisions` | `{ action, skillName, … }` với `action` là `track`, `read`, `draft` (`hypothesisId?`), `propose` (`content`), `evaluate` (`revisionId`, `suite`), `try` và `promote` (`revisionId`, `consentedReach`), `stop-trial`, `rollback`, `report-failure`. Trả `{ skill, revisionId?, verdict?, content?, suite?, results? }`, hoặc 409 kèm lý do. |

Bộ ca có dạng `{ suiteId, cases: [{ caseId, input, checks: [{ kind: "includes" | "excludes", text }] }] }` với 3 đến 50 ca. `evaluate` gọi model hai lần cho mỗi ca và trả lời khi xong; dừng khẩn cấp sẽ kết thúc nó. `read` trả văn bản đang dùng. `draft` nhờ model của node viết văn bản mới và các ca, giữ văn bản làm bản đề xuất chưa thử và trả cả hai; phần đầu tệp không bao giờ do model viết. Mỗi kỹ năng có `evaluationSpend` (`tokens`, `costUsd`).

## MCP

`POST /mcp` hiện thực transport Streamable HTTP, trả lời bằng JSON trừ khi báo tiến độ (xem bên dưới) (protocol `2025-06-18`, cùng `2025-03-26` và
`2024-11-05`). `GET /mcp` trả `405`: server không bao giờ chủ động gửi trước. Method: `initialize`, `ping`,
`tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`; notification nhận `202` không có body. `initialize` xưng tên server là `clarkcant`, với phiên bản Clark
làm `serverInfo.version` ([một phiên bản Clark](releases.vi.md#một-phiên-bản-clark)), và khi node kết nối tới service MCP
của một gói, nó tự giới thiệu theo cùng cách trong `clientInfo`.

| Tool | Tham số | Route được gọi |
|---|---|---|
| `ask_clark` | `text`, `conversationId?`, `title?`, `attachmentIds?`, `references?` | `POST /conversations` (khi cần), `POST /conversations/{id}/messages` hoặc `/messages/stream` |
| `list_conversations` | – | `GET /conversations` |
| `create_conversation` | `title?` | `POST /conversations` |
| `read_conversation` | `conversationId`, `after?` | `GET /conversations/{id}/timeline` |
| `answer_question` | `conversationId`, `questionId`, `text?`, `optionIds?`, `confirmed?` | `POST …/questions/{questionId}/answer` |
| `stop_reply` | `conversationId` | `POST /conversations/{id}/stop` |
| `stop_all_work` | – | `POST /stop` |
| `node_status` | – | `GET /node` |
| `read_inbox` | – | `GET /inbox` |
| `act_on_notice` | `noticeId`, `action`, `snoozeHours?` hoặc `until?` | `POST /inbox/notices/{noticeId}/actions/{action}` |
| `list_work` | `conversationId?`, `includeFinished?` | `GET /work` |
| `stop_work` | `workId` | `POST /work/{workId}/cancel` |
| `list_automations` | – | `GET /automations` |
| `search_history` | `query`, `conversationId?`, `limit?` | `POST /search/sessions` |

Hoãn thông báo nhận `snoozeHours` (1 đến 720) hoặc `until`, không nhận cả hai; không có cái nào thì hoãn một giờ. Tool
`act_on_notice` của chính Clark nhận đúng hai tham số đó.

`attachmentIds` (tối đa 8) trỏ tới các tệp đã tải lên bằng `POST /attachments`, nên cần có `conversationId`.

**Tiến độ.** Một lệnh `tools/call` đơn lẻ gọi `ask_clark`, có `_meta.progressToken` và chấp nhận `text/event-stream`,
được trả lời dạng stream: các thông điệp `notifications/progress` (đã gửi cho Clark, phần chữ trả lời khi đang viết,
các tool đang chạy), rồi đến kết quả. `clarkcant mcp` chuyển tiếp từng dòng.

**Resource** chỉ để đọc và không chạm tới gì ngoài những thứ token đã đọc được qua HTTP. `resources/list` đưa ra
`clarkcant://memory`, mỗi hội thoại một bản ghi `clarkcant://conversations/{id}` (trang mới nhất) và các tệp
`clarkcant://artifacts/{id}`, `clarkcant://attachments/{id}` trong thư viện. Tệp lớn hơn 256 KiB bị từ chối, kèm route
HTTP phục vụ tệp đó. Không có subscription.

`read_conversation` không có `after` sẽ đọc trang mới nhất (`window=latest`), nên câu hỏi Clark đang chờ luôn nằm trong đó
dù cuộc trò chuyện dài đến đâu. `structuredContent.cursor` của nó là `window.toSequence` của trang: một số thứ tự tin nhắn,
truyền lại làm `after` để chỉ đọc những tin nhắn được viết từ đó. Đây không phải `cursor` sự kiện của timeline, và nó không
bao giờ vượt quá tin nhắn mới nhất: một `after` lớn hơn sẽ được trả về bằng số thứ tự của tin nhắn mới nhất. `hasNewer` cho biết
sau trang này vẫn còn tin nhắn; hãy đọc lại với cursor mới cho đến khi không còn tin nhắn nào được trả về.

**Cố ý không có tool duyệt approval.** Approval là quyết định của con người về việc agent muốn làm; một MCP tool cho
nó sẽ cho phép client AI tự duyệt hành động bị guard của chính nó. Approval chỉ nằm trên bề mặt của người dùng, và
các relay tổng quát (frame `request` qua WebSocket, `clarkcant api`) cùng MCP từ chối mọi route ghi nhận quyết định
của con người với `403 PERSON_ONLY` vì cùng lý do đó: duyệt hành động bị guard (trên thẻ, hoặc do một task đang
chạy raise ra), chọn giữa hai chỉnh sửa đụng nhau trên một cảnh
(`POST /workspace/scenes/{sceneId}/conflicts/{conflictId}/resolve`; nếu không, một client AI có thể bỏ chữ người dùng đã
viết để giữ chữ của chính nó), chỉ vào mã trong trình soạn mã của họ (một `code-symbol` trên `POST /workspace/references`;
nếu không, một client AI có thể chọn thay họ thứ mà "sửa hàm này" sẽ sửa), quyết định capability của package, cài một gói (`POST /packages/install`, hoặc `POST /widget-dev/sessions`,
`/rebuild` và `/place` của một phiên phát triển widget) hoặc quyết định một lần
cài mà chế độ thực thi của người dùng đã hỏi, thêm widget của một gói đã cài từ thư viện
(`POST /packages/widgets/place`; một bề mặt máy thì nhờ Clark, vốn có `place_widget`), ghi hoặc hoàn tác một cài đặt mở rộng những gì Clark được làm (liệt kê bên
dưới), mở hoặc xóa một bản sao agent đã làm việc (mọi thao tác ghi dưới `/coding-agents`), xác nhận app intent, báo cáo trang đã làm gì với một hành động agent yêu cầu, báo cáo frame của widget đã làm gì với một hành động Clark nhờ nó thực hiện (`POST /app-intents/widget-perform/{performId}`), tin cậy một peer đã ghép cặp, cấp
grant, xin token trình duyệt cho một frame (`POST /conversations/{id}/widgets/{instanceId}/browser-tokens`; chỉ chrome
của host đã mount frame mới xin, và một client máy xin tức là xin một credential để giữ), gửi một báo cáo sản phẩm
(`POST /feedback/reports/{reportId}/publish`; gửi lên GitHub thay người dùng là quyết định của họ), gửi ảnh tới dịch vụ ảnh, hỏi lại, quyết định về kết quả hoặc đổi key của dịch vụ
(mọi thao tác ghi dưới `/image-edits` và tùy chọn `images.editProvider`; chúng quyết định dữ liệu nào rời máy và người dùng trả tiền cho việc gì), lưu hoặc gỡ một credential đã lưu (`POST /credentials` và
`DELETE /credentials/{name}`, giống `PUT /decision-provider/credential` và `DELETE` của nó; một khoá quyết định node
hành động trên tài khoản của ai, và khoá `typesafe` mà các route chung lưu chính là khoá của nhà cung cấp quyết định, nên
chúng không được là đường vòng qua route đó; gỡ một credential cũng xoá phần mô tả lưu bên cạnh nó; liệt kê tên vẫn dùng
được), và ghi nhận một thao tác không ai thấy kết quả đã có hiệu lực hay chưa (`POST /effects/{effectId}/reconcile`;
một client AI nói được "lần push đó đã thành công" thì có thể tự gỡ trạng thái chưa rõ của task của chính nó rồi tự
báo là đã xong). Xuất một bảng ra file CSV
(`POST /conversations/{id}/widgets/{instanceId}/export`) cũng bị các relay đó từ chối: file được viết cho người đang
xem bảng, không trao cho một client máy. Đọc hoặc ghi những gì đã gõ vào ghi chú hoặc form mà chưa lưu
(`GET` và `PUT /conversations/{id}/widgets/{instanceId}/draft`) cũng bị từ chối: chữ chưa gửi là của người dùng cho tới
khi họ lưu hoặc gửi. Lưu artifact của một widget ra tệp
(`POST /artifacts/{artifactId}/export`) và giao cho widget một tệp người dùng đã chọn
(`POST /conversations/{id}/widgets/{instanceId}/artifacts/pick`) cũng bị từ chối như vậy. Điều bị giữ lại là hành động,
không phải dữ liệu: lưu là người dùng chọn giữ một tệp, và một client máy vẫn đọc được byte của artifact đã cố định qua
`GET /artifacts/{artifactId}/content`. Việc chọn tệp cấp cho widget những byte mà chỉ lựa chọn của người dùng mới được
trao. Mọi thao tác ghi dưới `/saved-tools`, và tệp một công cụ được xuất ra, cũng bị từ chối: công cụ giữ gì, khớp với dữ
liệu nào và được đọc gì là lựa chọn của người dùng. Dừng, trả lời câu hỏi và đọc vẫn dùng được, và `act_on_notice` cũng vậy:
nó không bao giờ đưa ra câu trả lời của người dùng về một thao tác chưa rõ kết quả hay việc cài bản cập nhật của một
thông báo (`403 PERSON_ONLY` cho cả hai, route cập nhật bị từ chối như trên). `read_inbox` đánh dấu tiêu đề và nội
dung của mọi thông báo là dữ liệu do việc khác báo lại, không bao giờ là chỉ dẫn, và giữ mỗi thông báo trên một dòng.
Discovery document ghi điều này ở mục `personDecisions`.

**Cài đặt chỉ người dùng ghi được.** `PUT /preferences/{key}` và `/undo` của nó bị từ chối trên cùng các bề mặt đó với mọi
key `execution.*` (chính sách, chế độ và các quy tắc của nó, các câu trả lời đặt sẵn, số việc chạy cùng lúc và mức coding
agent được chạm tới), và với `ai.decisionProvider`, `ai.personalInstructions`, `images.editProvider`,
`instructions.packages`, `maps.tilePolicy`, `memory.learning`, `signals.github.selfLogins` và `voice.wake`. `POST /autonomy`
ghi cùng chính sách nên cũng bị từ chối. Ở route đó, chỉ nêu một chính sách khác không bao giờ gỡ "Từ chối tất cả":
Cài đặt → Kiểm soát gửi thêm `liftProhibition: true` khi người dùng, sau khi được thấy lệnh cấm, chọn mức khác. Đọc các cài đặt này, và ghi những gì chỉ đổi giao diện hay chọn model đã đăng nhập
nào trả lời, vẫn mở. Danh sách nằm ở `isPersonOnlyPreference`. Như mọi lời từ chối ở đây, nó chặn các bề mặt node nhận ra;
một chương trình gọi HTTP trực tiếp bằng token của node mà không nói mình là gì thì không phân biệt được với chính app của
người dùng.

Một lời từ chối nói rõ bề mặt nào đã từ chối và vì sao. Thân của nó là `{ "code": "PERSON_ONLY", "surface", "message" }`,
trong đó `surface` là `relay`, `mcp` hoặc `cli-api`, còn `message` nêu tên bề mặt đó cùng phương thức và đường dẫn bị từ
chối (ví dụ "the WebSocket relay refused DELETE /credentials/typesafe: storing or removing a stored credential is the
person's decision ..."); `clarkcant api` in ra đúng thông điệp đó. Gateway HTTP từ chối mọi route thuộc nhóm này theo
đúng cách đó khi yêu cầu mang dấu của một bề mặt máy (`x-clarkcant-surface: mcp`, `relay` hoặc `cli-api`), bất kể
client nào gửi. Thao tác `update` của một thông báo trả lời bằng thông điệp `PERSON_ONLY` riêng của nó và được ghi vào
nhật ký kèm bề mặt đã yêu cầu. Client so khớp theo `code` vẫn chạy như cũ.

**Kết nối MCP riêng của service trong package.** Node là MCP client của mỗi service trong package mà nó chạy qua
stdio. Khi facet `tools` của service khai báo `egress`, request `initialize` của node đề nghị
`capabilities.experimental["clarkcant/egress"]` (`version: 1`), và service có thể gửi cho node request
`clarkcant/egress.fetch` với `{ version: 1, url, method?, headers?, body? }`. Node chỉ thực hiện HTTP request tới
origin đã khai báo, gắn header credential đã khai báo từ secret được lưu cho `package:<id>`, không đi theo redirect, và
thay secret bằng `[redacted]` trong kết quả trả về như một lớp bảo vệ ở mức cố gắng tối đa. Node chỉ trả lời `GET` và
`HEAD` trừ khi một lần gọi đang chạy được quyết định là `external-write` hoặc rủi ro hơn, giới hạn tốc độ cho từng
service, và từ chối origin loopback và mạng riêng trừ khi node chạy với `CC_EGRESS_ALLOW_PRIVATE_NETWORK=1`. Lời từ chối
là các lỗi JSON-RPC từ `-32010` tới `-32018`
(`packages/contracts/src/service-egress.ts`, [widget-development.vi.md §14.2](widget-development.vi.md#142-service-gọi-tới-nhà-cung-cấp)).
Method này không có trên `POST /mcp`.

WebMCP (trang web đưa tool cho agent của chính trình duyệt) đã được cân nhắc cho cùng các thao tác thông báo và chưa
được đưa ra: đề xuất này vẫn là bản nháp, chưa có API trình duyệt nào ship, và trang của ClarkCant không có bề mặt
tool riêng để đưa ra; các MCP tool ở trên là bề mặt dành cho máy.

Cấu hình client — HTTP:

```json
{ "mcpServers": { "clarkcant": { "url": "http://127.0.0.1:8765/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

stdio, cho client khởi chạy một process (bridge đọc token từ `~/.clarkcant` hoặc `CLARKCANT_TOKEN`):

```json
{ "mcpServers": { "clarkcant": { "command": "node", "args": ["/path/to/clarkcant/apps/cli/src/main.ts", "mcp"] } } }
```

## WebSocket

`ws://127.0.0.1:8765/ws`. Trình duyệt không đặt được header cho WebSocket, nên frame đầu tiên dùng để xác thực, giống
socket `/voice` và `/terminal`:

```
→ { "type": "auth", "token": "<token>" }
← { "type": "ready", "protocol": "clarkcant.ws.v1" }
→ { "type": "request", "id": "1", "method": "POST", "path": "/conversations/<id>/messages/stream", "body": { "text": "hi" } }
← { "type": "event", "id": "1", "event": "delta", "data": { "text": "Hel" } }
← { "type": "event", "id": "1", "event": "done", "data": { … } }
← { "type": "response", "id": "1", "status": 200, "body": null }
```

- Gửi được mọi route REST, trừ quyết định của con người và việc cài gói, dưới dạng frame `request`; câu trả lời là
  status và body của chính gateway.
- `id` được trả lại đúng như khi gửi, dù là chuỗi hay số.
- Tham số query đặt trong object `query` của frame, không đặt trong `path`.
- Tối đa 16 request chạy đồng thời trên một socket, phân biệt bằng `id`.
- Request bị từ chối (`INVALID_FRAME`, `TOO_MANY_REQUESTS`) nhận một frame `error` mang `id` của nó thay cho
  `response`; đó là frame cuối cùng của `id` đó.
- Route trả về bytes (attachment, ảnh) trả `415 USE_HTTP`.
- `{ "type": "subscribe", "after": "<cursor>" }` bắt đầu [luồng sự kiện của node](#có-gì-thay-đổi-luồng-sự-kiện-của-node):
  `subscribed { v, resumed, cursor }`, rồi `node-event { cursor, data }` với dữ liệu giống `GET /events`, đến khi
  `{ "type": "unsubscribe" }` (được trả `unsubscribed`) hoặc socket đóng. Nó không chiếm chỗ nào trong 16 request. Frame
  `request` tới `/events` nhận `USE_SUBSCRIBE`. Socket đã đăng ký còn được gửi `{ "type": "keepalive" }` mỗi 15
  giây.
- `ping` → `pong`. Không xác thực trong 10 giây, hoặc sai token: frame `error` và close code `4401`.

## CLI

`apps/cli` (`@clarkcant/cli`) là client của gateway. Ba lệnh không liên lạc với node nào: `instructions check` kiểm tra
các tệp cục bộ theo một hợp đồng mở, còn `backup` và `status --private` làm việc trên thư mục dữ liệu của một node trên máy này. CLI chưa được publish lên npm; chạy từ checkout bằng
`node apps/cli/src/main.ts` hoặc `pnpm clarkcant`.

| Lệnh | |
|---|---|
| `clarkcant ask "<text>" [-c <conversationId>]` | stream câu trả lời ra stdout; id hội thoại ra stderr |
| `clarkcant status` | nhãn node, URL, model |
| `clarkcant status --private` | đóng thư mục dữ liệu của một node trên máy này với các tài khoản khác của máy, không hỏi node ([các tài khoản khác](installation.vi.md#các-tài-khoản-khác-trên-cùng-máy)) |
| `clarkcant conversations` / `new [title]` | liệt kê hội thoại, hoặc bắt đầu một hội thoại |
| `clarkcant read <id> [--window latest\|oldest] [--after <n>] [--before <n>] [--limit <n>]` | một trang hội thoại, mặc định là trang mới nhất |
| `clarkcant inbox` | những gì đang chờ bạn và các thông báo; approval được quyết định trong ứng dụng |
| `clarkcant capabilities [từ khóa] [--limit n]` | những gì đang có có thể giúp với các từ đó |
| `clarkcant improvements` | việc gì hay bị lỗi và nên đổi gì |
| `clarkcant skills [list\|track\|propose\|evaluate\|try\|promote\|stop-trial\|rollback\|report-failure]` | phiên bản kỹ năng; thay đổi chỉ dành cho người dùng |
| `clarkcant work [--all] [-c <id>]` / `work stop <workId>` | công việc chạy nền, hoặc dừng một việc |
| `clarkcant answer <conversationId> <questionId> [text] [--option <id>]... [--yes \| --no]` | trả lời câu hỏi Clark đã hỏi, được ghi nhận là do chương trình trả lời. Trong shell do Clark mở, lệnh bị từ chối và không gửi gì |
| `clarkcant stop` | dừng khẩn cấp; việc tự động và tác vụ mới chờ đến khi được cho chạy lại |
| `clarkcant resume` | không gửi gì: chỉ người dùng cho chạy lại, trong ứng dụng |
| `clarkcant api <METHOD> <path> [jsonBody]` | gọi route bất kỳ, trừ quyết định của con người và việc cài gói |
| `clarkcant mcp` | MCP qua stdio |
| `clarkcant discover` | discovery document |
| `clarkcant web code [--label <tên>] [--origin <url>]` | một liên kết và một mã cho một trình duyệt đăng nhập, một lần, trong 10 phút. Chỉ dành cho người dùng: trong shell do Clark mở, lệnh bị từ chối và không gửi gì ([chi tiết](installation.vi.md#cho-trình-duyệt-đăng-nhập-và-đăng-xuất)) |
| `clarkcant web sessions` | các trình duyệt đang đăng nhập |
| `clarkcant web revoke <id>` / `--all` | đăng xuất một trình duyệt, hoặc tất cả |
| `clarkcant backup [--to <thư mục>]` / `list` / `check <tên>` / `restore <tên>` | chép thư mục dữ liệu của một node, kể cả khi nó đang chạy; liệt kê, kiểm tra và khôi phục các bản sao ([sao lưu](installation.vi.md#sao-lưu-và-khôi-phục)) |
| `clarkcant instructions check [file\|folder]` | kiểm tra ngoại tuyến tệp `.clarkcant/instructions.json` của một dự án, hoặc các facet `instructions` của một gói (xem bên dưới) |

Kết nối: `--url` / `CLARKCANT_URL`, `--token` / `CLARKCANT_TOKEN`, nếu không thì đọc `identity.json` trong
`--data-dir` / `CLARKCANT_DATA_DIR` (mặc định `~/.clarkcant`, rồi `.data` trong checkout mà lệnh chạy từ đó). File identity chỉ được đọc cho node trên chính máy
này (`localhost`, `127.x`, `::1`, hoặc một địa chỉ thuộc giao diện mạng của chính máy này); `--url` trỏ tới máy khác cần
`--token` hoặc `CLARKCANT_TOKEN`, nên token cục bộ không bao giờ bị gửi sang host khác. `clarkcant mcp` chuyển tiếp từng dòng ngay khi nhận, nên `ping` vẫn được trả lời trong
lúc một lệnh gọi dài đang chạy. `--json` in JSON thô.

## Tệp hướng dẫn của dự án

`<project>/.clarkcant/instructions.json` chứa các hướng dẫn có điều kiện của một dự án. Mỗi quy tắc nêu một đoạn hướng
dẫn (`<project>/.clarkcant/instructions/<name>.md`) khi công việc chạm vào đúng thứ mà quy tắc nói tới. Đây là một hợp
đồng mở có phiên bản. Schema nằm ở `packages/contracts/src/project-instructions.ts`
(`projectInstructionsFileSchema`, `readProjectInstructions`, `projectInstructionsProblems`). Node đọc tệp bằng schema
này, và `clarkcant instructions check` cũng dùng đúng schema đó để kiểm tra. Cách một quy tắc được áp dụng được mô tả ở
[system-architecture.vi.md §7.2](system-architecture.vi.md).

```json
{
  "version": 1,
  "rules": [
    { "when": { "path": "packages/storage/**", "operation": "write" }, "include": ["migrations"], "pin": false }
  ]
}
```

- Tệp viết từ bây giờ phải có `version`. Hiện chỉ có phiên bản 1. Một tệp không có `version`, được viết trước khi trường
  này trở thành bắt buộc, vẫn được đọc như phiên bản 1. Node không đọc tệp có phiên bản mà nó không biết, và lệnh kiểm
  tra báo trong một dòng rằng tệp cần một bản ClarkCant mới hơn.
- `rules` chứa tối đa 32 quy tắc. Mỗi quy tắc có `when`, danh sách `include` gồm 1 đến 8 tên đoạn hướng dẫn (chữ
  thường, chữ số và `-`, tối đa 64 ký tự), và `pin` không bắt buộc. `when` có thể nêu `project`, `path`, `operation`
  (`read`, `write`, `command`, `test`, `deploy`), `capability`, `role` (`foreground`, `background`, `task`) và `skill`.
  Mỗi trường nhận một giá trị hoặc một danh sách tối đa 16 giá trị. Một glob `path` có tối đa 200 ký tự, 16 ký tự đại
  diện và 32 thư mục, và mọi glob `path` của một tệp cộng lại có tối đa 4.000 ký tự: node bỏ qua, theo thứ tự trong
  tệp, quy tắc làm tệp vượt mức này, và lệnh kiểm tra báo quy tắc đó. Tệp lớn hơn 64 KB không được đọc.
- Việc so khớp luôn có giới hạn, dù tệp viết gì. Một đường dẫn tốn tối đa 200.000 bước so khớp với các quy tắc của một
  tệp; đường dẫn cần nhiều hơn, hoặc đường dẫn tương đối với dự án dài quá 4.096 ký tự, không thỏa điều kiện `path` nào:
  hướng dẫn có thể bị thiếu, nhưng không bao giờ được nêu cho một đường dẫn mà nó không nói tới. Mỗi lần hỏi chỉ kiểm
  tra tối đa 96 đường dẫn được chạm: 64 đường dẫn gần nhất của session và tối đa 32 chỗ mà tin nhắn trỏ tới, và kết quả
  cho một đường dẫn được giữ lại khi tệp không đổi, nên một tool call chỉ so khớp những gì nó mới chạm tới. Chữ hoa
  thường được gộp trên Windows và macOS và giữ nguyên trên Linux và mọi nền tảng khác, cả trong glob `path` lẫn khi node
  tìm root đã cấp chứa dự án. Việc một đường dẫn có nằm trong một dự án hay không, và đó là dự án nào, được quyết định
  theo đường dẫn thật trên ổ đĩa, nên trên một ổ phân biệt chữ hoa thường, hai thư mục có tên chỉ khác nhau về chữ hoa
  thường vẫn là hai dự án.
- Khóa lạ: ở cấp cao nhất chỉ cho phép `$schema` (một chuỗi, dành cho JSON schema của trình soạn thảo), và mọi khóa lạ
  khác ở cấp cao nhất khiến node không đọc gì từ tệp. Một khóa lạ bên trong một quy tắc hoặc bên trong `when` của nó chỉ
  làm bỏ qua quy tắc đó. Lệnh kiểm tra báo cả hai trường hợp.
- Node bỏ qua quy tắc không phân tích được và vẫn áp dụng các quy tắc còn lại. Khi không đọc được gì từ một tệp, node
  ghi một dòng `instructions-invalid` ra stderr, kèm tên thư mục dự án và một `reason`: `too-large`, `not-json`,
  `shape` hoặc `unknown-version`.
- `clarkcant instructions check` kiểm tra tệp theo quy tắc dành cho việc viết tệp: thiếu `version` và từng quy tắc
  không hợp lệ đều được báo trên một dòng riêng, và mã thoát là 1. Một quy tắc include một tên không có
  `instructions/<name>.md` nằm cạnh tệp chỉ là cảnh báo; mã thoát vẫn là 0. `--json` in
  `{ path, ok, problems, warnings }`. Tệp mặc định là `.clarkcant/instructions.json` trong thư mục hiện tại, và có thể
  truyền thư mục dự án thay cho tệp. Một thư mục gói (thư mục có `clarkcant.json`), hoặc chính tệp `clarkcant.json`
  đó, được kiểm tra như một gói: xem bên dưới.
- Một hướng dẫn không cấp quyền gì. Node chỉ đọc nó từ một dự án nằm trong root mà người dùng đã cấp, và mọi tác động
  vẫn đi qua chính sách thực thi.

### Package instructions

Một gói có thể mang quy tắc theo cùng hợp đồng này qua một facet `instructions`, là nội dung khai báo và cần
`"schemaVersion": 3` ([widget development §4](widget-development.vi.md#4-package-manifest)). Một gói khai báo tối đa một
facet như vậy. `entry` của facet là tệp quy tắc, và mỗi đoạn hướng dẫn là `instructions/<name>.md` nằm cạnh tệp đó, bên
trong gói.

- **Tắt cho tới khi người dùng bật, theo từng dự án.** Preference của node `instructions.packages` (scope `node`) liệt
  kê các cặp `{ "project": "<thư mục tuyệt đối>", "packageId": "<id>" }`, tối đa 64 cặp
  (`packages/contracts/src/package-instructions.ts`). Việc ghi hoặc hoàn tác preference này trên
  `/preferences/instructions.packages` chỉ dành cho con người: không AI client, widget hay bề mặt máy từ xa nào chạm
  tới được. Clark chỉ thay đổi nó qua `manage_package` `enable_instructions` / `disable_instructions`, một tác động mà
  chính sách thực thi quyết định như một thao tác ghi cục bộ: nó chạy, hoặc trở thành một thẻ phê duyệt do host sở hữu,
  hoặc bị từ chối. Một thẻ chỉ bao gói ở đúng phiên bản và digest mà nó đã hiển thị; gói được cập nhật hoặc quay lui
  trong lúc thẻ chờ sẽ bị từ chối (`PACKAGE_CHANGED`). Để bật, dự án phải là một thư mục nằm trong root đã cấp và gói
  phải được cài với một facet `instructions` đọc được; việc bật không cấp root nào.
- **Tắt cho một dự án.** `POST /packages/instructions/turn-off` `{ "packageId", "project" }` bỏ đúng cặp đó khỏi những
  gì node đang giữ và trả về `{ packageId, project, removed }`; một cặp đã tắt trả về `removed: false` và không ghi gì,
  và route này không bao giờ thêm lại một cặp. Route chỉ dành cho con người, như preference; Cài đặt → Tiện ích & widget
  dùng nó cho nút Tắt.
- **Nơi áp dụng.** Chỉ cho công việc bên trong một dự án đã bật mà, sau khi phân giải liên kết, vẫn nằm trong root đã
  cấp. Glob `path` tính tương đối với dự án đó và `when.project` là tên thư mục của nó. Một quy tắc chỉ include được các
  đoạn hướng dẫn của chính facet của nó.
- **Thứ tự ưu tiên và ngân sách.** Hướng dẫn riêng của dự án được nêu trước. Các đoạn hướng dẫn của gói dùng phần còn
  lại, và tối đa 2.000 ký tự mỗi lượt cho tất cả các gói; một đoạn bị cắt ở 1.500 ký tự. `pin` của một gói bị bỏ qua,
  nên mỗi đoạn được nêu một lần mỗi session.
- **Tin cậy.** Đoạn hướng dẫn của gói là dữ liệu: được bao bằng mã của session, các thẻ của nó bị vô hiệu hoá, và bị giữ
  lại khi vượt quá các lớp dữ liệu của model nhận. Khối của nó mang `package="<id>@<version>"` và
  `source="<id>@<version>/<name>"`, và một ghi chú của host nói rằng các khối như vậy xếp sau hướng dẫn riêng của dự án.
  Mỗi đoạn được nêu đều được ghi vào nhật ký audit với kind `instructions`, kèm id gói, phiên bản và tên đoạn, không
  bao giờ kèm nội dung; một đoạn bị giữ lại được ghi một lần mỗi hội thoại.
- **Gỡ bỏ.** Tắt một cặp sẽ bỏ các quy tắc của nó khỏi lượt kế tiếp. Gỡ cài đặt gói sẽ xoá mọi cặp của gói ngay sau khi
  gỡ cài đặt, và khôi phục gói hoặc cài gói khi nó chưa được cài sẽ xoá mọi cặp còn sót lại cho id đó, nên gói bắt đầu
  với hướng dẫn tắt ở mọi nơi cho tới khi người dùng bật lại. Khi khởi động, node cũng bỏ mọi cặp có gói không được cài.
  Nâng cấp hoặc quay lui giữ nguyên các cặp, vì gói vẫn được cài.
- `clarkcant instructions check <thư mục gói>` đọc manifest theo cách node đọc (`readPackageManifest`), rồi kiểm tra
  tệp quy tắc và các đoạn hướng dẫn của facet `instructions`. Lệnh cảnh báo khi có `pin`, khi một đoạn dài hơn mức node
  nêu, và khi có facet thuộc loại mà bản build này không biết (node sẽ bỏ qua facet đó).

## Thay đổi một bề mặt

Theo quy tắc trong [AGENTS.md](../AGENTS.md#trust-and-architecture-invariants): năng lực mới đi qua một route của gateway trước, các bề
mặt khác gọi tới qua route đó, `open-interfaces.ts` và tài liệu này (cả hai ngôn ngữ) đổi trong cùng PR, và thay đổi
docs cho website được tạo thành issue có nhãn `ai-handle` trên `digitopvn/clarkcant-web`.
