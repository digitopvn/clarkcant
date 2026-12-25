import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ATTACHMENT_LIMITS, type WebsiteEditOutcome, type WebsiteShotEdit } from "@clarkcant/contracts";
import { GatewayClient } from "../src/api.ts";
import { attachmentReducer, type AttachmentChip } from "../src/attachments.ts";
import { renderBlock } from "../src/blocks.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { useAttachmentComposer } from "../src/use-attachment-composer.ts";
import { useBlockActions } from "../src/use-block-actions.ts";
import { WebsitePreview, websiteAttachmentState, websiteReviewState, type WebsitePreviewActions } from "../src/website-preview.tsx";
import { websitePreviewSchema } from "../src/website-preview-bytes.ts";
import {
  attachWebsiteShots, editWebsiteShots, includeWebsiteShot, websiteEditSaid, websiteShotReceipt, type ShotHistory, type WebsiteShot,
} from "../src/website-preview-shots.ts";
import { createWebsiteReviews } from "../src/website-reviews.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const image = () => new Response(png, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
const binding = websitePreviewSchema.parse({
  version: 1, conversationId: "conv_one", digest: `sha256:${createHash("sha256").update(png).digest("hex")}`,
  width: 1, height: 1, expiresAt: new Date(Date.now() + 600_000).toISOString(),
});
const summary = {
  type: "task-summary-card", owner: "host", taskId: "task_home", cardId: "run_home",
  goal: "Homepage", summary: "Captured the public homepage.", changes: [], outcome: "succeeded", evidence: "verified",
  durationMs: 1000, updatedAt: new Date().toISOString(), websitePreview: binding,
};

const guidePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const guide = websitePreviewSchema.parse({ ...binding, digest: `sha256:${createHash("sha256").update(guidePng).digest("hex")}` });
const overviewShot: WebsiteShot = { slot: "overview", preview: binding };
const guideShot: WebsiteShot = { slot: "section", preview: guide };
const pair = { ...summary, websitePreview: undefined, websiteShots: [overviewShot, guideShot] };
const dashboardPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const dashboardShot: WebsiteShot = {
  slot: "dashboard", taskId: "task_home",
  preview: websitePreviewSchema.parse({ ...binding, digest: `sha256:${createHash("sha256").update(dashboardPng).digest("hex")}` }),
};
const ownDashboard: WebsiteShot = { slot: "dashboard", preview: dashboardShot.preview, file: new File([dashboardPng], "dashboard.png", { type: "image/png" }) };
const dashboardImage = () => new Response(dashboardPng, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
const guideImage = () => new Response(guidePng, { headers: { "content-type": "image/png", "cache-control": "no-store" } });

function reviewList() {
  const viewport = { top: 20, bottom: 300, left: 0, right: 400 };
  const bounds = { ...viewport };
  const ownerDocument = Object.assign(new EventTarget(), { hidden: false, defaultView: { innerWidth: 400, innerHeight: 500 } });
  const list = {
    ownerDocument, isConnected: true, getBoundingClientRect: () => bounds,
    closest: () => ({ getBoundingClientRect: () => viewport }),
  } as unknown as HTMLElement;
  return { list, bounds, ownerDocument };
}

function reviewTab() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  return { nodeId: "node_home", storage, values };
}

const { taskId, cardId } = summary;
const own: WebsiteShot[] = pair.websiteShots;
const whole: ShotHistory = [["overview", "section"]];
const edited = (history: ShotHistory, ...edits: WebsiteShotEdit[]) => edits.reduce((now, change) => editWebsiteShots(now, change).history, history);
const swapped = edited(whole, { swap: [1, 2] });
const omitted = edited(swapped, { omit: 2 });
const chosen = (history: ShotHistory) => history.at(-1)!.map((slot) => own.find((shot) => shot.slot === slot)!);

describe("changing which pictures are chosen", () => {
  const three: ShotHistory = [["overview", "section", "dashboard"]];

  it("swaps, leaves out and restores by the numbers on screen", () => {
    expect(edited(three, { swap: [1, 3] }).at(-1)).toEqual(["dashboard", "section", "overview"]);
    expect(edited(three, { swap: [1, 3] }, { omit: 2 }).at(-1)).toEqual(["dashboard", "overview"]);
    expect(edited(three, { swap: [1, 3] }, { omit: 2 }, "undo", "undo")).toEqual(three);
  });

  it("changes nothing, and says why, for a number that is not there, the last picture and an empty Undo", () => {
    const cases: [ShotHistory, WebsiteShotEdit, WebsiteEditOutcome][] = [
      [whole, { swap: [1, 3] }, "missing"], [whole, { swap: [3, 1] }, "missing"], [whole, { omit: 3 }, "missing"],
      [omitted, { omit: 1 }, "last"], [omitted, { omit: 2 }, "missing"], [whole, "undo", "nothing"],
    ];
    for (const [history, change, outcome] of cases) expect(editWebsiteShots(history, change)).toEqual({ outcome, history });
  });

  it("counts only the pictures that are there, and keeps the place of the one still waited for", () => {
    const waiting: ShotHistory = [["overview", "dashboard", "section"]];
    const shown = (slot: string) => slot !== "dashboard";
    expect(editWebsiteShots(waiting, { omit: 3 }, shown).outcome).toBe("missing");
    const moved = editWebsiteShots(waiting, { swap: [1, 2] }, shown).history;
    expect(moved.at(-1)).toEqual(["section", "dashboard", "overview"]);
    const alone = editWebsiteShots(moved, { omit: 2 }, shown).history;
    expect(alone.at(-1)).toEqual(["section", "dashboard"]);
    expect(editWebsiteShots(alone, { omit: 1 }, shown).outcome).toBe("last");
    expect(editWebsiteShots(alone, { omit: 1 }).history.at(-1)).toEqual(["dashboard"]);
    // Leaving out a picture that is gone since then is not a change Undo could show.
    const left = edited(waiting, { omit: 2 });
    expect(editWebsiteShots(left, "undo", shown).outcome).toBe("nothing");
    expect(includeWebsiteShot(left, "dashboard").at(-1)).toEqual(["overview", "dashboard", "section"]);
    expect(includeWebsiteShot(waiting, "dashboard")).toBe(waiting);
  });

  it("leaves out, moves and brings back a picture by the page it shows", () => {
    const without = edited(three, { omit: "dashboard" });
    expect(without.at(-1)).toEqual(["overview", "section"]);
    expect(edited(without, { restore: "dashboard" }).at(-1)).toEqual(three[0]);
    // The only one left out needs no name, whatever number it had.
    expect(edited(without, { restore: 1 }).at(-1)).toEqual(three[0]);
    expect(edited(three, { swap: ["dashboard", "home"] }).at(-1)).toEqual(["dashboard", "section", "overview"]);
    expect(editWebsiteShots(without, { restore: "home" }).outcome).toBe("present");
    expect(editWebsiteShots(three, { restore: 2 }).outcome).toBe("nothing");
    // With two left out, the number is the one in the whole set; a picture still shown is not guessed at.
    const one = edited(three, { omit: 1 }, { omit: 1 });
    expect(edited(one, { restore: 2 }).at(-1)).toEqual(["section", "dashboard"]);
    expect(editWebsiteShots(one, { restore: 3 }).outcome).toBe("missing");
    // The second public page is the guide or the prices, never both.
    expect(editWebsiteShots(three, { omit: "pricing" }).outcome).toBe("missing");
    expect(editWebsiteShots(three, { omit: "pricing" }, () => true, true).outcome).toBe("applied");
    expect(editWebsiteShots(three, { omit: "guide" }, () => true, true).outcome).toBe("missing");
  });

  it.each<[WebsiteShotEdit, WebsiteEditOutcome, number | undefined, string]>([
    [{ swap: [1, 3] }, "applied", 3, "Đã đổi chỗ ảnh 1 và ảnh 3."],
    [{ omit: 2 }, "applied", 3, "Đã bỏ ảnh 2. Bạn có thể hoàn tác."],
    ["undo", "applied", 3, "Đã hoàn tác."],
    [{ swap: [1, 3] }, "missing", 2, "Không có ảnh số 3. Bộ này có 2 ảnh, tôi chưa đổi gì."],
    [{ omit: 2 }, "missing", 1, "Không có ảnh số 2. Bộ này chỉ có 1 ảnh, tôi chưa đổi gì."],
    [{ omit: 1 }, "last", 1, "Đây là ảnh cuối cùng của bộ này nên tôi không bỏ. Tôi chưa đổi gì."],
    ["undo", "nothing", 2, "Không có thay đổi nào để hoàn tác."],
    [{ omit: "dashboard" }, "applied", 3, "Đã bỏ ảnh dashboard. Bạn có thể hoàn tác."],
    [{ omit: "pricing" }, "missing", 2, "Bộ này không có ảnh trang giá. Tôi chưa đổi gì."],
    [{ swap: ["home", "dashboard"] }, "applied", 3, "Đã đổi chỗ hai ảnh."],
    [{ restore: 2 }, "applied", 3, "Đã lấy lại ảnh."],
    [{ restore: 2 }, "nothing", 3, "Chưa bỏ ảnh nào khỏi bộ này."],
    [{ restore: "home" }, "present", 3, "Ảnh đó vẫn đang ở trong bộ. Tôi chưa đổi gì."],
    [{ omit: 1 }, "unavailable", undefined, "Tôi chưa đổi gì. Hãy mở một bản xem trước ảnh rồi thử lại."],
  ])("says what came of it: %j, %s", (change, outcome, count, said) => {
    expect(websiteEditSaid((key) => CATALOGS.vi[key], change, outcome, count)).toBe(said);
    expect(websiteEditSaid((key) => CATALOGS.en[key], change, outcome, count)).not.toMatch(/\{|undefined/u);
  });
});

describe("website review edits after a tab reload", () => {
  it("keeps a single and a pair from opening the shared store before the initial identity read", () => {
    const { draw, requests } = page();
    const reviews = { ...createWebsiteReviews(binding.conversationId), waitingForNode: true };
    for (const block of [summary, pair]) {
      const html = renderToStaticMarkup(createElement(WebsitePreview, {
        block, actions: { ...draw(block).actions!, reviews }, t: (key) => CATALOGS.en[key], locale: "en",
      }));
      expect(html).toContain('data-website-preview="loading"');
      expect(html).toContain("disabled");
    }
    expect(reviews.inUse()).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("allows a fresh exact pair from a node whose clock runs a minute ahead", () => {
    const tab = reviewTab();
    const expiresAt = new Date(Date.now() + 660_000).toISOString();
    const shots = own.map(({ slot, preview }) => ({ slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt }) }));
    createWebsiteReviews(binding.conversationId, tab).save(taskId, cardId, shots, swapped);
    const reload = createWebsiteReviews(binding.conversationId, tab);
    expect(reload.resume(taskId, cardId, shots)?.history).toEqual(swapped);
    expect(reload.resume(taskId, cardId, own)).toBeUndefined();
  });

  it("keeps open readers, saved choices and the person's dashboard in use if the node identity arrives late", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    expect(reviews.inUse()).toBe(false);
    const close = reviews.register(reviewList().list, taskId, cardId, own, false);
    expect(reviews.inUse()).toBe(true);
    reviews.save(taskId, cardId, own, swapped);
    close();
    expect(reviews.inUse()).toBe(true);
    reviews.save(taskId, cardId, own, whole);
    expect(reviews.inUse()).toBe(false);
    reviews.dashboards.set(taskId, dashboardShot);
    expect(reviews.inUse()).toBe(true);
  });

  it("rebuilds Undo for the current card, without re-opening, reading or targeting it", () => {
    const tab = reviewTab();
    const reload = () => createWebsiteReviews(binding.conversationId, tab);
    reload().save(taskId, cardId, own, omitted);
    const reviews = reload();
    const fresh = structuredClone(own);
    const restored = reviews.resume(taskId, cardId, fresh)!;
    expect(restored).toEqual({ history: omitted, submitted: undefined });
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()).toBeUndefined();
    const { draw, requests } = page();
    const html = renderToStaticMarkup(createElement(WebsitePreview, {
      block: pair, actions: { ...draw(pair).actions!, reviews }, t: (key) => CATALOGS.en[key], locale: "en",
    }));
    expect(html).toContain('data-website-preview="closed" aria-expanded="false"');
    expect(html).toContain("Preview screenshot");
    expect(html).not.toMatch(/<img|data-website-attach|data-website-retake/u);
    expect(requests).toHaveLength(0);
    reviews.save(taskId, cardId, own, edited(restored.history, "undo"));
    const back = reload();
    expect(back.resume(taskId, cardId, fresh)?.history).toEqual(swapped);
    back.save(taskId, cardId, own, edited(swapped, "undo"));
    expect(reload().resume(taskId, cardId, fresh)).toBeUndefined();
    expect(tab.values.size).toBe(0);
  });

  it("remembers where the dashboard belongs, and never the picture", () => {
    const tab = reviewTab();
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    reviews.dashboards.set(taskId, dashboardShot);
    const history = edited([["overview", "dashboard", "section"]], { swap: [1, 2] });
    reviews.save(taskId, cardId, own, history);
    expect([...tab.values.values()].join()).not.toContain(dashboardShot.preview.digest);
    const reload = createWebsiteReviews(binding.conversationId, tab);
    expect(reload.resume(taskId, cardId, own)?.history).toEqual(history);
    expect(reload.dashboards.of(taskId)).toBeUndefined();
  });

  it("keeps a live upload in memory only, without changing the saved choice", async () => {
    const tab = reviewTab();
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    const { draw } = page(guideImage);
    const actions = draw(pair).actions!;
    reviews.save(taskId, cardId, own, omitted);
    const initial = [...tab.values];
    const files = await attachWebsiteShots(taskId, chosen(omitted), () => actions, new AbortController().signal,
      undefined, (submitted) => reviews.save(taskId, cardId, own, omitted, submitted));
    expect(reviews.resume(taskId, cardId, own)?.submitted?.files[0]?.has(files![0]!)).toBe(true);
    expect([...tab.values]).toEqual(initial);
    const after = createWebsiteReviews(binding.conversationId, tab);
    expect(after.resume(taskId, cardId, own)).toEqual({ history: omitted, submitted: undefined });
  });

  it("isolates nodes and conversations, even if another store was created before the first edit", () => {
    const tab = reviewTab();
    const other = { ...tab, nodeId: "node_other" };
    const home = createWebsiteReviews(binding.conversationId, tab);
    const away = createWebsiteReviews(binding.conversationId, other);
    home.save(taskId, cardId, own, swapped);
    expect(createWebsiteReviews(binding.conversationId, other).resume(taskId, cardId, own)).toBeUndefined();
    expect(createWebsiteReviews("conv_two", tab).resume(taskId, cardId, own)).toBeUndefined();
    away.save(taskId, cardId, own, omitted);
    expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, own)?.history).toEqual(swapped);
    home.save(taskId, cardId, own, whole);
    expect(createWebsiteReviews(binding.conversationId, other).resume(taskId, cardId, own)?.history).toEqual(omitted);
  });

  it("ignores corrupt and oversized data without writing during initialization or resume", () => {
    const tab = reviewTab();
    createWebsiteReviews(binding.conversationId, tab).save(taskId, cardId, own, omitted);
    const [key, raw] = [...tab.values][0]!;
    const choice = { nodeId: tab.nodeId, taskId, cardId, previews: [binding, guide], history: omitted };
    expect(JSON.parse(raw)).toEqual([choice]);
    let writes = 0;
    tab.storage.setItem = tab.storage.removeItem = () => { writes += 1; };
    for (const bad of [
      "[", "null", " ".repeat(16_384) + raw, JSON.stringify(Array(9).fill(choice)),
      ...[{ history: whole }, { history: [...whole, []] }, { history: [["overview"], ["section"]] }, { history: [...whole, ["overview", "overview"]] },
        { history: [...whole, ["overview", "settings"]] }, { history: Array(40).fill(whole[0]) }, { revision: "old" },
        { previews: [guide] }, { previews: [binding, binding] },
      ].map((change) => JSON.stringify([{ ...choice, ...change }])),
    ]) {
      tab.values.set(key, bad);
      expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, own), bad.slice(0, 200)).toBeUndefined();
    }
    expect(writes).toBe(0);
  });

  it("keeps live edits and Undo usable when tab reads, writes or removal fail", () => {
    const tab = reviewTab();
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    reviews.save(taskId, cardId, own, swapped);
    const unavailable = () => { throw new Error("Storage unavailable"); };
    tab.storage.setItem = unavailable;
    reviews.save(taskId, cardId, own, omitted);
    expect(reviews.resume(taskId, cardId, own)?.history).toEqual(omitted);
    expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, own)).toBeUndefined();
    tab.storage.getItem = tab.storage.removeItem = unavailable;
    const blocked = createWebsiteReviews(binding.conversationId, tab);
    blocked.save(taskId, cardId, own, swapped);
    expect(blocked.resume(taskId, cardId, own)?.history).toEqual(swapped);
    blocked.save(taskId, cardId, own, whole);
    expect(blocked.resume(taskId, cardId, own)).toBeUndefined();
  });

  it("bounds the saved edits while retaining the displayed order through repeated swaps and an omission", () => {
    const tab = reviewTab();
    const history = edited(whole, ...Array.from({ length: 131 }, (): WebsiteShotEdit => ({ swap: [1, 2] })), { omit: 1 });
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    for (let i = 0; i < 9; i++) reviews.save(`task_${i}`, cardId, own, history);
    expect(reviews.resume("task_8", cardId, own)?.history).toEqual(history);
    const after = createWebsiteReviews(binding.conversationId, tab);
    expect(after.resume("task_0", cardId, own)).toBeUndefined();
    const restored = after.resume("task_8", cardId, own)!.history;
    expect(restored.length).toBeLessThanOrEqual(32);
    expect(restored[0]).toEqual(whole[0]);
    expect(restored.slice(-3)).toEqual(history.slice(-3));
  });
});

describe("the numbered website review on screen", () => {
  it("binds a local edit once to the displayed revision, and offers a retake of whatever is left", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    let history = whole;
    function mount() {
      return reviews.register(reviewList().list, taskId, cardId, chosen(history), true, (change) => {
        const next = editWebsiteShots(history, change);
        history = next.history;
        reviews.save(taskId, cardId, own, history);
        return next.outcome;
      });
    }
    const close = mount();
    const first = reviews.captureEdit()!;
    expect(first).toMatchObject({ revision: reviews.capture()!.review.revision, count: 2 });
    expect(first.current()).toBe(true);
    expect(first.apply("undo")).toBe("nothing");
    expect(first.apply({ swap: [1, 2] })).toBe("unavailable");
    expect(reviews.captureEdit()!.apply({ omit: 3 })).toBe("missing");
    const swap = reviews.captureEdit()!;
    expect(swap.apply({ swap: [1, 2] })).toBe("applied");
    expect(swap.current()).toBe(false);
    expect(swap.apply({ swap: [1, 2] })).toBe("unavailable");
    close();
    const closeSwapped = mount();
    const omit = reviews.captureEdit()!;
    expect(omit.revision).not.toBe(swap.revision);
    expect(omit.apply({ omit: 2 })).toBe("applied");
    expect(history.at(-1)).toEqual(["section"]);
    closeSwapped();

    history = reviews.resume(taskId, cardId, structuredClone(own))!.history;
    const closeOmitted = mount();
    // One picture is a selection as well: it can be taken again, and it is the last one.
    expect(reviews.capture()!.review.shots).toEqual([{ slot: "section", digest: guide.digest }]);
    expect(reviews.captureEdit()!.count).toBe(1);
    expect(reviews.captureEdit()!.apply({ omit: 1 })).toBe("last");
    expect(reviews.captureEdit()!.apply({ swap: [1, 2] })).toBe("missing");
    expect(reviews.captureEdit()!.apply("undo")).toBe("applied");
    expect(history.at(-1)).toEqual(["section", "overview"]);
    closeOmitted();
  });

  it("rejects a hidden, ambiguous, expired or replaced edit target even when the same list returns", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const one = reviewList();
    const mount = () => reviews.register(one.list, taskId, cardId, own, true, () => { throw new Error("A stale edit reached the card"); });
    const close = mount();
    const initial = reviews.captureEdit()!;
    const hideOther = reviews.register(reviewList().list, "task_two", "run_two", [guideShot], false);
    expect(reviews.captureEdit()).toBeUndefined();
    hideOther();
    expect(initial.apply({ swap: [1, 2] })).toBe("unavailable");
    const visible = reviews.captureEdit()!;
    one.bounds.top = 300;
    expect(visible.apply({ omit: 2 })).toBe("unavailable");
    expect(reviews.captureEdit()).toBeUndefined();
    one.bounds.top = 20;
    const prior = reviews.captureEdit()!;
    close();
    const unmount = mount();
    expect(prior.apply({ omit: 1 })).toBe("unavailable");
    const fresh = reviews.captureEdit()!;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(binding.expiresAt));
      expect(fresh.apply({ swap: [1, 2] })).toBe("unavailable");
      expect(reviews.captureEdit()).toBeUndefined();
    } finally {
      vi.useRealTimers();
      unmount();
    }
  });

  it("never revives a numbered selection by reopening the same pictures", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const close = reviews.register(reviewList().list, taskId, cardId, chosen(swapped), true);
    const previous = reviews.capture()!;
    close();
    expect(reviews.capture()).toBeUndefined();
    const { list } = reviewList();
    const loading = reviews.register(list, taskId, cardId, chosen(swapped), false);
    expect(reviews.capture()).toBeUndefined();
    loading();
    const hide = reviews.register(list, taskId, cardId, chosen(swapped), true);
    const current = reviews.capture()!;
    expect(current.review.shots).toEqual(previous.review.shots);
    expect(current.review.revision).not.toBe(previous.review.revision);
    expect(previous.current()).toBe(false);
    hide();
  });

  it.each([false, true])("limits edits to the original task, card, ordered bindings, conversation and preview lifetime (reload: %s)", (reload) => {
    const tab = reload ? reviewTab() : undefined;
    const initial = createWebsiteReviews(binding.conversationId, tab);
    const history = edited(whole, { omit: 2 });
    initial.save(taskId, cardId, own, history);
    const reviews = reload ? createWebsiteReviews(binding.conversationId, tab) : initial;
    expect(reviews.resume("task_other", cardId, own)).toBeUndefined();
    expect(reviews.resume(taskId, "run_other", own)).toBeUndefined();
    expect(reviews.resume(taskId, cardId, own.toReversed())).toBeUndefined();
    const later = new Date(Date.parse(binding.expiresAt) + 60_000).toISOString();
    for (const change of [{ digest: `sha256:${"a".repeat(64)}` }, { width: 2 }, { conversationId: "conv_two" }]) {
      const changed = { ...guideShot, preview: websitePreviewSchema.parse({ ...guide, ...change }) };
      expect(reviews.resume(taskId, cardId, [overviewShot, changed])).toBeUndefined();
    }
    expect(reviews.resume(taskId, cardId, own.map(({ slot, preview }) => ({
      slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt: later }),
    })))).toBeUndefined();
    expect(createWebsiteReviews(binding.conversationId).resume(taskId, cardId, own)).toBeUndefined();
    const other = createWebsiteReviews("conv_two");
    other.save(taskId, cardId, own, history);
    expect(other.resume(taskId, cardId, own)).toBeUndefined();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(binding.expiresAt) - 1);
      expect(reviews.resume(taskId, cardId, own)?.history).toEqual(history);
      vi.advanceTimersByTime(1);
      expect(reviews.resume(taskId, cardId, own)).toBeUndefined();
      expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, own)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("freezes only slot and digest in display order, and only the place of the person's own picture", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { list } = reviewList();
    const register = (shots: WebsiteShot[]) => reviews.register(list, taskId, cardId, shots, true);
    const close = register(own);
    const initial = reviews.capture()!;
    expect(initial.current()).toBe(true);
    expect(reviews.capture(list)?.review.revision).toBe(initial.review.revision);
    close();
    const closeAll = register([guideShot, dashboardShot, overviewShot]);
    const second = reviews.capture()!;
    expect(second.review).toEqual({
      version: 1, taskId, cardId, conversationId: binding.conversationId, revision: expect.any(String),
      shots: [{ slot: "section", digest: guide.digest }, { slot: "dashboard" }, { slot: "overview", digest: binding.digest }],
    });
    closeAll();
    expect(initial.current()).toBe(false);
    expect(second.current()).toBe(false);
    const closeReopened = register(own);
    expect(new Set([initial, second, reviews.capture()!].map(({ review }) => review.revision)).size).toBe(3);
    closeReopened();
    // With only the person's own picture left there is nothing the node could take again.
    const closeAlone = reviews.register(list, taskId, cardId, [dashboardShot], true, () => "last");
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()?.count).toBe(1);
    closeAlone();
  });

  it("checks the viewport synchronously and rejects a second visible preview, including one with an omitted shot", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const one = reviewList();
    const two = reviewList();
    one.bounds.top = 305;
    one.bounds.bottom = 450;
    const close = reviews.register(one.list, taskId, cardId, own, true);
    expect(reviews.capture()).toBeUndefined();
    one.bounds.top = 299;
    const selection = reviews.capture()!;
    expect(selection.current()).toBe(true);
    expect(reviews.capture(two.list)).toBeUndefined();
    const closeOther = reviews.register(two.list, "task_two", "run_two", [guideShot], true);
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.capture(one.list)).toBeUndefined();
    closeOther();
    expect(selection.current()).toBe(false);
    const visible = reviews.capture()!;
    one.bounds.top = 300;
    expect(visible.current()).toBe(false);
    one.bounds.top = 200;
    const beforeHide = reviews.capture()!;
    one.ownerDocument.hidden = true;
    one.ownerDocument.dispatchEvent(new Event("visibilitychange"));
    expect(reviews.capture()).toBeUndefined();
    one.ownerDocument.hidden = false;
    expect(beforeHide.current()).toBe(false);
    const beforeUnmount = reviews.capture()!;
    close();
    expect(beforeUnmount.current()).toBe(false);
  });

  it("never targets an incomplete, expired, duplicate or foreign selection", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { list } = reviewList();
    const expired = own.map(({ slot, preview }) => ({
      slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt: new Date(0).toISOString() }),
    }));
    for (const shots of [
      [overviewShot, overviewShot], expired,
      [overviewShot, { ...guideShot, preview: websitePreviewSchema.parse({ ...guide, conversationId: "conv_other" }) }],
    ]) {
      const close = reviews.register(list, taskId, cardId, shots, true);
      expect(reviews.capture()).toBeUndefined();
      close();
    }
    // A picture that is still loading, or would not load, can be left out by its number. It cannot be taken again yet.
    const close = reviews.register(list, taskId, cardId, own, false, () => "applied");
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()?.apply({ omit: 1 })).toBe("applied");
    close();
  });
});

function page(reply: () => Response | Promise<Response> = image, refuseUpload = false, onUpload?: () => Promise<void>) {
  const requests: Request[] = [];
  const client = new GatewayClient({
    baseUrl: "http://127.0.0.1:8765", token: "test",
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      if (new URL(request.url).pathname === "/attachments") {
        await onUpload?.();
        if (refuseUpload) return Response.json({ code: "ATTACHMENT_QUOTA_EXCEEDED" }, { status: 413 });
        return Response.json({ attachmentRef: { attachmentId: "att_one" } });
      }
      return reply();
    },
  });
  function draw(block: Record<string, unknown> = summary, active = "conv_one", displayed = active, locale: "en" | "vi" = "en") {
    const observed: { actions?: WebsitePreviewActions } = {};
    function Probe() {
      const t = (key: MessageKey) => CATALOGS[locale][key];
      const { addFiles, chips } = useAttachmentComposer({
        client, conversationId: active, t, onConversationCreated: () => {}, onErrorCleared: () => {},
      });
      const actions = useBlockActions({
        client, conversationId: active, t, addFiles, chips,
        timeline: {
          conversationId: displayed, cursor: 1, instances: [], snapshots: [], pins: [], activeTaskIds: [],
          metadata: { messageCount: 1, taskCount: 1, updatedAt: summary.updatedAt },
          messages: [{ messageId: "msg_one", role: "assistant", blocks: [block], createdAt: summary.updatedAt }],
        },
        applyTimeline: () => {}, setError: () => {}, send: () => { throw new Error("A preview must never send a message"); },
      });
      if (actions.websitePreview) observed.actions = actions.websitePreview;
      return renderBlock(block, 0, () => createElement("div"), actions, client, t, locale);
    }
    const html = renderToStaticMarkup(createElement(Probe));
    return { html, actions: observed.actions };
  }
  return { draw, requests, client };
}

describe("the dashboard among the public pictures", () => {
  it("belongs to the request it was asked in, never replaces the person's own choice, and stays left out", () => {
    const { dashboards } = createWebsiteReviews(binding.conversationId);
    let told = 0;
    const stop = dashboards.subscribe(() => { told += 1; });
    expect(dashboards.of(taskId)).toBeUndefined();
    dashboards.set(taskId, ownDashboard);
    dashboards.offer(taskId, dashboardShot);
    expect(dashboards.of(taskId)).toBe(ownDashboard);
    expect(dashboards.of("task_other")).toBeUndefined();
    dashboards.leaveOut(taskId, true);
    expect(dashboards.isLeftOut(taskId)).toBe(true);
    dashboards.set(taskId, dashboardShot);
    expect(dashboards.isLeftOut(taskId)).toBe(false);
    expect(told).toBe(2);
    stop();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(binding.expiresAt));
      expect(dashboards.of(taskId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches everything in the chosen order: what the node holds is read again, the person's own picture never leaves before", async () => {
    let reads = 0;
    const { requests, draw } = page(() => ++reads === 1 ? guideImage() : image());
    const actions = draw(pair).actions!;
    const files = await attachWebsiteShots("task_retake", [guideShot, ownDashboard, overviewShot], () => actions, new AbortController().signal,
      undefined, undefined, "website-pricing.png");
    expect(files?.map((file) => file.name)).toEqual(["website-pricing.png", "dashboard.png", "website-homepage.png"]);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/tasks/task_retake/website-preview", "/tasks/task_retake/website-preview", "/attachments", "/attachments", "/attachments",
    ]);
    expect(await requests[3]!.json()).toMatchObject({ filename: "dashboard.png", contentBase64: dashboardPng.toString("base64") });
  });

  it("reads a dashboard the node holds from the request it was asked in", async () => {
    const replies = [image(), dashboardImage(), dashboardImage()];
    const { requests, draw } = page(() => replies.shift()!);
    const actions = draw(pair).actions!;
    const files = await attachWebsiteShots("task_retake", [overviewShot, dashboardShot], () => actions, new AbortController().signal);
    expect(files).toHaveLength(2);
    // Asked again after the first upload, right before the private picture is stored.
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/tasks/task_retake/website-preview", `/tasks/${taskId}/website-preview`, "/attachments", `/tasks/${taskId}/website-preview`, "/attachments",
    ]);
  });

  it.each(["revoked", "digest", "expired", "refused", "abort", "conversation"])(
    "does not store the node's dashboard if the first upload stalls and it may no longer be used (%s)", async (change) => {
      const controller = new AbortController();
      let start!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => { start = resolve; });
      const stalled = new Promise<void>((resolve) => { release = resolve; });
      let reads = 0;
      const { draw, requests } = page(() => {
        if (++reads === 1) return image();
        if (reads === 3 && change === "revoked") return new Response(null, { status: 410 });
        return reads === 3 && change === "digest" ? guideImage() : dashboardImage();
      }, change === "refused", () => { start(); return stalled; });
      let active: WebsitePreviewActions = draw().actions!;
      const batch = attachWebsiteShots(taskId, [overviewShot, dashboardShot, guideShot].slice(0, 2), () => active, controller.signal);
      await started;
      expect(reads).toBe(2);
      if (change === "conversation") active = { ...active, conversationId: "conv_other" };
      if (change === "abort") controller.abort();
      const clock = change === "expired" ? vi.spyOn(Date, "now").mockReturnValue(Date.parse(binding.expiresAt)) : undefined;
      try {
        release();
        await batch;
      } finally {
        clock?.mockRestore();
      }
      const uploads = requests.filter((request) => new URL(request.url).pathname === "/attachments");
      expect(uploads).toHaveLength(1);
      expect(await uploads[0]!.json()).toMatchObject({ filename: "website-homepage.png", conversationId: binding.conversationId });
    },
  );
});

describe("reviewing a homepage and guide", () => {
  it.each([false, true])("keeps a remount busy before the first chip render until the upload settles (refused: %s)", async (refused) => {
    let started!: () => void;
    let release!: () => void;
    const uploading = new Promise<void>((resolve) => { started = resolve; });
    const response = new Promise<void>((resolve) => { release = resolve; });
    const { draw, requests } = page(image, refused, () => { started(); return response; });
    const reviews = createWebsiteReviews(binding.conversationId);
    const actions = { ...draw(pair).actions!, reviews };
    const history = edited(whole, { omit: 2 });
    const controller = new AbortController();
    const batch = attachWebsiteShots(pair.taskId, chosen(history), () => actions, controller.signal,
      undefined, (submitted) => reviews.save(pair.taskId, pair.cardId, own, history, submitted));
    await uploading;
    controller.abort(); // The submitting row left the transcript after the composer took ownership.
    const remount = (chips: readonly AttachmentChip[]) => renderToStaticMarkup(createElement(WebsitePreview, {
      block: pair, actions: { ...actions, chips }, t: (key) => CATALOGS.en[key], locale: "en",
    }));
    const beforeChips = remount(actions.chips);
    const submission = reviews.resume(pair.taskId, pair.cardId, pair.websiteShots)!.submitted!;
    const changes: boolean[] = [];
    const unsubscribe = submission.subscribe(() => changes.push(true));
    unsubscribe();
    submission.subscribe(() => changes.push(submission.pending()));
    release();
    const file = (await batch)![0]!;
    expect(changes).toEqual([false]);
    expect(beforeChips).toContain('data-website-preview="attaching" aria-expanded="false" aria-disabled="true"');
    expect(beforeChips).not.toMatch(/<img|data-website-attach|data-website-retake/u);
    expect(reviews.capture()).toBeUndefined();
    expect(remount(actions.chips)).toContain('data-website-preview="closed"');
    const chips: AttachmentChip[] = [{
      id: "chip_1", filename: file.name, mime: file.type, sizeBytes: file.size, localImage: file, state: "checking",
    }];
    const settled = attachmentReducer(chips, refused
      ? { type: "failed", id: "chip_1", reason: "Quota exceeded" }
      : { type: "stored", id: "chip_1", attachmentId: "att_one" });
    expect(websiteReviewState(chosen(history), { overview: "ready" }, websiteShotReceipt(settled, submission.files)))
      .toBe(refused ? "ready" : "draft");
    expect(remount(settled)).toContain(`data-website-preview="${refused ? "closed" : "draft"}" aria-expanded="false" aria-disabled="false"`);
    expect(remount([])).toContain('data-website-preview="closed" aria-expanded="false" aria-disabled="false"');
    expect(requests).toHaveLength(2);
  });

  it("remounts a submitted review closed and recognizes only its own surviving draft chips", async () => {
    let reads = 0;
    const { requests, draw } = page(() => ++reads === 1 ? guideImage() : image());
    const reviews = createWebsiteReviews(binding.conversationId);
    const actions = { ...draw(pair).actions!, reviews };
    const history = swapped;
    const files = (await attachWebsiteShots(pair.taskId, chosen(history), () => actions, new AbortController().signal,
      undefined, (submitted) => reviews.save(pair.taskId, pair.cardId, own, history, submitted)))!;
    const chips = files.map((file, index): AttachmentChip => ({
      id: `chip_${index}`, filename: file.name, mime: file.type, sizeBytes: file.size, localImage: file,
      state: "ready", attachmentId: `att_${index}`,
    }));
    const remount = (retained: readonly AttachmentChip[]) => renderToStaticMarkup(createElement(WebsitePreview, {
      block: pair, actions: { ...actions, chips: retained }, t: (key) => CATALOGS.en[key], locale: "en",
    }));
    const html = remount(chips.toReversed());
    expect(html).toContain('data-website-preview="draft" aria-expanded="false"');
    expect(html).not.toMatch(/<img|data-website-attach|data-website-retake|sha256:|blob:/u);
    const partial = remount([chips[0]!]);
    expect(partial).toContain('data-website-preview="partial" aria-expanded="false"');
    expect(partial).toContain(CATALOGS.en["blocks.website.section"]);
    expect(remount([{ ...chips[0]!, state: "checking" }])).toContain('data-website-preview="attaching" aria-expanded="false"');
    expect(remount([{ ...chips[0]!, localImage: new File([files[0]!], files[0]!.name) }])).toContain('data-website-preview="closed"');
    expect(remount([])).toContain('data-website-preview="closed"');
    const resumed = reviews.resume(pair.taskId, pair.cardId, pair.websiteShots)!;
    const reopened = (retained: readonly AttachmentChip[]) => websiteReviewState(
      chosen(resumed.history), { overview: "ready", section: "ready" }, websiteShotReceipt(retained, resumed.submitted!.files),
    );
    expect(reopened(chips)).toBe("draft");
    expect(reopened([{ ...chips[0]!, state: "checking" }])).toBe("attaching");
    const remaining = attachmentReducer(chips, { type: "remove", id: "chip_0" });
    expect(reopened(remaining)).toBe("partial");
    expect(reopened(attachmentReducer(remaining, { type: "remove", id: "chip_1" }))).toBe("ready");
    expect(reopened(attachmentReducer(chips, { type: "sent", chipIds: ["chip_0", "chip_1"] }))).toBe("ready");
    expect(reviews.capture()).toBeUndefined();
    expect(requests).toHaveLength(4);
  });

  it("offers a single local review in either language only for an intact, verified, matching pair", () => {
    const { draw, requests } = page();
    const { html } = draw(pair);
    expect(html.match(/data-website-preview=/gu)).toHaveLength(1);
    expect(html).toContain("Preview 2 screenshots");
    expect(draw({ ...pair, websiteShots: [guideShot, overviewShot] }).html).toContain("Preview 2 screenshots");
    expect(html).not.toMatch(/<img|data-website-attach|sha256:|blob:|\/tasks\//u);
    expect(draw(pair, "conv_one", "conv_one", "vi").html).toContain("Xem trước 2 ảnh chụp");
    for (const card of [
      { ...pair, owner: "widget" }, { ...pair, taskId: "../other" }, { ...pair, outcome: "failed" },
      { ...pair, evidence: "not-verified" }, { ...pair, websitePreview: binding },
      { ...pair, websiteShots: [overviewShot] },
      { ...pair, websiteShots: [overviewShot, overviewShot] }, { ...pair, websiteShots: [...pair.websiteShots, guideShot] },
      ...[binding, { ...guide, conversationId: "conv_two" }, { ...guide, expiresAt: new Date(0).toISOString() },
        { ...guide, url: "https://example.org/" }].map((preview) => ({ ...pair, websiteShots: [overviewShot, { ...guideShot, preview }] })),
    ]) expect(draw(card).html).not.toContain("data-website-preview");
    expect(draw(pair, "conv_two").html).not.toContain("data-website-preview");
    const expired = pair.websiteShots.map(({ slot, preview }) => ({ slot, preview: { ...preview, expiresAt: new Date(0).toISOString() } }));
    expect(draw({ ...pair, websiteShots: expired }).html).toContain("This preview expired.");
    expect(requests).toHaveLength(0);
  });

  it("keeps slot identities through edits and checks both files before uploading in the reviewed order", async () => {
    let reads = 0;
    const { requests, draw } = page(() => ++reads === 1 ? guideImage() : image());
    const actions = draw(pair).actions!;
    expect(chosen(edited(swapped, { omit: 1 }))).toEqual([overviewShot]);
    expect(requests).toHaveLength(0);
    const files = await attachWebsiteShots(pair.taskId, chosen(swapped), () => actions, new AbortController().signal);
    expect(files?.map((file) => file.name)).toEqual(["website-guide.png", "website-homepage.png"]);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/tasks/task_home/website-preview", "/tasks/task_home/website-preview", "/attachments", "/attachments",
    ]);
    expect(await requests[0]!.json()).toEqual(guide);
    expect(await requests[1]!.json()).toEqual(binding);
    expect(await requests[2]!.json()).toMatchObject({ filename: "website-guide.png", contentBase64: guidePng.toString("base64") });
    expect(await requests[3]!.json()).toMatchObject({ filename: "website-homepage.png", contentBase64: png.toString("base64") });
  });

  it("keeps both out of the draft if the guide returns the homepage and can then attach only the homepage", async () => {
    const { requests, draw } = page();
    const actions = draw(pair).actions!;
    const signal = new AbortController().signal;
    const rejected: WebsiteShot[] = [];
    await expect(attachWebsiteShots(pair.taskId, [overviewShot, { ...guideShot, preview: binding }], () => actions, signal))
      .rejects.toMatchObject({ status: 410 });
    expect(requests).toHaveLength(0);
    await expect(attachWebsiteShots(pair.taskId, pair.websiteShots, () => actions, signal, (shot) => rejected.push(shot)))
      .rejects.toThrow("digest changed");
    expect(rejected).toEqual([guideShot]);
    expect(requests).toHaveLength(2);
    const selected = chosen(edited(whole, { omit: 2 }));
    const files = await attachWebsiteShots(pair.taskId, selected, () => actions, signal);
    expect(files?.map((file) => file.name)).toEqual(["website-homepage.png"]);
    expect(requests).toHaveLength(4);
    expect(await requests[2]!.json()).toEqual(binding);
    expect(await requests[3]!.json()).toMatchObject({ filename: "website-homepage.png" });
  });

  it("never begins a partial batch when room or ownership changes between checks", async () => {
    const { requests, draw } = page();
    const actions = draw(pair).actions!;
    const chips = Array.from({ length: ATTACHMENT_LIMITS.maxPerMessage - 1 }, (_, index): AttachmentChip => ({
      id: `chip_${index}`, filename: "other.png", mime: "image/png", sizeBytes: 70, state: "ready", attachmentId: `att_${index}`,
    }));
    let active: WebsitePreviewActions = { ...actions, chips };
    const attach = () => attachWebsiteShots(pair.taskId, pair.websiteShots, () => active, new AbortController().signal);
    expect(await attach()).toBeUndefined();
    expect(requests).toHaveLength(0);
    active = actions;
    const pending = attach();
    active = { ...actions, chips };
    expect(await pending).toBeUndefined();
    expect(requests).toHaveLength(1);
    active = actions;
    const switched = attach();
    active = draw(pair, "conv_two").actions!;
    await expect(switched).rejects.toMatchObject({ status: 410 });
    expect(requests).toHaveLength(2);
  });

  it("distinguishes a partial composer refusal from a confirmed pair by file identity", () => {
    const files = [new File([png], "website-homepage.png"), new File([guidePng], "website-guide.png")];
    const pending: AttachmentChip[] = files.map((file, index) => ({
      id: `chip_${index}`, filename: file.name, mime: "image/png", sizeBytes: file.size, localImage: file, state: "checking",
    }));
    const first = attachmentReducer(pending, { type: "stored", id: "chip_0", attachmentId: "att_0" });
    expect(websiteShotReceipt(first, files)).toBe("attaching");
    expect(websiteShotReceipt(attachmentReducer(first, { type: "failed", id: "chip_1", reason: "quota" }), files)).toBe("partial");
    const both = attachmentReducer(first, { type: "stored", id: "chip_1", attachmentId: "att_1" });
    expect(websiteShotReceipt(both, files)).toBe("draft");
    expect(websiteShotReceipt(attachmentReducer(both, { type: "remove", id: "chip_0" }), files)).toBe("partial");
    expect(websiteShotReceipt([], files)).toBe("declined");
  });

  it("counts a pair that waits in the browser for the person to agree to the upload as attached", () => {
    const files = [new File([png], "website-homepage.png"), new File([guidePng], "website-guide.png")];
    const waiting: AttachmentChip[] = files.map((file, index) => ({
      id: `chip_${index}`, filename: file.name, mime: "image/png", sizeBytes: file.size, localImage: file, state: "local",
    }));
    expect(websiteShotReceipt(waiting, files)).toBe("draft");
    expect(websiteShotReceipt(attachmentReducer(waiting, { type: "remove", id: "chip_0" }), files)).toBe("partial");
    expect(websiteShotReceipt([], files)).toBe("declined");
  });

  it("ignores bytes arriving after a review was closed during a recheck", async () => {
    const { requests, draw } = page();
    const actions = draw(pair).actions!;
    const controller = new AbortController();
    const pending = attachWebsiteShots(pair.taskId, pair.websiteShots, () => actions, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe("/tasks/task_home/website-preview");
  });
});

describe("a temporary website screenshot", () => {
  it("only offers a preview button on a matching host card, without reading or uploading pixels", async () => {
    const { draw, requests } = page();
    const { html } = draw();
    expect(html).toContain('data-website-preview="closed" aria-expanded="false"');
    expect(html).toContain("Preview screenshot");
    expect(html).not.toMatch(/data-website-attach|<img|sha256:|\/tasks\/|blob:/u);
    expect(draw(summary, "conv_one", "conv_one", "vi").html).toContain("Xem trước ảnh chụp");
    for (const card of [
      { ...summary, owner: "widget" }, { ...summary, taskId: "../path" }, { ...summary, websitePreview: undefined },
      { ...summary, websitePreview: { ...binding, url: "https://example.org/" } },
    ]) expect(draw(card).html).not.toContain("data-website-preview");
    expect(draw(summary, "conv_two", "conv_one").actions).toBeUndefined();
    const other = draw(summary, "conv_two");
    expect(other.html).not.toContain("data-website-preview");
    await expect(other.actions!.read(summary.taskId, binding, new AbortController().signal)).rejects.toMatchObject({ status: 403 });
    expect(requests).toHaveLength(0);
  });

  it("performs a second uncached authenticated read on attach and passes the exact bytes to the existing composer", async () => {
    const { draw, requests } = page();
    const actions = draw().actions!;
    const signal = new AbortController().signal;
    const blob = await actions.read(summary.taskId, binding, signal);
    expect(Buffer.from(await blob.arrayBuffer())).toEqual(png);
    expect(requests).toHaveLength(1);
    await attachWebsiteShots(summary.taskId, [overviewShot], () => actions, signal);
    expect(requests).toHaveLength(3);
    for (const request of requests.slice(0, 2)) {
      expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_home/website-preview");
      expect(request.method).toBe("POST");
      expect(request.cache).toBe("no-store");
      expect(request.redirect).toBe("error");
      expect(request.headers.get("authorization")).toBe("Bearer test");
      expect(await request.json()).toEqual(binding);
    }
    expect(requests[2]!.url).toBe("http://127.0.0.1:8765/attachments");
    expect(await requests[2]!.json()).toEqual({
      conversationId: binding.conversationId, filename: "website-homepage.png", mime: "image/png", contentBase64: png.toString("base64"),
      // Names this transfer, so leaving it can be told to the node as well.
      uploadId: expect.stringMatching(/^up_[0-9a-f]{32}$/),
    });
  });

  it("rejects an expired binding before any request and shows how to recover", async () => {
    const { draw, requests, client } = page();
    const expired = websitePreviewSchema.parse({ ...binding, expiresAt: new Date(0).toISOString() });
    const { html } = draw({ ...summary, websitePreview: expired });
    expect(html).toContain("This preview expired.");
    expect(html).not.toContain("<button");
    await expect(client.websitePreview(summary.taskId, expired, new AbortController().signal)).rejects.toMatchObject({ status: 410 });
    expect(requests).toHaveLength(0);
  });

  it("keeps a full draft untouched and lets a retry upload once after a file is removed", async () => {
    const { draw, requests } = page();
    const actions = draw().actions!;
    const full = Array.from({ length: ATTACHMENT_LIMITS.maxPerMessage }, (_, index): AttachmentChip => ({
      id: `chip_${index}`, filename: "other.png", mime: "image/png", sizeBytes: 70, state: "ready", attachmentId: `att_${index}`,
    }));
    const signal = new AbortController().signal;
    expect(await attachWebsiteShots(summary.taskId, [overviewShot], () => ({ ...actions, chips: full }), signal)).toBeUndefined();
    expect(requests).toHaveLength(0);
    const available = { ...actions, chips: full.slice(1) };
    expect(await attachWebsiteShots(summary.taskId, [overviewShot], () => available, signal)).toHaveLength(1);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/tasks/task_home/website-preview", "/attachments"]);
  });

  it("requires the matching ready chip even when addFiles resolves on upload refusal or removal", async () => {
    const { draw, requests } = page(image, true);
    const actions = draw().actions!;
    const file = (await attachWebsiteShots(summary.taskId, [overviewShot], () => actions, new AbortController().signal))![0]!;
    expect(requests).toHaveLength(2);
    const pending: AttachmentChip = {
      id: "chip_1", filename: file.name, mime: file.type, sizeBytes: file.size, localImage: file, state: "checking",
    };
    expect(websiteAttachmentState([pending], file)).toBe("attaching");
    const refused = attachmentReducer([pending], { type: "failed", id: pending.id, reason: "Quota exceeded" });
    expect(websiteAttachmentState(refused, file)).toBe("declined");
    expect(websiteAttachmentState([], file)).toBe("declined");
    const ready = attachmentReducer([pending], { type: "stored", id: pending.id, attachmentId: "att_one" });
    expect(websiteAttachmentState(ready, new File([file], file.name, { type: file.type }))).toBe("declined");
    expect(websiteAttachmentState(ready, file)).toBe("draft");
  });

  it.each([403, 410])("blocks the attachment when the recheck returns %i", async (status) => {
    let reads = 0;
    const { draw, requests } = page(() => ++reads === 1 ? image() : new Response("private reason", { status }));
    const actions = draw().actions!;
    const signal = new AbortController().signal;
    await actions.read(summary.taskId, binding, signal);
    await expect(attachWebsiteShots(summary.taskId, [overviewShot], () => actions, signal)).rejects.toMatchObject({ status });
    expect(requests).toHaveLength(2);
  });

  it("drops a successful recheck if the active conversation changed before the bytes arrived", async () => {
    const { draw, requests } = page();
    const first = draw().actions!;
    const other = draw(summary, "conv_two").actions!;
    let active = first;
    const pending = attachWebsiteShots(summary.taskId, [overviewShot], () => active, new AbortController().signal);
    active = other;
    await expect(pending).rejects.toMatchObject({ status: 410 });
    expect(requests).toHaveLength(1);
  });

  it("rejects wrong media, dimensions, digest, signatures and oversized streams without uploading", async () => {
    const headers = { "content-type": "image/png" };
    const changed = Buffer.from(png);
    changed[changed.length - 1] = 0;
    for (const answer of [
      () => new Response(png, { headers: { "content-type": "text/html" } }),
      () => new Response(changed, { headers }),
      () => new Response(new Uint8Array(50), { headers }),
      () => new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers }),
      () => new Response(png, { headers: { ...headers, "content-length": "8388609" } }),
    ]) {
      const { draw, requests } = page(answer);
      const actions = draw().actions!;
      await expect(attachWebsiteShots(summary.taskId, [overviewShot], () => actions, new AbortController().signal)).rejects.toThrow();
      expect(requests).toHaveLength(1);
    }
    await expect(page().client.websitePreview(summary.taskId, { ...binding, width: 2 }, new AbortController().signal)).rejects.toThrow();
  });
});
