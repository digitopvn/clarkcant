import { afterEach, describe, expect, it, vi } from "vitest";

import type { SceneItem, SceneItemContents } from "@clarkcant/contracts";

import { KEPT_COPY_KEY, keepCopy, letGoOfKept, readKeptCopy, thingsKept } from "../src/workspace/offline-cache.ts";

/** What a browser keeps for when the node cannot be reached, and what is left once it is shut out. */

const AT = "2026-12-23T10:00:00.000Z";

function storage(kept: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(kept));
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
  };
}
const keysOf = (from: Storage): string[] => Array.from({ length: from.length }, (_, index) => from.key(index) ?? "").toSorted();

describe("the copy", () => {
  it("holds only the words it names, whatever else the thing it was made from carries", () => {
    const here = storage();
    const task = { title: "Sửa trang chủ", state: "done", at: AT, output: "in ra màn hình", command: "deploy --key abc" };
    keepCopy(here, { savedAt: AT, waiting: 1, tasks: [task], things: [{ title: "Thực đơn", look: "note", note: "phở" }] });
    expect(readKeptCopy(here, new Date(AT))).toEqual({
      v: 2, savedAt: AT, waiting: 1, tasks: [{ title: "Sửa trang chủ", state: "done", at: AT }], things: [{ title: "Thực đơn", look: "note", note: "phở" }],
    });
    expect(here.getItem(KEPT_COPY_KEY)).not.toMatch(/deploy|in ra/u);
  });

  it("calls a thing by a name it was given, or by what kind of thing it is, and never by what it says", () => {
    const item = (itemId: string, kind: string, over: object = {}) => ({ itemId, target: { kind }, title: null, note: null, ...over }) as unknown as SceneItem;
    const says = (over: object) => ({ look: "app", name: null, summary: "Lương tháng 12 của An là 35 triệu", ...over }) as unknown as SceneItemContents;
    const contents = new Map([
      ["unnamed", says({})], ["named", says({ name: "Bảng lương" })], ["renamed", says({ name: "Bảng lương" })], ["alone", says({ look: "note", summary: "phở" })],
    ]);
    const things = thingsKept(
      [item("unnamed", "widget"), item("named", "widget"), item("renamed", "widget", { title: "Lương" }), item("alone", "note", { note: "phở bò" }), item("unread", "artifact")],
      contents, (key) => key,
    );
    expect(things).toEqual([
      { title: "canvas.look.app", look: "app" }, { title: "Bảng lương", look: "app" }, { title: "Lương", look: "app" },
      { title: "phở bò", look: "note", note: "phở bò" }, { title: "canvas.look.file", look: "file" },
    ]);
  });

  it("is not read once it is too old to go by, and is gone then", () => {
    const here = storage();
    keepCopy(here, { savedAt: AT, waiting: 0, tasks: [], things: [] });
    expect(readKeptCopy(here, new Date("2026-12-26T09:59:00.000Z"))).toBeDefined();
    expect(readKeptCopy(here, new Date("2026-12-26T10:00:00.000Z"))).toBeUndefined();
    expect(here.length).toBe(0);
  });

  it("is let go when it was kept while a thing could be named by what it says", () => {
    const things = [{ title: "Lương tháng 12 của An là 35 triệu", look: "app" }];
    const here = storage({ [KEPT_COPY_KEY]: JSON.stringify({ v: 1, savedAt: AT, waiting: 0, tasks: [], things }) });
    expect(readKeptCopy(here, new Date(AT))).toBeUndefined();
    expect(here.length).toBe(0);
  });

  it.each(["not json", "[]", '{"v":3,"savedAt":"2026-12-23T10:00:00.000Z"}', '{"v":2}', '{"v":2,"savedAt":"soon"}'])("is not brought down by %s", (value) => {
    expect(readKeptCopy(storage({ [KEPT_COPY_KEY]: value }), new Date(AT))).toBeUndefined();
  });
});

describe("a browser that is no longer let in", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const page = () => {
    vi.useFakeTimers();
    const localStorage = storage({ "cc.theme": "dark", cc_onboarded: "1", "clarkcant.canvas.drafts": "[]", [KEPT_COPY_KEY]: "{}", "cc.saved.later": "x", "another.app": "y" });
    const sessionStorage = storage({ cc_draft: "{}", cc_conversation: "conv_1", "clarkcant.canvas.notes": "{}" });
    vi.stubGlobal("window", { localStorage, sessionStorage });
    return { localStorage, sessionStorage };
  };

  it.each(["revoked", "signed-out"] as const)("keeps how the app looks and nothing of the work when it was %s, also what is written down as the workspace leaves", (ended) => {
    const { localStorage, sessionStorage } = page();
    letGoOfKept(ended);
    expect(keysOf(localStorage)).toEqual(["another.app", "cc.theme", "cc_onboarded"]);
    expect(keysOf(sessionStorage)).toEqual([]);
    sessionStorage.setItem("clarkcant.canvas.notes", "viết dở");
    vi.runAllTimers();
    expect(keysOf(sessionStorage)).toEqual([]);
  });

  it("keeps words half written when the session only ran out, but not the copy", () => {
    const { localStorage, sessionStorage } = page();
    letGoOfKept("expired");
    vi.runAllTimers();
    expect(keysOf(localStorage)).toContain("clarkcant.canvas.drafts");
    expect(keysOf(localStorage)).not.toContain(KEPT_COPY_KEY);
    expect(keysOf(sessionStorage)).toContain("cc_draft");
  });
});
