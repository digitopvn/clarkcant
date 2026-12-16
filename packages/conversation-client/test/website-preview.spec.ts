import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ATTACHMENT_LIMITS } from "@clarkcant/contracts";
import { GatewayClient } from "../src/api.ts";
import { attachmentReducer, type AttachmentChip } from "../src/attachments.ts";
import { renderBlock } from "../src/blocks.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { useAttachmentComposer } from "../src/use-attachment-composer.ts";
import { useBlockActions } from "../src/use-block-actions.ts";
import { attachWebsitePreview, websiteAttachmentState, type WebsitePreviewActions } from "../src/website-preview.tsx";
import { websitePreviewSchema } from "../src/website-preview-bytes.ts";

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

function page(reply: () => Response | Promise<Response> = image, refuseUpload = false) {
  const requests: Request[] = [];
  const client = new GatewayClient({
    baseUrl: "http://127.0.0.1:8765", token: "test",
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      if (new URL(request.url).pathname === "/attachments") {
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
