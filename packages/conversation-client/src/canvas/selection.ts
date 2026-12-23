import { foldRecallText, recallSceneItems, type RecallCandidate, type ScenePoint } from "@clarkcant/contracts";

import { intersects, rectBetween, type Rect } from "./geometry.ts";

/**
 * Choosing several things at once: a run of them, all but some, everything under a lasso, or from words.
 *
 * Every function takes the order things are read in and works on ids alone, so the answer is the same whether the things
 * are items on a canvas, rows of a long list of which only some are drawn, or the parts of a widget.
 */

export const toggleSelected = (selection: readonly string[], id: string): string[] =>
  selection.includes(id) ? selection.filter((entry) => entry !== id) : [...selection, id];

/** From one to the other in reading order, both included, whichever came first. An id no longer there selects only the other. */
export function selectRange(order: readonly string[], from: string, to: string): string[] {
  const [start, end] = [order.indexOf(from), order.indexOf(to)];
  if (end === -1) return start === -1 ? [] : [from];
  if (start === -1) return [to];
  return order.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/** In reading order, without what no longer exists. */
export const inOrder = (order: readonly string[], selection: Iterable<string>): string[] => {
  const chosen = new Set(selection);
  return order.filter((id) => chosen.has(id));
};

/** What a dragged rectangle touches, added to what was chosen when `add`, in the order given. */
export function selectLasso(
  targets: readonly { id: string; rect: Rect }[],
  from: ScenePoint,
  to: ScenePoint,
  already: readonly string[] = [],
): string[] {
  const lasso = rectBetween(from, to);
  const touched = new Set([...already, ...targets.filter((target) => intersects(target.rect, lasso)).map((target) => target.id)]);
  const order = targets.map((target) => target.id);
  return [...inOrder(order, touched), ...already.filter((id) => !order.includes(id))];
}

const NUMBER_WORDS: Readonly<Record<string, number>> = Object.fromEntries(
  [
    ["mot", "one", "first"],
    ["hai", "two", "second"],
    ["ba", "three", "third"],
    ["bon", "four", "fourth"],
    ["nam", "five", "fifth"],
    ["sau", "six", "sixth"],
    ["bay", "seven", "seventh"],
    ["tam", "eight", "eighth"],
    ["chin", "nine", "ninth"],
    ["muoi", "ten", "tenth"],
  ].flatMap((words, index) => words.map((word) => [word, index + 1])),
);
const NAMING = new Set("so muc cac nhung cai thu tu va cung the number numbers item items from and also tren canvas".split(" "));
const UP_TO = new Set(["den", "toi", "to", "through", "thru", "until"]);
const EXCEPT = /(?: |^)(?:ngoai tru|tru ra|tru|khong lay|bo|except for|except|but not|excluding|without|minus)(?: |$)/;
const EVERYTHING = /^(?:tat ca|toan bo|het|all of|all|everything|every)(?: |$)/;

/** "2 đến 5", "1, 3 và 7", "hai tới bốn" as places in the order, or `undefined` when it is not only numbers. */
function readNumbers(folded: string): number[] | undefined {
  const words = folded.split(" ").filter((word) => word !== "" && !NAMING.has(word));
  if (words.length === 0) return undefined;
  const numbers: number[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (UP_TO.has(word)) {
      const [from, next] = [numbers.at(-1), numberOf(words[at + 1])];
      if (from === undefined || next === undefined || Math.abs(next - from) > 300) return undefined;
      for (let value = from; value !== next; ) numbers.push((value += next > from ? 1 : -1));
      at += 1;
      continue;
    }
    const value = numberOf(word);
    if (value === undefined) return undefined;
    numbers.push(value);
  }
  return numbers;
}
const numberOf = (word: string | undefined): number | undefined => {
  if (word === undefined) return undefined;
  if (/^\d{1,3}$/.test(word)) return Number(word);
  return NUMBER_WORDS[word];
};

/**
 * What words choose, or `undefined` when they name nothing there: "2 đến 5 trừ 3", "tất cả ảnh", "all except the budget".
 *
 * Numbers are places in reading order, which the canvas writes on the items while it is being spoken to.
 */
export function selectFromWords(words: string, order: readonly string[], items: readonly RecallCandidate[]): string[] | undefined {
  const folded = foldRecallText(words);
  const split = EXCEPT.exec(` ${folded} `);
  const wanted = (split === null ? folded : ` ${folded} `.slice(0, split.index)).trim();
  const unwanted = split === null ? "" : ` ${folded} `.slice(split.index + split[0].length).trim();
  const read = (part: string): string[] => {
    const rest = part.replace(EVERYTHING, "").trim();
    const everything = rest !== part;
    const numbers = readNumbers(rest);
    if (numbers !== undefined) return numbers.flatMap((place) => order[place - 1] ?? []);
    const named = part === "" ? [] : recallSceneItems(rest, items);
    if (named.length > 0) {
      const best = Math.max(...named.map((match) => match.coverage));
      return named.filter((match) => match.coverage === best).map((match) => match.itemId);
    }
    return everything && rest.split(" ").every((word) => word === "" || NAMING.has(word)) ? [...order] : [];
  };
  const chosen = new Set(wanted === "" ? order : read(wanted));
  if (unwanted !== "") {
    const left = read(unwanted);
    // "All but the budget" with no budget there is a misunderstanding, not a request for everything.
    if (left.length === 0) return undefined;
    for (const id of left) chosen.delete(id);
  }
  return chosen.size === 0 ? undefined : inOrder(order, chosen);
}
