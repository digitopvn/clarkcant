import type { AppIntent, AppIntentKind, CanvasView } from "./app-intents.ts";
import { foldRecallText, recallSaysKind } from "./scene-recall.ts";
import { asksWhether, splitTurnVerb, type TurnVerb } from "./turn-words.ts";

/**
 * What a sentence asks of the canvas itself: to look closer, to take something back, to go to one thing on it.
 *
 * The page reads a typed sentence with this to know whether the screen it is sent from matters, and the node to know what
 * was asked, so neither can take for a command what the other does not.
 */

type CanvasIntentKind = Extract<AppIntentKind, `canvas.${string}` | "nav.conversation">;

/** The canvas, as the thing something is done to. */
const IT = "(?:the |this |my |cai )?canvas(?: nay| cua (?:toi|minh|tui))?";
const ON_IT = `(?: (?:tren|trong|o|cua|on|in|of) ${IT})`;
const THINGS = "(?: (?:tat ca|toan bo|het|moi|cac|nhung|may|all|all of|the|these|them|everything|things?|items?|cards?|muc|thu|cai|nay))*";
const CHOSEN = "(?:(?:cac|nhung|may) )?(?:(?:muc|cai|thu|the) )?(?:(?:da|dang|vua|toi|minh|tui|duoc) )*chon(?: (?:nay|do))?|(?:the )?(?:selection|selected(?: (?:items|cards|things|ones))?)|(?:what|the (?:items|ones|things)) (?:i|i ve|i have|that i) (?:just )?(?:selected|chose|picked)";
/** "Dọn hết canvas" may well be to clear it away, so that is Clark's to read. */
const TIDY = "(?:tu )?(?:sap xep|xep|don dep|don gon|thu don|bo tri|can chinh|don(?! (?:het|tat ca|toan bo|moi thu)))(?: lai)?|tidy(?: up)?|clean up|re ?arrange|arrange|organi[sz]e|auto ?arrange|straighten(?: up| out)?";
const NEATLY = "(?: (?:lai|cho|gon|gang|gon gang|ngan nap|up|neatly|nicely|again))*";
const A_BIT = "(?: (?:them|len|lai|bot|ra|vao|chut|mot|ti|xiu|hon|nua|a|bit|little|more|further|closer|again))*";
const SIDES: Readonly<Record<string, CanvasView>> = { trai: "left", left: "left", phai: "right", right: "right", tren: "up", len: "up", up: "up", duoi: "down", xuong: "down", down: "down" };
const SIDE = "(?:(?:ve|sang|qua|ben|phia|len|xuong|to|the) )*(trai|phai|tren|duoi|len|xuong|left|right|up|down)";

/** What is done to the canvas, said with it named. */
const TO_IT: readonly (readonly [CanvasIntentKind, RegExp])[] = [
  ["canvas.open", new RegExp(`^(?:mo|bat|hien|xem|vao|den|sang|qua|(?:chuyen|doi) (?:sang|qua)|(?:quay|tro) (?:lai|ve)|ve|open(?: up)?|show(?: me)?|bring (?:up|back)|pull up|(?:go|get|switch|return|take me)(?: back)? to) ${IT}(?: (?:len|ra|lai|xem|up))*$`)],
  ["nav.conversation", new RegExp(`^(?:dong|thoat|thoat khoi|thoat ra khoi|roi|roi khoi|tat|an|cat|close|leave|exit|hide|get out of|put away) ${IT}(?: lai)?$`)],
  ["canvas.overview", new RegExp(`^(?:(?:xem|hien|nhin|thay|see|show|show me|view|fit) )?(?:toan (?:bo|canh)|het|tat ca|moi thu|the (?:whole|entire|full)|the overview of|(?:all|everything)(?: (?:on|in|of))?)(?: (?:cac muc|moi thu|cac thu))?(?: (?:tren|trong|cua))? ${IT}$`)],
  ["canvas.arrange", new RegExp(`^(?:${TIDY})(?:${THINGS}(?: (?:tren|trong|on|in))?) ${IT}${NEATLY}$`)],
  ["canvas.group", new RegExp(`^(?:gom nhom|gom|nhom|gop|group)(?: lai)? (?:${CHOSEN})(?: (?:lai|thanh|vao|mot|nhom|into|one|a|group|together|with|nhau|voi))*${ON_IT}?$`)],
  ["canvas.ungroup", new RegExp(`^(?:(?:bo|tach|ra|go|huy) (?:gom )?nhom|bo gom|ungroup|break up|split)(?: (?:${CHOSEN}|the group|nhom nay|nay|this group|them|these))?${ON_IT}$`)],
  ["canvas.undo", new RegExp(`^(?:hoan tac|undo)(?: (?:lai|that|it|(?:thay doi|thao tac|viec|buoc)(?: (?:vua roi|vua lam|cuoi|cuoi cung|gan nhat))?|(?:the|my) last (?:change|thing|step|action|one)|the change))?(?:${ON_IT}| ${IT})$`)],
  ["canvas.redo", new RegExp(`^(?:lam lai(?: (?:thay doi|thao tac|viec|buoc))?(?: vua hoan tac)?|redo(?: (?:that|it|the last (?:change|thing|step)|what i undid))?)${ON_IT}$`)],
];
/** The same said while the canvas is in front of the person, where only the canvas can be meant. "Làm lại" alone may well be Clark's answer. */
const HERE: readonly (readonly [CanvasIntentKind, RegExp])[] = [
  ["canvas.overview", /^(?:(?:xem|hien|nhin) (?:toan (?:bo|canh)|het|tat ca|moi thu)|toan canh|zoom to fit|fit (?:everything|all)(?: in)?|(?:show|see) (?:everything|(?:it|them) all|the whole thing)|zoom (?:all the way out|out all the way))$/],
  ["canvas.arrange", new RegExp(`^(?:(?:tu )?(?:sap xep|xep|don dep|don)(?: lai)?${THINGS} (?:gon|gon gang|ngan nap|lai)|(?:tu )?sap xep(?: lai)?(?: (?:cac muc|moi thu|tat ca|het))?|don (?:dep|gon)(?: lai)?|(?:tidy|clean) (?:this |it |things |everything )?up|(?:arrange|rearrange|tidy|organi[sz]e) (?:everything|things|the items|all of them|them|it all))$`)],
  ["canvas.group", new RegExp(`^(?:gom nhom|gom|nhom|gop)(?: lai)(?: (?:thanh|mot|nhom|voi|nhau))*$|^(?:gom nhom|group them|group these|group)$`)],
  ["canvas.ungroup", new RegExp(`^(?:(?:bo|tach|ra|go|huy) (?:gom )?nhom|bo gom|ungroup)(?: (?:${CHOSEN}|nay|nhom nay|them|these|this group|this|it))?$`)],
  ["canvas.back", /^(?:quay|tro|lui) lai$|^(?:go )?back$/],
  ["canvas.undo", /^(?:hoan tac|undo)(?: (?:lai|di|that|it|(?:thay doi|thao tac|viec|buoc)(?: (?:vua roi|vua lam|cuoi|cuoi cung|gan nhat))?|(?:the|my) last (?:change|thing|step|action|one)))?$|^(?:tra lai nhu cu|tra ve nhu cu|lay lai (?:cai|muc) vua (?:xoa|go|bo)|(?:put|bring) (?:it|that|them) back)$/],
  ["canvas.redo", /^(?:redo(?: (?:that|it|the last (?:change|thing|step)))?|lam lai (?:(?:thay doi|thao tac|viec|buoc|cai) )?vua hoan tac)$/],
];
/** "Lấy lại mục vừa xóa": what was removed, and not whatever was changed last. "Put it back" may be about a move. */
const REMOVED = new RegExp(
  `^(?:(?:lay|mo|tra|dua) lai|khoi phuc)(?: (?:cai|muc|thu|the|ghi chu|anh|nhung|cac|may|thu do))*(?: (?:ma )?(?:toi|minh|tui|ban))? (?:vua(?: moi)?|da|moi) (?:xoa|go|bo)(?: di)?${ON_IT}?$` +
    `|^(?:restore|undelete|bring back|put back)(?: (?:the|that|my|last))* (?:(?:removed|deleted)(?: (?:item|card|note|thing|one))?s?|(?:(?:item|card|note|thing|one)s? )?(?:(?:that|which) )?(?:i|you) (?:just )?(?:removed|deleted)|what (?:i|you) (?:just )?(?:removed|deleted))${ON_IT}?$`,
);
/** "Gõ", typed, is written with another mark than "gỡ", taken off: what the person typed is nothing that was removed. */
const TYPED = /(?<![\p{L}\p{M}])gõ(?![\p{L}\p{M}])/u;
const saysTyped = (text: string): boolean => TYPED.test(text.normalize("NFC").toLowerCase());

/** Whether a sentence asks for what was removed to be brought back. */
export function asksForRemoved(text: string): boolean {
  if (saysTyped(text)) return false;
  const folded = foldRecallText(text);
  return [folded, folded.replace(CANVAS_ASKED, "").replace(CANVAS_POLITE, "")].some((sentence) => REMOVED.test(sentence));
}

const ZOOMS: readonly (readonly [CanvasView, RegExp, RegExp])[] = [
  ["in", new RegExp(`^(?:phong to|phong lon|zoom(?: in| vao| gan)|lai gan|zoom to)${A_BIT}$`), new RegExp(`^(?:phong to|phong lon|zoom in|zoom vao|zoom)(?: on| in on| into)? ${IT}${A_BIT}$`)],
  ["out", new RegExp(`^(?:thu nho|thu lai|zoom(?: out| ra| xa| nho))${A_BIT}$`), new RegExp(`^(?:thu nho|zoom out|zoom ra)(?: on| of| from)? ${IT}${A_BIT}$`)],
];
const ALONG = new RegExp(`^(?:pan|scroll|cuon|luot|keo|look|xem tiep|(?:move|slide) (?:the )?(?:view|screen)|keo man hinh|di chuyen man hinh)(?: (?:the view|man hinh))?${A_BIT} ${SIDE}${A_BIT}$|^(?:sang|qua) (?:ben )?(trai|phai)${A_BIT}$|^(?:len|xuong) (?:phia )?(tren|duoi)${A_BIT}$`);
const ALONG_IT = new RegExp(`^(?:pan|scroll|cuon|luot|keo|move|slide|di chuyen|dich|di) ${IT}${A_BIT} ${SIDE}${A_BIT}$`);

export function canvasViewOf(sentence: string, here: boolean): CanvasView | undefined {
  const zoom = ZOOMS.find(([, bare, named]) => named.test(sentence) || (here && bare.test(sentence)))?.[0];
  const side = zoom === undefined ? (ALONG_IT.exec(sentence) ?? (here ? ALONG.exec(sentence) : null))?.slice(1).find((found) => found !== undefined) : undefined;
  return zoom ?? (side === undefined ? undefined : SIDES[side]);
}

/**
 * Going to one thing by its name, while the canvas is in front of the person: "mở bảng lương", "take me to the map",
 * "ghi chú khách mời đâu rồi". "Tìm …" and "… ở đâu" are also questions about the world, so those have to say what kind of
 * thing it is, as "tìm ghi chú khách mời" does.
 */
const GO_TO = /^(?:(?:mo|cho xem|cho coi|xem|coi|nhin|den|toi|qua|sang|ve)(?: lai)?|(?:dua|dan) (?:toi|minh|tui) (?:den|toi|qua|sang|ve)|(?:chuyen|nhay|di) (?:sang|den|toi|qua|ve)|phong (?:to|vao)|zoom (?:vao|to|into|in on|on)|open(?: up)?|show(?: me)?|let me see|look at|(?:bring|pull) up|(?:go|get|jump|switch|take me|get me|bring me)(?: back)? to|focus on) (?:cho )?(.+)$/;
const LOOK_FOR = /^(?:tim(?: lai)?(?: (?:giup|cho) (?:toi|minh|tui))?|kiem|find(?: me)?|look for|where is|where s) (.+)$|^(.+?) (?:nam )?(?:o dau|dau)(?: (?:roi|mat|nhi|vay|the|ay|day|ta))*$/;
/** Something new, or the app's own conversation: neither is a thing on the canvas. */
const NOT_ONE = /^(?:mot|them|a|an|another|new|some)(?: |$)|^(?:the |cai |cuoc )*(?:tro chuyen|hoi thoai|conversation|chat)$/;

function namedIn(text: string, folded: string, sentence: string, recalls: CanvasRecall): AppIntent | undefined {
  const sought = LOOK_FOR.exec(sentence)?.slice(1).find((words) => words !== undefined);
  const said = (sought ?? GO_TO.exec(sentence)?.[1])?.replace(/(?: (?:ra|len|lai|xem|coi))+$/, "");
  if (said === undefined || NOT_ONE.test(said)) return undefined;
  if (sought !== undefined && !recallSaysKind(said)) return undefined;
  const canvasQuery = canvasWordsAsWritten(text, folded, said);
  return recalls(canvasQuery) ? { kind: "canvas.focus", canvasQuery } : undefined;
}

export const CANVAS_ASKED = /^(?:(?:clark oi|nay clark|hey clark|ok clark|clark|oi|please|hay|lam on|vui long|giup toi|giup minh|giup tui|cho toi|cho minh|cho tui|(?:toi|minh|tui) (?:muon|can)|can you|could you|would you|will you|i want to|i d like to|let s|lets|now|gio|bay gio|ok|okay|roi) )+/;
export const CANVAS_POLITE = /(?: (?:giup toi|giup minh|giup tui|cho toi|cho minh|cho tui|di|nhe|nha|voi|nao|a|duoc khong|please|for me|now|thanks|thank you))+$/;
/** The person's own spelling of a stretch of the folded sentence, so what is said back to them keeps its tone marks. */
export function canvasWordsAsWritten(text: string, folded: string, part: string): string {
  const [words, plain, wanted] = [text.trim().split(/\s+/), folded.split(" "), part.split(" ")];
  const at = plain.findIndex((_, from) => wanted.every((word, offset) => plain[from + offset] === word));
  if (words.length !== plain.length || at === -1) return part;
  return words.slice(at, at + wanted.length).join(" ").replace(/^[\s"“'‘]+|[\s"”'’.,!?]+$/g, "") || part;
}

/** Whether something on the canvas answers these words. Only the node can say, so it hands this in. */
export type CanvasRecall = (query: string) => boolean;

/** A whole sentence that is a command to the canvas. `here`: it is what the person is looking at, so it need not be named. */
export function canvasCommandIn(sentence: string, here: boolean): AppIntent | undefined {
  const kind = [...TO_IT, ...(here ? HERE : [])].find(([, said]) => said.test(sentence))?.[0];
  if (here && REMOVED.test(sentence)) return { kind: "canvas.undo", canvasRemoval: true };
  if (kind !== undefined) return { kind };
  const view = canvasViewOf(sentence, here);
  return view === undefined ? undefined : { kind: "canvas.view", canvasView: view };
}

/**
 * What a sentence that names no canvas asks of it, said while the canvas is in front of the person. With `recalls`, also
 * going to the one thing its words can only mean.
 */
export function matchOnCanvas(text: string, recalls?: CanvasRecall): AppIntent | undefined {
  if (text.length > 200 || asksWhether(text)) return undefined;
  const folded = foldRecallText(text);
  // Tried as it was said first: "đi" is politeness after "hoàn tác", and in "kéo sang phải đi" as well, but never the command itself.
  const sentence = folded.replace(CANVAS_ASKED, "").replace(CANVAS_POLITE, "");
  const command = canvasCommandIn(folded, true) ?? canvasCommandIn(sentence, true);
  if (command?.kind === "canvas.undo" && saysTyped(text)) return undefined;
  return command ?? (recalls && namedIn(text, folded, sentence, recalls));
}

export interface CanvasNaming {
  verb: Exclude<TurnVerb, "open">;
  /** What it is done to, as it was said. `""`: everything there is. */
  query: string;
  /** Everything that answers it, and not the one thing that does. */
  all: boolean;
}
const EVERY = /^(?:(?:tat ca|toan bo|het|moi|cac|nhung|may|all|every|each)(?: |$))+(?:(?:of|cai|the|these|those)(?: |$))*/;
const SEVERAL = /^(?:(?:the|these|those|my) )*[a-z]+s$/;
const ANYTHING = /^(?:thu|muc|cai|things?|items?|everything|one)?$/;

/**
 * Something done to things on the canvas in front, called by their name or their kind: "xóa bảng lương", "chọn tất cả
 * ảnh", "group the notes". "Bỏ" is left out: said of a thing by its name it is as often about the thing itself.
 */
export function nameOnCanvas(text: string): CanvasNaming | undefined {
  if (text.length > 200 || asksWhether(text)) return undefined;
  const { verb, said, rest: after } = splitTurnVerb(text);
  if (verb === null || verb === "open" || said === "bo" || after === "") return undefined;
  const rest = after.replace(CANVAS_POLITE, "").replace(/ (?:tren|trong|khoi|on|off|from|in)(?: the)? canvas$/, "").replace(/(?: (?:lai|vao|thanh|mot|nhom|voi|nhau|into|one|a|group|together))+$/, "");
  const every = rest.replace(/^everything$/, "all").replace(EVERY, "");
  const all = every !== rest || (verb === "group" && recallSaysKind(rest)) || (SEVERAL.test(rest) && recallSaysKind(rest));
  if (all && ANYTHING.test(every)) return verb === "remove" ? undefined : { verb, query: "", all };
  // Of a kind there can be several. By name there is one.
  if (NOT_ONE.test(every) || (all && !recallSaysKind(every))) return undefined;
  return { verb, query: canvasWordsAsWritten(text, foldRecallText(text), every), all };
}

/** Whether a sentence may be asking something of the canvas, so that what is on it has to be known to read it. */
export const mayAskCanvas = (text: string): boolean => matchOnCanvas(text, () => true) !== undefined || nameOnCanvas(text) !== undefined;
