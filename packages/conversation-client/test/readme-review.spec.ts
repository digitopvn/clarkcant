import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { digestSchema, readmeReviewBindingSchema, readmeReviewResponseSchema } from "@clarkcant/contracts";
import { GatewayClient, type TimelineMessage } from "../src/api.ts";
import { type BlockActions, CodeDiffCardBlock, ReadmeReviewView, TaskSummaryCardBlock, renderBlock } from "../src/blocks.tsx";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { reviewedImages } from "../src/readme-preview.tsx";
import { TimelineMessageRow } from "../src/TimelineMessageRow.tsx";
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

function view(review: ComponentProps<typeof ReadmeReviewView>["review"], locale: "en" | "vi" = "en") {
  return renderToStaticMarkup(createElement(ReadmeReviewView, {
    review, locale, t: (key) => CATALOGS[locale][key], onPress: () => { throw new Error("render must not act"); },
    onPreview: () => { throw new Error("render must not read images"); },
  }));
}

describe("reviewing a recorded README draft", () => {
  it("discloses the saved checkout only with its verified host result and keeps other recovery messages visible", () => {
    const { draw, client, requests } = session();
    const { actions } = draw(summary);
    const folder = { type: "text", format: "plain", content: "/work/<draft>/task_draft", streaming: false };
    const branch = { ...folder, content: "clarkcant/task-task_draft" };
    function row(blocks: TimelineMessage["blocks"], locale: "vi" | "en" = "en", extra: Partial<TimelineMessage> = {}) {
      const t = (key: MessageKey) => CATALOGS[locale][key];
      return renderToStaticMarkup(createElement(LocaleProvider, {
        value: { t, locale, setLocale: () => undefined },
        children: createElement(TimelineMessageRow, {
          message: { messageId: `msg_${"a".repeat(64)}`, role: "assistant", blocks, createdAt: summary.updatedAt, ...extra },
          index: 0, client, blockActions: actions, settled: true, renderSurface: () => createElement("div"),
        }),
      }));
    }
    for (const locale of ["en", "vi"] as const) {
      const html = row([summary, folder, branch], locale);
      const [visible, details] = html.split("<details");
      expect(visible).toContain('data-readme-review="idle"');
      expect(visible).not.toContain("task_draft");
      expect(details).toContain(`<summary>${locale === "vi" ? "Vị trí bản nháp README" : "README draft location"}</summary>`);
      expect(details).not.toMatch(/ open=|href=|<draft>/u);
      expect(details).toContain("<code>/work/&lt;draft&gt;/task_draft</code>");
      expect(details).toContain(`<code>${branch.content}</code>`);
    }
    const warning = { ...folder, content: "Inspect the saved work after a conflict." };
    for (const changed of [
      { owner: "widget" }, { outcome: "failed" }, { outcome: "cancelled" },
      { evidence: "contradicted" }, { evidence: "not-verified" }, { readmeReview: undefined },
      { cardId: "run_other" }, { readmeReview: { ...binding, conversationId: "conv_other" } },
    ]) {
      const html = row([{ ...summary, ...changed }, warning, branch]);
      expect(html).toContain(warning.content);
      expect(html).not.toContain("<details");
    }
    for (const html of [
      row([warning]), row([summary, warning]), row([summary, folder, branch, warning]),
      row([summary, { ...warning, streaming: true }, branch]),
      row([summary, warning, branch], "en", { role: "user" }),
      row([summary, warning, branch], "en", { messageId: "msg_other" }),
    ]) {
      expect(html).toContain(warning.content);
      expect(html).not.toContain("<details");
    }
    expect(requests).toHaveLength(0);
  });

  it("offers a keyboard button in the matching conversation without fetching or embedding the draft", () => {
    const { draw, requests } = session();
    const { html } = draw(summary);
    expect(html).toContain('data-readme-review="idle" aria-disabled="false">Review README changes</button>');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).not.toMatch(/data-readme-undo|data-readme-preview|code-diff|sha256:|run_draft|\/tasks\/|href=/u);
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
    expect(await other.actions.readmeReview?.preview?.(summary.taskId, binding, new AbortController().signal)).toBeUndefined();
    expect(await other.actions.readmeReview?.undo(summary.taskId, binding)).toEqual({ status: "unavailable" });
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
      expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_draft/readme-review?includeGitObservation=1");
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

  it("only offers the saved Git reference for this draft and this exact review", async () => {
    const git = { ...binding, repositoryId: "a".repeat(64), baseSha: current.baseSha,
      headSha: current.baseSha, observedAt: summary.updatedAt };
    const read = (gitObservation: unknown) => session({ status: "stale", digest: binding.digest, gitObservation })
      .client.reviewReadme(summary.taskId, binding);
    expect(await read(git)).toEqual({ status: "stale", digest: binding.digest, gitObservation: git });
    for (const change of [
      { conversationId: "conv_two" }, { runId: "run_other" }, { taskRevision: 5 },
      { digest: `sha256:${"c".repeat(64)}` }, { baseSha: "c".repeat(40) },
    ]) expect(await read({ ...git, ...change })).toEqual({ status: "unavailable" });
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

  it.each([
    ["en", "at the last README check", "Comparing Git revisions doesn’t update this result",
      "Check README again to see if preview and Undo are available"],
    ["vi", "Lần kiểm tra README gần nhất", "Đối chiếu Git không cập nhật kết quả này",
      "Kiểm tra lại README để biết có thể xem trước ảnh hoặc hoàn tác hay không"],
  ] as const)("dates the mismatch to the README check and explains how to recheck in %s", (locale, when, scope, next) => {
    const html = view({ status: "stale", digest: binding.digest }, locale);
    expect(html).toContain(when);
    expect(html).toContain("(aaaaaaaaaaaa)");
    expect(html).toContain(scope);
    expect(html).toContain(next);
    expect(html).not.toMatch(/data-readme-undo|data-readme-preview|data-diff-keyboard|code-diff/u);
  });

  it("offers a closed preview only for the complete current review and keeps the diff and Undo available", () => {
    const review = readmeReviewResponseSchema.parse({ ...current, undoAvailable: true });
    const english = view(review);
    expect(english).toContain('data-readme-preview="closed" aria-expanded="false">Preview README images</button>');
    expect(english).toContain('data-readme-undo="true"');
    expect(english).toContain('data-diff-keyboard="true"');
    expect(english).not.toMatch(/<img|blob:|\/attachments\//u);
    expect(view(review, "vi")).toContain('aria-expanded="false">Xem trước ảnh trong README</button>');
    expect(view(readmeReviewResponseSchema.parse(current))).toContain('data-readme-preview="closed"');
    for (const card of [
      { ...current.card, truncated: true },
      { ...current.card, files: current.card.files.slice(0, 1) },
    ]) expect(view(readmeReviewResponseSchema.parse({ ...current, card }))).not.toContain("data-readme-preview");
  });

  it("retains only the fresh text and Undo when a second review confirms the edit but its images are unavailable", () => {
    const review = readmeReviewResponseSchema.parse({ ...current, undoAvailable: true });
    const html = view({ ...review, previewUnavailable: true });
    expect(html).toContain("verify the draft images");
    expect(html).toContain('data-readme-undo="true"');
    expect(html).toContain('data-diff-keyboard="true"');
    expect(html).not.toContain("data-readme-preview");
    expect(view({ status: "stale", digest: binding.digest })).not.toMatch(/data-readme-undo|data-readme-preview|code-diff/u);
  });

  it("sends a fresh cancelable request for each preview and stops before reading images when unavailable", async () => {
    const { draw, requests } = session({ version: 1, status: "unavailable" });
    const preview = draw(summary).actions.readmeReview!.preview!;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const result = preview(summary.taskId, binding, controller.signal);
      expect(requests).toHaveLength(attempt);
      const request = requests.at(-1)!;
      expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_draft/readme-preview");
      expect(request.method).toBe("POST");
      expect(request.cache).toBe("no-store");
      expect(request.headers.get("authorization")).toBe("Bearer test");
      expect(await request.json()).toEqual(binding);
      expect(await result).toBeUndefined();
      expect(request.signal.aborted).toBe(false);
      controller.abort();
      expect(request.signal.aborted).toBe(true);
    }
    expect(requests).toHaveLength(2);
  });

  it("accepts only the complete gallery in the order of the reviewed PNG paths and for the same diff", () => {
    const review = readmeReviewResponseSchema.parse({
      ...current,
      card: { ...current.card, files: [...current.card.files, { path: "guide.png", additions: 0, deletions: 0, hunks: [] }] },
    });
    if (review.status !== "current") throw new Error("missing review snapshot");
    const png = (data: string) => new Blob([Buffer.from(data, "base64")], { type: "image/png" });
    const images = [
      { path: "images/screen.png", alt: "Trang chủ",
        blob: png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=") },
      { path: "guide.png", alt: "Getting started",
        blob: png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==") },
    ];
    const answer = { digest: binding.digest, images };
    expect(reviewedImages(review, answer)).toEqual(images);
    expect(reviewedImages({ ...review, card: { ...review.card, truncated: true } }, answer)).toBeUndefined();
    expect(reviewedImages({ ...review, digest: digestSchema.parse(`sha256:${"b".repeat(64)}`) }, answer)).toBeUndefined();
    expect(reviewedImages(review, undefined)).toBeUndefined();
    for (const changed of [[], images.slice(1), [...images].reverse(), [images[0]!, images[0]!], [...images, ...images]]) {
      expect(reviewedImages(review, { ...answer, images: changed })).toBeUndefined();
    }
  });

  it("accepts a draft of two READMEs, and a picture the repository had already only when the README names it", () => {
    const readme = (path: string) => ({
      path, additions: 2, deletions: 0,
      hunks: [{ header: "@@ -2,0 +3,2 @@", lines: [{ kind: "add", text: "![Map](.github/assets/map.png)" }, { kind: "add", text: "![Start](docs/start.png)" }] }],
    });
    const review = readmeReviewResponseSchema.parse({
      ...current,
      card: { ...current.card, files: [readme("packages/web/README.md"), readme("packages/web/README.vi.md"), { path: ".github/assets/map.png", additions: 0, deletions: 0, hunks: [] }] },
    });
    if (review.status !== "current") throw new Error("missing review snapshot");
    const shown = (...paths: string[]) => reviewedImages(review, { digest: binding.digest, images: paths.map((path) => ({ path, alt: "Map", blob: new Blob() })) })?.map(({ path }) => path);
    expect(shown(".github/assets/map.png", "docs/start.png")).toEqual([".github/assets/map.png", "docs/start.png"]);
    expect(shown(".github/assets/map.png")).toEqual([".github/assets/map.png"]);
    expect(shown("docs/start.png")).toBeUndefined();
    expect(shown(".github/assets/map.png", "docs/other.png")).toBeUndefined();
  });

  it("shows the pictures when only the second README of a draft gets one the repository had already", () => {
    const readme = (path: string, ...pictures: string[]) => ({
      path, additions: pictures.length, deletions: 0,
      hunks: [{ header: `@@ -2,0 +3,${String(pictures.length)} @@`, lines: pictures.map((picture) => ({ kind: "add", text: `![Map](${picture})` })) }],
    });
    const review = readmeReviewResponseSchema.parse({
      ...current,
      card: { ...current.card, files: [readme("README.md", "new.png"), readme("README.vi.md", "old.png", "new.png"), { path: "new.png", additions: 0, deletions: 0, hunks: [] }] },
    });
    if (review.status !== "current") throw new Error("missing review snapshot");
    const images = ["new.png", "old.png"].map((path) => ({ path, alt: "Map", blob: new Blob() }));
    expect(reviewedImages(review, { digest: binding.digest, images })).toEqual(images);
  });

  it("offers Undo only for an explicitly reversible, current draft in both languages", () => {
    for (const draft of [current, { ...current, undoAvailable: false }]) {
      const html = view(readmeReviewResponseSchema.parse(draft));
      expect(html).toContain("data-diff-keyboard");
      expect(html).not.toContain("data-readme-undo");
    }
    const reversible = readmeReviewResponseSchema.parse({ ...current, undoAvailable: true });
    expect(view(reversible)).toContain('data-readme-undo="true">Undo edit in the separate checkout</button>');
    expect(view(reversible, "vi")).toContain('data-readme-undo="true">Hoàn tác chỉnh sửa trong bản sao riêng</button>');
  });

  it.each([
    ["en", "Undo was requested for the edit in the separate checkout.", "Check README again", "to see the result."],
    ["vi", "Đã yêu cầu hoàn tác chỉnh sửa trong bản sao riêng.", "Kiểm tra lại README", "để xem kết quả."],
  ] as const)("shows the Undo request as a receipt and leaves only a recheck in %s", (locale, receipt, check, result) => {
    const html = view({ status: "undoing", digest: binding.digest }, locale);
    expect(html).toContain(`${receipt} ${check} ${result}`);
    expect(html).toContain(`data-readme-review="undoing" aria-disabled="false">${check}</button>`);
    expect(html).not.toContain("data-readme-undo");
  });

  it("clears the diff on press and lets the person check an unconfirmed result without resending Undo", () => {
    expect(view({ status: "sending" })).toContain('data-readme-review="sending" aria-disabled="true"');
    for (const review of [
      { status: "sending" }, { status: "unknown" }, { status: "failed" }, { status: "unavailable" },
      { status: "undoing", digest: binding.digest }, { status: "stale", digest: binding.digest },
      { status: "undone", digest: binding.digest },
    ] as const) {
      const html = view(review);
      expect(html).not.toMatch(/data-readme-undo|data-readme-preview|data-diff-keyboard|Previous line|No files were changed/u);
      if (review.status !== "sending") expect(html).toContain('aria-disabled="false">Check README again</button>');
      expect(html.includes("Restored the README")).toBe(review.status === "undone");
      expect(view(review, "vi").includes("Đã khôi phục README")).toBe(review.status === "undone");
    }
    expect(view({ status: "undoing", digest: binding.digest })).toContain('data-surface-phase="pending"');
    expect(view({ status: "unknown" })).toContain("Couldn’t confirm the undo.");
  });

  it("posts only the original binding for Undo and accepts the same outcomes on recheck", async () => {
    for (const answer of [
      { status: "undoing", digest: binding.digest }, { status: "undone", digest: binding.digest },
      { status: "stale", digest: binding.digest }, { status: "unavailable" },
    ]) {
      const { draw, requests } = session(answer);
      const action = draw(summary).actions.readmeReview!;
      expect(await action.undo(summary.taskId, binding)).toEqual(answer);
      expect(await action.read(summary.taskId, binding)).toEqual(answer);
      expect(requests.map((request) => request.url)).toEqual([
        "http://127.0.0.1:8765/tasks/task_draft/readme-undo",
        "http://127.0.0.1:8765/tasks/task_draft/readme-review?includeGitObservation=1",
      ]);
      for (const request of requests) {
        expect(request.method).toBe("POST");
        expect(request.headers.get("authorization")).toBe("Bearer test");
        expect(await request.json()).toEqual(binding);
      }
    }
  });

  it("never reports a different or malformed edit as undone", async () => {
    const other = session({ status: "undone", digest: `sha256:${"d".repeat(64)}` });
    expect(await other.client.undoReadme(summary.taskId, binding)).toEqual({ status: "unavailable" });
    expect(await other.client.reviewReadme(summary.taskId, binding)).toEqual({ status: "unavailable" });
    for (const answer of [current, { status: "undone" }, { status: "undone", digest: binding.digest, path: "/private" }]) {
      await expect(session(answer).client.undoReadme(summary.taskId, binding)).rejects.toThrow();
    }
  });
});
