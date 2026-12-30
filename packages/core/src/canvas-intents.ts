import { asksWhether, CANVAS_ASKED, CANVAS_POLITE, canvasCommandIn, canvasViewOf, canvasWordsAsWritten, foldRecallText, type AppIntent, type AppIntentKind, type CanvasPlace, type CanvasRecall } from "@clarkcant/contracts";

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
      ["canvas.undo", ["hoan tac tren canvas", "hoan tac thay doi tren canvas", "hoan tac viec vua roi tren canvas", "undo on the canvas", "undo the last change on the canvas", "undo the last canvas change"]],
      ["canvas.undo-layout", ["hoan tac sap xep", "hoan tac sap xep canvas", "hoan tac bo cuc", "hoan tac bo cuc canvas", "undo layout", "undo the layout", "undo the canvas layout", "undo the arrangement"]],
      ["canvas.back", ["quay lai muc truoc", "quay lai muc truoc tren canvas", "ve muc truoc", "go back on the canvas", "back to the previous item", "go back to the previous item", "previous item on the canvas"]],
    ] as const satisfies readonly (readonly [CanvasIntentKind, readonly string[]])[]
  ).flatMap(([kind, phrases]) => phrases.map((phrase) => [phrase, kind])),
);

/** "… trên canvas": the canvas is named, so a name it does not hold is answered rather than passed on. */
const ON_CANVAS = /^(?:quay lai|tro lai|mo lai|mo|xem lai|xem|tim|den|dua (?:toi|minh|tui) den|phong vao|phong to|go back to|go to|return to|back to|open|show me|show|find|focus on|focus|zoom in on|zoom to|take me to) (.+) (?:tren canvas|trong canvas|on the canvas|on canvas|in the canvas)$/;
const RETURN = /^(?:quay lai|tro lai|mo lai|xem lai|cho (?:toi|minh|tui) xem lai|dua (?:toi|minh|tui) ve|go back to|return to|back to|take me back to|reopen|show me) (.+)$/;
const FROM_BEFORE = /(?: |^)(?:hoi nay|luc nay|ban nay|khi nay|vua nay|vua roi|vua xem|moi xem|gan day|truoc do|from earlier|from before|from just now|earlier|just now|a moment ago|a while ago|i was looking at|we were looking at|i just had|we just had)$/;

/** "Select … on the canvas". Only with the canvas named: "chọn số 2" is how a person answers a question from Clark. */
const SELECT = /^(?:chon|select|pick) (.+) (?:tren canvas|trong canvas|on the canvas|on canvas|in the canvas)$/;

export function matchCanvasIntent(text: string, recalls: CanvasRecall | undefined): AppIntent | undefined {
  if (text.length > 200 || asksWhether(text)) return undefined;
  const folded = foldRecallText(text);
  const sentence = folded.replace(CANVAS_POLITE, "");
  const whole = Object.hasOwn(WHOLE, sentence) ? WHOLE[sentence] : undefined;
  if (whole !== undefined) return { kind: whole };
  const place = Object.hasOwn(PLACED, sentence) ? PLACED[sentence] : undefined;
  if (place !== undefined) return { kind: "canvas.open", canvasPlace: place };
  const asked = sentence.replace(CANVAS_ASKED, "");
  const command = canvasCommandIn(asked, false);
  if (command !== undefined) return command;
  const named = ON_CANVAS.exec(asked)?.[1];
  if (named !== undefined) return { kind: "canvas.focus", canvasQuery: canvasWordsAsWritten(text, folded, named) };
  if (SELECT.test(asked)) return selectIntent(text);
  // The conversation is the app's own, whatever is on the canvas: "quay lại cuộc trò chuyện" goes to it.
  const returned = RETURN.exec(asked)?.[1];
  if (returned === undefined || !FROM_BEFORE.test(returned) || /^(?:cuoc tro chuyen|the conversation|conversation)\b/.test(returned)) return undefined;
  return recalls?.(returned) === true ? { kind: "canvas.focus", canvasQuery: canvasWordsAsWritten(text, folded, returned) } : undefined;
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
  const view = canvasViewOf(folded, true);
  return view !== undefined ? { kind: "canvas.view", canvasView: view } : { kind: "canvas.focus", canvasQuery: argument.trim().slice(0, 200) };
}
