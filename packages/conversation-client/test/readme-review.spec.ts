import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { readmeReviewBindingSchema } from "@clarkcant/contracts";
import { GatewayClient } from "../src/api.ts";
import { type BlockActions, CodeDiffCardBlock, TaskSummaryCardBlock, renderBlock } from "../src/blocks.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { useBlockActions } from "../src/use-block-actions.ts";
import { findAll } from "./block-helpers.ts";

const binding = readmeReviewBindingSchema.parse({
  version: 1, conversationId: "conv_one", runId: "run_draft", taskRevision: 4, digest: `sha256:${"a".repeat(64)}`,
});
const summary = {
  type: "task-summary-card", owner: "host", taskId: "task_draft", cardId: binding.runId,
  goal: "README", summary: "Added one image.", changes: [], outcome: "succeeded", evidence: "verified",
  durationMs: 1250, updatedAt: "2026-12-16T08:00:00.000Z", readmeReview: binding,
};
const current = {
  status: "current", digest: binding.digest, baseSha: "b".repeat(40),
  card: {
    type: "code-diff-card", owner: "host", cardId: binding.runId, summary: "README",
    updatedAt: "2026-12-16T08:05:00.000Z", truncated: false,
    files: [{
      path: "README.md", additions: 1, deletions: 1,
      hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [
        { kind: "context", text: "# Project" },
        { kind: "remove", text: "Previous line" },
        { kind: "add", text: "<img src=x onerror=alert(1)>" },
      ] }],
    }, { path: "images/screen.png", additions: 0, deletions: 0, hunks: [] }],
  },
};

function session(answer: unknown = current) {
  const requests: Request[] = [];
  const client = new GatewayClient({
    baseUrl: "http://127.0.0.1:8765",
    token: "test",
    fetchImpl: async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json(answer);
    },
  });
  // Use the same conversation and timeline gate as the transcript, including the gap while switching rooms.
  function draw(block: Record<string, unknown>, active = "conv_one", displayed = active, locale: "en" | "vi" = "en") {
    let actions: BlockActions = {};
    function Probe() {
      const t = (key: MessageKey) => CATALOGS[locale][key];
      actions = useBlockActions({
        client, conversationId: active, t,
        timeline: {
          conversationId: displayed, cursor: 1, instances: [], snapshots: [], pins: [], activeTaskIds: [],
          metadata: { messageCount: 1, taskCount: 1, updatedAt: summary.updatedAt },
          messages: [{ messageId: "msg_1", role: "assistant", blocks: [block], createdAt: summary.updatedAt }],
        },
        applyTimeline: () => {}, setError: () => {}, send: () => {},
      });
      return renderBlock(block, 0, () => createElement("div"), actions, client, t, locale);
    }
    const html = renderToStaticMarkup(createElement(Probe));
    return { html, actions };
  }
  return { draw, client, requests };
}

describe("reviewing a recorded README draft", () => {
  it("offers a keyboard button in the matching conversation without fetching or embedding the draft", () => {
    const { draw, requests } = session();
    const { html } = draw(summary);
    expect(html).toContain('data-readme-review="idle" aria-disabled="false">Review README changes</button>');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).not.toMatch(/code-diff|sha256:|run_draft|\/tasks\/|href=/u);
    expect(draw(summary, "conv_one", "conv_one", "vi").html).toContain("Xem thay đổi trong README");
    expect(requests).toHaveLength(0);
  });

  it("withholds the action from history without a binding, other owners, malformed cards and different rooms", async () => {
    const { draw, requests } = session();
    for (const card of [
      { ...summary, readmeReview: undefined },
      { ...summary, owner: "widget" },
      { ...summary, taskId: "../other" },
      { ...summary, readmeReview: { ...binding, path: "/private" } },
      { ...summary, readmeReview: { ...binding, version: 2 } },
    ]) expect(draw(card).html).not.toContain("data-readme-review");
    expect(draw(summary, "conv_two", "conv_one").actions.readmeReview).toBeUndefined();
    const other = draw(summary, "conv_two");
    expect(other.html).not.toContain("data-readme-review");
    expect(await other.actions.readmeReview?.read(summary.taskId, binding)).toEqual({ status: "unavailable" });
    expect(requests).toHaveLength(0);
  });

  it("replaces the snapshot component when the recorded draft changes in the same message slot", () => {
    const { actions } = session().draw(summary);
    const key = (block: Record<string, unknown>) => findAll(TaskSummaryCardBlock({ block, actions }), "binding")[0]?.key;
    const initial = key(summary);
    expect(initial).toBeTruthy();
    expect(key({ ...summary, readmeReview: { ...binding } })).toBe(initial);
    for (const change of [
      { cardId: "card_other" }, { taskId: "task_other" },
      { readmeReview: { ...binding, runId: "run_other" } },
      { readmeReview: { ...binding, taskRevision: 5 } },
      { readmeReview: { ...binding, digest: `sha256:${"c".repeat(64)}` } },
    ]) expect(key({ ...summary, ...change })).not.toBe(initial);
  });

  it("posts exactly the recorded binding with host authentication on every check and treats added markup as text", async () => {
    const { draw, requests } = session();
    const action = draw(summary).actions.readmeReview!;
    const result = await action.read(summary.taskId, binding);
    expect(result).toEqual(current);
    await action.read(summary.taskId, binding);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_draft/readme-review");
      expect(request.method).toBe("POST");
      expect(request.headers.get("authorization")).toBe("Bearer test");
      expect(await request.json()).toEqual(binding);
    }
    if (result.status !== "current") throw new Error("missing review snapshot");
    const html = renderToStaticMarkup(createElement(CodeDiffCardBlock, { block: result.card, snapshotOnly: true }));
    expect(html).toContain('data-diff-keyboard="true"');
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|open-in-editor|<button/u);
  });

  it.each([
    ["en", "Added line.", "Removed line.", "Created"],
    ["vi", "Dòng đã thêm.", "Dòng đã xóa.", "Đã tạo"],
  ] as const)("names each changed line and the newly created image in %s", (locale, added, removed, created) => {
    const t = (key: MessageKey) => CATALOGS[locale][key];
    const html = renderToStaticMarkup(createElement(CodeDiffCardBlock, { block: current.card, snapshotOnly: true, t }));
    expect(html.match(/class="cc-sr-only"/gu)).toHaveLength(2);
    expect(html).toContain(`>${removed} </span><code>Previous line</code>`);
    expect(html).toContain(`>${added} </span><code>&lt;img`);
    expect(html).toContain(`<code>images/screen.png</code><span class="cc-freshness">${created}</span>`);
    expect(html).not.toMatch(/data-diff-(?:additions|deletions)="0"|\+0|−0/u);
  });

  it("shows no patch for a mismatched digest, stale result, unavailable draft or malformed answer", async () => {
    const other = { ...current, digest: `sha256:${"d".repeat(64)}` };
    expect(await session(other).client.reviewReadme(summary.taskId, binding)).toEqual({ status: "unavailable" });
    for (const answer of [{ status: "stale", digest: binding.digest }, { status: "unavailable" }]) {
      expect(await session(answer).client.reviewReadme(summary.taskId, binding)).toEqual(answer);
    }
    const untrusted = { ...current, card: { ...current.card, owner: "widget" } };
    await expect(session(untrusted).client.reviewReadme(summary.taskId, binding)).rejects.toThrow();
    await expect(session({ ...current, status: "stale" }).client.reviewReadme(summary.taskId, binding)).rejects.toThrow();
  });
});
