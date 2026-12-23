/**
 * Whether a spoken answer meant yes or no.
 *
 * A keyword match rather than a model call, and deliberately so: this decides whether a command runs on the
 * machine, and a decision that a provider could paraphrase is a decision nobody can predict. Only recognised
 * words decide anything - anything else is not guessed at, and the session asks again, which is the honest
 * response to a mumble about something that is going to run.
 *
 * Both accented and unaccented spellings are listed because speech transcription is inconsistent about marks.
 *
 * An allow-list, never a search: the sentence is normalised (NFC, lower case) and split on anything that is not a
 * letter or a digit, and it decides only when every word belongs to a grant phrase, a refusal phrase or a filler such as
 * "please" or "nhé". A sentence with any other word - "not ok", "is it ok", "chưa được", "ừ, để tui nghĩ đã" - decides
 * nothing, because the word that was not understood may be the one that reverses it. So does a question, and so does a
 * sentence that says both yes and no ("yes, don't", "không sao, làm đi"). Searching for a yes inside a sentence read
 * "từ từ đã" as a yes because "từ" contains "ừ", and whole-word search still read "not ok" as one.
 */
export function interpretDecision(text: string): "granted" | "denied" | undefined {
  const normalised = text.normalize("NFC").toLowerCase();
  if (/[?？‽]/u.test(normalised)) return undefined;
  const words = normalised.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word !== "");
  let granted = false;
  let denied = false;
  for (let at = 0; at < words.length; ) {
    const match = DECISION_PHRASES.find(({ words: wanted }) => wanted.every((word, offset) => words[at + offset] === word));
    if (match === undefined) return undefined;
    if (match.kind === "granted") granted = true;
    if (match.kind === "denied") denied = true;
    at += match.words.length;
  }
  if (granted === denied) return undefined;
  return granted ? "granted" : "denied";
}

const GRANTED_PHRASES = [
  "đồng ý",
  "dong y",
  "cho phép",
  "cho phep",
  "duyệt",
  "duyet",
  "được",
  "duoc",
  "ừ",
  "vâng",
  "vang",
  "dạ",
  "có",
  "co",
  "chạy đi",
  "chay di",
  "làm đi",
  "lam di",
  "tiến hành",
  "tien hanh",
  "ok",
  "okay",
  "yes",
  "yeah",
  "yep",
  "sure",
  "go ahead",
  "do it",
  "approve",
  "approved",
];
const DENIED_PHRASES = [
  "không được",
  "khong duoc",
  "không đồng ý",
  "khong dong y",
  "không cho phép",
  "dạ không",
  "vâng không",
  "khong cho phep",
  "không",
  "khong",
  "đừng làm",
  "đừng chạy",
  "đừng",
  "thôi",
  "thoi",
  "từ chối",
  "tu choi",
  "hủy",
  "huy",
  "khỏi",
  "khoi",
  "khoan",
  "no",
  "nope",
  "cancel",
  "stop",
  "don t do it",
  "don t",
  "dont",
  "refuse",
  "deny",
];
/** No "à": a sentence ending in it ("được à", "ok à") asks, it does not answer. */
const FILLER_PHRASES = ["please", "thanks", "thank you", "now", "nhé", "nhe", "nha", "đi", "di", "luôn", "luon", "rồi", "roi", "ạ", "ơi"];
/** Longest phrase first, so "không được" is read as one refusal rather than a refusal and a grant. */
const DECISION_PHRASES = [
  ...GRANTED_PHRASES.map((phrase) => ({ phrase, kind: "granted" as const })),
  ...DENIED_PHRASES.map((phrase) => ({ phrase, kind: "denied" as const })),
  ...FILLER_PHRASES.map((phrase) => ({ phrase, kind: "filler" as const })),
]
  .map(({ phrase, kind }) => ({ words: phrase.normalize("NFC").split(" "), kind }))
  .sort((left, right) => right.words.length - left.words.length);
