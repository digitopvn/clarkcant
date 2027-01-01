# Nền tảng agent thích ứng — kiến trúc mục tiêu

> [English](adaptive-substrate.md) (mặc định) · Tiếng Việt

**Ngày:** 06/10/2026 · **Trạng thái:** kiến trúc mục tiêu, **phần lớn chưa ship**. Chủ sở hữu: epic [#507](https://github.com/digitopvn/clarkcant/issues/507). Hiện có các typed contract liệt kê ở §9 và một chỗ dùng đầu tiên của các contract về runtime: người dùng giao việc được cho Claude Code hoặc Codex cài trên node ([§4](#4-agent-runtime-fabric)). Ngoài ra chưa có hành vi nào trong tài liệu này dùng được. [system-architecture.vi.md](system-architecture.vi.md) cùng [sơ đồ](system-architecture.png) mô tả những gì đang chạy; khi tài liệu này và một trong hai tài liệu đó khác nhau về hiện trạng, các tài liệu đó được ưu tiên.

## 1. Vì sao

Model, agent runtime và công cụ tiến bộ nhanh hơn tốc độ ClarkCant tự xây lại chúng. Clark nên giỏi lên bằng cách **tìm, kết nối, điều phối và thay thế** những năng lực tốt nhất đang có, chứ không phải tự sở hữu thêm mọi năng lực. Epic [#507](https://github.com/digitopvn/clarkcant/issues/507) phát biểu điều này là "own the intent, not the implementation" (nắm ý định, không ôm phần hiện thực), và PR [#506](https://github.com/digitopvn/clarkcant/pull/506) đề xuất đưa nó vào triết lý sản phẩm dưới tiêu đề "Built for stronger models and better tools"; tài liệu này biến nó thành kiến trúc mục tiêu, dù cách diễn đạt đó có được merge hay không.

Mô hình phía người dùng không đổi: **một Clark, một cuộc hội thoại.** Runtime, session, provider, nguồn khám phá, signal, lịch chạy và package generation vẫn là chi tiết triển khai, chỉ hiện ra như chi tiết kỹ thuật khi có người hỏi.

## 2. Lõi tối thiểu, trí tuệ thay thế được

Code chuyên biệt phía host chỉ hợp lý khi nó sở hữu điều mà không thể tin model tự bảo đảm: quyền hạn, bảo mật, trạng thái tất định, độ bền, idempotency, cô lập, phục hồi, khả năng tương tác giao thức, khả năng quan sát, bằng chứng, hoặc UX và hiệu năng then chốt.

| Lõi Clark luôn giữ thẩm quyền về | Thay thế được sau một contract |
|---|---|
| Danh tính principal và node | Model và provider |
| Ý định người dùng, danh tính Task và Run | Planner và bộ suy luận |
| Grant và quyền sở hữu tài nguyên | Jev / decision provider |
| Secret và credential | Chiến lược ngữ cảnh và xếp hạng |
| Execution policy và đồng ý mở rộng phạm vi | Model router |
| Effect ledger và reconciliation | Agent runtime |
| Trạng thái bền vững, Signal và persistent intent | Bộ đánh giá |
| Package generation và rollback | Provider năng lực và khám phá |
| Artifact | Phần triển khai MCP / API / CLI |
| Stop và huỷ | Driver trình duyệt và máy tính |
| Audit, provenance và bằng chứng; phục hồi | Phần triển khai skill |
| Mô hình hội thoại phía người dùng | Marketplace và provider tìm kiếm |

Model có thể quyết định; host kiểm chứng. Runtime có thể thực thi; Clark giữ quyền hạn và ngữ nghĩa kết quả. Marketplace có thể gợi ý; runtime cục bộ kiểm chứng artifact và grant. Agent có thể tự nhận thành công; bằng chứng mới quyết định Clark Task có thành công hay không.

## 3. Hình dạng

```text
Người dùng ─▶ Clark (một hội thoại) ─▶ ý định ─▶ planner (thay thế được)
                                                    │
                                          capability resolver
                                                    │
                                  resource & capability graph
                 (đã cấp · cục bộ · runtime · peer · package · directory · endpoint · Internet)
                                                    │
                                     có sẵn trong grant hiện có?
                                       có │             │ không
                                          │   khám phá → reach-expansion plan → một lần đồng ý
                                          └──────┬──────┘
                                     Clark Task / Run (một execution owner)
                                                 │
                                        agent runtime fabric
                                                 │
                                         effect + bằng chứng
                                   ┌─────────────┴─────────────┐
                          hội thoại / delivery          improvement observer
                                                                 │
                                                    giả thuyết → skill evolution

Timer · webhook · signal source · kênh · peer ─▶ persistent intent ─▶ cùng Clark Task / Run đó
```

Chỉ có đúng một scheduler, một hệ effect và một vòng đời task. Việc nền và việc định kỳ đi vào cùng đường Task/Run như một yêu cầu của người dùng.

### Vị trí trong sơ đồ hiện tại

Không thêm tầng nào vào [system-architecture.png](system-architecture.png). Runtime fabric tổng quát hoá "Pi Session" và "Worker Management" trong tầng Core Runtime; capability graph mở rộng "Capability Registry"; các discovery provider lấy dữ liệu từ tầng Ecosystem (Package Manager, Marketplace); reach-expansion gate là một phần của Jev/policy; delivery và improvement observer nằm cạnh timeline hội thoại. Khi runtime fabric ship, ô "Pi Session" trong sơ đồ nên đổi sang một nhãn trung lập với runtime.

## 4. Agent runtime fabric

Clark chạy việc qua nhiều agent runtime — runtime đi kèm và các coding agent cài trên node — mà không giả định chúng ngang nhau. Phần đang chạy cho agent đã cài được mô tả ở [system-architecture.vi.md §7.3](system-architecture.vi.md); tham gia hoặc quan sát một session Clark không khởi chạy, runtime trên node khác và tự chọn runtime khi người dùng không nêu tên vẫn là mục tiêu.

- Mỗi runtime được mô tả bằng một `RuntimeDescriptor`: id mờ của Clark, tên hiển thị chỉ là dữ liệu, node chứa nó, cách Clark tích hợp, và một bản ghi `RuntimeFeatures`. Mỗi đặc tính (spawn, attach, observe, resume, fork, steer, stop, event stream, session history, model catalogue, model switching, usage, provider quota, kiểm kê extension/skill/MCP, host approval bridge) được trả lời độc lập là `supported`, `unsupported` hoặc `unknown`. `unknown` không bao giờ được coi là hỗ trợ.
- Thứ tự ưu tiên tích hợp, có cấu trúc nhất trước: native SDK, native protocol (RPC / app server), CLI có cấu trúc, đọc session đã lưu, đọc terminal chỉ khi không còn cách nào khác.
- Quyền hạn trên session là tường minh: `managed` (Clark khởi chạy), `attached` (tham gia qua giao thức điều khiển của runtime), `observed` (đọc có giới hạn, không điều khiển). Một file session vừa được ghi là lịch sử, không phải bằng chứng session còn sống.
- **Mỗi Clark Run chỉ có một execution backend sở hữu.** Fabric tổng quát hoá seam backend của [#402](https://github.com/digitopvn/clarkcant/issues/402); nó không thêm process manager hay recovery stack cho từng runtime. Mọi việc về vòng đời phải chờ ngữ nghĩa sở hữu backend của #402.

## 5. Năng lực: graph, khoảng trống và phạm vi

**Resource & capability graph.** Một mô hình do host sở hữu cho mọi thứ Clark có thể dùng: capability và package đã cài, project và tài nguyên của máy, plugin/skill/MCP server do runtime cung cấp, tóm tắt năng lực của peer ([#264](https://github.com/digitopvn/clarkcant/issues/264)), danh mục directory và Marketplace ([#194](https://github.com/digitopvn/clarkcant/issues/194)), endpoint đã biết và kết quả Internet. "Graph" là mô hình miền; SQLite cùng typed provider là đủ. Main agent hỏi một câu — "cái gì giúp được việc X?" — thay vì gọi một tool tìm kiếm cho mỗi provider.

**Đọc lại lần chạy của agent ([#527](https://github.com/digitopvn/clarkcant/issues/527)):** tool `read_agent_runs` trả lời một coding agent do node này chạy đã được giao gì, làm gì, nói gì và đổi gì, chỉ từ các lần chạy node đã ghi lại. Mỗi dòng nêu lần chạy, và entry nếu có; văn bản được che bí mật; dòng nhạy cảm hơn mức model đang đọc được nhận thì bị giữ lại và được đếm; và nội dung được trình bày là báo cáo của agent, chưa kiểm chứng và không phải chỉ thị. Transcript của phiên không do Clark khởi động không được đọc.

**Đã có đến nay:** bản kiểm kê chỉ đọc gồm capability đã đăng ký, tool của node, package đã cài cùng MCP server của chúng, skill và extension của pi, coding agent đã cài, những gì các agent đó tự khai về skill, extension và MCP server của chúng (qua contract của adapter; chưa adapter nào đang phát hành khai điều này), project trong thư mục được phép, tóm tắt của peer và danh mục của các thư mục package đã cấu hình (Marketplace và thư mục riêng), tính từ các bản ghi và phép dò sẵn có (`find_capabilities`, `/capabilities`, `GET /capabilities/graph`; [open-interfaces.vi.md](open-interfaces.vi.md)). Các tài nguyên khác của máy, dò CLI cục bộ, kiểm kê từ các adapter coding agent đang phát hành, endpoint và Internet vẫn là mục tiêu, cũng như quan hệ và index được lưu.

**Khám phá bên ngoài: kiểm tra trực tiếp vẫn còn mở (cổng bên ngoài, [#523](https://github.com/digitopvn/clarkcant/issues/523)).** Khám phá qua directory mới được test với registry giả chạy cục bộ. Các kiểm tra trực tiếp sau cần dịch vụ hoặc tài khoản ngoài repository và chưa được chạy: directory hoặc registry được host trên mạng công cộng, phân giải git tag, branch hay dải phiên bản trên registry thật, provider tìm kiếm Internet, và hành trình Marketplace ([#194](https://github.com/digitopvn/clarkcant/issues/194), [#451](https://github.com/digitopvn/clarkcant/issues/451)). Một candidate không đến từ node này hiển thị nguồn gốc và mức độ tin cậy, trên thẻ `/capabilities` cũng như trong tool của model.

**Candidate không bao giờ cấp quyền.** Một `CapabilityCandidate` mang provenance (provider, nguồn gốc, độ tin cậy: `verified`, `publisher-claimed` hoặc `unverified`) và dữ kiện để xếp hạng, nhưng không có trường nào cấp quyền, bật hay cài đặt. Nó chỉ có thể được thu nhận ở dạng kiểm chứng được: package chính xác (đường dẫn cục bộ tuyệt đối đã chuẩn hóa, git qua https tại một commit id đầy đủ, version registry chính xác), artifact có digest, version chính xác của một package có tên từ một package manager đã biết, MCP/WebMCP endpoint đã biết hoặc tài liệu OpenAPI. Tag, branch và khoảng version được discovery provider phân giải thành dạng chính xác trước khi candidate được đưa ra, nên một tham chiếu sai dạng hoặc thay đổi theo thời gian bị từ chối, không bao giờ được làm theo. Không có dạng nào cho "chạy lệnh này", nên `curl … | sudo bash` từ một trang web không thể thành cách thu nhận.

**Khoảng trống năng lực, tò mò có giới hạn.** Thiếu một năng lực là khoảng trống cần giải, không phải ngõ cụt. Việc giải đi từ ít phạm vi mới nhất đến nhiều nhất — đã cấp, cục bộ, runtime đã cài, node đã ghép cặp, package đã cài, directory, endpoint đã biết, Internet — và sau độ phù hợp thì ưu tiên: đã có sẵn, không cần credential mới, không cần cài, phạm vi filesystem/mạng/dữ liệu nhỏ hơn, provenance mạnh hơn, tương thích, chi phí, độ trễ. Việc khám phá chỉ bắt đầu khi có lý do (thiếu năng lực, cách làm thất bại, độ tin cậy thấp, runtime không sẵn sàng, kết quả chưa đủ, người dùng yêu cầu, khoảng trống lặp lại, standing intent) và bị giới hạn bởi ngân sách (thời gian, số provider, số candidate, token, chi phí, nguồn xa nhất). Khám phá thường trực là một standing intent do người dùng thiết lập, không bao giờ là một crawler vô hình.

**Reach-expansion gate.** *Tự chủ trong phạm vi đã cấp; xin đồng ý rõ ràng trước khi mở rộng.* Khi lấp khoảng trống cần phạm vi mới — một thư mục mới trên máy, cài hoặc bật code, kết nối server hay tài khoản, origin mạng hay bên nhận dữ liệu mới, quyền mới cho runtime hoặc node khác — mọi bước được gom vào một `ReachExpansionPlan`: mục tiêu, lựa chọn khuyến nghị và các phương án thay thế thực sự, các bước của từng lựa chọn, phạm vi filesystem (đường dẫn tuyệt đối, mỗi đường dẫn trên một node xác định), origin mạng, bên nhận dữ liệu (một origin, một đích trong một connection, hoặc một principal — không bao giờ là văn bản tự do), credential (theo tên, không bao giờ theo giá trị), grant cho runtime/node và trust lane, các năng lực mà lựa chọn cung cấp (để trống khi listing của package không nêu), cùng các phạm vi đồng ý được đưa ra (`once`, `task`, `standing`). Lựa chọn có bước cài đặt phải nêu nguồn kiểm chứng được. Sự đồng ý gắn với những gì đã được trình bày: nguồn và nơi chạy, các năng lực cung cấp, loại bước, trust lane và từng mục phạm vi. Yêu cầu sau thêm loại bước, năng lực hay phạm vi là một câu hỏi mới; yêu cầu nằm trong đó thì đã được bao. `once` chỉ bao một plan (việc dùng hết nó là trách nhiệm của nơi lưu sự đồng ý), `task` một task, còn `standing` bao cùng nguồn kiểm chứng được tại cùng nơi chạy kể cả khi discovery sau này gán cho nó một candidate id khác; nếu không có nguồn, nó vẫn gắn với candidate. Phép so chứa thư mục chỉ dựa trên văn bản, nên phần thực thi phải phân giải liên kết trên node trước khi so. Có cần hỏi hay không vẫn do Jev/policy quyết. Sau khi được đồng ý, host thu nhận qua các đường install/connection hiện có, kiểm chứng năng lực, rồi tiếp tục task ban đầu mà người dùng không phải nói lại.

**Phần cổng đã ship:** một đường duy nhất là thêm package từ thư mục. Khi một việc thiếu năng lực, tool `request_capability` của agent nêu thứ đã dùng được và không hỏi gì. Tool cũng không hỏi khi có thứ đã cài trên node này khớp nhu cầu nhưng còn thiếu đăng nhập hoặc quyền: nó nêu thứ đó và điều còn thiếu, và agent truyền `packageId` nếu không cái nào dùng được. Nếu không có, host khuyến nghị listing có phạm vi nhỏ nhất (không cần credential mới, rồi tới trust lane, rồi ít origin hơn, rồi khớp nhu cầu hơn) và hỏi một lần, dưới dạng câu hỏi cài đặt trong hộp thư, ở mọi chế độ thực thi trừ khi policy từ chối cài. Câu hỏi hiện phạm vi của listing và mục tiêu, được trích nguyên văn và ghi rõ là lời của Clark. Lời đồng ý chỉ cho đúng lần cài đó trừ khi người dùng chọn khác (bên dưới); nếu listing sau đó đổi phạm vi với tới, kể cả scope và mục đích, câu hỏi được đóng lại và có thể hỏi lại. Package người dùng đã từ chối sẽ không được hỏi lại trong cuộc trò chuyện đó, còn câu hỏi bị bỏ ngỏ thì không hỏi lại cho tới khi họ nói điều gì mới. Cuộc trò chuyện cũng đi tiếp khi câu hỏi hết hạn; đang dừng khẩn cấp thì câu trả lời được ghi vào đó và không lượt nào bắt đầu. Host cài qua đường sẵn có, kiểm tra package đang hoạt động và năng lực dùng được, rồi tiếp tục cuộc trò chuyện; nếu người dùng từ chối hoặc cài hỏng, cuộc trò chuyện vẫn tiếp tục và nói đúng như vậy. Mỗi cuộc trò chuyện chỉ chờ một câu hỏi như vậy tại một thời điểm, và model, widget hay bề mặt máy đều không trả lời được.

Thẻ đưa ra tối đa ba listing khác cũng đáp ứng được để người dùng chọn; mỗi lựa chọn được ghim theo đúng listing lúc hỏi. Thẻ nêu các bước mà lời đồng ý bao gồm: cài đặt, cho package dùng các năng lực nó xin (chỉ hiện khi tệp của package đã có trên node, tức nguồn cục bộ; được cấp bằng chính lời đồng ý đó), và phần đăng nhập hoặc khóa người dùng vẫn tự nhập. Người dùng có thể cho lời đồng ý có hiệu lực với task đang đỗ hoặc thành sở thích thường trực (không bao giờ với code chạy không cô lập): khoảng trống sau này chỉ được cài mà không hỏi khi đúng cùng byte từ cùng nguồn, không với tới và không cung cấp thêm gì, và execution policy vẫn hỏi hoặc từ chối ở chỗ nó vốn làm vậy. Các quyền thường trực được liệt kê trong hộp thư và thu hồi được (`GET /packages/consents`, `POST /packages/consents/{id}/revoke`); widget, model hay bề mặt máy không tạo ra được quyền nào. Task nền đỗ vì thiếu một năng lực mà package trong danh mục cung cấp sẽ đặt cùng câu hỏi đó trong vòng một phút và chạy khi năng lực dùng được; task do node đã ghép cặp giao sang thì không. Bằng giọng nói, câu hỏi do một lượt nói đặt ra được đọc lên và câu trả lời đồng ý hay không bằng lời sẽ quyết định, cho lựa chọn khuyến nghị và chỉ lần này.

**Chưa ship:** cưỡng chế phạm vi thư mục, tự kết nối tài khoản như một bước (đăng nhập nhà cung cấp vẫn là của người dùng), tên năng lực của listing git và npm trước khi tải về, và các tác nhân phát hiện khoảng trống khác ngoài thiếu năng lực. Năng lực mà policy hỏi mà câu hỏi không nêu vẫn là một câu hỏi riêng.

## 6. Việc định kỳ, signal và delivery

- **Standing intent v2** tái sử dụng lõi Signal → Intent → Effect của [#197](https://github.com/digitopvn/clarkcant/issues/197). Lịch chạy chuyển sang dạng lịch tất định (RRULE cùng timezone, giới hạn đầu cuối, xử lý lần lỡ tường minh); ngôn ngữ tự nhiên được biên dịch sang dạng đó một lần.
- **Execution envelope.** Việc của một standing intent bị giới hạn bởi một `ExecutionEnvelope`: thư mục khi thật sự có thư mục, capability, kết nối tài khoản, effect được phép, data class, ràng buộc executor (node và đặc tính runtime cần có, không bao giờ là tên runtime), ngân sách và đích delivery. "Tóm tắt email quan trọng mỗi sáng" không cần thư mục giả. Một run, lần thử lại hay delegation bắt đầu từ một envelope có thể thu hẹp nó, không bao giờ mở rộng. Một việc định kỳ không đụng tới thư mục nào có thể được giao các năng lực của package đã cài thay cho thư mục (`create_automation` với `capabilities`, tối đa 8, chỉ loại request/response, chạy trên node này). Worker của nó nhận một công cụ cho mỗi năng lực và không có gì trên đĩa; mỗi lần gọi được đối chiếu với envelope và đi qua cổng policy của node ở chế độ không người trực, nên việc policy sẽ hỏi thì bị từ chối và không có thẻ nào được tạo. Lần gọi làm thay đổi gì đó được ghi vào sổ effect của task. Tài khoản được dùng thông qua các năng lực đang giữ chúng.
- **Signal source** trở thành một package facet chỉ nhận, kiểm chứng và chuẩn hoá thành Signal; dedupe, matching, retry, tạo Task và phục hồi vẫn ở lõi.
- **Delivery router.** Một notice hoặc kết quả chuẩn được định tuyến tới hội thoại, Inbox, thông báo hệ điều hành, web push hoặc một kênh bên ngoài ([#199](https://github.com/digitopvn/clarkcant/issues/199)). Gửi tới một kênh là effect `communication`, và một kênh đã kết nối chỉ dùng được cho standing intent khi envelope của nó nêu tên kênh đó. Phần đã phát hành ([#526](https://github.com/digitopvn/clarkcant/issues/526)): đích là kênh, với một dòng trạng thái (chưa có adapter nhà cung cấp nào), và đích `inbox` thu hẹp những lần thành công và lời nhắc nào có mục trong Inbox; hội thoại luôn nhận kết quả (xem [system-architecture.vi.md](system-architecture.vi.md)).

## 7. Ngữ cảnh và UX điều phối

Main Clark giữ một `RuntimeSessionSynopsis` có giới hạn cho mỗi session runtime (quyền hạn, trạng thái và nơi đọc được trạng thái, mục tiêu, task, usage, quota, kết quả gần nhất, artifact, data class), mặc định không bao giờ là transcript. Context planner của [#433](https://github.com/digitopvn/clarkcant/issues/433) quyết định khi nào một session có liên quan và nạp chi tiết đã che dữ liệu nhạy cảm theo nhu cầu. Việc song song hiện ra như một mini app Work Plan tạm thời mô tả công việc, không mô tả runtime; định danh runtime, model và session là chi tiết kỹ thuật chỉ hiện khi cần.

## 8. Tự cải thiện

- **Improvement observer** đọc bằng chứng quan sát được (kết quả, lần người dùng sửa, lỗi, fallback, retry, phê duyệt lặp lại, effect không rõ, thiếu ngữ cảnh, chi phí/độ trễ bất thường), không bao giờ đọc suy luận ẩn, và chỉ đề xuất `ImprovementHypothesis` khi đủ bằng chứng.
  - Đã có đến nay ([#527](https://github.com/digitopvn/clarkcant/issues/527), chỉ dựa trên bản ghi của chính Clark): `/improvements`, câu "xem đề xuất cải thiện", `clarkcant improvements` và `GET /improvements` tính các đề xuất từ 30 ngày gần nhất khi được hỏi. Có năm dấu hiệu: việc của một công cụ viết mã kết thúc thất bại, hoặc phải dặn thêm trong lúc đang làm; job của một công cụ bị lỗi; thay đổi bên ngoài không rõ kết quả; và một công cụ được hỏi phê duyệt rồi đồng ý nhiều lần dù thẻ đã cho chọn ghi nhớ. Dấu hiệu về lỗi cần ít nhất 3 bản ghi như vậy trong tối thiểu 5 bản ghi và chiếm từ 30%; dấu hiệu phê duyệt cần 5 bản ghi và 80%. Mỗi đề xuất chỉ mang số đếm và id bản ghi, không bao giờ có mục tiêu, tin nhắn, lệnh, output hay lỗi. Số đếm gồm mọi bản ghi trong khoảng thời gian đó. Tin nhắn trong cuộc trò chuyện không lưu kết quả; thẻ đọc danh sách khi được vẽ. Công cụ được gọi theo định danh của nó. Không lưu gì, không đổi gì và không hỏi model. Chưa có: ngữ cảnh session giữa các runtime, dấu hiệu thiếu capability, fallback, thiếu ngữ cảnh, chi phí/độ trễ và định tuyến, cũng như việc bỏ qua một đề xuất.
- **Skill evolution** đi qua các bản sửa ứng viên bất biến: giả thuyết, ứng viên, bộ eval so với đối chứng, canary, promote, theo dõi, rollback. Một ứng viên mở rộng quyền, mạng hay phạm vi dữ liệu phải đi đường phê duyệt package/phạm vi thông thường.
  - Đã có đến nay ([#528](https://github.com/digitopvn/clarkcant/issues/528)): các bản sửa bất biến của một kỹ năng pi, đặt tên theo nội dung, mỗi kỹ năng một thế hệ đang dùng, đánh giá, dùng thử, áp dụng và quay lại, qua `/skills`, `clarkcant skills` và `/skill-revisions` (xem [open-interfaces.vi.md](open-interfaces.vi.md)). Bản đang thử hoặc đã áp dụng được phục vụ từ một bản sao ở mọi nơi node nạp kỹ năng (danh sách, kỹ năng được tham chiếu, phiên mới); tệp gốc của kỹ năng không bao giờ bị ghi, và nếu người dùng sửa tệp đó thì dùng đúng tệp của họ cho tới khi theo dõi lại. Đánh giá chạy mọi ca trên cả hai văn bản bằng model của chính node, không có công cụ, rồi host chấm bằng các kiểm tra chữ tất định; một ca bản đối chứng đạt mà bản mới trượt sẽ chặn bản mới. Một câu trả lời xong tính là một lần dùng cho mỗi kỹ năng mà nó đã nhận nội dung: kỹ năng được tham chiếu và thực sự có trong prompt, gõ bằng `/skill:`, hoặc model tự đọc tệp. Phiên trò chuyện được thay trước tin nhắn kế tiếp khi bản đang phục vụ đổi. Bản người dùng tự quay lại sẽ không được đề xuất nữa. Đánh giá dừng khi dừng khẩn cấp, và số token cùng chi phí được giữ và hiển thị theo từng kỹ năng. nút "Vừa bị sai" của người dùng tính lần đó là lỗi. Bản thử cần 5 lần dùng với không quá 20% lỗi mới được áp dụng; từ 2 lỗi trở lên vượt tỉ lệ đó, trong 20 lần gần nhất, sẽ kết thúc bản thử hoặc đưa bản đã áp dụng về bản người dùng từng duyệt, kèm thông báo. Chỉ người dùng được thay đổi, và phải nêu từng công cụ, máy chủ và đường dẫn mà bản mới thêm vào. Chưa có: tự soạn bản mới từ giả thuyết (người dùng đưa văn bản và bộ ca), chạy lại trên nhiều runtime, đếm lần dùng trong lượt chạy nền hoặc đọc qua lệnh shell, và luồng duyệt gói cho phạm vi mở rộng. Đọc phạm vi từ văn bản không phải là sandbox.
- **Tự cải thiện lõi** chỉ qua branch/worktree, test, review, PR, CI và đường release thông thường. Lõi tin cậy không bao giờ bị vá nóng.
  - Đã có đến nay ([#529](https://github.com/digitopvn/clarkcant/issues/529), lát cắt đầu): lệnh `/improvements work <id>` do chính chủ máy gõ biến một đề xuất thành một task trên bản clone duy nhất của `digitopvn/clarkcant` đã lập chỉ mục trong thư mục được phép. Worker nền của Clark làm trong worktree và nhánh riêng. Lệnh của nó theo chính sách thực thi, và `git`, `gh` bị giới hạn theo danh sách cho phép: commit và đọc cục bộ, `git push origin HEAD:refs/heads/<nhánh của task>`, và `gh pr create --draft` với phần thân có mục `Evidence` nêu tên đề xuất và mục `Verification` ghi những gì đã chạy. Thẻ `/improvements` có nút Bắt đầu gửi đúng lệnh đó. Sau lần chạy, host hỏi GitHub về pull request của nhánh rồi ghi dưới báo cáo điều tìm thấy: địa chỉ, trạng thái nháp, kiểm tra tự động và đủ hai mục hay không, hoặc chưa có pull request, hoặc không hỏi được. Đổi cấu hình, remote, upstream, chạy qua shell hay wrapper, và đưa bí mật cho lệnh khác đều bị từ chối. Nếu chính sách hoặc thông tin đăng nhập không cho push, lần chạy nói rõ và không có pull request. Rào chắn này đọc dòng lệnh và không phải sandbox (script do agent viết có thể chạy bất cứ gì), nên bắt buộc phải có branch protection trên repository để chặn merge hay phát hành. Chưa có: giao cho công cụ viết mã đã cài, kiểm chứng rằng kết quả kiểm chứng ghi trong pull request là đúng, theo dõi CI và review, và phát hành.

## 9. Các contract đã có hôm nay

Đây là các contract thuần, được kiểm tra lúc chạy, nằm trong `packages/contracts`, có unit test. Chúng có version (`version: 1`) và không chứa tên runtime, vendor hay model nào.

| Contract | File | Mục đích |
|---|---|---|
| `RuntimeDescriptor`, `RuntimeFeatures`, `RuntimeStatus`, `AgentRuntimeAdapter`, `SessionAuthority`, `RuntimeSessionSynopsis` | [`runtime-fabric.ts`](../packages/contracts/src/runtime-fabric.ts) | Mô tả runtime và session mà không giả vờ ngang nhau |
| `CapabilityCandidate`, `AcquisitionSource`, `DiscoveryBudget`, `CapabilityQuery`, `CapabilityProvider` | [`capability-discovery.ts`](../packages/contracts/src/capability-discovery.ts) | Candidate có provenance và không cấp quyền gì |
| `ReachExpansionPlan`, `AcquisitionPlan`, `ReachConsent`, `reachWidening`, `consentDoesNotCover` | [`reach-expansion.ts`](../packages/contracts/src/reach-expansion.ts) | Một câu hỏi mạch lạc; đồng ý gắn với phạm vi |
| `ExecutionEnvelope`, `DeliveryTarget`, `envelopeWidening` | [`execution-envelope.ts`](../packages/contracts/src/execution-envelope.ts) | Ranh giới quyền hạn của việc định kỳ. Standing intent đã ghi và áp dụng tài nguyên hoặc năng lực (việc không có thư mục), effect, máy thực thi, đích gửi Inbox và kênh, cùng giới hạn thời gian và token mỗi lần chạy (với node đã ghép cặp, giới hạn đi theo grant); các trường còn lại chưa được áp dụng. Thư mục trong đó dùng lại task resource, vốn không nêu node; việc gắn chúng với một node thuộc về [#209](https://github.com/digitopvn/clarkcant/issues/209) |
| `absoluteHostPathSchema`, `hostPathWithin` | [`host-path.ts`](../packages/contracts/src/host-path.ts) | Đường dẫn tuyệt đối đã chuẩn hóa và phép so chứa theo từng segment |
| `IngressMode` | [`ingress-mode.ts`](../packages/contracts/src/ingress-mode.ts) | Cách sự kiện của một nguồn tới node (`webhook`, `poll`, `long-poll`, `stream`, `gateway`, `relay`, `local-watch`), dùng chung cho kênh và facet nguồn signal |
| `ChannelAdapter`, `ChannelCapabilities`, `ChannelEvent`, `ChannelBinding`, `ChannelGrantRef`, `ExternalMessageLink`, `ChannelReplyRoute`, `ChannelDeliveryReceipt` | [`channels.ts`](../packages/contracts/src/channels.ts) | Kênh nhắn tin bên ngoài trung lập với nhà cung cấp ([#199](https://github.com/digitopvn/clarkcant/issues/199)); id của liên kết kênh là `target` mà `DeliveryTarget` dạng kênh của một envelope nêu tên |
| `skill-evolution.ts` | Bản sửa skill, bộ eval và bằng chứng, generation và phạm vi được nêu tên |

`GET /coding-agents` trả một `RuntimeDescriptor` cho mỗi coding agent đã cài; xem [open-interfaces.vi.md](open-interfaces.vi.md). `GET /capabilities/graph` trả về các bản ghi `CapabilityCandidate`. Các contract còn lại chưa nằm trên bề mặt công khai nào.

## 10. Thứ tự công việc

Contract và kiểm kê chỉ-đọc có thể tiến hành song song với #402. Mọi thứ có thể tạo execution owner thứ hai, scheduler, cơ chế checkpoint/phục hồi, hay vòng đời trực tiếp từ hội thoại tới runtime đều phải chờ #402. Việc phụ khác project ([#495](https://github.com/digitopvn/clarkcant/issues/495)) đi qua fabric thay vì một đường riêng cho một runtime. Tính liên tục nhiều node ([#209](https://github.com/digitopvn/clarkcant/issues/209)) vẫn tương thích nhưng không chặn các phase cục bộ. Các phase và phụ thuộc của chúng sẽ được tạo thành các child issue của #507.
