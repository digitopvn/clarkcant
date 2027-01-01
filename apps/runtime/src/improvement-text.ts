import type { ImprovementHypothesis, ImprovementSignal } from "@clarkcant/contracts";

/**
 * The sentences for a hypothesis. A name is filled in as the node holds it; no id and no recorded text is.
 */

type Locale = "vi" | "en";

interface Counted {
  name: string;
  count: number;
  total: number;
  days: number;
}

interface Sentences {
  finding: Readonly<Record<ImprovementSignal, (counted: Counted) => string>>;
  proposal: Readonly<Record<ImprovementSignal, string>>;
}

const EN: Sentences = {
  finding: {
    "assistant-failed": ({ name, count, total, days }) => `${name}: ${count} of ${total} pieces of work in the last ${days} days did not succeed.`,
    "assistant-needed-more": ({ name, count, total, days }) => `${name}: ${count} of ${total} pieces of work in the last ${days} days needed something added while they ran.`,
    "tool-failed": ({ name, count, total, days }) => `${name}: ${count} of ${total} runs in the last ${days} days failed.`,
    "tool-outcome-unknown": ({ name, count, total, days }) => `${name}: in ${count} of ${total} cases in the last ${days} days it was unclear whether the change happened.`,
    "approval-repeated": ({ name, count, total, days }) => `${name}: it asked for your permission ${total} times in the last ${days} days, and you approved ${count}.`,
    "approval-refused": ({ name, count, total, days }) => `${name}: it asked for your permission ${total} times in the last ${days} days, and you refused ${count}.`,
    "skill-failed": ({ name, count, total, days }) => `${name}: you said it went wrong in ${count} of ${total} uses in the last ${days} days.`,
  },
  proposal: {
    "assistant-failed": "Try another coding tool for this kind of work, or check this one's sign-in and setup.",
    "assistant-needed-more": "Put what you keep having to add into the project's instruction file, so it is read from the start.",
    "tool-failed": "Check this tool's setup and connection, update it, or look for another one.",
    "tool-outcome-unknown": "Check the outside service before doing it again, and look at the connection to it.",
    "approval-repeated": "If you always want to allow it, choose to remember it the next time you are asked. Review or revoke with /policy.",
    "approval-refused": "If you never want it, say so, or add a rule in Settings so it is not asked again.",
    "skill-failed": "Write a new version of this skill, test it, and try it before using it.",
  },
};

const VI: Sentences = {
  finding: {
    "assistant-failed": ({ name, count, total, days }) => `${name}: ${count}/${total} việc trong ${days} ngày qua đã không thành công.`,
    "assistant-needed-more": ({ name, count, total, days }) => `${name}: ${count}/${total} việc trong ${days} ngày qua cần bạn dặn thêm trong lúc đang làm.`,
    "tool-failed": ({ name, count, total, days }) => `${name}: ${count}/${total} lần chạy trong ${days} ngày qua bị lỗi.`,
    "tool-outcome-unknown": ({ name, count, total, days }) => `${name}: ${count}/${total} lần trong ${days} ngày qua không rõ thay đổi đã xảy ra hay chưa.`,
    "approval-repeated": ({ name, count, total, days }) => `${name}: trong ${days} ngày qua đã xin phép ${total} lần, bạn đồng ý ${count} lần.`,
    "approval-refused": ({ name, count, total, days }) => `${name}: trong ${days} ngày qua đã xin phép ${total} lần, bạn từ chối ${count} lần.`,
    "skill-failed": ({ name, count, total, days }) => `${name}: bạn báo nó làm sai ${count}/${total} lần dùng trong ${days} ngày qua.`,
  },
  proposal: {
    "assistant-failed": "Thử giao loại việc này cho công cụ viết mã khác, hoặc kiểm tra phần đăng nhập và cài đặt của công cụ này.",
    "assistant-needed-more": "Ghi những điều bạn hay phải dặn thêm vào tệp hướng dẫn của dự án, để công cụ đọc ngay từ đầu.",
    "tool-failed": "Kiểm tra cài đặt và kết nối của công cụ này, cập nhật nó, hoặc tìm công cụ thay thế.",
    "tool-outcome-unknown": "Kiểm tra kết quả ở dịch vụ bên ngoài trước khi làm lại, và xem lại kết nối tới dịch vụ đó.",
    "approval-repeated": "Nếu bạn luôn muốn cho phép, lần hỏi tới hãy chọn ghi nhớ. Xem lại hoặc thu hồi bằng /policy.",
    "approval-refused": "Nếu bạn không bao giờ muốn vậy, hãy nói ra, hoặc thêm quy tắc trong Cài đặt để không bị hỏi nữa.",
    "skill-failed": "Viết phiên bản mới cho kỹ năng này, kiểm thử và dùng thử trước khi áp dụng.",
  },
};

export function improvementFinding(hypothesis: ImprovementHypothesis, locale: Locale): string {
  const { count, total, windowDays } = hypothesis.evidence;
  return (locale === "vi" ? VI : EN).finding[hypothesis.signal]({
    name: hypothesis.subject.label,
    count,
    total,
    days: windowDays,
  });
}

export function improvementProposal(hypothesis: ImprovementHypothesis, locale: Locale): string {
  return (locale === "vi" ? VI : EN).proposal[hypothesis.signal];
}
