import { describe, expect, it } from "vitest";

import type { SceneGroup, SceneItem } from "@clarkcant/contracts";

import { GROUP_HEAD, freePlace, tidyLayout } from "../../src/canvas/auto-layout.ts";
import {
  ZOOM,
  fitCamera,
  intersects,
  nearestInDirection,
  readingOrder,
  rectBetween,
  rectOf,
  revealCamera,
  toScene,
  toViewport,
  zoomAbout,
  type Rect,
} from "../../src/canvas/geometry.ts";
import { FOLDED_SIZE, groupBoxes } from "../../src/canvas/group-boxes.ts";
import { LIVE_LIMIT, chooseLive } from "../../src/canvas/live-budget.ts";
import { readingRuns } from "../../src/canvas/reading-runs.ts";

const area = { width: 1000, height: 800 };
const item = (name: string, x: number, y: number, more: Partial<{ width: number; height: number; groupId: string; pinned: boolean }> = {}): SceneItem => {
  const { width = 200, height = 100, groupId = null, pinned = false } = more;
  return { itemId: name, position: { x, y }, size: { width, height }, groupId, pinned } as unknown as SceneItem;
};
const group = (name: string): SceneGroup => ({ groupId: name, title: name }) as unknown as SceneGroup;
const near = (rect: Rect, other: Rect): void => {
  for (const key of ["x", "y", "width", "height"] as const) expect(rect[key]).toBeCloseTo(other[key], 6);
};

describe("where things are on screen", () => {
  it("goes from the scene to the screen and back to the same place, at any zoom", () => {
    for (const zoom of [0.1, 0.5, 1, 2.7]) {
      const camera = { x: 340, y: -120, zoom };
      const shown = toViewport({ x: 12, y: 34, width: 200, height: 100 }, camera, area);
      expect(toScene(shown, camera, area).x).toBeCloseTo(12, 6);
      expect(toScene(shown, camera, area).y).toBeCloseTo(34, 6);
      expect(shown.width).toBeCloseTo(200 * zoom, 6);
    }
  });

  it("zooms about the point under the fingers, and no further than can be read or found", () => {
    const camera = { x: 50, y: 60, zoom: 1 };
    const at = { x: 730, y: 90 };
    const closer = zoomAbout(camera, 2, at, area);
    expect(toScene(at, closer, area)).toEqual(toScene(at, camera, area));
    expect(zoomAbout(camera, 99, at, area).zoom).toBe(ZOOM.max);
    expect(zoomAbout(camera, 0.0001, at, area).zoom).toBe(ZOOM.min);
  });

  it("fits what it is given without enlarging it, and moves no further than it takes to show an item", () => {
    const wide = { x: -2000, y: 0, width: 4000, height: 300 };
    const fitted = fitCamera(wide, area);
    const shown = toViewport(wide, fitted, area);
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.x + shown.width).toBeLessThanOrEqual(area.width);
    expect(fitCamera({ x: 0, y: 0, width: 10, height: 10 }, area).zoom).toBe(1);

    const camera = { x: 0, y: 0, zoom: 1 };
    expect(revealCamera({ x: -50, y: -50, width: 100, height: 100 }, camera, area)).toBe(camera);
    const moved = revealCamera({ x: 480, y: 0, width: 100, height: 100 }, camera, area);
    expect(moved).toMatchObject({ y: 0, zoom: 1 });
    expect(toViewport({ x: 480, y: 0, width: 100, height: 100 }, moved, area).x + 100).toBe(area.width - 24);
  });

  it("leaves nothing under the controls over the top and the bottom edge", () => {
    const covered = { top: 60, bottom: 50 };
    const tall = { x: 0, y: -700, width: 300, height: 1400 };
    const shown = toViewport(tall, fitCamera(tall, area, { covered, margin: 20 }), area);
    expect(shown.y).toBeCloseTo(80, 6);
    expect(shown.y + shown.height).toBeCloseTo(area.height - 70, 6);

    const under = { x: 0, y: -390, width: 100, height: 100 };
    expect(toViewport(under, revealCamera(under, { x: 0, y: 0, zoom: 1 }, area, 24, covered), area).y).toBe(84);
    const low = { x: 0, y: 290, width: 100, height: 100 };
    expect(toViewport(low, revealCamera(low, { x: 0, y: 0, zoom: 1 }, area, 24, covered), area).y + 100).toBe(area.height - 74);
  });
});

describe("the order things are read in", () => {
  it("goes along rows a hand put down unevenly, then down", () => {
    const items = [item("d", 0, 220), item("b", 260, 12), item("a", 0, 0), item("c", 520, -9)];
    expect(readingOrder(items).map((entry) => entry.itemId)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps a group together where its first item is, and an item of an unknown group on its own", () => {
    const items = [item("a", 0, 0), item("g1", 260, 0, { groupId: "g" }), item("b", 520, 0), item("g2", 0, 300, { groupId: "g" }), item("c", 260, 300, { groupId: "gone" })];
    const runs = readingRuns(items, [group("g")]);
    expect(runs.map((run) => [run.group?.groupId, run.items.map((entry) => entry.itemId)])).toEqual([[undefined, ["a"]], ["g", ["g1", "g2"]], [undefined, ["b", "c"]]]);
  });

  it("steps to what is straight ahead before what is nearer but off to the side, and nowhere when nothing is", () => {
    const from = rectOf(item("from", 0, 0));
    const others = [item("ahead", 600, 0), item("aside", 230, 210), item("below", 0, 300)].map((entry) => ({ id: entry.itemId as string, rect: rectOf(entry) }));
    expect(nearestInDirection(from, "right", others)?.id).toBe("ahead");
    expect(nearestInDirection(from, "down", others)?.id).toBe("below");
    expect(nearestInDirection(from, "left", others)).toBeUndefined();
  });
});

describe("arranging", () => {
  const messy = [
    item("a", 0, 0), item("b", 30, 40, { width: 420, height: 300 }), item("c", 60, 20), item("d", 900, 700, { groupId: "g" }), item("e", 910, 690, { groupId: "g" }),
    item("kept", 200, 60, { pinned: true, width: 320, height: 240 }), item("f", 70, 80),
  ];
  const after = (items: readonly SceneItem[], groups: readonly SceneGroup[] = [group("g")]): SceneItem[] => {
    const moves = new Map(tidyLayout(items, groups).map((move) => [move.itemId, move.position]));
    return items.map((entry) => ({ ...entry, position: moves.get(entry.itemId) ?? entry.position }));
  };

  it("leaves nothing over anything else and moves nothing that is pinned", () => {
    const tidy = after(messy);
    for (const [index, one] of tidy.entries()) for (const other of tidy.slice(index + 1)) expect([one.itemId, other.itemId, intersects(rectOf(one), rectOf(other))]).toEqual([one.itemId, other.itemId, false]);
    expect(tidy.find((entry) => entry.itemId === "kept")?.position).toEqual({ x: 200, y: 60 });
  });

  it("keeps a group's items next to each other and off everybody else", () => {
    const [box] = groupBoxes(after(messy), [group("g")], []);
    expect(box?.members.map((entry) => entry.itemId)).toEqual(["d", "e"]);
    for (const other of after(messy).filter((entry) => entry.groupId === null && !entry.pinned)) expect([other.itemId, intersects(box!.rect, rectOf(other))]).toEqual([other.itemId, false]);
  });

  it("gives the same answer each time and has nothing to do when it was just done", () => {
    expect(tidyLayout(messy, [group("g")])).toEqual(tidyLayout(messy, [group("g")]));
    const loose = messy.filter((entry) => entry.groupId === null && !entry.pinned);
    expect(tidyLayout(after(loose, []), [])).toEqual([]);
    expect(tidyLayout([], [])).toEqual([]);
  });

  it("puts something new in the nearest free place, in the middle of the view when that is free", () => {
    expect(freePlace({ width: 200, height: 100 }, { x: 500, y: 500 }, [])).toEqual({ x: 400, y: 450 });
    const spot = freePlace({ width: 200, height: 100 }, { x: 100, y: 50 }, messy);
    for (const entry of messy) expect(intersects({ ...spot, width: 200, height: 100 }, rectOf(entry))).toBe(false);
  });
});

describe("a folded group", () => {
  it("is one card for its loose items, and leaves a pinned one where it is", () => {
    const items = [item("a", 100, 100, { groupId: "g" }), item("b", 400, 100, { groupId: "g" }), item("kept", 0, 0, { groupId: "g", pinned: true })];
    const [box] = groupBoxes(items, [group("g")], ["g"]);
    expect(box).toMatchObject({ folded: true, rect: { x: 100, y: 100, ...FOLDED_SIZE } });
    const pinnedOnly = groupBoxes([items[2]!], [group("g")], ["g"]);
    expect(pinnedOnly[0]?.folded).toBe(false);
    expect(groupBoxes([], [group("g")], [])).toEqual([]);
  });

  it("is drawn around all of them when it is open", () => {
    const [box] = groupBoxes([item("a", 100, 100, { groupId: "g" }), item("b", 400, 100, { groupId: "g" })], [group("g")], []);
    // More room above than around: that is where its name is.
    near(box!.rect, { x: 80, y: 100 - GROUP_HEAD, width: 540, height: 100 + GROUP_HEAD + 20 });
  });
});

describe("which widgets run", () => {
  const grid = Array.from({ length: 20 }, (_, index) => ({ itemId: `w${String(index).padStart(2, "0")}`, rect: { x: (index % 5) * 190 - 480, y: Math.floor(index / 5) * 190 - 380, width: 180, height: 180 } }));
  const base = { items: grid, camera: { x: 0, y: 0, zoom: 1 }, area, focusItemId: null, selection: [], recent: [], running: new Set<string>() };

  it("is never more than the limit, with what the person is on among them", () => {
    const chosen = chooseLive({ ...base, selection: ["w19"], recent: ["w15"] });
    expect(chosen.size).toBe(LIVE_LIMIT);
    expect([...chosen]).toEqual(expect.arrayContaining(["w19", "w15"]));
  });

  it("starts with what is in the middle when all of them are equally in view", () => {
    const chosen = chooseLive({ ...base, area: { width: 1000, height: 900 }, camera: { x: 0, y: 0, zoom: 1 } });
    expect(["w07", "w11", "w12", "w13"].every((itemId) => chosen.has(itemId))).toBe(true);
    expect(["w00", "w04", "w15", "w19"].some((itemId) => chosen.has(itemId))).toBe(false);
  });

  it("starts none in an overview, and does not stop one that runs until it is out of reach", () => {
    expect(chooseLive({ ...base, camera: { x: 0, y: 0, zoom: 0.45 } }).size).toBe(0);
    const running = new Set(["w07"]);
    expect([...chooseLive({ ...base, running, camera: { x: 0, y: 0, zoom: 0.45 } })]).toEqual(["w07"]);
    expect(chooseLive({ ...base, running, camera: { x: 9000, y: 0, zoom: 1 } }).size).toBe(0);
    expect(chooseLive({ ...base, running }).has("w07")).toBe(true);
  });

  it("does not stop the one the keyboard is in, wherever the camera goes, and starts none for that reason", () => {
    const running = new Set(["w07", "w08"]);
    for (const camera of [{ x: 0, y: 0, zoom: 0.1 }, { x: 9000, y: 0, zoom: 1 }]) expect([...chooseLive({ ...base, running, held: "w07", camera })]).toEqual(["w07"]);
    expect(chooseLive({ ...base, held: "w07", camera: { x: 0, y: 0, zoom: 0.1 } }).size).toBe(0);
  });

  it("starts nothing behind an item shown on its own, and always runs that one", () => {
    const far = chooseLive({ ...base, camera: { x: 9000, y: 9000, zoom: 0.1 }, focusItemId: "w03" });
    expect([...far]).toEqual(["w03"]);
    expect([...chooseLive({ ...base, focusItemId: "w03", running: new Set(["w07"]) })].sort()).toEqual(["w03", "w07"]);
  });
});

it("a rectangle can be drawn from any corner", () => {
  expect(rectBetween({ x: 10, y: 20 }, { x: -5, y: 40 })).toEqual({ x: -5, y: 20, width: 15, height: 20 });
});
