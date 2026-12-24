import { readPlaces } from "./spoken-places.ts";
import { foldTableText } from "./table-view.ts";
import type { PhotoEditIntent } from "./voice.ts";

/*
 * Sentences are read without their tone marks: a transcriber drops some and many people type none. Every pattern covers
 * a whole command, so a sentence that only mentions a photo, a brightness or a removal is never taken for one.
 */

/** Ends a word that only looks like the one a command uses: "tôi" is me, "tối" is dark, and both fold to "toi". */
const OTHER_WORD = "\u02bc";
const WRITTEN: Readonly<Record<string, string>> = {
  anh: "ảnh", toi: "tối", bo: "bỏ", nen: "nền", vung: "vùng", qua: "qua", khoi: "khỏi", va: "và", roi: "rồi", tay: "tẩy", gi: "gì",
};

const ME = `(?:toi${OTHER_WORD}?|minh|em)`;
const PHOTO = "(?:(?:(?:this|the|my|that) )?(?:photo|image|picture|pic)|(?:(?:tam|buc|cai) )?(?:hinh anh|anh|hinh)(?: nay| do)?)";
const IT = `(?:${PHOTO}|it|this)`;
/** How much, when it is said with a word. Nothing said is an ordinary step. */
const LITTLE = "a little bit|a bit|a little|slightly|(?:mot chut|mot ti|mot it|mot xiu|chut xiu|chut|ti|xiu)(?: nua)?";
const LOTS = "a lot|much|way|(?:rat |that )?nhieu|han";
const HOW_MUCH = `(?:${LITTLE}|${LOTS})`;
const MORE = "(?: (?:hon|len|them|nua))";
const LAST = "(?: (?:it|that|this|(?:the |my )?last (?:change|edit|step|one)))?";
const LAST_VI = "(?:buoc|lan|lan chinh|lan sua|chinh sua|thay doi)(?: (?:vua roi|truoc|cuoi|do|nay))?";

const whole = (...patterns: string[]): RegExp => new RegExp(`^(?:${patterns.join("|")})$`, "u");

const HISTORY: readonly (readonly [RegExp, "undo" | "redo" | "before" | "after"])[] = [
  [whole(`undo${LAST}`, "(?:go|step) back(?: (?:one|a) step)?", `hoan tac(?: ${LAST_VI})?`, "(?:quay|tro|lui) lai (?:mot buoc|(?:buoc|ban) (?:truoc|vua roi))", "lui mot buoc"), "undo"],
  [whole(`redo${LAST}`, `lam lai(?: ${LAST_VI})?`), "redo"],
  [whole(
    "(?:(?:show|see|view)(?: me)?|compare(?: it| this)? (?:with|to)) (?:the )?original(?: photo| image| picture)?",
    `(?:cho )?(?:${ME} )?xem (?:lai )?(?:anh|hinh|ban) (?:goc|ban dau|chua sua|chua chinh)`, "so (?:sanh )?voi (?:anh |hinh |ban )?goc",
  ), "before"],
  [whole(
    "(?:show|see|view)(?: me)? (?:the |my )?(?:edits|changes|edited(?: photo| image| picture| version)?)",
    `(?:cho )?(?:${ME} )?xem (?:lai )?(?:anh|hinh|ban) (?:da )?(?:sua|chinh|chinh sua)`,
  ), "after"],
];

const BRIGHTER = whole(
  `(?:brighten|lighten)(?: up)?(?: ${IT})?(?: up)?(?: ${HOW_MUCH})?`,
  `(?:make (?:${IT} )?)?(?:${HOW_MUCH} )?(?:brighter|lighter|less dark)`,
  `(?:lam|chinh)(?: cho)?(?: ${PHOTO})? sang(?: ${PHOTO})?${MORE}*(?: ${PHOTO})?(?: ${HOW_MUCH})?`,
  `cho ${PHOTO} sang${MORE}*(?: ${HOW_MUCH})?`,
  `(?:${PHOTO} )?sang${MORE}+(?: ${HOW_MUCH})?`,
  `(?:${PHOTO} )?bot toi(?: ${PHOTO})?(?: di)?(?: ${HOW_MUCH})?`,
);
const DARKER = whole(
  `(?:darken|dim)(?: ${IT})?(?: down)?(?: ${HOW_MUCH})?`,
  `(?:make (?:${IT} )?)?(?:${HOW_MUCH} )?(?:darker|dimmer|less bright)`,
  `(?:lam|chinh)(?: cho)?(?: ${PHOTO})? toi(?: ${PHOTO})?(?:${MORE}| di)*(?: ${PHOTO})?(?: ${HOW_MUCH})?`,
  `cho ${PHOTO} toi(?:${MORE}| di)*(?: ${HOW_MUCH})?`,
  `(?:${PHOTO} )?toi(?:${MORE}| di)+(?: ${HOW_MUCH})?`,
  `(?:${PHOTO} )?bot sang(?: ${PHOTO})?(?: di)?(?: ${HOW_MUCH})?`,
);
const HOW_MUCH_SAID = new RegExp(`(?:^|^make (?:${IT} )?)(${HOW_MUCH}) | (${HOW_MUCH})$`, "u");

const UP = "increase|raise|boost|turn up|add|tang|nang|them";
const DOWN = "decrease|reduce|lower|turn down|cut|giam|ha|bot";
const RAISES = whole(UP);
const LEVEL = new RegExp(`^(${UP}|${DOWN}) (?:(?:the|its|some|more) )?(brightness|contrast)(?: (?:of|in|on|to) ${IT})?(?: (?:by )?(.+))?$`, "u");
const LEVEL_VI = new RegExp(`^(${UP}|${DOWN}) (?:muc )?((?:do )?(?:sang|tuong phan))(?: (?:cua |cho )?${PHOTO})?(?: (?:len|xuong|di))?(?: (?:them |bot )?(.+))?$`, "u");
const LEVEL_TURNED = /^turn (?:the )?(brightness|contrast) (up|down)(?: (?:by )?(.+))?$/u;
const LEVEL_COMPARED = new RegExp(`^(?:give ${IT} )?(?:(${HOW_MUCH}) )?(more|higher|less|lower) (brightness|contrast)$`, "u");
/** "Tăng độ sáng lên 20" names where to end, which is not how much to add. */
const TO_A_LEVEL = new RegExp(` (?:len|xuong|to|toi${OTHER_WORD}|den|thanh) (?:muc )?(?:\\d|(?:mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)(?: (?!chut|ti|it|xiu)|$))`, "u");

const REMOVE = new RegExp(`^(?:remove|erase|delete|get rid of|take out|clean up|(?:(?:xoa|tay|bo)(?: bo| di)?|(?:loai|cat) bo)(?: (?:giup|gium)(?: ${ME})?)?) (.+?)(?: (?:from|in|on|khoi|trong|o|tren) ${PHOTO})?$`, "u");
const WHICH = /^(?:(?:all|all of|tat ca)(?: |$))?(?:(?:the|this|that|these|those|a|an|my|cai|nhung|cac|may|chiec)(?: |$))?/u;
/** What a removal may not name: the picture itself, a version of it, what is behind everything, a question, or a second request. */
const NOT_A_THING = new RegExp(`(?:^| )(?:everything|photo|image|picture|pic|file|files|folder|background|selection|edit|edits|change|changes|step|task|and|then|or|not|from|save|send|share|upload`
  + "|anh|hinh|tep|file|thu muc|nen|phong nen|vung|khoanh|chinh sua|thay doi|buoc|toan bo|het|qua|va|roi|hoac|khong|khoi|luu|gui|chia se|gi)(?: |$)|^(?:ai|di)$", "u");

/** Why, said before what: "the photo is too dark, brighten it". On its own it asks for nothing. */
const REASON = new RegExp(`^(?:(?:${IT}(?: is|'s| looks| seems)?|it's) (?:(?:too|so|very|quite|rather|${LITTLE}) )?(?:dark|dim|bright|light|flat|dull)`
  + `|${PHOTO}(?: (?:hoi|bi|rat|nhin|trong|qua${OTHER_WORD}?))* (?:toi|sang|mo|nhat|xin)(?: (?:lam|the|qua${OTHER_WORD}?))?)(?:, ?| )(?:(?:so|and|nen|vay|thi) )?(?=\\p{L})`, "u");

/** The words around a request that change nothing about it. */
const ASKED_NICELY = new RegExp(`^(?:(?:hey )?clark[, ]+)?(?:(?:please|can you|could you|would you|i want to|i would like to|i'd like to|let's|hay|lam on|vui long|giup ${ME}|${ME} muon),? )*`, "u");
const SAID_KINDLY = new RegExp(`(?:,? (?:please|for me|now|nhe|nha|a|voi|(?:giup|gium)(?: ${ME})?|duoc khong)|(?<!(?:^| )(?:toi|sang|xoa|bo|tay)) di)*[.!]?$`, "u");
const QUESTION = /^(?:(?:hey )?clark[, ]+)?(?:please )?(?:can|could|would|will) you | duoc khong(?:\W|$)/u;

/** A sentence without its marks. One written with them keeps apart the words that would fold to a command's. */
function plain(text: string): string {
  const words = text.normalize("NFC").toLowerCase().trim().replace(/’/gu, "'").replace(/[ \t]+/gu, " ");
  const marked = /[\u0300-\u036fđ]/u.test(words.normalize("NFD"));
  return words.replace(/\p{L}+/gu, (word) => {
    const folded = foldTableText(word);
    return marked && Object.hasOwn(WRITTEN, folded) && WRITTEN[folded] !== word ? `${folded}${OTHER_WORD}` : folded;
  });
}

function stepOf(words: string | undefined): number | undefined {
  if (words === undefined) return 10;
  if (whole(LITTLE).test(words)) return 5;
  if (whole(LOTS).test(words)) return 20;
  const said = /^[a-z0-9 ]+$/u.test(words) ? readPlaces(words) : undefined;
  const step = said?.length === 1 ? said[0] : undefined;
  return step !== undefined && step >= 1 && step <= 100 ? step : undefined;
}

function levelIntent(command: string): PhotoEditIntent | undefined {
  const compared = LEVEL_COMPARED.exec(command);
  const turned = LEVEL_TURNED.exec(command);
  const direct = LEVEL.exec(command) ?? LEVEL_VI.exec(command);
  const [up, level, amount] = compared ? [/more|higher/u.test(compared[2]!), compared[3]!, compared[1]]
    : turned ? [turned[2] === "up", turned[1]!, turned[3]]
      : direct ? [RAISES.test(direct[1]!), direct[2]!, direct[3]] : [];
  if (up === undefined || level === undefined) return undefined;
  const step = TO_A_LEVEL.test(command) ? undefined : stepOf(amount);
  return step === undefined ? { kind: "clarify" }
    : { kind: "adjust", field: /brightness|sang/u.test(level) ? "brightness" : "contrast", delta: up ? step : -step };
}

/** Whether a person wants something in the picture gone. The words say what; where it is, they mark. */
function removes(command: string): boolean {
  const thing = REMOVE.exec(command)?.[1]?.replace(WHICH, "");
  return thing !== undefined && /^\p{L}+(?: \p{L}+){0,7}$/u.test(thing) && !NOT_A_THING.test(thing);
}

/** Only complete commands qualify. A removal request asks for a marked area, never guesses its coordinates. */
export function photoEditIntent(text: string): PhotoEditIntent {
  const written = plain(text);
  const command = (QUESTION.test(written) ? written.replace(/\?$/u, "") : written).replace(REASON, "").replace(ASKED_NICELY, "").replace(SAID_KINDLY, "");

  for (const [said, kind] of HISTORY) if (said.test(command)) return { kind };
  const brighter = BRIGHTER.test(command);
  if (brighter || DARKER.test(command)) {
    const said = HOW_MUCH_SAID.exec(command);
    const step = stepOf(said?.[1] ?? said?.[2]) ?? 10;
    return { kind: "adjust", field: "brightness", delta: brighter ? step : -step };
  }
  const level = levelIntent(command);
  if (level !== undefined) return level;
  if (removes(command)) return { kind: "select-removal", brighten: false };
  const parts = command.split(/(?:, ?(?:and then |and |then |va |roi )?| and then | and | then | va | roi )/u);
  if (parts.length === 2 && BRIGHTER.test(parts[0]!) && removes(parts[1]!)) return { kind: "select-removal", brighten: true };
  return { kind: "clarify" };
}

/** Parts of a page, a file or a program, which a message beside a screenshot may be about. */
const IN_A_PAGE = /(?:^| )(?:alt|text|caption|border|link|url|src|tag|class|attribute|padding|margin|button|icon|header|footer|component|css|style|filter|metadata|exif|menu|field|column|row|chu thich|duong vien|lien ket|the|nut|bieu tuong|tieu de|thanh phan|truong|cot|dong|chu|van ban)(?: |$)/u;
const NAMES_PHOTO = /(?:^| )(?:photo|image|picture|anh|hinh)(?: |$)/u;
/** Without marks "anh" is also a person spoken to, so there it has to say which picture. */
const NAMES_ONE = /(?:^| )(?:photo|image|picture|(?:anh|hinh) nay|(?:tam|buc) (?:anh|hinh))(?: |$)/u;

/**
 * A message typed beside an attached picture, when it is a command to change that picture and nothing else.
 *
 * Spoken into the photo editor, "increase contrast" can only be about the photo. Typed to Clark beside a screenshot it
 * is as likely a request about the thing in it: a page's contrast, a button with a trash can on it. So a typed command
 * has to name the photo itself, and every other sentence reaches Clark.
 */
export function typedPhotoEditIntent(text: string): Extract<PhotoEditIntent, { kind: "adjust" | "select-removal" }> | undefined {
  const intent = photoEditIntent(text);
  if (intent.kind !== "adjust" && intent.kind !== "select-removal") return undefined;
  const words = plain(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  // A question may want an answer rather than an edit.
  if (QUESTION.test(words) || (intent.kind === "select-removal" && IN_A_PAGE.test(words.replace(/(?:^| )the /gu, " ")))) return undefined;
  const marked = /[^\p{ASCII}]/u.test(text);
  return (marked ? NAMES_PHOTO : NAMES_ONE).test(words) ? intent : undefined;
}
