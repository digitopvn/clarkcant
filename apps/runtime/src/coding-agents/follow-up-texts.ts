import type { AppIntentLocale } from "@clarkcant/contracts";

/**
 * What the node says about work that waits for another agent's. What was asked for is quoted as it is; `first` and `agent`
 * are the names the two agents go by.
 */

/** Why the first one's end does not let the second one start. */
export const HELD_BECAUSE = ["failed", "stopped", "unknown", "removed", "not-started"] as const;
export type HeldBecause = (typeof HELD_BECAUSE)[number];
/** What the second one would have before it if it were started now: the first one's copy as it is, or a fresh one. */
export type StartsFrom = "left" | "fresh";

interface Names {
  first: string;
  agent: string;
}

interface FollowUpTexts {
  /** The first one is done and the second has begun. */
  started: (names: Names) => string;
  held: (input: Names & { because: HeldBecause; goal: string; why?: string }) => string;
  anyway: (input: Names & { from: StartsFrom }) => string;
  start: (agent: string) => string;
  leave: string;
  startedAnyway: (agent: string) => string;
  left: (agent: string) => string;
  /** Taken off before it began, from the list of what is at work. */
  dropped: (names: Names) => string;
  /** There were no changes for the second one to read. */
  nothing: (names: Names) => string;
  unreadable: (first: string) => string;
  /** Added when the first one left nothing, so there is no question to ask either. */
  nothingLeft: string;
  noReview: string;
  /** Another agent is in the copy this one would work in. */
  busy: string;
  closed: string;
  chooseOne: string;
  /** Told to the agent ahead of its own work: what was done before it, in the folder it is given. */
  before: (first: string, goal: string) => string;
  /** The work of a reader when the first one did not get to the end, so nothing of it was recorded. */
  readLeft: (first: string, goal: string) => string;
}

const EN: FollowUpTexts = {
  started: ({ first, agent }) => `${first} is done, so ${agent} has started.`,
  held: ({ first, agent, because, goal, why }) => {
    const waiting = `so ${agent} has not started “${goal}”.`;
    switch (because) {
      case "failed": return `${first} did not finish its work, ${waiting}`;
      case "stopped": return `${first} was stopped, ${waiting}`;
      case "unknown": return `Nobody knows how ${first}’s work ended, ${waiting}`;
      case "removed": return `The work ${agent} was waiting for is gone, ${waiting}`;
      case "not-started": return `${first} is done, but ${agent} could not start “${goal}”. ${why ?? ""}`.trim();
    }
  },
  anyway: ({ first, agent, from }) => from === "left"
    ? `Start ${agent} anyway? It gets the files as ${first} left them.`
    : `Start ${agent} anyway? It gets the project as it was when the work was asked for.`,
  start: (agent) => `Start ${agent} anyway`,
  leave: "Leave it",
  startedAnyway: (agent) => `${agent} has started. I will say here how it went.`,
  left: (agent) => `${agent} was not started.`,
  dropped: ({ first, agent }) => `${agent} no longer waits for ${first}. It had not started.`,
  nothing: ({ first, agent }) => `${first} is done and changed no files, so there is nothing for ${agent} to read. It was not started.`,
  unreadable: (first) => `What ${first} changed can no longer be read.`,
  nothingLeft: "There is nothing for it to read, so this will not start.",
  noReview: "There is no review of those changes to act on.",
  busy: "Another agent is still working on those files. Try again once it is done.",
  closed: "This question is closed.",
  chooseOne: "Choose one of the two yourself.",
  before: (first, goal) => `Before you, ${first} worked in this folder on: “${goal}”. Its changes are there. Your work now:`,
  readLeft: (first, goal) =>
    `Read the uncommitted changes in this folder and say what is wrong or missing. ${first} was making them and did not get to the end of: “${goal}”. Change no files.`,
};

const VI: FollowUpTexts = {
  started: ({ first, agent }) => `${first} đã xong nên ${agent} bắt đầu làm.`,
  held: ({ first, agent, because, goal, why }) => {
    const waiting = `nên ${agent} chưa bắt đầu “${goal}”.`;
    switch (because) {
      case "failed": return `${first} chưa làm xong việc của nó ${waiting}`;
      case "stopped": return `${first} đã bị dừng ${waiting}`;
      case "unknown": return `Chưa rõ việc của ${first} kết thúc ra sao ${waiting}`;
      case "removed": return `Việc mà ${agent} đang chờ không còn nữa ${waiting}`;
      case "not-started": return `${first} đã xong nhưng ${agent} chưa bắt đầu được “${goal}”. ${why ?? ""}`.trim();
    }
  },
  anyway: ({ first, agent, from }) => from === "left"
    ? `Bạn có muốn vẫn cho ${agent} bắt đầu không? Nó sẽ nhận các tệp như ${first} để lại.`
    : `Bạn có muốn vẫn cho ${agent} bắt đầu không? Nó sẽ nhận dự án như lúc bạn giao việc.`,
  start: (agent) => `Vẫn cho ${agent} bắt đầu`,
  leave: "Thôi, bỏ việc này",
  startedAnyway: (agent) => `${agent} đã bắt đầu. Có kết quả tôi sẽ báo ở đây.`,
  left: (agent) => `Đã bỏ việc này. ${agent} chưa bắt đầu gì.`,
  dropped: ({ first, agent }) => `${agent} không chờ ${first} nữa. Nó chưa bắt đầu gì.`,
  nothing: ({ first, agent }) => `${first} đã xong và không sửa tệp nào nên ${agent} không có gì để đọc. Nó chưa bắt đầu.`,
  unreadable: (first) => `Không còn đọc được những gì ${first} đã sửa.`,
  nothingLeft: "Không có gì để nó đọc nên việc này sẽ không bắt đầu.",
  noReview: "Chưa có nhận xét nào về các thay đổi đó để làm theo.",
  busy: "Đang có việc khác làm trên các tệp đó. Bạn thử lại khi việc đó xong nhé.",
  closed: "Câu hỏi đã đóng.",
  chooseOne: "Hãy tự chọn một trong hai.",
  before: (first, goal) => `Trước bạn, ${first} đã làm trong thư mục này việc: “${goal}”. Các thay đổi của nó nằm ở đó. Việc của bạn bây giờ:`,
  readLeft: (first, goal) =>
    `Đọc các thay đổi chưa commit trong thư mục này rồi nói rõ chỗ nào sai hoặc còn thiếu. ${first} đang làm dở việc: “${goal}”. Đừng sửa tệp nào.`,
};

export function followUpTexts(locale: AppIntentLocale): FollowUpTexts {
  return locale === "en" ? EN : VI;
}
