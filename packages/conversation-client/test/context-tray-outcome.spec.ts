import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DesktopContextRef } from "@clarkcant/contracts";

import type { AttachmentChip } from "../src/attachments.ts";

/**
 * What the tray says when commands overlap.
 *
 * Attaching reads a file from the desktop and uploads it, which takes a while, and the person goes on meanwhile. The hook
 * runs against a small stand-in for React's hooks, and the test decides when the desktop answers.
 */

const hooks = { slots: [] as { current: unknown }[], next: 0 };
const slot = (initial: unknown) => (hooks.slots[hooks.next++] ??= { current: typeof initial === "function" ? (initial as () => unknown)() : initial });

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const held = slot(initial);
    return [held.current, (next: unknown) => (held.current = typeof next === "function" ? (next as (was: unknown) => unknown)(held.current) : next)];
  },
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useEffect: () => undefined,
  useLayoutEffect: (run: () => void) => run(),
  useRef: slot,
}));

const item = (name: string): DesktopContextRef =>
  ({
    version: 1, clientId: "desktop", handle: `dc_${name.charCodeAt(0).toString(16).padStart(32, "0")}`, kind: "file", label: name, source: { app: "Files" },
    observedAt: new Date().toISOString(), ttlMs: 300_000, mimeType: "text/plain", sizeBytes: 1,
  }) as unknown as DesktopContextRef;

const desktop = {
  held: [] as DesktopContextRef[],
  /** The files being read, each waiting for the test to answer. */
  reading: new Map<string, (answer: unknown) => void>(),
};
const client = {
  items: async () => ({ ok: true, collection: { items: desktop.held } }),
  attach: (handle: string) => new Promise((answer) => desktop.reading.set(handle, answer)),
  release: async (handle: string) => ((desktop.held = desktop.held.filter((one) => one.handle !== handle)), { ok: true }),
};
vi.mock("../src/use-desktop-context.ts", () => ({ useDesktopContext: () => ({ client, status: undefined, accept: () => undefined }) }));

const { useContextTray } = await import("../src/orb-tray/use-context-tray.ts");

const [slow, other] = [item("bao-cao.txt"), item("ghi-chu.txt")];
const takenOff: string[] = [];
const render = (conversationId = "conv_here", chips: readonly AttachmentChip[] = []) => {
  hooks.next = 0;
  return useContextTray({
    chips,
    dispatchChips: () => undefined,
    addFiles: async (files) => files.map(() => ({ state: "added" as const })) as never,
    uploadHeld: async () => [],
    removeChip: (id) => void takenOff.push(id),
    conversationId,
    locale: "en",
    t: (key) => key,
  });
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a command from before what the tray remembers", () => {
  it("is refused with a sentence, and nothing is taken for what it meant", async () => {
    Object.assign(hooks, { slots: [], next: 0 });
    desktop.held = [slow, other];
    await render().ask(async () => ({ ok: true }), () => undefined);
    render();
    const long = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(long + 1);
    await render().press({ kind: "tray.remove", key: slow.handle });
    render();
    clock.mockReturnValue(long + 60_000);
    desktop.held = [slow, other];
    await render().ask(async () => ({ ok: true }), () => undefined);
    render();
    await expect(render().run({ kind: "tray.remove", trayPosition: 1 }, long)).rejects.toThrow("tray.refused.changed");
    expect(desktop.held).toEqual([slow, other]);

    const failed = Array.from({ length: 9 }, (_, index) => ({ id: `chip_${String(index)}`, filename: "a.bin", mime: "", sizeBytes: 1, state: "failed" }) as unknown as AttachmentChip);
    await expect(render("conv_here", failed).run({ kind: "tray.clear" }, long)).rejects.toThrow("tray.refused.changed");
    expect(takenOff, "what it says did not happen has not happened").toEqual([]);
    clock.mockRestore();
  });
});

describe("what the tray says while an earlier file is still on its way", () => {
  beforeEach(async () => {
    Object.assign(hooks, { slots: [], next: 0 });
    desktop.held = [slow, other];
    desktop.reading.clear();
    // The tray asks the desktop what it holds, as it does when it opens.
    await render().ask(async () => ({ ok: true }), () => undefined);
  });

  const attachThenRemove = async () => {
    const attached = render().press({ kind: "tray.attach", key: slow.handle });
    await settled();
    expect(await render().press({ kind: "tray.remove", key: other.handle })).toBe(true);
    expect(render().outcome).toEqual({ kind: "done", say: "tray.done.removed" });
    return attached;
  };

  it("keeps the word about what was just removed when the earlier file arrives", async () => {
    const attached = attachThenRemove();
    await settled();
    desktop.reading.get(slow.handle)?.({ ok: true, file: new File(["x"], "bao-cao.txt") });
    await expect(attached).resolves.toBe(true);
    expect(render().outcome).toEqual({ kind: "done", say: "tray.done.removed" });
  });

  it("still says that the earlier file could not be attached, which nothing else would", async () => {
    const attached = attachThenRemove();
    await settled();
    desktop.reading.get(slow.handle)?.({ ok: false, refused: "SOURCE_CHANGED" });
    await expect(attached).resolves.toBe(false);
    expect(render().outcome).toMatchObject({ kind: "refused", refusal: { refused: "SOURCE_CHANGED" } });
  });

  it("still says that nothing was attached because the person went to another conversation meanwhile", async () => {
    const attached = attachThenRemove();
    await settled();
    render("conv_there");
    desktop.reading.get(slow.handle)?.({ ok: true, file: new File(["x"], "bao-cao.txt") });
    await expect(attached).resolves.toBe(false);
    expect(render("conv_there").outcome).toEqual({ kind: "done", say: "tray.refused.movedOn" });
    expect(desktop.held).toEqual([slow]);
  });

  it("does not say that a file still waits when it was taken out before the person went to another conversation", async () => {
    const attached = render().press({ kind: "tray.attach", key: slow.handle });
    await settled();
    await render().press({ kind: "tray.remove", key: slow.handle });
    render("conv_there");
    desktop.reading.get(slow.handle)?.({ ok: true, file: new File(["x"], "bao-cao.txt") });
    await expect(attached).resolves.toBe(false);
    expect(desktop.held).toEqual([other]);
    expect(render("conv_there").outcome).toEqual({ kind: "done", say: "tray.done.removed" });
  });

  it("does not answer for a file that was taken out while it was being read", async () => {
    const attached = render().press({ kind: "tray.attach", key: slow.handle });
    await settled();
    await render().press({ kind: "tray.remove", key: slow.handle });
    desktop.reading.get(slow.handle)?.({ ok: true, file: new File(["x"], "bao-cao.txt") });
    await expect(attached).resolves.toBe(false);
    expect(render().outcome).toEqual({ kind: "done", say: "tray.done.removed" });
  });
});

describe("several things taken out at once", () => {
  const files = ["a.txt", "b.txt", "c.txt", "d.txt"].map(item);
  const left = () => desktop.held.map(({ label }) => label);
  beforeEach(async () => {
    Object.assign(hooks, { slots: [], next: 0 });
    desktop.held = files;
    await render().ask(async () => ({ ok: true }), () => undefined);
    render();
  });

  it("takes the ones named and leaves the rest, whatever moved up meanwhile", async () => {
    await expect(render().run({ kind: "tray.remove", trayPositions: [2, 3], trayThing: "item" })).resolves.toBe("tray.done.cleared");
    expect(left()).toEqual(["a.txt", "d.txt"]);
  });

  it("takes out everything but what stays", async () => {
    await render().run({ kind: "tray.remove", trayPositions: [1], trayExcept: "item", trayThing: "item" });
    expect(left()).toEqual(["a.txt"]);
    render();
    await expect(render().run({ kind: "tray.remove", trayPositions: [1], trayExcept: "item", trayThing: "item" })).rejects.toThrow("tray.refused.nothingElse");
    expect(left()).toEqual(["a.txt"]);
  });

  it("takes nothing out for a number that is not there", async () => {
    await expect(render().run({ kind: "tray.remove", trayPositions: [2, 9], trayThing: "item" })).rejects.toThrow("tray.refused.nothingThere");
    await expect(render().run({ kind: "tray.remove", trayPositions: [9], trayExcept: "item", trayThing: "item" })).rejects.toThrow("tray.refused.nothingThere");
    expect(left()).toHaveLength(4);
  });

  it("leaves everything but the pictures when only the other pictures go", async () => {
    await expect(render().run({ kind: "tray.remove", trayPositions: [1], trayExcept: "picture", trayThing: "item" })).rejects.toThrow("tray.refused.nothingElse");
    expect(left()).toHaveLength(4);
  });
});
