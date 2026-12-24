import type { HostText } from "./host-text.ts";

/**
 * What this node answers a peer for a reason of its own, and how such an answer from a peer is said to this node's owner.
 *
 * A result carries one sentence and no more: its payload is read strictly, so a node of an earlier version would refuse
 * the whole answer over a field it does not know. The language of the owner at the other end is not known here either.
 * So these few reasons travel as fixed English sentences, and the node that receives one it recognises says it in its
 * own owner's language. Any other sentence is the peer's own words and is shown as it came.
 */
export const PEER_ANSWERS = {
  /** The owner there was asked and said no. */
  declined: "the owner of that machine declined it, so nothing was run",
  /** The owner there was asked and did not answer in time. */
  undecided: "the owner of that machine did not decide in time, so nothing was run",
  /** ClarkCant there went down while the task was open. */
  restarted: "ClarkCant on that machine restarted before it ended, so its result is not known; it does not run again by itself",
  /** The work was not taken: the owner there allows this machine none. */
  notAllowed: "this node's owner has not allowed that peer to run tasks here",
  revoked: "the grant this hand-over names was revoked",
  expired: "the grant this hand-over names has expired",
  /** What the work would touch is not among the folders its owner allows. The folder's path stands before it. */
  outside: "grant does not include the requested resource",
  /** A request in a form that build does not know. */
  unreadable: "the hand-over is not one this node can read",
  /** Stopped as asked, before anything ran or while nothing did. */
  stopped: "stopped on request",
  stoppedEarly: "stopped before it was started",
} as const;

export type PeerAnswer = keyof typeof PEER_ANSWERS;

const KNOWN = new Map<string, PeerAnswer>([
  ...(Object.keys(PEER_ANSWERS) as PeerAnswer[]).map((answer): [string, PeerAnswer] => [PEER_ANSWERS[answer], answer]),
  // As nodes of earlier versions send them, which was in Vietnamese whoever read it.
  ["chủ máy đã từ chối việc cần duyệt, nên không có gì được chạy", "declined"],
  ["yêu cầu duyệt đã hết hạn mà chủ máy chưa quyết định, nên không có gì được chạy", "undecided"],
  ["Node chạy việc này đã khởi động lại giữa chừng, nên kết quả chưa rõ; nó sẽ không tự chạy lại.", "restarted"],
  ["đã dừng theo yêu cầu", "stopped"],
  ["stopped before a worker was started for it", "stoppedEarly"],
  ["this node holds no grant from that peer under that id", "notAllowed"],
]);

/** The opening of an answer about a README that got pictures there: a draft on this branch, and nothing applied. */
export const readmeDraftAnswer = (branch: string): string =>
  `This is a draft and is not applied: the original README.md there is unchanged, and the edit is in a separate checkout on branch ${branch}. ` +
  "It was not previewed at 390 and 1280 px and has no one-time Undo.";
/** Why a file a run wrote stayed on the machine that ran it, as it travels. Each says one amount or type at most. */
export const KEPT_BECAUSE = {
  tooMany: (most: string) => `more than ${most} files`,
  type: (type: string) => `files of type ${type} are not sent back`,
  tooLarge: (bytes: string) => `larger than ${bytes} bytes`,
  unreadable: () => "could no longer be read",
  changed: () => "changed after the task wrote it",
  overTotal: (bytes: string) => `over ${bytes} bytes for the whole task`,
} as const satisfies Record<string, (value: string) => string>;
/** The same reasons, in the words of the owner who reads them. */
export type KeptBecause = Record<keyof typeof KEPT_BECAUSE, (value: string) => string>;

/** The reasons that carry one number, as they travel. */
export const runsUsedUp = (runs: number): string => `the grant this hand-over names allows ${String(runs)} run(s), and they are used up`;
const RUNS_USED_UP = /^the grant this hand-over names allows (\d{1,9}) run\(s\), and they are used up$/u;
const NOT_READY = /^this node cannot run [\w.@-]{1,200} right now$/u;

const KEPT = " Not sent back: ";
/** Added to an answer about files that stayed: which and why, or that the owner there lets none go. */
export const keptFiles = (files: readonly string[]): string => `${KEPT}${files.join("; ")}.`;
export const NO_FILES_ALLOWED = " The files it wrote stay on that machine: its owner has not let any be sent back.";

/** A peer's answer as this node's owner reads it. */
export function peerAnswerText(message: string, say: HostText): string {
  const branch = /^This is a draft and is not applied: .{1,200} on branch ([\w./-]{1,200})\. /u.exec(message)?.[1];
  const draft = branch === undefined ? undefined : readmeDraftAnswer(branch);
  // What follows the opening is what the worker there said, as it came, and what became of its files.
  if (branch !== undefined && draft !== undefined && message.startsWith(draft)) return say.tasks.readmeDraftOnly(branch) + peerAnswerText(message.slice(draft.length), say);
  const known = KNOWN.get(message);
  if (known !== undefined) return say.delegation.peerAnswers[known];
  if (message.endsWith(`: ${PEER_ANSWERS.outside}`)) return say.delegation.peerAnswers.outside;
  if (NOT_READY.test(message)) return say.delegation.peerNotReady;
  const runs = RUNS_USED_UP.exec(message)?.[1];
  if (runs !== undefined) return say.delegation.peerRunsUsedUp(Number(runs));
  if (message.endsWith(NO_FILES_ALLOWED)) return `${message.slice(0, -NO_FILES_ALLOWED.length)} ${say.delegation.filesStayThere}`;
  const at = message.lastIndexOf(KEPT);
  if (at < 0) return message;
  let files = message.slice(at + KEPT.length);
  for (const why of Object.keys(KEPT_BECAUSE) as (keyof KeptBecause)[]) {
    const [before = "", after = ""] = KEPT_BECAUSE[why]("|").split("|");
    // Only where a reason stands, at the end of one file's entry: a name with such words in it stays as it is.
    files = files.replace(new RegExp(`\\(${before}([^()]*)${after}\\)(?=; |\\.$)`, "gu"), (_, value: string) => `(${say.delegation.keptBecause[why](value)})`);
  }
  return `${message.slice(0, at)} ${say.delegation.keptThere(files)}`;
}
