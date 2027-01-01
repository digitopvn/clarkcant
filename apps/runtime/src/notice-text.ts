import type { AppIntentLocale, PeerSkipLost, RiskLane } from "@clarkcant/contracts";

import type { PollFailure } from "./package-signal-polling.ts";
import type { PeerNoticeRefusalCode } from "./peer-notices.ts";

function pollReasonVi(failure: PollFailure): string {
  switch (failure.kind) {
    case "status": return `máy chủ trả mã ${String(failure.status)}`;
    case "private-address": return "địa chỉ trỏ vào máy này hoặc mạng nội bộ";
    case "too-large": return "câu trả lời quá lớn";
    case "not-json": return "câu trả lời không phải JSON";
    case "no-list": return "câu trả lời không có danh sách sự kiện";
    case "bad-key": return "khóa đã lưu có ký tự không gửi được";
    case "network": return "không kết nối được";
    case "internal": return "lỗi trên máy này";
  }
}

function pollReasonEn(failure: PollFailure): string {
  switch (failure.kind) {
    case "status": return `the server answered ${String(failure.status)}`;
    case "private-address": return "the address points at this machine or a private network";
    case "too-large": return "the answer is too large";
    case "not-json": return "the answer is not JSON";
    case "no-list": return "the answer holds no list of events";
    case "bad-key": return "the saved key holds characters that cannot be sent";
    case "network": return "no connection";
    case "internal": return "a fault on this machine";
  }
}

/**
 * The words of the inbox notices this node writes for its owner, in the owner's interface language.
 *
 * The same rule as `host-text.ts`, kept apart because an inbox notice is a stored title and body rather than a line
 * in a conversation: it is worded when it is recorded, from the owner's `experience.language` read then, and
 * Vietnamese is the default for a caller that names no language. A notice another node sends is that node's words and
 * is never worded here, and neither is anything this node sends to a peer: that peer's owner's language is not known.
 */

/** How delivery to a paired node is failing (`peer-outage.ts`). */
export type PeerOutageSituation = "unreachable" | "refused" | "erroring" | "given-up";

export interface NoticeText {
  /** The title a notice is stored with when the one it was given is empty once cleaned. */
  untitled: string;
  /** The title of the notice a dispatched task leaves when it settles. */
  workerOutcome: Record<"succeeded" | "failed" | "cancelled" | "uncertain", string>;
  packageUpdate: {
    title: (packageId: string) => string;
    /** A risk lane's wording; a native Pi extension is never worded like an isolated widget. */
    lane: Record<RiskLane, string>;
    /** `from` names the directory source the update is listed by, when known. */
    body: (current: string, next: string, source: string, lane: string, from?: string) => string;
  };
  /** A notice that parts an install left out can be turned on now. `parts` are their kinds as the package names them. */
  packageParts: {
    title: (packageId: string) => string;
    body: (version: string, parts: string, lane: string) => string;
  };
  peerOutage: {
    title: Record<PeerOutageSituation, string>;
    /** `time` is already worded by `readableTime`; `atLeast` when this node was not watching before it. */
    since: (time: string, atLeast: boolean) => string;
    /** A moment as a person reads it: hour and minute, the day, and the zone. */
    readableTime: (time: string, day: string, zone: string) => string;
    /** The `Intl` locale the hour and the day are formatted in. */
    dateLocale: string;
    body: (situation: PeerOutageSituation, name: string, since: string, status: number | undefined) => string;
  };
  peerTurnedDown: {
    title: string;
    /** The notice that did not arrive: its title, or nothing when it cannot be read back. */
    what: (title: string | undefined) => string;
    /** Why, and what to do next, by the code the peer gave. `perMinute` is how many notices a peer takes a minute. */
    reasons: Record<PeerNoticeRefusalCode, { why: (perMinute: number) => string; next: string }>;
    /** A reason this node does not know, quoted as the peer's own words. */
    otherWhy: (reason: string) => string;
    otherNext: string;
    body: (name: string, what: string, why: string, next: string) => string;
  };
  unknownEffect: {
    title: string;
    forTask: (goal: string) => string;
    stopped: string;
    browserNoAnswer: string;
    noAnswer: string;
    others: (count: number) => string;
    uncertain: string;
    nextBrowser: string;
    nextCommand: string;
    /** What starts the body of a browser press, which is worded as a phrase rather than quoted. */
    actionPrefix: string;
    /** The same for a photo sent to an image service, which is answered beside the photo rather than in the inbox. */
    photoTitle: string;
    photo: (filename: string) => string;
  };
  /** What expired with nobody answering (`expiry-notices.ts`). The body is the request's own description or prompt. */
  expired: { install: string; approval: string; question: string; credential: string };
  /** A package job's result (`bootstrap/work-bootstrap.ts`); the body is the job's own note. */
  packageJob: Record<"completed" | "cancelled" | "other", string>;
  /**
   * How a package job ended (`job-host.ts`): the note in its conversation, which is also its notice's body, so the two
   * read in one language. `names` are the results already quoted; `more` is how many were left unnamed.
   */
  packageJobEnded: {
    /** `what` is what the package calls the work, quoted, or `unnamed` when this node no longer knows. */
    unnamed: string;
    completed: (what: string) => string;
    produced: (what: string, names: string, more: number, count: number) => string;
    notSent: (what: string) => string;
    stopped: (what: string) => string;
    failed: (what: string) => string;
    interrupted: (what: string) => string;
  };
  /** A watched GitHub repository this node cannot read (`github-polling.ts`). */
  githubPolling: {
    title: (repository: string) => string;
    keepsFailing: (repository: string, failures: number) => string;
    tokenRefused: (secretName: string, repository: string, status: number) => string;
    refused: (repository: string, status: number) => string;
  };
  /** A package's polled signal source that keeps failing. */
  signalPolling: {
    title: (source: string) => string;
    keepsFailing: (source: string, failures: number, failure: PollFailure) => string;
  };
  /** What a start found out about the node's data folder (`data-folder-notices.ts`). No `command` is one too long to show. */
  dataFolder: {
    restoreFinished: { title: string; body: (before: string | undefined) => string };
    backedUp: { title: string; body: (command: string | undefined) => string };
    openToOthers: { title: string; body: (command: string) => string };
  };
  /** The owner of a paired machine ended the pairing there (`pairing-farewell.ts`). */
  pairingEnded: { title: string; body: (name: string) => string };
  /** Messages between paired nodes that were given up on, and a pairing stuck on one (`peer-skip.ts`). */
  peerSkip: {
    /** Each kind of message, in words the owner reads. */
    kindWords: Record<PeerSkipLost["kind"], string>;
    /** The task a lost message was about, after its kind: by its own words, quoted. */
    forTask: (work: string) => string;
    howMany: (count: number) => string;
    andMore: (rest: number) => string;
    settledOut: string;
    resultUncertainThere: string;
    settledIn: string;
    notResent: string;
    nothingToSettle: string;
    /** What starts an `out` notice; the list of what was given up on follows it. */
    guidanceOut: (name: string, count: number, consequences: string) => string;
    /** What starts an `in` notice; the list of what was lost follows it. */
    guidanceIn: (name: string, count: number, consequences: string) => string;
    titleOut: (count: number) => string;
    titleIn: (count: number) => string;
    stuckTitle: string;
    stuckBody: (name: string) => string;
  };
}

/** A phrase as the start of an English sentence; a quoted name is left as it is. */
const opening = (what: string): string => what.charAt(0).toUpperCase() + what.slice(1);

const VI: NoticeText = {
  untitled: "(không có tiêu đề)",
  workerOutcome: {
    succeeded: "Việc chạy nền đã xong",
    failed: "Việc chạy nền không xong",
    cancelled: "Việc chạy nền đã được hủy",
    uncertain: "Việc chạy nền chưa rõ kết quả",
  },
  packageUpdate: {
    title: (packageId) => `Có bản cập nhật: ${packageId}`,
    lane: {
      declarative: "chỉ dữ liệu",
      "isolated-ui": "widget cách ly",
      service: "dịch vụ chạy riêng",
      "trusted-native": "tiện ích gốc của Pi — chạy ngay trong Clark",
    },
    body: (current, next, source, lane, from) =>
      `${current} → ${next} · ${from === undefined ? `nguồn ${source}` : `từ ${from} (${source})`} · ${lane}`,
  },
  packageParts: {
    title: (packageId) => `Có phần mới để bật: ${packageId}`,
    body: (version, parts, lane) =>
      `Bản ${version} đang cài có phần Clark trước đây chưa đọc được: ${parts} (${lane}). Chưa có gì thay đổi cho đến khi bạn bật.`,
  },
  peerOutage: {
    title: {
      unreachable: "Không gửi được tới thiết bị khác",
      refused: "Thiết bị khác từ chối nhận",
      erroring: "Thiết bị khác báo lỗi khi nhận",
      "given-up": "Đã ngừng gửi tới thiết bị khác",
    },
    since: (time, atLeast) => `${atLeast ? "ít nhất từ lúc" : "từ lúc"} ${time}`,
    readableTime: (time, day, zone) => `${time} ngày ${day} (${zone})`,
    dateLocale: "vi-VN",
    body: (situation, name, since, status) => {
      const code = status === undefined ? "" : ` (mã ${String(status)})`;
      switch (situation) {
        case "unreachable":
          return (
            `Không gửi được tới thiết bị ${name} ${since}: thiết bị đó không trả lời. ` +
            "Những gì cần gửi vẫn nằm trong hàng đợi trên máy này và còn được thử lại tự động một thời gian; thông báo này tự đóng khi gửi được. " +
            "Nếu thiết bị đó đã tắt hẳn hoặc đổi địa chỉ, hãy bật nó lên hoặc ghép cặp lại."
          );
        case "refused":
          return (
            `Thiết bị ${name} vẫn trả lời nhưng từ chối những gì máy này gửi ${since}${code}. ` +
            "Máy này còn thử lại một thời gian rồi sẽ dừng; thông báo này tự đóng nếu thiết bị đó nhận. " +
            "Hãy kiểm tra việc ghép cặp trên thiết bị đó, hoặc cập nhật ClarkCant trên cả hai máy."
          );
        case "erroring":
          return (
            `Thiết bị ${name} vẫn trả lời nhưng báo lỗi khi nhận những gì máy này gửi ${since}${code}: nó đang chạy, nhưng ClarkCant trên đó chưa xử lý được. ` +
            "Những gì cần gửi vẫn nằm trong hàng đợi trên máy này và còn được thử lại tự động một thời gian; thông báo này tự đóng khi gửi được. " +
            "Nếu lỗi kéo dài, hãy mở ClarkCant trên thiết bị đó để xem lỗi, rồi khởi động lại hoặc cập nhật nó."
          );
        case "given-up":
          return (
            `Máy này đã ngừng gửi tới thiết bị ${name}: những gì cần gửi ${since} không gửi được sau nhiều lần thử và đã bị bỏ, sẽ không được gửi lại. ` +
            "Việc đã giao cho thiết bị đó được chốt trong hội thoại của từng việc (thất bại hoặc chưa rõ). " +
            "Khi thiết bị đó hoạt động lại, hãy gửi lại những gì còn cần; thông báo này tự đóng khi thiết bị đó nhận được tin mới từ máy này."
          );
      }
    },
  },
  peerTurnedDown: {
    title: "Thiết bị khác không nhận thông báo",
    what: (title) => (title === undefined ? "một thông báo" : `thông báo “${title}”`),
    reasons: {
      PEER_NOT_ALLOWED: {
        why: () => "chủ của thiết bị đó chưa cho phép làm việc với Clark này",
        next: "Nếu muốn thiết bị đó nhận thông báo từ máy này, hãy bảo Clark trên thiết bị đó cho phép máy này chạy việc ở đó, trong những thư mục nào rồi gửi lại.",
      },
      RATE_LIMITED: {
        why: (perMinute) => `máy này đã gửi tới đó quá ${String(perMinute)} thông báo trong một phút`,
        next: "Hãy đợi một phút rồi gửi lại những gì còn cần.",
      },
      NOTICE_UNREADABLE: {
        why: () => "thiết bị đó không đọc được thông báo này",
        next: "Hãy cập nhật ClarkCant trên cả hai máy rồi gửi lại.",
      },
      NOTICES_OFF: {
        why: () => "ClarkCant trên thiết bị đó không ghi thông báo từ thiết bị khác",
        next: "Hãy cập nhật ClarkCant trên thiết bị đó nếu muốn nó nhận thông báo.",
      },
    },
    otherWhy: (reason) => `thiết bị đó trả lời: “${reason}”`,
    otherNext: "Nếu cần, hãy hỏi chủ của thiết bị đó về lý do trên rồi gửi lại.",
    body: (name, what, why, next) =>
      `Thiết bị ${name} đã nhận nhưng không ghi ${what} mà máy này gửi: ${why}. Không có gì được ghi ở đó, và máy này sẽ không gửi lại. ${next}`,
  },
  unknownEffect: {
    title: "Chưa rõ một thao tác đã có hiệu lực hay chưa",
    forTask: (goal) => ` cho việc “${goal}”`,
    stopped: "đã bị dừng theo yêu cầu trong lúc đang chạy",
    browserNoAnswer: "đã được gửi đi nhưng trang không trả lời",
    noAnswer: "đã được gửi đi nhưng không báo lại kết quả",
    others: (count) => ` (và ${String(count)} thao tác khác cũng vậy)`,
    uncertain: "nên chưa rõ nó đã có hiệu lực hay chưa",
    nextBrowser:
      "Việc được giữ ở trạng thái chưa rõ kết quả và trình duyệt không gửi thêm gì, vì gửi lại có thể làm nó hai lần. " +
      "Hãy kiểm tra trên trang đó (ví dụ email xác nhận) rồi ghi nhận kết quả, trước khi làm lại.",
    nextCommand:
      "Việc được giữ ở trạng thái chưa rõ kết quả; mọi lệnh ra bên ngoài mà nó nhận ra đều bị từ chối, vì chạy lại có thể làm nó hai lần. " +
      "Hãy kiểm tra ở nơi nhận (ví dụ máy chủ Git) rồi ghi nhận kết quả, trước khi chạy lại.",
    actionPrefix: "Thao tác ",
    photoTitle: "Chưa rõ kết quả một lần sửa ảnh",
    photo: (filename) =>
      `“${filename}” đã được gửi tới dịch vụ ảnh nhưng không có trả lời, nên chưa rõ ảnh đã được sửa hay đã bị tính phí chưa. ` +
      "Ảnh gốc còn nguyên và Clark không tự gửi lại. Mở cuộc trò chuyện để xem lại, gửi lại hoặc bỏ yêu cầu.",
  },
  expired: {
    install: "Yêu cầu cài đặt đã hết hạn, chưa có gì được cài",
    approval: "Yêu cầu duyệt đã hết hạn, không có gì được chạy",
    question: "Câu hỏi đã hết hạn, không có ai trả lời",
    credential: "Yêu cầu nhập khoá đã hết hạn, chưa có gì được lưu",
  },
  packageJob: {
    completed: "Việc của một gói đã xong",
    cancelled: "Việc của một gói đã bị dừng",
    other: "Việc của một gói không xong",
  },
  packageJobEnded: {
    unnamed: "được giao",
    completed: (what) => `Việc ${what} của gói đã xong. Widget của nó hiện kết quả.`,
    produced: (what, names, more, count) =>
      `Việc ${what} của gói đã xong và tạo ra ${names}${more > 0 ? ` và ${String(more)} tệp khác` : ""}. ` +
      `Mở widget của nó để dùng ${count === 1 ? "tệp này" : "các tệp này"}.`,
    notSent: (what) =>
      `Việc ${what} của gói đã kết thúc trước khi yêu cầu được gửi. Chưa có gì chạy; có thể bắt đầu lại từ widget của nó.`,
    stopped: (what) =>
      `Việc ${what} của gói đã bị dừng. Gói có thể đã làm xong một phần trước khi nhận lệnh dừng; ` +
      "hãy kiểm tra kết quả trước khi chạy lại.",
    failed: (what) =>
      `Việc ${what} của gói không thành công. Gói có thể đã làm một phần việc; hãy kiểm tra kết quả trước khi chạy lại.`,
    interrupted: (what) =>
      `Việc ${what} của gói bị gián đoạn khi Clark khởi động lại. Gói có thể đã làm xong một phần; ` +
      "hãy xem lại trước khi thử lại.",
  },
  signalPolling: {
    title: (source) => `Chưa hỏi được nguồn ${source}`,
    keepsFailing: (source, failures, failure) =>
      `Chưa đọc được sự kiện từ ${source} sau ${String(failures)} lần thử (${pollReasonVi(failure)}). Clark vẫn thử lại, thưa dần. Nếu nguồn cần khóa, hãy nói với Clark để lưu lại khóa.`,
  },
  githubPolling: {
    title: (repository) => `Chưa theo dõi được ${repository}`,
    keepsFailing: (repository, failures) =>
      `Chưa đọc được sự kiện GitHub của ${repository} sau ${String(failures)} lần thử. Clark vẫn thử lại, thưa dần, và các việc tự động về kho mã này chờ đến khi đọc được.`,
    tokenRefused: (secretName, repository, status) =>
      `GitHub từ chối khóa “${secretName}” khi Clark đọc sự kiện của ${repository} (${String(status)}): khóa có thể đã hết hạn hoặc không có quyền đọc kho mã này. Hãy nói với Clark để lưu lại khóa; Clark thử lại ngay khi có khóa mới.`,
    refused: (repository, status) =>
      `GitHub không cho Clark đọc sự kiện của ${repository} (${String(status)}). Nếu đây là kho mã riêng tư, hãy nói với Clark để lưu khóa GitHub cho việc theo dõi kho mã này; Clark thử lại ngay khi có khóa.`,
  },
  dataFolder: {
    restoreFinished: {
      title: "Đã khôi phục nốt bản sao lưu bị ngắt",
      body: (before) =>
        "Lần khôi phục trước bị ngắt giữa chừng và Clark đã làm nốt khi khởi động." +
        (before === undefined ? " Dữ liệu có trước đó vẫn được giữ trong thư mục sao lưu." : ` Dữ liệu có trước đó được giữ ở ${before}`),
    },
    backedUp: {
      title: "Đã sao lưu dữ liệu trước khi cập nhật",
      body: (command) =>
        "Phiên bản Clark trước đó không mở được dữ liệu này nữa. Để quay lại phiên bản đó, tắt Clark, " +
        (command === undefined ? "chạy lệnh ở Cài đặt → Trải nghiệm → Sao lưu" : "chạy lệnh ở cuối tin này") +
        ", rồi mở phiên bản đó. Những gì bạn làm từ lúc cập nhật không có trong bản sao lưu." +
        (command === undefined ? "" : ` ${command}`),
    },
    openToOthers: {
      title: "Tài khoản khác trên máy này mở được dữ liệu của Clark",
      body: (command) => `Các tệp bạn gửi Clark nằm trong thư mục dữ liệu của Clark, và tài khoản khác vào được thư mục đó. Để chỉ mình bạn vào được, chạy lệnh: ${command}`,
    },
  },
  pairingEnded: {
    title: "Một máy đã ngừng ghép với máy này",
    body: (name) =>
      `Có người đã ngừng ghép ở ${name}. Hai máy không giao việc cho nhau nữa: việc ${name} nhờ máy này đang được dừng, ` +
      `và những gì bạn cho phép ${name} cũng hết hiệu lực. Muốn dùng tiếp, hãy ghép hai máy lần nữa trong Cài đặt.`,
  },
  peerSkip: {
    kindWords: {
      handshake: "lời chào kết nối",
      "invite.claim": "yêu cầu nhận lời mời ghép cặp",
      "pair.confirm": "quyền làm việc được cấp",
      revoke: "yêu cầu rút quyền làm việc",
      delegate: "việc được giao",
      accepted: "xác nhận đã nhận việc",
      status: "cập nhật trạng thái của việc",
      "input.request": "câu hỏi cần trả lời",
      "input.response": "câu trả lời",
      "approval.request": "yêu cầu duyệt",
      "approval.response": "quyết định duyệt",
      "cancel.request": "yêu cầu dừng việc",
      result: "kết quả của việc được giao",
      "artifact.offer": "tệp được gửi",
      "artifact.accept": "trả lời về tệp được gửi",
      heartbeat: "lượt kiểm tra kết nối",
      signal: "tin báo sự kiện",
      notice: "thông báo",
    },
    forTask: (work) => ` (việc ${work})`,
    howMany: (count) => (count === 1 ? "một tin" : `${String(count)} tin`),
    andMore: (rest) => `và ${String(rest)} tin khác`,
    settledOut: "Việc giao đi hoặc lệnh dừng bị mất đã được chốt trong hội thoại của việc đó.",
    resultUncertainThere: "Thiết bị đó chốt việc có kết quả bị mất là chưa rõ.",
    settledIn: "Việc có kết quả bị mất được chốt là chưa rõ trong hội thoại của việc đó.",
    notResent: "Câu hỏi, câu trả lời hay việc duyệt bị mất sẽ không gửi lại; bên chờ sẽ chờ tới khi hết hạn.",
    nothingToSettle: "Không việc nào phải chốt lại vì các tin này.",
    guidanceOut: (name, count, consequences) =>
      `Máy này đã bỏ ${count === 1 ? "một tin" : `${String(count)} tin`} gửi tới thiết bị ${name} vì gửi mãi không được. ` +
      "Đã báo cho thiết bị đó; những tin gửi sau vẫn được giữ và gửi tiếp theo thứ tự. " +
      `${consequences} Nếu vẫn cần, hãy gửi lại. Đã bỏ: `,
    guidanceIn: (name, count, consequences) =>
      `Thiết bị ${name} báo đã bỏ ${count === 1 ? "một tin" : `${String(count)} tin`} gửi tới máy này vì gửi mãi không được. ` +
      `Máy này sẽ không nhận được ${count === 1 ? "tin đó" : "các tin đó"}; những tin khác từ thiết bị đó vẫn được nhận bình thường. ` +
      `${consequences} Nếu vẫn cần, hãy làm lại hoặc nhờ gửi lại. Tin đã mất: `,
    titleOut: (count) => `${count === 1 ? "Một tin" : `${String(count)} tin`} gửi tới thiết bị khác đã bị bỏ`,
    titleIn: (count) => `${count === 1 ? "Một tin" : `${String(count)} tin`} từ thiết bị khác đã bị mất`,
    stuckTitle: "Ghép cặp với thiết bị khác đang bị kẹt",
    stuckBody: (name) =>
      `Máy này đã bỏ ít nhất một tin gửi tới thiết bị ${name} sau nhiều lần thử, và thiết bị đó chưa cho biết nó bỏ qua được tin đã mất: ` +
      "nó sẽ từ chối mọi tin gửi sau từ máy này. Những tin còn lại vẫn nằm trong hàng đợi trên máy này và còn được thử lại một thời gian. " +
      "Hãy cập nhật ClarkCant trên thiết bị đó: khi có tin gửi tới, máy này sẽ tự báo cho nó những gì đã mất rồi gửi tiếp. " +
      "Thông báo này tự đóng khi thiết bị đó nhận được tin từ máy này.",
  },
};

const EN: NoticeText = {
  untitled: "(untitled)",
  workerOutcome: {
    succeeded: "Background work finished",
    failed: "Background work did not finish",
    cancelled: "Background work was cancelled",
    uncertain: "Background work has an unknown outcome",
  },
  packageUpdate: {
    title: (packageId) => `Update available: ${packageId}`,
    lane: {
      declarative: "data only",
      "isolated-ui": "isolated widget",
      service: "service in its own process",
      "trusted-native": "native Pi extension — runs inside Clark",
    },
    body: (current, next, source, lane, from) =>
      `${current} → ${next} · ${from === undefined ? `source ${source}` : `from ${from} (${source})`} · ${lane}`,
  },
  packageParts: {
    title: (packageId) => `New parts to turn on: ${packageId}`,
    body: (version, parts, lane) =>
      `The installed ${version} has parts Clark could not read before: ${parts} (${lane}). Nothing changes until you turn them on.`,
  },
  peerOutage: {
    title: {
      unreachable: "Could not send to another device",
      refused: "Another device refuses what this one sends",
      erroring: "Another device reports an error when receiving",
      "given-up": "Stopped sending to another device",
    },
    since: (time, atLeast) => `${atLeast ? "since at least" : "since"} ${time}`,
    readableTime: (time, day, zone) => `${time} on ${day} (${zone})`,
    dateLocale: "en-GB",
    body: (situation, name, since, status) => {
      const code = status === undefined ? "" : ` (code ${String(status)})`;
      switch (situation) {
        case "unreachable":
          return (
            `Could not send to the device ${name} ${since}: it does not answer. ` +
            "What has to be sent is still queued on this machine and is retried automatically for a while; this notice closes itself once it gets through. " +
            "If that device was switched off for good or changed its address, turn it on or pair it again."
          );
        case "refused":
          return (
            `The device ${name} still answers, but has refused what this machine sends ${since}${code}. ` +
            "This machine retries for a while and then stops; this notice closes itself if that device takes it. " +
            "Check the pairing on that device, or update ClarkCant on both machines."
          );
        case "erroring":
          return (
            `The device ${name} still answers, but reports an error when receiving what this machine sends ${since}${code}: it is running, but ClarkCant there cannot handle it yet. ` +
            "What has to be sent is still queued on this machine and is retried automatically for a while; this notice closes itself once it gets through. " +
            "If the error lasts, open ClarkCant on that device to see it, then restart or update it."
          );
        case "given-up":
          return (
            `This machine stopped sending to the device ${name}: what had to be sent ${since} did not get through after several tries and was given up on; it will not be sent again. ` +
            "Work handed to that device is settled in each task's conversation (failed or unknown). " +
            "Once that device works again, send again what is still needed; this notice closes itself when that device receives something new from this machine."
          );
      }
    },
  },
  peerTurnedDown: {
    title: "Another device did not take a notice",
    what: (title) => (title === undefined ? "a notice" : `the notice “${title}”`),
    reasons: {
      PEER_NOT_ALLOWED: {
        why: () => "that device's owner has not allowed working with this Clark",
        next: "If you want that device to take notices from this machine, tell Clark on that device to let this machine run work there, and in which folders, then send again.",
      },
      RATE_LIMITED: {
        why: (perMinute) => `this machine sent it more than ${String(perMinute)} notices in one minute`,
        next: "Wait a minute, then send again what is still needed.",
      },
      NOTICE_UNREADABLE: {
        why: () => "that device cannot read this notice",
        next: "Update ClarkCant on both machines, then send again.",
      },
      NOTICES_OFF: {
        why: () => "ClarkCant on that device does not record notices from other devices",
        next: "Update ClarkCant on that device if you want it to take notices.",
      },
    },
    otherWhy: (reason) => `that device answered: “${reason}”`,
    otherNext: "If needed, ask that device's owner about that reason, then send again.",
    body: (name, what, why, next) =>
      `The device ${name} received but did not record ${what} this machine sent: ${why}. Nothing was recorded there, and this machine will not send it again. ${next}`,
  },
  unknownEffect: {
    title: "It is not known whether an action took effect",
    forTask: (goal) => ` for “${goal}”`,
    stopped: "was stopped on request while it was running",
    browserNoAnswer: "was sent, but the page did not answer",
    noAnswer: "was sent, but no result came back",
    others: (count) => ` (and ${String(count)} other ${count === 1 ? "action" : "actions"} too)`,
    uncertain: "so it is not known whether it took effect",
    nextBrowser:
      "The work is kept with an unknown outcome and the browser sends nothing more, because sending again could do it twice. " +
      "Check on that site (for example a confirmation email), then record the outcome, before doing it again.",
    nextCommand:
      "The work is kept with an unknown outcome; every outgoing command it recognises is refused, because running again could do it twice. " +
      "Check where it was sent (for example the Git remote), then record the outcome, before running it again.",
    actionPrefix: "The step to ",
    photoTitle: "It is not known how a photo edit ended",
    photo: (filename) =>
      `“${filename}” was sent to the image service, but no result came back, so it is not known whether it was edited or charged for. ` +
      "The original is intact and Clark will not send it again by itself. Open the conversation to look at it, send it again or drop it.",
  },
  expired: {
    install: "An install request expired; nothing was installed",
    approval: "An approval request expired; nothing was run",
    question: "A question expired with nobody answering",
    credential: "A request for a secret expired; nothing was saved",
  },
  packageJob: {
    completed: "A package finished its work",
    cancelled: "A package was stopped",
    other: "A package did not finish its work",
  },
  packageJobEnded: {
    unnamed: "its work",
    completed: (what) => `The package finished ${what}. Its widget shows the result.`,
    produced: (what, names, more, count) =>
      `The package finished ${what} and made ${names}${more > 0 ? ` and ${String(more)} more` : ""}. ` +
      `Open its widget to use ${count === 1 ? "it" : "them"}.`,
    notSent: (what) => `${opening(what)} ended before the package was asked. Nothing ran; it can be started again from its widget.`,
    stopped: (what) =>
      `${opening(what)} was stopped. The package may have finished part of it before the stop arrived; ` +
      "check the result before starting it again.",
    failed: (what) =>
      `${opening(what)} failed. The package may have done part of it; check the result before starting it again.`,
    interrupted: (what) =>
      `${opening(what)} was interrupted when Clark restarted. The package may have finished part of it; ` +
      "review it before retrying.",
  },
  signalPolling: {
    title: (source) => `Cannot poll ${source} yet`,
    keepsFailing: (source, failures, failure) =>
      `Could not read events from ${source} after ${String(failures)} ${failures === 1 ? "try" : "tries"} (${pollReasonEn(failure)}). Clark keeps trying, less and less often. If the source needs a key, ask Clark to save it again.`,
  },
  githubPolling: {
    title: (repository) => `Cannot watch ${repository} yet`,
    keepsFailing: (repository, failures) =>
      `Could not read the GitHub events of ${repository} after ${String(failures)} ${failures === 1 ? "try" : "tries"}. Clark keeps trying, less and less often, and automations about this repository wait until it can read them.`,
    tokenRefused: (secretName, repository, status) =>
      `GitHub refused the key “${secretName}” when Clark read the events of ${repository} (${String(status)}): the key may have expired or may not be allowed to read this repository. Ask Clark to save the key again; Clark tries again as soon as there is a new one.`,
    refused: (repository, status) =>
      `GitHub does not let Clark read the events of ${repository} (${String(status)}). If this is a private repository, ask Clark to save a GitHub key for watching it; Clark tries again as soon as there is one.`,
  },
  dataFolder: {
    restoreFinished: {
      title: "A restore that was cut off is finished",
      body: (before) =>
        "The last restore was cut off part way, and Clark finished it while starting." +
        (before === undefined ? " What was there before is still kept with the backups." : ` What was there before is kept in ${before}`),
    },
    backedUp: {
      title: "Your data was backed up before the update",
      body: (command) =>
        "The version of Clark before this one can no longer open it. To go back to that version, stop Clark, " +
        (command === undefined ? "run the command in Settings → Experience → Backups" : "run the command at the end of this message") +
        ", then start that version. What you do after the update is not in the backup." +
        (command === undefined ? "" : ` ${command}`),
    },
    openToOthers: {
      title: "Other accounts on this computer can open Clark's data",
      body: (command) => `The files you sent Clark are in its data folder, and other accounts can go into that folder. To keep it to yourself, run: ${command}`,
    },
  },
  pairingEnded: {
    title: "A machine ended its pairing with this one",
    body: (name) =>
      `Somebody ended the pairing on ${name}. The two machines no longer hand work to each other: what ${name} asked this machine to do is being stopped, ` +
      `and what you allowed ${name} no longer counts. To go on using them together, pair them again in Settings.`,
  },
  peerSkip: {
    kindWords: {
      handshake: "a connection greeting",
      "invite.claim": "a request to accept a pairing invitation",
      "pair.confirm": "a granted permission to work",
      revoke: "a request to withdraw a permission to work",
      delegate: "a handed-over task",
      accepted: "a confirmation that a task was taken",
      status: "a task status update",
      "input.request": "a question waiting for an answer",
      "input.response": "an answer",
      "approval.request": "an approval request",
      "approval.response": "an approval decision",
      "cancel.request": "a request to stop a task",
      result: "the result of a handed-over task",
      "artifact.offer": "a sent file",
      "artifact.accept": "an answer about a sent file",
      heartbeat: "a connection check",
      signal: "an event",
      notice: "a notice",
    },
    forTask: (work) => ` (${work})`,
    howMany: (count) => (count === 1 ? "one message" : `${String(count)} messages`),
    andMore: (rest) => `and ${String(rest)} more`,
    settledOut: "A lost hand-over or stop request has been settled in that task's conversation.",
    resultUncertainThere: "That device settles a task whose result was lost as unknown.",
    settledIn: "A task whose result was lost has been settled as unknown in that task's conversation.",
    notResent: "A lost question, answer or approval is not sent again; whoever waits for it waits until it expires.",
    nothingToSettle: "No task had to be settled because of these messages.",
    guidanceOut: (name, count, consequences) =>
      `This machine gave up on ${count === 1 ? "one message" : `${String(count)} messages`} to the device ${name} after it could not be sent. ` +
      "That device was told; later messages are kept and sent on in order. " +
      `${consequences} If it is still needed, send it again. Given up on: `,
    guidanceIn: (name, count, consequences) =>
      `The device ${name} says it gave up on ${count === 1 ? "one message" : `${String(count)} messages`} to this machine after it could not be sent. ` +
      `This machine will not receive ${count === 1 ? "it" : "them"}; other messages from that device are received as usual. ` +
      `${consequences} If it is still needed, do it again or ask for it to be sent again. Lost: `,
    titleOut: (count) => `${count === 1 ? "A message" : `${String(count)} messages`} to another device ${count === 1 ? "was" : "were"} given up on`,
    titleIn: (count) => `${count === 1 ? "A message" : `${String(count)} messages`} from another device ${count === 1 ? "was" : "were"} lost`,
    stuckTitle: "The pairing with another device is stuck",
    stuckBody: (name) =>
      `This machine gave up on at least one message to the device ${name} after several tries, and that device has not said it can skip a lost message: ` +
      "it will refuse every later message from this machine. The remaining messages are still queued on this machine and are retried for a while. " +
      "Update ClarkCant on that device: the next time a message goes there, this machine tells it what was lost and carries on. " +
      "This notice closes itself when that device receives a message from this machine.",
  },
};

/** The notices' words in one language; Vietnamese when none is named. */
export function noticeText(locale: AppIntentLocale = "vi"): NoticeText {
  return locale === "en" ? EN : VI;
}
