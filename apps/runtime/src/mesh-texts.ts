import type { AppIntentLocale, RouteCost, RouteReasonCode, RouteRejectionCode, TaskEffectCounts, TaskState } from "@clarkcant/contracts";

import { heldBackText } from "./text-pieces.ts";

/**
 * What the node says about where a task runs, in the owner's language.
 *
 * One plain sentence for each reason, naming the machine the way the person knows it. Written for someone who has two
 * computers, not someone who knows what a node or a grant is; the codes stay in the record.
 */

export interface MeshTexts {
  chosen: (reason: RouteReasonCode, label: string, here: boolean) => string;
  /** Why this machine cannot run it, or was passed over. */
  rejected: (code: RouteRejectionCode, label: string, here: boolean) => string;
  unknownName: (name: string, known: readonly string[]) => string;
  ambiguousName: (name: string, labels: readonly string[]) => string;
  /** `work` is the work's own words, quoted, here and below. */
  handedOver: (label: string, work: string, reason: string) => string;
  startedHere: (work: string, reason: string) => string;
  /** What the person is asked before anything leaves, or before it costs more than they accepted. */
  terms: (input: { label: string; goal: string; cost: RouteCost; costRises: boolean; files: readonly string[] }) => string;
  termsAsked: (label: string, work: string) => string;
  termsChangedAgain: (label: string) => string;
  notHandedOver: (reason: string) => string;
  /** A file that could not be sent. */
  fileUnknown: (name: string) => string;
  fileChanged: (name: string) => string;
  fileClass: (name: string) => string;
  /** What looks like a password or key is in it, or it is too long for anyone to say. */
  fileSecret: (name: string) => string;
  fileUnchecked: (name: string) => string;
  fileTooLarge: (name: string) => string;
  fileType: (name: string) => string;
  /** A file another machine sent here for its own work. */
  fileOnward: (name: string) => string;
  /** On the machine that would have run it: a task's files did not come, or were not the ones approved. */
  inputsNotTaken: (label: string, work: string, file: string) => string;
  state: (state: TaskState) => string;
  effects: (effects: TaskEffectCounts) => string;
  age: (ms: number) => string;
  /** Where a task is, in one sentence. */
  runsHere: (state: string) => string;
  runsThere: (label: string, state: string) => string;
  runsForThem: (label: string, state: string) => string;
  waitsForTerms: (label: string) => string;
  lastSaid: (label: string, state: string, effects: string, age: string) => string;
  nothingSaidYet: (label: string) => string;
  /** Said when the machine a task runs on stopped answering. */
  wentSilent: (input: { label: string; work: string; last: string }) => string;
  silentTitle: (label: string) => string;
  silentChoices: string;
  answersAgain: (label: string, work: string, last: string) => string;
  reconciled: (label: string, outcome: "succeeded" | "failed" | "cancelled", message: string) => string;
  neverArrived: (label: string) => string;
  noRecordThere: (label: string) => string;
  stillWaitsToSend: (label: string) => string;
  noAnswer: (label: string, last: string) => string;
  stillGoing: (label: string, last: string) => string;
  /** That machine has finished, and its own report has not arrived here yet. */
  reportComing: (label: string, last: string) => string;
  stillUnknownThere: (label: string) => string;
  alreadyEnded: string;
  /** A task this machine does not have. */
  noSuchTask: string;
  /** It could not be started for a reason of the machine's own, which is in its log. */
  couldNotStart: string;
  alreadyStarted: string;
  /** A repeat still depends on evidence from the executor. */
  stopToRepeat: string;
  checkBeforeRepeating: (label: string) => string;
  /** It was stopped, or went on, while its machine was being asked. */
  noLongerWaiting: string;
  /** Asked to stop work on another machine when none is open there. */
  nothingToStop: string;
}

const list = (items: readonly string[], and: string): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1) ?? ""}`;

const VI_STATE: Partial<Record<TaskState, string>> = {
  queued: "đang chờ tới lượt",
  resolving: "đang chuẩn bị",
  waiting_input: "đang chờ bạn trả lời",
  waiting_capability: "đang chờ máy đó sẵn sàng",
  waiting_approval: "đang chờ duyệt",
  dispatched: "sắp chạy",
  running: "đang chạy",
  paused: "đang tạm dừng",
  pause_requested: "đang tạm dừng",
  cancel_requested: "đang dừng",
  verifying: "đang kiểm tra kết quả",
  succeeded: "đã xong",
  failed: "không xong",
  cancelled: "đã dừng",
  uncertain: "chưa rõ kết quả",
  reconciling: "đang đối chiếu kết quả",
};

/** Only the other machine's owner can allow it, and only there: which machine to go to, and what to say. */
const VI_ALLOW = (label: string): string => `Trên ${label}, hãy bảo Clark cho phép máy này chạy việc ở đó, trong những thư mục nào.`;
const EN_ALLOW = (label: string): string => `On ${label}, tell Clark to let this machine run work there, and in which folders.`;

const VI: MeshTexts = {
  chosen: (reason, label, here) => {
    switch (reason) {
      case "NAMED":
        return here ? "Chạy trên máy này vì bạn chọn máy này." : `Chạy trên ${label} vì bạn chọn máy đó.`;
      case "ONLY_CAPABILITY":
        return `Chạy trên ${label} vì chỉ máy đó làm được việc này.`;
      case "ONLY_DATA":
        return `Chạy trên ${label} vì dữ liệu cần dùng nằm ở đó.`;
      case "ONLY_AVAILABLE":
        return `Chạy trên ${label} vì các máy khác lúc này không nhận được việc.`;
      case "STAYS_HERE":
        return "Chạy trên máy này vì ở đây có đủ những gì việc này cần.";
      case "LOWEST_COST":
        return `Chạy trên ${label} vì trong các máy làm được, máy đó tốn ít nhất.`;
    }
  },
  rejected: (code, label, here) => {
    const it = here ? "Máy này" : label;
    switch (code) {
      case "NODE_UNKNOWN":
        return `${it} chưa được ghép với máy này. Mở Cài đặt, mục Thiết bị trên cả hai máy: xác nhận ở máy còn đang chờ, hoặc ghép lại.`;
      case "NOT_ALLOWED":
        return `Chủ của ${label} chưa cho phép máy này giao việc sang đó. ${VI_ALLOW(label)}`;
      case "GRANT_REVOKED":
        return `Quyền giao việc sang ${label} đã bị thu hồi. ${VI_ALLOW(label)}`;
      case "GRANT_EXPIRED":
        return `Quyền giao việc sang ${label} đã hết hạn. ${VI_ALLOW(label)}`;
      case "PROTOCOL_INCOMPATIBLE":
        return `ClarkCant trên ${label} khác phiên bản nên chưa nhận được việc kiểu này; cần cập nhật.`;
      case "CAPABILITY_MISSING":
        return here ? "Máy này không làm được việc này." : `${label} không làm được việc này, hoặc chủ máy đó chưa cho phép.`;
      case "CAPABILITY_NOT_READY":
        return `${it} làm được việc này nhưng lúc này chưa sẵn sàng.`;
      case "DATA_ELSEWHERE":
        return here ? "Máy này không có thư mục việc này cần." : `${label} không có thư mục việc này cần, hoặc chủ máy đó chưa cho phép dùng.`;
      case "DATA_SPLIT":
        return `${it} chỉ có một phần dữ liệu; phần còn lại ở máy khác.`;
      case "DATA_CLASS":
        return `Việc này có thông tin nhạy cảm hơn mức được gửi sang ${label}.`;
      case "DATA_KEPT_HERE":
        return `Bạn đã yêu cầu giữ dữ liệu trên máy này, nên không gửi sang ${label}. Nếu bạn đổi ý, hãy nói: cứ gửi sang ${label}.`;
      case "ARTIFACT_CHANGED":
        return "Tệp cần gửi không còn đúng bản đã được duyệt.";
      case "SUMMARY_STALE":
        return `Những gì ${label} nói về khả năng của nó đã thay đổi; cần hỏi lại trước khi giao việc.`;
      case "TERMS_CHANGED":
        return `Chạy trên ${label} giờ tốn hơn mức bạn đã đồng ý.`;
      case "UNREACHABLE":
        return `${it} không trả lời.`;
      case "AT_CAPACITY":
        return `${it} đang chạy hết mức; hãy thử lại khi máy đó rảnh hơn.`;
      case "ONWARD_ROUTING":
        return "Việc này do một máy khác giao tới, nên không được giao tiếp sang máy thứ ba.";
      case "EARLIER_RUN_UNSETTLED":
        return `Việc này đã được giao cho ${label} và chưa rõ kết quả, nên không chạy lại lần nữa.`;
      case "OTHER_NAMED":
        return `Bạn chọn máy khác, không phải ${here ? "máy này" : label}.`;
      case "NOT_PREFERRED":
        return `${it} cũng làm được, nhưng có lựa chọn phù hợp hơn.`;
    }
  },
  unknownName: (name, known) =>
    known.length === 0
      ? `Máy này chưa ghép với máy nào, nên không tìm thấy “${name}”.`
      : `Không có máy nào đã ghép tên là “${name}”. Các máy đã ghép: ${list(known, "và")}.`,
  ambiguousName: (name, labels) => `Có nhiều máy khớp với “${name}”: ${list(labels, "và")}. Bạn muốn máy nào?`,
  handedOver: (label, work, reason) => `Đã giao việc ${work} cho ${label}. ${reason}`,
  startedHere: (work, reason) => `Đã bắt đầu việc ${work} trên máy này. ${reason}`,
  terms: ({ label, goal, cost, costRises, files }) =>
    `Chạy trên ${label}: ${goal.replace(/[.\s]+$/u, "")}.` +
    (costRises ? (cost === "metered" ? ` ${label} dùng dịch vụ có tính phí.` : ` Chưa biết chạy trên ${label} có tốn phí hay không.`) : "") +
    (files.length === 0 ? "" : ` Gửi sang ${label}: ${list(files, "và")}.`),
  termsAsked: (label, work) => `Việc ${work} cần bạn đồng ý trước khi giao cho ${label}. Chưa có gì được gửi đi.`,
  termsChangedAgain: (label) => `Điều kiện chạy trên ${label} vừa thay đổi so với điều bạn đã đồng ý, nên cần bạn xem lại.`,
  notHandedOver: (reason) => `Chưa giao việc cho máy nào. ${reason}`,
  fileUnknown: (name) => `Cuộc trò chuyện này không có tệp ${name}.`,
  fileChanged: (name) => `Tệp ${name} không còn đúng bản bạn chọn, nên chưa gửi.`,
  fileClass: (name) => `Tệp ${name} nhạy cảm hơn mức được gửi sang máy khác.`,
  fileSecret: (name) => `Tệp ${heldBackText.vi.secret(name)} nên chưa được gửi sang máy khác. Hãy bỏ phần đó, hoặc yêu cầu lại mà không kèm tệp này.`,
  fileUnchecked: (name) => `Tệp ${heldBackText.vi.tooLarge(name)} nên chưa được gửi sang máy khác.`,
  fileTooLarge: (name) => `Tệp ${name} quá lớn để gửi kèm một việc.`,
  fileType: (name) => `Tệp ${name} thuộc loại không gửi được sang máy khác.`,
  fileOnward: (name) => `Tệp ${name} do một máy khác gửi tới cho việc của nó, nên không được gửi tiếp sang máy thứ ba.`,
  inputsNotTaken: (label, work, file) => `Không nhận được tệp “${file}” mà ${label} gửi kèm việc ${work}, nên việc không chạy ở đây. Hãy giao lại việc từ ${label}.`,
  state: (state) => VI_STATE[state] ?? state,
  effects: ({ submitted, confirmed, unknown }) => {
    const parts = [
      ...(submitted === 0 ? [] : [`${String(submitted)} yêu cầu đã gửi ra ngoài và chưa có xác nhận`]),
      ...(confirmed === 0 ? [] : [`${String(confirmed)} yêu cầu đã được xác nhận`]),
      ...(unknown === 0 ? [] : [`${String(unknown)} yêu cầu không rõ đã có hiệu lực hay chưa`]),
    ];
    return list(parts, "và");
  },
  age: (ms) => {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return "vừa xong";
    if (minutes < 60) return `${String(minutes)} phút trước`;
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? `${String(hours)} giờ trước` : `${String(Math.floor(hours / 24))} ngày trước`;
  },
  runsHere: (state) => `Việc này ở trên máy này: ${state}.`,
  runsThere: (label, state) => `Việc này ở trên ${label}: ${state}.`,
  runsForThem: (label, state) => `Việc này chạy trên máy này theo yêu cầu của ${label}: ${state}.`,
  waitsForTerms: (label) => `Việc này chưa chạy ở đâu cả: đang chờ bạn đồng ý trước khi giao cho ${label}.`,
  lastSaid: (label, state, effects, age) => `${label} báo lần cuối ${age}: ${state}${effects === "" ? "" : `, ${effects}`}.`,
  nothingSaidYet: (label) => `${label} chưa báo gì về việc này.`,
  wentSilent: ({ label, work, last }) =>
    `${label} không còn trả lời trong khi giữ việc ${work}. ${last} ` +
    "Tôi không gửi lại việc này và không chuyển nó sang dịch vụ hay máy khác, vì nó có thể đã chạy rồi.",
  silentTitle: (label) => `${label} không còn trả lời`,
  silentChoices: "Bạn có thể đợi máy đó trở lại, bảo tôi hỏi lại nó, hoặc dừng việc.",
  answersAgain: (label, work, last) => `${label} đã trả lời lại về việc ${work}. ${last}`,
  reconciled: (label, outcome, message) =>
    `Đã đối chiếu với ${label}: ${outcome === "succeeded" ? "việc đã xong" : outcome === "failed" ? "việc không xong" : "việc đã dừng"}. ${message}`,
  neverArrived: (label) => `Việc này chưa từng tới ${label}, nên chưa có gì chạy.`,
  noRecordThere: (label) => `${label} không có ghi nhận nào về việc này dù trước đó đã nhận, nên vẫn chưa rõ nó đã chạy hay chưa.`,
  stillWaitsToSend: (label) => `Việc này chưa tới được ${label}; máy này vẫn giữ và sẽ gửi khi máy đó trả lời.`,
  noAnswer: (label, last) => `${label} chưa trả lời. ${last}`,
  stillGoing: (label, last) => `${label} vẫn giữ việc này và sẽ báo khi xong. ${last}`,
  reportComing: (label, last) => `${label} đã kết thúc việc này; báo cáo của nó đang trên đường về. ${last}`,
  stillUnknownThere: (label) => `${label} cũng chưa biết việc này có hiệu lực hay chưa; cần kiểm tra ở nơi nó tác động rồi ghi lại trên máy đó.`,
  alreadyEnded: "Việc này đã kết thúc; không còn gì để đối chiếu.",
  noSuchTask: "Không tìm thấy việc đó trên máy này.",
  couldNotStart: "Máy này không bắt đầu được việc đó, nên chưa có gì chạy.",
  alreadyStarted: "Việc này đã được bắt đầu rồi, nên không bắt đầu lần nữa.",
  stopToRepeat: "Nếu bạn vẫn muốn chạy lại, hãy bảo tôi dừng việc đó trước. Tôi cần máy kia xác nhận đã dừng và chưa gửi yêu cầu nào ra ngoài.",
  checkBeforeRepeating: (label) => `Hãy kiểm tra việc gốc và biên nhận dịch vụ (nếu có) trên ${label}. Khi hai máy kết nối được với nhau, hãy bảo tôi đối chiếu kết quả của việc đó.`,
  noLongerWaiting: "Việc đó không còn chờ được giao nữa, nên không có gì được gửi thêm.",
  nothingToStop: "Không có việc nào trên máy khác để dừng.",
};

const EN_STATE: Partial<Record<TaskState, string>> = {
  queued: "waiting its turn",
  resolving: "getting ready",
  waiting_input: "waiting for your answer",
  waiting_capability: "waiting for that machine to be ready",
  waiting_approval: "waiting for an approval",
  dispatched: "about to run",
  running: "running",
  paused: "paused",
  pause_requested: "pausing",
  cancel_requested: "stopping",
  verifying: "checking the result",
  succeeded: "done",
  failed: "not done",
  cancelled: "stopped",
  uncertain: "outcome not known",
  reconciling: "being checked",
};

const plural = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? "" : "s"}`;

const EN: MeshTexts = {
  chosen: (reason, label, here) => {
    switch (reason) {
      case "NAMED":
        return here ? "It runs on this machine because you chose it." : `It runs on ${label} because you chose it.`;
      case "ONLY_CAPABILITY":
        return `It runs on ${label} because only that machine can do this.`;
      case "ONLY_DATA":
        return `It runs on ${label} because the data it needs is there.`;
      case "ONLY_AVAILABLE":
        return `It runs on ${label} because the other machines cannot take it right now.`;
      case "STAYS_HERE":
        return "It runs on this machine because everything it needs is here.";
      case "LOWEST_COST":
        return `It runs on ${label} because it costs the least of the machines that can do it.`;
    }
  },
  rejected: (code, label, here) => {
    const it = here ? "This machine" : label;
    switch (code) {
      case "NODE_UNKNOWN":
        return `${it} is not paired with this machine. Open Settings, Devices on both computers: confirm on the one still waiting, or pair them again.`;
      case "NOT_ALLOWED":
        return `The owner of ${label} has not allowed this machine to hand it work. ${EN_ALLOW(label)}`;
      case "GRANT_REVOKED":
        return `Permission to hand work to ${label} was withdrawn. ${EN_ALLOW(label)}`;
      case "GRANT_EXPIRED":
        return `Permission to hand work to ${label} has expired. ${EN_ALLOW(label)}`;
      case "PROTOCOL_INCOMPATIBLE":
        return `ClarkCant on ${label} is a different version and cannot take this kind of work yet; it needs updating.`;
      case "CAPABILITY_MISSING":
        return here ? "This machine cannot do this kind of work." : `${label} cannot do this kind of work, or its owner has not allowed it.`;
      case "CAPABILITY_NOT_READY":
        return `${it} can do this kind of work but is not ready right now.`;
      case "DATA_ELSEWHERE":
        return here ? "This machine does not have the folder this needs." : `${label} does not have the folder this needs, or its owner has not allowed it to be used.`;
      case "DATA_SPLIT":
        return `${it} has only part of the data; the rest is on another machine.`;
      case "DATA_CLASS":
        return `This carries information more sensitive than may be sent to ${label}.`;
      case "DATA_KEPT_HERE":
        return `You asked to keep your data on this machine, so nothing is sent to ${label}. If you change your mind, say: you can send it to ${label}.`;
      case "ARTIFACT_CHANGED":
        return "A file to be sent is no longer the version that was approved.";
      case "SUMMARY_STALE":
        return `What ${label} said it can do has changed; it has to be asked again before it is handed work.`;
      case "TERMS_CHANGED":
        return `Running on ${label} now costs more than you agreed to.`;
      case "UNREACHABLE":
        return `${it} is not answering.`;
      case "AT_CAPACITY":
        return `${it} is already running as much as it can; try again when it is less busy.`;
      case "ONWARD_ROUTING":
        return "Another machine handed this work here, so it is not handed on to a third one.";
      case "EARLIER_RUN_UNSETTLED":
        return `This work was already handed to ${label} and how it ended is not known, so it is not run a second time.`;
      case "OTHER_NAMED":
        return `You chose another machine, not ${here ? "this one" : label}.`;
      case "NOT_PREFERRED":
        return `${it} could do it too, but another choice suits it better.`;
    }
  },
  unknownName: (name, known) =>
    known.length === 0
      ? `This machine is not paired with any other, so there is no “${name}”.`
      : `No paired machine is called “${name}”. Paired machines: ${list(known, "and")}.`,
  ambiguousName: (name, labels) => `More than one machine fits “${name}”: ${list(labels, "and")}. Which one do you mean?`,
  handedOver: (label, work, reason) => `Handed ${work} to ${label}. ${reason}`,
  startedHere: (work, reason) => `Started ${work} on this machine. ${reason}`,
  terms: ({ label, goal, cost, costRises, files }) =>
    `Run on ${label}: ${goal.replace(/[.\s]+$/u, "")}.` +
    (costRises ? (cost === "metered" ? ` ${label} uses a service that charges.` : ` Whether running on ${label} costs anything is not known.`) : "") +
    (files.length === 0 ? "" : ` Send to ${label}: ${list(files, "and")}.`),
  termsAsked: (label, work) => `${work} needs your approval before it is handed to ${label}. Nothing has been sent.`,
  termsChangedAgain: (label) => `The terms of running on ${label} just changed from what you approved, so please look again.`,
  notHandedOver: (reason) => `Not handed to any machine. ${reason}`,
  fileUnknown: (name) => `This conversation has no file ${name}.`,
  fileChanged: (name) => `The file ${name} is no longer the version you chose, so it was not sent.`,
  fileClass: (name) => `The file ${name} is more sensitive than may be sent to another machine.`,
  fileSecret: (name) => `The file ${heldBackText.en.secret(name)}, so it was not sent to another machine. Remove that part, or ask again without this file.`,
  fileUnchecked: (name) => `The file ${heldBackText.en.tooLarge(name)}, so it was not sent to another machine.`,
  fileTooLarge: (name) => `The file ${name} is too large to send with a task.`,
  fileType: (name) => `The file ${name} is of a kind that cannot be sent to another machine.`,
  fileOnward: (name) => `Another machine sent the file ${name} here for its own work, so it is not sent on to a third one.`,
  inputsNotTaken: (label, work, file) => `The file “${file}” that ${label} sent with ${work} did not arrive as approved, so it does not run here. Hand the work over again from ${label}.`,
  state: (state) => EN_STATE[state] ?? state,
  effects: ({ submitted, confirmed, unknown }) => {
    const parts = [
      ...(submitted === 0 ? [] : [`${plural(submitted, "request")} sent out and not confirmed`]),
      ...(confirmed === 0 ? [] : [`${plural(confirmed, "request")} confirmed`]),
      ...(unknown === 0 ? [] : [`${plural(unknown, "request")} that may or may not have taken effect`]),
    ];
    return list(parts, "and");
  },
  age: (ms) => {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${plural(minutes, "minute")} ago`;
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? `${plural(hours, "hour")} ago` : `${plural(Math.floor(hours / 24), "day")} ago`;
  },
  runsHere: (state) => `This is on this machine: ${state}.`,
  runsThere: (label, state) => `This is on ${label}: ${state}.`,
  runsForThem: (label, state) => `This runs here for ${label}: ${state}.`,
  waitsForTerms: (label) => `This is not running anywhere yet: it waits for your approval before it is handed to ${label}.`,
  lastSaid: (label, state, effects, age) => `${label} last reported ${age}: ${state}${effects === "" ? "" : `, ${effects}`}.`,
  nothingSaidYet: (label) => `${label} has not said anything about it yet.`,
  wentSilent: ({ label, work, last }) =>
    `${label} stopped answering while it holds ${work}. ${last} ` +
    "I am not sending this work again and not moving it to another service or machine, because it may already have run.",
  silentTitle: (label) => `${label} stopped answering`,
  silentChoices: "You can wait for it to come back, tell me to ask it again, or stop the work.",
  answersAgain: (label, work, last) => `${label} is answering again about ${work}. ${last}`,
  reconciled: (label, outcome, message) =>
    `Checked with ${label}: ${outcome === "succeeded" ? "the work is done" : outcome === "failed" ? "the work was not done" : "the work was stopped"}. ${message}`,
  neverArrived: (label) => `This never reached ${label}, so nothing has run.`,
  noRecordThere: (label) => `${label} has no record of this although it accepted it before, so whether it ran is still not known.`,
  stillWaitsToSend: (label) => `This has not reached ${label} yet; this machine keeps it and sends it when that machine answers.`,
  noAnswer: (label, last) => `${label} is not answering. ${last}`,
  stillGoing: (label, last) => `${label} still holds this and will report when it is done. ${last}`,
  reportComing: (label, last) => `${label} has finished this; its report is on its way. ${last}`,
  stillUnknownThere: (label) => `${label} does not know either whether it took effect; check where it acts, then record it on that machine.`,
  alreadyEnded: "This work has already ended; there is nothing to check.",
  noSuchTask: "That work was not found on this machine.",
  couldNotStart: "This machine could not start it, so nothing has run.",
  alreadyStarted: "This was already started, so it is not started again.",
  stopToRepeat: "If you still want it run again, tell me to stop that work first. I need confirmation that it stopped and sent no external requests.",
  checkBeforeRepeating: (label) => `Check the original task and any service receipts on ${label}. Once the machines can reach each other, ask me to check that task again.`,
  noLongerWaiting: "That work is no longer waiting to be handed over, so nothing more was sent.",
  nothingToStop: "There is no work on another machine to stop.",
};

export function meshTexts(locale: AppIntentLocale): MeshTexts {
  return locale === "en" ? EN : VI;
}
