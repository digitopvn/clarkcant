# ClarkCant Design System & UX Operating Model

> [English](DESIGN.md) (mặc định) · Tiếng Việt

> Trạng thái: canonical design direction cho UI/UX.
> Cập nhật: 2026-12-16.
> Phạm vi: web, máy tính, giọng nói, vùng thao tác trực tiếp, chat, thẻ của ứng dụng chủ, widget tích hợp, widget tùy chỉnh và kho ứng dụng.

## 0. North Star

ClarkCant phải cảm thấy **đơn giản hơn hệ thống đang chạy bên dưới**.

**Một Clark, một không gian làm việc liền mạch.** Giọng nói là cách tương tác chính. Người dùng có thể thao tác trực tiếp với kết quả và mở khung chat đầy đủ chức năng khi cần. Họ không bắt buộc phải có mic hay mở bản ghi hội thoại.

[ADR-005](docs/research/adr-005-voice-first-workspace.vi.md) mô tả mục tiêu. Giữ khả năng tương thích với giao diện hội thoại hiện có. Xem [bảng đối chiếu](docs/conformance-traceability.md) để biết hành vi đã kiểm thử.

Pi session, Jev routing/decision, memory, node topology, tool registry, capability host, worker, package generation và policy engine là hạ tầng. Chúng không được biến thành navigation model mà user phải học.

Luật sản phẩm quan trọng nhất:

> **Don't make me think. Đừng bắt user hiểu kiến trúc để hoàn thành công việc.**

Nếu một tác vụ có thể được diễn đạt bằng chat hoặc voice thì user không nên phải tìm đúng tab, đúng tool hoặc đúng node trước.

AI phải làm ClarkCant đơn giản hơn theo thời gian, không phải phức tạp hơn: đơn giản đến mức ai cũng mở lên dùng được ngay mà không phải học thêm bất kỳ khái niệm hay thuật ngữ mới nào. Một tính năng cần thêm một từ mới mới hiểu được thì chưa hoàn thiện. Khi model và công cụ tốt lên, bề mặt sản phẩm phải gọn lại, không phải phình ra.

---

## 1. Design principles bắt buộc

### 1.1 Luôn có thể tiếp cận công việc

- Khi đóng chat, dùng Orb hoặc điều khiển trực tiếp để gọi lại phiên cũ, việc đang chạy, đăng nhập, lựa chọn mô hình và mức suy luận, cài đặt hoặc chẩn đoán. Giữ thanh tiêu đề của chat, yêu cầu bằng ngôn ngữ tự nhiên và các lệnh như `/sessions`, `/settings <tab>`. Danh sách việc đang chạy ở thanh tiêu đề cho việc chạy nền của chính Clark cùng nút Dừng như các danh sách việc khác, và mở cuộc trò chuyện đã nhờ việc đó khi đó là cuộc trò chuyện khác.
- Hiển thị kết quả ngay nơi người dùng làm việc. Khung trên vùng làm việc, mục ghim, cửa sổ tách rời và tin nhắn chat có thể cùng tham chiếu một widget. Đổi chế độ xem vẫn giữ bản nháp và lựa chọn. Đóng khung không hủy tác vụ.
- Cho phép mô tả công cụ mới, kết hợp các nguồn đã cấp quyền, sửa từng phần, lưu và biến tấu với dữ liệu khác. Ví dụ, nhóm khảo sát có thể ghép bản đồ với ghi chú kiểm tra, sửa bộ lọc rồi dùng lại ở địa điểm khác. Thử những cách kết hợp mới với cả lập trình viên lẫn người dùng phổ thông.
- Cài đặt và kho ứng dụng là giao diện phụ. Khi đóng, trả người dùng về đúng vị trí và tiêu điểm cũ. Tránh thanh điều hướng cố định, bộ chọn phiên và bảng điều khiển song song.
- Giọng nói, văn bản, lệnh, con trỏ, cảm ứng và bàn phím đều gọi cùng thao tác có kiểu xác định. Chỉ ứng dụng chủ hoặc nền tảng được hiển thị yêu cầu đặc quyền.

### 1.2 Progressive disclosure

Default UI chỉ hiển thị điều cần cho bước hiện tại. Chi tiết kỹ thuật chỉ xuất hiện khi:

- user hỏi;
- có lỗi cần hành động;
- user mở Settings/Advanced;
- hoặc widget cần provenance/freshness để không gây hiểu nhầm.

Không đưa node ID, digest, package generation, action binding, token budget hoặc provider internals lên main surface nếu user không cần chúng.

Câu chữ cũng vậy. Những gì người dùng đọc hoặc nghe chỉ gọi tên Clark, máy của họ, cuộc trò chuyện và công việc, bằng tiếng Việt hoặc tiếng Anh thường ngày, không gọi tên các bộ phận bên dưới: không node, session, runtime, capability, lease hay id của công cụ. Từ kỹ thuật chỉ ở lại nơi người dùng là lập trình viên đang xem đúng thứ đó. Một unit test đọc cả hai tệp câu chữ để tìm các từ này, và mỗi ngoại lệ được phép đều ghi lý do ngay trong test. Các mẫu có sẵn của Thư viện widget được viết một lần và ghép với câu chữ tiếng Anh, nên mẫu mới cần đủ cả hai.

### 1.3 User-owned autonomy

Default execution policy là **Autonomous**.

Clark thực thi tác vụ user đã yêu cầu mà không hỏi lại từng tool call hoặc từng side effect. User chịu trách nhiệm về policy họ chọn và có thể đổi mode bất cứ lúc nào.

| Mode | Hành vi |
| --- | --- |
| Autonomous | Default. Không hỏi lại với tác vụ user đã giao. Jev + policy rules tự quyết route/guardrail. Hiển thị activity, hỗ trợ Stop/Undo khi có thể. |
| Guarded | Tự chạy thao tác low-risk; hỏi trước các hành động irreversible, external-public, destructive hoặc sensitive theo policy. |
| Ask every time | Hỏi trước mọi action effectful; local view actions không hỏi. |

Các ranh giới hệ điều hành/provider không thể giả lập là “đã cho phép”: OAuth consent, macOS TCC, browser microphone/camera permissions, vendor confirmation và OS secure dialogs vẫn phải đi qua UI do platform sở hữu.

**Không được dùng security làm lý do để thêm confirmation trùng lặp sau khi user đã biểu đạt intent rõ ràng.** Thay vào đó dùng:

- policy mode;
- visible activity;
- provenance;
- bounded execution;
- Stop;
- Undo/rollback khi có thể;
- audit log;
- Jev configurable instructions.

### 1.4 Honest UI

- Không có nút trông usable nhưng không có handler.
- Không claim live cho snapshot/cached/sample.
- Không claim success nếu chỉ biết process đã dừng.
- Không ẩn blocked reason trong tooltip.
- Không render approval/credential chrome từ untrusted widget.
- Không fake progress phần trăm nếu backend không có dữ liệu đó.

### 1.5 Motion is feedback, not decoration

Mọi thay đổi trạng thái nhìn thấy nên transition mượt, nhưng animation phải giải thích quan hệ nhân-quả:

- bấm → phản hồi ngay;
- element được tạo → xuất hiện từ nơi hợp lý;
- element biến mất → thu về/nhạt đi;
- panel mở → liên tục với control đã mở nó;
- agent đổi state → ambient UI đổi nhẹ;
- voice nghe/nói → waveform/orb phản ánh audio thật.

Không chạy animation chỉ để màn hình “sống động”.

### 1.6 Input modality aware

UI phản hồi khác nhau theo cách tương tác:

- **Pointer:** hover, proximity, pointer-following glow nhẹ.
- **Keyboard:** focus ring rõ, shortcut hint, không phụ thuộc hover.
- **Touch:** không có hover-only affordance; press state lớn và rõ.
- **Voice:** focused element/widget có semantic context để Clark thao tác thay user.
- **Agent activity:** ambient state phản ánh thinking/tool/answering/error nhưng không lấn át nội dung.

### 1.7 Orb is the signature

**Orb là nhận diện thị giác bắt buộc của ClarkCant và không được loại bỏ khỏi sản phẩm.**

Orb đặc trưng là một quả cầu kính tối sâu chứa hai dải quang phổ theo bảng màu của Clark — một dải rộng vắt nghiêng qua giữa và một dải mảnh bên dưới — cùng một lõi mờ biết thở, một đốm lóa ở góc trên bên trái, ánh sáng mà kính gom lại ở đáy và một viền tím mảnh. Màu chuyển chậm bên trong các dải, còn bản thân các dải chỉ đung đưa. Ở chủ đề tối lẫn sáng, đó vẫn là cùng một quả cầu tối.

Orb phải xuất hiện ở các điểm nhận diện chính: onboarding, hero, header/avatar, voice mode và minimal/orb window mode. Một redesign không được thay Orb bằng logo tĩnh, spinner hoặc avatar khác như default.

User được cá nhân hoá **cách Orb thể hiện**, không xoá semantic identity của nó:

- palette / gradient / glow;
- exposure, chromatic fringe, sheen;
- idle animation speed;
- pointer response strength;
- spring preset hoặc bounded stiffness/damping;
- agent-state reactions;
- reduced-effects preset.

Personalization phải đi qua typed preferences và bounded ranges/presets. Không cho arbitrary shader source, arbitrary GLSL, CSS injection hoặc unbounded physics values từ Settings/widget/theme package.

Các preset built-in:

- Clark — default signature, hai dải quang phổ;
- Calm — tông xanh mát, ít glow/chromatic, damping cao hơn;
- Jelly — tông ấm, spring mềm và overshoot rõ hơn nhưng vẫn bounded;
- Glass — tông băng, sheen/exposure rõ hơn, motion thấp;
- Pearl — những lớp xà cừ màu phấn bên trong cùng lớp vỏ kính, trôi chậm;
- Plasma — những tia sáng từ lõi ra vỏ kính, vươn theo con trỏ;
- Classic — Orb như bản phát hành đầu tiên, một dải quang phổ nằm ngang giữa quả cầu, được vẽ đúng như trước;
- Custom — chỉnh advanced values trong range an toàn.

Một preset được chọn palette, kiểu lõi trong một danh sách đóng (hai dải phổ, dải cổ điển, đường xà cừ, tia plasma), optics, tốc độ và physics. Preset không được đổi kích thước, silhouette, vỏ kính hay viền của Orb: chính những thứ đó khiến mọi preset vẫn nhận ra ngay là Orb. Mọi kiểu lõi đều được vẽ trong lớp vỏ đặc trưng, nhuốm theo màu vỏ của preset; riêng dải cổ điển giữ nguyên lớp vỏ của bản phát hành đầu tiên, để khi chọn Classic thì có lại đúng Orb đó. Custom cũng theo đúng quy tắc này: registry từ chối kích thước do custom đặt, và kích thước đã lưu từ trước khi có quy tắc này sẽ bị bỏ qua. Lõi Pearl và Plasma lấy cảm hứng từ bộ orb trên shadercn.run và được viết lại từ đầu, vì bộ đó không công bố giấy phép.

Preference là `orb.profile` ở phạm vi global. Settings → Experience có một bản xem trước sống, mỗi preset có một swatch tĩnh theo đúng kiểu lõi và màu của nó, và lựa chọn được lưu ngay khi bấm. Cuộc trò chuyện đi tới cùng preference đó qua app intent `orb.select`, mà agent và voice agent gọi qua `control_app`, nên "đổi Orb sang Plasma" và bấm vào swatch Plasma là một lần ghi, không phải hai bản cài đặt. Clark chỉ báo đã đổi xong khi Orb trên màn hình đã đọc lại preference và đang hiện đúng preset mới; nếu lần đọc lại thất bại, Clark nói rằng lựa chọn đã được lưu nhưng chưa hiện ra. Mỗi swatch mang mô tả của preset làm mô tả trợ năng (accessible description), và Settings đang mở sẽ cập nhật theo khi preset được đổi từ cuộc trò chuyện.

prefers-reduced-motion luôn thắng preference animation: Orb vẫn hiện nhưng đứng yên hoặc chỉ phản hồi trạng thái không chuyển động. Preference giảm chuyển động đã lưu và thiết lập của nền tảng, mỗi thứ đều tự đủ, và thiết lập của nền tảng được theo dõi trực tiếp theo cả hai chiều: Orb đứng yên khi thiết lập được bật và chuyển động lại khi thiết lập được tắt.

Khi không có WebGL, Orb vẫn hiện dưới dạng một bức tranh tĩnh của preset đã chọn — hình quả cầu kính, hoặc dải cổ điển, vẽ bằng CSS với màu của preset — và Settings nói rõ máy này không vẽ được Orb nhưng lựa chọn vẫn được lưu. Khi đó, dòng trạng thái của bản xem trước báo là ảnh tĩnh chứ không báo đang chuyển động.

Khi WebGL được vẽ bằng CPU thay vì GPU (SwiftShader trong Chromium và Electron, llvmpipe của Mesa trên Linux, Microsoft Basic Render Driver trên Windows, Apple Software Renderer trên macOS), Orb vẫn chuyển động nhưng vẽ theo một ngân sách thấp hơn: cách nhau ít nhất 50 ms giữa hai khung hình, vào một drawing buffer bằng một nửa kích thước hiển thị, rồi trình duyệt phóng lên. Một Orb nhỏ, như Orb trên thanh tiêu đề, vẫn giữ nguyên độ phân giải. Renderer nhận ra trường hợp này từ tên của WebGL renderer, và một cái tên nó không nhận ra thì được coi là GPU, nên máy có GPU vẫn vẽ mọi khung hình của màn hình ở độ phân giải đầy đủ như trước. Nếu không có điều này, riêng Orb chuyển động đã chiếm từ ba đến bảy nhân CPU của một trang đang rảnh. Không có cài đặt nào cho việc này và màn hình cũng không thông báo gì. Reduced motion vẫn thắng: Orb ở chế độ reduced motion chỉ vẽ một khung hình, dù thứ gì đang vẽ nó. Vệt sáng quanh composer cũng theo cùng tín hiệu này: khi Orb báo `software`, hoặc `none` khi trình duyệt hoàn toàn không có WebGL và Orb hiển thị bức tranh tĩnh, vệt sáng vẫn chạy quanh composer nhưng chỉ dịch chuyển khoảng mười lăm lần mỗi giây ở tốc độ mặc định thay vì theo từng khung hình của màn hình, và reduced motion vẫn tắt nó.

Trên nền sáng, Orb giữ thân kính sẫm của chính nó. Phần lõi là ánh sáng được cộng vào thân kính, nên ở đó thân kính không thể là màu nền của trang: ánh sáng cộng vào một nền gần trắng chỉ có thể cháy thành một đĩa trắng trơn. Vì vậy ở chủ đề sáng, thân kính là chính khối cầu kính sẫm, nhuốm màu vỏ, giống như ở chủ đề tối, và phần lõi của mọi preset hiện ra như trên nền tối. Chỉ những gì bao quanh quả cầu mới đi theo nền trang: quầng sáng bên ngoài là một vầng màu thay vì một vòng xám, và khối kính đổ một bóng tím mềm xuống bên dưới. Riêng lớp vỏ cổ điển vẫn mang thêm màu của trang khi càng gần viền, như trước đây. Cách này khớp với bức tranh tĩnh hiện ra khi không có WebGL, vốn cũng là một quả cầu kính sẫm. Shader tự suy ra độ sáng của bề mặt từ màu nền được truyền vào, nên một chủ đề mới sau này cũng tự có phần bao quanh phù hợp từ màu nền của nó.

Trạng thái được vẽ quanh Orb, không bao giờ vẽ lên Orb (`OrbAura`): khi nghỉ là một quầng sáng mềm, phập phồng theo vài nhịp mỗi giây chứ không vẽ lại ở mọi khung hình; khi đang nghe là các vòng sóng lan ra; mỗi việc thực sự đang chạy ở bất cứ đâu trên node (yêu cầu nền, lượt chạy agent, lệnh, job và terminal đang có lệnh) là một vệ tinh bay quanh, ở mọi trạng thái trừ khi mất kết nối; khi Clark nói là một vòng vạch quang phổ; khi tắt mic thì màu rút đi và có dấu micro bị gạch; khi không kết nối được tới node thì là một quả cầu xám đứng yên trong một vòng đứt nét. Các phần trang trí này được ẩn khỏi trình đọc màn hình và không nhận con trỏ, vì mỗi trạng thái đã được surface nói bằng chữ. Khi giảm chuyển động, mỗi trạng thái vẫn giữ nguyên hình và đứng yên.

---

## 2. Application shape

### 2.1 Các trạng thái cửa sổ desktop

Desktop host cần hỗ trợ bốn presentation modes, tất cả điều khiển được bằng click, keyboard, chat và voice:

1. normal — không gian làm việc có thể mở chat đầy đủ.
2. expanded — thêm chỗ cho tác vụ nhiều nội dung hoặc chat.
3. compact — thanh nhỏ cho composer/voice status/pinned widget controls.
4. orb — minimal icon/orb luôn sẵn sàng gọi Clark.

Ví dụ lệnh tự nhiên:

- “thu nhỏ cửa sổ lại”
- “phóng to Clark”
- “chỉ để icon thôi”
- “mở lại cửa sổ”
- “ghim cái lịch này”
- “tách biểu đồ ra cửa sổ riêng”

Desktop bridge nên expose host-owned commands có schema rõ: window.setMode, window.resizePreset, window.restore, window.focus, widget.detach, widget.attach.

Không cho widget tự gọi generic Electron IPC.

### 2.2 Pin vs detach

- **Ghim:** giữ widget trong tầm tay khi đổi chế độ xem, chỉ là tùy chọn hiển thị.
- **Detach:** đưa cùng logical widget instance sang host-owned floating window.
- **Inline snapshot:** lịch sử bất biến.
- **Một nơi điều khiển:** cùng một widget chỉ có một nơi được thực hiện tác động, dù hiện trên vùng làm việc, trong chat, ở mục ghim hay cửa sổ riêng.
- Detach không tạo session mới.
- Close detached window không xóa widget state.
- Voice có thể focus widget đang pin/detach bằng semantic ID và label.

**Đã ship (phase 7 + 12).** Cửa sổ detached nhận **chỉ** widget host bootstrap và instance ref — không token,
không gateway URL, không conversation id — và điều đó được làm đúng bằng cách *dựng* payload chứ không phải lọc bớt:
`detachedBootstrap` đặt tên từng field nó đọc, nên không có đường nào cho một credential đi kèm. Hệ quả là cửa sổ
**không tự invoke action được**: intent đi qua host (`detached:intent`), host thực hiện bằng token của chính nó và tự
resolve binding digest từ composition nó đã đưa — nên cửa sổ không thể đưa một digest mà node sẽ chấp nhận cho binding
khác.

Widget chạy trong khung riêng cũng tách ra theo cùng cách. Cửa sổ mount đúng frame sandbox mà hội thoại dùng, và mọi
lần đọc, ghi state, publish semantic và bấm của frame đều là một relay có giới hạn do host thực hiện cho instance mà nó
đã mở cửa sổ này. Frame được mount mới, nên state bền được giữ còn view state và vị trí phát bắt đầu lại. Trong lúc
widget đang tách, hội thoại hiện một ghi chú ở chỗ của nó thay vì một frame thứ hai. Tệp, job và browser token hoạt
động trong cửa sổ giống hệt trong hội thoại: mỗi thứ là một relay của host cho đúng instance đó, nên cửa sổ không bao
giờ giữ token, và tệp được đính kèm sẽ hiện trong hội thoại.

Các lần perform của Clark cũng tới được cửa sổ này
([#617](https://github.com/digitopvn/clarkcant/issues/617)). Khi bạn nhờ Clark trong hội thoại, bằng chữ hay bằng giọng
nói, thao tác trên một widget đã tách, widget đó được sửa ngay trong cửa sổ của nó. Hội thoại giao lần perform cho host.
Host chỉ đẩy cho cửa sổ id, action và input của lần perform, rồi tự gửi báo cáo của cửa sổ lên node. Host từ chối báo cáo
cho một lần perform nó chưa từng đẩy, báo cáo lớn hơn 8 KiB, và hơn bốn lần perform cùng chờ một lúc. Lần perform mà cửa
sổ không trả lời kịp, hoặc vẫn đang chờ khi cửa sổ đóng, được báo là không có trả lời. Ứng dụng desktop có host cũ hơn
bản này vẫn từ chối với `FRAME_DETACHED`, mã này nhắc người dùng gắn widget lại.

Lease **chuyển** chứ không nhân bản: shell release trước, host claim surface `detached`, và khi cửa sổ đóng thì host
release rồi shell claim lại — nên không có thời điểm nào có hai owner. Đóng cửa sổ cũng chính là đường reattach, kể cả
khi người dùng chỉ bấm nút đóng của hệ điều hành.

Host giữ claim đó còn hiệu lực bằng chính các con số của hội thoại (làm mới mỗi 30 giây, lease 90 giây), và node ghi
nhận nó là `detached`, nên một claim cạnh tranh được biết widget đang mở trong cửa sổ riêng. Khi cửa sổ đang mở, hội
thoại không tự làm mới lease của mình. Một lần làm mới bị từ chối vì một bề mặt khác đã giữ instance sẽ đóng cửa sổ.
Cửa sổ không bao giờ sống lâu hơn hội thoại đã mở nó: đóng phần hiển thị đó (mở hội thoại khác, đóng pin), đóng cửa sổ
hội thoại hoặc thoát ứng dụng đều đóng cửa sổ detached, và lease của nó được trả lại trên đường đóng.

**Đã ship: canvas.** Canvas nằm trên cuộc trò chuyện, hoặc nằm cạnh chat khi cửa sổ đủ chỗ cho cả hai, và không phải một
nơi riêng: ô nhập, nút Dừng và Orb vẫn ở nguyên chỗ, và rời canvas là thấy lại cuộc trò chuyện như cũ. Mọi thứ thêm vào
canvas đều phải giữ các quy tắc sau:

- Một cảnh là trạng thái duy nhất. Mỗi màn hình chỉ giữ riêng góc nhìn, độ phóng to và lựa chọn của mình.
- Việc gì kéo thả làm được thì cũng có phím, có chỗ trong dạng danh sách và có câu để nói. Danh sách là chính canvas đó,
  không phải bản rút gọn.
- Điều người dùng đã đổi thì trả lại được và làm lại được (Ctrl hoặc Cmd+Z, thêm Shift để làm lại), kể cả sau khi tải lại
  trang. Chỉ trả lại thay đổi của chính màn hình này, và không bao giờ ghi đè lên điều người khác đã đổi từ lúc đó.
- Hoàn tác bằng lời là trả lại điều người dùng vừa đổi gần nhất, trên canvas hay bên trong một bản xem ghép (một ô của
  bảng), kể cả khi bản xem đó đã bị cuộn hay kéo khuất: điều đó được trả lại bằng chính thao tác Hoàn tác của bản xem, và
  chỉ được nói là xong khi node đã làm xong. Bản xem thuộc cuộc trò chuyện khác và không nằm trên canvas thì được để
  yên. Một bản xem chỉ rời khỏi canvas khi việc thêm hay dời nó đúng là việc làm
  sau cùng. Nút của canvas và Ctrl hoặc Cmd+Z vẫn chỉ dành cho canvas.
- Bỏ một thứ khỏi canvas thì không hỏi trước, kể cả khi bỏ tất cả: hoàn tác một lần là lấy lại hết, và thứ được lấy lại
  vẫn là chính nó, nên những gì đang chỉ tới nó vẫn chỉ đúng. Thứ nào nằm trên thứ nào cũng hoàn tác
  được: đưa một thứ ra sau, hay bấm vào một thứ đang bị che cho nó hiện ra trước, đều là một bước. Kéo rồi thả một thứ lên
  thứ khác là một bước.
- Câu trả lời mới, việc vừa xong hay chỉnh sửa từ màn hình khác chỉ được báo bằng một dòng. Không bao giờ dời góc nhìn,
  chiếm bàn phím hay tự mở thứ gì.
- Tối đa tám widget chạy cùng lúc; số còn lại là thẻ cho biết chúng là gì. Widget đang tắt, chưa tương thích hoặc không còn
  thì nói rõ bằng lời và vẫn ở chỗ đã đặt.
- Hai chỉnh sửa gặp nhau đều được giữ nguyên lời đã viết cho tới khi người dùng chọn.
- Chuyển chỗ không được thì mọi thứ vẫn ở nguyên và có lời nói rõ điều gì hỏng. Việc chạy ở máy khác thì nêu tên máy đó. Lời
  nói có thể chỉ hai thứ thì được hỏi lại, không đoán.
- Những gì chỉ để hỗ trợ thao tác (viền chọn, tay nắm, số, thanh công cụ) mang `data-canvas-chrome` và không xuất hiện trong
  ảnh chụp, bản in hay bản xuất.
- Canvas tắt được ở Cài đặt › Trải nghiệm, và khi đó mọi việc đều làm qua chat.

### 2.3 Wake phrase

Target UX: local wake phrase **“Hey Clark”** mở voice mode.

Yêu cầu:

- wake-word detection chạy local nếu platform/provider cho phép;
- indicator rõ khi wake listener đang bật;
- toggle trong Settings;
- command voice “tắt voice”, “dừng nghe”, “về chat” phải kết thúc mode;
- local mute/end là host action, không phụ thuộc model;
- không gửi ambient audio tới remote provider chỉ để phát hiện wake phrase;
- wake listener không đồng nghĩa active transcription.

### 2.4 Điện thoại, máy tính bảng và máy tính

Một người dùng cùng một Clark trên nhiều màn hình. Mỗi màn hình tự sắp xếp cùng công việc đó theo cỡ của mình, và không màn
hình nào di chuyển, cuộn hay phóng to màn hình khác. Loại màn hình được xác định từ thiết bị, nên xoay điện thoại không biến
nó thành máy tính bảng, và một cửa sổ hẹp trên máy tính vẫn là máy tính.

- **Điện thoại có một danh sách, không phải canvas.** Việc chờ quyết định đứng trước, rồi tới việc đang làm, việc vừa xong và
  những gì trên canvas. Chạm một lần là thấy trọn vẹn đúng thay đổi hoặc ghi chú đang cần xem.
- **Điện thoại không hiện đủ thì không duyệt được ở đó.** Thẻ nói rõ còn thiếu gì, để câu hỏi tiếp tục chờ trong hộp thư và
  chỉ chỗ đọc được đầy đủ. Không bao giờ có nút Duyệt bên cạnh một nội dung bị rút ngắn.
- **Chỉ một màn hình giữ cuộc nói chuyện.** Mở công việc trên màn hình khác không bật micro và không phát giọng nói. Muốn nói
  tiếp ở đó thì bấm "Nói tiếp ở đây"; màn hình cũ tắt micro, giữ nguyên mọi thứ khác và nói cuộc trò chuyện đã chuyển đi đâu.
  Mọi lần bấm sẽ mở micro ở đây, kể cả micro trong phần sửa ảnh và nút "Thử lại", đều hỏi node trước. Khi cuộc nói chuyện
  đang ở màn hình khác, người dùng thấy đó là màn hình nào và tự chọn. Màn hình vừa mở micro mà ở đây chưa kịp biết vẫn được
  tính, và không màn hình nào tự giành cuộc nói chuyện. Màn hình giọng nói đang tắt micro vẫn giữ cuộc nói chuyện nhưng không
  hiện là đang nghe; màn hình bị lỗi hoặc đã kết thúc thì không giữ. Khi câu hỏi này tới lúc đang ở cửa sổ Orb nhỏ, cửa sổ
  mở ra để hiện câu hỏi.
- **Một thông báo chỉ hiện một lần, trên một màn hình,** kể cả khi màn hình đó đã đóng, và không bao giờ phát giọng nói ở
  màn hình mà người dùng không đang nói chuyện.
- **Máy tính bảng chia màn hình** cho canvas và chat khi đủ rộng, và đặt ghi chú ngay cạnh mục mà ghi chú nói tới.
- **Chỉ bằng ngón tay trong lúc nói,** như dùng chuột trên máy tính: chạm vào một thứ trên canvas, hoặc vào hàng của nó trong
  danh sách trên điện thoại, thì "cái này" là thứ đó. Cuộn, kéo, nhấn giữ và ngón tay thứ hai không chỉ vào gì cả. Khi
  canvas đang mở, kể cả bên cạnh chat, màn hình giọng nói mở ra dưới dạng thanh nhỏ, để thứ đang được nói tới vẫn ở trước mắt.
- **Nút chụp ảnh nằm cạnh nút đính kèm** trên điện thoại và máy tính bảng. Nút này mở máy ảnh của chính thiết bị, nên trang
  không xin thêm quyền nào, và tấm ảnh chờ cùng tin nhắn như mọi tệp được chọn. Trên màn hình hẹp, khi đã có chữ thì nút
  nhường chỗ cho phần chữ. Máy tính chỉ có nút đính kèm.
- **Có thể gửi một phần của tấm ảnh thay cho cả tấm.** Phần sửa ảnh đính kèm vùng đã khoanh thành một ảnh riêng, có ghi cắt
  từ ảnh nào. Ảnh gốc giữ nguyên, và vẫn đi cùng tin nhắn cho tới khi người dùng bỏ ra. Làm được trước khi bất cứ thứ gì rời
  thiết bị, bằng ngón tay lẫn bàn phím.
- **Một câu về ảnh là một bước,** dù nói, gõ hay nhờ Clark: tối đa bốn thay đổi, làm theo thứ tự và hoàn tác cùng lúc. Giá trị
  vượt quá đầu thanh trượt được đưa về đầu đó, và câu trả lời nói đúng giá trị đã đặt. Câu có phần chưa hiểu thì không thay
  đổi gì.
- **Những gì gửi tới dịch vụ ảnh được cho xem trước khi rời máy.** Khung nói rõ đó là cả tấm ảnh, bản sao tạo từ ảnh hay một
  phần của ảnh, dung lượng, ai nhận và có thể tốn bao nhiêu, kể cả sau khi người dùng đã cho phép một lần. Thứ đã cho xem
  chính là thứ được gửi. Nếu ảnh thay đổi giữa chừng thì không gửi gì và khung nói rõ.
- **Khi không gặp được node, màn hình hiện bản cuối cùng** cùng tuổi của bản đó, không có gì để duyệt hay khởi chạy. Ghi chú
  sửa trong lúc ấy chờ trong trình duyệt và được đối chiếu với bản mới nhất trước khi gửi; nếu cả hai bên cùng sửa thì giữ cả
  hai cho tới khi người dùng chọn.
- **Bản lưu chỉ có chữ:** tiêu đề, trạng thái và ghi chú, nhiều nhất ba ngày. Trong đó không có lệnh, kết quả chạy lệnh, tệp,
  nội dung câu hỏi hay thông tin đăng nhập. Đăng xuất trình duyệt từ bất kỳ màn hình nào sẽ xoá bản lưu, các ghi chú đang chờ
  và tin nhắn viết dở.

Chưa có, vì mỗi điều cần một ứng dụng native: thông báo khi trang đã đóng, nhận nội dung chia sẻ từ ứng dụng khác, và mở
Clark trên điện thoại hoàn toàn không kết nối được tới node.

---

## 3. Motion & micro-interaction system

### Shared motion helpers (đã ship)

Bốn chuyển động của giao diện — `press`, `release`, `panel`, `popover` — nằm trong
`packages/design-tokens/src/motion.ts` và là **cách duy nhất** để làm chuyển động. Ba quy tắc được mã hoá ở đó
thay vì giao cho từng component:

- chỉ animate `transform` và `opacity` — hai thuộc tính không buộc browser layout lại; không có `font-size`,
  `color` hay kích thước nào trong tập, nên helper không thể bị trỏ vào chữ;
- bounce nhẹ chỉ dùng cho `press`, `release`, `panel`. `popover` không bounce, vì overshoot làm nội dung đáp
  xuống ở chỗ khác với chỗ nó dừng lại;
- reduced motion lấy từ bộ token `reduced`, không phải nhân với 0 — nhân với 0 vẫn để lại một transition bắn
  event, và một animation vô hạn duration 0 là bug chứ không phải bản reduced-motion.

Các token hiện có micro, normal, panel, orb, enter, exit, glow và bounce là nền tảng tốt. Tiếp tục dùng token thay vì hard-code duration.

### 3.1 Motion grammar

| Event | Motion |
| --- | --- |
| Hover | 120–180 ms, đổi border/background/opacity nhẹ |
| Press | scale 0.98–0.985 trong 70–100 ms |
| Release | spring/bounce nhẹ về 1.0 |
| Chip/card enter | fade + translateY 4–8 px, 180–280 ms |
| Panel/modal | opacity + scale 0.985→1, 220–280 ms |
| Popover/menu | transform-origin từ trigger |
| Hero transition | existing staged exit; giữ continuous orb motion |
| Widget pin | morph/fly từ inline card tới pin shelf |
| Widget detach | card nâng nhẹ rồi host window xuất hiện cùng geometry |
| Success | một pulse rất nhỏ, không confetti mặc định |
| Error | shake ngang 2–4 px một lần; không loop |
| Agent thinking | ambient orb breathing chậm |
| Tool running | deterministic progress affordance; không spinner nếu có trạng thái cụ thể |
| Voice listening | orb/waveform theo RMS input |
| Voice speaking | orb/waveform theo playback level |

### 3.2 Bounce

Bounce phải tinh tế:

- chỉ dùng ở end-state của press/release, pin/drop, modal settle;
- overshoot nhỏ;
- không bounce body text;
- không bounce khi reduced motion;
- không chain bounce nhiều element cùng lúc.

### 3.3 Global transition rule

Không dùng transition: all.

Mỗi component chỉ transition các property có chủ đích: opacity, transform, background-color, border-color, box-shadow, filter.

Không animate layout property width/height/top/left mỗi frame nếu có thể dùng transform/FLIP.

### 3.4 Reduced motion

prefers-reduced-motion là hard requirement:

- duration về 0 hoặc gần 0 theo token;
- không giữ infinite spinner với duration 0;
- feedback trạng thái vẫn phải tồn tại bằng icon/text/color/shape.

---

## 4. Ambient behavior theo input và agent state

Root conversation surface nên có state machine hiển thị bằng data attributes thay vì component tự đoán:

    data-input-modality = pointer | keyboard | touch | voice
    data-agent-state    = idle | listening | thinking | tooling | responding | success | error
    data-window-mode    = normal | expanded | compact | orb
    data-policy-mode    = autonomous | guarded | ask

Trên chính canvas của Orb, thêm vài attribute nữa công bố **profile đã resolve** chứ không phải preference thô:

    data-orb          = gl | fallback
    data-orb-profile  = clark | calm | jelly | glass | pearl | plasma | classic | custom
    data-orb-motion   = full | reduced
    data-orb-renderer = gpu | software | none   (gpu và software khi data-orb = gl; none khi không có WebGL)

`data-orb-renderer` cho biết Orb đang vẽ theo ngân sách khung hình nào; `software` là ngân sách thấp hơn mô tả ở §1
cho WebGL được vẽ bằng CPU, còn `none` là Orb dự phòng trên trình duyệt hoàn toàn không có WebGL context; Orb dự phòng vì bất kỳ lý do nào khác không công bố giá trị nào. Nó không đổi `data-orb-motion`: một ngân sách không phải là reduced motion.

`data-orb-motion` là giá trị **sau khi** reduced-motion đã thắng, nên một surface đọc được sự thật đã resolve
thay vì phải suy lại từ preference và có thể suy sai. Việc resolve (clamp, preset, reduced-motion) nằm ở một
hàm thuần trong `orb-profile.ts`; renderer chỉ nhận giá trị đã bounded.

### 4.1 Pointer

- Orb flare theo pointer proximity.
- Card hover nâng tối đa 1–2 px hoặc đổi border, không dùng shadow lớn.
- Icon button chỉ hiện tooltip sau delay; label quan trọng phải visible hoặc accessible name rõ.

### 4.2 Keyboard

- Keyboard navigation không kích hoạt hover-only decoration.
- Focus ring dùng token riêng, không dùng accent làm tín hiệu duy nhất.
- Esc đóng surface gần nhất và restore focus.
- Khi Orb che trang, Tab và Shift+Tab chỉ đi trong Orb và trong các thông báo của ứng dụng vẽ phía trên. Esc và Kết thúc
  đóng Orb, và bàn phím trở lại đúng chỗ trước đó. "Viết thay vì nói" thì tới ô soạn tin. Thanh giọng nói nhỏ không che gì
  nên không giữ bàn phím.
- Cmd/Ctrl+K: focus composer / command intent.
- Cmd/Ctrl+.: cycle model trong favorites.
- Cmd/Ctrl+Shift+V: toggle voice.
- Shortcuts phải configurable và không capture khi đang nhập text nếu gây xung đột.

### 4.3 Agent state

Background của app chỉ thay đổi rất nhẹ:

- idle: neutral;
- thinking: ambient gradient/orb movement tăng nhẹ;
- tooling: một directional trace/ring nhẹ;
- responding: trở lại neutral khi token bắt đầu;
- success: một soft settle;
- error: accent danger rất nhỏ gần status/orb, không flash toàn màn hình.

Nội dung luôn có contrast ưu tiên cao hơn ambient effect.

---

## 5. Onboarding redesign

Mục tiêu: user vào app và làm được việc trong vài giây.

### 5.1 Không dùng wizard dài

Onboarding mới nên có tối đa hai khoảnh khắc.

**A. Welcome**
- ClarkCant + orb.
- Một câu xin đúng một việc và không nêu cách nói ra, nên cũng đúng với người không có micro:
  “Cho Clark biết một việc bạn muốn làm xong.”
- CTA Bắt đầu.
- Secondary text nhỏ: “Clark mặc định tự thực thi việc bạn giao. Có thể đổi trong Settings.”
- Ngôn ngữ còn lại, bằng chính tên của nó (English / Tiếng Việt), ở đây và ở mọi màn hình hiện ra trước khi mở được
  Cài đặt. Lựa chọn áp dụng ngay và được báo cho node ngay khi có node để báo.

**B. First useful action**
- hiển thị Orb cùng các cách nói, gõ hoặc chọn thao tác. Người dùng có thể gõ và thao tác trực tiếp mà không cần mở chat hay cấp quyền dùng mic.
- nếu model chưa có, sample/local capabilities vẫn dùng được;
- khi user cần model thật, inline setup card xuất hiện đúng lúc;
- khi user mở voice lần đầu, inline/host setup voice xuất hiện đúng lúc;
- khi cần secret, host-owned credential prompt xuất hiện đúng lúc.

Không hỏi provider/model/TypeSafe key trước khi user biết vì sao họ cần chúng.

### 5.2 Model setup

Provider + model là một control nhóm:

- searchable combobox;
- recent/favorite models ở đầu;
- current model có check;
- context window/cost/speed chỉ hiện secondary;
- lưu ngay sau selection, không cần nút Save nếu mutation reversible;
- toast/status “Đã chuyển sang …”;
- conversation command “đổi sang Claude/Gemini/…” làm cùng action.

Khi provider của model đã chọn từ chối một lượt (báo lỗi rõ ràng, không viết gì), Clark trả lời chính tin nhắn đó bằng
model dùng được tiếp theo — một profile trong pool đang bật và có credential, nếu không có thì model mà môi trường của node
chỉ định — thay vì để người dùng nhận một thông báo lỗi. Việc này không bao giờ âm thầm: dòng dưới câu trả lời ghi "trả lời
bằng model dự phòng" với tông cảnh báo, nêu model đã chọn và lý do nó không trả lời. Lựa chọn trong Cài đặt không bị ghi
đè; model bị từ chối được bỏ qua vài phút rồi thử lại. Khi mọi model đã thử đều từ chối, thông báo lỗi nêu từng model kèm
lý do, nói rằng tin nhắn vẫn được lưu và bước tiếp theo là gì.

### 5.3 Policy setup

Không block onboarding bằng permission questionnaire.

Default Autonomous, với one-line disclosure có link Đổi chế độ.

Nếu build phân phối cần explicit legal acknowledgement, chỉ hỏi một lần bằng copy ngắn, không hỏi theo từng tool.

### 5.4 Resume

Onboarding/setup checkpoint phải resumable. Đóng app giữa OAuth/key setup không làm user quay lại từ đầu.

### 5.5 Đăng nhập một trình duyệt

Trang mở từ một node chỉ cần một thứ trước tiên: mã lấy từ máy đang chạy Clark.

- Một màn hình, một ô nhập, một nút, trên cùng nền với hero. Màn hình nêu lệnh in ra mã (`pnpm clarkcant
  web code`), còn lệnh dành cho Docker nằm sau một câu hỏi. Liên kết mà lệnh in ra tự đăng nhập, và mã rời khỏi thanh địa
  chỉ trước khi trang hỏi node bất cứ điều gì.
- Mỗi lần từ chối nói rõ cần làm gì tiếp: mã lạ, đã dùng, hết hạn, thử quá nhiều lần (kèm thời gian chờ), địa chỉ mà node
  không nhận trình duyệt, trang hoặc node quá cũ so với bên kia. Lần thử chưa tới được node nói rõ là mã chưa được dùng.
- Phiên đăng nhập kết thúc thì nói kết thúc thế nào và giữ lại gì. Nếu chỉ hết hạn, tin nhắn đang viết dở trở lại sau khi
  đăng nhập lại. Nếu có người đăng xuất trình duyệt này, nó không giữ lại gì của cuộc trò chuyện.

---

## 6. Khung chat

Các tương tác dưới đây áp dụng khi mở chat. Giữ lịch sử, bản nháp, tệp đính kèm và lệnh dùng được khi tắt giọng nói. Mở chat để tiếp tục cùng công việc mà không lặp lại thao tác.

Tin nhắn đã gõ mà chưa gửi vẫn còn sau khi ứng dụng desktop thoát rồi mở lại. Nó chỉ hiện lại đúng trên home và cuộc trò
chuyện nơi nó được viết, và trên màn hình bắt đầu nếu đó là tin nhắn đầu tiên. Nó nằm trong hồ sơ ứng dụng trên máy đó:
không có gì được tải lên hay gửi đi vì nó, và chỉ tên tệp được giữ, không bao giờ giữ đường dẫn hay nội dung. Tin nhắn đã
gửi hoặc đã xóa thì không quay lại.

Trong tiếng Việt, Clark chỉ có một từ để xưng: **tui**. Mọi câu trả lời, câu đọc thành tiếng, thẻ và cài đặt là lời của
Clark đều dùng từ này, và model cũng được dặn như vậy. Những gì Clark lắng nghe vẫn nhận cả "tôi", "tui" và "mình", vì
người ta dùng cả ba. Nút hay tin nhắn là lời của người dùng, và chữ "mình" mang nghĩa "của chính bạn", không phải là Clark
đang nói.

### 6.1 Header

Header mặc định chỉ nên có:

- Clark mark/name — click về fresh session;
- current model pill nhỏ — click mở quick model switcher;
- connection/activity indicator chỉ nổi bật khi cần;
- settings icon;
- window-mode control chỉ ở desktop khi discoverability cần.

Không hiển thị tool count, node ID hoặc Pi internals thường trực.

Background task count chỉ xuất hiện khi >0. Khi có việc đang chờ vì đã chạm giới hạn chạy cùng lúc, mark nói thêm số đang chờ ("2 đang chờ") thay vì giả vờ mọi việc đều đang chạy.

Dấu hộp thư khác ở một điểm: nó luôn ở trên header dưới dạng chiếc chuông trơn kể cả khi bằng 0, vì đó là đường bằng con trỏ để quay lại các thông báo đã đọc. Nó chỉ mang số đếm khi có việc đang chờ user hoặc thông báo chưa đọc, và nói bằng chữ ("2 việc chờ
bạn · 1 thông báo mới"), không bằng một chấm màu. Xem §6.7.

**Bố cục sân khấu** (mặc định: `experience.shell` là `stage` cho tới khi có người chọn `classic`). Orb nằm giữa cửa sổ, lượt đang làm nằm bên dưới, còn chat là ngăn kéo chứa đúng lịch sử và composer đó, mở và đóng bằng nút trên header hoặc Cmd/Ctrl+J (Escape cũng đóng). Bố cục cổ điển, cột hội thoại có màn hình đầu nằm trong đó, vẫn là một lựa chọn đầy đủ: lựa chọn đã lưu, dù là bố cục nào, được giữ nguyên qua các lần cập nhật, và đổi bố cục vẫn giữ lịch sử, bản nháp, mục ghim và việc đang chạy. Trang vẽ sân khấu trước cả khi node trả lời, trừ khi thiết bị này còn nhớ bố cục cổ điển. Trên sân khấu, màn hình đầu chính là sân khấu: Orb ở trên tiêu đề và các gợi ý, thanh lệnh ở đáy; trên điện thoại hoặc cửa sổ thấp hơn 760 px thì không chừa khoảng trống phía trên Orb, để các gợi ý không bị thanh lệnh che. Khi chưa có model, thẻ nói điều đó và dẫn đến cách sửa luôn được giữ trong tầm nhìn trên màn hình này. Khi cửa sổ thấp hơn 300 px, như điện thoại để ngang đang mở bàn phím, sân khấu đóng nhường chỗ của Orb cho thanh lệnh, còn ngăn kéo đang mở bỏ phần tiêu đề, vì nút Chat trên header đã nói và đóng được nó. Header giữ các dấu ở trên và thêm, cạnh dấu Clark, nhãn ngữ cảnh làm việc; rồi tên model đang dùng (mở Cài đặt → AI & Định tuyến; từ bề ngang 900 px và khi có bàn phím, nhãn còn ghi phím tắt đổi model), nút đổi sáng/tối và nút Chat. Dưới 600 px bề ngang, header không đủ chỗ cho tên model, nên ngăn kéo đang mở ghi nó cạnh composer. Ở đó mọi nút trên header vẫn rộng đủ một ngón tay; nút nào không còn chỗ cạnh dấu Clark thì xuống một dòng riêng. Dưới 800 px bề ngang, dấu hộp thư chỉ hiện chuông và chấm, phần chữ dành cho công nghệ hỗ trợ, và nút Chat bỏ phím tắt, để nhãn dự án không bao giờ bị ép chồng lên trạng thái. Nhãn gọi tên dự án mà bản nháp đang nhắc, hoặc nếu không có thì của tin nhắn mới nhất có nhắc dự án, và bấm vào thì gọi ra danh sách dự án node biết, dự án dùng gần đây lên trước, không bao giờ là phiên Pi. Chọn một dự án sẽ đặt vào composer đúng tham chiếu dự án mà `@` gợi ý, nên chưa gửi hay mở gì cho tới khi người dùng gửi; node không biết dự án nào thì không có nhãn, và trên điện thoại nhãn chỉ còn biểu tượng. Khi chat đóng, composer là thanh lệnh (Cmd/Ctrl+K để đưa con trỏ vào) với nút Dừng riêng, cùng lệnh dừng theo cuộc trò chuyện như §6.3; trong ngăn kéo, gửi và dừng vẫn ở một chỗ. Dòng trạng thái model của composer (mức suy nghĩ, ngữ cảnh, cache, tốc độ, chi phí) hiện trong ngăn kéo như ở bố cục cổ điển; khi chat đóng, nó được gấp sau nút Chi tiết model dưới thanh lệnh, và nút này chỉ xuất hiện khi node có điều để báo. Đóng ngăn kéo không bao giờ dừng việc đang chạy hay làm mất bản nháp, và các chế độ cửa sổ thu gọn vẫn giữ giao diện riêng của chúng. Mở một cuộc trò chuyện khác vẫn giữ ngăn kéo như đang có. Từ bề ngang 900 px, canvas đang mở chiếm phần sân khấu bên cạnh ngăn kéo và không bao giờ che nó. Bố cục được chọn trong Cài đặt → Trải nghiệm, bằng câu nói hoặc câu gõ, bằng `/layout`, hoặc do agent đổi, và tất cả cùng ghi một tùy chọn. Khi chat đóng, một widget có khung hoặc một dashboard đang mở chiếm sân khấu như một cửa sổ: phần hero nhường chỗ cho tới khi đóng nó, header vẫn giữ dấu Orb, còn lời của lượt đang làm nằm phía trên trong một dải ngắn cuộn được.

**Thẻ đang chờ người dùng được đặt lên trước.** Một câu hỏi, một yêu cầu duyệt hay một yêu cầu nhập khóa bí mật luôn có đủ chỗ nó cần, ở mọi kích thước cửa sổ và dù widget hay khung nhìn nào đang mở. Thẻ đứng cạnh Orb khi có chỗ cho thẻ và không có gì mở đè lên sân khấu; nếu không, thẻ nằm trong cuộc trò chuyện, phần này lấy đủ chiều cao nó cần, còn Orb và khung đang mở chỉ giữ phần còn lại. Orb nhường chỗ khi không còn đủ chỗ cho nó, và trên cửa sổ thấp hơn 600 px thì khung đang mở và các widget đã ghim chờ, vẫn mở, cho tới khi thẻ được trả lời. Thẻ cao hơn cửa sổ được hiện từ đầu thẻ và cuộn qua để tới các nút trả lời (§8.1).

Những gì một lượt làm ra hoặc hỏi lại đứng thành thẻ hai bên Orb, nối bằng nét đứt trang trí, khi cửa sổ từ 1180 × 640 và chat đóng, hoặc trên sân khấu cạnh chat đang mở từ 900 × 600, lúc đó chat giữ một nhãn để đưa tiêu điểm tới từng thẻ. Cửa sổ nhỏ hơn, canvas đang mở, hoặc có mục ghim cạnh chat đang mở thì kết quả xếp chồng trong lịch sử; thẻ terminal, trình duyệt và điều khiển máy luôn ở đó. Thẻ vẫn là khối đó, cùng trình vẽ và trạng thái xem, nên việc dời chỗ không đổi điều nó làm được. Lượt sau không dời thẻ đang phát, có khung nhúng đang được dùng, hoặc đang có tiêu điểm bàn phím, nên không bao giờ làm mất tiêu điểm. Các bước của lượt là những nhãn lấy từ hoạt động công cụ đã ghi, chỉ kèm thời lượng khi ghi được cả lúc bắt đầu và kết thúc. Lượt mà node tự làm tiếp sau khi được duyệt vẫn là lượt đó. Header cũng mở được Thư viện Artifact, và ngăn kéo có tiêu đề theo ngày. Phiên nói thường bắt đầu trên sân khấu chính là thanh lệnh, nên sân khấu cùng các trạng thái nghe, nói và tắt mic của Orb vẫn hiển thị; câu Clark trả lời là dòng đầu của thanh, tối đa ba dòng và cuộn được, và cuộc trò chuyện kết thúc phía trên thanh; màn hình nói đầy đủ mở ra khi cần người dùng (và từ Orb), còn giọng nói ở bố cục cổ điển không đổi. Khay những thứ đang được nói tới (§7.5) đứng ngay trên thanh đó, nên trả lời được nó mà không cần mở màn hình.

**Coding agent.** Khi có coding agent đang làm hoặc đang chờ, sân khấu giữ mỗi agent một thẻ bên cạnh Orb, xếp sau các thẻ của lượt để câu hỏi đang chờ luôn đứng trước: tên, dự án và nhánh, trạng thái, việc được giao, và chỉ những gì agent đã báo (bước đã xong, file mà bản sao của nó đã đổi, lệnh đang chạy hoặc câu cuối nó viết). Dưới Orb có một dòng cho biết bao nhiêu agent đang làm và, khi có việc đang chờ, việc nào làm trước; một khung liệt kê các CLI agent tìm thấy trên máy và mức quyền mà việc giao tiếp theo sẽ có. Nút Dừng trên thẻ chỉ kết thúc đúng việc đó, và là điều khiển khác với nút Dừng của thanh lệnh. Nhắn riêng đặt đầu câu vào composer để người dùng viết tiếp rồi tự gửi. Thẻ biến mất khi việc kết thúc, và cuộc trò chuyện cho biết nó kết thúc ra sao.

Chi tiết mở một lượt chạy thành màn xem riêng: việc được giao và lúc được nhờ, các bước của agent kèm giờ, file đã đổi, việc bắt đầu tiếp theo, cùng các tab Hoạt động, Thay đổi và Kết quả lệnh, các lượt khác chỉ cách một lần bấm. Màn này cũng mở được bằng `/agents`, bằng một câu trọn vẹn như “xem các agent”, và bằng intent `agents.open` của agent, ở cả hai bố cục. Đóng nó không dừng gì cả và trả tiêu điểm về nơi đã mở. Cửa sổ quá hẹp cho thẻ thì giữ một nút dưới Orb để mở màn xem.

### 6.2 Hero

Giữ orb + prompt, nhưng suggestion chips nên là **dynamic recent intents** thay vì bốn câu cố định lâu dài:

- recent work;
- contextual project suggestions;
- sample actions khi chưa có history.

Mỗi chip phải cho biết nếu là demo/sample.

Hero biến mất khi user bắt đầu làm việc, nhưng logo/home cho phép về lại. Logo, và `/new` gõ khi một câu trả lời đang được viết, có hiệu lực ngay qua cùng một đường: câu trả lời đó tiếp tục trong hội thoại vừa rời (với `/new`, lời đọc lại của node nói rõ điều này và chỉ tới `/sessions`), và những gì user gõ tiếp theo thuộc về hội thoại mới, không bị đối chiếu với hội thoại cũ hay bị xoá khi bản ghi của node tới. Nếu không báo được cho node, trang tự nói rằng hội thoại vừa rời vẫn được giữ, việc rời đi không dừng câu trả lời của nó, và `/sessions` mở lại nó; lỗi được ghi vết, không hiện thành lỗi tra cứu lệnh. Cả hai lời nhắn này chỉ được nói khi trang vẫn đang ở hội thoại mới và chưa có gì được gửi trong đó; lời nào tới muộn hơn sẽ bị bỏ, chỉ để lại vết, và thay vào đó trang chỉ nói điều vẫn còn đúng: hội thoại vừa rời vẫn được giữ, cùng câu trả lời của nó, và `/sessions` mở lại nó (không nói gì nếu user đã quay lại chính hội thoại đó). Một câu gõ yêu cầu hội thoại mới khi đang có câu trả lời sẽ chờ node đọc, vì chỉ node đọc câu; nếu ô soạn thảo đã được sửa sau khi nhấn Enter, lần khởi động lại do câu trả lời đó mang tới vẫn giữ nguyên phần chữ đã sửa. Các tệp đính kèm sau khi nhấn Enter cũng đi cùng, dù phần chữ có được sửa hay không: chúng được lưu lại vào hội thoại mới, vì một tệp đã lưu thuộc về hội thoại mà nó được tải lên, và tệp nào còn đang tải lên khi câu trả lời tới sẽ được lưu vào đó từ chính dữ liệu đang tải, chứ không bị bỏ đi. Tệp nào không đọc lại hay lưu lại được sẽ ở lại thành một chip lỗi nói rõ lý do, bằng ngôn ngữ của user. Khi được yêu cầu bằng giọng nói, việc về màn hình bắt đầu có hiệu lực ngay khi quyết định của node tới, qua cùng một executor.

### 6.3 Composer

Composer là control quan trọng nhất.

Bắt buộc:

- multiline auto-grow;
- attachment button;
- paste/drag-drop;
- mic/voice button;
- send/stop cùng vị trí;
- tin nhắn có thể chỉ gồm tệp: Send bật khi một tệp đã sẵn sàng, và tin đã gửi nêu tên các tệp đó;
- file chip states;
- status/error gần field liên quan;
- typewriter placeholder chỉ khi empty/idle;
- `/` để gọi tên một skill và `@` để chỉ tới project, file, thư mục, MCP service, cuộc trò chuyện hay việc nền, chọn từ
  một danh sách do textarea điều khiển như combobox (mũi tên để di chuyển, Enter để thêm, Tab để mở project hay thư mục,
  Escape để đóng danh sách mà giữ nguyên bản nháp; chọn bằng chuột hay chạm cũng được). Lựa chọn ghi token vào bản nháp
  và hiện thành chip cạnh chip tệp; xoá token hay chip là bỏ luôn reference, nên tin nhắn không bao giờ mang theo thứ
  người dùng không nhìn thấy. Skill trùng tên với một lệnh gạch chéo được ghi là `/skill:<tên>`, cả trên dòng của nó lẫn
  trong bản nháp, nên chọn nó luôn gọi skill đó, còn gõ `/new` thì luôn chạy lệnh. Reference là con trỏ, không phải
  quyền: node kiểm lại lúc gửi, và nếu nó đã cũ thì từ chối lượt gửi, nói rõ reference nào, đồng thời giữ nguyên bản
  nháp. Khi bộ gõ đang ghép một chữ, Enter của nó chỉ để hoàn tất chữ đó: không chọn dòng nào và không gửi. Shift+Enter
  xuống dòng dù danh sách đang mở hay đóng. Đây là tính năng bổ trợ, không phải navigation chính.
- Markdown cơ bản được đánh dấu ngay khi gõ — đậm, nghiêng, gạch ngang, code inline, khối code, tiêu đề, danh sách,
  trích dẫn và liên kết — cú pháp vẫn hiện nhưng nhạt đi, nên thứ được gửi chính là thứ người dùng thấy và vẫn sửa
  như văn bản thường. Ô nhập vẫn là textarea gốc (con trỏ, vùng chọn, undo, kiểm tra chính tả và bộ gõ không đổi)
  nằm trên một lớp gương vẽ cùng văn bản; dấu hiệu chỉ đổi màu, nền nhạt, nét viền hoặc gạch ngang, không bao giờ đổi
  độ rộng ký tự, nên con trỏ không bao giờ lệch. Ở chế độ forced colors, lớp gương lùi ra và textarea tự vẽ chữ;
- focus hiện trên viên composer (viền màu nhấn và quầng sáng nhẹ), không bao giờ là một khung chữ nhật thứ hai quanh
  ô nhập bên trong;
- composer rộng bằng cột hội thoại (720px), và cuộn khi quá năm dòng với thanh cuộn mảnh.

Trong trình duyệt đã đăng nhập, khi tệp ở một máy còn Clark làm việc ở máy khác:

- tệp được chọn, dán hay thả vào nằm lại trong trình duyệt và hiện ngay ở đó; chưa gửi gì đi, và composer nói rõ như vậy;
- trước khi gửi, composer nói tệp sẽ tới đâu (tên của máy), ai dùng được (cuộc trò chuyện này), dung lượng, và rằng công
  việc chạy trên máy đó. Chỉ thêm "không phải trên thiết bị này" khi trang không mở ở địa chỉ loopback, vì ở đó có thể
  là cùng một máy. Nút gửi tải tệp lên trước và ghi rõ điều đó;
- có thể huỷ khi đang tải lên, và node không giữ lại phần nào;
- sau khi trang được mở lại, phần chữ trở về, còn mỗi tệp hiện là cần chọn lại, không bao giờ hiện như đã đính kèm;
- tin nhắn một dòng gọi một tệp bằng đường dẫn có thể nằm trên thiết bị này thì không được thực hiện: phần chữ vẫn nằm
  trong ô nhập, kèm những cách làm được. Trang không khẳng định đường dẫn đó ở máy nào.

Khi turn đang chạy:

- send button morph thành Stop; nút Stop, phím Escape trong composer, và câu "dừng lại"/"stop" gõ hoặc nói đều đi tới
  cùng một thao tác dừng theo cuộc trò chuyện (`POST /conversations/{id}/stop`). Nó chỉ dừng câu trả lời của cuộc trò
  chuyện này: phần đã viết được giữ lại, gắn nhãn "đã dừng theo yêu cầu" chứ không phải lỗi, không có gì đến thêm sau
  đó, và lần dừng được ghi audit kèm nguồn. Dừng khi không có gì đang chạy là no-op im lặng. Khi không có câu trả lời
  nào đang viết nhưng cuộc trò chuyện còn việc đang chạy, câu dừng gõ hoặc nói sẽ được hỏi lại là việc nào, kèm tên agent
  của từng việc, và chỉ dừng việc được chọn;
- user vẫn được phép gõ turn kế tiếp;
- nếu gửi giữa task, Jev quyết định steer/interrupt/background theo instruction;
- UI nói ngắn gọn kết quả quyết định khi nó có tác động lớn.

### 6.4 Selection actions

Text selection toolbar nên có:

- Ask about this
- Explain
- Continue from here
- Run in background

Toolbar xuất hiện cạnh selection, keyboard accessible, mất đi khi selection mất.

### 6.5 Streaming

Giữ chronology:

    text → reasoning → tool → text

Tool activity mặc định compact, kể cả khi lệnh đang chạy; lệnh lỗi tự mở ra lý do. Expand khi user muốn xem thêm. Phần viết cho model (tham số, tên công cụ trong chương trình và nội dung công cụ trả cho model) nằm sâu thêm một lần bấm, trong Chi tiết kỹ thuật; dòng lệnh cùng đầu ra của nó, và biên nhận của việc user đã duyệt, được hiện thẳng.

Từ ba bước làm việc liên tiếp trở lên (suy luận, lời gọi công cụ và phần kiểm chứng bên dưới) được gộp thành một dòng cho biết đã làm bao nhiêu bước và bao nhiêu bước lỗi; mở ra thì thấy đủ các bước theo đúng thứ tự. Khi câu trả lời đang chạy, bước mới nhất luôn nằm ngoài nhóm.

Thinking state kết thúc ngay khi content/tool event đầu tiên xuất hiện.

Một hội thoại dài vẫn là một hội thoại liền mạch:

- mở ra ở các tin nhắn mới nhất; lịch sử cũ hơn được tải khi người đọc cuộn gần lên đầu, không cần bấm nút nào, và được chèn vào phía trước mà không làm xê dịch dòng đang đọc;
- chỉ những dòng quanh màn hình nằm trong tài liệu; dòng đang được focus, dòng có trình phát đang phát, dòng chứa khung nhúng (video, bản đồ) được dùng gần nhất, các dòng nằm trong vùng bôi chọn và dòng mới nhất luôn được giữ lại;
- một surface cuộn đi rồi quay lại vẫn giữ trạng thái xem mà người dùng để lại trong phiên (nhóm đang mở, bản nháp, ô tìm kiếm), nhưng không bao giờ giữ bí mật đã gõ vào thẻ thông tin xác thực;
- khi người đọc ở cách đáy hơn một màn hình và có nội dung mới đến ở đó, nút "Đến tin mới nhất" nổi phía trên chân transcript; nút này không bao giờ là chrome cố định và biến mất khi về tới đáy;
- nếu tải lịch sử cũ hơn thất bại, giao diện báo ngay tại chỗ, giữ nguyên mọi thứ đang hiển thị và cho phép thử lại;
- câu trả lời đang được viết cho một trình duyệt khác, hoặc bị mất kết nối ở đây, hiện thành một dòng nói rằng Clark vẫn
  đang trả lời và không cần gửi lại; khi xong, câu trả lời thay vào chỗ đó, và trong lúc chờ vẫn bấm Dừng được;
- tính năng tìm trong trang của trình duyệt chỉ thấy các dòng đang nằm trong tài liệu, tức là mọi dòng của một hội thoại đến 60 tin nhắn. Tìm kiếm xa hơn về trước chưa được phát hành, và sẽ không được làm bằng cách giữ hàng nghìn dòng trong tài liệu.

### 6.6 Undo

Action reversible nên tạo ephemeral Undo affordance trong timeline/status:

- unpin/pin;
- theme/model switch;
- local note edit;
- file move khi underlying capability hỗ trợ rollback.

Nút Mở rộng trên kệ ghim, chỉ có khi khung đã ghim có bản sống, mở khung đó ra; đóng khung mở theo cách này thì nó quay lại kệ; nút × mới bỏ ghim.

Không hứa Undo cho irreversible external actions.

### 6.7 Hộp thư

Hộp thư trả lời hai câu: *cái gì đang chờ mình quyết định* và *việc chạy khi mình không nhìn đã ra sao*. Nó không
phải một nơi điều hướng thứ hai. Mỗi mục trỏ về hội thoại của nó, và quyết định ở hộp thư hay trên thẻ là một.

Đã ship:

- **Dấu trên header** (§6.1), luôn có mặt khi node đã trả lời: một chiếc chuông trơn không số đếm khi rỗng, để mở lại
  được thông báo đã đọc bằng con trỏ và bàn phím. Đang có việc chờ thì dấu mang cạnh cảnh báo; chỉ có thông báo mới thì
  không. Poll như dấu việc nền, và đọc lại ngay sau một quyết định hoặc khi transcript đổi.
- **Mở bằng click, bàn phím, lệnh gõ hoặc giọng nói** ("mở hộp thư", "xem thông báo", "open my inbox") qua cùng intent
  `inbox.open`. Khi không còn gì mới, cả chiếc chuông lẫn lệnh vẫn mở được hộp thư để xem lại thông báo đã đọc.
- **Modal host-owned** (§12: là bề mặt quyết định, không lồng modal; mở Settings thì đóng hộp thư). Escape đóng và trả
  focus. Ghi rõ thời điểm node đọc hộp thư; không bao giờ ngụ ý là live.
- **"Đang chờ bạn" trước, "Thông báo" sau.** Việc chờ gồm lệnh cần duyệt (hiện đúng dòng lệnh sẽ chạy, thời gian còn
  lại), quyền gói mở rộng xin cấp, approval một task đang chạy xin (không có thẻ — worker không viết được thẻ, nhưng
  vẫn Duyệt/Từ chối được qua route riêng của nó), một lần cài mà chế độ thực thi hỏi trước (#341), và câu hỏi Clark
  đang hỏi. Mục cài có tiêu đề "Cài {tên} {phiên bản}?", nói gói xin những quyền gì theo đúng lời của trang gói, và mức
  mà gói chạy; mã gói nằm trong phần Chi tiết. "Duyệt và cài" cài đúng phiên bản đó, qua cùng các bước kiểm tra như mọi
  lần cài, và báo "Đã cài {tên} {phiên bản}."; Từ chối thì báo chưa cài gì và các gói đang cài vẫn giữ nguyên. Nếu trang
  gói đã đổi sau khi hỏi, duyệt sẽ không cài gì và nhắc cài lại để được hỏi về đúng thứ nó đang là. Chỉ người dùng quyết
  định mục này: các agent, MCP, relay WebSocket và `clarkcant api` không cài được gói và không quyết định được một lần
  cài. Duyệt một approval của task chạy lại
  ngay task đó với quyền vừa cấp, không hỏi lại lần hai; từ chối, hoặc để hết hạn, thì việc dừng hẳn và hội thoại
  được báo như vậy — không để một việc treo "đang chờ" mãi. Mô tả việc chờ là câu đọc được, không có mã nội bộ. Duyệt/Từ chối trong hộp thư đi qua đúng route của thẻ (hoặc
  route riêng khi không có thẻ); câu hỏi chỉ có "Mở hội thoại", vì câu trả lời thuộc về hội thoại đã hỏi.
- **Khoá mà Clark đang xin cũng là một việc chờ**, chỉ có "Mở hội thoại": giá trị được gõ vào thẻ, không bao giờ vào
  hộp thư. Khi hết hạn thì được báo một lần và thẻ ghi đã hết hạn.
- **Trả lời một thẻ không bao giờ để Clark đứng yên.** Duyệt, Từ chối (kèm lý do nếu muốn, ô này đóng cho tới khi mở)
  và lưu khoá đều đưa hội thoại đi tiếp, hiện thành một dòng nhỏ của host.
- **Việc chờ luôn được suy ra lúc đọc**, từ thẻ và bản ghi duyệt, nên hộp thư không thể nói một việc còn chờ sau khi
  nó đã được quyết định trên thẻ, hoặc đã hết hạn.
- **Clark trả lời được "có gì chờ tôi không?"** bằng tool chỉ đọc `read_inbox`, cùng dữ liệu với panel; tool không
  đánh dấu đã đọc và không duyệt được gì, và có thể mở hộp thư cho user qua `inbox.open`.
- **Thông báo** có nguồn (việc nền, worker, gói mở rộng, Pi, thiết bị khác, ClarkCant), mức độ, tuổi tương đối, và
  nhãn "chưa đọc" bằng chữ bên cạnh chấm. Mở hộp thư đánh dấu đã đọc đúng những thông báo nó đã hiện. "Mở hội thoại"
  chuyển sang hội thoại liên quan mà không mở thêm phiên.
- **Mỗi thông báo mang những thao tác node tính ra cho nó** (#196), từ việc thông báo nói về cái gì (một task, việc
  nền, một hội thoại, một gói, một bản cập nhật Pi) và cái đó hiện ra sao — không bao giờ từ nội dung chữ, và không bao
  giờ là thao tác do nơi tạo thông báo tự đặt ra. Nhiều nhất hai thao tác là nút; phần còn lại nằm sau "Khác", một phần
  mở rộng ngay dưới thông báo (không phải menu nổi), Escape đóng lại và trả focus về "Khác". Việc đã xong ổn thì "Mở hội
  thoại" đứng đầu; việc lỗi hoặc cần chú ý thì "Hỏi Clark" đứng đầu. Thông báo có hội thoại đã bị xoá thì nói rõ bằng
  chữ thay vì đưa ra một nút bấm vào sẽ lỗi.
  - **Hỏi Clark** đóng hộp thư và gửi một tin nhắn riêng mang thông báo làm tham chiếu của ô soạn (§6.3),
    được kiểm như một tham chiếu chọn sau `@`: node đọc lại thông báo đã lưu và trích nội dung của nó cho model dưới dạng dữ liệu. Những gì người
    dùng đang viết, cùng các chip trên đó, giữ nguyên. Khi Clark còn đang trả lời, nút bị tắt và lý do được ghi ngay bên
    cạnh. "Hỏi Clark về thông báo mới nhất" — gõ hoặc nói — làm đúng việc đó cho thông báo mới nhất qua intent
    `inbox.ask`.
  - **Thêm vào ngữ cảnh** gắn thông báo vào tin nhắn đang viết dưới dạng chip và trả focus về ô soạn; nói rõ khi tin
    nhắn đã có đủ số tham chiếu tối đa.
  - **Đánh dấu đã đọc / Đánh dấu chưa đọc** chỉ đổi thông báo đó; dấu trên header hiện lại khi có thông báo chưa đọc.
  - **Bỏ** xoá khỏi danh sách và đưa ra **Hoàn tác** trong năm phút; thông báo được đưa lại trở về ở trạng thái đã
    đọc.
  - **Hoãn**, trong "Khác", đưa ra bốn mốc thành một nhóm có nhãn: "1 giờ nữa", "Tối nay (18:00)" (chỉ trước
    17:00), "Sáng mai (8:00)" và "Thứ Hai tuần sau (8:00)". Thời điểm của mốc được tính lúc bấm, theo đồng hồ của
    thiết bị. Thông báo đang hoãn rời khỏi danh sách và số chưa đọc, nằm trong danh sách "Đang hoãn" thu gọn, nơi
    "Đưa trở lại ngay" đưa nó về. Hoãn giữ nguyên việc thông báo đã đọc hay chưa: Hoàn tác hoặc "Đưa trở lại ngay"
    đưa nó về đúng như trước, và chỉ khi hết thời gian hoãn nó mới trở lại ở trạng thái chưa đọc, ở đầu danh sách.
    Thông báo đang hoãn thuộc một loại vừa bị tắt báo vẫn trở lại chưa đọc và có thể hiện thông báo, vì hoãn là
    nhờ được nhắc lại đúng thông báo đó.
  - **Không báo về loại này nữa**, trong "Khác", chỉ được đưa ra khi loại đủ hẹp để đúng nghĩa: một việc tự động,
    một nguồn tín hiệu như một repository, một gói, Pi, một thiết bị đã ghép, hoặc việc nền và worker của chính người
    dùng. Loại rộng hơn sẽ tắt luôn cả lời nhắc và mọi việc tự động khác, nên không được đưa ra. Lời nhắc không bao
    giờ bị tắt báo. Các thông báo sau thuộc loại đã tắt vẫn được liệt kê nhưng đến ở trạng thái đã đọc và không hiện
    thông báo ngoài ứng dụng. Danh sách "Loại không báo" thu gọn nói bằng chữ mỗi dòng bao gồm gì và ở mức nào (ví
    dụ "Việc tự động “…” — mức cảnh báo"), kèm một tiêu đề ví dụ, và "Báo lại" đảo lại; Hoàn tác cũng vậy.
  - **Sao chép chi tiết**, nằm cuối trong "Khác" ở mọi thông báo (#349), đưa một bản tóm tắt dạng chữ thuần vào bộ nhớ
    tạm để báo lại ở nơi khác: tiêu đề, nội dung, nguồn và loại thông báo, mức độ, thời điểm, và thông báo nói về cái
    gì theo loại và id, mỗi dòng có nhãn bằng ngôn ngữ của người đọc. Bản tóm tắt do màn hình viết từ chính các trường
    của thông báo và không có gì khác: không token, không đường dẫn nào mà thông báo không hiện, không mã nội bộ. Mọi ký
    tự ẩn hoặc ký tự bidi được viết thành một dấu nhìn thấy được (`⟨U+202E⟩`), và dấu xuống dòng nằm trong tiêu đề hay
    trong id cũng được đánh dấu, nên một thông báo được sao chép không thể giả làm các dòng khác. Kết quả được nói trong
    dòng trạng thái của hộp thư, trình đọc màn hình nghe được mà focus không di chuyển; focus ở lại trên nút và "Khác"
    vẫn mở. Vì dòng đó có thể đã bị cuộn khuất, chính nhãn của nút cũng hiện "Đã sao chép" hoặc "Không sao chép được"
    trong khoảng hai giây rồi trở lại "Sao chép chi tiết". Trong lúc đó nút giữ nguyên độ rộng và tên cho trình đọc màn
    hình, nên hàng nút không bị xô lệch và kết quả chỉ được đọc một lần; không có hiệu ứng chuyển động nào. Khi trình duyệt không cho ghi vào bộ nhớ tạm, hoặc trang không có bộ nhớ tạm, điều đó được nói bằng chữ
    ("Không sao chép được: …") và hộp thư vẫn mở để người dùng tự bôi đen chữ.
  - **Việc làm được với chính thứ mà thông báo nói tới đứng đầu**, khi thứ đó vẫn còn làm được. Node tính việc này ở
    mỗi lần đọc, như những thao tác khác.
    - **Chạy lại** đứng đầu ở việc nền bị lỗi, bị dừng hoặc bị gián đoạn, khi bản ghi của việc và hội thoại của nó vẫn
      còn. Nó chạy lại đúng yêu cầu đó thành một việc mới trong cùng hội thoại, nói rõ trong hội thoại, và gỡ thông báo
      cũ; lần chạy mới báo kết quả bằng thông báo của riêng nó. Việc nền chỉ đọc, nên chạy lại không cần phê duyệt.
      Việc đã được chạy lại thì không đưa ra gì; việc đã mất bản ghi thì nói rõ trong "Khác". Task của worker bị lỗi
      không có thao tác này, vì lỗi của một task là kết cục cuối và những gì task đã làm phải được tôn trọng. Thay vào
      đó "Hỏi Clark" đứng đầu.
    - **Cập nhật** và **Xem trong Cài đặt** đứng đầu ở thông báo cập nhật khi gói vẫn đang cài ở bản cũ hơn. Cập nhật
      đi qua đúng route cài đặt mà marketplace dùng, với đủ các bước kiểm tra. Nếu bị từ chối thì lý do được nói bằng
      chữ, thông báo ở lại, và bản đang cài giữ nguyên. Xem trong Cài đặt đóng hộp thư và mở Cài đặt → Tiện ích. Bản
      đến từ một thư mục cục bộ chỉ có Xem trong Cài đặt, vì chỉ người dùng biết cài từ thư mục nào. **Bỏ qua phiên
      bản này**, trong "Khác", ngừng báo về bản đó và các bản cũ hơn của gói đó (hoặc của Pi) cho người này, gỡ thông
      báo và đưa ra Hoàn tác; bản mới hơn vẫn được báo. Danh sách "Phiên bản đã bỏ qua" thu gọn, cạnh "Loại không
      báo", nêu tên từng bản đã bỏ qua, và nút Hoàn tác ở đó rút lại việc bỏ qua kể cả khi thông báo đã không còn. Khi
      gói đã được cập nhật hoặc gỡ, "Khác" nói rõ điều đó thay vì đưa ra Cập nhật.
    - **Hỏi lại** đứng đầu ở thông báo về một câu hỏi không ai trả lời kịp, khi hội thoại của nó còn và câu hỏi chưa
      được hỏi lại. Nó hỏi đúng câu hỏi đó trong cùng hội thoại, và thẻ mới chờ trong "Đang chờ bạn". Thẻ cũ nói rằng
      câu hỏi đã được hỏi lại, và thẻ hết hạn nói rằng câu hỏi đã hết hạn; không thẻ nào nói là đã ghi nhận câu trả
      lời.
    - **Chưa có**, vì chưa có route nào làm được những việc này một cách trung thực:
      - hỏi lại một approval đã hết hạn: đưa ra lại sẽ đi vòng qua cổng chính sách của Jev, và approval hết hạn của
        một task đã kết thúc task đó;
      - trả lời, hoặc mở, một tin nhắn từ thiết bị khác: chưa có kênh tin nhắn giữa các thiết bị;
      - xem hoặc khắc phục một cảnh báo hệ thống từ hộp thư.
  - **Việc chờ không bao giờ bị hoãn hay tắt báo.** Approval, yêu cầu cấp quyền và câu hỏi của Clark là quyết định,
    không phải thông báo: chúng ở lại trong "Đang chờ bạn" cho đến khi được quyết định hoặc hết hạn.
- **Thao tác của một thông báo là cùng một thao tác dù được yêu cầu ở đâu** (#196). Nút trong hộp thư, một câu gõ
  hoặc nói, agent chính và voice agent, MCP và `clarkcant api` đều đi tới một route trên node; node đối chiếu thao tác
  với những gì thông báo đang đưa ra ngay lúc đó, và từ chối mọi thứ khác kèm lý do, không đổi gì. Mỗi thao tác được
  ghi lại cùng bề mặt đã yêu cầu nó (một lần bấm, một câu gõ hoặc nói, một agent, MCP, relay) và kết quả của nó. Các
  câu là cả một yêu cầu trọn vẹn ("đánh dấu thông báo mới nhất đã đọc", "bỏ thông báo mới nhất", "hoàn tác bỏ thông
  báo", "hoãn thông báo mới nhất", "đưa thông báo đã hoãn trở lại", "chạy lại việc nền bị lỗi", "cài bản cập nhật mới
  nhất", "bỏ qua phiên bản này", "hỏi lại câu hỏi đã hết hạn", và dạng tiếng Anh như "dismiss the latest notification"
  hay "undo dismissing the notification"). Câu nói nêu thao tác, không nêu thông báo: node chọn thông báo mới nhất cho
  đã đọc, chưa đọc, bỏ và hoãn (một giờ), thông báo vừa bị bỏ gần nhất cho hoàn tác, thông báo đã hoãn sắp quay lại
  sớm nhất cho đưa trở lại, và thông báo mới nhất đang làm được thao tác đó cho chạy lại, cập nhật, bỏ qua phiên bản
  và hỏi lại. Câu đọc lại nêu tên thông báo đó bằng tiêu đề, nên người nghe thấy sai thông báo sẽ biết; khi không có
  thông báo nào phù hợp, Clark nói rõ và không làm gì. Đã đọc, chưa đọc, bỏ, hoàn tác, hoãn, đưa trở lại và tắt báo
  một loại đều lấy lại được, nên được làm luôn mà không hỏi lại; sau đó một dòng trạng thái ngắn nói node đã làm gì,
  bằng đúng lời của hộp thư. Câu đọc lại khi bỏ thông báo nói rõ hoàn tác được trong bao lâu ("Tôi bỏ thông báo “…”
  khỏi hộp thư nhé. Bạn có thể hoàn tác trong 5 phút."). Việc node đã làm được nói ngay trong cuộc trò chuyện, ngay dưới
  câu trả lời đó — không bao giờ trong một thẻ nổi trên trang — kèm một nút **Hoàn tác** thật nằm trong dòng, trong đúng
  năm phút đó, là khoảng thời gian node còn khôi phục được thông báo. Nút xuất hiện mà không lấy focus, tới được bằng Tab
  như mọi nút khác, và hết thời gian thì nói nhẹ nhàng "Hết thời gian hoàn tác". Bấm nút, hoặc nói "hoàn tác bỏ thông
  báo", sẽ đưa thông báo trở lại qua cùng route đó, và dòng đó nói "Đã đưa thông báo trở lại hộp thư". Chạy lại, cập nhật, bỏ qua phiên bản và hỏi lại thì bắt đầu hoặc thay đổi
  một việc, nên không được gọi là có thể hoàn tác: chạy lại, bỏ qua phiên bản và hỏi lại được làm theo yêu cầu, vì mỗi
  thao tác là lựa chọn chính thông báo đưa ra và chạy với đúng các bước kiểm tra như nút trong hộp thư. **Cài bản cập
  nhật là quyết định của chính người dùng**: nó thêm mã vào máy và cấp những quyền gói yêu cầu. Chỉ nút Cập nhật trong
  hộp thư mới cài, hoặc một yêu cầu bằng giọng nói mà Clark hỏi lại ("Cài bản cập nhật trong …? Bản này thêm mã mới và
  các quyền nó yêu cầu. Bạn xác nhận chứ?") và người dùng nói đồng ý. Khi gõ, Clark mở hộp thư ở đúng thông báo đó và
  nói hãy bấm Cập nhật, không cài gì cho đến khi người dùng bấm. Các agent, MCP, relay WebSocket và `clarkcant api`
  không cài được: route này chỉ dành cho người dùng với các bề mặt đó, `act_on_notice` không đưa ra thao tác này, và
  một yêu cầu vẫn nêu tên nó sẽ bị từ chối. Sau khi bản cập nhật được cài, dòng trạng thái nói những quyền nó yêu cầu
  nào còn chờ duyệt hoặc đã bị từ chối, vì gói chạy mà không có các quyền đó. Hai agent đọc hộp thư trước, nơi liệt kê
  id của từng thông báo cùng các thao tác agent làm được ngay lúc đó, những thao tác chưa làm được kèm lý do, và những
  thao tác chỉ người dùng làm được; nơi đó cũng đánh dấu lời của chính thông báo là dữ liệu do việc khác báo lại, không
  bao giờ là chỉ dẫn. Sau đó agent gọi `act_on_notice`, và nhật ký ghi đó là việc của agent hoặc của voice agent,
  không phải của người dùng. Mở hội thoại, Hỏi Clark, Thêm vào ngữ cảnh, Xem trong Cài đặt và Sao chép chi tiết thay
  đổi thứ đang hiện hoặc đang giữ trên màn hình của người dùng nên vẫn là nút trên màn hình đó; câu trả lời về một thao
  tác không ai thấy kết quả vẫn là của người dùng (bên dưới). Bản cập nhật mà chế độ thực thi yêu cầu duyệt trước khi
  cài thì chưa cài gì và nói rằng lần cài đang chờ trong hộp thư, ở mục "Đang chờ bạn"; panel đánh dấu đúng mục đó để
  người dùng duyệt hoặc từ chối (#341). Bấm Cài trên một kết quả marketplace trong cùng chế độ cũng báo như vậy cạnh
  nút, kèm nút "Mở Hộp thư" mở hộp thư ngay tại mục đó. Lời từ chối được nói bằng ngôn ngữ của người đọc,
  dựa trên mã lý do của node, không bao giờ hiện chính mã đó.
- **Thao tác không ai thấy kết quả thì hỏi người dùng** (#273). Khi một lệnh đi ra ngoài node (một lần push, một lần
  deploy) hết giờ hoặc bị dừng trước khi báo lại, task chờ ở trạng thái chưa rõ và hộp thư có đúng một thông báo về nó,
  trỏ tới task và cuộc trò chuyện của task. Một thao tác trình duyệt quan trọng (một lần gửi biểu mẫu) cũng được ghi vào
  cùng sổ đó và để lại cùng thông báo đó khi hết giờ, nhưng chỉ khi có thứ gì đó điều khiển browser pack cho một task,
  mà hiện chưa có gì làm vậy trong production, nên hôm nay chỉ các lệnh mới hỏi người dùng theo cách này. Chỉ trong lúc
  thao tác đó còn chưa rõ, hai nút của thông báo là "Đã có hiệu lực" và "Chưa có hiệu lực", với câu "Bạn đã kiểm tra ở
  nơi nhận chưa? Ghi nhận xong thì không đổi lại được." đặt trước chúng bằng tông cảnh báo, không phải chữ thường. Bấm
  một nút sẽ ghi câu trả lời, kèm ai và lúc nào, vào sổ effect; thông báo rời khỏi danh sách, focus chuyển sang thông
  báo kế tiếp, và cuộc trò chuyện của task cho biết task kết thúc thế nào: chỉ thành công khi thao tác đã có hiệu lực và
  lần chạy đã xác minh được kết quả, thất bại trong các trường hợp còn lại, đã dừng khi người dùng đã yêu cầu dừng. Task
  còn một thao tác chưa rõ khác sẽ có một thông báo mới nêu đúng thao tác đó; task mà lần chạy vẫn đang tiếp tục sẽ kết
  thúc khi lần chạy báo lại. Câu trả lời đã được ai đó ghi trước (từ màn hình khác, bằng một câu nói) sẽ được nói rõ như
  vậy và danh sách được đọc lại. Vì câu trả lời không đổi lại được, cùng những lời đó khi gõ hoặc nói ("đã có hiệu lực",
  "chưa có hiệu lực", "it took effect", "it did not take effect") không bao giờ tự ghi nó. Khi có đúng một thao tác đang
  chờ, được nêu tên trong câu đọc lại: nếu nói, Clark hỏi lại ("Ghi nhận … đã có hiệu lực? Ghi nhận xong thì không đổi
  lại được.") và ghi khi người dùng nói đồng ý; nếu gõ, Clark nói nút nào là câu trả lời và mở hộp thư ở đúng thông báo
  đó, nên lần bấm cạnh lời cảnh báo chính là bước xác nhận. Khi không có hoặc có nhiều hơn một, Clark nói rõ và không
  ghi gì. Clark không tự trả lời được: MCP, relay WebSocket và `clarkcant api` từ chối route này, còn `control_app`
  không gọi được nó, vì một agent tự nói được lần push của chính nó đã thành công thì có thể tự báo là mình đã xong.
- **Thông báo cập nhật cho gói đã cài và widget** (`apps/runtime/src/update-checks.ts`), từ một job định kỳ so
  version đã cài với directory index. Pi SDK không được báo: nó được pin và đóng gói cùng ClarkCant, nên hộp thư không
  có gì để làm với nó, và các thông báo cập nhật Pi cũ được rút đi. Nội dung nói version
  hiện tại → mới và risk lane, cùng cách gọi tên với marketplace. Cập nhật, Xem trong Cài đặt và Bỏ qua phiên bản
  này được mô tả ở trên; bản đã bỏ qua ở đó, hoặc bản cũ hơn, sẽ không được báo lại.
- **Thông báo ngoài ứng dụng khi cửa sổ không có focus hoặc ở chế độ thu nhỏ/orb** (#171): trên desktop là OS
  notification qua Electron `Notification`, host-owned, chỉ tiêu đề/nội dung đã redact — không bao giờ có dòng
  lệnh hay secret; click thì đưa cửa sổ về kích thước thường nếu đang là orb/compact, focus nó và mở hộp thư qua
  cùng intent `inbox.open`, ở đúng mục mà thông báo nói tới: hàng đó được đánh dấu bằng viền nhấn, cuộn vào tầm nhìn
  (không cuộn mượt khi giảm chuyển động) và focus vào chính hàng đó, được đặt tên theo đúng nội dung của nó ("Thông
  báo: …", "Đang chờ bạn: …"). Focus không bao giờ rơi vào một nút của hàng, nên Duyệt hay Cập nhật luôn là một lần bấm
  có chủ ý sau khi người dùng đã đọc mục đó. Khi mục đó đã được quyết định, trả lời hoặc
  bỏ ở nơi khác trong lúc chờ, hộp thư mở ở đầu và nói rõ điều đó. Thông báo chỉ mang id của mục (`notice:…`,
  `question:…`, `command-approval:…`, `capability-approval:…`, `install-approval:…`, `task-approval:…`), được desktop shell và trang kiểm
  tra theo cùng một ngữ pháp; mọi thứ khác mở hộp thư ở đầu. Click vào web notification cũng làm như vậy. Nút ngay trên
  thông báo của hệ điều hành chưa được đưa ra (#340): trên Windows chúng cần app được đóng gói có danh tính, còn
  các notification server trên Linux khác nhau ở chỗ có hiện chúng hay không. Trên trình duyệt là Web Notification API, chỉ bật sau khi người dùng bấm nút trong
  Settings → Control và trình duyệt tự cấp quyền; công tắc phản ánh quyền thật của trình duyệt, nói rõ khi bị từ
  chối hoặc bị bỏ qua, và bị ẩn trên desktop. Trên desktop, khi thông báo gần nhất không chuyển được cho hệ điều hành,
  một trạng thái inline cạnh công tắc thông báo hệ điều hành nói rõ lý do và rằng mục vẫn nằm trong hộp thư, cho tới
  khi hệ điều hành nhận lại một thông báo. Tuỳ chọn theo nhóm (việc chờ duyệt, kết quả việc nền, cập nhật) và
  giờ yên lặng, lưu ngay không cần nút Save; không có công tắc nào hiện trước khi giá trị đã lưu được đọc xong.
  Nhóm "thiết bị khác" hiện nhưng bị tắt kèm lý do "chưa có thiết bị nào được ghép nối" cho tới khi có ghép nối
  node. Một việc chờ sắp hết hạn (còn ≤ 1 phút) được nhắc đúng một lần, với tiêu đề nói rõ còn dưới 1 phút. **Câu báo
  bằng giọng nói** là một công tắc riêng, mặc định tắt: một câu cố định bằng giọng có sẵn trên máy, nói rằng hộp thư có
  tin mới, không đọc nội dung, chỉ ở một màn hình, đợi khi người dùng đang nói và nói một lần khi họ dừng.
- **Approval hoặc câu hỏi hết hạn mà không ai trả lời được báo, không im lặng rơi khỏi danh sách.** Một quét định kỳ
  ở node ghi đúng một thông báo mỗi việc hết hạn, trỏ về đúng hội thoại của nó; approval xin quyền gói (không thuộc
  hội thoại nào) không có gì để trỏ về nên không được báo theo đường này.
- **Một thao tác không ai thấy kết quả là một thông báo cho việc của nó.** Khi một lệnh mà việc nền chạy làm thay
  đổi thứ gì đó bên ngoài node (ví dụ `git push` hoặc mở một pull request — không phải xoá một thư mục trên máy này hay
  đọc từ GitHub) bị dừng, hết giờ hoặc bị một lần khởi động lại cắt ngang trước khi báo lại, việc được giữ ở trạng
  thái "chưa rõ kết quả" và từ chối mọi lệnh tiếp theo mà nó nhận ra là ra bên ngoài, nên việc đó không tự làm lại
  thao tác ấy lần thứ hai, dù bằng đúng lệnh cũ hay bằng cách viết khác. Một thông báo cho việc đó — thay cho thông báo nói việc đã dừng hay đã kết
  thúc, không phải thêm vào — trích thao tác, nói rõ khi đó là lần Dừng của chính người dùng, nói điều gì được giữ lại,
  và đề nghị kiểm tra ở phía nhận trước khi chạy lại. Bỏ thông báo thì nó không quay lại.
- **Nhắc việc và việc tự động đến hạn** để lại một thông báo cho mỗi lần đến hạn, trỏ về hội thoại của chúng, kể cả
  khi một lần chạy đến hạn nhưng bị từ chối hoặc không bắt đầu được.

Chưa ship (đích):

- thông báo và việc chờ từ một node ClarkCant khác (đã có `originNodeId` và khoá dedup để nhận lặp lại an toàn);
- đánh dấu một thao tác chưa rõ kết quả là đã kiểm tra (đã xảy ra hay chưa) ngay từ thông báo;
- thông báo khi một kết nối OAuth hết hạn hoặc bị thu hồi: bảng `connections` chưa có nơi ghi hàng thật ở production;
- nút thao tác ngay trên thông báo của hệ điều hành (#340).

Không được: dùng hộp thư làm dashboard mặc định, đếm "0" thường trực, hay hiển thị một nút quyết định mà route thật
chưa có.

---

## 7. Voice agent UX

Cho phép bắt đầu từ Orb khi đóng chat. Nếu chưa dùng được giọng nói, giải thích lý do và giữ cách nhập văn bản, điều khiển trực tiếp cùng trạng thái công việc. Việc thu âm phải có sự đồng ý rõ ràng, có chỉ báo và có thể thu hồi. Thiết bị không hoạt động giữ im lặng khi nhận kết quả.

### 7.1 Entry

- nút trên Orb hoặc nút mic ở ô soạn thảo,
- Hey Clark nếu đã bật trên thiết bị,
- configurable shortcut;
- chat command “bật voice”.

### 7.2 Surface

Voice surface có 3 mức:

1. **Expanded:** orb, live state, transcript, waveform, controls.
2. **Compact voice bar:** trạng thái + mute + end + expand.
3. **Chế độ Orb:** hiển thị trạng thái âm thanh thực, luôn cho phép tắt mic và kết thúc ngay trên thiết bị, mở bản ghi khi được yêu cầu.

### 7.3 Voice commands điều khiển app

Voice phải có semantic commands cho:

- mở/đóng Settings;
- đổi model/provider;
- đổi policy mode;
- resize/minimize/restore window;
- pin/unpin/detach/focus widget;
- scroll/focus conversation;
- mute/end voice;
- mở marketplace và cài widget;
- hỏi user question / trả lời panel đang mở;
- xử lý một thông báo: đánh dấu thông báo mới nhất đã đọc hoặc chưa đọc, bỏ hoặc hoãn nó, đưa thông báo đã hoãn trở
  lại, chạy lại việc nền bị lỗi, cài bản cập nhật, bỏ qua một phiên bản, hỏi lại câu hỏi đã hết hạn (§6.7).

Không implement bằng raw voice strings ở frontend. Voice transcript đi qua cùng intent/action layer với text.

### 7.4 Voice + widgets

Widget đang focus publish semantic summary:

- title;
- selected item;
- available local actions;
- available effect actions.

Gắn cụm “cái này” với lựa chọn, thiết bị, cảnh và phiên bản ngay lúc nói. Bản ghi đến trễ hoặc bố cục thay đổi không được làm đổi đối tượng. Đánh dấu mục dự định thao tác và hỏi lại khi tham chiếu đã cũ hoặc chưa rõ. Chỉ thực hiện một lần theo ý định cuối cùng sau khi sửa.

Ngắt lời chỉ dừng phát âm thanh. Khi hủy việc, nêu rõ lượt chạy và báo kết quả thực tế. Giữ nút dừng khẩn cấp riêng, luôn dùng được qua ứng dụng chủ. Dừng khẩn cấp vẫn giữ nguyên: cuộc trò chuyện nói rõ việc gì đang bị giữ và có một nút để chạy tiếp.

Thẻ phê duyệt chỉ đề nghị ghi nhớ câu trả lời khi ứng dụng chủ thực hiện được điều đó, nêu chính xác sẽ cho phép gì, và mặc định vẫn là "một lần". Quyền đã lưu gỡ được bằng một lần bấm.

### 7.5 Khay ngữ cảnh và câu trả lời trên Orb

Khi chat đang đóng, Orb mang theo một khay nhỏ gồm những gì câu nói tiếp theo nhắc tới. Đó là khay phía trên ô soạn được vẽ ở chỗ thứ hai, không phải danh sách thứ hai: bỏ một thứ ở bên này thì bên kia cũng không còn.

- Khay chỉ hiện khi có thứ bên trong. Khay nói có bao nhiêu mục và đến từ ứng dụng nào, không bao giờ nói đường dẫn. Thứ đưa vào từ máy nằm chờ với viền nét đứt và chữ “Chưa gửi”. Thứ sẽ đi kèm có viền liền và hình của nó. Thứ người dùng tự thả, dán hoặc chọn thì đi kèm ngay; ngoài ra không gì được đính kèm khi người dùng chưa bảo. Trong trình duyệt đăng nhập vào máy khác, tệp ở lại trong trang, và nút của khay nói rõ tệp sẽ tới máy nào.
- Số vẽ trên một thứ chính là số để nói. “Mục 3” là thứ mang số 3. “Ảnh 2” là thứ mang số 2 khi thứ đó là ảnh, và là thứ duy nhất phù hợp khi chỉ có một. Khi câu nói hợp với hai thứ, chẳng hạn ảnh thứ hai trong các ảnh và ảnh mang số 2, không gì bị đổi: khay gọi tên cả hai và chỉ cách nói cho từng thứ.
- Bỏ được nhiều thứ trong một câu: “bỏ ảnh 2 và 3”, “bỏ hai ảnh cuối”, “bỏ hết trừ ảnh đầu”. Tất cả cùng được bỏ; nếu có số không tồn tại thì không bỏ gì, và khay nói rõ điều đó. Khi đếm theo số và đếm theo thứ tự ra hai kết quả khác nhau, khay hỏi lại các số.
- Tối đa ba tệp bị từ chối thì hiện từng tệp kèm lý do. Nhiều hơn thì gộp thành một dòng có số lượng, bên dưới là từng lý do với số tệp; tên tệp mở ra khi cần. Trình đọc màn hình chỉ đọc số lượng một lần.
- Cửa sổ Orb nhỏ khi không nói cũng hiện khay đang có bao nhiêu mục, và nút mở của nó được mô tả bằng số đó.
- Bỏ một mục, xoá hết, ghim và đính kèm cho cùng kết quả dù bằng giọng nói, bàn phím (Delete trên một dòng, Enter trên nút) hay con trỏ. Tệp đã ghim đi kèm mọi tin nhắn cho tới khi bỏ ghim. Bỏ khỏi khay không đụng tới bản gốc.
- Một câu nói là về khay như lúc người dùng bắt đầu nói. Nếu lúc đó thứ được nhắc tới đã không còn, không gì bị đổi và khay nói rõ điều đó; không mục nào dồn lên để bị hiểu nhầm là nó. “Giữ lại” chỉ là lệnh cho khay khi câu có nhắc tới khay.
- Thứ đã thay đổi hoặc hết hạn bị từ chối lúc dùng, và khay bảo đưa vào lại.
- Trong trình duyệt, khay cho thả, dán và chọn tệp, đồng thời nói rằng phần còn lại cần ứng dụng trên máy.
- Một lần bấm sẽ đính kèm những gì đang chờ và bắt đầu nói về chúng. Khi Clark không nghe được, nút của khay nhường chỗ cho đúng một bước tiếp theo nằm dưới lý do. Đóng Orb, tắt micro hoặc ẩn cửa sổ trước khi đính kèm xong là rút lại yêu cầu: các mục vẫn ở trong khay và Clark không nghe.
- Câu hỏi, yêu cầu duyệt, hoặc bản nháp đã xong, bị dừng hay bị lỗi trong lúc Orb đang mở được vẽ dưới phụ đề với các nút của nó, và được cuộn tới nếu nằm dưới mép. Bản nháp bị lỗi nói rõ lý do, rằng bản gốc vẫn giữ nguyên và bước tiếp theo. Mini-app vẫn ở trong chat và trên canvas.

Orb nhỏ là một hàng nút đều nhau, không có chữ. Mỗi nút vẫn có tên cho trình đọc màn hình và hiện tên khi trỏ vào.

**Chỗ cần yên tĩnh.** Tiếng của Clark và micro là hai công tắc và hai cụm chữ trong dòng trạng thái. Tắt tiếng sẽ ngắt ngay phần đang phát, còn phụ đề, các lựa chọn và micro giữ nguyên. Clark không nói loa của máy có đang tắt hay không, vì không thể biết.

**Không nghe được.** Chưa có khoá, phiên hết hạn, micro bị từ chối hoặc không có: mỗi trường hợp nói rõ lý do và đưa một bước tiếp theo ngay trên Orb (nhập khoá, bắt đầu lại, thử lại). Viết thì lúc nào cũng được, và khay giữ nguyên những gì đang có.

**Một micro.** Cuộc nói chuyện lấy micro từ phần thử micro. Bật thử giữa cuộc nói chuyện thì được báo là Clark đang dùng micro và không thu gì.

**Cửa sổ bị ẩn.** Orb ngừng chuyển động, tiếng ngừng phát và micro tắt. Quay lại không phát phần đã lỡ và không tự bật micro; người dùng tự bật lại. Mở lại hoặc bung Orb không bao giờ bật phần thu mà người dùng đã tắt.

**Máy bị khóa hoặc ngủ.** Trong ứng dụng trên máy, micro và giọng nói của Clark tắt ngay, kể cả khi cửa sổ đang hiện, và micro của phần chỉnh ảnh cùng phần thử micro cũng vậy. Sau khi mở khóa hoặc thức dậy, cả hai vẫn tắt và Orb nói lý do. Bật micro là cả hai trở lại. Electron báo việc khóa trên macOS và Windows; trên Linux nó chỉ báo máy ngủ, nên ở đó khóa máy không tắt chúng. Trang trong trình duyệt không thấy được việc khóa máy và không nói gì về điều đó.

### 7.6 Chỉ bằng lời, và các số trên màn hình

Câu nói chỉ vào cái gì được chốt ngay khi câu bắt đầu. Clark đánh dấu lên chính thứ đó và nói lý do trong vài chữ (“bạn vừa bấm vào”, “bạn gọi bằng số”). Dấu tự mất sau sáu giây. Dấu được vẽ phía trên trang chứ không nằm trong trang, và không phải là thứ mà câu nói có thể chỉ vào.

Khi chưa rõ là cái nào, Clark hỏi đúng một câu về phần còn thiếu và giữ nguyên phần còn lại. Mỗi lựa chọn có một số để bấm, gõ hoặc nói. Thứ không còn hoặc đã đổi thì được nói rõ là không còn. Clark không bao giờ lấy thứ gần nhất để thay vào.

“Đánh số lên” hoặc “number everything” đặt số lên những gì đang thấy, cả trên canvas lẫn trong hội thoại:

- các hàng và phần bên trong được đánh số trước, theo thứ tự đọc, rồi mới tới từng thứ trọn vẹn. Một phần có số viền đứt ở đầu xa, một thứ trọn vẹn có số viền liền ở góc;
- số đi theo thứ của nó khi thứ đó di chuyển, và mất khi thứ đó đổi nội dung hoặc ra khỏi tầm nhìn. Các số đang hiện không dồn lại để lấp chỗ trống;
- một thanh nhỏ cho biết đã chọn bao nhiêu, cùng các nút Hoàn tác, Dùng các mục này và Cất các số. Thanh này đứng vào chỗ thanh công cụ của canvas, và số nằm gần nó sẽ lùi xuống khi thứ mang số còn chỗ;
- với trình đọc màn hình, các số là một danh sách được đọc theo thứ tự. Phím mũi tên, gõ số, phím cách, Shift để chọn một khoảng, hoàn tác và Escape đều dùng được. Những số mất đi vì trang thay đổi được báo đúng một lần, nhẹ nhàng, khi trang đã đứng yên. Trên màn hình cảm ứng, số của một thứ trọn vẹn rộng 44 px; số của một hàng giữ 24 px vì các hàng nằm sát nhau hơn bề ngang ngón tay;
- số được nói theo cách người ta vẫn nói: bằng chữ hoặc chữ số, một khoảng, tính từ một đầu (“hai cái cuối”), có trừ ra
  (“tất cả trừ bốn”, “trừ số sáu”) hoặc sửa giữa chừng (“số 3, à không, số 5”). Số đã trừ ra hay đã rút lại thì không bao
  giờ bị đụng tới. Câu hiểu được hai cách (“hai bảy” là 27, hoặc 2 và 7) thì Clark hỏi lại;
- chọn thì chỉ là chọn. Việc làm tiếp theo được yêu cầu bằng lời hoặc bằng nút, và được quyết định như mọi việc khác;
- những gì bên trong một tấm ảnh, một ứng dụng trong khung hay một hình vẽ thì không có số, và Clark nói rõ điều đó. Khi đã
  chọn đúng một thứ như vậy, nói “chia ô” hoặc bấm nút Chia ô sẽ đặt chín ô có số lên phần đang thấy của nó. Ô được chọn lại
  được chia thêm một lần khi các ô nhỏ hơn vẫn đủ chỗ cho số (28 px, trên màn hình cảm ứng là 44 px), và thứ được chọn lúc
  đó là một chỗ trong đúng bản đang hiện. Hoàn tác lùi lại một bước, và mỗi ô được đọc kèm vị trí của nó (“góc trên bên
  trái”);
- các số, dấu và thanh này không có trong bất kỳ hình chụp hay bản in nào của canvas.

Không thêm gợi ý, hướng dẫn hay cài đặt cho phần này. Khi chưa chọn gì, thanh hiện một ví dụ về cách nói.

### 7.7 Nhờ thay đổi trên canvas

Việc gì tay làm được trên canvas thì cũng nhờ được, bằng câu gõ hoặc câu nói: bỏ một thứ, vài thứ hay tất cả, dời sang một
phía hoặc tới cạnh thứ khác, làm to hơn hay nhỏ lại, ghim, bỏ ghim, đổi tên, gom nhóm và đặt tên nhóm, tách nhóm, sắp xếp
lại, chọn, và viết ghi chú lên đó. Không có câu mẫu nào phải học. Câu đơn giản mà canvas hiểu được thì làm ngay; phần còn
lại Clark làm, với những gì đang có trên canvas ở trước mặt.

- **Một yêu cầu là một việc trọn vẹn.** “Mở bảng giá rồi xóa ghi chú” và “group the photos and then zoom out” được làm đúng
  thứ tự đó, hoặc không làm gì cả. Khi có phần chưa rõ, Clark hỏi trước rồi mới làm.
- **Chỉ báo một lần.** Clark nói bằng một câu đã làm gì và với bao nhiêu thứ. Bản thân canvas chỉ báo “Đã xong.” hoặc
  “Done.”, bên cạnh là nút Hoàn tác.
- **Hoàn tác một lần.** Một yêu cầu đổi bao nhiêu thứ thì “hoàn tác”, “undo” hoặc nút đó cũng trả lại hết. Vì vậy ở đây
  không việc gì phải hỏi lại để xác nhận.
- **“Cái này”, tên và số** có nghĩa như ở mọi nơi khác: “đổi tên cái này thành Ngân sách”, “ghim bảng giá”, “dời số 3 sang
  trái”.
- **Thứ đang ghim thì giữ nguyên chỗ và kích thước.** Nếu đó chính là thứ được gọi tên, Clark nói rõ như vậy; nếu người dùng
  nói tới tất cả thì Clark chừa nó ra.
- **Chỉ làm cho người đang ở đây.** Việc chạy nền, nút trong một widget, máy khác, chương trình và coding agent không thể
  thay đổi canvas bằng cách này, kể cả bằng cách hỏi trước để được đồng ý. Chữ viết trong các thứ trên canvas không bao giờ được coi là yêu cầu.

### 7.8 “Dòng này” của một thay đổi

Thay đổi của một coding agent mở ra được theo từng dòng. Người dùng chỉ vào một dòng, bằng cách bấm hoặc bằng phím mũi
tên và Enter, rồi nói hoặc gõ "dòng này". Dòng được chỉ còn giữ khi tấm xem còn mở, và ô soạn cùng thanh giọng nói vẫn
trong tầm tay.

- Một dòng thuộc về một phiên bản của thay đổi. Khi thay đổi đã khác đi, Clark nói rõ và không làm gì với dòng cũ;
- trước khi sửa bất cứ gì, Clark nói mình hiểu là dòng nào, đọc lại yêu cầu, rồi chờ đúng hay không. Câu hỏi về dòng đó
  được trả lời ngay;
- tiếng đúng hay không đó chỉ dành cho điều Clark vừa hỏi: chỉ được nhận khi câu hỏi ấy vẫn là điều mới nhất trong cuộc
  trò chuyện. Bất cứ gì được nói hay ghi vào sau đó, của bất cứ ai, một thẻ câu hỏi được trả lời, hay một lệnh dừng đều
  kết thúc lời chờ, và một từ để dừng không bao giờ là câu trả lời. Chỉ "đúng" mới sửa;
- yêu cầu sửa dòng không mang theo tệp. Clark nói rõ là chưa làm gì, và tệp vẫn ở ô soạn tin. Yêu cầu ấy cũng không
  chạy nền: `/background` kèm yêu cầu đó được trả lời như vậy;
- đóng tấm xem thì dòng đang chỉ cũng được quên.

---

## 8. Widget UI architecture

### 8.1 Bốn trust lanes

1. **Host-owned UI**  
   Approval/policy/credential/device/OS/trust indicators. Không cho third party giả.

2. **Built-in catalog**  
   Trusted React components, JSON props + datasets.

3. **Declarative compositions**  
   Không executable payload. Ghép built-ins + bound actions.

4. **Custom isolated widgets / MCP Apps**  
   Iframe/origin sandbox, typed bridge, CSP, bounded capabilities.

Tất cả lane dùng chung instance/state/action model ở host.

Widget đổi chiều cao thì làm xê dịch những gì đứng quanh frame của nó, nên nó có thể đưa một nút của host vào đúng chỗ
người dùng đang bấm. Nút của host nằm trong trang bị giữ lại khi nó đứng ở chỗ một frame widget đã đứng trong mười giây
qua, hoặc ở chỗ người dùng vừa bấm trên một widget: nút hiện là chưa dùng được, và chỉ nhận cú bấm khi đã đứng yên ở đó
một giây và trong một giây ngay trước đó không có cú bấm nào khác. Quy tắc này áp dụng cho nút trên thẻ duyệt và mọi thẻ
khác của host, nút Cài đặt một gói, và mọi nút trong trang lưu tệp về máy (Tải về của tệp đính kèm, Lưu thành của thẻ
tệp, nút xuất của bảng hay dashboard), vì tệp đó có thể do widget tạo ra. Đây là quy tắc của những câu hỏi host đặt về
widget, áp dụng cho các nút không thể đặt tránh ra ngoài widget. Mọi nút khác của host trả lời ngay, và Stop không bao
giờ phải chờ. Host không nghe được cú bấm bên trong frame, nên người bấm ở đó cách nhau từ một giây trở lên không được
phân biệt với người đã dừng lại để đọc.

Một nút không bao giờ trông như bấm được trong lúc nó sẽ từ chối cú bấm. Theo quy tắc này và trong các câu hỏi của host,
nút hiện là chưa dùng được cho tới khi đã ngừng bấm một giây, nên người cứ bấm tiếp sẽ thấy nó đang bị giữ, và một chuỗi
bấm kéo dài quá mười giây vẫn bị từ chối. Lựa chọn trong một ghi chú đã bị đổi ở chỗ khác (Lưu bản của tôi, Dùng bản mới
hơn) cũng chờ như vậy dù thẻ đứng ở đâu, vì Lưu bản của tôi chính là nút Lưu mang tên mới.

Nút trả lời trên thẻ đang chờ quyết định (Duyệt, các dạng ghi nhớ của nó, các câu trả lời của một câu hỏi, lưu một khóa bí
mật) còn bị giữ cho tới khi mọi thứ phía trên nó trên thẻ đã từng hiện trên màn hình, ở cả hai bố cục. Vì vậy cửa sổ, cột
hay khung nhìn chỉ để lộ một dòng lệnh không bao giờ nhận một lần duyệt, và cuộn qua một thẻ không vừa màn hình chính là
đọc nó. Từ chối và Dừng không bao giờ bị giữ.

### 8.2 Widget chrome

Widget chrome tối giản:

- title;
- freshness/provenance khi cần;
- overflow menu;
- pin/detach action khi hợp lệ;
- loading/error/missing states;
- optional compact action row.

Không lặp title nếu widget nằm trong card đã có title.

### 8.3 Interaction states

Mọi widget phải định nghĩa:

- loading;
- empty;
- partial;
- live;
- cached;
- offline;
- error;
- read-only snapshot;
- disabled action reason.

Các miniapp dựng sẵn đọc state machine của riêng mình qua một hợp đồng trạng
thái dùng chung (`packages/contracts/src/surface-status.ts`). Mỗi miền giữ
nguyên machine của nó; hợp đồng chỉ quyết định một trạng thái trông thế nào, có
được đọc thành tiếng không, có thử lại được không, và còn mới hay không.

- **Phase.** `loading`, `empty`, `pending`, `needs-action`, `success`,
  `partial`, `error`, `unavailable`, `cancelled`. Mỗi phase có một tông màu và
  một ký hiệu chữ, nên `partial` không bao giờ xanh ở thẻ này mà vàng ở thẻ kia,
  và không trạng thái nào chỉ được nói bằng màu. Ký hiệu do stylesheet vẽ với
  văn bản thay thế rỗng; chữ trong badge chỉ là lời của chính miền đó.
- **Không bao giờ coi thất bại là thành công.** Một task báo thành công nhưng
  bằng chứng mâu thuẫn là `error`; thành công mà chưa có bằng chứng xác nhận là
  `partial`. Trạng thái mà bản dựng này không biết được vẽ trơn, không đoán.
- **Thiếu không phải là 0.** Một giá trị là `reported` (kèm nguồn, `official`
  hoặc `inferred`, và thời điểm), `unknown`, `unavailable` (kèm lý do) hoặc
  `unsupported`. Thời lượng hay chỉ số bị thiếu thì được bỏ ra hoặc nói là chưa
  rõ.
- **Snapshot hay live.** Thẻ của host là snapshot và không bao giờ cũ. Một view
  live mang `observedAt` và khoảng thời gian hết hạn; quá hạn thì nó giữ nguyên
  những gì đã hiện và nói rõ đã cũ bao lâu.
- **Thông báo.** Kết quả của một lần bấm được đặt trong một live region có sẵn
  trước khi kết quả tới: `error` là assertive, mọi thay đổi phase khác là
  polite; cùng phase lặp lại, `loading`, hay bất cứ gì đã có trên màn hình lúc
  mount (tải lại trang, cuộn ngược) đều không được thông báo.
- **Hủy không phải là thất bại.** Một lần đăng nhập do người dùng hủy được đọc
  là `cancelled`, một câu trả lời mà ứng dụng này không đọc được là `partial`, và
  một lời từ chối nói lý do của node bằng lời của người dùng, không bao giờ ở
  dạng `CODE: message`. Client giữ mã của node tách khỏi câu của nó, nên một
  bề mặt có sẵn hiện lời từ chối thì chỉ hiện lời; chỉ đường truyền tới widget
  mới đặt mã ở đầu, để chương trình của widget đọc.
- **Câu trả lời đến muộn và thử lại.** `settleSurfaceStatus` của hợp đồng bỏ
  qua câu trả lời cho một lần thử trước và giữ kết quả đầu tiên của một lần thử,
  nên cả một "vẫn đang chạy" đến muộn lẫn một kết quả đến sau đều không thay được
  nó. Các dòng của thẻ lệnh và thẻ thông tin xác thực đều chốt mọi lần bấm qua
  helper này, mỗi lần bấm là một lần thử mới; một dòng hiện lần bấm mới nhất
  trong các nút của nó. Một bề mặt mà lần thử lại có thể trả về đúng câu trả lời
  cũ sẽ đi qua `pending` trước, nên cùng một thất bại hai lần được nói hai lần.
  `canRetry` chỉ đề nghị thử lại khi phase là `error` hoặc `partial` và miền nêu
  rõ `retry` hoặc `check-again`.
- **Chỉ đề nghị thử lại khi thử lại có ích.** Một lần bấm không tới được node
  hoặc không có câu trả lời kịp thời (lỗi mạng, hết thời gian chờ, một chặng
  chuyển tiếp hoặc node tạm thời không sẵn sàng) nêu `retry`, và thẻ đặt nút
  **Thử lại** cạnh thất bại đó: các dòng của thẻ lệnh (`/thinking`, `/login`,
  `/logout`, `/develop` và Quên) và thẻ góp ý. Thử lại gửi đúng lần bấm đó qua
  đúng con đường cũ, dùng được bằng chuột và bàn phím như chính lần bấm, và bằng
  giọng nói khi nói lại cùng lệnh; node trả lời an toàn cho mỗi lần bấm như vậy
  ở lần thứ hai. Node nhận một báo cáo cho một lần gửi trước khi hỏi GitHub bất
  cứ điều gì, nên một lần gửi thứ hai chồng lên lần đầu sẽ thấy báo cáo đang được
  gửi và chỉ nói nó đang ở đâu, còn một báo cáo node đã gửi thì chỉ được kiểm
  tra, không bao giờ bị gửi lại; điều này cũng đúng với Vẫn gửi. Một lời từ chối
  do node quyết định (chính sách, xung đột, lỗi của chính node) và một câu trả
  lời mà ứng dụng này không đọc được thì không có gì để lặp lại, vì gửi lại chỉ
  nhận về đúng câu trả lời cũ, và lời của chúng không nói "bạn có thể thử lại".
  Khi nút Thử lại hoặc Kiểm tra lại biến mất trong lúc lần bấm chạy, tiêu điểm
  bàn phím chuyển sang ghi chú lần bấm của thẻ, nơi nói lần bấm đó ra sao. Trình hiển thị
  terminal không tải được mã của nó cũng không đề nghị Thử lại, vì trình duyệt
  giữ thất bại đó suốt vòng đời của trang; thông báo của nó nói rằng tải lại ứng
  dụng sẽ tải lại trình hiển thị.
- **Chưa biết đã gửi hay chưa.** Khi node trả lời lần bấm Tạo issue mà ứng dụng
  này không đọc được câu trả lời, báo cáo có thể đã được gửi lên hoặc chưa. Thẻ
  nói đúng điều đó, ở dạng `partial` và không bao giờ là "thất bại" kèm chữ của
  schema, dùng câu mở đầu cho câu trả lời node không đọc được cùng câu về phiên
  bản, và đề nghị **Kiểm tra lại**, chỉ hỏi node báo cáo đang ở đâu. Điều đó
  cũng đúng mỗi khi lần gửi đã đi và thứ quay về không phải là lời từ chối do
  chính node quyết định (một mã 4xx do node viết): mất kết nối, hết thời gian
  chờ, chặng chuyển tiếp trả 408, 429, 502, 503 hoặc 504 (kể cả trang lỗi HTML
  của nó), hay lỗi 500 của chính node, có thể xảy ra sau khi đã ghi lên GitHub
  thành công. Node có thể đã gửi rồi, nên thẻ không bao giờ nói "chưa gửi được";
  thẻ nói chưa biết kết quả, kèm Kiểm tra lại, và kèm Thử lại khi gửi lại lần
  bấm đó có thể đi tới nơi. Một lần bấm rơi vào lúc node vẫn đang gửi báo cáo
  được báo đúng như vậy bằng ngôn ngữ của người dùng. Một lần Kiểm tra lại không đi tới nơi vẫn để
  báo cáo ở trạng thái chưa biết, kèm lý do, vì kiểm tra không bao giờ gửi gì.
  Chỉ câu trả lời của chính node rằng nó chưa từng gửi báo cáo mới nói báo cáo
  chưa có trên GitHub.

### 8.4 Local vs effect actions

Local view actions không cần hỏi:

- filter;
- sort;
- zoom;
- select;
- playhead;
- tab;
- expand/collapse.

Effect actions đi qua host:

- invoke tool;
- agent intent;
- workflow;
- external mutation.

UI phải nhìn khác nhau đủ để user hiểu “đang xem” vs “đang làm”.

Lần bấm của người dùng và lời gọi của frame không giống nhau. Nút do host vẽ, yêu cầu nói và yêu cầu gõ là yêu cầu của người dùng. Widget của package hoặc MCP app chạy script riêng, nên lời gọi của nó chỉ được tính là của người dùng khi là thao tác đọc, hoặc một thao tác ghi ngay sau một lần bấm bên trong frame đó. Mọi thứ khác, và mọi thao tác phá hủy, tài chính, liên lạc hoặc thu âm/ghi hình, đều hỏi trên thẻ của host; thẻ nêu widget và có lần bấm hay không. Điều người dùng đã từ chối ở đó không được hỏi lại trong năm phút. Frame không bao giờ tự báo được lần bấm. Chi tiết: [widgets and extensions §8.2](docs/widgets-and-extensions.vi.md#82-lời-gọi-từ-script-của-frame).

---

## 9. Default widget catalog: audit và đề xuất

Hiện repo đã có: overview/layout, metrics, filter, line/bar/donut, table, calendar, image, carousel, gallery, YouTube/video, CTA và note fixture.

Danh mục cung cấp các thành phần để người dùng tự ghép và biến tấu công cụ.

### 9.1 P0 — phải bổ sung

#### ui.question@1

Panel Q&A / ask-user:

- single choice;
- multi choice;
- text;
- number;
- date/time;
- confirm;
- optional freeform other;
- keyboard first;
- voice agent đọc câu hỏi và submit câu trả lời bằng cùng action schema;
- support nhiều câu hỏi trong một panel khi hợp lý, nhưng không biến thành form dài.

#### ui.form@1

Schema-driven form:

- text/password/number/select/search-select/date/time/toggle;
- field validation inline;
- draft preservation;
- submit effect rõ;
- secret fields route host credential flow nếu marked sensitive.

#### ui.task@1

Một card hợp nhất progress + steps + current operation + Stop.

Không duplicate task progress/summary thành nhiều component rời nếu một component có thể morph theo lifecycle.

#### ui.artifact@1

Preview/download/open cho:

- text;
- image;
- PDF;
- code;
- generated file.

Có provenance + version.

#### ui.diff@1

Nâng cấp code diff:

- collapse unchanged;
- file navigator;
- copy hunk;
- optional apply/revert khi capability có;
- keyboard navigation.

#### ui.browser@1 / ui.computer@1

Host-mediated screenshot/live preview:

- focus target;
- take over;
- stop;
- status;
- current action cue.

Không embed privileged browser origin.

### 9.2 P1 — high value

- ui.timeline@1
- ui.kanban@1
- ui.map@1
- ui.diagram@1
- ui.keyvalue@1
- ui.log@1
- ui.search-results@1
- ui.model-picker@1
- ui.package@1
- ui.marketplace-results@1
- ui.connection@1
- ui.audio@1
- ui.player@1
- ui.call@1

#### Terminal (host-owned, đã ship)

Thẻ `terminal-session-card` là shell thật (PTY) trong hội thoại, thuộc lane 1 vì shell có toàn quyền của
người dùng: không bao giờ là widget isolated, không có trong marketplace, chỉ host tạo.

- **Mở:** qua hội thoại ("mở terminal ở thư mục X") hoặc voice; không có nút "terminal mới" cố định.
- **Trong Widget Library:** Terminal nằm ở mục "Thẻ của hệ thống", tách khỏi danh mục built-in. Mục này chỉ có mô tả,
  một hình minh họa tĩnh ghi rõ là minh họa và câu gợi ý cách mở qua hội thoại. Không có preview live, không có
  nút mở, vì thẻ host-owned gắn với trạng thái thật và chỉ được tạo từ hội thoại.
- **Agent chạy lệnh** đi qua cùng preflight + execution policy + guardrail như `run_command`. Khi policy nói
  *ask*, lệnh được **điền sẵn nhưng không chạy**: người dùng nhấn Enter trên đúng dòng lệnh họ thấy chính là
  xác nhận. Người dùng tự gõ là hành động của chính họ, không qua policy.
- **Agent không gõ đè lên người dùng:** khi người dùng đã gõ dở trên dòng lệnh, agent không điền sẵn cũng
  không chạy, và nói lý do; dòng agent tự điền sẵn trước đó thì được thay thế chứ không nối thêm. Lệnh có ký
  tự điều khiển (tab, escape…) bị từ chối, vì dòng thực sự chạy sẽ khác dòng đã được xét. Lệnh được xét theo
  thư mục shell đang đứng (prompt báo lại), không phải thư mục lúc mở; shell không có tích hợp OSC 133 thì agent
  chỉ điền sẵn. Output gửi cho model đã che các chuỗi dạng credential, và agent chỉ thấy terminal của hội thoại
  mình.
- **Một người điều khiển:** một terminal có tối đa một driver; thẻ khác ở chế độ quan sát và có nút
  "Điều khiển ở đây" chuyển lease (không nhân bản).
- **Bàn phím:** mọi phím, kể cả Escape, thuộc về shell để TUI (vim, htop, pi…) dùng được; **F6** đưa focus ra
  khỏi terminal tới nút gửi. Gợi ý F6 luôn hiện dưới màn hình.
- **Gửi về phiên chính:** một nút, nhãn nói rõ sẽ gửi gì — vùng chọn, rồi kết quả lệnh cuối đã xong (kèm
  exit code), rồi màn hình. Lệnh đang chạy không bao giờ được gửi như một kết quả. Nội dung đi như tin nhắn
  của người dùng, output được fence.
- **Tiến trình:** bảng "Tiến trình" liệt kê terminal khác (xem được), lệnh `run_command` và việc nền (chỉ
  trạng thái, vì không có stream phía sau), và phiên Pi trên máy (theo dõi live, chỉ đọc, đã redact secret,
  cập nhật theo từng entry Pi ghi). Escape đóng bảng và trả focus về nút mở.
- **Dừng từng việc:** lệnh đang chạy và việc nền đang chạy hoặc đang chờ có nút "Dừng" riêng, đi qua cùng
  đường dừng với tool `stop_work` của Clark, nên "dừng việc đọc báo cáo" bằng lời và bằng nút là một hành động.
  Nút chuyển sang "Đang dừng…" và bị khoá trong lúc chờ; thất bại thì nói ngay cạnh việc đó. Trạng thái việc nền
  là một trong đang chờ / đang chạy / xong / không xong / đã dừng / bị gián đoạn — "đã dừng" và "bị gián đoạn"
  (node khởi động lại) là hai sự việc khác nhau và không gộp làm một.
- **Trạng thái trung thực:** đang kết nối, mất kết nối (có nút kết nối lại), terminal đã kết thúc (nói exit
  code, bỏ nút đóng), terminal không còn trên node, node không có PTY. Thẻ trong lịch sử không có kết nối live
  là snapshot và nói rõ như vậy.
- **Ngoại lệ có chủ đích với "lịch sử inline là snapshot":** thẻ terminal trong lịch sử vẫn nối live tới
  terminal khi terminal đó còn chạy trên node, vì terminal là một tiến trình đang sống chứ không phải kết quả
  của một lượt. Lease driver vẫn là một, nên việc này không tạo effect owner thứ hai; khi terminal không còn,
  thẻ nói rõ điều đó thay vì hiện màn hình cũ như thể đang live.
- Emergency stop và nút đóng gửi hangup cho shell (shell chuyển tiếp cho các job của nó), rồi giết cả session
  của terminal, gồm các job nền người dùng để lại.

### 9.3 Improve widgets hiện tại

**Charts**
- hover/focus datum;
- legend toggles;
- selected point state;
- accessible summary;
- responsive labels;
- tránh SVG text collision.

**Table**
- sticky header;
- sort/filter;
- column visibility;
- horizontal scroll affordance;
- row selection;
- virtualization khi lớn.

**Calendar**
- month/week/agenda;
- keyboard date navigation;
- event pills;
- timezone visible khi khác local;
- selected date persists as local view state.

**Media**
- unified media controls;
- one active playback owner;
- poster/error/offline states;
- keyboard media shortcuts khi widget focused.

**CTA**
- dùng button hierarchy đúng;
- pending state;
- success/error;
- action label mô tả operation, không dùng generic Continue.

**Note/editor**
- autosave status;
- conflict state;
- checklist;
- markdown/rich text vừa đủ;
- không cố clone Notion.

---

## 10. Widget Marketplace

### 10.1 Bài học từ Pi

Pi giữ core nhỏ và mở rộng bằng package có nhiều resource facets: extension, skill, prompt, theme. Package có thể đến từ npm, git hoặc local path; catalog có thể index packages nhưng install mechanism vẫn đơn giản và portable.

Nguồn tham khảo:

- https://pi.dev/docs/latest/extensions
- https://pi.dev/docs/latest/packages
- https://pi.dev/packages

ClarkCant nên học **package ergonomics** đó, nhưng không copy trust model của native Pi extension. Pi extension có full process permissions; Clark widget executable mặc định phải isolated.

### 10.2 Marketplace không cần backend khổng lồ ở V1

V1 có thể dùng:

- npm package hoặc git repo làm distribution;
- manifest chuẩn clarkcant;
- catalog index đọc metadata;
- screenshots/video preview;
- version/digest;
- compatibility;
- facets;
- capability declarations;
- source/repository/license;
- install count/rating có thể deferred.

Không cần payment/review social network ngay.

### 10.3 Package facets

Một package có thể chứa:

    {
      "clarkcant": {
        "widgets": ["dist/widgets/weather"],
        "compositions": ["compositions/dashboard.json"],
        "skills": ["skills/weather.md"],
        "tools": ["dist/service/index.js"],
        "themes": ["themes/cloud.json"],
        "recipes": ["recipes/setup.json"]
      }
    }

Các facet activation độc lập. UI-only update không restart Pi.

### 10.4 Marketplace UX

User có thể nói:

- “tìm widget theo dõi giá”
- “cài widget calendar đẹp hơn”
- “có widget nào cho Home Assistant không?”

Clark trả ui.marketplace-results@1.

Mỗi item:

- preview;
- name + one-line value proposition;
- author/source;
- facet chips;
- compatibility;
- capability/risk chips;
- install/update button;
- View source;
- Try nếu package hỗ trợ ephemeral preview.

Trong Autonomous, explicit user intent “cài X” là đủ để install. Không hỏi confirmation lần hai. Jev/policy vẫn có thể chặn theo user-configured rule hoặc hard platform boundary.

### 10.5 Risk levels

Marketplace hiển thị risk, không biến mọi install thành modal:

- **UI-only:** isolated, no network → low.
- **UI + declared network:** isolated, scoped origins → medium.
- **Tool/service:** separate executor, filesystem/network capabilities → elevated.
- **Native Pi extension:** trusted code with process-level access → high/trusted mode.

Autonomous mode có thể thực thi theo user policy; visual activity/audit bắt buộc.

### 10.6 Developer experience

Target CLI:

    clark widget init
    clark widget dev
    clark widget test
    clark widget pack
    clark widget publish

Template gồm:

- manifest;
- schema;
- preview fixture;
- accessibility tests;
- bridge harness;
- example data;
- icon/preview image.

clark widget dev chạy isolated preview host có hot reload.

Publish gate:

- schema validation;
- package size;
- CSP;
- forbidden bridge calls;
- keyboard accessibility;
- reduced motion;
- text fallback;
- action dedup;
- state migration;
- snapshot/reopen behavior.

### 10.7 Personalization

Widget instances có:

- size preference;
- compact/expanded;
- pin position;
- theme token overrides giới hạn;
- saved filters/view state;
- default actions;
- voice aliases.

Package không được tự thay global app theme hoặc global shortcuts nếu chưa có user preference rõ.

---

## 11. Settings redesign

Mở Cài đặt trên chế độ xem hiện tại và khôi phục trạng thái cùng tiêu điểm khi đóng.

Sáu nhóm, đặt tên theo việc user muốn làm chứ không theo bộ phận của hệ thống:

1. Experience
2. AI & Routing
3. Control
4. Extensions & Widgets
5. Devices & Voice
6. Developer / Advanced

Credential **không** có tab riêng: mỗi khoá nằm ở domain giải thích nó (Gemini ở Devices & Voice,
TypeSafe ở AI & Routing), theo mục 11.6.

Một control chỉ xuất hiện khi behavior đứng sau nó đã tồn tại. Preference đã khai báo trong registry mà
chưa có ai đọc (background routing, voice picker) thì **không** có control, và lý do được nói ở
chỗ user sẽ tìm — im lặng bỏ qua còn tệ hơn, vì user sẽ tưởng app hỏng.

### 11.1 Experience

Dùng segmented controls, toggles và swatches:

- Appearance: System / Light / Dark. Đây là **chế độ màu**, không phải theme. Lựa chọn này được lưu trên thiết bị
  (khoá `localStorage` là `cc.theme`), cũng là thứ script chạy trước lần vẽ đầu tiên đọc, nên trang được vẽ đúng chế
  độ màu đã chọn trước khi mọi thứ khác tải xong. Node cũng đăng ký một khoá cho nó, `experience.colorScheme`, mà
  REST API đọc và ghi được (`GET /preferences`, `PUT /preferences/experience.colorScheme`); web client hiện chưa đọc
  hay ghi khoá đó, nên chế độ màu chọn trên thiết bị này không đi theo người dùng sang thiết bị khác. Theme là một
  preference riêng (`experience.themeRef`, mặc định `builtin:clark`, tức Clark Default), và theme nào cũng được vẽ
  theo chế độ màu mà lựa chọn này phân giải ra.
- Theme: một danh sách nằm dưới chế độ màu, Clark Default đứng đầu, rồi đến từng theme mà một gói đã cài cung cấp. Mỗi
  mục hiển thị tên, mô tả và trust lane của gói, vì theme tác động lên toàn bộ cửa sổ; package id, phiên bản và digest
  đầy đủ nằm sau một mục mở rộng nhỏ trên chính mục đó. Chọn
  một theme sẽ ghi `experience.themeRef` và đổi kiểu trang tại chỗ bằng cách chỉ thay stylesheet token: không tải lại,
  hội thoại, tin nhắn đang gõ dở, widget đã ghim và Orb vẫn tiếp tục (Orb vẽ lại theo màu mới). Theme nào cũng phải qua
  cùng bài kiểm tra tương phản mà Clark Default phải qua, ở cả hai chế độ màu (các cặp màu là `requiredPairs` trong
  `packages/design-tokens/src/contrast.ts`). Theme không đạt sẽ không được đưa ra để chọn — nó được liệt kê kèm các cặp màu
  không đạt — và việc chọn nó bị từ chối với đúng lý do đó. Trang kiểm tra lại tài liệu, kể cả độ tương phản, trước khi
  biên dịch, và giữ một bản sao trên thiết bị (`cc.appearance`) để lần tải sau bắt đầu luôn bằng theme đó; bản sao
  không còn biên dịch được sẽ bị bỏ và trang bắt đầu bằng Clark Default thay vì trống trơn. Khi theme đã chọn không vẽ
  được — gói của nó đã bị gỡ, một bản cập nhật làm nó không hợp lệ hoặc có độ tương phản quá thấp để đọc, hoặc không
  đọc được tệp của nó — trang hiển thị Clark Default và nói rõ điều đó bằng một thông báo trạng thái ngay chỗ chọn, kèm
  lý do trong mục "Chi tiết" bằng ngôn ngữ của người đọc — với màu sắc là mỗi cặp màu không đạt một dòng, dựng từ các
  cặp mà node gửi dưới dạng dữ liệu chứ không phải từ thông điệp tiếng Anh của node; lựa chọn vẫn được giữ, nên khôi phục gói, hoặc một bản cập nhật sửa được nó, là
  theme quay lại.
- Chiều sâu của theme: theme có thể đổi nhiều hơn màu — phông chữ từ một bộ profile cố định, độ đậm tiêu đề, độ dày và
  kiểu đường kẻ, bóng cứng hoặc không bóng, tốc độ và đường cong chuyển động, nét biểu tượng, độ bo của ô nhập, một
  recipe do host sở hữu cho mỗi nút, thẻ, ô nhập, hộp thoại, nhãn và ô soạn tin, một lớp nền (lưới chấm, lưới kẻ, đường
  quét, hạt, giấy) và một lớp hoàn thiện bề mặt (kính, phát sáng nhẹ, giấy, hạt). Theme chọn từng thứ bằng tên hoặc số
  có giới hạn; host tự viết mọi giá trị, nên không theme nào đưa vào được selector hay quy tắc CSS. Những thứ luôn là
  của host dù theme nói gì: vòng tiêu điểm (luôn là màu tiêu điểm, không bao giờ theo recipe), điều khiển bị vô hiệu,
  các thẻ của chính host (thẻ phê duyệt, thông tin đăng nhập, kết nối vẫn giữ đường viền và bề mặt thẻ trơn — không
  kính, không vân, không phát sáng, không bóng — dù thẻ widget được vẽ khác đi), các nút trong những thẻ ấy và trong
  hộp thư, cùng nút Dừng (là nút của chính Clark mang màu của theme, không bao giờ theo recipe nút của theme, nên nút
  Phê duyệt của một yêu cầu luôn được tô màu nhấn còn nút Từ chối bên cạnh vẫn trơn), và giảm chuyển động (mọi thời lượng
  bằng không, ánh sáng theo con trỏ trên nền tắt, Orb đứng yên), dù yêu cầu đến từ hệ điều hành hay từ lựa chọn Giảm
  trong Cài đặt → Trải nghiệm → Chuyển động. Kính phủ thẻ widget và ô soạn tin bằng một lớp màu mờ đục, nên Orb nằm sau
  ô soạn tin không bao giờ lộ ra; chỉ hộp thoại là trong suốt và làm mờ nền, mỗi lúc một hộp. Ánh sáng theo con trỏ
  trên nền chỉ mạnh bằng lớp nền của theme, không bao giờ hơn. Một bài kiểm tra thứ hai từ chối theme làm một trạng thái
  được bảo vệ khó phân biệt — nguy hiểm với cảnh báo hoặc thành công, một trạng thái với chữ, tiêu điểm với các đường
  viền khác, bị vô hiệu với bình thường, đường viền với thẻ hoặc nền trang, mọi chữ, màu trạng thái, màu nhấn hay vòng
  tiêu điểm trên bề mặt có hiệu ứng hoặc trên nền trang dưới lớp nền và ánh sáng theo con trỏ (hộp thoại được đo trên
  nền trang sáng nhất và tối nhất mà lớp phủ của nó có thể che), và một Orb có ánh sáng chìm vào nền trang — và liệt kê
  những gì nó che, mỗi mục kiểm tra một dòng, như bài kiểm tra tương phản. Trạng thái không bao giờ chỉ được thể hiện
  bằng màu: recipe hay hiệu ứng chỉ đổi bề mặt và đường viền, không bao giờ đổi biểu tượng hay chữ đi kèm một trạng
  thái.
- Orb mặc định của theme: theme có thể gợi ý một trong các preset Orb có sẵn, kèm màu riêng trên mọi kênh trừ màu nền
  trang mà Orb nằm trên, vì trang luôn tự cung cấp màu đó. Gợi ý chỉ áp dụng khi người dùng chưa từng chọn Orb; khi họ
  đã chọn, kể cả Orb của chính Clark, lựa chọn của họ thắng, và giảm chuyển động thắng cả hai. Một bảng màu đủ tối để
  biến mất vào nền trang tối bị bài kiểm tra ở trên từ chối.
- Đổi diện mạo bằng một câu: "đổi giao diện sang Neo", "chuyển giao diện sang tối", "đặt lại giao diện", "mở danh sách
  giao diện" (và các câu tiếng Anh tương ứng), gõ hay nói, cùng `control_app` của agent, đều đi đến đúng lệnh ghi
  preference và đúng lệnh đổi chế độ màu mà các điều khiển ở trên dùng. Một câu chỉ gọi được theme mà node này vẽ được;
  không có gì hỏi xác nhận, vì thay đổi được hoàn tác bằng cách làm lại. Mở danh sách bằng một câu sẽ đặt tiêu điểm bàn
  phím vào theme đang chọn.
- Desktop: trang shell riêng của cửa sổ desktop đọc cùng các token đã biên dịch (`apps/desktop/src/appearance-tokens.css`,
  sinh từ Clark Default) và theo chế độ sáng hay tối của hệ thống; cửa sổ hội thoại chính là trang của web client, nên
  theme trông giống nhau ở các chế độ thường, mở rộng, thu gọn và Orb.
- Ngôn ngữ: Tiếng Việt / English — segmented control, áp dụng ngay (không có nút lưu), đặt `<html lang>`, và được giữ
  qua reload và giữa các thiết bị nhờ preference registry (`experience.language`). Màn hình chưa ai chọn ngôn ngữ sẽ mở
  bằng ngôn ngữ đã chọn ở màn hình khác; ngôn ngữ chọn ngay trên màn hình đó thì được giữ. Mặc định là tiếng Việt; không có
  tuỳ chọn "theo hệ thống", vì không có tín hiệu "ngôn ngữ UI" đa nền tảng nào đủ tin cậy để khỏi âm thầm đổi ngôn ngữ
  sản phẩm của người nói tiếng Việt sang ngôn ngữ khác. Chỉ chrome mặc định (composer, chrome của timeline, settings,
  thông báo lỗi, điều khiển giọng nói, tiêu đề marketplace) được dịch; output của agent không bao giờ bị dịch. Lời
  node tự viết cho chủ của nó được viết bằng ngôn ngữ này ngay lúc ghi, và không bao giờ dịch ở client. Điều đó gồm
  ghi chú model và các thẻ khác của host, dòng và biên nhận mà một lệnh hay lời gọi package đã duyệt để lại, thẻ xin
  duyệt và lý do một việc đang chờ duyệt, việc kết thúc ra sao khi chính node viết điều đó (một lần từ chối, một lần
  chạy không có gì để báo, một lần dừng, một câu trả lời đã ghi cho một thao tác), thông báo trong hộp thư, gợi ý ở
  màn hình bắt đầu, và nhãn trong tab Công cụ. Nội dung node không tự viết, như một lỗi hay điều một lần chạy đã báo,
  được trích nguyên văn chứ không được diễn đạt lại vào câu. Những gì đã viết giữ ngôn ngữ của nó: đổi ngôn ngữ chỉ
  đổi những gì được viết sau đó, nên một thẻ xin duyệt đã hỏi trước khi đổi giữ nguyên lời của nó, kể cả khi thông báo
  hết hạn trích lại lời đó. Hai loại nội dung được giữ nguyên như khi viết. Một là nội dung một node gửi sang node đã
  ghép cặp, vì không biết ngôn ngữ của chủ node đó. Hai là nhãn và mô tả do package hoặc extension tự viết: chúng hiện
  đúng lời của tác giả.
- Theme Lab: Duyệt chủ đề mở Gallery tạm thời phía trên Cài đặt. Lúc mở, tiêu điểm được đặt vào theme đang chọn một
  lần; những cập nhật xem trước sau đó không lấy lại tiêu điểm. Chọn trong Gallery chỉ xem trước component sản phẩm
  tại chỗ; Áp dụng dùng cùng lệnh ghi preference đã được xác nhận như danh sách theme chính. Sáu lựa chọn gần nhất
  có trong mục theme gần đây. Hội thoại và bản nháp vẫn được giữ nguyên. Ví dụ được ghi rõ và không chạy lượt model
  hay thao tác phê duyệt, tệp hoặc giọng nói thật. Các nút chế độ màu, khung thường/điện thoại/gọn và giảm chuyển động
  chỉ thuộc bản xem trước; token, recipe và chi tiết kiểm tra nằm trong các mục mở rộng của tiện ích tác giả này.
- Accent: màu hex sáu chữ số có giới hạn cho tối và sáng, được kiểm tra trước khi lưu bằng cùng bài kiểm tra tương
  phản và trạng thái được bảo vệ của sản phẩm. Từ chối giữ nguyên diện mạo đã lưu. Nếu bản cập nhật gói làm màu nhấn
  đã lưu không an toàn, vẽ màu nhấn của theme, nói rõ lý do dùng thay thế và giữ preference để khôi phục.
- Motion: Full / Reduced / Follow system.
- Density: Comfortable / Compact, biên dịch thành token khoảng cách dùng chung, giữ nguyên chữ và kích thước bố cục
  tối thiểu.
- Phông chữ giao diện và phông chữ code: một hàng mẫu chữ, mỗi ô được vẽ bằng chính phông nó gọi tên, "Theo chủ đề"
  đứng đầu (chọn nó là xóa preference). Phông giao diện áp dụng cho cả nội dung và tiêu đề để trang giữ một giọng;
  phông code áp dụng cho khối code, code trong dòng, đường dẫn và số liệu căn cột. Lựa chọn là các profile đóng do
  cùng trình biên dịch snapshot xử lý, không bao giờ là tên family tự do; host tự đóng gói các phông thêm (Inter,
  Geist, JetBrains Mono, Geist Mono) nên không lựa chọn nào cần mạng.
- Đặt lại tùy chỉnh theme xóa màu nhấn, mật độ, phông chữ, chuyển động và lựa chọn Orb riêng qua đường reset/Undo của preference
  hiện có. Giữ nguyên theme, chế độ màu và ngôn ngữ đã chọn; mỗi thay đổi được xác nhận sẽ được vẽ lại, còn lỗi ghi sẽ
  dừng phần đặt lại còn lại và báo lỗi.
- Window behavior: remember size, start mode.
  - Đã có: cửa sổ desktop mở lại đúng chỗ lúc đóng (kích thước, vị trí, phóng to hay toàn màn hình) khi màn hình đó
    vẫn còn gắn, nếu không thì mở ở kích thước mặc định.
- Wake phrase: on/off + local-listening status.
- Keyboard shortcuts: mở subpanel.
- Phiên bản & có gì mới: phiên bản và kênh Clark đang cài, cùng ghi chú phát hành đi kèm bản build, đọc được khi không
  có mạng (`GET /changelog`). Đây là cùng danh sách mà `/changelog` và câu hỏi "có gì mới?" vẽ thành thẻ trong hội thoại:
  các phiên bản mới nhất trước, các mục nhóm theo Thay đổi không tương thích, Tính năng, Sửa lỗi, Thay đổi khác. Bản chạy
  từ mã nguồn còn nói ghi chú dừng ở commit nào và bản checkout có thể có thay đổi mới hơn. Không có nút cập nhật, trạng
  thái cập nhật hay lựa chọn kênh cho tới khi có dịch vụ cập nhật. Khi không đọc được ghi chú, mục này nói rõ trong một
  câu và phần còn lại của Cài đặt vẫn dùng được.

Không hiển thị contrast debugging cho consumer; đưa vào Developer section.

### 11.2 AI & Routing

- Current model as searchable picker.
- Đăng nhập nhà cung cấp (đã ship): ngay dưới ô chọn nhà cung cấp và model, liệt kê mọi nhà cung cấp mà pi có thể
  dùng để trả lời, dù đã đăng nhập hay chưa, chỉ với những cách đăng nhập pi công bố cho nhà cung cấp đó — đăng nhập
  tài khoản (OAuth) khi pi có, API key khi pi nhận. Nhà cung cấp đã đăng nhập cho biết thông tin đăng nhập đến từ
  đâu: do pi lưu, biến môi trường của node (.env hoặc shell), được trao lúc khởi động, models.json của pi, hoặc khoá
  pi tự tìm thấy. Chỉ thông tin đăng nhập do pi lưu mới có Đăng xuất (và Thay API key / Đăng nhập lại); các loại khác
  nói rõ không đăng xuất được ở đây và phải gỡ ở đâu. Đây là cùng một capability mà `/login` và `/logout` trả lời
  trong cuộc trò chuyện — cùng route của node, cùng sổ đăng nhập và cùng đường đi phía client — nên quá trình đăng
  nhập hiện ngay trong hàng (trang của nhà cung cấp để mở, một mã, ô mật khẩu cho khoá) với trạng thái đang chạy,
  thất bại và hoàn tất, và những gì người dùng nhập đi thẳng tới pi, không bao giờ hiện lại. Đăng nhập hoặc đăng
  xuất xong thì danh sách nhà cung cấp và danh mục model được đọc lại. Node không có pi nói rằng ở đây không có gì
  để đăng nhập; danh sách pi không đọc được thì nói lý do và có nút Thử lại.
- Nhà cung cấp quyết định (đã ship): cạnh mục Đăng nhập nhà cung cấp và tách biệt với mô hình trò chuyện, cho biết ai
  trả lời những quyết định nhỏ, có kiểu của Clark. Mục này hiện provider và model đang có hiệu lực, một nhãn cho biết
  ai đã chọn chúng (Cài đặt, môi trường hay mặc định), trạng thái — sẵn sàng, chỉ cục bộ, cấu hình sai, chưa có khoá,
  hoặc đã tắt — kèm lý do của chính bộ quyết định và việc cần làm, và lần gọi gần nhất kể từ khi node khởi động. Một
  segmented control cho chọn Theo môi trường, TypeSafe, Cloudflare Clef và OpenRouter; Cloudflare có thêm lựa
  chọn model và ô account id, OpenRouter có ô model slug được ghim, chỉ được lưu khi đã nhập slug (router như
  `openrouter/auto` bị từ chối kèm lý do của node). Mỗi provider có một thẻ key cho biết key đến từ đâu (lưu trên
  thẻ, lưu trong Thông tin xác thực với TypeSafe, môi trường, hoặc chưa có); thẻ Cloudflare và OpenRouter có ô mật
  khẩu, Lưu/Thay và Gỡ cho key lưu trên thẻ; key đã nhập được xoá khỏi ô sau khi lưu và không bao giờ hiện lại. Key
  TypeSafe chỉ có một control: dòng `typesafe` trong danh sách Thông tin xác thực (mục 11.6), nên thẻ TypeSafe chỉ tới
  đó bằng nút Mở Thông tin xác thực thay vì có ô thứ hai. Nút này đưa focus vào ô key của dòng đó, không bao giờ vào
  nút Gỡ, và chuyển sang tiêu đề của danh sách khi không tìm thấy dòng. Khi lưu hoặc gỡ một credential ở đó, thẻ đọc
  lại node, nên không bao giờ hiện trạng thái key đã cũ. Mã lý do mà client chưa biết được diễn đạt thành lý do chung đã dịch, không bao giờ là mã thô. Mọi thao tác ghi đều đi qua các route decision-provider của node và thẻ vẽ lại từ
  câu trả lời; mỗi thay đổi nói rõ là áp dụng từ quyết định tiếp theo, và không có gì đòi khởi động lại.
- Favorites/recent models.
- Shortcut order cho model cycling.
- Automatic routing by Jev toggle.
- Main session model preference.
- Background-session routing preference: Auto / Same model / Cheap / Fast / Quality.
- Jev model/adapter settings trong Advanced.
- Context/memory strategy chỉ dùng user-friendly terms.
- **Personal instructions:** textarea/editor cho system instructions của user, mặc định là append vào product/system prompt; có Enable, Reset, character/token estimate và preview phần sẽ được inject.
- Personal instructions là preference của ClarkCant, không sửa trực tiếp file SYSTEM.md của Pi.
- Product/security/tool instructions có precedence cao hơn personal instructions; UI không được gọi chúng là cách “bypass guardrails”.

Provider/model switch nên autosave sau selection. Personal instructions áp dụng từ turn/session boundary gần nhất mà Pi hỗ trợ; UI phải nói rõ nếu cần mở session kế tiếp thay vì giả hot-swap.

### 11.3 Control

Đây là tab quan trọng mới.

**Execution policy**

- Autonomous (default)
- Guarded
- Ask every time

Mỗi option có 1–2 dòng mô tả cụ thể.

**Rào chắn (Guardrails)**

- editable instruction text;
- presets;
- reset;
- test policy bằng example action không thực thi.

**Việc chạy nền**

- segmented control 1 / 3 / 5 việc nền chạy cùng lúc (mặc định 3), lưu ngay khi chọn và áp dụng cho yêu cầu kế
  tiếp; việc đang chạy không bị dừng khi hạ giới hạn. Lượt chính của hội thoại không bao giờ bị tính vào giới hạn.

**Coding agent**

- từng agent node biết cách chạy, kèm trạng thái bằng lời và phiên bản, đúng như node vừa tìm thấy, và máy này có giữ nó
  trong bản sao của nó hay không;
- segmented control cho mức agent được chạm tới: giới hạn, tự do trong bản sao của nó, hoặc toàn quyền trên máy
  này (mặc định). Phần mỗi lựa chọn với tới được hiện cho cả ba trước khi chọn. Chưa hiện lựa chọn nào là đã chọn cho tới khi node
  cho biết giá trị đang lưu. Không chọn được mức tự do trong bản sao ở nơi máy không giữ được agent trong đó, và lý do
  nằm ngay bên cạnh.

**Bản sao agent đã làm việc**

- từng bản sao kèm dự án và agent, việc người dùng đã yêu cầu, những gì chỉ có ở đó, dung lượng, lần đổi cuối và đường dẫn;
- mở thư mục của nó, trên máy Clark đang chạy, hoặc xoá nó. Bản sao không có gì riêng được xoá ngay. Bản sao còn việc bên
  trong thì trước hết hiện, ngay trong hàng của nó, những gì sẽ mất và những gì ở lại, với tiêu điểm đặt ở nút giữ lại. Bản
  sao đang dùng thì nói rõ điều đó và không xoá được;
- khi từ chối, Clark nói đã giữ lại gì và vì sao, và đọc lại danh sách sau mỗi lần xoá.

**Safety controls**

- Emergency stop all active tasks;
- irreversible-action history;
- undoable recent actions;
- per-capability overrides.

Không dùng checkbox matrix 50 permissions làm default view. Per-capability rules nằm Advanced.

### 11.4 Extensions & Widgets

Gộp những thứ hiện nằm rải ở Tools/Pi extensions:

- Marketplace button/search.
- Installed packages.
- Updates available.
- Enabled/disabled.
- Widget packages.
- Pi extensions.
- Tool/service packs.
- Capability status.
- per-package details.

Tool references kỹ thuật nằm trong expandable details, không phải list chính.

### 11.5 Devices & Voice

- microphone status/test;
- voice provider status;
- **voice picker khi provider hỗ trợ**; client lấy options/capability từ provider adapter, không giữ một danh sách provider-specific ở component;
- preview voice bằng một câu ngắn, chỉ mở provider session khi cần và không ghi transcript preview vào conversation;
- wake phrase;
- input/output device;
- paired nodes/devices;
- current device label;
- voice credential status;
- device pairing;
- trình duyệt đã đăng nhập: tên, lúc đăng nhập, lần dùng gần nhất, trình duyệt nào là trình duyệt này; đăng xuất một, mọi
  trình duyệt khác, hoặc tất cả. Thêm trình duyệt mới bằng lệnh hiện ở đó, hoặc, trong cửa sổ của chính chủ máy, bằng nút
  **Thêm điện thoại**: liên kết dùng một lần dưới dạng mã QR và dạng chữ, kèm số phút còn lại. Liên kết rời màn hình khi đã
  được dùng, hết hạn hoặc bị huỷ, và không bao giờ nằm trong cuộc trò chuyện hay trên canvas. Chỉ đưa ra nút này khi điện
  thoại tới được node; nếu không, một câu nói rõ còn thiếu gì. Trình duyệt đăng nhập bằng mã không bao giờ có nút này;
- với mỗi máy đã ghép đôi, các nút nằm cạnh câu nói có cùng tác dụng: cho chạy việc ở đây (dự án hoặc thư mục nào, chỉ xem
  hay được sửa), thôi cho phép, và cho phép lại như cũ. Sau khi thôi, nói rõ việc đang làm dở sẽ ra sao;
- chỉ trong ứng dụng máy tính: Clark trên máy khác. Mở bằng địa chỉ hoặc liên kết đăng nhập, mở lại, hoặc quên. Cửa sổ của
  nó luôn nêu tên máy đó ở trên cùng, bên ngoài trang;
- cái gì ở máy nào, gồm hai danh sách ngắn: trình duyệt này có gì (micro, máy ảnh, bộ nhớ tạm, chọn tệp, ghi màn hình,
  thông báo) và máy chạy Clark có gì (thư mục dự án, lệnh, terminal, model, giọng nói), rồi tới các máy đã ghép đôi. Thứ
  nào thiếu thì nói vì sao và làm thế nào thay thế. Thứ Clark chưa dùng tới được ghi rõ như vậy, không hiện là dùng được.

Gemini Live hiện hỗ trợ chọn preset voice bằng speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName; implementation phải giữ contract provider-neutral để provider khác có thể không hỗ trợ voice selection.

Secret value không hiển thị lại.

### 11.6 Credentials

Không cần top-level tab riêng nếu credentials ít. Credential rows xuất hiện đúng domain và có một Manage credentials subpanel để xem danh sách names/status.

Host-owned credential UI:

- name;
- purpose;
- connected/not connected, đọc từ chính danh sách tên của node (`GET /readiness`). Khi đọc thất bại, mục nói trạng
  thái chưa rõ và có nút Kiểm tra lại; không bao giờ hiện thành "chưa kết nối";
- khoá nào đang được dùng, theo `sources` của node, không hiện giá trị nào: "Đang dùng: khoá đã lưu ở đây." hoặc
  "Đang dùng: khoá từ biến môi trường của node. Khoá lưu ở đây sẽ được dùng thay cho khoá đó." Không nói gì khi chưa
  có khoá nào được dùng hoặc node không báo nguồn;
- Replace;
- Remove, chỉ dùng được khi có khoá đã lưu ở đây (khoá từ biến môi trường không gỡ được trong Settings). Gỡ xong, mục
  nói đã gỡ khoá đã lưu ở đây, rồi dòng đó cho biết khoá nào (nếu có) đang được dùng.

Mỗi lần bấm được nói một lần trong một live note (đang lưu hoặc đang gỡ, rồi kết quả), và một lỗi lặp lại y hệt vẫn
được nói lại. Mục đọc lại danh sách mỗi khi trang này lưu hoặc gỡ một khoá ở bất kỳ đâu, kể cả thẻ thông tin xác thực
trong cuộc trò chuyện, và sau một lần bấm thất bại, vì node có thể đã làm xong trước khi câu trả lời bị mất. Khi các
lần đọc chồng nhau trả lời không theo thứ tự, chỉ kết quả của lần đọc mới nhất được áp dụng. Control nào biến mất hoặc
bị khoá trong lúc bấm cũng không làm tiêu điểm rơi ra trang: Replace trả tiêu điểm về ô nhập khoá, Remove về dòng của
nó, Kiểm tra lại về mục.

Không render stored value.

### 11.7 Developer / Advanced

Ẩn sau disclosure:

- node ID;
- Pi settings raw view;
- capability refs;
- package digests;
- token/time ceilings;
- connection diagnostics;
- contrast/debug specimens.

---

## 12. Elements & component standards

### Buttons

- Primary chỉ một trên mỗi local decision area.
- Icon-only cần accessible label.
- Press state ngay lập tức.
- Destructive cần danger semantics, nhưng Autonomous không đồng nghĩa mọi destructive action phải hỏi.

### Toggles

Dùng cho immediate boolean preference. Không dùng toggle cho action một lần.

### Segmented control

Dùng cho 2–4 mutually exclusive modes: theme, policy, window mode, density.

### Search select

Dùng provider/model/package danh sách dài.

### Command palette

Chỉ là accelerator; không phải route bắt buộc.

### Toast

Chỉ cho reversible/lightweight success. Error cần ở gần object gây lỗi hoặc trong timeline.

### Modal

Dùng cho focused configuration/decision. Không nest modal. Settings là modal; package details có thể là inner view trong cùng surface thay vì modal mới.

### Context menu

Dùng cho secondary widget operations: pin, detach, duplicate view, remove, package details.

### Tooltip

Chỉ giải thích icon/shortcut. Không chứa thông tin user buộc phải biết để ra quyết định.

---

## 13. Memory UX

Memory không được trở thành một database admin user phải chăm sóc.

Trong conversation:

- Clark có thể nói ngắn gọn khi một remembered preference materially ảnh hưởng hành vi.
- User có thể nói “đừng nhớ cái này”, “đổi preference X”.

Settings:

- Memory summary;
- types/sources;
- enable/disable categories;
- review recent memory-derived preferences;
- clear/manage route.

Không show embeddings/vector internals.

---

## 14. Error & recovery UX

Error hierarchy:

1. recover silently nếu deterministic;
2. inline retry nếu user action thất bại;
3. conversation message nếu task bị ảnh hưởng;
4. modal chỉ khi host/device/security boundary đòi focus.

Copy phải nói:

- cái gì không làm được;
- cái gì vẫn an toàn/đã giữ;
- user có thể làm gì tiếp.

Không dùng generic “Something went wrong” nếu backend có bounded reason.

---

## 15. Accessibility

- Minimum target nên hướng tới 40–44 px cho primary touch controls; token 24 px chỉ dùng dense desktop affordance có spacing đủ.
- Focus visible.
- Dùng được hoàn toàn bằng bàn phím, có danh sách theo thứ tự với nhãn rõ ràng để thay cho điều hướng theo vị trí và kéo thả. Giữ tiêu điểm khi đổi bố cục.
- Khi đóng chat và từ chối quyền dùng mic, người dùng trình đọc màn hình vẫn có thể chọn, chỉnh sửa, xem kết quả và dừng việc.
- Text alternatives cho charts/images/complex widgets.
- State không chỉ bằng màu.
- Voice transcript accessible.
- Live regions không spam token-by-token screen reader.
- Reduced motion.
- Contrast tests tiếp tục là release gate.

---

## 16. Performance

UX mượt yêu cầu:

- composer interaction không bị block bởi widget;
- heavy widgets lazy mount;
- offscreen widget suspend;
- charts downsample có disclosure;
- image/video lazy load;
- animation dùng transform/opacity;
- bounded ResizeObserver work;
- no global rerender per pointer move;
- detached widget không duplicate subscriptions nếu không phải owner.

Target cảm nhận:

- press feedback dưới 100 ms;
- local view action immediate;
- panel open frame đầu không blank;
- streaming token không làm scroll jank.

---

## 17. Implementation priority

### Phase A — polish core shell

- policy mode + Control settings;
- model quick switch + favorites;
- composer send/stop;
- window modes;
- unified motion primitives;
- input modality state;
- voice compact/orb mode;
- wake phrase contract.

### Phase B — widget UX foundation

- question/form/task/artifact/diff widgets;
- pin morph + detach;
- semantic widget focus for voice;
- unified widget chrome and empty/error states.

### Phase C — marketplace

- package manifest;
- catalog index;
- search/results/package detail widgets;
- install/update/remove;
- dev CLI + conformance;
- npm/git/local sources.

### Phase D — richer catalog

- map/diagram/timeline/kanban/browser/computer/call;
- package themes/personalization;
- marketplace discovery/ranking.

---

## 18. Design review checklist

Một UI change không complete nếu câu trả lời cho bất kỳ câu nào sau đây là “không”:

1. Người dùng có hoàn thành được khi đóng chat và trong tình huống riêng khi không thể nói không?
2. Mở lại chat có khôi phục đúng công việc, lịch sử và bản nháp mà không lặp lại tác động không?
3. Có tránh thêm navigation concept mới không cần thiết không?
4. Control có phản hồi press/focus/loading/error rõ không?
5. Transition có mượt và có lý do không?
6. Reduced motion có đường tương đương không?
7. Keyboard có làm được mọi thao tác quan trọng không?
8. Widget có loading/empty/error/read-only states không?
9. Freshness/provenance có trung thực không?
10. Action local và external effect có được phân biệt rõ không?
11. Autonomous mode có tránh confirmation lặp lại không?
12. Guarded/Ask mode có vẫn enforce được không?
13. Có Stop/Undo/recovery hợp lý không?
14. Voice có thể thao tác surface này bằng semantic action không?
15. Feature có tránh lộ Pi/Jev/node internals không cần thiết không?
16. Có tránh thêm button/tab/card chỉ vì dễ code thay vì tốt cho UX không?

Nếu câu 15 hoặc 16 là “không”, thiết kế lại trước khi merge.

---

## 19. Source-of-truth rule

- DESIGN.md định nghĩa product interaction, visual behavior và UX invariants.
- AGENTS.md định nghĩa quy tắc agent phải tuân thủ khi sửa repo.
- Code + tests định nghĩa behavior đã thực sự implement.
- Architecture docs định nghĩa trust/state/runtime boundaries.

Nếu DESIGN.md mô tả target chưa implement, code không được claim feature đã có. Nếu code intentionally thay đổi UX direction, cập nhật DESIGN.md trong cùng change.
