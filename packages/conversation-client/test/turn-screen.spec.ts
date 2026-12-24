import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TurnSnapshot } from "@clarkcant/contracts";

import type { SemanticBounds } from "../src/canvas/semantic-bounds.ts";
import { newCaptures } from "../src/workspace/new-captures.ts";
import { createTurnMarks } from "../src/workspace/turn-marks.tsx";
import type { Press } from "../src/workspace/turn-presses.ts";
import { createTurnScreen, type TurnScreenDeps } from "../src/workspace/turn-screen.ts";
import { createScreenMemory, snapshotOf } from "../src/workspace/turn-snapshot.ts";

const thing = (ref: string, x = 0, over: Partial<SemanticBounds> = {}): SemanticBounds => ({
  ref, kind: ref.includes("/") ? "row" : ref.slice(0, ref.indexOf(":")), id: ref, itemId: ref.startsWith("item:") ? ref.slice(5) : null, revision: 1, label: ref, space: "viewport", rect: { x, y: 0.4, width: 100.6, height: 50 }, clipped: false, ...over,
});
const screen = (things: SemanticBounds[], over: Partial<Parameters<typeof snapshotOf>[0]> = {}): TurnSnapshot => {
  const snapshot = snapshotOf({ clientId: "client_here", surface: "canvas", sceneId: "scene_1", sceneRevision: 4, things, selection: [], focus: null, recent: [], pinned: [], ...over });
  if (snapshot === null) throw new Error("not a snapshot");
  return snapshot;
};
const refs = (snapshot: TurnSnapshot | null): string[] | undefined => snapshot?.things.map(({ ref }) => ref);

describe("the screen as it is sent", () => {
  it("names the page, the canvas and its revision, what is chosen and open, and where everything is", () => {
    const snapshot = screen([thing("item:sitem_a", 10.2), thing("widget:winst_1/row:7", 40)], { selection: ["item:sitem_a"], focus: "item:sitem_a", recent: ["item:sitem_b"], pinned: ["attachment:att_1"] });
    expect(snapshot).toMatchObject({ clientId: "client_here", surface: "canvas", sceneId: "scene_1", sceneRevision: 4, selection: ["item:sitem_a"], focus: "item:sitem_a", recent: ["item:sitem_b"], pinned: ["attachment:att_1"] });
    expect(snapshot.things[0]).toEqual({ ref: "item:sitem_a", kind: "item", label: "item:sitem_a", itemId: "sitem_a", revision: 1, rect: { x: 10, y: 0, width: 101, height: 50 } });
  });

  it("keeps every item of a crowded page and leaves out rows, in the page's own order", () => {
    const rows = Array.from({ length: 300 }, (_, index) => thing(`widget:winst_1/row:${String(index)}`));
    const items = Array.from({ length: 40 }, (_, index) => thing(`item:sitem_${String(index)}`));
    const kept = refs(screen([...rows, ...items]));
    expect(kept).toHaveLength(200);
    expect(kept?.slice(-40)).toEqual(items.map(({ ref }) => ref));
    expect(kept?.[0]).toBe("widget:winst_1/row:0");
  });
});

describe("what was on the screen a moment ago", () => {
  const [before, after] = [screen([thing("item:sitem_a")]), screen([thing("item:sitem_b")])];

  it("is what stood there then, whatever has changed since", () => {
    const memory = createScreenMemory();
    memory.add(before, 0);
    memory.add(before, 250);
    memory.add(after, 500);
    memory.add(after, 750);
    expect([refs(memory.at(200)), memory.at(200)?.settled]).toEqual([["item:sitem_a"], true]);
    expect([refs(memory.at(600)), memory.at(600)?.settled]).toEqual([["item:sitem_b"], true]);
    // Somewhere between these two looks it changed, and nobody saw when.
    expect([refs(memory.at(400)), memory.at(400)?.settled]).toEqual([["item:sitem_a"], false]);
  });

  it("knows to the moment when the canvas said that it changed", () => {
    const memory = createScreenMemory();
    memory.add(before, 0);
    memory.add(after, 460, 400);
    expect([refs(memory.at(390)), memory.at(390)?.settled]).toEqual([["item:sitem_a"], true]);
    expect([refs(memory.at(410)), memory.at(410)?.settled]).toEqual([["item:sitem_b"], true]);
  });

  it("is only a guess when nobody knows the moment, unless nothing had changed for a while", () => {
    const memory = createScreenMemory();
    expect(memory.at(null)).toBeNull();
    memory.add(before, 0);
    memory.add(before, 2_000);
    expect(memory.at(null)?.settled).toBe(false);
    memory.add(before, 3_000);
    expect(memory.at(null)?.settled).toBe(true);
    expect(memory.at(-10)?.settled).toBe(false);
  });

  it("is forgotten after twenty seconds, and at once when it is cleared", () => {
    const memory = createScreenMemory();
    memory.add(before, 0);
    memory.add(after, 250);
    memory.add(after, 25_000);
    memory.add(before, 25_250);
    expect(memory.at(100)).toMatchObject({ settled: false });
    expect(refs(memory.at(100))).toEqual(["item:sitem_b"]);
    memory.clear();
    expect(memory.at(100)).toBeNull();
  });
});

describe("one account of the screen for speech and typing", () => {
  let now = 0;
  let shown: TurnSnapshot;
  let changed: (() => void) | undefined;
  let hear: ((press: Press) => void) | undefined;
  const deps = (): TurnScreenDeps => ({
    clientId: "client_here",
    read: () => shown,
    onChange: (heard) => {
      changed = heard;
      return () => void (changed = undefined);
    },
    watchPresses: (heard) => {
      hear = heard;
      return () => void (hear = undefined);
    },
    captures: async () => ({ attachmentIds: [], refused: "off" }),
    show: () => undefined,
    now: () => now,
  });
  const pass = (ms: number): void => {
    for (let left = ms; left > 0; left -= 10) {
      now += 10;
      vi.advanceTimersByTime(10);
    }
  };
  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
    shown = screen([thing("item:sitem_a")]);
  });
  afterEach(() => void vi.useRealTimers());

  it("looks while the microphone is on, notices a change as it happens, and keeps nothing afterwards", () => {
    const page = createTurnScreen(deps());
    expect(page.at(null)).toBeNull();
    const heard: string[] = [];
    const stop = page.remember((press) => void heard.push(press.ref));
    hear?.({ ref: "item:sitem_a", label: "A", at: 5 });
    pass(600);
    shown = screen([thing("item:sitem_b")]);
    changed?.();
    pass(60);
    expect(refs(page.at(590))).toEqual(["item:sitem_a"]);
    expect(refs(page.at(610))).toEqual(["item:sitem_b"]);
    expect(heard).toEqual(["item:sitem_a"]);
    stop();
    expect(page.at(610)).toBeNull();
    expect([changed, hear]).toEqual([undefined, undefined]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes with a typed message only when its words point at something", () => {
    const page = createTurnScreen(deps());
    expect(page.forMessage("xóa cái bên trái")).toEqual({ snapshot: shown, captures: undefined });
    expect(page.forMessage("open the one before")).toBeDefined();
    expect(page.forMessage("so sánh hai ảnh vừa chụp")).toMatchObject({ captures: 2 });
    expect(page.forMessage("so sánh hai ảnh trang giá vừa chụp")).toMatchObject({ captures: 2, about: "trang giá" });
    // Taking something back is about what was done on this screen, so the node has to know which screen it is.
    expect(page.forMessage("à nhầm")).toEqual({ snapshot: shown, captures: undefined });
    expect(page.forMessage("hôm nay thời tiết thế nào?")).toBeUndefined();
  });

  it("is where the view comes to rest, not what goes by on the way there", () => {
    const resting = screen([thing("item:sitem_left", 10), thing("item:sitem_right", 400)]);
    const page = createTurnScreen({ ...deps(), settle: () => void (shown = resting) });
    expect(page.forMessage("xóa cái bên trái")?.snapshot).toBe(resting);
  });

  it("goes with what is asked of the canvas in front, though nothing is pointed at, and not from the conversation", () => {
    const page = createTurnScreen(deps());
    const asked = ["phóng to", "scroll right", "mở bảng lương", "take me to the map", "xóa bảng lương", "chọn tất cả ảnh"];
    for (const text of asked) expect(page.forMessage(text), text).toEqual({ snapshot: shown, captures: undefined });
    shown = { ...shown, surface: "chat" };
    for (const text of asked) expect(page.forMessage(text), `${text}, in the conversation`).toBeUndefined();
    // A take-back says which screen it is said at, wherever on it the person is.
    for (const text of ["à nhầm", "hoàn tác"]) expect(page.forMessage(text), text).toEqual({ snapshot: shown, captures: undefined });
  });
});

describe("pictures that were just taken", () => {
  const picture = (name: string) => ({ handle: `h_${name}`, label: name }) as never;
  const desktop = (answer: object) => {
    const calls: unknown[] = [];
    const released: string[] = [];
    return {
      calls,
      released,
      recentScreenshots: async (...asked: unknown[]) => {
        calls.push(asked);
        return answer as never;
      },
      attach: async (handle: string) => ({ ok: true as const, file: new File(["x"], handle) }),
      release: async (handle: string) => {
        released.push(handle);
        return { ok: true as const };
      },
    };
  };
  const store = async (file: File): Promise<string> => `att_${file.name}`;

  it("are the newest so many of the last day, or all of the last quarter of an hour, in that order", async () => {
    const both = desktop({ ok: true, collection: { items: [picture("one"), picture("two")], skipped: [], incomplete: false } });
    expect(await newCaptures(both, 2, store)).toEqual({ attachmentIds: ["att_h_one", "att_h_two"], refused: null });
    await newCaptures(both, null, store);
    expect(both.calls).toEqual([[2, 86_400_000], [8, 900_000]]);
    expect(both.released).toEqual(["h_one", "h_two", "h_one", "h_two"]);
  });

  it("are the ones that were named when their names or windows say so, and the others are not even stored", async () => {
    const shot = (name: string, windowTitle?: string) => ({ handle: `h_${name}`, label: name, source: { via: "screenshot-folder", ...(windowTitle && { windowTitle }) } }) as never;
    const named = desktop({ ok: true, collection: { items: [shot("Inbox.png"), shot("trang-gia.png"), shot("Shot 7.png", "Trang giá - Acme")], skipped: [], incomplete: false } });
    const stored = vi.fn(store);
    expect(await newCaptures(named, null, stored, "trang giá")).toEqual({ attachmentIds: ["att_h_trang-gia.png", "att_h_Shot 7.png"], refused: null });
    expect(stored).toHaveBeenCalledTimes(2);
    expect(named.calls).toEqual([[12, 900_000]]);
    expect(named.released).toHaveLength(3);
  });

  it("are asked about, likeliest first, when no name settles which were meant, however new they are", async () => {
    const shot = (name: string) => ({ handle: `h_${name}`, label: name, source: { via: "screenshot-folder" } }) as never;
    const unnamed = desktop({ ok: true, collection: { items: [shot("Screenshot 2.png"), shot("Screenshot 1.png"), shot("trang-gia.png")], skipped: [], incomplete: false } });
    expect(await newCaptures(unnamed, null, store, "trang giá")).toEqual({ attachmentIds: ["att_h_trang-gia.png", "att_h_Screenshot 2.png", "att_h_Screenshot 1.png"], refused: "unsure" });
    const many = desktop({ ok: true, collection: { items: Array.from({ length: 12 }, (_, index) => shot(`trang-gia-${String(index)}.png`)), skipped: [], incomplete: false } });
    const asked = await newCaptures(many, null, store, "trang giá");
    expect([asked.refused, asked.attachmentIds.length], "there may be more, and a message carries eight").toEqual(["unsure", 8]);
  });

  it("are none at all when the folder is not allowed, holds nothing new, or cannot be read whole", async () => {
    const stored = vi.fn(store);
    const refusal = async (answer: object) => (await newCaptures(desktop(answer), 2, stored)).refused;
    expect(await refusal({ ok: false, refused: "NO_FOLDER" })).toBe("off");
    expect(await refusal({ ok: false, refused: "GRANT_MISSING", grant: "read" })).toBe("off");
    expect(await refusal({ ok: false, refused: "NOTHING_SELECTED" })).toBe("none");
    expect(await refusal({ ok: false, refused: "NO_ANSWER" })).toBe("failed");
    expect(await refusal({ ok: true, collection: { items: [picture("one")], skipped: [], incomplete: true } })).toBe("failed");
    expect(stored).not.toHaveBeenCalled();
    expect((await newCaptures(undefined, 1, stored)).refused).toBe("unsupported");
    const second = desktop({ ok: true, collection: { items: [picture("one"), picture("two")], skipped: [], incomplete: false } });
    expect(await newCaptures(second, 2, async (file) => (file.name === "h_two" ? Promise.reject(new Error("gone")) : "att_1"))).toEqual({ attachmentIds: [], refused: "failed" });
  });
});

describe("the marks of what was meant", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("go by themselves, and stay while Clark waits for an answer", () => {
    const store = createTurnMarks();
    const targets = [{ ref: "item:sitem_a", label: "A", why: "place" as const }];
    store.show({ state: "found", targets });
    vi.advanceTimersByTime(7_000);
    expect(store.get()).toBeUndefined();
    store.show({ state: "asking", targets });
    vi.advanceTimersByTime(60_000);
    expect(store.get()?.state).toBe("asking");
    store.show({ state: "none", targets: [] });
    expect(store.get()).toBeUndefined();
  });
});
