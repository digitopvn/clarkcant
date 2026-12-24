import type { AppIntentLocale, CodingAgentChange, CodingAgentPosture } from "@clarkcant/contracts";

import type { InputRefusal } from "./inputs.ts";
import type { AgentQuestion } from "./protocol.ts";
import { startTexts } from "./start-texts.ts";

/**
 * What the node says about a coding agent's run, in the owner's language. An agent's own words, and the name of a
 * project or a command, are quoted as they were given and never blended into the host's sentence.
 */

/** Why a run did not start, did not finish, or ended without saying how. */
export type CodingAgentProblem =
  | "not-installed"
  | "not-signed-in"
  | "unsupported"
  | "no-answer"
  | "request-changed"
  | "no-resume"
  | "no-session"
  | "checkout-gone"
  | "checkout-busy"
  | "secret"
  | "input"
  | "not-started"
  | "silent-start"
  | "as-root"
  | "not-held"
  | "linked-settings"
  | "failed"
  | "signed-out"
  | "no-result"
  | "unverified"
  | "nested-repository"
  | "patch-changed"
  | "patch-unreadable"
  | "review-empty";

export interface CodingAgentRefusal {
  code: "coding-agent";
  problem: CodingAgentProblem;
  agent: string;
  /** What the agent said about it. Its words, not the host's. */
  detail?: string;
  /** The folder in its copy that holds a Git repository of its own, when that is the problem. The agent chose the name. */
  folder?: string;
  /** Which of the things it was to be given could not be, and why, when that is the problem. */
  input?: InputRefusal;
}

interface AgentTexts {
  problem: (reason: CodingAgentRefusal) => string;
  changed: (agent: string, posture: CodingAgentPosture) => string;
  unchanged: (agent: string, posture: CodingAgentPosture) => string;
  /** Said of a run that began and did not finish, whose report is not about its changes. Empty when it could not reach further than its copy. */
  reached: (posture: CodingAgentPosture) => string;
  refusedSome: string;
  /** What it asked in words while it worked. */
  wondered: (questions: readonly string[]) => string;
  settingsReplaced: (agent: string, names: readonly string[]) => string;
  said: (words: string) => string;
  /** The effect the person is asked to approve before a run starts. */
  startEffect: (input: {
    agent: string; posture: CodingAgentPosture; project: string; branch: string; goal: string; inputs: readonly string[]; review: boolean;
  }) => string;
  startParked: (agent: string) => string;
  /** One thing a running agent asks for, as the inbox shows it, and how far a yes reaches when the system holds the agent. */
  request: (agent: string, question: AgentQuestion, held: boolean) => string;
  requestGranted: (agent: string) => string;
  requestDenied: (agent: string) => string;
  interrupted: (goal: string, agent: string, resumable: boolean) => string;
  /** Said when a conversation is deleted: the copies its agents worked in are not part of it. */
  copiesStay: (count: number) => string;
  /** What goes on from earlier work, and a review, are called in the person's work list. */
  carryOn: (goal: string) => string;
  reviewGoal: (author: string, goal: string) => string;
  reviewTitle: (agent: string) => string;
  reviewSummary: (reviewer: string, author: string) => string;
  reviewed: (reviewer: string, author: string) => string;
  /** Written in the conversation once the person pressed it, so that it is there for whoever reads on. */
  broughtIn: (agent: string, project: string, branch: string | undefined, files: readonly CodingAgentChange[]) => string;
  takenOut: (agent: string, project: string, files: readonly CodingAgentChange[], left: readonly CodingAgentChange[]) => string;
  /** The language a review is asked for in, named for the agent. */
  reviewLanguage: string;
}

/** How far a run reached, when that was more than the narrowest setting. */
const RAN_EN: Record<CodingAgentPosture, string> = {
  restricted: "", "own-copy": " It ran commands freely, kept inside that copy.", "full-access": " It ran with full access to this machine.",
};
const RAN_VI: Record<CodingAgentPosture, string> = {
  restricted: "", "own-copy": " Nó được tự do chạy lệnh và được giữ trong bản sao đó.", "full-access": " Nó đã chạy với toàn quyền trên máy này.",
};

const FIRST_NAMED = 5;
const namesOf = (files: readonly CodingAgentChange[], more: (count: number) => string): string =>
  files.slice(0, FIRST_NAMED).map(({ path }) => path).join(", ") + (files.length > FIRST_NAMED ? more(files.length - FIRST_NAMED) : "");
const namesEn = (files: readonly CodingAgentChange[]): string => namesOf(files, (count) => ` and ${String(count)} more`);
const namesVi = (files: readonly CodingAgentChange[]): string => namesOf(files, (count) => ` và ${String(count)} tệp khác`);

const EN: AgentTexts = {
  problem: ({ problem, agent, detail, folder, input }) => {
    const quoted = detail === undefined ? "" : ` ${agent} said: “${detail}”`;
    switch (problem) {
      case "not-installed":
        return `${agent} was not found on this machine, so nothing was started. Install it, make sure its command works in a terminal, then ask again.`;
      case "not-signed-in":
        return `${agent} is installed but not signed in, so nothing was started. Sign in once in a terminal, then ask again. Clark never reads its sign-in.`;
      case "unsupported":
        return `This version of ${agent} cannot be run by Clark, so nothing was started. Update it, then ask again.`;
      case "no-answer":
        return `${agent} is installed but did not answer when Clark checked it, so nothing was started. Try it once in a terminal, then ask again.`;
      case "request-changed":
        return "The project, its Git revision or the request changed before this could start, so nothing was started. Ask again.";
      case "no-resume":
        return `${agent} kept no session for that run, so it cannot carry on where it stopped. Nothing was started. You can start it again from the files as they are.`;
      case "no-session":
        return `${agent} could not go back to that session, so it did not carry on where it stopped. The files are unchanged. You can start it again from the files as they are.${quoted}`;
      case "checkout-gone":
        return "The separate copy that run worked in is gone or was moved, so nothing was started. Start new work instead.";
      case "checkout-busy":
        return "Another run is still using that separate copy, so nothing was started. Wait for it, or stop it first.";
      case "secret":
        return `This would send what looks like a password or key to ${agent}, so it was not sent. Remove it and ask again.`;
      case "input":
        return input === undefined ? "Something it was to be given could not be read, so nothing was started." : startTexts("en").input(input, agent);
      case "not-started":
        return `${agent} could not be started on this machine.`;
      case "silent-start":
        return `${agent} stopped before it began the work, so nothing was done. That version cannot tell Clark why; a newer one can. Update it and ask again, or run it once in a terminal to read what it says.`;
      case "as-root":
        return `${agent} does not work with full access when it is started as root, the user that owns this whole machine, and Clark runs as root here. Nothing was done. Run Clark as an ordinary user, or choose “Limited” in Settings → Control, under “What an agent may do”, then ask again.`;
      case "not-held":
        return `Clark could not keep ${agent} inside its separate copy on this machine, so nothing was started. Your files are unchanged.`;
      case "linked-settings":
        return `Part of ${agent}’s own settings folder is a link, so Clark cannot keep ${agent} from replacing it, and nothing was started. Settings shows which part.`;
      case "failed":
        return `${agent} stopped with an error. What it changed in its separate copy is still there.${quoted}`;
      case "signed-out":
        return `${agent} could not work because its sign-in is missing or no longer valid. Sign in once in a terminal, then ask again.${quoted}`;
      case "no-result":
        return `${agent} ended without saying how its work went, so the outcome is unknown. What it changed in its separate copy is still there. You can have it carry on where it stopped, or start again from those files.`;
      case "unverified":
        return `${agent} says it finished, but Clark could not read its changes back, so they are not confirmed. Check its separate copy.`;
      case "nested-repository":
        return `${agent} finished, but its separate copy now has another Git repository inside it, in the folder “${folder ?? ""}”, so Clark cannot read its changes back. Nothing was put into your folder. Ask ${agent} to move or remove that repository and carry on from the files.`;
      case "patch-changed":
        return "Those changes were edited after the review was asked for, so the review was dropped. Ask for a new one.";
      case "patch-unreadable":
        return "Those changes cannot be given to a reviewer: they are too large, not plain text, or can no longer be read.";
      case "review-empty":
        return `${agent} finished without a review.`;
    }
  },
  changed: (agent, posture) =>
    `${agent} finished. Its changes are in a separate copy of the project. Look at them, then tell me to use them and I’ll put them in your own folder.${RAN_EN[posture]}`,
  unchanged: (agent, posture) => `${agent} finished and changed no files in its separate copy.${RAN_EN[posture]}`,
  reached: (posture) => posture === "full-access" ? " It ran with full access to this machine, so it may have changed things outside its copy too." : "",
  refusedSome: "Some of what it asked to do was refused.",
  wondered: (questions) =>
    `It wanted to ask you ${questions.map((question) => `“${question}”`).join(", ")}, and had to decide for itself. If you would have it another way, tell it and have it carry on.`,
  settingsReplaced: (agent, names) =>
    `While it worked, part of ${agent}’s own settings was replaced (${names.join(", ")}). If that was not you, look at it before you start ${agent} yourself.`,
  said: (words) => `It said: “${words}”`,
  startEffect: ({ agent, posture, project, branch, goal, inputs, review }) => review
    ? `Have ${agent} read one set of changes to ${project} and report on them. It changes nothing.`
    : `Have ${agent} work in a separate copy of ${project}${startTexts("en").fromBranch(branch)}, ` +
      (posture === "full-access"
        ? "with full access to this machine: it can run any command, use the network and change files anywhere."
        : posture === "own-copy"
          ? "where it can run any command and use the internet without asking again. This machine keeps it inside that copy."
          : "where it can only write inside that copy.") +
      (inputs.length === 0 ? "" : ` ${startTexts("en").givenFiles(inputs)}`) + `\n${goal}`,
  startParked: (agent) => `Open the inbox to review starting ${agent}.`,
  request: (agent, { kind, target, cwd, reason }, held) => {
    const what = kind === "command"
      ? `run “${target ?? ""}”${cwd === undefined ? "" : ` in ${cwd}`}, outside its limits`
      : kind === "network" ? `connect to ${target ?? ""}` : `change ${target ?? ""}, outside its separate copy`;
    const reach = held && kind !== "network" ? " Even then, this machine keeps it out of your other projects. Outside its copy it can change only its own records and the package caches kept for that copy." : "";
    return `${agent} asks to ${what}, once.${reach}${reason === undefined ? "" : ` Its reason: “${reason}”`}`;
  },
  requestGranted: (agent) => `Allowed once. ${agent} is carrying on.`,
  requestDenied: (agent) => `Denied. ${agent} was told no and is carrying on without it.`,
  interrupted: (goal, agent, resumable) =>
    `The node restarted while ${agent} was working on “${goal}”, so its outcome is unknown. Nothing was started again. ` +
    (resumable
      ? `Ask me to have ${agent} carry on where it stopped, or to start again from the files as they are.`
      : `${agent} left no session to go back to; ask me to start again from the files as they are.`),
  copiesStay: (count) =>
    `${count === 1 ? "One copy of a project that a coding agent worked in stays" : `${String(count)} copies of projects that coding agents worked in stay`} ` +
    "on this machine, with anything only kept there. See or remove them in Settings → Control, under “Copies agents worked in”.",
  carryOn: (goal) => `Carry on with: ${goal}`,
  reviewGoal: (author, goal) => `Review ${author}'s changes for: ${goal}`,
  reviewTitle: (agent) => `${agent}'s review`,
  reviewSummary: (reviewer, author) => `${reviewer} read these changes by ${author}. This is feedback, not an approval.`,
  reviewed: (reviewer, author) => `${reviewer} reviewed the changes by ${author}.`,
  broughtIn: (agent, project, branch, files) =>
    `${agent}’s changes are now in your ${project} folder${branch === undefined ? "" : ` (branch ${branch})`}: ${namesEn(files)}. Nothing was committed. You can take them out again.`,
  takenOut: (agent, project, files, left) =>
    (files.length === 0 ? "" : `${agent}’s changes were taken out of your ${project} folder: ${namesEn(files)}. They are still in its own copy.`) +
    (left.length === 0 ? "" : ` You have changed ${namesEn(left)} since, so I left ${left.length === 1 ? "it" : "them"} as ${left.length === 1 ? "it is" : "they are"}.`),
  reviewLanguage: "English",
};

const VI: AgentTexts = {
  problem: ({ problem, agent, detail, folder, input }) => {
    const quoted = detail === undefined ? "" : ` ${agent} báo: “${detail}”`;
    switch (problem) {
      case "not-installed":
        return `Không tìm thấy ${agent} trên máy này nên chưa bắt đầu gì. Hãy cài đặt, thử lệnh của nó trong terminal rồi yêu cầu lại.`;
      case "not-signed-in":
        return `${agent} đã cài nhưng chưa đăng nhập nên chưa bắt đầu gì. Hãy đăng nhập một lần trong terminal rồi yêu cầu lại. Clark không bao giờ đọc thông tin đăng nhập của nó.`;
      case "unsupported":
        return `Clark không chạy được phiên bản ${agent} này nên chưa bắt đầu gì. Hãy cập nhật rồi yêu cầu lại.`;
      case "no-answer":
        return `${agent} đã cài nhưng không trả lời khi Clark kiểm tra nên chưa bắt đầu gì. Hãy thử chạy nó trong terminal rồi yêu cầu lại.`;
      case "request-changed":
        return "Dự án, phiên bản Git hoặc yêu cầu đã thay đổi trước khi bắt đầu nên chưa chạy gì. Hãy yêu cầu lại.";
      case "no-resume":
        return `${agent} không giữ phiên của lượt đó nên không thể làm tiếp từ chỗ dừng. Chưa bắt đầu gì. Bạn có thể cho nó bắt đầu lại từ các tệp hiện có.`;
      case "no-session":
        return `${agent} không quay lại được phiên đó nên chưa làm tiếp từ chỗ dừng. Các tệp vẫn giữ nguyên. Bạn có thể cho nó bắt đầu lại từ các tệp hiện có.${quoted}`;
      case "checkout-gone":
        return "Bản sao riêng của lượt đó không còn hoặc đã bị chuyển đi nên chưa bắt đầu gì. Hãy giao việc mới.";
      case "checkout-busy":
        return "Một lượt khác vẫn đang dùng bản sao riêng đó nên chưa bắt đầu gì. Hãy đợi hoặc dừng lượt đó trước.";
      case "secret":
        return `Nội dung này có vẻ chứa mật khẩu hoặc khóa nên chưa được gửi cho ${agent}. Hãy bỏ phần đó rồi yêu cầu lại.`;
      case "input":
        return input === undefined ? "Có thứ cần đưa cho nó nhưng không đọc được nên chưa bắt đầu gì." : startTexts("vi").input(input, agent);
      case "not-started":
        return `Không khởi động được ${agent} trên máy này.`;
      case "as-root":
        return `${agent} không chạy với toàn quyền khi được khởi động bằng root, người dùng có toàn quyền trên cả máy, mà Clark ở đây đang chạy bằng root. Chưa làm gì cả. Hãy chạy Clark bằng một người dùng thường, hoặc chọn “Có giới hạn” ở Settings → Control, mục “Agent được phép làm gì”, rồi yêu cầu lại.`;
      case "not-held":
        return `Clark không giữ được ${agent} trong bản sao riêng trên máy này nên chưa bắt đầu gì. Các tệp của bạn vẫn giữ nguyên.`;
      case "linked-settings":
        return `Một phần thư mục cài đặt của ${agent} là liên kết nên Clark không ngăn được ${agent} thay thế nó, vì vậy chưa bắt đầu gì. Phần Cài đặt cho biết đó là phần nào.`;
      case "failed":
        return `${agent} dừng vì lỗi. Những gì nó đã sửa trong bản sao riêng vẫn còn đó.${quoted}`;
      case "signed-out":
        return `${agent} không làm được vì chưa đăng nhập hoặc phiên đăng nhập đã hết hạn. Hãy đăng nhập một lần trong terminal rồi yêu cầu lại.${quoted}`;
      case "silent-start":
        return `${agent} đã dừng trước khi bắt đầu việc nên chưa làm gì cả. Phiên bản đó không báo được lý do cho Clark; bản mới hơn thì báo được. Hãy cập nhật rồi yêu cầu lại, hoặc chạy nó một lần trong terminal để đọc xem nó báo gì.`;
      case "no-result":
        return `${agent} đã thoát mà không báo kết quả nên chưa rõ việc đến đâu. Những gì nó đã sửa trong bản sao riêng vẫn còn đó. Bạn có thể cho nó làm tiếp từ chỗ dừng hoặc bắt đầu lại từ các tệp đó.`;
      case "unverified":
        return `${agent} báo đã xong nhưng Clark không đọc lại được thay đổi nên chưa thể xác nhận. Hãy kiểm tra bản sao riêng.`;
      case "nested-repository":
        return `${agent} đã làm xong, nhưng trong bản sao riêng có thêm một kho Git khác nằm bên trong, ở thư mục “${folder ?? ""}”, nên Clark không đọc lại được thay đổi. Thư mục của bạn chưa bị ghi gì. Hãy bảo ${agent} chuyển hoặc xóa kho đó rồi làm tiếp từ các tệp hiện có.`;
      case "patch-changed":
        return "Các thay đổi đã được sửa tiếp sau khi yêu cầu xem xét nên bản nhận xét bị bỏ. Hãy yêu cầu lại.";
      case "patch-unreadable":
        return "Không thể đưa các thay đổi này cho bên xem xét: chúng quá lớn, không phải văn bản thuần hoặc không còn đọc được.";
      case "review-empty":
        return `${agent} kết thúc mà không có nhận xét nào.`;
    }
  },
  changed: (agent, posture) =>
    `${agent} đã làm xong. Thay đổi nằm trong một bản sao riêng của dự án. Bạn xem lại rồi bảo tui dùng, tui sẽ đưa chúng vào thư mục của bạn.${RAN_VI[posture]}`,
  unchanged: (agent, posture) => `${agent} đã làm xong và không sửa tệp nào trong bản sao riêng.${RAN_VI[posture]}`,
  reached: (posture) => posture === "full-access" ? " Nó đã chạy với toàn quyền trên máy này nên có thể đã sửa cả những thứ ngoài bản sao của nó." : "",
  refusedSome: "Một số việc nó muốn làm đã bị từ chối.",
  wondered: (questions) =>
    `Nó muốn hỏi bạn ${questions.map((question) => `“${question}”`).join(", ")} nhưng phải tự quyết định. Nếu bạn muốn khác đi, hãy nói cho nó rồi bảo nó làm tiếp.`,
  settingsReplaced: (agent, names) =>
    `Trong lúc nó làm việc, một phần cài đặt của ${agent} đã bị thay thế (${names.join(", ")}). Nếu không phải bạn làm, hãy xem lại trước khi tự khởi động ${agent}.`,
  said: (words) => `Nó báo: “${words}”`,
  startEffect: ({ agent, posture, project, branch, goal, inputs, review }) => review
    ? `Cho ${agent} đọc một bộ thay đổi của ${project} rồi nhận xét. Nó không sửa gì.`
    : `Cho ${agent} làm việc trong một bản sao riêng của ${project}${startTexts("vi").fromBranch(branch)}, ` +
      (posture === "full-access"
        ? "với toàn quyền trên máy này: nó có thể chạy mọi lệnh, dùng mạng và sửa tệp ở bất cứ đâu."
        : posture === "own-copy"
          ? "nơi nó chạy được mọi lệnh và dùng internet mà không hỏi lại. Máy này giữ nó trong bản sao đó."
          : "và chỉ được ghi trong bản sao đó.") +
      (inputs.length === 0 ? "" : ` ${startTexts("vi").givenFiles(inputs)}`) + `\n${goal}`,
  startParked: (agent) => `Mở hộp thư để duyệt việc khởi động ${agent}.`,
  request: (agent, { kind, target, cwd, reason }, held) => {
    const what = kind === "command"
      ? `chạy “${target ?? ""}”${cwd === undefined ? "" : ` trong ${cwd}`}, vượt giới hạn của nó`
      : kind === "network" ? `kết nối tới ${target ?? ""}` : `sửa ${target ?? ""}, bên ngoài bản sao riêng`;
    const reach = held && kind !== "network" ? " Kể cả khi đó, máy này vẫn không cho nó vào các dự án khác. Ngoài bản sao, nó chỉ sửa được dữ liệu của chính nó và bộ nhớ đệm gói dành riêng cho bản sao đó." : "";
    return `${agent} xin ${what}, một lần.${reach}${reason === undefined ? "" : ` Lý do nó đưa ra: “${reason}”`}`;
  },
  requestGranted: (agent) => `Đã cho phép một lần. ${agent} đang làm tiếp.`,
  requestDenied: (agent) => `Đã từ chối. ${agent} được báo là không và đang làm tiếp mà không có việc đó.`,
  interrupted: (goal, agent, resumable) =>
    `Node khởi động lại khi ${agent} đang làm “${goal}” nên chưa rõ kết quả. Tui không tự chạy lại. ` +
    (resumable
      ? `Bạn có thể bảo tui cho ${agent} làm tiếp từ chỗ dừng, hoặc bắt đầu lại từ các tệp hiện có.`
      : `${agent} không để lại phiên nào để quay lại; bạn có thể bảo tui bắt đầu lại từ các tệp hiện có.`),
  copiesStay: (count) =>
    `${String(count)} bản sao dự án mà agent lập trình đã làm việc vẫn ở lại trên máy này, cùng những gì chỉ có trong đó. ` +
    "Bạn xem hoặc xoá chúng ở Settings → Control, mục “Bản sao agent đã làm việc”.",
  carryOn: (goal) => `Làm tiếp: ${goal}`,
  reviewGoal: (author, goal) => `Nhận xét các thay đổi của ${author} cho việc: ${goal}`,
  reviewTitle: (agent) => `Nhận xét của ${agent}`,
  reviewSummary: (reviewer, author) => `${reviewer} đã đọc các thay đổi này của ${author}. Đây là góp ý, không phải phê duyệt.`,
  reviewed: (reviewer, author) => `${reviewer} đã nhận xét các thay đổi của ${author}.`,
  broughtIn: (agent, project, branch, files) =>
    `Thay đổi của ${agent} đã nằm trong thư mục ${project} của bạn${branch === undefined ? "" : ` (nhánh ${branch})`}: ${namesVi(files)}. Chưa commit gì. Bạn có thể lấy chúng ra lại.`,
  takenOut: (agent, project, files, left) =>
    (files.length === 0 ? "" : `Đã lấy thay đổi của ${agent} ra khỏi thư mục ${project} của bạn: ${namesVi(files)}. Chúng vẫn còn trong bản sao riêng của nó.`) +
    (left.length === 0 ? "" : ` Bạn đã sửa tiếp ${namesVi(left)} nên tui giữ nguyên.`),
  reviewLanguage: "Vietnamese",
};

export function agentTexts(locale: AppIntentLocale): AgentTexts {
  return locale === "en" ? EN : VI;
}

/** What the task records and a peer would be told: the same sentence, always in English. */
export function codingAgentProblemMessage(reason: CodingAgentRefusal): string {
  return EN.problem(reason);
}

export function codingAgentProblemText(reason: CodingAgentRefusal, locale: AppIntentLocale): string {
  return agentTexts(locale).problem(reason);
}
