import { foldRecallText, recallSaysKind, type AppIntent, type AppIntentKind, type CanvasPlace, type CanvasView } from "@clarkcant/contracts";

/**
 * What a sentence or a `/canvas` command asks of the canvas.
 *
 * Two shapes. A command is a whole sentence: something to do, and the canvas it is done to, with nothing left over. So
 * "mở canvas ra xem nào" is one, and "canvas element trong HTML là gì" is a question for Clark. While the canvas is what
 * the person is looking at, "hoàn tác" and "phóng to" need not name it. The other shape goes to one thing, named in the person's own words, and it is only a command
 * when something on the canvas answers those words: "quay lại ảnh hồi nãy" with no photo on the canvas is said to Clark
 * like any other sentence.
 */

/** Where a sentence asks for the canvas. "Mở canvas" alone leaves the place as this device last had it. */
const PLACED: Readonly<Record<string, CanvasPlace>> = Object.fromEntries(
  (
    [
      ["beside", ["mo canvas canh chat", "mo canvas ben canh chat", "mo canvas canh cuoc tro chuyen", "mo canvas ben canh cuoc tro chuyen", "mo canvas ben canh", "dat canvas canh chat", "dat canvas ben canh chat", "hien canvas canh chat", "hien canvas ben canh chat", "xem canvas canh chat", "open the canvas beside the chat", "open canvas beside chat", "open the canvas beside chat", "open the canvas next to the chat", "open the canvas next to chat", "show the canvas beside the chat", "show the canvas next to the chat", "put the canvas beside the chat"]],
      ["instead", ["mo canvas toan man hinh", "mo canvas toan cua so", "canvas toan man hinh", "canvas toan cua so", "mo rong canvas", "open the canvas full screen", "open canvas full screen", "open the canvas in the whole window", "make the canvas full screen", "expand the canvas"]],
    ] as const satisfies readonly (readonly [CanvasPlace, readonly string[]])[]
  ).flatMap(([place, phrases]) => phrases.map((phrase) => [phrase, place])),
);

type CanvasIntentKind = Extract<AppIntentKind, `canvas.${string}` | "nav.conversation">;

const WHOLE: Readonly<Record<string, CanvasIntentKind>> = Object.fromEntries(
  (
    [
      ["canvas.open", ["mo canvas", "mo canvas len", "hien canvas", "xem canvas", "vao canvas", "chuyen sang canvas", "open canvas", "open the canvas", "show canvas", "show the canvas", "go to the canvas", "switch to the canvas", "switch to canvas"]],
      ["nav.conversation", ["dong canvas", "thoat canvas", "roi canvas", "tat canvas", "an canvas", "close canvas", "close the canvas", "leave the canvas", "exit the canvas", "hide the canvas"]],
      ["canvas.add", ["dua len canvas", "dat len canvas", "dua cai nay len canvas", "dat cai nay len canvas", "cho cai nay len canvas", "them cai nay vao canvas", "dua ket qua nay len canvas", "dat ket qua nay len canvas", "dua widget nay len canvas", "put this on the canvas", "put it on the canvas", "put that on the canvas", "add this to the canvas", "add it to the canvas", "move this to the canvas", "put this widget on the canvas", "put this result on the canvas"]],
      ["canvas.overview", ["xem toan canh", "xem toan canh canvas", "toan canh canvas", "xem toan bo canvas", "hien toan bo canvas", "xem tat ca tren canvas", "hien tat ca tren canvas", "canvas overview", "show the overview", "show the canvas overview", "show everything on the canvas", "show me everything on the canvas", "fit the canvas"]],
      ["canvas.arrange", ["sap xep canvas", "sap xep lai canvas", "tu sap xep canvas", "don canvas", "don gon canvas", "arrange canvas", "arrange the canvas", "tidy the canvas", "tidy up the canvas", "clean up the canvas", "auto arrange the canvas"]],
      ["canvas.group", ["gom nhom cac muc da chon", "gom nhom cac muc dang chon", "gom cac muc da chon thanh nhom", "nhom cac muc da chon", "nhom cac muc dang chon", "group the selection", "group the selected items", "group selected items"]],
      ["canvas.undo-layout", ["hoan tac sap xep", "hoan tac sap xep canvas", "hoan tac bo cuc", "hoan tac bo cuc canvas", "undo layout", "undo the layout", "undo the canvas layout", "undo the arrangement"]],
      ["canvas.back", ["quay lai muc truoc", "quay lai muc truoc tren canvas", "ve muc truoc", "go back on the canvas", "back to the previous item", "go back to the previous item", "previous item on the canvas"]],
    ] as const satisfies readonly (readonly [CanvasIntentKind, readonly string[]])[]
  ).flatMap(([kind, phrases]) => phrases.map((phrase) => [phrase, kind])),
);

/** The canvas, as the thing something is done to. */
const IT = "(?:the |this |my |cai )?canvas(?: nay| cua (?:toi|minh))?";
const ON_IT = `(?: (?:tren|trong|o|cua|on|in|of) ${IT})`;
const THINGS = "(?: (?:tat ca|toan bo|het|moi|cac|nhung|may|all|all of|the|these|them|everything|things?|items?|cards?|muc|thu|cai|nay))*";
const CHOSEN = "(?:(?:cac|nhung|may) )?(?:(?:muc|cai|thu|the) )?(?:(?:da|dang|vua|toi|minh|duoc) )*chon(?: (?:nay|do))?|(?:the )?(?:selection|selected(?: (?:items|cards|things|ones))?)|(?:what|the (?:items|ones|things)) (?:i|i ve|i have|that i) (?:just )?(?:selected|chose|picked)";
const TIDY = "(?:tu )?(?:sap xep|xep|don dep|don gon|thu don|bo tri|can chinh|don)(?: lai)?|tidy(?: up)?|clean up|re ?arrange|arrange|organi[sz]e|auto ?arrange|straighten(?: up| out)?";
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
  ["canvas.undo", /^(?:hoan tac|undo)(?: (?:lai|di|that|it|(?:thay doi|thao tac|viec|buoc)(?: (?:vua roi|vua lam|cuoi|cuoi cung|gan nhat))?|(?:the|my) last (?:change|thing|step|action|one)))?$|^(?:tra lai nhu cu|tra ve nhu cu|lay lai (?:cai|muc) vua (?:xoa|go|bo)|(?:put|bring) (?:it|that|them) back)$/],
  ["canvas.redo", /^(?:redo(?: (?:that|it|the last (?:change|thing|step)))?|lam lai (?:(?:thay doi|thao tac|viec|buoc|cai) )?vua hoan tac)$/],
];
const ZOOMS: readonly (readonly [CanvasView, RegExp, RegExp])[] = [
  ["in", new RegExp(`^(?:phong to|phong lon|zoom(?: in| vao| gan)|lai gan|zoom to)${A_BIT}$`), new RegExp(`^(?:phong to|phong lon|zoom in|zoom vao|zoom)(?: on| in on| into)? ${IT}${A_BIT}$`)],
  ["out", new RegExp(`^(?:thu nho|thu lai|zoom(?: out| ra| xa| nho))${A_BIT}$`), new RegExp(`^(?:thu nho|zoom out|zoom ra)(?: on| of| from)? ${IT}${A_BIT}$`)],
];
const ALONG = new RegExp(`^(?:pan|scroll|cuon|luot|keo|look|xem tiep|(?:move|slide) (?:the )?(?:view|screen)|keo man hinh|di chuyen man hinh)(?: (?:the view|man hinh))?${A_BIT} ${SIDE}${A_BIT}$|^(?:sang|qua) (?:ben )?(trai|phai)${A_BIT}$|^(?:len|xuong) (?:phia )?(tren|duoi)${A_BIT}$`);
const ALONG_IT = new RegExp(`^(?:pan|scroll|cuon|luot|keo|move|slide|di chuyen|dich|di) ${IT}${A_BIT} ${SIDE}${A_BIT}$`);

function viewOf(sentence: string, here: boolean): CanvasView | undefined {
  const zoom = ZOOMS.find(([, bare, named]) => named.test(sentence) || (here && bare.test(sentence)))?.[0];
  const side = zoom === undefined ? (ALONG_IT.exec(sentence) ?? (here ? ALONG.exec(sentence) : null))?.slice(1).find((found) => found !== undefined) : undefined;
  return zoom ?? (side === undefined ? undefined : SIDES[side]);
}

/**
 * Going to one thing by its name, while the canvas is in front of the person: "mở bảng lương", "take me to the map",
 * "ghi chú khách mời đâu rồi". "Tìm …" and "… ở đâu" are also questions about the world, so those have to say what kind of
 * thing it is, as "tìm ghi chú khách mời" does.
 */
const GO_TO = /^(?:(?:mo|cho xem|cho coi|xem|coi|nhin|den|toi|qua|sang|ve)(?: lai)?|(?:dua|dan) (?:toi|minh) (?:den|toi|qua|sang|ve)|(?:chuyen|nhay|di) (?:sang|den|toi|qua|ve)|phong (?:to|vao)|zoom (?:vao|to|into|in on|on)|open(?: up)?|show(?: me)?|let me see|look at|(?:bring|pull) up|(?:go|get|jump|switch|take me|get me|bring me)(?: back)? to|focus on) (?:cho )?(.+)$/;
const LOOK_FOR = /^(?:tim(?: lai)?(?: (?:giup|cho) (?:toi|minh))?|kiem|find(?: me)?|look for|where is|where s) (.+)$|^(.+?) (?:nam )?(?:o dau|dau)(?: (?:roi|mat|nhi|vay|the|ay|day|ta))*$/;
/** Something new, or the app's own conversation: neither is a thing on the canvas. */
const NOT_ONE = /^(?:mot|them|a|an|another|new|some)(?: |$)|^(?:the |cai |cuoc )*(?:tro chuyen|hoi thoai|conversation|chat)$/;

function namedIn(text: string, folded: string, sentence: string, recalls: CanvasRecall): AppIntent | undefined {
  const sought = LOOK_FOR.exec(sentence)?.slice(1).find((words) => words !== undefined);
  const said = (sought ?? GO_TO.exec(sentence)?.[1])?.replace(/(?: (?:ra|len|lai|xem|coi))+$/, "");
  if (said === undefined || NOT_ONE.test(said)) return undefined;
  if (sought !== undefined && !recallSaysKind(said)) return undefined;
  const canvasQuery = asWritten(text, folded, said);
  return recalls(canvasQuery) ? { kind: "canvas.focus", canvasQuery } : undefined;
}

const ASKED = /^(?:(?:clark oi|nay clark|hey clark|ok clark|clark|oi|please|hay|lam on|vui long|giup toi|giup minh|cho toi|cho minh|(?:toi|minh) (?:muon|can)|can you|could you|would you|will you|i want to|i d like to|let s|lets|now|gio|bay gio|ok|okay|roi) )+/;
const POLITE = /(?: (?:giup toi|giup minh|cho toi|cho minh|di|nhe|nha|voi|nao|a|duoc khong|please|for me|now|thanks|thank you))+$/;
/** "… trên canvas": the canvas is named, so a name it does not hold is answered rather than passed on. */
const ON_CANVAS = /^(?:quay lai|tro lai|mo lai|mo|xem lai|xem|tim|den|dua toi den|phong vao|phong to|go back to|go to|return to|back to|open|show me|show|find|focus on|focus|zoom in on|zoom to|take me to) (.+) (?:tren canvas|trong canvas|on the canvas|on canvas|in the canvas)$/;
const RETURN = /^(?:quay lai|tro lai|mo lai|xem lai|cho toi xem lai|dua toi ve|go back to|return to|back to|take me back to|reopen|show me) (.+)$/;
const FROM_BEFORE = /(?: |^)(?:hoi nay|luc nay|ban nay|khi nay|vua nay|vua roi|vua xem|moi xem|gan day|truoc do|from earlier|from before|from just now|earlier|just now|a moment ago|a while ago|i was looking at|we were looking at|i just had|we just had)$/;

/** "Select … on the canvas". Only with the canvas named: "chọn số 2" is how a person answers a question from Clark. */
const SELECT = /^(?:chon|select|pick) (.+) (?:tren canvas|trong canvas|on the canvas|on canvas|in the canvas)$/;

/** The person's own spelling of a stretch of the folded sentence, so what is said back to them keeps its tone marks. */
function asWritten(text: string, folded: string, part: string): string {
  const [words, plain, wanted] = [text.trim().split(/\s+/), folded.split(" "), part.split(" ")];
  const at = plain.findIndex((_, from) => wanted.every((word, offset) => plain[from + offset] === word));
  if (words.length !== plain.length || at === -1) return part;
  return words.slice(at, at + wanted.length).join(" ").replace(/^[\s"“'‘]+|[\s"”'’.,!?]+$/g, "") || part;
}

/** Whether something on the canvas answers these words. Only the node can say, so it hands this in. */
export type CanvasRecall = (query: string) => boolean;

/** A whole sentence that is a command to the canvas. `here`: it is what the person is looking at, so it need not be named. */
function commandIn(sentence: string, here: boolean): AppIntent | undefined {
  const kind = [...TO_IT, ...(here ? HERE : [])].find(([, said]) => said.test(sentence))?.[0];
  if (kind !== undefined) return { kind };
  const view = viewOf(sentence, here);
  return view === undefined ? undefined : { kind: "canvas.view", canvasView: view };
}

/**
 * What a sentence that names no canvas asks of it, said while the canvas is in front of the person. With `recalls`, also
 * going to the one thing its words can only mean.
 */
export function matchOnCanvas(text: string, recalls?: CanvasRecall): AppIntent | undefined {
  if (text.length > 200) return undefined;
  const folded = foldRecallText(text);
  // Tried as it was said first: "đi" is politeness after "hoàn tác", and in "kéo sang phải đi" as well, but never the command itself.
  const sentence = folded.replace(ASKED, "").replace(POLITE, "");
  return commandIn(folded, true) ?? commandIn(sentence, true) ?? (recalls && namedIn(text, folded, sentence, recalls));
}

export function matchCanvasIntent(text: string, recalls: CanvasRecall | undefined): AppIntent | undefined {
  if (text.length > 200) return undefined;
  const folded = foldRecallText(text);
  const sentence = folded.replace(POLITE, "");
  const whole = Object.hasOwn(WHOLE, sentence) ? WHOLE[sentence] : undefined;
  if (whole !== undefined) return { kind: whole };
  const place = Object.hasOwn(PLACED, sentence) ? PLACED[sentence] : undefined;
  if (place !== undefined) return { kind: "canvas.open", canvasPlace: place };
  const asked = sentence.replace(ASKED, "");
  const command = commandIn(asked, false);
  if (command !== undefined) return command;
  const named = ON_CANVAS.exec(asked)?.[1];
  if (named !== undefined) return { kind: "canvas.focus", canvasQuery: asWritten(text, folded, named) };
  if (SELECT.test(asked)) return selectIntent(text);
  // The conversation is the app's own, whatever is on the canvas: "quay lại cuộc trò chuyện" goes to it.
  const returned = RETURN.exec(asked)?.[1];
  if (returned === undefined || !FROM_BEFORE.test(returned) || /^(?:cuoc tro chuyen|the conversation|conversation)\b/.test(returned)) return undefined;
  return recalls?.(returned) === true ? { kind: "canvas.focus", canvasQuery: asWritten(text, folded, returned) } : undefined;
}

/** What follows "select", with "2-5" written out: the dash that makes it a range is not a word. */
function selectIntent(text: string): AppIntent {
  const written = text.normalize("NFC").trim().replace(/(\d)\s*[-–—]\s*(?=\d)/g, "$1 đến ");
  const words = written.replace(/^(?:\S+\s+)*?(?:chọn|chon|select|pick)\s+/iu, "").replace(/\s+(?:trên|trong|tren|on|in)(?:\s+the)?\s+canvas\b.*$/iu, "");
  return { kind: "canvas.select", canvasQuery: words.slice(0, 200) };
}

const ARGUMENTS: Readonly<Record<string, AppIntentKind>> = {
  "": "canvas.open",
  open: "canvas.open",
  mo: "canvas.open",
  close: "nav.conversation",
  dong: "nav.conversation",
  add: "canvas.add",
  them: "canvas.add",
  overview: "canvas.overview",
  "toan canh": "canvas.overview",
  arrange: "canvas.arrange",
  "sap xep": "canvas.arrange",
  group: "canvas.group",
  nhom: "canvas.group",
  "gom nhom": "canvas.group",
  ungroup: "canvas.ungroup",
  "bo nhom": "canvas.ungroup",
  "tach nhom": "canvas.ungroup",
  undo: "canvas.undo",
  "hoan tac": "canvas.undo",
  redo: "canvas.redo",
  "lam lai": "canvas.redo",
  "undo layout": "canvas.undo-layout",
  "hoan tac sap xep": "canvas.undo-layout",
  back: "canvas.back",
  "quay lai": "canvas.back",
  numbers: "lens.open",
  "danh so": "lens.open",
  "hide numbers": "lens.close",
  "tat so": "lens.close",
};

const PLACES: Readonly<Record<string, CanvasPlace>> = {
  beside: "beside",
  side: "beside",
  canh: "beside",
  "ben canh": "beside",
  "canh chat": "beside",
  full: "instead",
  "full screen": "instead",
  "toan man hinh": "instead",
  "toan cua so": "instead",
};

/** `/canvas`, `/canvas beside`, `/canvas arrange`, `/canvas ảnh hồi nãy`: one of the canvas's own actions, or words about something on it. */
export function canvasCommandIntent(argument: string): AppIntent {
  const folded = foldRecallText(argument);
  if (/^(?:chon|select|pick) \S/.test(folded)) return selectIntent(argument);
  if (Object.hasOwn(PLACES, folded)) return { kind: "canvas.open", canvasPlace: PLACES[folded] as CanvasPlace };
  const kind = Object.hasOwn(ARGUMENTS, folded) ? ARGUMENTS[folded] : undefined;
  if (kind !== undefined) return { kind };
  const view = viewOf(folded, true);
  return view !== undefined ? { kind: "canvas.view", canvasView: view } : { kind: "canvas.focus", canvasQuery: argument.trim().slice(0, 200) };
}
