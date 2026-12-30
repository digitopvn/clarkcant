import type { TurnPlace, TurnVerb } from "./turn-words.ts";
import { phrases } from "./word-tokens.ts";

/** The words `turn-words.ts` reads by, both languages in one list because people mix them. */

const every = (...parts: readonly (readonly string[])[]): string[][] =>
  phrases(parts.reduce<string[]>((made, part) => made.flatMap((before) => part.map((word) => `${before} ${word}`)), [""]).join(","));

/** A place on the screen. A corner is two of them: "góc trên bên phải", "in the top left corner". */
export interface PlacePhrase {
  place: TurnPlace;
  corner?: "left" | "right";
  among: readonly string[][];
}

const LEFT = ["trái"];
const RIGHT = ["phải"];
const TOP = ["trên", "trên cùng"];
const BOTTOM = ["dưới", "dưới cùng"];
const corner = (place: "top" | "bottom", side: "left" | "right"): PlacePhrase => {
  const [down, across] = [place === "top" ? TOP : BOTTOM, side === "left" ? LEFT : RIGHT];
  const among = [
    ...every(["", "ở", "góc", "ở góc", "phía", "ở phía", "bên", "ở bên"], down, ["bên", "góc", "góc bên", "phía", "phía bên"], across),
    ...every(["góc", "ở góc"], down, across),
    ...every(["góc", "ở góc", "góc bên", "ở góc bên", "bên", "ở bên", "phía"], across, ["", "phía", "bên", "ở", "ở phía"], down),
    ...every(["in the", "at the", "on the"], place === "top" ? ["top", "upper"] : ["bottom", "lower"], [side], ["", "corner", "hand corner"]),
  ];
  return { place, corner: side, among: among.sort((a, b) => b.length - a.length) };
};

/** Corners first: "ở trên bên phải" is one place and not what is at the top. */
export const PLACES: readonly PlacePhrase[] = [
  corner("top", "left"),
  corner("top", "right"),
  corner("bottom", "left"),
  corner("bottom", "right"),
  { place: "left", among: phrases("ngoài cùng bên trái, bên trái ngoài cùng, bên trái cùng, nằm bên trái, ở bên trái, bên trái, phía trái, bên tay trái, on the far left, on the left side, on the left, on left, at the left") },
  { place: "right", among: phrases("ngoài cùng bên phải, bên phải ngoài cùng, bên phải cùng, nằm bên phải, ở bên phải, bên phải, phía phải, bên tay phải, on the far right, on the right side, on the right, on right, at the right") },
  { place: "top", among: phrases("ở trên cùng, trên cùng, ở phía trên, phía trên, ở bên trên, bên trên, ở trên, at the very top, at the top, on the top, on top") },
  { place: "bottom", among: phrases("ở dưới cùng, dưới cùng, ở phía dưới, phía dưới, ở bên dưới, bên dưới, ở dưới, at the very bottom, at the bottom, on the bottom") },
  { place: "middle", among: phrases("ở chính giữa, chính giữa, nằm giữa, ở giữa, in the middle, in the center, in the centre") },
];

/** Where something stands seen from another thing, which is named straight after: "ngay dưới ảnh núi", "next to the budget". */
export const BESIDE: readonly { place: Exclude<TurnPlace, "middle"> | null; among: readonly string[][] }[] = [
  { place: "left", among: phrases("ngay bên trái, to the left of, on the left of, left of, just left of") },
  { place: "right", among: phrases("ngay bên phải, to the right of, on the right of, right of, just right of") },
  { place: "top", among: phrases("ngay phía trên, ngay bên trên, ngay trên, right above, just above, above, on top of") },
  { place: "bottom", among: phrases("ngay phía dưới, ngay bên dưới, ngay dưới, nằm dưới, right below, just below, below, underneath, beneath, under") },
  { place: null, among: phrases("ngay bên cạnh, ở bên cạnh, nằm bên cạnh, bên cạnh, ngay cạnh, ở cạnh, nằm cạnh, sát bên, ngay sát, kế bên, right next to, next to, beside, right beside") },
];
/** The words of a place that go on in English only with "of", which is one of the phrases above. */
export const ENGLISH_PLACE = new Set(["on", "at", "in"]);
export const OF_IT = phrases("của, so với");

/** English puts the place in front: "the left one", "the top photo". */
export const PLACED_FIRST: Readonly<Record<string, TurnPlace>> = {
  left: "left", leftmost: "left", right: "right", rightmost: "right", top: "top", topmost: "top", upper: "top", bottom: "bottom", lower: "bottom", middle: "middle",
};
export const BEFORE = phrases(
  "lúc nãy, hồi nãy, ban nãy, vừa nãy, khi nãy, vừa rồi, trước đó, trước, vừa xem, vừa mở, mới xem, mới mở, xem lúc nãy, xem hồi nãy, mở lúc nãy, mở hồi nãy, xem vừa rồi, mở vừa rồi, " +
    "from before, from earlier, from just now, before, earlier, just now, i was looking at, i just had open, i just opened, i just closed",
);
export const BEFORE_FIRST = new Set(["previous", "earlier", "last"]);
export const POINTING = ["này", "đó", "kia", "ấy"] as const;
/** Before a pointing word these make it a time: "lịch tuần này", "hôm đó", and "hôm nay", which without marks ends the same. */
export const TIMES = ["hôm", "ngày", "đêm", "sáng", "trưa", "chiều", "tối", "năm", "tuần", "tháng", "quý", "lúc", "lần", "dạo", "khi", "hồi", "giờ", "phút", "mùa"] as const;
export const POINTING_FIRST = new Set(["this", "that", "these", "those"]);
/** What is left when the one in hand is taken away. */
export const REMAINING = phrases("còn lại");
export const CLASSIFIERS = ["cái", "mục", "tấm", "bức", "chiếc", "thẻ", "món", "ô", "one", "ones", "item", "items", "thing", "things", "card", "cards"] as const;
export const MANY = ["mấy", "những", "các", "these", "those"] as const;

/** What came before is taken back and what follows is meant. */
export const CORRECTED = phrases(
  "à không, a không, ủa không, à nhầm, à lộn, nhầm rồi, lộn rồi, ý quên, ý tôi là, ý mình là, ý tui là, ý em là, ý anh là, ý chị là, ý là, " +
    "no wait, no no, no i mean, sorry i mean, i mean, wait no, scratch that, actually no, or rather",
);
/** These only when the thing that is meant instead follows at once: on their own they say other things too. */
export const CORRECTED_BY = phrases("không phải, không, nhầm, lộn, xin lỗi, no, not that, sorry, actually, wait");
/** What follows is not meant. */
export const LEFT_ASIDE = phrases("chứ không phải là, chứ không phải, không phải là, không phải, chứ không lấy, không lấy, chứ đừng, and not, but not, not, instead of, rather than, thay vì");
export const RATHER = phrases("mà là, mà, but, but rather");
/** At the end of a request: it is taken back whole. */
export const WITHDRAWN = phrases(
  "thôi khỏi, thôi đừng, thôi không, thôi bỏ qua, thôi bỏ đi, à thôi, khỏi, khỏi cần, đừng, bỏ qua đi, hủy, hủy đi, huỷ, huỷ đi, không cần nữa, không cần đâu, " +
    "nhầm, lộn, never mind, nevermind, forget it, forget about it, scratch that, cancel, cancel that, actually no, actually don t, actually do not, actually dont, no don t, don t, do not, dont",
);
/** Said after something was done, these take it back. "Không" and "thôi" alone are not among them: they also say it is fine. */
export const UNDOING = phrases(
  "hoàn tác, hoàn tác đi, hoàn tác lại, trả lại như cũ, trả lại, để lại như cũ, khôi phục, khôi phục lại, lấy lại, à thôi, thôi khỏi, thôi đừng, đừng, à nhầm, nhầm, nhầm rồi, lộn rồi, à lộn, " +
    "undo, undo that, undo it, undo this, put it back, put that back, bring it back, bring that back, restore it, restore that, never mind, nevermind, scratch that, cancel that, wait no, no don t, don t, no wait",
);
export const BRINGING_BACK = phrases("mở lại, thêm lại, đưa lại, đặt lại, cho lại, open, reopen, bring back, put back, get back, restore, undelete");
/** What these are said of: what was just done, and not another thing. */
export const JUST_DONE = phrases("cái vừa xóa, cái vừa xoá, cái vừa bỏ, cái mình vừa xóa, cái mình vừa xoá, cái tôi vừa xóa, cái tôi vừa xoá, cái tui vừa xóa, cái tui vừa xoá, cái vừa rồi, cái đó, việc vừa rồi, lúc nãy, nó, what i just deleted, the one i just deleted, that one, that, it");

/** Before a verb these refuse it. */
export const REFUSING = phrases("đừng có, đừng, chớ, khoan hãy, khoan đã, khoan, khỏi cần, khỏi, không cần, không được, không nên, không, chưa, don t, dont, do not, never, no need to, not");
export const JOINS = ["và", "với", "cùng", "and", "with"] as const;

export const VERBS: readonly (readonly [TurnVerb, string[][]])[] = [
  ["remove", phrases("xóa bỏ, xoá bỏ, xóa, xoá, gỡ bỏ, gỡ, loại bỏ, dẹp bỏ, dẹp, bỏ, delete, remove, take away, get rid of")],
  ["open", phrases("mở to, mở ra, mở, phóng to, cho tôi xem, cho mình xem, cho tui xem, cho xem, xem, coi, open up, open, show me, show, zoom in on, focus on, go to, bring up, pull up")],
  ["select", phrases("chọn lấy, chọn, select, pick, choose")],
  ["group", phrases("gom nhóm, gom, nhóm, gộp, group")],
];
/** These begin like one of the verbs above and mean something else: "gỡ lỗi cái này" is not taking it away. */
export const OTHER_VERBS = phrases("bỏ qua, bỏ dở, bỏ phiếu, bỏ vào, bỏ lên, gỡ lỗi, gỡ rối, mở rộng, mở khóa, mở khoá, mở đầu, xem xét, xem như, pick up, show up, open source");
/** Said around the thing instead of before it: "take this off the canvas", "đưa cái này ra khỏi canvas". */
export const VERBS_AROUND: readonly { verb: TurnVerb; before: readonly string[][]; after: readonly string[][] }[] = [
  { verb: "remove", before: phrases("lấy, đưa, đem, cất, chuyển"), after: phrases("ra khỏi canvas, khỏi canvas") },
  { verb: "remove", before: phrases("take, get, move"), after: phrases("off the canvas, off of the canvas, off canvas, off") },
  { verb: "remove", before: phrases("take"), after: phrases("away, down") },
  { verb: "group", before: phrases("xếp, đặt, để, đưa"), after: phrases("vào cùng một nhóm, vào một nhóm, vào chung một nhóm, thành một nhóm, thành nhóm") },
  { verb: "group", before: phrases("put"), after: phrases("into one group, into a group, in one group, in a group, together") },
];

/**
 * What a hand does to a thing on the canvas and only Clark can be asked for in words. Straight after one of these "nó",
 * "this" and "nhóm này" are things on the screen. "Đẩy nó lên", "push it" and "chuyển nó sang tiếng Anh" are not here:
 * they are said as often of other things.
 */
export const HANDLING = phrases("đổi tên cho, đổi tên, đặt tên cho, đặt tên, đặt lại tên cho, dời, di chuyển, kéo, ghim, bỏ ghim, gỡ ghim, thu nhỏ, rename, name, move, drag, pin, unpin, resize, enlarge, shrink, ungroup");
/** These only when a size follows what they are said of: "làm nó to hơn", "make this bigger". */
export const MAKING = phrases("làm cho, làm, cho, make");
export const SIZES = phrases("to, lớn, bự, nhỏ, bé, rộng, big, bigger, larger, small, smaller, wider, twice as big, half as big");
/** The thing in hand, said in ways that are too common to be read anywhere else. */
export const IN_HAND: readonly { count: number | null; among: readonly string[][] }[] = [
  { count: 1, among: phrases("nó, it, this, that") },
  {
    count: null,
    among: phrases(
      "chúng, chúng nó, tụi nó, them, these, those, nhóm này, nhóm đó, nhóm kia, this group, that group, " +
        "các mục đang chọn, những mục đang chọn, mấy mục đang chọn, mục đang chọn, những cái đang chọn, mấy cái đang chọn, cái đang chọn, những gì đang chọn, the selected ones, the selected items, the selected things, the selected one, the selection, what i selected",
    ),
  },
];

/** Who is spoken to. As the first word only before a verb: without its mark "ảnh" is also written "anh". */
export const SPOKEN_TO = phrases("em, anh, chị, bạn, bác, chú, cô");
export const HESITATIONS = phrases("à, ờ, ừ, ừm, ờm, ơ, ủa, um, uh, er, hmm, hm, ok, okay, oke, ô kê, well");
export const POLITE_BEFORE = [
  ...phrases(
    "clark ơi, này clark, hey clark, ok clark, okay clark, clark, bạn ơi, em ơi, anh ơi, bạn, hãy, giúp tôi, giúp mình, giúp tui, giúp anh, giúp chị, giúp em, làm ơn, vui lòng, nhờ bạn, nhờ em, được rồi, vậy thì, vậy, thế thì, thế, bây giờ, giờ, rồi, " +
      "tôi muốn, mình muốn, tui muốn, em muốn, anh muốn, chị muốn, tôi cần, mình cần, tui cần, bạn có thể, có thể, " +
      "please, can you, could you, would you, will you, can we, i want to, i want you to, i d like to, i d like you to, i need to, i need you to, let s, lets, just, go ahead and, all right, alright, so, now, then",
  ),
  ...HESITATIONS,
].sort((a, b) => b.length - a.length);
export const POLITE_AFTER = [
  ...phrases(
    "được không, được chứ, đi nhé, đi nha, đi, nhé, nha, nhá, ạ, cơ, cơ mà, mới đúng, mới phải, với, với nhé, với nha, luôn, luôn đi, luôn nhé, ngay, ngay đi, ngay bây giờ, liền, lại, ra, thôi, please, for me, now, right now, right away, immediately, thanks, thank you, cảm ơn, cám ơn, cảm ơn nhé, " +
      "khỏi canvas, trên canvas, trong canvas, ra khỏi canvas, off the canvas, from the canvas, on the canvas, on canvas, thành một nhóm, thành nhóm, vào một nhóm, vào cùng một nhóm, lại với nhau, với nhau, into a group, into one group, together",
  ),
  ...every(["giúp", "giùm", "dùm", "hộ", "cho"], ["tôi", "mình", "tui", "tớ", "em", "anh", "chị", "cô", "chú", "bác"]),
  ...every(["đi", "nhé", "nha", "với"], ["em", "anh", "chị", "bạn", "clark"]),
  ...phrases("giúp, giùm, dùm, hộ, clark, clark ơi, em, em ơi, bạn, bạn ơi"),
  // Last in a sentence these are no hesitation: "nine as well", and "bạn xóa ảnh biển à?" asks whether it was done.
  ...HESITATIONS.filter(([word]) => word !== "well" && word !== "à"),
].sort((a, b) => b.length - a.length);
/** At the end these ask whether it can be done, so what stands before them is no request. */
export const ASKED_LAST = phrases("được không, được chứ");
export const ARTICLES = new Set(["the", "a", "cả", "both", "all", "of"]);

/** The one in hand, or both or all of them, when that is all that was named: "xóa nó", "delete both". */
export const IT: readonly { count: number | null; among: readonly string[][] }[] = [
  { count: 1, among: phrases("nó, này, đây, it") },
  { count: 2, among: phrases("cả hai, cả hai cái, cả 2, cả 2 cái, hai cái, both, both of them, both of the two, the two, the two of them") },
  { count: null, among: phrases("chúng, chúng nó, tụi nó, them") },
];
export const ALL_OF = phrases("tất cả các, tất cả những, tất cả, toàn bộ, mọi, hết, hết các, hết mấy, all the, all of the, all my, all, every");
/** Which one in the order they stand in, or `-1` for the last. Said after the thing in Vietnamese and before it in English. */
export const ENDS_FIRST = phrases("đầu tiên, thứ nhất, đầu");
export const ENDS_LAST = phrases("cuối cùng, cuối, chót, sau cùng");
export const NTH_FIRST: Readonly<Record<string, number>> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
export const NTH_AFTER: Readonly<Record<string, number>> = { nhì: 2, hai: 2, ba: 3, tư: 4, bốn: 4, năm: 5, sáu: 6, bảy: 7, bẩy: 7, tám: 8, chín: 9, mười: 10 };
export const LARGEST = phrases("to nhất, lớn nhất, bự nhất, to hơn, lớn hơn, bự hơn");
export const SMALLEST = phrases("nhỏ nhất, bé nhất, nhỏ hơn, bé hơn");
export const LARGEST_FIRST = new Set(["biggest", "largest", "bigger", "larger"]);
export const SMALLEST_FIRST = new Set(["smallest", "tiniest", "smaller"]);
