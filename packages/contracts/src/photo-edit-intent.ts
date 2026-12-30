import { readPlaces } from "./spoken-places.ts";
import { foldTableText } from "./table-view.ts";
import { MAX_PHOTO_EDITS, PHOTO_LEVEL_LIMIT, photoEditIntentOf, type PhotoEdit, type PhotoEditIntent, type PhotoEdits, type PhotoLevel } from "./voice.ts";

/*
 * Sentences are read without their tone marks: a transcriber drops some and many people type none. Every pattern covers
 * a whole command, so a sentence that only mentions a photo, a brightness or a removal is never taken for one.
 */

/** Ends a word that only looks like the one a command uses: "tôi" is me, "tối" is dark, and both fold to "toi". */
const OTHER_WORD = "\u02bc";
const WRITTEN: Readonly<Record<string, string>> = {
  anh: "ảnh", toi: "tối", bo: "bỏ", nen: "nền", vung: "vùng", qua: "qua", khoi: "khỏi", va: "và", roi: "rồi", tay: "tẩy", gi: "gì",
};

const ME = `(?:toi${OTHER_WORD}?|minh|tui|em)`;
const PHOTO = "(?:(?:(?:this|the|my|that) )?(?:photo|image|picture|pic)|(?:(?:tam|buc|cai) )?(?:hinh anh|anh|hinh)(?: nay| do)?)";
const IT = `(?:${PHOTO}|it|this)`;
/** How much, when it is said with a word. Nothing said is an ordinary step. */
const LITTLE = "a little bit|a bit|a little|slightly|(?:mot chut|mot ti|mot it|mot xiu|chut xiu|chut|ti|xiu)(?: nua)?";
const LOTS = "a lot|much|way|(?:rat |that )?nhieu|han";
const HOW_MUCH = `(?:${LITTLE}|${LOTS}|\\d{1,3})`;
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
const MORE_COLOR = whole(
  `(?:make (?:${IT} )?)?(?:${HOW_MUCH} )?more (?:colou?rful|vivid|vibrant|saturated)`, `saturate(?: ${IT})?(?: ${HOW_MUCH})?`,
  `(?:(?:lam|cho) )?(?:${PHOTO} )?mau(?: sac)?(?: ${PHOTO})? (?:ruc ro|ruc|tuoi|dam)${MORE}+(?: ${HOW_MUCH})?`,
);
const LESS_COLOR = whole(
  `(?:make (?:${IT} )?)?(?:${HOW_MUCH} )?less (?:colou?rful|vivid|vibrant|saturated)`,
  `(?:(?:lam|cho) )?(?:${PHOTO} )?mau(?: sac)?(?: ${PHOTO})? nhat(?:${MORE}| di)+(?: ${HOW_MUCH})?`,
);
const NO_COLOR = whole(
  `(?:(?:make|turn|change|convert) (?:${IT} )?(?:(?:in)?to )?)?(?:black[ -]and[ -]white|gr[ae]yscale|monochrome)`, `desaturate(?: ${IT})?`,
  `(?:(?:chuyen|doi|lam|cho|chinh) )?(?:${PHOTO} )?(?:(?:thanh|sang|ve) )?(?:den trang|trang den)`,
);
const HOW_MUCH_SAID = new RegExp(`(?:^|^make (?:${IT} )?)(${HOW_MUCH}) | (${HOW_MUCH})$`, "u");
const LOOKS: readonly (readonly [RegExp, PhotoLevel, 1 | -1])[] = [
  [BRIGHTER, "brightness", 1], [DARKER, "brightness", -1], [MORE_COLOR, "saturation", 1], [LESS_COLOR, "saturation", -1],
];

const SQUARE = whole(
  `(?:crop|cut|trim)(?: ${IT})?(?: down)?(?: (?:in)?to| as)?(?: an?| the)? (?:square|1:1)(?: (?:shape|photo|image|picture))?`,
  `make(?: ${IT})?(?: an?)? square`, `square(?: ${IT})?(?: off| up)?`, "square crop",
  `(?:cat|crop)(?: ${PHOTO})?(?: (?:cho|lai|thanh|theo|ve))*(?: (?:hinh|khung|ty le|ti le))? (?:vuong|1:1)(?: vuc)?(?: ${PHOTO})?(?: lai)?`,
  `(?:lam|cho|chinh|doi)(?: ${PHOTO})?(?: (?:cho|thanh|ve))*(?: (?:hinh|khung))? vuong(?: ${PHOTO})?(?: lai)?`,
);
const UNCROPPED = whole(
  `uncrop(?: ${IT})?`, "(?:remove|undo|cancel|take off) (?:the )?crop", "(?:show|bring back|go back to|use) the (?:whole|full|entire) (?:photo|image|picture)",
  `(?:bo|huy|thoi)(?: phan)? cat(?: vuong)?(?: ${PHOTO})?`, `khong cat(?: vuong)?(?: ${PHOTO})?(?: nua)?`,
  `(?:lay|dung|tro|quay)(?: lai)?(?: ve)? (?:toan bo${OTHER_WORD}?|ca|nguyen) (?:tam |buc )?(?:anh|hinh)`,
);

const UP = "increase|raise|boost|turn up|add|tang|nang|them";
const DOWN = "decrease|reduce|lower|turn down|cut|giam|ha|bot";
const PUT = "set|put|bring|make|change|adjust|move|keep|reset|dat|de|chinh|dua|keo|chuyen|tra|cho";
const LEVEL = "(?:colou?r )?(?:brightness|contrast|saturation)|(?:muc )?(?:do )?(?:sang|tuong phan|bao hoa(?: mau)?)";
/** Says where to end, which is not how much to add: "lên 20", "về 0", "to 20". */
const TO_A_LEVEL = `(?:back |up |down )?(?:to|at)|=|(?:len|xuong|ve|den|toi${OTHER_WORD}|toi(?! (?:da|thieu)(?: |$))|thanh|bang|con|o|la)(?: (?:muc|den|toi${OTHER_WORD}|con))*`;
const LEVEL_SAID = new RegExp(`^(?:(?:(${UP})|(${DOWN})|(${PUT})) )?(?:lai )?(?:(?:the|its|some|more) )?(${LEVEL})(?: (?:(?:of|in|on|to|cua|cho) )?${PHOTO})?`
  + `(?: (?:lai )?(${TO_A_LEVEL})(?= )(?! (?:them|bot) ))?(?: (len|xuong|di|up|down)(?= |$))?(?: (?:(by|them|bot) )?(.+))?$`, "u");
const LEVEL_TURNED = new RegExp(`^turn (?:the )?(brightness|contrast|saturation)(?: (?:of|in|on) ${IT})? (up|down)(?: (to))?(?: (?:by )?(.+))?$`, "u");
const LEVEL_COMPARED = new RegExp(`^(?:give ${IT} )?(?:(${HOW_MUCH}) )?(more|higher|less|lower) (brightness|contrast|saturation)$`, "u");
const LEVEL_COMPARED_VI = new RegExp(`^(?:${PHOTO} )?(?:do )?(tuong phan|bao hoa) (?:(cao|manh|nhieu|dam|thap|yeu|it) )?hon(?: (${HOW_MUCH}))?$`, "u");
/** Words for a value that is no number. */
const NEUTRAL = /^(?:khong|zero|(?:muc )?(?:mac dinh|binh thuong|ban dau|nhu cu)|(?:the )?(?:default|normal|neutral))$/u;
const HIGHEST = /^(?:muc )?(?:toi da|cao nhat|(?:the )?max(?:imum)?|full)$/u;
const LOWEST = /^(?:muc )?(?:toi thieu|thap nhat|(?:the )?min(?:imum)?)$/u;

const REMOVE = new RegExp(`^(?:remove|erase|delete|get rid of|take out|clean up|(?:(?:xoa|tay|bo)(?: bo| di)?|(?:loai|cat) bo)(?: (?:giup|gium)(?: ${ME})?)?) (.+?)(?: (?:from|in|on|khoi|trong|o|tren) ${PHOTO})?$`, "u");
const WHICH = /^(?:(?:all|all of|tat ca)(?: |$))?(?:(?:the|this|that|these|those|a|an|my|cai|nhung|cac|may|chiec)(?: |$))?/u;
/** What a removal may not name: the picture itself, a version of it, what is behind everything, a question, or a second request. */
const NOT_A_THING = new RegExp(`(?:^| )(?:everything|photo|image|picture|pic|file|files|folder|background|selection|edit|edits|change|changes|step|task|and|then|or|not|from|save|send|share|upload`
  + `|anh|hinh|tep|file|thu muc|nen|phong nen|vung|khoanh|chinh sua|thay doi|buoc|toan bo${OTHER_WORD}?|het|`
  + "qua|va|roi|hoac|khong|khoi|luu|gui|chia se|gi)(?: |$)|^(?:ai|di)$", "u");

/** Why, said before what: "the photo is too dark, brighten it". On its own it asks for nothing. */
const REASON = new RegExp(`^(?:(?:${IT}(?: is|'s| looks| seems)?|it's) (?:(?:too|so|very|quite|rather|${LITTLE}) )?(?:dark|dim|bright|light|flat|dull)`
  + `|${PHOTO}(?: (?:hoi|bi|rat|nhin|trong|qua${OTHER_WORD}?))* (?:toi|sang|mo|nhat|xin)(?: (?:lam|the|qua${OTHER_WORD}?))?)(?:, ?| )(?!(?:hon|len|them|nua|di)(?:[ ,]|$))(?:(?:so|and|nen|vay|thi) )?(?=\\p{L})`, "u");

/** The words around a request that change nothing about it. */
const ASKED_NICELY = new RegExp(`^(?:(?:hey )?clark[, ]+)?(?:(?:please|can you|could you|would you|i want to|i would like to|i'd like to|let's|hay|lam on|vui long|giup ${ME}|${ME} muon),? )*`, "u");
const SAID_KINDLY = new RegExp(`(?:,? (?:please|for me|now|nhe|nha|a|voi|(?:giup|gium)(?: ${ME})?|duoc khong)|(?<!(?:^| )(?:toi|sang|nhat|xoa|bo|tay)) di)*[.!]?$`, "u");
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

function numberOf(words: string): number | undefined {
  if (/^\d{1,4}$/u.test(words)) return Number(words);
  if (/^(?:(?:mot|one|a) )?(?:tram|hundred)$/u.test(words)) return 100;
  const read = /^[a-z0-9 ]+$/u.test(words) ? readPlaces(words) : undefined;
  return read?.length === 1 ? read[0] : undefined;
}

function stepOf(words: string | undefined): number | undefined {
  if (words === undefined) return 10;
  if (whole(LITTLE).test(words)) return 5;
  if (whole(LOTS).test(words)) return 20;
  const step = numberOf(words);
  return step !== undefined && step >= 1 && step <= PHOTO_LEVEL_LIMIT ? step : undefined;
}

/** A value on a level's own scale. One past its end is kept as it was said: the editor says what it could set. */
function valueOf(words: string): number | undefined {
  if (NEUTRAL.test(words)) return 0;
  if (HIGHEST.test(words)) return PHOTO_LEVEL_LIMIT;
  if (LOWEST.test(words)) return -PHOTO_LEVEL_LIMIT;
  const [, minus, amount] = /^(-|\u2212|minus |negative |am |tru )?(.+?)(?: ?%| phan tram| percent)?$/u.exec(words) ?? [];
  const value = amount === undefined ? undefined : numberOf(amount);
  if (value === undefined || value > 1000) return undefined;
  return minus && value ? -value : value;
}

const fieldOf = (level: string): PhotoLevel => /contrast|tuong phan/u.test(level) ? "contrast" : /saturation|bao hoa/u.test(level) ? "saturation" : "brightness";

type Direction = "up" | "down" | "to";
interface LevelWords {
  field: PhotoLevel;
  /** Absent when the level is only named: "độ sáng", or "tương phản 10" in a list. */
  direction?: Direction | undefined;
  /** Whether the words say where to end rather than how far to go. */
  exact: boolean;
  amount?: string | undefined;
}

/** A level that is named, with whatever is said about it. */
function levelWords(command: string): LevelWords | undefined {
  const compared = LEVEL_COMPARED.exec(command);
  if (compared) return { field: fieldOf(compared[3]!), direction: /more|higher/u.test(compared[2]!) ? "up" : "down", exact: false, amount: compared[1] };
  const higher = LEVEL_COMPARED_VI.exec(command);
  if (higher) return { field: fieldOf(higher[1]!), direction: /thap|yeu|it/u.test(higher[2] ?? "") ? "down" : "up", exact: false, amount: higher[3] };
  const turned = LEVEL_TURNED.exec(command);
  if (turned) return { field: fieldOf(turned[1]!), direction: turned[2] === "up" ? "up" : "down", exact: turned[3] !== undefined, amount: turned[4] };
  const said = LEVEL_SAID.exec(command);
  if (!said) return undefined;
  const [, up, down, put, level, to, way, by, amount] = said;
  if (up || down) return { field: fieldOf(level!), direction: up ? "up" : "down", exact: to !== undefined, amount };
  // "Độ sáng thêm 20" is how far to go, whatever comes before it.
  if (by === "them" || by === "bot") return { field: fieldOf(level!), direction: by === "them" ? "up" : "down", exact: false, amount };
  if (put === "reset") return { field: fieldOf(level!), direction: "to", exact: true, amount: amount ?? "0" };
  // "Chỉnh độ sáng lên một chút" says which way with the word that otherwise leads to a value.
  const towards = /(?:^|\s)(?:(len|up)|(xuong|down))(?:\s|$)/u.exec(way ?? (amount !== undefined && valueOf(amount) === undefined ? to ?? "" : ""));
  const direction = towards ? towards[1] ? "up" : "down" : put || to ? "to" : undefined;
  return { field: fieldOf(level!), direction, exact: to !== undefined, amount };
}

/** What the words come to, or nothing when they do not say. */
function levelEdit({ field, direction, exact, amount }: LevelWords): PhotoEdit | undefined {
  if (amount !== undefined && (exact || direction === "to" || direction === undefined)) {
    const value = valueOf(amount);
    if (value !== undefined) return { kind: "set", field, value };
    if (/\d/u.test(amount)) return undefined;
  }
  if (direction !== "up" && direction !== "down") return undefined;
  const step = stepOf(amount);
  return step === undefined ? undefined : { kind: "adjust", field, delta: direction === "up" ? step : -step };
}

/** Whether a person wants something in the picture gone. The words say what; where it is, they mark. */
function removes(command: string): boolean {
  const thing = REMOVE.exec(command)?.[1]?.replace(WHICH, "");
  return thing !== undefined && /^\p{L}+(?: \p{L}+){0,7}$/u.test(thing) && !NOT_A_THING.test(thing);
}

/** One request with words of its own, for which no level has to be named. */
function wordedEdit(command: string): PhotoEdit | undefined {
  for (const [said, kind] of HISTORY) if (said.test(command)) return { kind };
  if (SQUARE.test(command)) return { kind: "crop", shape: "square" };
  if (UNCROPPED.test(command)) return { kind: "crop", shape: "whole" };
  if (NO_COLOR.test(command)) return { kind: "set", field: "saturation", value: -PHOTO_LEVEL_LIMIT };
  for (const [said, field, way] of LOOKS) {
    if (!said.test(command)) continue;
    const much = HOW_MUCH_SAID.exec(command);
    const step = stepOf(much?.[1] ?? much?.[2]);
    return step === undefined ? undefined : { kind: "adjust", field, delta: way * step };
  }
  return undefined;
}

/** One request that says everything it needs. */
function oneEdit(command: string): PhotoEdit | undefined {
  const worded = wordedEdit(command);
  if (worded) return worded;
  const level = levelWords(command);
  if (level) return levelEdit(level);
  return removes(command) ? { kind: "select-removal" } : undefined;
}

const changesPicture = ({ kind }: PhotoEdit): boolean => kind === "adjust" || kind === "set" || kind === "crop" || kind === "select-removal";

/** Between two requests in one sentence. */
const NEXT = /(?:[.;,]+(?= |$)| (?:va|roi|xong|sau do|tiep theo|tiep do|dong thoi|and|then|also|plus|after that)(?= ))+/gu;

/**
 * Several requests in one sentence, all of them or none.
 *
 * A level that is only named takes what is said beside it: "tăng độ sáng và tương phản 20" raises both by 20, and
 * "tương phản 10" after "đặt độ sáng 20" is set as well.
 */
function severalEdits(command: string): PhotoEdit[] | undefined {
  const edits: PhotoEdit[] = [];
  let removal: PhotoEdit | undefined;
  let direction: Direction | undefined;
  /** Levels named in this list with no amount of their own. */
  let sharing: { at: number; field: PhotoLevel }[] = [];
  const unfinished = (): boolean => sharing.some(({ at }) => edits[at]?.kind === "clarify");
  for (const part of command.split(NEXT)) {
    const words = kindly(part);
    if (words === "") continue;
    const worded = wordedEdit(words);
    const level = worded ? undefined : levelWords(words);
    if (level === undefined) {
      const edit = worded ?? oneEdit(words);
      if (edit === undefined || unfinished() || !changesPicture(edit) || (edit.kind === "select-removal" && removal)) return undefined;
      if (edit.kind === "select-removal") removal = edit;
      else edits.push(edit);
      direction = undefined;
      sharing = [];
      continue;
    }
    const goesOn = level.direction === undefined || (level.direction === "to" && direction !== undefined && level.exact);
    if (!goesOn) {
      if (unfinished()) return undefined;
      sharing = [];
    }
    direction = level.direction ?? direction;
    const edit = levelEdit({ ...level, direction });
    if (edit === undefined && level.amount !== undefined) return undefined;
    // "Đặt độ sáng" alone is unfinished: its value may stand at the end of the list.
    edits.push(edit ?? { kind: "clarify" });
    if (level.amount === undefined) {
      sharing.push({ at: edits.length - 1, field: level.field });
    } else {
      if (goesOn && edit && (edit.kind === "adjust" || edit.kind === "set")) for (const { at, field } of sharing) edits[at] = { ...edit, field };
      sharing = [];
    }
  }
  if (unfinished()) return undefined;
  return removal ? [...edits, removal] : edits;
}

const kindly = (words: string): string => words.trim().replace(ASKED_NICELY, "").replace(SAID_KINDLY, "");

/** Only complete commands qualify. A removal request asks for a marked area, never guesses its coordinates. */
export function photoEdits(text: string): PhotoEdits {
  const written = plain(text);
  const command = kindly((QUESTION.test(written) ? written.replace(/\?$/u, "") : written).replace(REASON, "")).replace(/black and white/gu, "black-and-white");
  const one = oneEdit(command);
  const edits = one ? [one] : severalEdits(command);
  return edits && edits.length > 0 && edits.length <= MAX_PHOTO_EDITS && !edits.some(({ kind }) => kind === "clarify") ? edits : [{ kind: "clarify" }];
}

/** The same reading for a client that takes one version 1 edit. */
export function photoEditIntent(text: string): PhotoEditIntent {
  return photoEditIntentOf(photoEdits(text));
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
export function typedPhotoEdits(text: string): PhotoEdits | undefined {
  const edits = photoEdits(text);
  if (!edits.every(changesPicture)) return undefined;
  const words = plain(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  // A question may want an answer rather than an edit.
  if (QUESTION.test(words) || (edits.some(({ kind }) => kind === "select-removal") && IN_A_PAGE.test(words.replace(/(?:^| )the /gu, " ")))) return undefined;
  const marked = /[^\p{ASCII}]/u.test(text);
  return (marked ? NAMES_PHOTO : NAMES_ONE).test(words) ? edits : undefined;
}
