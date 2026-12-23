import type { SceneSize } from "@clarkcant/contracts";

import { inflate, intersects, overlapArea, toViewport, type Camera, type Rect } from "./geometry.ts";

/** At most this many widgets run on the canvas at once; the rest are drawn as cards that say what they are. */
export const LIVE_LIMIT = 8;
/** Below this zoom the canvas is an overview: names are read, widgets are not used. One already running stays until `leave`. */
export const LIVE_ZOOM = { enter: 0.5, leave: 0.42 } as const;
/** A widget this close to the edge of the screen starts, so it is there when it is scrolled to. */
const NEAR = 120;

export interface LiveCandidate {
  itemId: string;
  rect: Rect;
}

/**
 * Which items run their widget now.
 *
 * What the person is on comes first (the focused item, then the selected, then the one used last), and after that what
 * takes most of the screen, nearest its middle. One that is running keeps running while it is in view and there is room, so moving the
 * camera a little does not stop and start widgets. In an overview nothing new starts, and the one with the keyboard in it
 * runs on wherever the camera goes.
 */
export function chooseLive(input: {
  items: readonly LiveCandidate[];
  camera: Camera;
  area: SceneSize;
  focusItemId: string | null;
  selection: readonly string[];
  /** Used most recently first. */
  recent: readonly string[];
  running: ReadonlySet<string>;
  /** The keyboard is in this item's widget: something may be half written there, which stopping it would lose. */
  held?: string | undefined;
  limit?: number;
}): Set<string> {
  const { camera, area, focusItemId, running, limit = LIVE_LIMIT } = input;
  const screen: Rect = { x: 0, y: 0, ...area };
  const selected = new Set(input.selection);
  const recency = new Map(input.recent.map((itemId, index) => [itemId, index]));
  const ranked = input.items.flatMap((item) => {
    if (item.itemId === focusItemId) return [{ itemId: item.itemId, rank: 0, area: 0, away: 0 }];
    const wasRunning = running.has(item.itemId);
    if (wasRunning && item.itemId === input.held) return [{ itemId: item.itemId, rank: 0, area: 0, away: 0 }];
    // Focus is one item on the whole screen: the others keep what they have, and nothing new starts behind it.
    if (focusItemId !== null && !wasRunning) return [];
    if (camera.zoom < (wasRunning ? LIVE_ZOOM.leave : LIVE_ZOOM.enter)) return [];
    const shown = toViewport(item.rect, camera, area);
    if (!intersects(shown, inflate(screen, NEAR))) return [];
    const used = recency.get(item.itemId);
    const rank = selected.has(item.itemId) ? 1 : used !== undefined && used < 3 ? 2 : wasRunning ? 3 : 4;
    const away = Math.hypot(shown.x + shown.width / 2 - area.width / 2, shown.y + shown.height / 2 - area.height / 2);
    return [{ itemId: item.itemId, rank, area: Math.round(overlapArea(shown, screen)), away: Math.round(away) }];
  });
  ranked.sort((a, b) => a.rank - b.rank || b.area - a.area || a.away - b.away || a.itemId.localeCompare(b.itemId));
  return new Set(ranked.slice(0, limit).map((entry) => entry.itemId));
}
