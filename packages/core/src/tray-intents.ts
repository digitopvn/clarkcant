import { foldRecallText, type AppIntent, type AppIntentLocale } from "@clarkcant/contracts";

import { asTrayPlaces, foldPlaces, onePlace, own, placeOf, severalPlaces } from "./tray-places.ts";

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

const POLITE_BEFORE = /^(?:(?:clark oi|clark|nay clark|hey clark|please|giup toi|giup minh|giup tui|hay|lam on|can you|could you|would you) )+/;
const POLITE = /(?: (?:giup toi|giup minh|giup tui|cho toi|cho minh|cho tui|luon|voi|di|nhe|nha|a|please|for me|now))+$/;
/** "… khỏi khay", "… from the tray": the tray is named. */
const NAMED = / (?:(?:ra )?khoi khay|trong khay|o khay|cua khay|vao khay|out of the tray|from the tray|off the tray|in the tray|to the tray|in my tray|from my tray)$/;
const TO_MESSAGE = / (?:vao tin nhan(?: nay)?|to (?:my|the|this) message|with (?:my|the|this) message)$/;

const ALL = words(
  "het|tat ca|toan bo|moi thu|tat ca moi thu|het anh|tat ca anh|tat ca hinh|het cac anh|tat ca cac anh|het cac anh nay|tat ca cac anh nay|tat ca may anh nay|may anh nay|may tam nay|may cai nay|may muc nay|may tep nay|nhung anh nay|nhung cai nay|nhung muc nay|cac anh nay|cac muc nay|" +
    "all|all of them|all of these|them|them all|these|everything|it all|all the pictures|all pictures|all of the pictures|every picture|all the images|all images|all the photos|all photos|these pictures|these images|these files|these screenshots|these photos|those",
);

const ENGLISH = /^(?:unpin|pin|attach|take out|remove|drop|delete|leave out|get rid of|don t use|do not use) /;

/** The openings, longest first where one begins another: "bỏ ghim ảnh 2" unpins, it does not take a thing called "ghim" out. */
const VERBS: readonly (readonly [TrayIntent, RegExp])[] = [
  ["tray.unpin", /^(?:bo ghim|go ghim|thoi ghim|unpin) (.+)$/],
  ["tray.pin", /^(?:ghim|pin) (.+)$/],
  ["tray.attach", /^(?:dinh kem|gui kem|attach) (.+)$/],
  ["tray.remove", /^(?:bo ra|bo bot|bo luon|bo|xoa bot|xoa luon|xoa|go|loai|lay ra|dung dung|take out|remove|drop|delete|leave out|get rid of|don t use|do not use) (.+)$/],
];

/** "Keep the first one" answers a question of Clark's more often than it is about the tray, so it is only when the tray is named. */
const KEEP = /^(?:giu lai|giu|keep) (?=.)/;

/** Whole sentences that name the tray itself, so they never depend on what is in it. */
const CLEAR_TRAY = words(
  "don khay|don trong khay|xoa khay|xoa het khay|xoa sach khay|lam trong khay|bo het khoi khay|clear the tray|clear tray|clear my tray|empty the tray|empty my tray|empty tray",
);
const CLEAR = words("clear all|clear them all|clear everything|clear these");

/**
 * How the words that fold onto a command's are written with their marks: "bỏ anh Hai", "bỏ ảnh sau" and "bỏ hình nấm" are
 * about a person, the next picture and a mushroom, and none of them about a place in the tray. "Đúng, dùng ảnh 2" agrees to it.
 */
const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  anh: ["ảnh"], hinh: ["hình"], tam: ["tấm", "tám"], buc: ["bức"], muc: ["mục"], cai: ["cái"], tep: ["tệp"], thu: ["thứ"], so: ["số"],
  dau: ["đầu"], tien: ["tiên"], cuoi: ["cuối"], nhat: ["nhất"], nhi: ["nhì"], ba: ["ba"], tu: ["tư"], bon: ["bốn"], nam: ["năm"], sau: ["sáu"],
  bay: ["bảy"], chin: ["chín"], muoi: ["mười"], mot: ["một"], bo: ["bỏ", "bộ"], go: ["gỡ"], loai: ["loại"], het: ["hết"],
  va: ["và"], lan: ["lẫn"], tru: ["trừ"], den: ["đến"], dung: ["đừng", "dừng", "dùng"],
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

/** "Hết trừ ảnh đầu", "everything except pictures 1 and 3". */
const EXCEPT = /^(.+?) (?:ngoai tru|chi tru|tru|except for|except|apart from|other than|but) (.+?)(?: ra)?$/;
/** "Giữ ảnh đầu, bỏ hết còn lại", "keep the first one and remove the rest". */
const KEEP_THEN_REST = /^(?:chi )?(?:giu lai|giu|keep)(?: only)? (.+?)(?: va| roi| and)? (?:bo|xoa|go|remove|drop|delete)(?: di)?(?: het| tat ca)?(?: (?:phan )?con lai| (?:may|nhung|cac) (?:cai|anh|muc) (?:kia|khac|con lai)| the rest| the others| all the others| everything else)$/;
/** Said of the tray by name: "chỉ giữ ảnh đầu trong khay". */
const KEEP_ONLY = /^(?:chi giu lai|chi giu|keep only|only keep|just keep) (.+)$/;
const PICTURES = /(?:^| )(?:anh|hinh|tam|pictures?|images|photos|screenshots)(?: |$)/;

/** What the words name stays, and everything else, or every other picture, is taken out. */
function allBut(kept: string, goes: "picture" | "item", english: boolean): AppIntent | undefined {
  const named = onePlace(kept, english) ?? severalPlaces(kept, { english });
  return named === undefined ? undefined : { kind: "tray.remove", ...asTrayPlaces(named, goes) };
}

/** What the words after a verb are about: everything, one thing, several of them, or none, which makes the sentence no command. */
function about(kind: TrayIntent, said: string, english: boolean): AppIntent | undefined {
  if (ALL.has(said)) return kind === "tray.remove" ? { kind: "tray.clear" } : { kind };
  const [, all = "", kept] = (kind === "tray.remove" && EXCEPT.exec(said)) || [];
  if (kept !== undefined) return ALL.has(all) ? allBut(kept, PICTURES.test(all) ? "picture" : "item", english) : undefined;
  const named = onePlace(said, english) ?? (kind === "tray.remove" ? severalPlaces(said, { english }) : undefined);
  return named === undefined ? undefined : { kind, ...asTrayPlaces(named) };
}

/** The answer to a tray command, given how many things the page said its tray holds. */
function answer(intent: AppIntent, items: number | undefined, locale: AppIntentLocale): TrayMatch {
  if (items === 0) return { kind: "refused", say: locale === "en" ? "There is nothing in the tray." : "Trong khay chưa có gì." };
  const furthest = Math.max(intent.trayPosition ?? 0, ...(intent.trayPositions ?? []).map(Math.abs));
  // One thing cannot be all but itself, and a page from before several could be named would take it out.
  if (items !== undefined && (furthest > items || (items === 1 && intent.trayExcept !== undefined))) {
    const count = String(items);
    return {
      kind: "refused",
      say:
        locale === "en"
          ? `The tray holds ${count} ${items === 1 ? "thing" : "things"}, so nothing was changed.`
          : `Trong khay có ${count} mục nên tui chưa đổi gì.`,
    };
  }
  return { kind: "intent", intent };
}

/** `items` is how many things the page's tray holds. A page that did not say is answered only when the tray is named. */
export function matchTrayIntent(text: string, items: number | undefined, locale: AppIntentLocale): TrayMatch | undefined {
  if (text.length > 120) return undefined;
  if (saysAnotherWord(text)) return undefined;
  const sentence = foldPlaces(text)?.replace(POLITE_BEFORE, "").replace(POLITE, "").replace(/ va$/, "");
  if (sentence === undefined) return undefined;
  if (CLEAR_TRAY.has(sentence)) return answer({ kind: "tray.clear" }, items, locale);
  const named = NAMED.test(sentence);
  if (!named && (items ?? 0) === 0) return undefined;
  // "Take the second picture out (of the tray)" is "take out the second picture".
  const said = sentence
    .replace(NAMED, (tail) => (tail === " out of the tray" ? " out" : ""))
    .replace(TO_MESSAGE, "")
    .replace(/^take (?!out )(.+) out$/, "take out $1")
    .replace(/^lay (?!ra )(.+) ra$/, "lay ra $1")
    // "Gỡ ảnh 2 ra": the word that closes the sentence says nothing about which thing.
    .replace(/^((?:go|bo|xoa|loai)(?: bot| luon)?) (.+) ra$/, "$1 $2");
  if (CLEAR.has(said)) return answer({ kind: "tray.clear" }, items, locale);
  const stays = KEEP_THEN_REST.exec(said)?.[1] ?? (named ? KEEP_ONLY.exec(said)?.[1] : undefined);
  if (stays !== undefined) {
    const intent = allBut(stays, "item", /^(?:keep|only|just) /.test(said));
    return intent === undefined ? undefined : answer(intent, items, locale);
  }
  const command = named ? said.replace(KEEP, "pin ") : said;
  for (const [kind, shape] of VERBS) {
    const rest = shape.exec(command)?.[1];
    if (rest === undefined) continue;
    const intent = about(kind, rest, ENGLISH.test(command));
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
  const trayPosition = placeOf(typed.at(-1) ?? "");
  const kind = own(COMMANDS, (trayPosition === undefined ? typed : typed.slice(0, -1)).join(" "));
  if (kind !== undefined && (trayPosition === undefined ? kind !== "tray.remove" : kind !== "tray.clear")) {
    return answer({ kind, ...(trayPosition === undefined ? {} : { trayPosition, trayThing: "item" }) }, items, locale);
  }
  const several = /^(?:remove|bo) (.+)$/.exec(foldPlaces(argument) ?? "")?.[1];
  const named = several === undefined ? undefined : severalPlaces(several, { english: true, bare: true });
  if (named !== undefined) return answer({ kind: "tray.remove", ...asTrayPlaces(named) }, items, locale);
  return {
    kind: "refused",
    say:
      locale === "en"
        ? "Type /tray attach, /tray remove 2, /tray remove 2 3, /tray pin 1, /tray unpin or /tray clear."
        : "Gõ /tray attach, /tray remove 2, /tray remove 2 3, /tray pin 1, /tray unpin hoặc /tray clear.",
  };
}
