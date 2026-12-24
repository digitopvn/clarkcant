import { choosePlaces, onlyNaming, recallSceneItems, splitExceptions, type RecallCandidate, type ScenePoint } from "@clarkcant/contracts";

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

/**
 * What words choose, or `undefined` when they name nothing there: "2 đến 5 trừ 3", "tất cả ảnh", "all except the budget".
 *
 * Numbers are places in reading order, which the canvas writes on the items while it is being spoken to.
 */
export function selectFromWords(words: string, order: readonly string[], items: readonly RecallCandidate[]): string[] | undefined {
  const { wanted, everything, unwanted } = splitExceptions(words);
  const places = order.map((_, index) => index + 1);
  const read = (part: string, all: boolean): string[] => {
    const numbers = part === "" ? undefined : choosePlaces(part, places);
    if (numbers?.ok === true) return numbers.places.flatMap((place) => order[place - 1] ?? []);
    // A number that is not there was misheard, and the ones that are there are then not what was asked for either.
    if (numbers !== undefined && numbers.why !== "not-numbers") return [];
    const named = part === "" ? [] : recallSceneItems(part, items);
    if (named.length > 0) {
      const best = Math.max(...named.map((match) => match.coverage));
      return named.filter((match) => match.coverage === best).map((match) => match.itemId);
    }
    return all && onlyNaming(part) ? [...order] : [];
  };
  const chosen = new Set(read(wanted, everything));
  if (unwanted !== "") {
    const left = read(unwanted, false);
    // "All but the budget" with no budget there is a misunderstanding, not a request for everything.
    if (left.length === 0) return undefined;
    for (const id of left) chosen.delete(id);
  }
  return chosen.size === 0 ? undefined : inOrder(order, chosen);
}
