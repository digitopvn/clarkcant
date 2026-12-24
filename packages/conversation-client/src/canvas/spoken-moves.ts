import type { CanvasSide, ScenePoint } from "@clarkcant/contracts";

import { LAYOUT_GAP } from "./auto-layout.ts";
import { boundsOf, inflate, intersects, type Rect } from "./geometry.ts";

export interface SpokenPlace {
  to?: CanvasSide | undefined;
  /** Past everything else, and not only one place further. */
  far?: boolean | undefined;
  beside?: Rect | undefined;
}

/**
 * How far things move when somebody says where they should go. They move together, and never end up over what stays.
 *
 * "Sang trái" is one place further, as wide as they are. A place that is taken is passed: the next free one the same way
 * is where a person looking there finds them.
 */
export function movedBy(moving: readonly Rect[], staying: readonly Rect[], { to, far, beside }: SpokenPlace): ScenePoint {
  const block = boundsOf(moving);
  if (block === undefined) return { x: 0, y: 0 };
  const side = to ?? "right";
  const [across, sign] = [side === "left" || side === "right", side === "left" || side === "up" ? -1 : 1];
  /** Right beside `rect`, on that side of it. */
  const next = (rect: Rect): number => {
    const [start, length, own] = across ? [rect.x, rect.width, block.width] : [rect.y, rect.height, block.height];
    return sign < 0 ? start - LAYOUT_GAP - own : start + length + LAYOUT_GAP;
  };
  const further = (one: number, other: number): number => (sign < 0 ? Math.min(one, other) : Math.max(one, other));
  const from = across ? block.x : block.y;
  const all = boundsOf(staying);
  let along = beside !== undefined ? next(beside) : far === true && all !== undefined ? further(from, next(all)) : next(block);
  // Beside a thing means level with it. Anything else stays on the line it is on.
  const level = beside === undefined ? (across ? block.y : block.x) : across ? beside.y : beside.x;
  const at = (): Rect => ({ ...block, ...(across ? { x: along, y: level } : { x: level, y: along }) });
  // Past one thing at a time, always the same way, so this ends.
  for (let left = staying.length; left > 0; left -= 1) {
    const inTheWay = staying.find((rect) => intersects(inflate(rect, LAYOUT_GAP / 2), at()));
    if (inTheWay === undefined) break;
    along = further(along, next(inTheWay));
  }
  const { x, y } = at();
  return { x: Math.round(x - block.x), y: Math.round(y - block.y) };
}
