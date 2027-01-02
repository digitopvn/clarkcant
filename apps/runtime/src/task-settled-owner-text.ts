import type { AppIntentLocale } from "@clarkcant/contracts";
import { type PolicyRefusal, type SuccessGateReason, type TaskSettleReason, quotedEffectIntent } from "@clarkcant/core";

import { codingAgentProblemText } from "./coding-agents/texts.ts";
import { hostText } from "./host-text.ts";
import { projectOwnerText } from "./project-owner-text.ts";
import { runReportOwnerText } from "./run-report-text.ts";
import { durationWords } from "./run-command.ts";
import type { DispatchRefusal, InputProblem } from "./task-settled-text.ts";

/**
 * How a settled task's host-written reason is worded for this node's owner, in English or Vietnamese.
 *
 * Not the sentence a peer is sent or a task records (`dispatchRefusalMessage`, and the conductor's own message): this is
 * for a person reading their conversation or inbox. What a run reported and an effect's intent are quoted as written.
 * The text of an error is not said here: the task's evidence records it. Internal codes and raw state names are left out.
 */

/** Text from elsewhere, set apart as a quotation. */
function quoted(text: string): string {
  return `“${text}”`;
}

/** What a run reported: its tool's line worded for the owner after a colon, or other words quoted as written. */
function runWords(summary: string, locale: AppIntentLocale): string {
  const worded = runReportOwnerText(summary, locale);
  return worded === undefined ? ` ${quoted(summary)}` : `: ${worded}`;
}

/** How long a task waited its turn: minutes once there are some, since nobody counts an hour in seconds. */
export function waitWords(ms: number, locale: AppIntentLocale): string {
  if (ms < 60_000) return durationWords(ms, locale);
  const minutes = Math.round(ms / 60_000);
  return locale === "en" ? `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}` : `${String(minutes)} phút`;
}

const SETTINGS = { en: "Settings → AI & Routing", vi: "Cài đặt → AI & Định tuyến" } as const;

/** A dispatcher's refusal, in the owner's language. */
export function dispatchRefusalOwnerText(reason: DispatchRefusal, locale: AppIntentLocale): string {
  return locale === "en" ? dispatchRefusalEn(reason) : dispatchRefusalVi(reason);
}

/** What to look at, where the node knows. */
const TO_CHECK = {
  en: {
    edit: "no edit was confirmed; check the selected file, the project's revision, the model and the permissions",
    schedule: "it could not run; check the timer, the model, access to the project and what it is allowed to do",
    capture: "it could not run; check the public project website and the capture permissions",
    draft: "it could not run; check the selected images, access to the project and the README revision",
  },
  vi: {
    edit: "chưa xác nhận được bản sửa; hãy kiểm tra tệp đã chọn, phiên bản dự án, mô hình và quyền truy cập",
    schedule: "việc không chạy được; hãy kiểm tra lịch hẹn, mô hình, quyền truy cập dự án và những gì việc này được phép làm",
    capture: "việc không chạy được; hãy kiểm tra trang web công khai của dự án và quyền chụp",
    draft: "việc không chạy được; hãy kiểm tra các ảnh đã chọn, quyền truy cập dự án và phiên bản README",
  },
} as const;

const INPUT_PROBLEM: Record<"en" | "vi", Record<InputProblem, (file: string) => string>> = {
  en: {
    "not-here": (file) => `the file “${file}” sent with this task is not here as it was approved`,
    "no-folder": (file) => `the file “${file}” is meant for a folder this task may not change`,
    outside: (file) => `“${file}” leads outside the folder this task may change`,
    "not-a-file": (file) => `“${file}” is already there and is not a file`,
    occupied: (file) => `“${file}” already holds something else, and nothing there is replaced`,
  },
  vi: {
    "not-here": (file) => `tệp “${file}” gửi kèm việc này không có ở đây đúng như bản đã duyệt`,
    "no-folder": (file) => `tệp “${file}” cần đặt vào một thư mục mà việc này không được sửa`,
    outside: (file) => `“${file}” dẫn ra ngoài thư mục việc này được sửa`,
    "not-a-file": (file) => `“${file}” đã có sẵn và không phải là tệp`,
    occupied: (file) => `“${file}” đang có nội dung khác, và Clark không ghi đè`,
  },
};

function dispatchRefusalEn(reason: DispatchRefusal): string {
  const never = "it was never started";
  switch (reason.code) {
    case "stopped-before-start":
      return "stopped before it was started";
    case "guardrail-refused":
      return `refused: your guardrails did not let this through (check them in ${SETTINGS.en}); ${never}`;
    case "emergency-stopped":
      return `refused: you stopped everything and have not resumed yet, so ${never}; resume, then ask again`;
    case "capability-busy":
      return `${reason.waitedMs === undefined ? "another task is using what this one needs" : `other tasks were using what this one needs for the ${waitWords(reason.waitedMs, "en")} it waited`}; it was not run, and you can ask for it again`;
    case "browser-not-asked":
      return `refused: a browser task acts only for a person who asked for it in the conversation, and this one was not started that way; ${never}`;
    case "browser-no-sites":
      return `refused: the task carries no checked list of sites, so there is no site it could be allowed onto; ${never}`;
    case "browser-sites-mismatch":
      return `refused: the sites the task was checked for are not the sites its goal names; ${never}`;
    case "unscoped-background":
      return (
        "refused: work nobody asked for in this conversation has to name the folder or repository it may touch, " +
        `and this task named none, so ${never}`
      );
    case "folder-moved":
      return `stopped: ${reason.path} started leading somewhere else while the work was running, so it was ended; nothing it did was verified`;
    case "capability-not-given":
      return `refused: this automation was not given ${reason.ref}, so ${never}`;
    case "effect-not-given":
      return `refused: this routine was not allowed the ${reason.category} effect, so ${never}. Set it up again allowing that if you want it to.`;
    case "unattended-ask":
      return `refused: your settings ask before a ${reason.category} effect, and a routine does not wait for an answer, so ${never}`;
    case "root-not-owned":
      return `refused: ${reason.path} is not a folder this machine lets Clark work in, so ${never}`;
    case "data-class": {
      const what = reason.unread
        ? reason.checked === "model"
          ? `what ${reason.model} may receive could not be read`
          : "what the models this machine could use may receive could not be read"
        : reason.checked === "model"
          ? `${reason.model} may not receive ${reason.dataClass} data`
          : `${reason.model} may not receive ${reason.dataClass} data, nor may any model this machine could use`;
      const next = reason.unread
        ? `run the task again; if this keeps happening, check the model's profile in ${SETTINGS.en}`
        : `choose a model that may receive ${reason.dataClass} data (such as one that runs on this machine), or allow ${reason.dataClass} for that model in ${SETTINGS.en}, and run the task again`;
      return `refused: the task carries ${reason.dataClass} data, and ${what}; nothing was sent to a model and ${never}; ${next}`;
    }
    case "no-model":
      return `refused: this machine has no model set up to do the work; ${never} and nothing was done`;
    case "model-not-chosen":
      return `refused: the model for it could not be chosen; check the models in ${SETTINGS.en}; ${never} and nothing was done`;
    case "model-no-tools":
      return `refused: the model this task would run on (${reason.model}) cannot call tools, so it could not use the browser; choose one that can in ${SETTINGS.en}; ${never} and nothing was done`;
    case "policy-denied":
      return `refused: ${policyRefusalText(reason.refusal, "en")}`;
    case "no-worktree-place":
      return `refused: this machine keeps no place for a task's own copy of a repository, so a repository cannot be worked on; ${never}`;
    case "draft-links-unverified":
      return "I could not verify Git links in the new checkout. The README is unchanged. Use git worktree list to inspect it before restarting. A restart may remove a clean checkout.";
    case "readme-draft-not-made":
      return "refused: a README gets pictures only in a separate checkout, and Git could not make one of that folder. Nothing in the project was changed.";
    case "worktree-failed":
      return `refused: the task's own copy of the repository could not be prepared; ${never}`;
    case "project-owner":
      return projectOwnerText(reason, "en");
    case "inputs-not-placed":
      return reason.why === undefined || reason.file === undefined
        ? `refused: the files sent with this task could not be used; ${never}`
        : `refused: ${INPUT_PROBLEM.en[reason.why](reason.file)}; ${never}`;
    case "no-browser":
      return `refused: this machine gives no task a browser; ${never}`;
    case "browser-policy-unknown":
      return `refused: this task was never checked against your settings, because this machine has no browser for tasks set up; ${never}`;
    case "wall-clock":
      return `the time budget of ${durationWords(reason.maxMs, "en")} ran out before it finished; nothing it did was verified; raise the task's budget or run it again`;
    case "stopped-during-run":
      return "stopped on request before it finished; nothing it did was verified";
    case "token-budget":
      return `the token budget of ${String(reason.maxTokens)} was exceeded (it used ${String(reason.used)}); the run already happened but is not accepted, and can be retried with a higher budget`;
    case "worker-failed":
      return reason.check === undefined ? "something went wrong and it could not run; you can ask for it again" : TO_CHECK.en[reason.check];
    case "coding-agent":
      return codingAgentProblemText(reason, "en");
    case "shutting-down":
      return "ClarkCant on this machine is shutting down; the task was not run and can be retried once it is back";
    case "restarted-while-waiting":
      return "ClarkCant on this machine restarted while the task was still waiting; it was not run, and you can ask for it again";
    case "queue-full":
      return `this machine already has ${String(reason.running)} tasks running and ${String(reason.waiting)} waiting, which is its limit; the task was not run and can be retried once one finishes`;
  }
}

function dispatchRefusalVi(reason: DispatchRefusal): string {
  const never = "việc chưa hề được bắt đầu";
  switch (reason.code) {
    case "stopped-before-start":
      return "đã dừng trước khi việc này được bắt đầu";
    case "guardrail-refused":
      return `đã từ chối: rào chắn của bạn không cho việc này chạy (kiểm tra trong ${SETTINGS.vi}); ${never}`;
    case "emergency-stopped":
      return `đã từ chối: bạn đã dừng mọi việc và chưa cho chạy lại, nên ${never}; hãy bấm chạy lại rồi yêu cầu lần nữa`;
    case "capability-busy":
      return `${reason.waitedMs === undefined ? "một việc khác đang dùng thứ việc này cần" : `các việc khác đã dùng thứ việc này cần suốt ${waitWords(reason.waitedMs, "vi")} nó chờ`}; việc chưa được chạy và bạn có thể yêu cầu lại`;
    case "browser-not-asked":
      return `đã từ chối: việc dùng trình duyệt chỉ chạy cho người đã yêu cầu nó trong cuộc trò chuyện, mà việc này không được bắt đầu như vậy; ${never}`;
    case "browser-no-sites":
      return `đã từ chối: việc này không mang danh sách trang web đã kiểm tra, nên không có trang nào nó được phép vào; ${never}`;
    case "browser-sites-mismatch":
      return `đã từ chối: các trang web đã kiểm tra cho việc này không khớp với các trang mà mục tiêu của nó nêu; ${never}`;
    case "unscoped-background":
      return `đã từ chối: việc không ai yêu cầu trong cuộc trò chuyện này phải nêu thư mục hoặc kho mã nó được động vào, mà việc này không nêu cái nào, nên ${never}`;
    case "folder-moved":
      return `đã dừng: trong lúc đang chạy, ${reason.path} bắt đầu trỏ sang chỗ khác, nên lần chạy đã bị kết thúc; chưa có gì đã làm được xác minh`;
    case "capability-not-given":
      return `đã từ chối: việc tự động này không được cấp ${reason.ref}, nên ${never}`;
    case "effect-not-given":
      return `đã từ chối: routine này chưa được cho phép tác động ${reason.category}, nên ${never}. Nếu muốn, hãy đặt lại routine và cho phép điều đó.`;
    case "unattended-ask":
      return `đã từ chối: cài đặt của bạn yêu cầu hỏi trước tác động ${reason.category}, mà routine không chờ câu trả lời, nên ${never}`;
    case "root-not-owned":
      return `đã từ chối: ${reason.path} không phải thư mục mà máy này cho Clark làm việc, nên ${never}`;
    case "data-class": {
      const what = reason.unread
        ? reason.checked === "model"
          ? `không đọc được thông tin model ${reason.model} được phép nhận loại dữ liệu nào`
          : "không đọc được thông tin các model mà máy này có thể dùng được phép nhận loại dữ liệu nào"
        : reason.checked === "model"
          ? `${reason.model} không được nhận dữ liệu ${reason.dataClass}`
          : `${reason.model} không được nhận dữ liệu ${reason.dataClass}, và không model nào máy này có thể dùng được nhận`;
      const next = reason.unread
        ? `hãy chạy lại việc; nếu vẫn lặp lại, kiểm tra hồ sơ của model trong ${SETTINGS.vi}`
        : `hãy chọn một model được nhận dữ liệu ${reason.dataClass} (chẳng hạn một model chạy trên máy này), hoặc cho phép ${reason.dataClass} với model đó trong ${SETTINGS.vi}, rồi chạy lại việc`;
      return `đã từ chối: việc này mang dữ liệu ${reason.dataClass}, và ${what}; không có gì được gửi tới model và ${never}; ${next}`;
    }
    case "no-model":
      return `đã từ chối: máy này chưa cài đặt model nào để làm việc này; ${never} và chưa có gì được làm`;
    case "model-not-chosen":
      return `đã từ chối: không chọn được model cho việc này; hãy kiểm tra các model trong ${SETTINGS.vi}; ${never} và chưa có gì được làm`;
    case "model-no-tools":
      return `đã từ chối: model việc này sẽ chạy (${reason.model}) không gọi được công cụ, nên không dùng được trình duyệt; hãy chọn một model gọi được công cụ trong ${SETTINGS.vi}; ${never} và chưa có gì được làm`;
    case "policy-denied":
      return `đã từ chối: ${policyRefusalText(reason.refusal, "vi")}`;
    case "no-worktree-place":
      return `đã từ chối: máy này không có chỗ để giữ bản sao kho mã riêng cho việc, nên không thể làm việc trên một kho mã; ${never}`;
    case "draft-links-unverified":
      return "Chưa xác minh được liên kết Git trong thư mục làm việc mới. README vẫn nguyên vẹn. Hãy dùng `git worktree list` để kiểm tra trước khi khởi động lại vì Clark có thể dọn thư mục chưa có thay đổi.";
    case "readme-draft-not-made":
      return "đã từ chối: ảnh chỉ được thêm vào README trong một bản sao riêng, và Git không tạo được bản sao từ thư mục đó. Dự án chưa có gì thay đổi.";
    case "worktree-failed":
      return `đã từ chối: không chuẩn bị được bản sao kho mã riêng cho việc này; ${never}`;
    case "project-owner":
      return projectOwnerText(reason, "vi");
    case "inputs-not-placed":
      return reason.why === undefined || reason.file === undefined
        ? `đã từ chối: không dùng được các tệp gửi kèm việc này; ${never}`
        : `đã từ chối: ${INPUT_PROBLEM.vi[reason.why](reason.file)}; ${never}`;
    case "no-browser":
      return `đã từ chối: máy này không cấp trình duyệt cho việc nào; ${never}`;
    case "browser-policy-unknown":
      return `đã từ chối: chính sách thực thi chưa được hỏi về việc này, vì máy này chưa cài đặt trình duyệt cho việc; ${never}`;
    case "wall-clock":
      return `đã hết thời gian cho phép (${durationWords(reason.maxMs, "vi")}) trước khi xong; chưa có gì đã làm được xác minh; hãy tăng giới hạn của việc hoặc chạy lại`;
    case "stopped-during-run":
      return "đã dừng theo yêu cầu trước khi xong; chưa có gì đã làm được xác minh";
    case "token-budget":
      return `đã vượt giới hạn ${String(reason.maxTokens)} token (đã dùng ${String(reason.used)}); lần chạy đã diễn ra nhưng kết quả không được nhận, và có thể chạy lại với giới hạn cao hơn`;
    case "worker-failed":
      return reason.check === undefined ? "có lỗi nên việc không chạy được; bạn có thể yêu cầu lại" : TO_CHECK.vi[reason.check];
    case "coding-agent":
      return codingAgentProblemText(reason, "vi");
    case "shutting-down":
      return "ClarkCant trên máy này đang tắt; việc chưa được chạy và có thể thử lại khi nó chạy lại";
    case "restarted-while-waiting":
      return "ClarkCant trên máy này khởi động lại khi việc còn đang chờ; việc chưa được chạy và bạn có thể yêu cầu lại";
    case "queue-full":
      return `máy này đã có ${String(reason.running)} việc đang chạy và ${String(reason.waiting)} việc đang chờ, là mức tối đa; việc chưa được chạy và có thể thử lại khi có một việc xong`;
  }
}

/** Why the execution policy refused, worded from its code rather than read out of its English sentence. */
function policyRefusalText(refusal: PolicyRefusal, locale: AppIntentLocale): string {
  const en = locale === "en";
  switch (refusal.code) {
    case "prohibited":
      return en
        ? "this machine refuses every effect, so no category is exempt"
        : "máy này chặn mọi thao tác có tác động, nên không loại nào được miễn";
    case "rule": {
      const action = hostText(locale).approvals.effectCategory[refusal.category];
      return en
        ? `a rule on this machine does not allow anything that would ${action}`
        : `một quy tắc trên máy này không cho phép bất cứ việc nào ${action}`;
    }
    case "unknown-mode":
      return en
        ? `the execution mode ${quoted(refusal.mode)} is not one this build knows`
        : `chế độ thực thi ${quoted(refusal.mode)} không phải chế độ mà bản này biết`;
  }
}

/** Where an effect stands, in words rather than its state name. */
function effectStanding(state: string, locale: AppIntentLocale): string {
  if (locale === "en") {
    switch (state) {
      case "prepared":
        return "one of its actions is still being prepared";
      case "submitted":
        return "one of its actions was sent but is not confirmed yet";
      case "unknown":
        return "one of its actions has an unknown outcome";
      default:
        return `one of its actions is still in the state ${quoted(state)}`;
    }
  }
  switch (state) {
    case "prepared":
      return "một thao tác của việc này vẫn đang được chuẩn bị";
    case "submitted":
      return "một thao tác của việc này đã được gửi đi nhưng chưa được xác nhận";
    case "unknown":
      return "một thao tác của việc này vẫn chưa rõ kết quả";
    default:
      return `một thao tác của việc này vẫn ở trạng thái ${quoted(state)}`;
  }
}

/** Why the success gate refused, in the owner's language. */
function gateText(gate: SuccessGateReason, locale: AppIntentLocale): string {
  if (locale === "en") {
    switch (gate.kind) {
      case "no-evidence":
        return "no evidence recorded; a finished run is not by itself a successful outcome";
      case "nothing-verified":
        return "evidence was recorded but nothing was verified; the result must be reported as not-verified rather than as success";
      case "contradicted":
        return `evidence contradicts the expected outcome: ${quoted(gate.summary)}`;
      case "effect-unsettled":
        return `${effectStanding(gate.state, "en")}; it has to be reconciled before success is reported`;
    }
  }
  switch (gate.kind) {
    case "no-evidence":
      return "chưa có bằng chứng nào được ghi lại; một lần chạy kết thúc không tự nó là một kết quả thành công";
    case "nothing-verified":
      return "đã có bằng chứng nhưng chưa có gì được xác minh, nên kết quả được báo là chưa xác minh chứ không phải thành công";
    case "contradicted":
      return `bằng chứng trái với kết quả mong đợi: ${quoted(gate.summary)}`;
    case "effect-unsettled":
      return `${effectStanding(gate.state, "vi")}; cần đối chiếu nó trước khi báo thành công`;
  }
}

/** A conductor reason, in the owner's language. What the run reported is quoted as it was written. */
export function settleReasonOwnerText(reason: TaskSettleReason, locale: AppIntentLocale): string {
  const en = locale === "en";
  switch (reason.code) {
    case "task-missing":
      return en ? "the task no longer exists" : "việc này không còn tồn tại";
    case "already-ended":
      return en ? "the task had already ended before its run reported" : "việc đã kết thúc trước khi lần chạy của nó báo lại";
    case "no-evidence":
      return en
        ? "the run produced no evidence, so it is reported as failed rather than as success"
        : "lần chạy không tạo ra bằng chứng nào, nên được báo là không xong chứ không phải thành công";
    case "stopped-unreported":
      return en ? "stopped on request; the run reported nothing" : "đã dừng theo yêu cầu; lần chạy không báo lại gì";
    case "finished-after-stop": {
      if (en) {
        const done = reason.runSummary === undefined ? "an effect it started is unsettled" : `it reported${runWords(reason.runSummary, locale)}`;
        return `the run finished after it was asked to stop (${done}); what it did is not confirmed`;
      }
      const done = reason.runSummary === undefined ? "một thao tác nó bắt đầu vẫn chưa ngã ngũ" : `nó báo${runWords(reason.runSummary, locale)}`;
      return `lần chạy đã kết thúc sau khi được yêu cầu dừng (${done}); những gì nó làm chưa được xác nhận`;
    }
    case "effect-unsettled":
      return en
        ? `${effectStanding(reason.state, "en")}; the outcome is undetermined and must be reconciled`
        : `${effectStanding(reason.state, "vi")}; kết quả chưa xác định và cần được đối chiếu`;
    case "not-accepted": {
      const gate = gateText(reason.gate, locale);
      if (reason.runSummary === undefined) return gate;
      const said = runWords(reason.runSummary, locale);
      return en ? `the run reported${said} — ${gate}` : `lần chạy báo${said} — ${gate}`;
    }
    case "reconciled":
      return reconciledText(reason, locale);
  }
}

function reconciledText(reason: Extract<TaskSettleReason, { code: "reconciled" }>, locale: AppIntentLocale): string {
  const name = (intent: string): string => quotedEffectIntent({ intent }, locale);
  const landed = reason.landed.map(name).join(", ");
  if (locale === "en") {
    if (reason.stopped) {
      return reason.didNotLand !== undefined
        ? `you confirmed ${name(reason.didNotLand)} did not take effect; the work stays stopped as you asked`
        : `you confirmed ${landed} took effect before it stopped; the work stays stopped as you asked`;
    }
    if (reason.didNotLand !== undefined) return `you confirmed ${name(reason.didNotLand)} did not take effect`;
    return reason.unverified
      ? `you confirmed ${landed} took effect, but the run never verified the result of the work, so it cannot be reported as done`
      : `you confirmed ${landed} took effect`;
  }
  if (reason.stopped) {
    return reason.didNotLand !== undefined
      ? `bạn xác nhận ${name(reason.didNotLand)} chưa có hiệu lực; việc vẫn dừng theo yêu cầu của bạn`
      : `bạn xác nhận ${landed} đã có hiệu lực trước khi dừng; việc vẫn dừng theo yêu cầu của bạn`;
  }
  if (reason.didNotLand !== undefined) return `bạn xác nhận ${name(reason.didNotLand)} chưa có hiệu lực`;
  return reason.unverified
    ? `bạn xác nhận ${landed} đã có hiệu lực, nhưng lần chạy chưa xác minh được kết quả của việc nên chưa thể báo là xong`
    : `bạn xác nhận ${landed} đã có hiệu lực`;
}
