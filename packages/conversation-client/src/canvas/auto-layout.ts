import { readingOrder, type SceneGroup, type SceneItem, type SceneItemId, type ScenePoint } from "@clarkcant/contracts";

import { boundsOf, inflate, intersects, rectOf, type Rect } from "./geometry.ts";

/** Room between two items, and around a group so its outline and name do not touch the next one. */
export const LAYOUT_GAP = 24;
export const GROUP_PADDING = 20;
/** The strip above a group's items that its name is written on, as tall as a finger needs. */
export const GROUP_HEAD = 44;

interface Block {
  width: number;
  height: number;
  /** Where each item goes, from the block's own top left. */
  items: { itemId: SceneItemId; at: ScenePoint }[];
}

const grid = (value: number): number => Math.round(value);

/**
 * Put rectangles side by side in rows no wider than `width`, stepping over anything in `kept`.
 *
 * Rows rather than a tighter packing on purpose: the result keeps the order the items were in, so a person finds a thing
 * where its neighbours went.
 */
function rows(sizes: readonly { width: number; height: number }[], width: number, origin: ScenePoint, kept: readonly Rect[]): ScenePoint[] {
  const placed: ScenePoint[] = [];
  let y = origin.y;
  let x = origin.x;
  let tallest = 0;
  const nextRow = (): void => {
    y += tallest + LAYOUT_GAP;
    x = origin.x;
    tallest = 0;
  };
  for (const size of sizes) {
    for (;;) {
      if (x > origin.x && x + size.width > origin.x + width) {
        nextRow();
        continue;
      }
      const wanted: Rect = { x, y, width: size.width, height: size.height };
      const inTheWay = kept.find((rect) => intersects(inflate(rect, LAYOUT_GAP / 2), wanted));
      if (inTheWay === undefined) break;
      const past = inTheWay.x + inTheWay.width + LAYOUT_GAP;
      if (past + size.width <= origin.x + width) {
        x = past;
        continue;
      }
      // Nothing fits beside what is kept on this row: go below the row, or below the kept item when the row is empty.
      if (tallest === 0) y = inTheWay.y + inTheWay.height + LAYOUT_GAP;
      else nextRow();
      x = origin.x;
    }
    placed.push({ x, y });
    x += size.width + LAYOUT_GAP;
    tallest = Math.max(tallest, size.height);
  }
  return placed;
}

const widthFor = (sizes: readonly { width: number; height: number }[], shape: number): number => {
  const area = sizes.reduce((sum, size) => sum + (size.width + LAYOUT_GAP) * (size.height + LAYOUT_GAP), 0);
  return Math.max(...sizes.map((size) => size.width), Math.sqrt(area * shape));
};

/**
 * A tidy arrangement of a scene: groups kept together, everything in the order it was in, nothing over anything else.
 *
 * The same scene always gives the same answer. An item kept in place is neither moved nor covered, and the result starts
 * where the loose items did, so the canvas does not jump somewhere else. Only items that move are returned.
 */
export function tidyLayout(
  items: readonly SceneItem[],
  groups: readonly SceneGroup[],
  /** Width over height the result should be near: the screen's own. */
  shape = 1.6,
): { itemId: SceneItemId; position: ScenePoint }[] {
  const loose = readingOrder(items.filter((item) => !item.pinned));
  const start = boundsOf(loose.map(rectOf));
  if (start === undefined) return [];
  const known = new Set(groups.map((group) => group.groupId));
  const blocks: Block[] = [];
  const seen = new Set<string>();
  for (const item of loose) {
    const { groupId } = item;
    if (groupId === null || !known.has(groupId)) {
      blocks.push({ ...item.size, items: [{ itemId: item.itemId, at: { x: 0, y: 0 } }] });
      continue;
    }
    if (seen.has(groupId)) continue;
    seen.add(groupId);
    const members = loose.filter((entry) => entry.groupId === groupId);
    const sizes = members.map((entry) => entry.size);
    const spots = rows(sizes, widthFor(sizes, 1.4), { x: GROUP_PADDING, y: GROUP_HEAD }, []);
    const inner = boundsOf(members.map((entry, index) => ({ ...(spots[index] ?? { x: 0, y: 0 }), ...entry.size })));
    if (inner === undefined) continue;
    blocks.push({
      width: inner.x + inner.width + GROUP_PADDING,
      height: inner.y + inner.height + GROUP_PADDING,
      items: members.map((entry, index) => ({ itemId: entry.itemId, at: spots[index] ?? { x: 0, y: 0 } })),
    });
  }
  const kept = items.filter((item) => item.pinned).map(rectOf);
  const spots = rows(blocks, widthFor(blocks, shape), { x: grid(start.x), y: grid(start.y) }, kept);
  const before = new Map(items.map((item) => [item.itemId, item.position]));
  return blocks.flatMap((block, index) =>
    block.items.flatMap(({ itemId, at }) => {
      const spot = spots[index] ?? { x: 0, y: 0 };
      const position = { x: grid(spot.x + at.x), y: grid(spot.y + at.y) };
      const now = before.get(itemId);
      return now?.x === position.x && now.y === position.y ? [] : [{ itemId, position }];
    }),
  );
}

/**
 * A free place for something new, as near the middle of what is on screen as it can be without covering anything.
 *
 * Looked for ring by ring around that middle, so a new item lands where the person is looking.
 */
export function freePlace(size: { width: number; height: number }, near: ScenePoint, items: readonly SceneItem[]): ScenePoint {
  const taken = items.map((item) => inflate(rectOf(item), LAYOUT_GAP / 2));
  const centred = { x: grid(near.x - size.width / 2), y: grid(near.y - size.height / 2) };
  const free = (at: ScenePoint): boolean => !taken.some((rect) => intersects(rect, { ...at, ...size }));
  if (free(centred)) return centred;
  const step = { x: size.width / 2 + LAYOUT_GAP, y: size.height / 2 + LAYOUT_GAP };
  for (let ring = 1; ring <= 40; ring += 1) {
    const spots: ScenePoint[] = [];
    for (let column = -ring; column <= ring; column += 1) {
      for (let row = -ring; row <= ring; row += 1) {
        if (Math.max(Math.abs(column), Math.abs(row)) !== ring) continue;
        spots.push({ x: grid(centred.x + column * step.x), y: grid(centred.y + row * step.y) });
      }
    }
    const distance = (at: ScenePoint): number => Math.hypot(at.x - centred.x, at.y - centred.y);
    const spot = spots.filter(free).sort((a, b) => distance(a) - distance(b) || a.y - b.y || a.x - b.x)[0];
    if (spot !== undefined) return spot;
  }
  const all = boundsOf(items.map(rectOf));
  return all === undefined ? centred : { x: grid(all.x), y: grid(all.y + all.height + LAYOUT_GAP) };
}
