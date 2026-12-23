import type { SceneGroup, SceneItem } from "@clarkcant/contracts";

import { GROUP_PADDING, GROUP_HEAD } from "./auto-layout.ts";
import { boundsOf, inflate, rectOf, type Rect } from "./geometry.ts";

/** A folded group's card, in the canvas's own units. */
export const FOLDED_SIZE = { width: 260, height: 104 } as const;

export interface GroupBox {
  group: SceneGroup;
  rect: Rect;
  folded: boolean;
  /** Everything in it, pinned or not. */
  members: readonly SceneItem[];
}

/**
 * Where each group is drawn: around its members, or as one card where they were.
 *
 * A folded group leaves its pinned members alone. They are what the person said should stay, so they go on being drawn
 * where they are and the card stands for the rest. A group whose every member is pinned has nothing to fold.
 */
export function groupBoxes(items: readonly SceneItem[], groups: readonly SceneGroup[], collapsed: readonly string[]): GroupBox[] {
  return groups.flatMap((group) => {
    const members = items.filter((item) => item.groupId === group.groupId);
    const loose = members.filter((item) => !item.pinned);
    const folded = loose.length > 0 && collapsed.includes(group.groupId);
    const bounds = boundsOf((folded ? loose : members).map(rectOf));
    if (bounds === undefined) return [];
    const open = { ...inflate(bounds, GROUP_PADDING), y: bounds.y - GROUP_HEAD, height: GROUP_HEAD + bounds.height + GROUP_PADDING };
    return [{ group, members, folded, rect: folded ? { x: bounds.x, y: bounds.y, ...FOLDED_SIZE } : open }];
  });
}
