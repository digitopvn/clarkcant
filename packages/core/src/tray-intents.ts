import { foldRecallText, TRAY_ITEMS_MAX, type AppIntent, type AppIntentLocale } from "@clarkcant/contracts";

/**
 * What a sentence or a `/tray` command asks of the context tray.
 *
 * Every shape is a whole sentence, and most of them are ordinary words: "bỏ ảnh thứ hai" can as well be about the
 * picture in a document. So they are commands only while the page says its tray holds something. A sentence that names
 * the tray is one either way, and is answered when the tray is empty.
 */

type TrayIntent = Extract<AppIntent["kind"], `tray.${string}`>;
export type TrayMatch = { kind: "intent"; intent: AppIntent } | { kind: "refused"; say: string };

const words = (list: string): ReadonlySet<string> => new Set(list.split("|"));

const POLITE_BEFORE = /^(?:(?:clark oi|clark|nay clark|hey clark|please|giup toi|hay|lam on|can you|could you) )+/;
const POLITE = /(?: (?:giup toi|cho toi|di|nhe|nha|please|for me))+$/;
/** "… khỏi khay", "… from the tray": the tray is named. */
const NAMED = / (?:(?:ra )?khoi khay|trong khay|o khay|cua khay|vao khay|out of the tray|from the tray|off the tray|in the tray|to the tray|in my tray|from my tray)$/;
const TO_MESSAGE = / (?:vao tin nhan(?: nay)?|to (?:my|the|this) message|with (?:my|the|this) message)$/;

const ALL = words(
  "het|tat ca|toan bo|het anh|tat ca anh|het cac anh|tat ca cac anh|het cac anh nay|tat ca cac anh nay|tat ca may anh nay|may anh nay|may tam nay|may cai nay|may muc nay|may tep nay|nhung anh nay|nhung cai nay|nhung muc nay|cac anh nay|cac muc nay|" +
    "all|all of them|all of these|them|them all|these|everything|it all|all the pictures|all pictures|these pictures|these images|these files|these screenshots|these photos|those",
);

const ENGLISH = /^(?:unpin|pin|attach|take out|remove|drop|delete|leave out|get rid of|don t use|do not use) /;

/** The openings, longest first where one begins another: "bỏ ghim ảnh 2" unpins, it does not take a thing called "ghim" out. */
const VERBS: readonly (readonly [TrayIntent, RegExp])[] = [
  ["tray.unpin", /^(?:bo ghim|go ghim|thoi ghim|unpin) (.+)$/],
  ["tray.pin", /^(?:ghim|pin) (.+)$/],
  ["tray.attach", /^(?:dinh kem|gui kem|attach) (.+)$/],
  ["tray.remove", /^(?:bo ra|bo|xoa|go|loai|lay ra|dung dung|take out|remove|drop|delete|leave out|get rid of|don t use|do not use) (.+)$/],
];

/** "Keep the first one" answers a question of Clark's more often than it is about the tray, so it is only when the tray is named. */
const KEEP = /^(?:giu lai|giu|keep) (?=.)/;

/** Whole sentences that name the tray itself, so they never depend on what is in it. */
const CLEAR_TRAY = words(
  "don khay|don trong khay|xoa khay|xoa het khay|xoa sach khay|lam trong khay|bo het khoi khay|clear the tray|clear tray|clear my tray|empty the tray|empty my tray|empty tray",
);
const CLEAR = words("clear all|clear them all|clear everything|clear these");

const ORDINALS: Readonly<Record<string, number>> = {
  "dau tien": 1, dau: 1, "thu nhat": 1, "thu hai": 2, "thu nhi": 2, "thu ba": 3, "thu tu": 4, "thu bon": 4,
  "thu nam": 5, "thu sau": 6, "thu bay": 7, "thu tam": 8, "thu chin": 9, "thu muoi": 10,
  cuoi: -1, "cuoi cung": -1, "sau cung": -1,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1,
};
const NUMBERS: Readonly<Record<string, number>> = {
  mot: 1, hai: 2, ba: 3, bon: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const PICTURE = "(?:tam anh|tam hinh|buc anh|buc hinh|hinh anh|anh chup|anh|hinh|tam|picture|image|photo|screenshot)";
const ITEM = "(?:muc|cai|tep|file|doan chu|item|thing|one|text)";
/** "ảnh thứ hai", "mục số 2", "picture 2". */
const NAME_FIRST = new RegExp(`^(?:(${PICTURE})|${ITEM}) (?:so |number |no )?(.+)$`);
/** "the second picture", "2nd one", "the last". */
const PLACE_FIRST = new RegExp(`^(?:the )?(\\S+)(?: (?:(${PICTURE})|${ITEM}))?$`);

const own = <Value>(table: Readonly<Record<string, Value>>, key: string): Value | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * How the words that fold onto a command's are written with their marks: "bỏ anh Hai", "bỏ ảnh sau" and "bỏ hình nấm" are
 * about a person, the next picture and a mushroom, and none of them about a place in the tray. "Đúng, dùng ảnh 2" agrees to it.
 */
const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  anh: ["ảnh"], hinh: ["hình"], tam: ["tấm", "tám"], buc: ["bức"], muc: ["mục"], cai: ["cái"], tep: ["tệp"], thu: ["thứ"], so: ["số"],
  dau: ["đầu"], tien: ["tiên"], cuoi: ["cuối"], nhat: ["nhất"], nhi: ["nhì"], ba: ["ba"], tu: ["tư"], bon: ["bốn"], nam: ["năm"], sau: ["sáu"],
  bay: ["bảy"], chin: ["chín"], muoi: ["mười"], mot: ["một"], bo: ["bỏ", "bộ"], go: ["gỡ"], loai: ["loại"], het: ["hết"],
  dung: ["đừng", "dừng", "dùng"],
};

/** Whether a sentence written with its marks has one of these words with other marks, which makes it another word. */
function saysAnotherWord(text: string): boolean {
  const written = text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const folded = written.map(foldRecallText);
  if (written.every((word, index) => word === folded[index])) return false;
  return written.some((word, index) => {
    const right = own(WRITTEN, folded[index] ?? "");
    return right !== undefined && !right.includes(word) && !(word === "sau" && folded[index + 1] === "cung");
  });
}

function numberOf(said: string): number | undefined {
  const digits = said.replace(/^thu (?=\d)/, "").replace(/^(\d+)(?:st|nd|rd|th)$/, "$1");
  if (!/^\d{1,2}$/.test(digits)) return own(ORDINALS, said) ?? own(NUMBERS, said);
  const value = Number(digits);
  return value >= 1 && value <= TRAY_ITEMS_MAX ? value : undefined;
}

/** Which thing the words mean, whether it was called a picture, and whether by a number, "ảnh 2", and not "ảnh thứ hai". */
function placeIn(said: string, english: boolean): Pick<AppIntent, "trayPosition" | "trayThing" | "trayNumbered"> | undefined {
  const [, picture, place = ""] = NAME_FIRST.exec(said) ?? [];
  const named = numberOf(place);
  if (named !== undefined) {
    if (picture === undefined) return { trayPosition: named, trayThing: "item" };
    const numbered = /^\d+$/.test(place) || own(NUMBERS, place) !== undefined;
    return { trayPosition: named, trayThing: "picture", ...(numbered ? { trayNumbered: true } : {}) };
  }
  // English puts the place first. "Bỏ đầu" and "go first" name no thing at all.
  if (!english) return undefined;
  const [, ordinal = "", thing] = PLACE_FIRST.exec(said) ?? [];
  // A bare number is not a place: "bỏ hai" says nothing about the second thing. "The second" and "2nd" do.
  if (own(ORDINALS, ordinal) === undefined && !/^\d+(?:st|nd|rd|th)$/.test(ordinal)) return undefined;
  const asked = numberOf(ordinal);
  return asked === undefined ? undefined : { trayPosition: asked, trayThing: thing === undefined ? "item" : "picture" };
}

/** What the words after a verb are about: everything, one place, or neither, which makes the sentence no command. */
function about(kind: TrayIntent, said: string, english: boolean): AppIntent | undefined {
  if (ALL.has(said)) return kind === "tray.remove" ? { kind: "tray.clear" } : { kind };
  const place = placeIn(said, english);
  return place === undefined ? undefined : { kind, ...place };
}

/** The answer to a tray command, given how many things the page said its tray holds. */
function answer(intent: AppIntent, items: number | undefined, locale: AppIntentLocale): TrayMatch {
  if (items === 0) return { kind: "refused", say: locale === "en" ? "There is nothing in the tray." : "Trong khay chưa có gì." };
  if (items !== undefined && intent.trayPosition !== undefined && intent.trayPosition > items) {
    const count = String(items);
    return {
      kind: "refused",
      say:
        locale === "en"
          ? `The tray holds ${count} ${items === 1 ? "thing" : "things"}, so nothing was changed.`
          : `Trong khay có ${count} mục nên tôi chưa đổi gì.`,
    };
  }
  return { kind: "intent", intent };
}

/** `items` is how many things the page's tray holds. A page that did not say is answered only when the tray is named. */
export function matchTrayIntent(text: string, items: number | undefined, locale: AppIntentLocale): TrayMatch | undefined {
  if (text.length > 120) return undefined;
  if (saysAnotherWord(text)) return undefined;
  const sentence = foldRecallText(text).replace(POLITE_BEFORE, "").replace(POLITE, "");
  if (CLEAR_TRAY.has(sentence)) return answer({ kind: "tray.clear" }, items, locale);
  const named = NAMED.test(sentence);
  if (!named && (items ?? 0) === 0) return undefined;
  // "Take the second picture out (of the tray)" is "take out the second picture".
  const said = sentence
    .replace(NAMED, (tail) => (tail === " out of the tray" ? " out" : ""))
    .replace(TO_MESSAGE, "")
    .replace(/^take (?!out )(.+) out$/, "take out $1")
    .replace(/^lay (?!ra )(.+) ra$/, "lay ra $1")
    .replace(KEEP, named ? "pin " : "$&");
  if (CLEAR.has(said)) return answer({ kind: "tray.clear" }, items, locale);
  for (const [kind, shape] of VERBS) {
    const rest = shape.exec(said)?.[1];
    if (rest === undefined) continue;
    const intent = about(kind, rest, ENGLISH.test(said));
    return intent === undefined ? undefined : answer(intent, items, locale);
  }
  return undefined;
}

const COMMANDS: Readonly<Record<string, TrayIntent>> = {
  attach: "tray.attach",
  "dinh kem": "tray.attach",
  remove: "tray.remove",
  bo: "tray.remove",
  clear: "tray.clear",
  "xoa het": "tray.clear",
  don: "tray.clear",
  pin: "tray.pin",
  ghim: "tray.pin",
  unpin: "tray.unpin",
  "bo ghim": "tray.unpin",
};

/** `/tray clear`, `/tray remove 2`, `/tray pin`. Anything else says what can follow it. */
export function trayCommandIntent(argument: string, items: number | undefined, locale: AppIntentLocale): TrayMatch {
  const typed = foldRecallText(argument).split(" ");
  const trayPosition = numberOf(typed.at(-1) ?? "");
  const kind = own(COMMANDS, (trayPosition === undefined ? typed : typed.slice(0, -1)).join(" "));
  if (kind !== undefined && (trayPosition === undefined ? kind !== "tray.remove" : kind !== "tray.clear")) {
    return answer({ kind, ...(trayPosition === undefined ? {} : { trayPosition, trayThing: "item" }) }, items, locale);
  }
  return {
    kind: "refused",
    say:
      locale === "en"
        ? "Type /tray attach, /tray remove 2, /tray pin 1, /tray unpin or /tray clear."
        : "Gõ /tray attach, /tray remove 2, /tray pin 1, /tray unpin hoặc /tray clear.",
  };
}
