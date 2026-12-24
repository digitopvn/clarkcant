import { foldRecallText, splitTurnVerb } from "@clarkcant/contracts";

/**
 * Whether a sentence that points at something only talks about it.
 *
 * "Cái này khó thật" with an item selected says what is hard and asks for nothing, so Clark is told what "cái này" is and
 * may answer with anything. "Tóm tắt cái này" is about exactly that item. The words below are the ones that ask; a
 * request they do not know is still carried out on what was pointed at, because the note for a remark says that too.
 */

const list = (words: string): string[] => words.split(",").map((word) => word.trim());
const ASKING = list(
  "gì, sao, nào, ai, đâu, bao nhiêu, bao giờ, phải không, giúp, hãy, làm ơn, vui lòng, cho tôi, cho mình, cho tui, cần, nên, muốn, " +
    "làm lại, in ra, sửa, xóa, xoá, bỏ, gỡ, đóng, gom, gộp, so sánh, đối chiếu, tóm tắt, rút gọn, giải thích, phân tích, dịch, đọc, viết, gửi, lưu, tạo, đổi, thêm, bớt, chuyển, tải, xuất, cắt, ghép, sắp xếp, tìm, kiểm tra, tính, vẽ, dừng, chép, chia sẻ, đăng, kể, trả lời, nhắc, điền, cập nhật, thay, mô tả, liệt kê, đếm, " +
    "what, why, how, which, who, whose, where, please, can you, could you, would you, let s, want, need, should, must, " +
    "fix, delete, remove, open, close, group, compare, summarize, summarise, explain, describe, analyze, analyse, translate, write, send, save, create, make, change, add, move, put, export, download, crop, merge, sort, find, check, calculate, draw, stop, copy, share, show, tell, answer, update, replace, rename, convert, turn, resize, shorten, edit, rewrite, draft, review",
);
/** These ask where a sentence begins. Further in, "in" is an English word and "chạy" says how something runs. */
const ASKING_AT_START = list(
  "in cái, in ảnh, in hình, in tệp, in trang, in nó, in mấy, in hai, in số, chạy cái, chạy lại, chạy thử, gọi, thử, lặp lại, hoàn tác, phóng to, thu nhỏ, xoay, ghim, tô, tách, nối, đánh dấu, gắn, đặt cái, đặt nó",
);
const LEADING_IN = list("rồi, và, giờ, thôi, ok, okay, and, then, now, just");
/** An English verb said straight before the thing: "print this", but not "print quality". */
const DO_THIS = "(?:print|email|mail|redo|undo|repeat|retry|run|test|try|call|pin|mark|highlight|rotate|zoom|enlarge|duplicate|combine|split|post|publish|upload|reply|forward|order|book|schedule)" +
  " (?:this|that|these|those|it|them|the|all|both|number|in on|to)";
/** Only at the end of what is said do these ask. */
const ASKING_LAST = list("không, chưa, hả, à, đi, nhé, nha");
/** An English question that begins with its verb. */
const ASKING_FIRST = /^ (?:is|are|was|were|does|do|did|can|could|will|would|has|have) /;

const asking = (written: (word: string) => string): RegExp => {
  const any = (words: readonly string[]): string => words.map(written).join("|");
  return new RegExp(` (?:(?:${any(ASKING)}) |(?:${any(ASKING_LAST)}) $)|^ (?:(?:${any(LEADING_IN)}) )*(?:${any(ASKING_AT_START)}|${DO_THIS}) `);
};
const MARKED = asking((word) => word);
const UNMARKED = asking(foldRecallText);

export function asksForNothing(text: string): boolean {
  if (text.includes("?") || splitTurnVerb(text).verb !== null) return false;
  return text.split(/[,.;:!\n]+/).every((part) => {
    const words = ` ${part.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim()} `;
    return !ASKING_FIRST.test(words) && !(words.trim() === foldRecallText(part) ? UNMARKED : MARKED).test(words);
  });
}
