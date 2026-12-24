import type { AppIntentLocale } from "@clarkcant/contracts";

import { heldBackText } from "../text-pieces.ts";
import type { InputRefusal } from "./inputs.ts";

/** What the node says about exactly what a coding agent is being started on. A name or a file is quoted as it is. */

interface Target {
  agent: string;
  project: string;
  branch: string;
}

interface StartTexts {
  /** Why one attached or pointed-at thing was not handed over. Nothing has started when this is said. */
  input: (refusal: InputRefusal, agent: string) => string;
  /** Asked when the name the person said is written in more than one way on that branch. */
  whichName: (target: Target & { said: string }) => string;
  /** Added to what the person asked for, so the agent and the person's work list have the same exact target. */
  exactName: (symbol: string, files: string) => string;
  /** Added instead when the name could not be matched to one in the code, so the agent does not pick between two. */
  looseName: (said: string) => string;
  /** What was started, after the person chose: written in the conversation. */
  startedOn: (target: Target & { symbol: string; files: string; commit: string; inputs: readonly string[]; dirty: boolean }) => string;
  /** The same, short, for a voice. No file name and no commit is read out. */
  startedAloud: (target: Target & { number: number }) => string;
  /** Written with the first work of an owner who never chose how far an agent may reach, so that they know it is the whole machine. */
  wholeMachine: (agent: string) => string;
  wholeMachineAloud: string;
  notStarted: (why: string) => string;
  stopped: string;
  notTaken: string;
  /** The question outlived what it was about. */
  forgotten: string;
  moved: (branch: string) => string;
  /** An answer that came again, after the first one started the work. */
  already: string;
  /** Shown before the person says yes to a run: which branch it starts from and what it is given. */
  fromBranch: (branch: string) => string;
  givenFiles: (labels: readonly string[]) => string;
  more: (count: number) => string;
  chooseOne: string;
  closed: string;
}

const quoted = (labels: readonly string[]): string => labels.map((label) => `“${label}”`).join(", ");

const EN: StartTexts = {
  input: ({ label, why }, agent) => {
    switch (why) {
      case "REFERENCE_WRONG_NODE":
        return `“${label}” is on another computer, which this one cannot read from here, so nothing was started. Attach it on this one, then ask again.`;
      case "REFERENCE_UNKNOWN":
        return `This computer no longer knows what “${label}” was, because it restarted or a lot was pointed at since. Nothing was started. Attach it again, then ask again.`;
      case "REFERENCE_REVOKED":
        return `“${label}” was taken back, so it was not handed over and nothing was started.`;
      case "REFERENCE_EXPIRED":
        return `“${label}” was pointed at too long ago, so nothing was started. Attach it or point at it again, then ask again.`;
      case "REFERENCE_NOT_ALLOWED":
        return `“${label}” may not be read for this now, so nothing was started.`;
      case "REFERENCE_GONE":
        return `“${label}” is no longer on this computer, so nothing was started. Attach it or point at it again, then ask again.`;
      case "REFERENCE_STALE":
        return `“${label}” changed after you pointed at it, so nothing was started. Look at it again, then attach it or point at it as it is now.`;
      case "REFERENCE_KIND_UNSUPPORTED":
        return `“${label}” is not a file, a piece of text or a picture, so it cannot be handed to ${agent}. Nothing was started.`;
      case "SECRET":
        return `${heldBackText.en.secret(label)}, so it was not given to ${agent} and nothing was started. Remove that part, or ask again without it.`;
      case "TOO_LARGE":
        return `${heldBackText.en.tooLarge(label)}, so it was not given to ${agent} and nothing was started. Attach a smaller part of it, or ask again without it.`;
      case "NOT_PLACED":
        return `“${label}” could not be put where ${agent} can read it, so nothing was started.`;
    }
  },
  whichName: ({ agent, project, branch, said }) =>
    `“${said}” is written in more than one way in ${project} on branch ${branch}. Which one should ${agent} work on? Choose a number. Nothing has started yet.`,
  exactName: (symbol, files) => `Exact name: ${symbol}, in ${files}.`,
  looseName: (said) =>
    `“${said}” may not be the exact spelling. If the code has it in more than one spelling, change nothing and list them.`,
  startedOn: ({ agent, project, branch, symbol, files, commit, inputs, dirty }) =>
    `${agent} is working on ${symbol} (${files}), in a separate copy of ${project} from branch ${branch} at ${commit}.` +
    (inputs.length === 0 ? "" : ` It was given ${quoted(inputs)}.`) +
    (dirty ? " Your uncommitted changes in the original folder are not in that copy." : "") + " I will say here how it went.",
  startedAloud: ({ agent, project, branch, number }) => `Number ${String(number)}. ${agent} is working on it in ${project}, on branch ${branch}.`,
  wholeMachine: (agent) =>
    `${agent} runs with full access to this machine: once started, it can run any command, use the network and change files anywhere without asking you. ` +
    "That is the default, because you have not chosen anything else. To give the next work less, open Settings → Control, under “Coding agents on this machine”.",
  wholeMachineAloud: "It has full access to this machine. You can limit that in Settings.",
  notStarted: (why) => `Nothing was started. ${why}`,
  stopped: "It was stopped before it began. Say it again if you still want it.",
  notTaken: "This computer could not take the work now. Its report is in the conversation.",
  forgotten: "I no longer hold that request, because Clark restarted or too much time went by. Nothing was started. Say it again.",
  moved: (branch) => `Branch ${branch} changed since I asked, so nothing was started. Say it again to use it as it is now.`,
  already: "That choice already started the work. No second run was started.",
  fromBranch: (branch) => ` (branch ${branch})`,
  givenFiles: (labels) => `It is given ${quoted(labels)}.`,
  more: (count) => `and ${String(count)} more`,
  chooseOne: "Choose one of the numbered options yourself.",
  closed: "This question is closed.",
};

const VI: StartTexts = {
  input: ({ label, why }, agent) => {
    switch (why) {
      case "REFERENCE_WRONG_NODE":
        return `“${label}” nằm trên một máy khác mà máy này không đọc được từ đây nên chưa bắt đầu gì. Hãy đính kèm nó trên máy này rồi yêu cầu lại.`;
      case "REFERENCE_UNKNOWN":
        return `Máy này không còn biết “${label}” là gì, vì đã khởi động lại hoặc từ đó đến giờ bạn đã chỉ vào quá nhiều thứ. Chưa bắt đầu gì. Hãy đính kèm lại rồi yêu cầu lại.`;
      case "REFERENCE_REVOKED":
        return `“${label}” đã được rút lại nên không được đưa đi và chưa bắt đầu gì.`;
      case "REFERENCE_EXPIRED":
        return `Bạn đã chỉ vào “${label}” quá lâu rồi nên chưa bắt đầu gì. Hãy đính kèm hoặc chỉ lại rồi yêu cầu lại.`;
      case "REFERENCE_NOT_ALLOWED":
        return `Hiện không được phép đọc “${label}” cho việc này nên chưa bắt đầu gì.`;
      case "REFERENCE_GONE":
        return `“${label}” không còn trên máy này nên chưa bắt đầu gì. Hãy đính kèm hoặc chỉ lại rồi yêu cầu lại.`;
      case "REFERENCE_STALE":
        return `“${label}” đã thay đổi sau khi bạn chỉ vào nên chưa bắt đầu gì. Hãy xem lại rồi đính kèm hoặc chỉ vào bản hiện tại.`;
      case "REFERENCE_KIND_UNSUPPORTED":
        return `“${label}” không phải tệp, đoạn văn bản hay hình ảnh nên không đưa cho ${agent} được. Chưa bắt đầu gì.`;
      case "SECRET":
        return `${heldBackText.vi.secret(label)} nên chưa được đưa cho ${agent} và chưa bắt đầu gì. Hãy bỏ phần đó, hoặc yêu cầu lại mà không kèm nó.`;
      case "TOO_LARGE":
        return `${heldBackText.vi.tooLarge(label)} nên chưa được đưa cho ${agent} và chưa bắt đầu gì. Hãy đính kèm một phần nhỏ hơn, hoặc yêu cầu lại mà không kèm nó.`;
      case "NOT_PLACED":
        return `Không đặt được “${label}” vào chỗ ${agent} đọc được nên chưa bắt đầu gì.`;
    }
  },
  whichName: ({ agent, project, branch, said }) =>
    `“${said}” có nhiều cách viết trong ${project} trên nhánh ${branch}. Bạn muốn ${agent} làm với tên nào? Hãy chọn theo số. Chưa bắt đầu gì.`,
  exactName: (symbol, files) => `Tên chính xác: ${symbol}, trong ${files}.`,
  looseName: (said) =>
    `“${said}” có thể chưa đúng cách viết trong mã. Nếu trong mã có nhiều cách viết thì đừng sửa gì, hãy liệt kê chúng.`,
  startedOn: ({ agent, project, branch, symbol, files, commit, inputs, dirty }) =>
    `${agent} đang làm với ${symbol} (${files}), trong một bản sao riêng của ${project} lấy từ nhánh ${branch} tại ${commit}.` +
    (inputs.length === 0 ? "" : ` Nó được đưa ${quoted(inputs)}.`) +
    (dirty ? " Những thay đổi bạn chưa commit trong thư mục gốc không có trong bản sao đó." : "") + " Có kết quả tui sẽ báo ở đây.",
  startedAloud: ({ agent, project, branch, number }) => `Số ${String(number)}. ${agent} đang làm trong ${project}, trên nhánh ${branch}.`,
  wholeMachine: (agent) =>
    `${agent} chạy với toàn quyền trên máy này: khi đã bắt đầu, nó chạy được mọi lệnh, dùng mạng và sửa tệp ở bất cứ đâu mà không hỏi bạn. ` +
    "Đó là mặc định, vì bạn chưa chọn mức nào khác. Để giới hạn các việc giao sau, hãy mở Cài đặt → Kiểm soát, mục “Agent lập trình trên máy này”.",
  wholeMachineAloud: "Nó có toàn quyền trên máy này. Bạn giới hạn được việc đó trong phần Cài đặt.",
  notStarted: (why) => `Chưa bắt đầu gì. ${why}`,
  stopped: "Việc này đã bị dừng trước khi bắt đầu. Nếu vẫn cần, bạn nói lại nhé.",
  notTaken: "Máy này chưa nhận được việc đó lúc này. Báo cáo nằm trong cuộc trò chuyện.",
  forgotten: "Tui không còn giữ yêu cầu đó, vì Clark đã khởi động lại hoặc đã quá lâu. Chưa bắt đầu gì. Bạn nói lại nhé.",
  moved: (branch) => `Nhánh ${branch} đã thay đổi từ lúc tui hỏi nên chưa bắt đầu gì. Hãy nói lại để dùng nhánh như hiện tại.`,
  already: "Lựa chọn đó đã bắt đầu công việc rồi. Không chạy thêm lượt nào.",
  fromBranch: (branch) => ` (nhánh ${branch})`,
  givenFiles: (labels) => `Nó được đưa ${quoted(labels)}.`,
  more: (count) => `và ${String(count)} tệp nữa`,
  chooseOne: "Hãy tự chọn một số trong các lựa chọn.",
  closed: "Câu hỏi đã đóng.",
};

export function startTexts(locale: AppIntentLocale): StartTexts {
  return locale === "en" ? EN : VI;
}

/** The files a name is in, as many as a line can carry. */
export function filesLine(paths: readonly string[], locale: AppIntentLocale, max = 240): string {
  const more = startTexts(locale).more;
  for (let shown = paths.length; shown > 1; shown -= 1) {
    const line = paths.slice(0, shown).join(", ") + (shown === paths.length ? "" : ` ${more(paths.length - shown)}`);
    if (line.length <= max) return line;
  }
  return (paths[0] ?? "").slice(0, max) + (paths.length > 1 ? ` ${more(paths.length - 1)}` : "");
}
