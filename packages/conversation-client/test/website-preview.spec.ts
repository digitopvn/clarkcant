import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ATTACHMENT_LIMITS, type WebsiteShotEdit } from "@clarkcant/contracts";
import { GatewayClient } from "../src/api.ts";
import { attachmentReducer, type AttachmentChip } from "../src/attachments.ts";
import { renderBlock } from "../src/blocks.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { useAttachmentComposer } from "../src/use-attachment-composer.ts";
import { useBlockActions } from "../src/use-block-actions.ts";
import {
  attachWebsitePreview, WebsitePreview, websiteAttachmentState, websiteReviewState, type WebsitePreviewActions,
} from "../src/website-preview.tsx";
import { websitePreviewSchema } from "../src/website-preview-bytes.ts";
import { attachWebsiteShots, editWebsiteShots, websiteShotReceipt, type WebsiteShot } from "../src/website-preview-shots.ts";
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
    const shots = websiteShots.map(({ slot, preview }) => ({ slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt }) }));
    const history = editWebsiteShots([shots], "swap");
    createWebsiteReviews(binding.conversationId, tab).save(taskId, cardId, history);
    const reload = createWebsiteReviews(binding.conversationId, tab);
    expect(reload.resume(taskId, cardId, shots)?.history).toEqual(history);
    expect(reload.resume(taskId, cardId, websiteShots)).toBeUndefined();
  });

  it("keeps open readers and saved choices in use if the node identity arrives late", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { taskId, cardId, websiteShots } = pair;
    expect(reviews.inUse()).toBe(false);
    const close = reviews.register(reviewList().list, taskId, cardId, websiteShots, false);
    expect(reviews.inUse()).toBe(true);
    reviews.save(taskId, cardId, editWebsiteShots([websiteShots], "swap"));
    close();
    expect(reviews.inUse()).toBe(true);
    reviews.save(taskId, cardId, [websiteShots]);
    expect(reviews.inUse()).toBe(false);
  });

  const { taskId, cardId, websiteShots } = pair;
  const swapped = editWebsiteShots([websiteShots], "swap");
  const omitted = editWebsiteShots(swapped, "omit-second");

  it("rebuilds Undo from the current card, without re-opening, reading or targeting it", () => {
    const tab = reviewTab();
    const reload = () => createWebsiteReviews(binding.conversationId, tab);
    reload().save(taskId, cardId, omitted);
    const reviews = reload();
    const fresh = structuredClone(websiteShots);
    const restored = reviews.resume(taskId, cardId, fresh)!;
    expect(restored.history).toEqual(omitted);
    expect(restored.history.at(-1)![0]).toBe(fresh[1]);
    expect(restored.submitted).toBeUndefined();
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()).toBeUndefined();
    const { draw, requests } = page();
    const html = renderToStaticMarkup(createElement(WebsitePreview, {
      block: pair, actions: { ...draw(pair).actions!, reviews }, t: (key) => CATALOGS.en[key], locale: "en",
    }));
    expect(html).toContain('data-website-preview="closed" aria-expanded="false"');
    expect(html).toContain("Preview screenshot");
    expect(requests).toHaveLength(0);
    reviews.save(taskId, cardId, editWebsiteShots(restored.history, "undo"));
    const back = reload();
    expect(back.resume(taskId, cardId, fresh)?.history).toEqual(swapped);
    back.save(taskId, cardId, editWebsiteShots(swapped, "undo"));
    expect(reload().resume(taskId, cardId, fresh)).toBeUndefined();
    expect(tab.values.size).toBe(0);
  });

  it("keeps a live upload in memory only, without changing the saved choice", async () => {
    const tab = reviewTab();
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    const { draw } = page(guideImage);
    const actions = draw(pair).actions!;
    reviews.save(taskId, cardId, omitted);
    const initial = [...tab.values];
    const files = await attachWebsiteShots(taskId, omitted.at(-1)!, () => actions, new AbortController().signal,
      undefined, (submitted) => reviews.save(taskId, cardId, omitted, submitted));
    expect(reviews.resume(taskId, cardId, websiteShots)?.submitted?.files[0]?.has(files![0]!)).toBe(true);
    expect([...tab.values]).toEqual(initial);
    const after = createWebsiteReviews(binding.conversationId, tab);
    expect(after.resume(taskId, cardId, websiteShots)).toEqual({ history: omitted, submitted: undefined });
  });

  it("isolates nodes and conversations, even if another store was created before the first edit", () => {
    const tab = reviewTab();
    const other = { ...tab, nodeId: "node_other" };
    const home = createWebsiteReviews(binding.conversationId, tab);
    const away = createWebsiteReviews(binding.conversationId, other);
    home.save(taskId, cardId, swapped);
    expect(createWebsiteReviews(binding.conversationId, other).resume(taskId, cardId, websiteShots)).toBeUndefined();
    expect(createWebsiteReviews("conv_two", tab).resume(taskId, cardId, websiteShots)).toBeUndefined();
    away.save(taskId, cardId, omitted);
    expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, websiteShots)?.history).toEqual(swapped);
    home.save(taskId, cardId, [websiteShots]);
    expect(createWebsiteReviews(binding.conversationId, other).resume(taskId, cardId, websiteShots)?.history).toEqual(omitted);
  });

  it("ignores corrupt and oversized data without writing during initialization or resume", () => {
    const tab = reviewTab();
    createWebsiteReviews(binding.conversationId, tab).save(taskId, cardId, omitted);
    const [key, raw] = [...tab.values][0]!;
    const choice = { nodeId: tab.nodeId, taskId, cardId, shots: websiteShots, swaps: 1, omit: "omit-second" };
    expect(JSON.parse(raw)).toEqual([choice]);
    let writes = 0;
    tab.storage.setItem = tab.storage.removeItem = () => { writes += 1; };
    for (const bad of [
      "[", "null", " ".repeat(16_384) + raw, JSON.stringify(Array(9).fill(choice)),
      ...[{ swaps: -1 }, { swaps: 0.5 }, { swaps: 10_000 }, { omit: "undo" }, { revision: "old" },
        { shots: [guideShot] }, { shots: [overviewShot, overviewShot] },
      ].map((change) => JSON.stringify([{ ...choice, ...change }])),
    ]) {
      tab.values.set(key, bad);
      expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, websiteShots)).toBeUndefined();
    }
    expect(writes).toBe(0);
  });

  it("keeps live edits and Undo usable when tab reads, writes or removal fail", () => {
    const tab = reviewTab();
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    reviews.save(taskId, cardId, swapped);
    const unavailable = () => { throw new Error("Storage unavailable"); };
    tab.storage.setItem = unavailable;
    reviews.save(taskId, cardId, omitted);
    expect(reviews.resume(taskId, cardId, websiteShots)?.history).toEqual(omitted);
    expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, websiteShots)).toBeUndefined();
    tab.storage.getItem = tab.storage.removeItem = unavailable;
    const blocked = createWebsiteReviews(binding.conversationId, tab);
    blocked.save(taskId, cardId, swapped);
    expect(blocked.resume(taskId, cardId, websiteShots)?.history).toEqual(swapped);
    blocked.save(taskId, cardId, [websiteShots]);
    expect(blocked.resume(taskId, cardId, websiteShots)).toBeUndefined();
  });

  it("bounds the saved edits while retaining the displayed order through repeated swaps and an omission", () => {
    const tab = reviewTab();
    let history: readonly WebsiteShot[][] = [websiteShots];
    for (let i = 0; i < 131; i++) history = editWebsiteShots(history, "swap");
    history = editWebsiteShots(history, "omit-first");
    const reviews = createWebsiteReviews(binding.conversationId, tab);
    for (let i = 0; i < 9; i++) reviews.save(`task_${i}`, cardId, history);
    expect(reviews.resume("task_8", cardId, websiteShots)?.history).toEqual(history);
    const after = createWebsiteReviews(binding.conversationId, tab);
    expect(after.resume("task_0", cardId, websiteShots)).toBeUndefined();
    const restored = after.resume("task_8", cardId, websiteShots)!.history;
    expect(restored.length).toBeLessThanOrEqual(130);
    expect(restored.slice(-3)).toEqual(history.slice(-3));
  });
});

describe("the numbered website review on screen", () => {
  it("binds a local edit once to the displayed revision and allows only Undo after a remounted omission", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { taskId, cardId, websiteShots } = pair;
    let history: readonly WebsiteShot[][] = [websiteShots];
    function mount() {
      return reviews.register(reviewList().list, taskId, cardId, history.at(-1)!, true, {
        original: history[0]!,
        apply(change: WebsiteShotEdit) {
          const next = editWebsiteShots(history, change);
          if (next === history) return false;
          history = next;
          reviews.save(taskId, cardId, history);
          return true;
        },
      });
    }
    const close = mount();
    const first = reviews.captureEdit()!;
    expect(first.revision).toBe(reviews.capture()!.review.revision);
    expect(first.current()).toBe(true);
    expect(first.apply("undo")).toBe(false);
    expect(first.apply("swap")).toBe(false);
    const swap = reviews.captureEdit()!;
    expect(swap.apply("swap")).toBe(true);
    expect(swap.current()).toBe(false);
    expect(swap.apply("swap")).toBe(false);
    close();
    const closeSwapped = mount();
    const omit = reviews.captureEdit()!;
    expect(omit.revision).not.toBe(swap.revision);
    expect(omit.apply("omit-second")).toBe(true);
    expect(history.at(-1)).toEqual([guideShot]);
    closeSwapped();

    history = reviews.resume(taskId, cardId, structuredClone(websiteShots))!.history;
    const closeOmitted = mount();
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()!.apply("swap")).toBe(false);
    expect(reviews.captureEdit()!.apply("omit-first")).toBe(false);
    expect(reviews.captureEdit()!.apply("undo")).toBe(true);
    expect(history.at(-1)).toEqual([guideShot, overviewShot]);
    closeOmitted();
    const closeRestored = mount();
    expect(reviews.captureEdit()!.apply("omit-first")).toBe(true);
    expect(history.at(-1)).toEqual([overviewShot]);
    closeRestored();
  });

  it("rejects a hidden, ambiguous, expired or replaced edit target even when the same list returns", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { taskId, cardId, websiteShots } = pair;
    const one = reviewList();
    const editor = { original: websiteShots, apply: () => { throw new Error("A stale edit reached the card"); } };
    const mount = () => reviews.register(one.list, taskId, cardId, websiteShots, true, editor);
    const close = mount();
    const initial = reviews.captureEdit()!;
    const hideOther = reviews.register(reviewList().list, "task_two", "run_two", [guideShot], false);
    expect(reviews.captureEdit()).toBeUndefined();
    hideOther();
    expect(initial.apply("swap")).toBe(false);
    const visible = reviews.captureEdit()!;
    one.bounds.top = 300;
    expect(visible.apply("omit-second")).toBe(false);
    expect(reviews.captureEdit()).toBeUndefined();
    one.bounds.top = 20;
    const prior = reviews.captureEdit()!;
    close();
    const unmount = mount();
    expect(prior.apply("omit-first")).toBe(false);
    const fresh = reviews.captureEdit()!;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(binding.expiresAt));
      expect(fresh.apply("swap")).toBe(false);
      expect(reviews.captureEdit()).toBeUndefined();
    } finally {
      vi.useRealTimers();
      unmount();
    }
  });

  it("restores order, omission and Undo from the card without reviving a numbered selection", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const swapped = editWebsiteShots([pair.websiteShots], "swap");
    const close = reviews.register(reviewList().list, pair.taskId, pair.cardId, swapped.at(-1)!, true);
    const previous = reviews.capture()!;
    close();
    const omitted = editWebsiteShots(swapped, "omit-second");
    reviews.save(pair.taskId, pair.cardId, omitted);

    const fresh = structuredClone(pair.websiteShots);
    const resumed = reviews.resume(pair.taskId, pair.cardId, fresh)!;
    expect(resumed.history).toEqual(omitted);
    expect(resumed.history.at(-1)![0]).toBe(fresh[1]);
    expect(reviews.capture()).toBeUndefined();
    const { draw, requests } = page();
    const html = renderToStaticMarkup(createElement(WebsitePreview, {
      block: pair, actions: { ...draw(pair).actions!, reviews }, t: (key) => CATALOGS.en[key], locale: "en",
    }));
    expect(html).toContain('data-website-preview="closed" aria-expanded="false"');
    expect(html).toContain("Preview screenshot");
    expect(html).not.toMatch(/<img|data-website-attach|data-website-retake/u);
    expect(requests).toHaveLength(0);

    const restored = editWebsiteShots(resumed.history, "undo");
    expect(restored).toEqual(swapped);
    const list = reviewList().list;
    const loading = reviews.register(list, pair.taskId, pair.cardId, restored.at(-1)!, false);
    expect(reviews.capture()).toBeUndefined();
    loading();
    const hide = reviews.register(list, pair.taskId, pair.cardId, restored.at(-1)!, true);
    const current = reviews.capture()!;
    expect(current.review.shots).toEqual(previous.review.shots);
    expect(current.review.revision).not.toBe(previous.review.revision);
    expect(previous.current()).toBe(false);
    hide();
    reviews.save(pair.taskId, pair.cardId, editWebsiteShots(restored, "undo"));
    expect(reviews.resume(pair.taskId, pair.cardId, fresh)).toBeUndefined();
  });

  it.each([false, true])("limits edits to the original task, card, ordered bindings, conversation and preview lifetime (reload: %s)", (reload) => {
    const tab = reload ? reviewTab() : undefined;
    const initial = createWebsiteReviews(binding.conversationId, tab);
    const edited = editWebsiteShots([pair.websiteShots], "omit-second");
    initial.save(pair.taskId, pair.cardId, edited);
    const reviews = reload ? createWebsiteReviews(binding.conversationId, tab) : initial;
    const { taskId, cardId, websiteShots } = pair;
    expect(reviews.resume("task_other", cardId, websiteShots)).toBeUndefined();
    expect(reviews.resume(taskId, "run_other", websiteShots)).toBeUndefined();
    expect(reviews.resume(taskId, cardId, websiteShots.toReversed())).toBeUndefined();
    const later = new Date(Date.parse(binding.expiresAt) + 60_000).toISOString();
    for (const change of [{ digest: `sha256:${"a".repeat(64)}` }, { width: 2 }, { conversationId: "conv_two" }]) {
      const changed = { ...guideShot, preview: websitePreviewSchema.parse({ ...guide, ...change }) };
      expect(reviews.resume(taskId, cardId, [overviewShot, changed])).toBeUndefined();
    }
    expect(reviews.resume(taskId, cardId, websiteShots.map(({ slot, preview }) => ({
      slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt: later }),
    })))).toBeUndefined();
    expect(createWebsiteReviews(binding.conversationId).resume(taskId, cardId, websiteShots)).toBeUndefined();
    const other = createWebsiteReviews("conv_two");
    other.save(taskId, cardId, edited);
    expect(other.resume(taskId, cardId, websiteShots)).toBeUndefined();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(binding.expiresAt) - 1);
      expect(reviews.resume(taskId, cardId, websiteShots)?.history).toEqual(edited);
      vi.advanceTimersByTime(1);
      expect(reviews.resume(taskId, cardId, websiteShots)).toBeUndefined();
      expect(createWebsiteReviews(binding.conversationId, tab).resume(taskId, cardId, websiteShots)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("freezes only slot and digest in display order and never revives a selection across a swap, Undo or reopening", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { list } = reviewList();
    const register = (shots: WebsiteShot[]) => reviews.register(list, summary.taskId, summary.cardId, shots, true);
    const close = register(pair.websiteShots);
    const initial = reviews.capture()!;
    expect(initial.current()).toBe(true);
    expect(reviews.capture(list)?.review.revision).toBe(initial.review.revision);
    close();
    const swapped = editWebsiteShots([pair.websiteShots], "swap");
    const closeSwapped = register(swapped.at(-1)!);
    const second = reviews.capture()!;
    expect(second.review).toEqual({
      version: 1, taskId: summary.taskId, cardId: summary.cardId, conversationId: binding.conversationId,
      revision: expect.any(String),
      shots: [{ slot: "section", digest: guide.digest }, { slot: "overview", digest: binding.digest }],
    });
    closeSwapped();
    const closeRestored = register(editWebsiteShots(swapped, "undo").at(-1)!);
    const restored = reviews.capture()!;
    expect(initial.current()).toBe(false);
    expect(second.current()).toBe(false);
    expect(restored.current()).toBe(true);
    closeRestored();
    expect(reviews.capture()).toBeUndefined();
    const closeReopened = register(pair.websiteShots);
    expect(restored.current()).toBe(false);
    const revisions = [initial, second, restored, reviews.capture()!].map(({ review }) => review.revision);
    expect(new Set(revisions).size).toBe(4);
    closeReopened();
  });

  it("checks the viewport synchronously and rejects a second visible preview, including one with an omitted shot", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const one = reviewList();
    const two = reviewList();
    one.bounds.top = 305;
    one.bounds.bottom = 450;
    const close = reviews.register(one.list, summary.taskId, summary.cardId, pair.websiteShots, true);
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

  it("never targets an incomplete, expired, duplicate or foreign pair", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const { list } = reviewList();
    const expired = pair.websiteShots.map(({ slot, preview }) => ({
      slot, preview: websitePreviewSchema.parse({ ...preview, expiresAt: new Date(0).toISOString() }),
    }));
    for (const shots of [
      [guideShot], [overviewShot, overviewShot], expired,
      [overviewShot, { ...guideShot, preview: websitePreviewSchema.parse({ ...guide, conversationId: "conv_other" }) }],
    ]) {
      const close = reviews.register(list, summary.taskId, summary.cardId, shots, true, {
        original: shots, apply: () => { throw new Error("Invalid preview"); },
      });
      expect(reviews.capture()).toBeUndefined();
      expect(reviews.captureEdit()).toBeUndefined();
      close();
    }
    const close = reviews.register(list, summary.taskId, summary.cardId, pair.websiteShots, false, {
      original: pair.websiteShots, apply: () => { throw new Error("Preview still loading"); },
    });
    expect(reviews.capture()).toBeUndefined();
    expect(reviews.captureEdit()).toBeUndefined();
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

describe("attaching a shared dashboard as the second screenshot", () => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
  const dashboard: WebsiteShot = {
    slot: "single",
    preview: websitePreviewSchema.parse({
      ...binding,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    }),
  };
  const { taskId, cardId, websiteShots } = pair;

  it("needs a unique, open, verified pair with matching task, conversation and deadline", () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const match = () => reviews.forDashboard(taskId, dashboard.preview);
    const mount = (shots: WebsiteShot[], ready = true) => reviews.register(reviewList().list, taskId, cardId, shots, ready);
    for (const close of [mount(websiteShots, false), mount([overviewShot]), mount([dashboard])]) {
      expect(match()).toBeUndefined();
      close();
    }
    const close = mount(websiteShots);
    const initial = match()!;
    expect(initial.first).toEqual(overviewShot);
    expect(reviews.forDashboard("task_other", dashboard.preview)).toBeUndefined();
    for (const change of [{ conversationId: "conv_other" }, { expiresAt: new Date(0).toISOString() },
      { digest: guide.digest }, { digest: binding.digest }]) {
      expect(reviews.forDashboard(taskId, websitePreviewSchema.parse({ ...dashboard.preview, ...change }))).toBeUndefined();
    }
    const duplicate = mount(websiteShots);
    expect(match()).toBeUndefined();
    duplicate();
    close();
    expect(match()).toBeUndefined();
    mount(websiteShots);
    expect(match()).not.toBe(initial);
  });

  it.each([false, true])("uploads exactly the retained first PNG and dashboard in order (swapped: %s)", async (swap) => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const shots = swap ? websiteShots.toReversed() : websiteShots;
    reviews.register(reviewList().list, taskId, cardId, shots, true);
    const source = reviews.forDashboard(taskId, dashboard.preview)!;
    let count = 0;
    const { draw, requests } = page(() => count++ === 0 ? (swap ? guideImage() : image())
      : new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "no-store" } }));
    const actions = { ...draw().actions!, reviews };
    const signal = new AbortController().signal;
    await expect(attachWebsiteShots(taskId, [shots[0]!, dashboard], () => actions, signal)).rejects.toThrow();
    expect(requests).toHaveLength(0);
    const files = await attachWebsiteShots(taskId, [dashboard], () => actions, signal, undefined, undefined, source);
    expect(files?.map((file) => file.name)).toEqual([swap ? "website-guide.png" : "website-homepage.png", "dashboard.png"]);
    expect(Buffer.from(await files![0]!.arrayBuffer())).toEqual(swap ? guidePng : png);
    expect(Buffer.from(await files![1]!.arrayBuffer()).equals(bytes)).toBe(true);
    expect(requests.map((request) => new URL(request.url).pathname.split("/").at(-1)))
      .toEqual(["website-preview", "website-preview", "attachments", "website-preview", "attachments"]);
    expect(await requests[3]!.json()).toEqual(dashboard.preview);
    expect(reviews.forDashboard(taskId, dashboard.preview)).toBe(source);
  });

  it("keeps an existing attachment and rejects a stale or unbound choice before reading", async () => {
    const reviews = createWebsiteReviews(binding.conversationId);
    const close = reviews.register(reviewList().list, taskId, cardId, websiteShots, true);
    const source = reviews.forDashboard(taskId, dashboard.preview)!;
    const { draw, requests } = page();
    const actions = { ...draw().actions!, reviews };
    const chips: AttachmentChip[] = [{ id: "chip", filename: "own.png", mime: "image/png", sizeBytes: 10, state: "checking" }];
    const attach = (current: WebsitePreviewActions, shot = dashboard) => attachWebsiteShots(taskId, [shot],
      () => current, new AbortController().signal, undefined, undefined, source);
    await expect(attach({ ...actions, chips })).rejects.toMatchObject({ code: "PREVIEW_CHANGED" });
    await expect(attach(actions, guideShot)).rejects.toMatchObject({ code: "PREVIEW_CHANGED" });
    await expect(attach({ ...actions, replying: true })).rejects.toMatchObject({ code: "PREVIEW_CHANGED" });
    close();
    await expect(attach(actions)).rejects.toMatchObject({ code: "PREVIEW_CHANGED" });
    expect(chips).toHaveLength(1);
    expect(requests).toHaveLength(0);
  });

  it.each(["revoked", "digest", "expired", "refused", "abort", "draft", "chips", "conversation", "review", "during-read"])(
    "does not store the dashboard if the first upload stalls and the selection becomes invalid (%s)", async (change) => {
      const reviews = createWebsiteReviews(binding.conversationId);
      const close = reviews.register(reviewList().list, taskId, cardId, websiteShots, true);
      const source = reviews.forDashboard(taskId, dashboard.preview)!;
      const controller = new AbortController();
      let start!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => { start = resolve; });
      const stalled = new Promise<void>((resolve) => { release = resolve; });
      let reads = 0;
      const { draw, requests } = page(() => {
        if (++reads === 1) return image();
        if (reads === 3) {
          if (change === "revoked") return new Response(null, { status: 410 });
          if (change === "digest") return guideImage();
          if (change === "during-read") reviews.composerChanged();
        }
        return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
      }, change === "refused", () => { start(); return stalled; });
      let active: WebsitePreviewActions = { ...draw().actions!, reviews };
      const batch = attachWebsiteShots(taskId, [dashboard], () => active, controller.signal,
        undefined, undefined, source);
      await started;
      expect(reads).toBe(2);
      if (change === "draft") reviews.composerChanged();
      if (change === "chips") active = { ...active, chips: [] };
      if (change === "conversation") active = { ...active, conversationId: "conv_other" };
      if (change === "review") close();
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
      expect(reads).toBe(["revoked", "digest", "during-read"].includes(change) ? 3 : 2);
    },
  );

  it.each(["draft", "chips", "reply", "conversation", "pair", "node", "revoked", "digest"])(
    "stops before either upload on a late change to %s", async (change) => {
      const reviews = createWebsiteReviews(binding.conversationId);
      const close = reviews.register(reviewList().list, taskId, cardId, websiteShots, true);
      const source = reviews.forDashboard(taskId, dashboard.preview)!;
      let reads = 0;
      const { draw, requests } = page(() => {
        if (!reads++) return image();
        if (change === "draft") reviews.composerChanged();
        if (change === "chips") actions = { ...actions, chips: [...actions.chips] };
        if (change === "reply") actions = { ...actions, replying: true };
        if (change === "conversation") actions = { ...actions, conversationId: "conv_other" };
        if (change === "node") actions = { ...actions, reviews: createWebsiteReviews(binding.conversationId) };
        if (change === "pair") {
          close();
          reviews.register(reviewList().list, taskId, cardId, websiteShots, true);
        }
        if (change === "revoked") return new Response(null, { status: 410 });
        if (change === "digest") return guideImage();
        return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
      });
      let actions: WebsitePreviewActions = { ...draw().actions!, reviews };
      await expect(attachWebsiteShots(taskId, [dashboard], () => actions, new AbortController().signal,
        undefined, undefined, source)).rejects.toThrow();
      expect(reads).toBe(2);
      expect(requests).toHaveLength(2);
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
    const history = editWebsiteShots([pair.websiteShots], "omit-second");
    const controller = new AbortController();
    const batch = attachWebsiteShots(pair.taskId, history.at(-1)!, () => actions, controller.signal,
      undefined, (submitted) => reviews.save(pair.taskId, pair.cardId, history, submitted));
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
    expect(websiteReviewState(history.at(-1)!, { overview: "ready" }, websiteShotReceipt(settled, submission.files)))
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
    const history = editWebsiteShots([pair.websiteShots], "swap");
    const files = (await attachWebsiteShots(pair.taskId, history.at(-1)!, () => actions, new AbortController().signal,
      undefined, (submitted) => reviews.save(pair.taskId, pair.cardId, history, submitted)))!;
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
      resumed.history.at(-1)!, { overview: "ready", section: "ready" }, websiteShotReceipt(retained, resumed.submitted!.files),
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
    const initial = [pair.websiteShots];
    const swapped = editWebsiteShots(initial, "swap");
    const omitted = editWebsiteShots(swapped, "omit-first");
    expect(omitted.at(-1)).toEqual([overviewShot]);
    expect(editWebsiteShots(omitted, "omit-first")).toBe(omitted);
    const restored = editWebsiteShots(omitted, "undo");
    expect(restored.at(-1)).toEqual([guideShot, overviewShot]);
    expect(editWebsiteShots(restored, "undo")).toEqual(initial);
    expect(requests).toHaveLength(0);
    const files = await attachWebsiteShots(pair.taskId, restored.at(-1)!, () => actions, new AbortController().signal);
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
    const selected = editWebsiteShots([pair.websiteShots], "omit-second").at(-1)!;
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
    await attachWebsitePreview(summary.taskId, binding, () => actions, signal);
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
      conversationId: binding.conversationId, filename: "website-screenshot.png", mime: "image/png", contentBase64: png.toString("base64"),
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
    expect(await attachWebsitePreview(summary.taskId, binding, () => ({ ...actions, chips: full }), signal)).toBeUndefined();
    expect(requests).toHaveLength(0);
    const available = { ...actions, chips: full.slice(1) };
    expect(await attachWebsitePreview(summary.taskId, binding, () => available, signal)).toBeInstanceOf(File);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/tasks/task_home/website-preview", "/attachments"]);
  });

  it("requires the matching ready chip even when addFiles resolves on upload refusal or removal", async () => {
    const { draw, requests } = page(image, true);
    const actions = draw().actions!;
    const file = (await attachWebsitePreview(summary.taskId, binding, () => actions, new AbortController().signal))!;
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
    await expect(attachWebsitePreview(summary.taskId, binding, () => actions, signal)).rejects.toMatchObject({ status });
    expect(requests).toHaveLength(2);
  });

  it("drops a successful recheck if the active conversation changed before the bytes arrived", async () => {
    const { draw, requests } = page();
    const first = draw().actions!;
    const other = draw(summary, "conv_two").actions!;
    let active = first;
    const pending = attachWebsitePreview(summary.taskId, binding, () => active, new AbortController().signal);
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
      await expect(attachWebsitePreview(summary.taskId, binding, () => actions, new AbortController().signal)).rejects.toThrow();
      expect(requests).toHaveLength(1);
    }
    await expect(page().client.websitePreview(summary.taskId, { ...binding, width: 2 }, new AbortController().signal)).rejects.toThrow();
  });
});
