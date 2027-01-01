# Cài đặt và onboarding ClarkCant

> [English](installation.md) (mặc định) · Tiếng Việt

Tài liệu này hướng dẫn cài một node ClarkCant trên macOS, Linux hoặc Windows, chạy trực tiếp
bằng Node.js hoặc trong Docker, kể cả trên VPS có tên miền và HTTPS. Mọi con đường đều đi qua
cùng một bước onboarding tương tác: `tools/setup.mjs`.

> Đây vẫn là bản bootstrap, chưa phải bản phát hành. Những gì chạy được và chưa chạy được được
> ghi trong [README](../README.md) và [bảng conformance](conformance-traceability.md).

## Chọn cách cài nào

| Bạn muốn | Cách cài | Công việc và tệp nằm ở đâu |
|---|---|---|
| Clark trên một máy, chỉ mình bạn dùng | [Một máy tính riêng](#một-máy-tính-riêng) | Trên máy đó. Bên ngoài không kết nối vào được. |
| Clark trên máy chủ, dùng từ trình duyệt bất kỳ | [Máy chủ không màn hình và trình duyệt](#máy-chủ-không-màn-hình-và-trình-duyệt) | Trên máy chủ. Trình duyệt chỉ giữ phiên đăng nhập, không giữ gì khác. |
| Một máy chủ làm việc được cả trên các máy khác của bạn | [Máy chủ và các máy đã ghép đôi](#máy-chủ-và-các-máy-đã-ghép-đôi) | Cuộc trò chuyện ở máy chủ. Mỗi máy giữ tệp, khoá và quyền của riêng mình. |

Trong cả ba cách, node tự phục vụ trang giao diện, khởi động mà không cần màn hình, thiết bị âm thanh, GPU hay
Electron, và chỉ nhận kết nối từ chính máy đang chạy nó cho tới khi bạn cho phép khác đi.

## Yêu cầu

| Thành phần | Chạy local | Chạy Docker | Ghi chú |
|---|---|---|---|
| Node.js 22.19+ (khuyên dùng 24) | bắt buộc | cần để chạy onboarding | Runtime chạy TypeScript trực tiếp |
| pnpm 12 qua Corepack | bắt buộc | không | Installer tự chạy `corepack enable` |
| git | bắt buộc | cần khi clone; có sẵn trong image | Clark làm việc với dự án trong worktree và cho xem thay đổi dưới dạng diff |
| Docker + Compose plugin 2.24+ | không | bắt buộc | |
| bubblewrap (Linux) | nên có | có sẵn trong image | Giữ các lệnh của Clark trong dự án của chúng. Trong Docker cần thêm [một overlay](#giữ-lệnh-trong-dự-án-khi-chạy-docker) |

Cách cài Node.js theo nền tảng (installer không tự cài Node hay Docker, vì đó là quyết định của
người sở hữu máy):

- **macOS:** `brew install node@24`, hoặc fnm/nvm, hoặc bộ cài từ nodejs.org.
- **Linux:** `curl -fsSL https://fnm.vercel.app/install | bash && fnm install 24`, hoặc gói Node 24 của bản phân phối.
- **Windows:** `winget install OpenJS.NodeJS.LTS` rồi mở terminal mới.

**Giữ lệnh trong dự án của nó.** Clark chạy mỗi lệnh sao cho lệnh đó chỉ thấy một dự án, không thấy phần còn lại của máy
([cách làm](system-architecture.vi.md#74-autonomy-execution-policy-host-preflight-guardrail-và-secret-broker)). Trên Linux,
Clark dùng `bubblewrap` nếu gói cùng tên của bản phân phối đã được cài, nếu không thì dùng user namespace của kernel, thứ
mà một số bản phân phối và phần lớn container từ chối. macOS có sẵn thứ cần dùng. Windows không có cơ chế tương đương.
Ở nơi không cô lập được, Clark hỏi trước khi chạy lệnh, và ngay trên thẻ hỏi bạn có thể quyết định một lần cho máy ấy;
Cài đặt → Kiểm soát cho thấy lựa chọn đó, nêu lý do không cô lập được và là nơi để đổi lại. Việc chạy nền cần câu trả lời
thì chờ trong hộp thư. Để tắt cô lập cho một node, hãy khởi động node với `CLARKCANT_COMMAND_ISOLATION=off`.

## Cài nhanh bằng một lệnh

macOS / Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.ps1 | iex
```

Installer kiểm tra git và phiên bản Node, clone repository vào `./clarkcant` (đổi bằng biến
`CLARKCANT_DIR`, chọn nhánh/tag bằng `CLARKCANT_REF`), bật pnpm qua Corepack rồi chuyển sang
onboarding. Nếu chạy installer bên trong một checkout có sẵn, nó dùng luôn checkout đó.

Nên đọc script trước khi chạy: tải về, đọc, rồi chạy `sh install.sh`.

## Từ một checkout có sẵn

```sh
git clone https://github.com/digitopvn/clarkcant
cd clarkcant
node tools/setup.mjs          # hoặc: pnpm onboard (khi pnpm đã có)
```

## Các bước onboarding

Onboarding có năm bước và không ghi gì cho tới bước tóm tắt; `Ctrl+C` ở bất kỳ đâu để máy
nguyên như cũ.

1. **Cách chạy node**: `local` (Node.js trên máy này), `docker` (Docker, chỉ loopback) hoặc
   `docker-public` (Docker sau Caddy với HTTPS tự động, cho VPS có tên miền).
2. **Kiểm tra máy**: Node, pnpm/Corepack, git, Docker Compose. Thiếu thành phần bắt buộc cho
   cách chạy đã chọn thì dừng lại và không thay đổi gì.
3. **Model trả lời hội thoại**: DeepSeek, Google Gemini, OpenAI, OpenRouter hoặc "chưa dùng
   model". Provider và model phải đi cùng nhau; node không tự chọn model thay bạn. API key được
   nhập ẩn và không hiện lại ở bất kỳ đâu; bỏ trống để giữ key đã có hoặc thêm sau.
4. **Danh tính và lưu trữ**: nhãn node, cổng gateway (không hỏi ở docker-public vì Caddy nhận
   80/443), thư mục dữ liệu (local) hoặc tên miền (docker-public).
5. **Tóm tắt**: xác nhận rồi ghi `.env` (quyền `600` trên macOS/Linux), sau đó tuỳ chọn cài phụ
   thuộc và web client (`pnpm install`, `pnpm run build`) hoặc dựng image Docker. Cuối cùng in
   đúng lệnh khởi động node.

Chạy lại onboarding là an toàn: giá trị trong `.env` hiện có được dùng làm mặc định, còn các dòng
và chú thích khác trong file được giữ nguyên.

### Không tương tác (CI, script bootstrap VPS)

```sh
DEEPSEEK_API_KEY=... node tools/setup.mjs --yes --mode docker \
  --provider deepseek --model deepseek-flash --label "vps clark"
```

Với `--yes`, key được đọc từ biến môi trường của provider nên không phải xuất hiện trên dòng
lệnh. `node tools/setup.mjs --help` liệt kê mọi tuỳ chọn; `--dry-run` chỉ in tóm tắt.

## Một máy tính riêng

Node giữ dữ liệu ở `~/.clarkcant`, trừ khi `--data-dir` chỉ ra thư mục khác, và phần thiết lập ban đầu cũng đề xuất thư
mục đó. Nếu dữ liệu node của bạn nằm ở `.data` của checkout, nơi phần thiết lập trước đây đặt nó, hãy tiếp tục thêm
`--data-dir ./.data` vào các lệnh ở đây.

```sh
node apps/runtime/src/main.ts --label "my clark" --port 8765
pnpm clarkcant web code    # ở terminal khác
```

Lệnh thứ hai in ra một liên kết để một trình duyệt đăng nhập. Mở liên kết đó, trình duyệt sẽ giữ phiên đăng nhập;
[Cho trình duyệt đăng nhập và đăng xuất](#cho-trình-duyệt-đăng-nhập-và-đăng-xuất) nói rõ phiên kéo dài bao lâu. Node tự
phục vụ trang giao diện khi web client đã được build; onboarding làm việc này, hoặc tự chạy `pnpm run build`. Dùng
`curl http://127.0.0.1:8765/health` để biết node có đang chạy không.

Đây cũng là cách dùng hoàn toàn trên máy của bạn, và không cần gì thêm: node nghe ở `127.0.0.1`, không cần tài khoản,
tên miền hay mở cổng nào. Chỉ những gì bạn tự thiết lập mới gửi dữ liệu ra ngoài, chẳng hạn câu hỏi gửi tới nhà cung cấp
model bạn đã chọn và lời gọi tới các dịch vụ bạn kết nối.

## Máy chủ không màn hình và trình duyệt

Clark chạy trên máy chủ, còn bạn dùng Clark từ trình duyệt trên máy tính hay điện thoại bất kỳ. Đóng trình duyệt thì
công việc vẫn chạy tiếp, và một trình duyệt khác đã đăng nhập sẽ tiếp tục được.

1. Cài trên máy chủ bằng [installer](#cài-nhanh-bằng-một-lệnh), [một checkout](#từ-một-checkout-có-sẵn) hoặc
   [Docker](#chạy-bằng-docker). Chạy node bằng một người dùng thường, dưới trình quản lý dịch vụ của hệ điều hành để nó
   tự chạy lại sau khi máy khởi động lại.
2. Chọn cách trình duyệt tới được node:

   | Đường vào | Khởi động node với | Cần biết |
   |---|---|---|
   | Đường hầm SSH | không cần gì thêm | Trên máy của bạn: `ssh -L 8765:127.0.0.1:8765 you@server`. Mạng của máy chủ không có thêm cổng nào mở. |
   | HTTPS phía trước | `--public-origin https://clark.example.com`, hoặc `CC_PUBLIC_ORIGIN` | TLS kết thúc ở một proxy trên máy chủ. Proxy phải giữ nguyên header `Host`, thêm địa chỉ của trình duyệt vào `X-Forwarded-For`, nâng cấp được WebSocket và không giữ lại câu trả lời để gửi một lần. Thiếu `X-Forwarded-For` thì chỉ vài mã sai của bất kỳ ai cũng làm mọi người tạm thời không đăng nhập được. Đừng mở cổng của chính node ra mạng. [Cách cài Docker với tên miền](#vps-với-tên-miền-và-https) làm sẵn tất cả, và các ví dụ [không cần Docker](#https-không-cần-docker) cũng vậy. |
   | Mạng riêng như VPN | `--host <địa chỉ của máy chủ trên mạng đó> --trusted-network` | Node không mã hoá; mạng phải làm việc đó. Trình duyệt chỉ cho dùng micro và nút sao chép qua HTTPS hoặc trên chính máy chạy Clark, nên muốn nói chuyện thì cần một trong hai cách trên. |

3. Trên máy chủ, chạy `pnpm clarkcant web code` trong thư mục của Clark, hoặc `docker compose exec clarkcant clarkcant web code`
   nếu dùng Docker, rồi mở liên kết nhận được trong trình duyệt của bạn. Node in ra lệnh đầy đủ khi khởi động. Nếu đường
   hầm dùng cổng khác trên máy của bạn, hãy nêu địa chỉ sẽ mở bằng cách thêm `--origin http://127.0.0.1:9000`. Với mạng
   riêng, hãy cho lệnh biết node nghe ở đâu bằng cách thêm `--url http://<địa chỉ của máy chủ trên mạng đó>:8765`.

Với mọi địa chỉ khác, node từ chối khởi động và nói rõ nên dùng cách nào. `--allow-public-bind` vẫn cho node khởi động,
dành cho container có cổng chỉ publish trên loopback; khi đó trình duyệt chỉ đăng nhập được ở địa chỉ loopback.

Cài đặt → Thiết bị & Giọng nói liệt kê cái gì ở máy nào. Máy chủ có thư mục dự án, lệnh, terminal và model. Trình duyệt
có những gì thiết bị của bạn có: micro, bộ nhớ tạm, chọn tệp, thông báo. Khi thiếu thứ gì, danh sách nói rõ và chỉ cách
làm khác.

Tệp trên máy của bạn chỉ nằm trong trình duyệt cho tới khi bạn gửi. Trước đó, Clark cho xem tệp, tên máy chủ mà tệp sẽ
tới, rằng chỉ cuộc trò chuyện này dùng tệp, và dung lượng. Có thể huỷ khi đang tải lên giữa chừng, và máy chủ không giữ
lại gì. Nếu trang bị mở lại trước khi gửi, phần chữ vẫn còn, còn tệp thì cần chọn lại. Nếu tin nhắn
một dòng nêu một đường dẫn như `C:\Users\me\report.pdf` hay `~/report.pdf`, Clark hỏi bạn muốn nói máy nào chứ không
tìm trên máy chủ. Trong tin nhắn dài hơn, Clark hiểu đó là đường dẫn trên máy chủ.

### Trong một cửa sổ của ứng dụng máy tính

Ứng dụng máy tính cũng mở được Clark trên máy chủ. Trong Cài đặt → Thiết bị & Giọng nói, ở phần **Clark trên máy khác**, dán
liên kết ở bước 3 hoặc nhập địa chỉ của máy chủ. Clark mở trong một cửa sổ riêng, có tên máy chủ ở trên cùng. Ở đó Clark
dùng tệp và ứng dụng của máy chủ; trang trong cửa sổ này không nhận được gì từ ứng dụng máy tính, kể cả tệp và màn hình của
máy bạn. Lần đầu trang ở đó cần micro, ứng dụng sẽ hỏi bạn.

Ứng dụng nhớ địa chỉ, không bao giờ nhớ mã, nên lần sau bạn chỉ cần bấm **Mở**. **Quên** đóng cửa sổ và xoá phiên đăng nhập
của nó khỏi máy này, sau đó muốn mở lại thì cần mã mới. Ứng dụng mở địa chỉ `https://` có chứng chỉ kiểm được, còn `http://`
thì chỉ trên chính máy này hoặc trong mạng riêng. Clark trên máy của bạn vẫn như cũ và vẫn là thứ ứng dụng mở đầu tiên.

Tính năng này đã được kiểm thử giữa hai node trên cùng một máy Linux. Hai máy tính riêng biệt, macOS và Windows thì chưa.

### HTTPS không cần Docker

Một proxy trên máy chủ nhận TLS rồi chuyển mọi yêu cầu cho node, còn node vẫn chỉ nghe trên chính máy chủ. Dùng một trong
hai cách dưới đây, thay `clark.example.com` bằng tên miền của bạn, với bản ghi DNS trỏ về máy chủ và cổng 80, 443 đã mở.

Caddy tự lấy và tự gia hạn chứng chỉ. Nó cũng làm sẵn mọi thứ node cần mà không phải khai báo. Trong `/etc/caddy/Caddyfile`:

```caddy
clark.example.com {
	reverse_proxy 127.0.0.1:8765
}
```

Với nginx thì phải khai báo từng điều, và cần có sẵn chứng chỉ, chẳng hạn lấy bằng Certbot. Trong
`/etc/nginx/conf.d/clarkcant.conf`:

```nginx
server {
    listen 443 ssl;
    server_name clark.example.com;
    ssl_certificate     /etc/letsencrypt/live/clark.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/clark.example.com/privkey.pem;

    # Tệp lớn nhất mà một tin nhắn mang theo được, tính theo lúc gửi đi.
    client_max_body_size 40m;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Với cả hai cách, node được khởi động với `--public-origin https://clark.example.com`. Unit systemd này khởi động node cùng
máy chủ, và khởi động lại khi node hỏng. Trong `/etc/systemd/system/clarkcant.service`:

```ini
[Unit]
Description=ClarkCant
Wants=network-online.target
After=network-online.target

[Service]
User=clark
WorkingDirectory=/home/clark/clarkcant
ExecStart=/usr/bin/node apps/runtime/src/main.ts --data-dir /home/clark/.clarkcant --public-origin https://clark.example.com
Restart=on-failure
RestartSec=5
# Node kết thúc với mã 2 khi từ chối cách nó được khởi động. Khởi động lại cũng không thay đổi gì.
RestartPreventExitStatus=2

[Install]
WantedBy=multi-user.target
```

Ở đây `clark` là một người dùng thường, có checkout ở `/home/clark/clarkcant`; `command -v node` cho biết Node nằm ở đâu trên
máy chủ của bạn. Sau đó chạy `sudo systemctl daemon-reload` và `sudo systemctl enable --now clarkcant`.
`journalctl -u clarkcant` cho xem những gì node in ra, kể cả lệnh để trình duyệt đăng nhập.

## File phiên từ phiên bản cũ

Các file trong `sessions` ghi lại những gì worker đã làm. Clark không bao giờ mở lại một file để chạy tiếp: mỗi worker
bắt đầu một phiên mới, và file cũ chỉ được đọc, từng dòng một, kể cả những mục mà Pi SDK hiện tại không còn ghi. Vì vậy
khi cập nhật lên Pi mới hơn thì không cần bước chuyển đổi nào, và các file này không bị ghi lại.

## Cho trình duyệt đăng nhập và đăng xuất

| Lệnh, trên máy chạy Clark | |
|---|---|
| `clarkcant web code [--label <tên>]` | một liên kết và một mã cho một trình duyệt đăng nhập: một lần, trong 10 phút |
| `clarkcant web sessions` | các trình duyệt đang đăng nhập, kèm tên và lần dùng gần nhất |
| `clarkcant web revoke <id>` | đăng xuất một trình duyệt |
| `clarkcant web revoke --all` | đăng xuất mọi trình duyệt |

Từ một checkout, chạy các lệnh này bằng `pnpm clarkcant` trong thư mục của Clark. Với Docker, thêm
`docker compose exec clarkcant` ở phía trước. Lệnh tự tìm được node có dữ liệu ở `~/.clarkcant` hoặc ở `.data` của chính
checkout đó. Với node khác, thêm `--data-dir` của node, và thêm `--url` nếu node không nghe ở `http://127.0.0.1:8765`.

Chỉ bạn mới xin được mã, nên hãy chạy `web code` trong terminal của riêng bạn, bên ngoài ClarkCant. Lệnh của Clark, các
agent của nó và các terminal bên trong ClarkCant đều được đánh dấu bằng `CLARKCANT_AGENT_SHELL`: `web code` chạy ở đó bị
từ chối và không gửi gì tới node, kể cả khi chính bạn đang gõ trong terminal đó. Trên Linux, script được gọi từ một shell
như vậy có xoá biến này cũng không qua được. Lớp này bảo vệ câu lệnh, không bảo vệ token: chương trình nào đọc được
`identity.json` vẫn tự xin mã từ node được. Ở máy giữ được lệnh của Clark trong một dự án, các lệnh đó không đọc được thư
mục dữ liệu.

- Trình duyệt bị đăng xuất sau 7 ngày không dùng, và sau 30 ngày trong mọi trường hợp.
- Đăng xuất một trình duyệt sẽ đóng ngay những gì nó đang mở: câu trả lời đang viết, giọng nói và terminal. Công việc
  vẫn còn trên node.
- Cài đặt → Thiết bị & Giọng nói cũng liệt kê và đăng xuất được các trình duyệt này.
- Trên máy đang chạy Clark, cùng chỗ đó có nút **Thêm điện thoại**, trong ứng dụng máy tính và trong cửa sổ mở bằng địa chỉ
  của chính node. Nút này hiện liên kết dùng một lần dưới dạng mã QR và dạng chữ, kèm số phút còn lại, rồi cất cả hai khỏi
  màn hình khi liên kết đã được dùng, hết hạn hoặc bị huỷ. Cần có một địa chỉ mà điện thoại mở được: `--public-origin`,
  hoặc `--trusted-network` khi điện thoại ở cùng mạng riêng. Nếu chưa có, Clark nói rõ còn thiếu gì. Trình duyệt đăng nhập
  bằng mã không thêm được thiết bị khác; ở đó, và trên máy chủ không có màn hình, hãy dùng lệnh.
- Nếu mã bị từ chối vì đã được dùng mà không phải bạn dùng, hãy chạy `clarkcant web revoke --all`.
- Trình duyệt đã đăng nhập làm được những gì bạn làm được trong Clark, kể cả terminal và lệnh, nên đọc được mọi tệp mà tài
  khoản chạy node đọc được. Đăng xuất nó không lấy lại được những gì nó đã đọc. Nếu từng có người lạ đăng nhập, hãy ngừng
  ghép đôi với các máy khác, dừng node, thay giá trị `localToken` trong `<data-dir>/identity.json` bằng một chuỗi ngẫu
  nhiên dài khác và xoá mục `privateKey` cùng dấu phẩy để tệp vẫn là JSON hợp lệ (khoá thiết bị, node sẽ tạo khoá mới thay thế), khởi động lại rồi ghép đôi lại
  các máy khác của bạn. Sau đó thay cả những khoá khác được giữ trên máy đó.
- Ở địa chỉ `http://`, trình duyệt gửi phiên đăng nhập tới mọi web server dưới cùng tên máy, bất kể cổng nào. Trong trình
  duyệt đó, đừng mở phần mềm bạn không tin ở cùng `localhost`, `127.0.0.1` hay địa chỉ của máy chủ.

Token trong `<data-dir>/identity.json` (trường `localToken`) là khoá riêng của chủ máy, dùng cho dòng lệnh và
[API](open-interfaces.vi.md). Token này không hết hạn, nên đừng đưa cho trình duyệt hay đặt vào liên kết. Ai đọc được thư
mục dữ liệu thì làm được mọi việc như chủ máy.

## Máy chủ và các máy đã ghép đôi

Máy chủ không mở được thư mục hay ứng dụng trên laptop của bạn. Muốn vậy, hãy chạy một node trên laptop rồi ghép đôi hai
node. Cuộc trò chuyện vẫn ở máy chủ; mỗi máy giữ tệp, khoá và quyền của mình, và chỉ làm những gì chủ của máy đó đã cho
phép máy kia.

- Cài từng máy như trên, mỗi máy một thư mục dữ liệu riêng. Đừng chép thư mục dữ liệu của node này sang một máy khác chạy
  song song: cả hai sẽ cùng nhận là một node.
- Mỗi node phải tới được địa chỉ của node kia. Hãy đặt cả hai vào cùng một mạng riêng và khởi động mỗi node với
  `--host <địa chỉ của máy đó trên mạng> --trusted-network`. Địa chỉ `https://` cũng được chấp nhận, nhưng việc ghép đôi
  qua địa chỉ như vậy chưa được thử với chứng chỉ thật.
- Để ghép đôi, mở Cài đặt, mục Thiết bị trên cả hai máy. Tạo mã ghép ở một máy rồi dán vào máy kia. So con số mà
  hai màn hình đang hiện, rồi xác nhận ở cả hai. Khi Cài đặt nói máy kia chạy phiên bản cũ không hiện con số nào, hãy cập
  nhật Clark trên máy đó rồi ghép lại: không có con số thì không ai biết được những gì hai máy gửi nhau có bị sửa ở giữa
  hay không. Cài đặt cũng đánh dấu một địa chỉ `http://` thường, nơi người khác trong mạng đọc được những gì hai máy gửi
  nhau trừ khi có VPN bọc bên ngoài. [Runtime phân tán](distributed-runtime.vi.md#4-bootstrap-và-pairing) mô
  tả những gì diễn ra bên dưới.
- Máy đã ghép vẫn chưa làm gì cho máy kia cho tới khi chính chủ của nó cho phép. Trên máy sẽ làm việc, mở Cài đặt, mục
  Thiết bị, bấm **Cho chạy việc ở đây** dưới tên máy kia, chọn một dự án hoặc một thư mục, và chọn chỉ xem hay được sửa
  tệp. Nhờ Clark trên máy đó cũng có kết quả như vậy. Cả hai cách đều không cho máy khác vào thư mục dữ liệu của Clark, hay
  thư mục chứa nó (thư mục nhà, như trong ví dụ dịch vụ ở trên): trong đó có khoá của node và các
  cuộc trò chuyện của bạn. Cài đặt cũng cho biết máy kia được chạy việc ở đâu, tới khi nào.
  Thêm hay đổi thư mục ở đó vẫn giữ những gì chỉ lời nói mới cho được: được gửi về bao nhiêu, và được làm gì ngoài các
  tệp.
- **Thôi cho phép** rút lại quyền đó. Việc chưa bắt đầu sẽ không chạy nữa, và máy kia được báo. Việc đang chạy vẫn làm cho
  xong, trừ khi bạn dừng nó; Clark cho biết còn bao nhiêu việc như vậy. **Cho phép lại như cũ** đưa mọi thứ về như trước.
- Để thôi tin một máy, chọn Ngừng ghép ở cùng chỗ đó.

Việc ghép đôi đã được kiểm thử giữa hai node trên cùng một máy. Hai máy tính riêng biệt thì chưa;
[bảng conformance](conformance-traceability.md) ghi rõ điều này.

## Khi làm việc với giao diện

`pnpm dev:web` phục vụ trang từ mã nguồn ở `http://127.0.0.1:5173`, để sửa chính giao diện. Đó là một origin khác nên mã
đăng nhập không dùng được ở đây. Hãy mở với `?gateway=http://127.0.0.1:8765&token=<localToken>` và một node dành cho phát
triển; trang gỡ cả hai khỏi địa chỉ khi tải xong.

Widget mở trong các frame do node phục vụ, và chỉ node mới được nhúng chúng, trừ khi
`CC_APP_ORIGIN` khai báo origin của giao diện. Bước setup local ghi `CC_APP_ORIGIN=http://127.0.0.1:5173`
cho `pnpm dev:web`; hãy tự đặt giá trị này nếu giao diện chạy ở nơi khác. Node từ chối khởi động
khi giá trị không phải một origin `http(s)` trần.

Khi làm việc với desktop shell, một lệnh khởi động cùng lúc node, Vite dev server và Electron, và
cửa sổ tự tải lại khi renderer thay đổi:

```sh
pnpm dev:desktop --data-dir ./.data [--env-file <path>]
```

Nhấn Ctrl+C để dừng cả ba.

Để thử [duyệt ảnh dashboard riêng tư](browser-computer-use.vi.md#chia-sẻ-ảnh-đã-che-với-cuộc-trò-chuyện), thêm `--dashboard-review <đường-dẫn-json-tuyệt-đối>` trong cửa sổ dòng lệnh tương tác. Không có cấu hình hợp lệ thì vẫn chụp được trang công khai.

## Chạy bằng Docker

Template: [`docker-compose.yml`](../docker-compose.yml),
[`docker/compose.public.yml`](../docker/compose.public.yml), [`docker/Caddyfile`](../docker/Caddyfile).

```sh
node tools/setup.mjs --mode docker
docker compose up -d
docker compose exec clarkcant clarkcant web code    # liên kết để một trình duyệt đăng nhập
docker compose logs -f clarkcant
```

- Cổng chỉ publish trên `127.0.0.1`. Node trong container bind `0.0.0.0` vì loopback của
  container không truy cập được từ host; chính địa chỉ publish giữ node ở chế độ riêng tư. Publish ở địa chỉ
  khác cũng không cho trình duyệt đăng nhập ở đó.
- Nếu publish cổng khác, hãy nêu cổng đó: `clarkcant web code --origin http://127.0.0.1:<cổng>`.
- `.env` được đọc lúc chạy qua `env_file`, không bao giờ nằm trong image (`.dockerignore` loại nó).
- Dữ liệu (danh tính, database, blob, transcript) nằm trong volume `clarkcant-data`. Mất volume là
  mất danh tính node; [sao lưu](#sao-lưu-và-khôi-phục) nó trước khi xoá hay di chuyển.

### Làm việc trên thư mục dự án của bạn khi chạy Docker

Trong Docker, Clark chỉ thấy những thư mục bạn mount vào. Hãy khai báo chúng trong tệp `docker-compose.override.yml` đặt
cạnh `docker-compose.yml`; `docker compose up -d` tự đọc tệp này, còn lệnh nào nêu tệp bằng `-f` thì phải nêu thêm cả nó:

```yaml
services:
  clarkcant:
    volumes:
      - /home/ban/projects:/projects
```

Dự án phải thuộc về người dùng mà container đang chạy: `node`, người dùng số 1000. Đây cũng là số của người dùng đầu tiên
trên nhiều máy Linux (`id -u` in ra số của bạn), khi đó không cần làm gì thêm. Git chỉ mở dự án cho chủ sở hữu của nó, và từ
chối các dự án khác với lỗi `detected dubious ownership`. Khi đó Clark không bắt đầu việc gì, cho biết thư mục thuộc về ai và
hiện lệnh để chuyển thư mục:

```sh
docker compose exec -u root clarkcant chown -R 1000 /projects/atlas
```

Lệnh này đổi chủ sở hữu cả trên máy của bạn, nên người dùng có số khác có thể phải dùng `sudo` để sửa các tệp đó. Nếu muốn
thư mục vẫn là của bạn, hãy mount cho Clark một bản clone riêng. Clark không tự đổi chủ sở hữu, cũng không tự đổi thiết lập
an toàn của Git. Thêm thư mục vào `safe.directory` của Git không có tác dụng: Clark đọc dự án mà không dùng thiết lập Git
của máy.

### Giữ lệnh trong dự án khi chạy Docker

Image có sẵn `bubblewrap`, nhưng mặc định của Docker từ chối các namespace mà nó cần. Khởi động như trên thì node vẫn hoạt
động, và Clark hỏi trước khi chạy lệnh vì không có gì giữ lệnh trong dự án: lệnh có thể chạm tới mọi dự án và toàn bộ dữ
liệu của chính node trong container. Để Clark cô lập được lệnh ở đó, hãy thêm
[một overlay](../docker/compose.isolation.yml):

```sh
docker compose -f docker-compose.yml -f docker/compose.isolation.yml up -d
```

Với `docker run`, các tuỳ chọn tương ứng là `--security-opt seccomp=unconfined --security-opt apparmor=unconfined
--security-opt systempaths=unconfined`. Cần cả ba: bộ lọc seccomp của Docker chặn việc tạo namespace và mount, profile
AppArmor của Docker cấm mount, còn kernel từ chối một `/proc` mới khi một phần `/proc` của container bị che. Không có
capability nào được thêm và node vẫn chạy bằng người dùng thường.

Cách này nới lỏng chính lớp giữ container, nên hãy chọn khi việc tách các dự án khỏi nhau quan trọng hơn với bạn. Cài đặt →
Kiểm soát cho biết có cô lập được hay không. Máy chủ hạn chế user namespace không đặc quyền vẫn có thể từ chối: Ubuntu
23.10 trở lên làm vậy khi `sysctl kernel.apparmor_restrict_unprivileged_userns` in ra `1`. Các tuỳ chọn này dựa trên
profile Docker công bố và đã được đối chiếu với quy tắc của kernel ở ngoài Docker; chúng chưa được thử với một image đã
build.

### VPS với tên miền và HTTPS

1. Trỏ bản ghi DNS của tên miền về IP server; mở cổng 80 và 443.
2. Chạy `node tools/setup.mjs --mode docker-public` (hỏi tên miền, lưu vào `CLARKCANT_DOMAIN`).
3. Khởi động:

   ```sh
   docker compose -f docker-compose.yml -f docker/compose.public.yml up -d
   ```

4. Cho trình duyệt của bạn đăng nhập bằng liên kết mà lệnh này in ra:

   ```sh
   docker compose -f docker-compose.yml -f docker/compose.public.yml exec clarkcant clarkcant web code
   ```

Overlay này gỡ cổng của node khỏi host và chỉ cho vào qua Caddy (TLS tự cấp và tự gia hạn). Nó cũng cho node biết địa
chỉ công khai của mình (`CC_PUBLIC_ORIGIN`), nơi duy nhất trình duyệt đăng nhập được. Ai cũng tải được trang ở đó; còn
đọc hay làm bất cứ việc gì thì cần một trình duyệt đã đăng nhập hoặc token của chủ máy.

## Trình soạn đi kèm ClarkCant

Node cài các trình soạn đi kèm ClarkCant ngay lần khởi động đầu tiên: tài liệu và tệp văn bản, bảng tính, canvas thiết
kế và slide. Không cần mạng hay marketplace. Bạn có thể gỡ bất kỳ trình soạn nào trong Cài đặt → Tiện ích; nó
vẫn ở trạng thái đã gỡ sau khi khởi động lại và cập nhật, và khôi phục được ở đó. Cập nhật ClarkCant sẽ cập nhật những
trình soạn bạn giữ lại, và widget của chúng giữ nguyên những gì bạn đã tạo. Nếu execution policy của bạn hỏi trước mọi
tác động, việc cài hay cập nhật sẽ nằm trong inbox chờ bạn trả lời. Trong lúc bản cập nhật đang chờ, và cả khi bạn từ
chối hoặc một quy tắc không cho phép, bản bạn đang có vẫn chạy. Để không cài trình soạn nào, đặt
`CC_BUILTIN_PACKAGES=off`; những trình soạn đã cài trước đó vẫn chạy cho tới khi bạn gỡ.

## Cập nhật

```sh
git pull
node tools/setup.mjs                        # giữ .env, cài lại dependency hoặc build lại image
pnpm clarkcant backup    # trước khi bản mới khởi động
```

Sau đó khởi động lại node, hoặc chạy `docker compose up -d` với Docker. Setup in sẵn lệnh
[sao lưu](#sao-lưu-và-khôi-phục) cho thư mục của bạn, hoặc cho Docker. Lệnh này chạy được khi bản cũ còn đang chạy, và chép
được cả dữ liệu của một bản chưa có lệnh đó.

Nếu git từ chối vì `packages/widget-cli/src/cli.ts` có thay đổi mà bạn không hề sửa, hãy chạy
`chmod a-x packages/widget-cli/src/cli.ts` rồi thử lại. Khi cài bản 0.3.0-beta.3 trở về trước trên Linux hoặc macOS, tệp này
bị đánh dấu là chạy được, và git coi đó là một thay đổi. Lệnh trên không đụng tới nội dung tệp.

Trên Linux và macOS, thư mục dữ liệu mới đóng với các tài khoản khác trên máy, và database cùng tệp danh tính của thư mục cũ
cũng vậy. Phần còn lại của thư mục cũ giữ nguyên quyền truy cập đã có. Nếu máy có người khác dùng chung, hãy đóng thư mục đó
một lần: `chmod 700 .data`.

Các trình duyệt vẫn giữ phiên đăng nhập. Trang mở từ
trước sẽ đề nghị tải lại nếu nó quá cũ so với node. Bản cập nhật nâng cấp database, và database ghi lại
phiên bản Clark cũ nhất vẫn được mở nó. Nếu bản cập nhật chỉ thêm những thứ bản cũ không bao giờ đọc, muốn quay lại chỉ
cần khởi động bản cũ. Nếu nó thay đổi nhiều hơn, bản cũ nói rõ điều đó, không thay đổi gì và dừng lại, và muốn quay lại thì
khôi phục bản sao lưu đã tạo trước khi cập nhật. Điều này đúng từ database phiên bản 57, phiên bản đầu tiên có ghi điều
đó: bản Clark từ trước đó không biết đến phần ghi này, nên chỉ quay lại một bản như vậy bằng bản sao lưu.

Clark tự tạo bản sao lưu đó. Lần khởi động đầu tiên của một bản cập nhật khiến bản cũ không mở được dữ liệu nữa sẽ chép
thư mục dữ liệu vào `backups/before-update-<thời điểm>` trước khi thay đổi bất cứ thứ gì, nên nếu có nhiều dữ liệu thì mất
vài phút. Log và một tin trong hộp thư cho bạn lệnh khôi phục: hãy chạy lệnh đó trước khi checkout bản cũ, vì bản cũ có
thể chưa có lệnh này. Khi lệnh chứa đường dẫn trong thư mục riêng của bạn, thứ mà hộp thư không bao giờ hiện, tin đó chỉ
bạn tới Cài đặt → Trải nghiệm → Sao lưu để lấy lệnh. Clark chỉ giữ bản mới nhất trong số các bản sao này. Các bản bạn tự tạo thì vẫn còn, và một bản bạn đã
đổi tên cũng vậy. Bản cập nhật chỉ thêm thứ mới thì không tạo bản sao.

Khi cập nhật bị gián đoạn, Clark kiểm tra toàn bộ bản sao trước khi dùng lại. Nếu bản sao hỏng và bản cũ vẫn
mở được dữ liệu gốc, Clark tạo lại bản sao. Nếu đã qua bước không thể đảo ngược mà bản sao bị hỏng, Clark
dừng cập nhật. Hãy giữ cả hai thư mục và khôi phục bản sao ban đầu trước khi thử lại.

Khi không tạo được bản sao, vì ổ đĩa quá đầy hoặc một Clark khác vẫn đang dùng dữ liệu, Clark dừng lại, không thay đổi gì và
nói rõ lý do. Trong container, nơi Clark được khởi động lại ngay khi tắt, nếu sao lưu hỏng giữa chừng thì Clark đợi 15 phút
rồi mới tắt, để không chép lại toàn bộ liên tục; sửa xong nguyên nhân thì khởi động lại. Nếu bạn muốn cập nhật mà không
sao lưu, thêm `--update-without-backup` vào một lần khởi động:

```sh
node apps/runtime/src/main.ts --update-without-backup

# Với Docker: dừng container đang chạy, chạy một lần như dưới, khi nó báo đang nghe thì dừng bằng Ctrl+C,
# rồi khởi động lại như thường
docker compose stop clarkcant
docker compose run --rm clarkcant --data-dir /data --update-without-backup
docker compose up -d
```

Đây là cách cập nhật duy nhất hiện nay. Clark chưa có bộ tự cập nhật, chưa có ứng dụng đóng gói sẵn và chưa có bản
stable. `dev` phát hành bản beta dưới dạng mã nguồn: checkout tag của bản đó để chạy, và checkout tag kế tiếp thay cho
`git pull` để cập nhật ([bản beta từ mã nguồn](releases.vi.md#bản-beta-từ-mã-nguồn)). Cách đánh phiên bản, các kênh, và các bản phát hành có ký số đang được lên
kế hoạch được mô tả ở [phát hành](releases.vi.md).
Để xem phiên bản đang cài thay đổi gì, hãy hỏi Clark “có gì mới?”, gõ `/changelog`, hoặc mở Cài đặt → Trải nghiệm →
Phiên bản & có gì mới. Onboarding dựng lại ghi chú của mọi bản phát hành đã công bố mà các tag của bản checkout này với
tới được, nên chạy nó sau `git pull` sẽ mang về ghi chú của các bản phát hành mà lần pull đã tải (khởi động lại node để
đọc chúng); onboarding Docker không làm mới chúng. Clark nêu commit mà ghi chú dừng lại; các thay đổi sau bản phát
hành mới nhất không được liệt kê. Bản clone nông (`git clone --depth`) không có lịch sử phát hành, nên nó hiển thị ghi
chú đã commit kèm bản checkout cho đến khi chạy `git fetch --unshallow --tags`; trình cài đặt clone với
`--filter=blob:none` để tránh điều đó. Chi tiết: [phát hành](releases.vi.md#changelog-trong-clark).

### Dùng thử bản beta

Lần khởi động đầu tiên của bản beta sẽ nâng cấp database được giao cho nó. Bản Clark cũ hơn có thể từ chối mở database mới
hơn, còn bản từ trước database phiên bản 57 vẫn mở mà không biết và có thể đọc sai. Vì vậy hãy cho bản beta một thư mục dữ
liệu riêng: `node tools/setup.mjs --data-dir ../clarkcant-beta-data` đặt thư mục đó, và lệnh khởi động nó in ra mang
cùng `--data-dir`. Đó là một node mới, chưa có gì.

Muốn thử bản beta trên dữ liệu của bạn, hoặc khi dùng Docker, hãy bỏ `--data-dir` và chạy lệnh
[sao lưu](#sao-lưu-và-khôi-phục) mà setup in ra trước khi khởi động bản beta.

Để quay lại:

1. Dừng bản beta.
2. Nếu nó đã chạy trên dữ liệu của bạn, khôi phục bản sao lưu ngay lúc này, khi checkout vẫn là bản beta: bản 0.2.1 không
   có lệnh đó.
3. Checkout phiên bản bạn dùng trước đó, rồi chạy `node tools/setup.mjs --data-dir` với thư mục cũ (`~/.clarkcant`, hoặc
   `./.data` của checkout nếu node của bạn đã nằm ở đó). Nếu git từ chối, xem [Cập nhật](#cập-nhật).
4. Khởi động nó. Những gì bạn làm trong bản beta vẫn ở lại bản beta, hoặc nằm trong `backups/before-restore-<thời điểm>`.

## Sao lưu và khôi phục

Một node chính là thư mục dữ liệu của nó: `identity.json` (đây là node nào, token của chủ máy và nửa riêng của
khoá thiết bị), `node.sqlite` (cuộc trò
chuyện, công việc, cài đặt, các khoá bạn đưa cho Clark trong ứng dụng), `blobs` (tệp bạn đã gửi), `sessions` và `locks` (các phụ thuộc đã ghim của gói đã
cài). Bản sao lưu chứa những thứ này ở dạng đọc được, nên hãy giữ riêng cho mình. Các thư mục dự án mà Clark làm việc không nằm trong đó.

Clark vẫn chạy được trong lúc sao lưu:

```sh
# Từ checkout; thêm --data-dir nếu dữ liệu node không nằm ở ~/.clarkcant
pnpm clarkcant backup

# Với Docker
docker compose exec clarkcant clarkcant backup
```

Hoặc bấm **Sao lưu ngay** ở Cài đặt → Trải nghiệm → Sao lưu. Cả hai cách đều ghi một thư mục mang tên thời điểm tạo vào
`backups` trong thư mục dữ liệu, rồi nói cách quay lại. Các lệnh còn lại:

| Lệnh | Để làm gì |
|---|---|
| `clarkcant backup --to <thư mục>` | tạo bản sao bên trong một thư mục ở nơi khác, như trên ổ đĩa khác |
| `clarkcant backup list` | liệt kê các bản sao trong thư mục dữ liệu |
| `clarkcant backup check <tên hoặc thư mục>` | cho biết bản sao có đầy đủ không, và không thay đổi gì |
| `clarkcant backup restore <tên hoặc thư mục>` | khôi phục một bản sao |

- **Các bản sao nằm cùng ổ đĩa với dữ liệu**, còn với Docker thì cùng volume. Hãy giữ thêm một bản ở nơi khác: bằng `--to`,
  hoặc lấy ra khỏi Docker bằng `docker compose cp clarkcant:/data/backups ../clarkcant-backups`.
- **Không có trong bản sao:** các bản sao trước đó, các phiên đăng nhập, hồ sơ của trình duyệt mà Clark điều khiển, và
  `.env` ở checkout, nơi giữ khoá của nhà cung cấp nhập khi onboarding. Hãy tự chép `.env`.
- **Liên kết:** liên kết nằm ngay trong thư mục dữ liệu, như `blobs` bạn để trên ổ đĩa lớn hơn, được đi theo và các tệp
  trong đó được sao chép. Liên kết nằm sâu hơn được sao chép đúng là liên kết, không bao giờ là thứ nó trỏ tới. Điều đó
  vẫn đúng khi một dịch vụ của gói đặt liên kết vào lúc đang sao lưu: thứ bị đổi ngay trong lúc sao chép được nêu tên là
  chưa sao chép. Bản sao có liên kết ở chỗ đáng ra là tệp bị coi là hỏng và không được khôi phục; bản sao liệt kê thứ mà
  không bản sao nào chứa, như database hay `web-sessions.seal`, cũng vậy. Khi khôi phục, liên kết ở chỗ thư mục của
  service của gói (`services/<gói>/<facet>`), hoặc liên kết ngoài thư mục đó mà dẫn ra ngoài thư mục dữ liệu, chỉ được
  tạo lại nếu thư mục dữ liệu đang có đúng liên kết đó, và lệnh nêu những liên kết bị bỏ qua. Trên Windows chỉ kiểm
  tra được tệp sau khi đã mở, nên lớp chặn này ở đó yếu hơn trên Linux và macOS.
- **Lệnh tìm dữ liệu ở đâu:** ở `~/.clarkcant` và ở `.data` của checkout, trừ khi `--data-dir` chỉ ra thư mục khác. Khi cả hai
  đều có dữ liệu, lệnh hỏi bạn muốn thư mục nào.
- **Thứ không sao chép được** bị bỏ qua và được nêu tên, phần còn lại vẫn được sao chép: tệp hoặc thư mục mà lệnh không
  có quyền đọc; pipe hoặc socket; tên, hoặc đích của liên kết, không phải là văn bản (UTF-8); thư mục lồng sâu quá 256
  cấp; đường dẫn dài quá mức khôi phục được; và, trong phần dữ liệu của service của gói (`services/`), tệp lớn hơn chỗ
  trống còn lại cho nó. Khi ổ đĩa không chứa hết những gì các service giữ, mỗi service được một phần bằng nhau, để một
  service không chiếm hết chỗ của service khác. Tệp đang được ghi thêm thì chỉ được chép đến độ dài nó có lúc bản sao đi tới.
- Đừng tự chép thư mục dữ liệu trong lúc Clark đang chạy. Database được chép trong lúc node đang ghi có thể mở được bình
  thường mà nội dung vẫn sai.

Để quay lại, tắt Clark, khôi phục, rồi khởi động đúng phiên bản Clark đó hoặc bản mới hơn:

```sh
# Từ checkout, khi node đã dừng
pnpm clarkcant backup restore 2026-12-24T13-30-05Z

# Với Docker
docker compose stop clarkcant
docker compose run --rm --entrypoint clarkcant clarkcant backup restore 2026-12-24T13-30-05Z
docker compose up -d
```

Lệnh này kiểm tra bản sao trước. Nó không thay đổi gì khi bản sao bị hỏng, khi bản sao do một bản Clark mới hơn tạo ra,
hoặc khi Clark vẫn đang chạy. Những gì có trước đó được giữ trong `backups/before-restore-<thời điểm>`; xoá đi khi bạn
không cần nữa. Để chuyển sang máy khác hoặc volume mới, đặt bản sao ở nơi lệnh đọc được rồi ghi thư mục của nó thay cho tên,
kèm `--data-dir` là thư mục Clark dùng khi khởi động. Hãy chạy lệnh bằng chính tài khoản chạy Clark: chỉ tài khoản đó mở
được những gì được khôi phục.

Nếu việc khôi phục bị ngắt giữa lúc đang di chuyển tệp, do mất điện hay tiến trình bị tắt, lần khởi động kế tiếp của Clark
sẽ làm nốt trước khi mở bất cứ thứ gì: toàn bộ bản sao đã được kiểm tra trước khi tệp đầu tiên được chuyển. Log và một tin
trong hộp thư báo lại việc này, và dữ liệu có trước đó vẫn được giữ. Khi không làm nốt được, Clark không khởi động và nói rõ
lý do, nên không bao giờ bắt đầu lại với dữ liệu trống; hãy sửa điều nó nêu rồi mở lại, hoặc khôi phục lại một bản sao
lưu, lúc đó vẫn làm được. Trong suốt quá trình không có gì bị xoá.

Thư mục dữ liệu bạn chép bằng công cụ khác lúc Clark đã dừng cũng dùng được: giải nén nó vào một thư mục trống.

- **Những gì bạn đã gỡ sau lúc sao lưu sẽ có lại**, như máy đã bỏ ghép nối hoặc khoá đã xoá. Hãy gỡ lại lần nữa.
- **Mọi trình duyệt phải đăng nhập lại** sau khi quay lại, vì bản sao có từ trước khi một số trình duyệt đăng nhập hoặc
  đăng xuất. Quay lại bản chụp của cả ổ đĩa hay máy ảo thì node không nhận ra được, nên sau đó hãy chạy
  `clarkcant web revoke --all`.
- **Đừng bao giờ chạy bản gốc và bản sao cùng lúc.** Với trình duyệt của bạn và với các máy đã ghép đôi, chúng là cùng một
  node.

### Các tài khoản khác trên cùng máy

Thư mục dữ liệu do Clark tạo chỉ tài khoản của bạn mở được. Thư mục có từ bản 0.3.0-beta.4 trở về trước, hoặc do bạn tự tạo,
có thể mở được từ các tài khoản khác trên máy, cùng với những tệp bạn đã gửi Clark. Clark để nguyên như vậy, vì có thể bạn
cố ý dùng chung, và báo cho bạn một lần trong hộp thư. Để đóng lại, kể cả khi Clark đang chạy:

```sh
pnpm clarkcant status --private
```

Trên Windows, ai mở được một thư mục được đặt trong Properties của thư mục đó, thẻ Security. Ở đó lệnh này chỉ nói vậy và
không thay đổi gì.

## Xử lý sự cố

| Hiện tượng | Nguyên nhân và cách xử lý |
|---|---|
| Không tìm thấy `corepack` | Node.js 25+ không còn kèm Corepack: `npm install -g corepack`. |
| `corepack enable` thất bại | Cần quyền ghi vào thư mục Node: chạy bằng `sudo` (macOS/Linux) hoặc PowerShell quyền admin. |
| `pnpm install` từ chối một gói mới | Chính sách `minimumReleaseAge` (24 giờ) trong `pnpm-workspace.yaml`, không phải lỗi mạng. |
| Node báo model không truy cập được | Thiếu key của provider trong `.env`; chạy lại onboarding và nhập key. |
| `Refusing to bind ...` | Node được giao một địa chỉ mạng mà không có gì bảo vệ. Thông báo liệt kê các lựa chọn; [Máy chủ không màn hình và trình duyệt](#máy-chủ-không-màn-hình-và-trình-duyệt) giải thích từng cách. |
| Trang báo Clark không nhận trình duyệt ở địa chỉ này | Địa chỉ trong trình duyệt không phải địa chỉ node được khởi động cùng. Mở đúng địa chỉ đã khai báo, hoặc khởi động lại node với `--public-origin` là địa chỉ bạn đang dùng. |
| Địa chỉ trả về `NO_WEB_BUILD` | Trang chưa được build trong checkout này: chạy `pnpm run build` rồi khởi động lại node. |
| Mã bị từ chối | Mã đã được dùng, quá 10 phút hoặc gõ sai. Lấy mã mới bằng `pnpm clarkcant web code`. |
| Giọng nói báo cần HTTPS | Trình duyệt chỉ cho dùng micro trên trang HTTPS và trên chính máy chạy Clark. Dùng HTTPS hoặc đường hầm SSH. |
| Cổng 8765 đã bị chiếm | Tìm tiến trình cũ (`lsof -i :8765`, `ss -ltnp`, `netstat -ano` trên Windows) và dừng nó, hoặc đổi cổng trong onboarding. |
| Clark báo dự án thuộc về người dùng khác | Git chỉ mở dự án cho chủ sở hữu của nó. Hãy chạy lệnh Clark hiện ra; [Làm việc trên thư mục dự án của bạn khi chạy Docker](#làm-việc-trên-thư-mục-dự-án-của-bạn-khi-chạy-docker) giải thích thêm. |
| Caddy không cấp được chứng chỉ | DNS chưa trỏ đúng hoặc cổng 80/443 bị chặn; xem `docker compose logs caddy`. |
| Windows chặn chạy script | `powershell -ExecutionPolicy Bypass -File tools\install.ps1`. |
