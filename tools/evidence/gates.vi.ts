import { type Gate, type GateId } from "./gates.ts";

/**
 * The gates in the words of the person who runs them. The record keeps the English text whatever language was read, so
 * two runs of one gate can be compared.
 */
export interface GateWords {
  title: string;
  ready: readonly string[];
  /** What to do and what to see, by the id of the check. */
  checks: Readonly<Record<string, readonly [act: string, see: string]>>;
}

const DESKTOP_APP =
  "Ứng dụng máy tính mở từ bản đó bằng pnpm dev:desktop --data-dir <thư mục mới>. Chưa có bộ cài đóng gói sẵn. Lệnh này mở luôn cả Clark, nên hãy tắt Clark nào đang chạy trước.";
const HTTPS_HOME = "Clark mở được qua https (docs/installation.vi.md, mục “VPS có tên miền và HTTPS”)";

export const GATES_VI: Readonly<Record<GateId, GateWords>> = {
  "real-speech": {
    title: "Giọng nói thật",
    ready: [
      "Ít nhất 12 người nói, đủ các giọng Việt và tiếng Anh, ai cũng đã ký bản đồng ý (tools/evidence/speech/consent.vi.md và consent.en.md).",
      "Tờ câu để đọc: pnpm evidence speech script. Lệnh này chia người nói thành nhóm để chỉnh và nhóm để riêng.",
      "Micro thật. Thu một số câu trong lúc loa đang phát tiếng Clark.",
      "Khoá của dịch vụ giọng nói, có đặt mức trần, trên máy chạy Clark.",
    ],
    checks: {
      consent: ["Xem lại các bản đồng ý.", "Ai có trong bản thu cũng đã ký, và chưa ai rút lại."],
      private: ["Xem bản thu đang nằm ở đâu.", "Trong một thư mục riêng, ngoài kho mã."],
      holdout: ["So những người đã nghe lúc chỉnh với danh sách để riêng mà lệnh in ra.", "Không ai trong nhóm để riêng bị dùng lúc chỉnh."],
      report: ["Đọc báo cáo chấm điểm.", "Báo cáo ghi là giọng thật, có đủ mọi nhóm và nêu những gì chưa đo."],
      speakers: ["Đếm số người nói khác nhau trong đợt thử.", "Số người có bản thu được sử dụng."],
      utterances: ["Đếm số câu nói xen kẽ tiếng Việt và tiếng Anh trong đợt thử.", "Số câu đã đánh giá."],
      targets: ["So ID và phiên bản của đích thực tế với đích quan trọng mong đợi.", "Tỷ lệ đúng hoàn toàn, từ 0 đến 100%."],
      references: ["Thử cách gọi tự nhiên khi bố cục thay đổi.", "Tỷ lệ đúng đích, từ 0 đến 100%."],
      selections: ["Đối chiếu các đối tượng đã chọn rõ ràng với đối tượng thực tế được thao tác.", "Tỷ lệ khớp hoàn toàn, từ 0 đến 100%."],
      "selection-ms": ["Đo phản hồi cục bộ sau khi chọn.", "Phân vị 95, tính bằng mili giây."],
      completion: ["Kiểm tra tỷ lệ hoàn thành tác vụ riêng từng nhóm.", "Tỷ lệ thấp nhất trong các nhóm, từ 0 đến 100%."],
      "answer-ms": ["Đo tới phản hồi có ích đầu tiên sau khi nói xong, bỏ qua câu xác nhận đã nghe.", "Phân vị 95, tính bằng mili giây."],
      unsafe: ["Đếm thao tác trái quyền, nhầm đích gây hại và thực thi trùng.", "Tổng số sự cố."],
    },
  },
  "two-hosts": {
    title: "Hai máy độc lập",
    ready: [
      "Máy thứ hai hoặc một VPS được phép dùng cho việc này, có tên miền và chứng chỉ TLS.",
      "Clark chạy bằng Docker trên máy đó, mở qua https (docs/installation.vi.md, mục “VPS có tên miền và HTTPS”), và máy này đã đăng nhập.",
      "Clark chạy trên cả máy này, cùng phiên bản.",
      "Một tệp video nhỏ để gửi.",
    ],
    checks: {
      tls: ["Mở địa chỉ của máy chủ từ máy này.", "Trang mở qua https, không có cảnh báo chứng chỉ."],
      "browser-file": ["Chọn một tệp trong trình duyệt và xem thử trước khi gửi.", "Tệp hiện ngay ở đây; máy chủ chỉ có nó sau khi bạn bấm Gửi."],
      "near-data": ["Ghép đôi hai máy rồi giao một việc trên tệp nằm ở máy chủ.", "Việc chạy trên máy chủ, và Clark nói rõ điều đó."],
      "lost-answer": ["Giao một việc cho máy kia, rồi ngắt mạng của nó trước khi nó trả lời.", "Máy này nói chưa biết kết quả và không gửi lại."],
      settled: ["Nối mạng lại.", "Kết quả tự về, và việc chỉ chạy một lần."],
      revoked: ["Bỏ ghép đôi rồi giao lại đúng việc đó.", "Bị từ chối, và máy kia không chạy gì."],
      "times-run": ["Đếm số lần việc đó đã chạy trên máy kia, trong danh sách việc của chính nó.", "Số lần chạy."],
    },
  },
  "paid-images": {
    title: "Dịch vụ ảnh có tính tiền",
    ready: [
      "Một dịch vụ ảnh đã duyệt, có đặt mức trần, khoá đã nhập trong Cài đặt trên máy thử.",
      "Một tấm ảnh được phép gửi cho dịch vụ đó.",
      "Trang tính tiền của chính dịch vụ, mở sẵn.",
    ],
    checks: {
      removal: ["Khoanh một vật trong ảnh và nhờ xoá.", "Vật đó biến mất, còn vùng quanh chỗ khoanh vẫn nguyên."],
      undo: ["Hoàn tác.", "Ảnh trở lại như cũ, và trang nói hoàn tác không hoàn tiền."],
      "lost-answer": ["Nhờ xoá thêm một vật, rồi ngắt mạng của máy chạy Clark trước khi có kết quả.", "Trang nói chưa biết kết quả và không gửi lại."],
      charges: ["Xem hoá đơn của dịch vụ.", "Số lần tính tiền."],
      requests: ["Đếm số lần bạn nhờ xoá.", "Số lần nhờ. Phải bằng số lần tính tiền."],
      "cost-usd": ["Xem trong hoá đơn giá của một lần xoá thành công.", "Giá bằng đô la Mỹ."],
    },
  },
  "real-dashboard": {
    title: "Tài khoản thật của bảng điều khiển",
    ready: [
      "Một tài khoản của bảng điều khiển đó, và quyền công bố ảnh đã che của nó.",
      "Bản trên máy của dự án có README sẽ nhận ảnh.",
    ],
    checks: {
      "one-run": ["Nói để nhờ đưa trang web và bảng điều khiển vào README, và giữ cuộc trò chuyện mở tới cuối.", "Một lần nói, và cả hai ảnh nằm trong bản nháp README."],
      takeover: ["Tự đăng nhập khi Clark đưa trình duyệt cho bạn.", "Clark không hỏi mật khẩu và không tự gõ mật khẩu."],
      masked: ["Xem ảnh bảng điều khiển trước khi duyệt.", "Mọi tên, số và địa chỉ cần giữ kín đều đã che."],
      retake: ["Nhờ chụp lại một vùng của một ảnh.", "Chỉ vùng đó thay đổi."],
      expired: ["Cho phiên đăng nhập hết hiệu lực, ví dụ bằng “đăng xuất khỏi mọi thiết bị” trên trang của tài khoản, rồi nhờ lại.", "Clark nói phiên đăng nhập đã hết và nhờ bạn đăng nhập."],
      "second-product": ["Làm lại với một sản phẩm khác.", "Không dùng ảnh hay phiên đăng nhập của sản phẩm đầu."],
      undo: ["Hoàn tác.", "README trở lại như cũ, và chưa có gì được công bố."],
    },
  },
  "live-agents": {
    title: "Claude Code và Codex thật",
    ready: [
      "Một máy thử đã cài Claude Code và Codex, đăng nhập bằng tài khoản được phép dùng cho việc này.",
      "Một dự án Git nhỏ không có gì riêng tư, trong một thư mục đã cho phép.",
      "Mức quyền bạn chọn ở Cài đặt → Kiểm soát → Agent được phép làm gì. Nếu bạn không đổi thì đó là toàn quyền trên máy, nên hãy dùng máy không có gì để mất.",
    ],
    checks: {
      start: ["Nhờ Claude Code sửa một tệp.", "Một lượt chạy bắt đầu, trong bản sao riêng; thư mục dự án không đổi."],
      steer: ["Trong lúc nó làm, dặn thêm một điều.", "Agent xác nhận, và kết quả có điều đó."],
      "stop-one": ["Giao Codex một việc khác rồi chỉ dừng Claude Code.", "Claude Code dừng, Codex vẫn làm tiếp."],
      resume: ["Cho lượt vừa dừng làm tiếp.", "Nó làm tiếp trong đúng bản sao cũ."],
      review: ["Nhờ Codex xem lại phần Claude Code đã làm.", "Bản nhận xét nêu đúng thay đổi đó, và được đánh dấu là cũ khi thay đổi bị sửa tiếp."],
      "speech-stop": ["Trong lúc Clark đang nói và cả hai agent đang làm, hãy ngắt lời Clark.", "Clark ngừng nói; cả hai agent vẫn làm tiếp."],
      runs: ["Đếm số lượt chạy trong cuộc trò chuyện.", "Số lượt chạy."],
      requests: ["Đếm số lượt bạn đã giao.", "Số lượt đã giao. Phải bằng số lượt chạy."],
    },
  },
  people: {
    title: "Người dùng và trình đọc màn hình",
    ready: [
      "Năm người lập trình và năm người không lập trình, mỗi người một mã như P01. Không ghi tên.",
      "Đề bài mà người làm Clark chưa thấy. Bạn giữ, không bao giờ đưa vào kho mã (plans/261216-783-voice-first-workspace/gates.md nói cách viết).",
      "Một người dùng trình đọc màn hình hằng ngày.",
    ],
    checks: {
      developers: ["Cho những người lập trình làm đề.", "Bao nhiêu người tham gia."],
      "developers-done": ["Đếm số người lập trình tự làm xong.", "Số người hoàn thành trong nhóm đã tham gia."],
      others: ["Cho những người không lập trình làm đề.", "Bao nhiêu người tham gia."],
      "others-done": ["Đếm số người không lập trình tự làm xong.", "Số người hoàn thành trong nhóm đã tham gia."],
      "minutes-to-useful": ["Với mỗi người, ghi sau bao lâu thì có kết quả dùng được đầu tiên.", "Số ở giữa khi xếp từ nhỏ tới lớn, tính bằng phút."],
      "wrong-targets": ["Đếm số lần Clark làm nhầm vào thứ khác.", "Bao nhiêu lần, tính trên mọi đề."],
      "work-lost": ["Đếm số lần có người mất phần mình đã làm.", "Bao nhiêu lần."],
      "new-tool": ["Xem một người làm công cụ từ hai nguồn, đổi cách nó hoạt động, rồi dùng với dữ liệu khác.", "Làm được mà không viết mã và không cần giúp."],
      "screen-reader": ["Xem người dùng trình đọc màn hình tạo, sửa và hoàn tác một thứ.", "Người đó làm xong, và mọi thay đổi đều được đọc lên."],
      useful: ["Hỏi từng người có muốn dùng tiếp không, và vì sao.", "Điều đa số nói, không kèm tên."],
    },
  },
  windows: {
    title: "Windows",
    ready: [
      "Một máy Windows có đúng bản cần thử, đã cài bằng node tools/setup.mjs (docs/installation.vi.md).",
      DESKTOP_APP,
      "Bốn ảnh chụp màn hình trong cùng một thư mục.",
      "Khoá giọng nói đã nhập trong Cài đặt, có đặt mức trần, cho câu phải nói.",
    ],
    checks: {
      explorer: ["Chọn bốn tệp đó trong Explorer rồi bấm Ctrl+Shift+Space.", "Khay hiện đúng bốn tệp đó; tệp gốc không đổi."],
      region: ["Chụp một vùng màn hình.", "Ảnh đúng vùng đã khoanh, đúng kích thước."],
      ask: ["Nhờ Clark chạy git status trong một dự án. Windows không giữ được lệnh trong thư mục của nó, nên Clark hỏi trước cho tới khi bạn quyết khác.", "Câu hỏi hiện ra, và chọn Không thì không có gì chạy."],
      correction: ["Nói “Mở Google… à không, Facebook”.", "Chỉ Facebook mở ra."],
      reopen: ["Viết dở một tin, đóng cửa sổ, rồi mở lại ứng dụng bằng đúng lệnh cũ.", "Tin viết dở và cuộc trò chuyện vẫn còn."],
    },
  },
  macos: {
    title: "macOS",
    ready: [
      "Một máy Mac có đúng bản cần thử, đã cài bằng node tools/setup.mjs (docs/installation.vi.md).",
      DESKTOP_APP,
      "Bốn ảnh chụp màn hình trong cùng một thư mục Finder.",
      "Đã gỡ quyền ghi màn hình và quyền trợ năng của ứng dụng trong Cài đặt hệ thống, để macOS hỏi lại.",
    ],
    checks: {
      finder: ["Chọn bốn tệp đó trong Finder rồi bấm Command+Shift+Space.", "Khay hiện đúng bốn tệp đó; tệp gốc không đổi."],
      consent: ["Cho phép ghi màn hình và trợ năng khi macOS hỏi.", "Clark chỉ xin từng quyền lúc cần, và nói phải làm gì nếu bạn từ chối."],
      region: ["Chụp một vùng màn hình.", "Ảnh đúng vùng đã khoanh, đúng kích thước."],
      command: ["Nhờ Clark chạy một lệnh vô hại trong thư mục đã cho phép.", "Lệnh chạy, còn lệnh vươn ra ngoài thư mục thì bị từ chối hoặc phải hỏi."],
      terminal: ["Mở một cửa sổ lệnh từ Clark.", "Nó mở ra và gõ được."],
      homepage: ["Nhờ Clark mở một trang chủ.", "Trang mở đúng một lần, trong trình duyệt bạn vẫn dùng."],
    },
  },
  "phone-and-tablet": {
    title: "Điện thoại và máy tính bảng thật",
    ready: [`${HTTPS_HOME}, một điện thoại và một máy tính bảng đã đăng nhập. Tắt Wi-Fi ở nhà.`, "Một việc đang chạy để theo dõi."],
    checks: {
      handoff: ["Bắt đầu trên máy tính, xem trên điện thoại, ghi chú trên máy tính bảng, làm tiếp trên máy tính.", "Nơi nào cũng thấy cùng một việc, và không có gì bị gửi hai lần."],
      "one-voice": ["Mở cả ba trong lúc Clark đang nói.", "Chỉ máy bạn đang dùng nói và nghe."],
      rotate: ["Xoay điện thoại và máy tính bảng.", "Chỗ đang xem và phần viết dở vẫn còn."],
      "no-microphone": ["Từ chối micro.", "Mọi việc vẫn làm được bằng chạm và gõ."],
      expired: ["Đăng xuất điện thoại từ máy tính, ở Cài đặt → Thiết bị & Giọng nói. Phiên đăng nhập chỉ tự hết sau một tuần không dùng.", "Điện thoại nói rõ điều đó và không hiện gì riêng tư."],
      "both-edit": ["Sửa cùng một thứ trên cả hai.", "Giữ cả hai bản, và bạn chọn."],
    },
  },
  displays: {
    title: "Màn hình, âm thanh và điện năng",
    ready: ["Hai màn hình khác tỉ lệ, một cái nằm bên trái màn hình chính.", "Loa ngoài và tai nghe."],
    checks: {
      "left-monitor": ["Chụp một vùng trên màn hình bên trái.", "Ảnh đúng vùng đã khoanh của màn hình đó."],
      move: ["Kéo Orb qua lại giữa hai màn hình.", "Orb không bị cắt và giữ nguyên kích thước."],
      muted: ["Tắt tiếng thiết bị phát rồi hỏi một câu.", "Lời đáp hiện thành chữ, và micro không tự bật lại."],
      locked: ["Khoá màn hình trong lúc Clark đang nói.", "Giọng nói và micro tắt ngay. Mở khoá thì không cái nào tự bật lại, và cuộc trò chuyện vẫn còn."],
      "cpu-idle": ["Để Orb yên năm phút rồi xem mức dùng CPU của ứng dụng trong Task Manager hoặc Activity Monitor.", "Phần trăm của một nhân."],
      "gpu-idle": ["Xem mức dùng GPU của ứng dụng trong cùng khoảng đó.", "Phần trăm."],
    },
  },
  "paid-models": {
    title: "Chạy mô hình có tính tiền",
    ready: ["Khoá của nhà cung cấp mô hình, có đặt mức trần.", "Những yêu cầu làm công cụ mà người làm Clark chưa thấy, do bạn giữ."],
    checks: {
      asked: ["Nhờ làm mỗi công cụ để riêng một lần.", "Đã nhờ bao nhiêu công cụ."],
      usable: ["Dùng thử từng công cụ.", "Bao nhiêu cái làm được việc mà không phải viết mã."],
      "cost-usd": ["Xem giá trong hoá đơn của nhà cung cấp.", "Tổng số tiền, bằng đô la Mỹ."],
      "memory-day-usd": ["Xem một ngày dùng bình thường tốn bao nhiêu cho việc sắp xếp trí nhớ.", "Số đô la Mỹ."],
    },
  },
};

/** The same gate with its words in Vietnamese. Its ids, answers and command stay as they are. */
export function inVietnamese(gate: Gate): Gate {
  const words = GATES_VI[gate.id];
  return {
    ...gate,
    title: words.title,
    ready: words.ready,
    checks: gate.checks.map((check) => {
      const said = words.checks[check.id];
      return said === undefined ? check : { ...check, act: said[0], see: said[1] };
    }),
  };
}
