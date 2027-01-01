import { foldRecallText, type AppIntent } from "@clarkcant/contracts";

/**
 * Putting numbers on what is on the screen, and taking them away again.
 *
 * Whole sentences only, like the canvas's own commands. What is said while the numbers are up ("3 đến 8 trừ 6") can only
 * be read beside the numbers there are, so it is read with the screen the sentence was said to and not here.
 */
type WholeKind = "lens.open" | "lens.divide" | "lens.close";
const WHOLE: Readonly<Record<string, WholeKind>> = Object.fromEntries(
  (
    [
      ["lens.open", [
        "danh so", "danh so len", "danh so lai", "danh so di", "danh so tat ca", "danh so het", "danh so moi thu", "danh so tung cai", "danh so tung muc", "danh so cac muc", "danh so may cai nay", "danh so man hinh", "danh so nhung gi dang thay",
        "hien so", "hien so len", "hien cac so", "hien so tren man hinh", "gan so", "gan so len", "gan so cho tung muc", "danh number", "danh number len", "hien number", "hien number len", "show so", "show so len", "number may cai nay",
        "number everything", "number everything again", "number them", "number them all", "number these", "number the items", "number the screen", "number everything on the screen", "number what you see", "show numbers", "show the numbers", "show me the numbers", "show me numbers", "put numbers on everything", "put numbers on them", "put numbers on the screen", "renumber", "renumber them", "renumber everything",
      ]],
      ["lens.divide", [
        "chia o", "chia o ra", "chia o len", "chia thanh o", "chia no thanh o", "chia cai nay thanh o", "chia luoi", "ke o", "ke luoi",
        "put a grid on it", "put a grid over it", "split it into squares", "split this into squares", "divide it into squares", "divide this into squares", "grid it",
      ]],
      ["lens.close", [
        "bo danh so", "tat danh so", "thoi danh so", "ngung danh so", "tat so", "tat so di", "tat cac so", "an so", "an so di", "an cac so", "cat so di", "cat cac so di", "dong so", "tat number", "an number", "hide so",
        "hide numbers", "hide the numbers", "remove numbers", "remove the numbers", "clear the numbers", "turn off numbers", "turn off the numbers", "turn the numbers off", "put the numbers away", "stop numbering", "no more numbers", "close the numbers",
      ]],
    ] as const satisfies readonly (readonly [WholeKind, readonly string[]])[]
  ).flatMap(([kind, phrases]) => phrases.map((phrase) => [phrase, kind])),
);
const POLITE_BEFORE = /^(?:(?:clark oi|clark|nay clark|hey clark|please|giup toi|giup minh|giup tui|hay|lam on|can you|could you|would you|now|gio|ok|okay) )+/;
const POLITE_AFTER = /(?: (?:giup toi|giup minh|giup tui|cho toi|cho minh|cho tui|di|nhe|nha|voi|a|please|for me|now))+$/;
const WHERE = "(?: (?:(?:dang )?(?:co )?(?:tren|trong|o)|on|in) (?:man hinh|canvas|chat|cuoc tro chuyen|day|(?:the |my )?(?:screen|canvas|chat|page)))?";
/** Every one of what is there, without a word for anything else: "đánh số trang" and "number one" are not about the screen. */
const NUMBER_THEM = new RegExp(`^(?:(?:danh|gan|dat|hien|ghi)(?: cac)? so(?: (?:len|lai|cho|vao|tat ca|het|toan bo|moi|cac|nhung|may|tung|muc|cai|thu|the|nay|do))*${WHERE}(?: (?:len|lai))*|(?:number|label|put (?:a )?numbers? on|show (?:me )?(?:the )?numbers on)(?: (?:everything|each|every|all|them|these|those|the))(?: (?:one|of|them|these|those|the|items?|things?|cards?|all))*${WHERE}(?: again)?|put (?:a )?numbers?${WHERE.slice(0, -1)})$`);

/** "Sơ đồ" is a diagram and "sổ" a notebook. Without their marks both read as "số", so a marked word that is not "số" is no number. */
const NOT_NUMBER = /(?<!\p{L})s[ơớờởỡợổỗộởỏõọồò](?!\p{L})/iu;

export function matchLensIntent(text: string): AppIntent | undefined {
  if (text.length > 120 || NOT_NUMBER.test(text.normalize("NFC"))) return undefined;
  const folded = foldRecallText(text);
  const sentences = [folded, folded.replace(POLITE_BEFORE, "").replace(POLITE_AFTER, "")];
  const kind = sentences.map((words) => (Object.hasOwn(WHOLE, words) ? WHOLE[words] : undefined)).find((found) => found !== undefined) ?? (sentences.some((words) => NUMBER_THEM.test(words)) ? "lens.open" : undefined);
  return kind === undefined ? undefined : { kind };
}
