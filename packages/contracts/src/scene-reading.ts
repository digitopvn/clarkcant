import type { SceneGroup, SceneItem, ScenePoint, SceneSize } from "./workspace.ts";

/**
 * Items in the order a person reads them: rows from the top, each from the left.
 *
 * Two items are in one row when their middles are within half of the shorter one, so a few pixels of unevenness from
 * placing things by hand does not send reading back and forth.
 */
export function readingOrder<T extends { itemId: string; position: ScenePoint; size: SceneSize }>(items: readonly T[]): T[] {
  const middle = (item: T): number => item.position.y + item.size.height / 2;
  const byTop = [...items].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x || a.itemId.localeCompare(b.itemId));
  const rows: { items: T[]; middle: number; height: number }[] = [];
  for (const item of byTop) {
    const row = rows.find((entry) => Math.abs(entry.middle - middle(item)) <= Math.min(entry.height, item.size.height) / 2);
    if (row === undefined) rows.push({ items: [item], middle: middle(item), height: item.size.height });
    else row.items.push(item);
  }
  return rows
    .sort((a, b) => a.middle - b.middle)
    .flatMap((row) => row.items.sort((a, b) => a.position.x - b.position.x || a.itemId.localeCompare(b.itemId)));
}

export interface ReadingRun {
  /** The group these are in, or `undefined` for items on their own. */
  group: SceneGroup | undefined;
  items: SceneItem[];
}

/**
 * The canvas read from the start to the end: rows from the top, and a group's items together where its first one is.
 *
 * One order for everything that needs one: the list, the numbers a person can say, a range, where the keyboard goes next,
 * and the number Clark is told for each thing.
 */
export function readingRuns(items: readonly SceneItem[], groups: readonly SceneGroup[]): ReadingRun[] {
  const known = new Map(groups.map((group) => [group.groupId as string, group]));
  const runs: ReadingRun[] = [];
  const placed = new Set<string>();
  const inTurn = readingOrder(items);
  for (const item of inTurn) {
    const group = item.groupId === null ? undefined : known.get(item.groupId);
    if (group === undefined) {
      const last = runs.at(-1);
      if (last !== undefined && last.group === undefined) last.items.push(item);
      else runs.push({ group: undefined, items: [item] });
    } else if (!placed.has(group.groupId)) {
      placed.add(group.groupId);
      runs.push({ group, items: inTurn.filter((entry) => entry.groupId === group.groupId) });
    }
  }
  return runs;
}
