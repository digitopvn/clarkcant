import type { SceneGroup, SceneItem } from "@clarkcant/contracts";

import { readingOrder } from "./geometry.ts";

export interface ReadingRun {
  /** The group these are in, or `undefined` for items on their own. */
  group: SceneGroup | undefined;
  items: SceneItem[];
}

/**
 * The canvas read from the start to the end: rows from the top, and a group's items together where its first one is.
 *
 * One order for everything that needs one: the list, the numbers a person can say, a range, and where the keyboard goes
 * next.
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
