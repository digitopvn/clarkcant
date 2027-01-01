import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  gitObservationBindingSchema, gitObservationResponseSchema, selectedPatchRequestSchema, selectedPatchResponseSchema, selectedPatchReviewSchema,
  type SelectedPatchResponse,
} from "@clarkcant/contracts";
import { GatewayClient, type TimelineMessage } from "../src/api.ts";
import { AgentChangesList } from "../src/agent-changes.tsx";
import { renderBlock, type BlockActions } from "../src/blocks.tsx";
import { GitObservations, GitObservationView } from "../src/git-observations.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { reviewForPreview, usePatchReview, watchPatchReview, type PatchReviewActions } from "../src/selected-patch-review.tsx";
import { useBlockActions } from "../src/use-block-actions.ts";
import { findAll } from "./block-helpers.ts";

const binding = gitObservationBindingSchema.parse({
  version: 1, conversationId: "conv_one", runId: "run_code", taskRevision: 4,
  repositoryId: "f".repeat(64), baseSha: "a".repeat(40), headSha: "b".repeat(40),
  digest: `sha256:${"c".repeat(64)}`, observedAt: "2026-12-16T08:00:00.000Z",
});
const summary = {
  type: "task-summary-card", owner: "host", taskId: "task_code", cardId: binding.runId,
  goal: "Run tests", summary: "Two tests failed.", changes: [], outcome: "failed", evidence: "not-verified",
  durationMs: 1250, updatedAt: "2026-12-16T08:00:01.250Z", gitObservations: [binding],
};
const current = {
  status: "current", digest: binding.digest, headSha: binding.headSha, observedAt: "2026-12-16T08:05:12.000Z",
};
const edited = { ...current, status: "stale", digest: `sha256:${"d".repeat(64)}` };
const committed = { ...current, status: "stale", headSha: "e".repeat(40) };
const t = (key: MessageKey) => CATALOGS.en[key];

function session(answer: unknown = current, token = "test") {
  const requests: Request[] = [];
  const client = new GatewayClient({
    baseUrl: "http://127.0.0.1:8765", token,
    fetchImpl: async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json(answer);
    },
  });
  function draw(block: Record<string, unknown> = summary, {
    active = "conv_one", displayed = active, role = "assistant", locale = "en",
  }: { active?: string; displayed?: string; role?: TimelineMessage["role"]; locale?: "en" | "vi" } = {}) {
    let actions: BlockActions = {};
    function Probe() {
      const translate = (key: MessageKey) => CATALOGS[locale][key];
      actions = useBlockActions({
        client, conversationId: active, t: translate,
        timeline: {
          conversationId: displayed, cursor: 1, instances: [], snapshots: [], pins: [], activeTaskIds: [],
          metadata: { messageCount: 1, taskCount: 1, updatedAt: summary.updatedAt },
          messages: [{ messageId: "msg_1", role, blocks: [block], createdAt: summary.updatedAt }],
        },
        applyTimeline: () => {}, setError: () => {}, send: () => {},
      });
      return renderBlock(block, 0, () => createElement("div"), actions, client, translate, locale);
    }
    const html = renderToStaticMarkup(createElement(Probe));
    return { html, action: actions.gitObservation };
  }
  return { draw, requests, client };
}

type View = ComponentProps<typeof GitObservationView>;
function view(
  result: View["result"], locale: "en" | "vi" = "en", patch?: NonNullable<View["patch"]>["state"],
  review?: Pick<View, "patchReview" | "requestReview">,
) {
  return renderToStaticMarkup(createElement(GitObservationView, {
    binding, ordinal: 1, multiple: false, result, locale, t: (key) => CATALOGS[locale][key],
    onCheck: () => { throw new Error("render must not act"); },
    ...review,
    ...(patch && { patch: { state: patch, toggle: () => { throw new Error("render must not act"); }, compare: null } }),
  }));
}

function reviewControls(review: PatchReviewActions, patch: SelectedPatchResponse) {
  let requestReview!: ReturnType<typeof usePatchReview>;
  function Probe() {
    requestReview = usePatchReview(summary.taskId, binding, review, patch.status === "available" ? patch : undefined);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return requestReview;
}

describe("checking a task’s recorded Git changes", () => {
  it("keeps the task failure and its saved observation visible without checking on render", () => {
    const { draw, requests } = session();
    const { html } = draw();
    expect(html).toContain('data-outcome="failed"');
    expect(html).toContain("Two tests failed.");
    expect(html).toContain("Base aaaaaaaaaaaa · HEAD bbbbbbbbbbbb · Diff digest cccccccccccc");
    expect(html).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(binding.observedAt)));
    expect(html).toContain('data-diff-status="idle" aria-disabled="false">Compare Git revisions</button>');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).not.toMatch(/data-git-comparison|sha256:|run_code|\/tasks\/|href=|data-readme|data-diff-keyboard|data-selected-patch/u);
    expect(draw(summary, { locale: "vi" }).html).toContain("Đối chiếu phiên bản Git");
    expect(requests).toHaveLength(0);
  });

  it("only offers the check on authenticated host replies in the displayed conversation", async () => {
    const { draw, requests } = session();
    for (const role of ["user", "tool", "system"] as const) {
      expect(draw(summary, { role }).html).not.toContain("data-git-observation");
    }
    expect(session(current, "").draw().action).toBeUndefined();
    expect(draw(summary, { active: "conv_two", displayed: "conv_one" }).action).toBeUndefined();
    const other = draw(summary, { active: "conv_two" });
    expect(other.html).not.toContain("data-git-observation");
    expect(await other.action!.read(summary.taskId, binding, new AbortController().signal)).toEqual({ status: "unavailable" });
    expect(draw().action!.contains({ ...summary })).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("rejects malformed cards, extra fields and ambiguous repository sets as a whole", () => {
    const { draw } = session();
    for (const block of [
      { ...summary, gitObservations: undefined }, { ...summary, owner: "widget" },
      { ...summary, taskId: "../other" }, { ...summary, cardId: "run_other" },
      ...[[], [binding, binding], [{ ...binding, path: "/private" }], [{ ...binding, version: 2 }],
        [{ ...binding, baseSha: "abc" }], [{ ...binding, headSha: "abc" }], [{ ...binding, observedAt: "today" }],
        ...[{ conversationId: "conv_two" }, { runId: "run_other" }, { taskRevision: 9 }].map((change) =>
          [binding, { ...binding, repositoryId: "1".repeat(64), ...change }]),
      ].map((gitObservations) => ({ ...summary, gitObservations })),
    ]) expect(draw(block).html).not.toContain("data-git-observation");
  });

  it("distinguishes repositories even with identical revisions, digests and short IDs", () => {
    const second = { ...binding, repositoryId: "f".repeat(63) + "1" };
    const { html } = session().draw({ ...summary, gitObservations: [binding, second] });
    expect(html).toContain('aria-label="Compare Git revisions · Repository 1 · ffffffffffff"');
    expect(html).toContain('aria-label="Compare Git revisions · Repository 2 · ffffffffffff"');
    expect(html.match(/data-diff-status="idle"/gu)).toHaveLength(2);
  });

  it("retires a previous result when the same message slot displays a different observation", () => {
    const { draw } = session();
    function key(block: Record<string, unknown>) {
      const actions = draw(block).action!;
      return findAll(GitObservations({ block, actions, t, locale: "en" }), "binding")[0]?.key;
    }
    const initial = key(summary);
    expect(initial).toBeTruthy();
    expect(key({ ...summary, gitObservations: [{ ...binding }] })).toBe(initial);
    expect(key({ ...summary, taskId: "task_other" })).not.toBe(initial);
    for (const change of [{ repositoryId: "1".repeat(64) }, { taskRevision: 6 }, { observedAt: current.observedAt },
      { digest: edited.digest }, { headSha: committed.headSha }, { baseSha: "1".repeat(40) }]) {
      expect(key({ ...summary, gitObservations: [{ ...binding, ...change }] })).not.toBe(initial);
    }
  });

  it("sends only the exact recorded reference on each authenticated, cancelable, uncached request", async () => {
    const { draw, requests } = session();
    const action = draw().action!;
    for (let index = 0; index < 2; index++) {
      const controller = new AbortController();
      expect(await action.read(summary.taskId, binding, controller.signal)).toEqual(current);
      const request = requests[index]!;
      expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_code/diff-status");
      expect(request.method).toBe("POST");
      expect(request.headers.get("authorization")).toBe("Bearer test");
      expect(request.cache).toBe("no-store");
      expect(request.redirect).toBe("error");
      expect(await request.json()).toEqual(binding);
      expect(request.signal.aborted).toBe(false);
      controller.abort();
      expect(request.signal.aborted).toBe(true);
    }
    await expect(action.read("../other", binding, new AbortController().signal)).rejects.toThrow();
    const untrusted = { ...binding, path: "/private" };
    await expect(action.read(summary.taskId, untrusted, new AbortController().signal)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });

  it("does not treat a contradictory or malformed answer as a match", async () => {
    const check = (answer: unknown) => session(answer).client.checkGitObservation(summary.taskId, binding, new AbortController().signal);
    for (const answer of [current, edited, committed, { status: "unavailable" }]) expect(await check(answer)).toEqual(answer);
    for (const answer of [{ ...edited, status: "current" }, { ...committed, status: "current" }, { ...current, status: "stale" }]) {
      expect(await check(answer)).toEqual({ status: "unavailable" });
    }
    for (const answer of [{ status: "current" }, { ...current, path: "/private" }, { ...edited, digest: "other" }]) {
      await expect(check(answer)).rejects.toThrow();
    }
  });

  it("dates the match and shows the new diff or changed HEAD separately from the saved one", () => {
    const matched = view(gitObservationResponseSchema.parse(current));
    expect(matched).toContain("matched the recording when checked");
    expect(matched).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(current.observedAt)));
    const dirty = gitObservationResponseSchema.parse(edited);
    expect(view(dirty)).toContain("HEAD stayed the same");
    expect(view(dirty)).toContain("New diff digest dddddddddddd");
    expect(view(dirty, "vi")).toContain("HEAD vẫn giữ nguyên");
    const moved = gitObservationResponseSchema.parse(committed);
    expect(view(moved)).toContain("HEAD bbbbbbbbbbbb");
    expect(view(moved)).toContain("HEAD eeeeeeeeeeee");
    expect(view(moved, "vi")).toContain("HEAD đã khác");
  });

  it("shows distinct hashes even if the first twelve digits of a changed diff collide", () => {
    const changed = "c".repeat(63) + "0";
    const html = view(gitObservationResponseSchema.parse({ ...edited, digest: `sha256:${changed}` }));
    expect(html).toContain("c".repeat(64));
    expect(html).toContain(changed);
  });

  it("keeps only the saved snapshot during a new check or failure and leaves the button focusable", () => {
    for (const status of ["pending", "failed", "unavailable"] as const) {
      const html = view({ status });
      expect(html).toContain("Diff digest cccccccccccc");
      expect(html).toContain(`aria-disabled="${status === "pending"}">Compare Git revisions</button>`);
      expect(html).not.toMatch(/matched|HEAD had changed|New diff digest|data-git-comparison="current"/u);
    }
  });
});

describe("inspecting the selected file against its admitted base", () => {
  const completed = { ...summary, outcome: "succeeded", evidence: "verified" };
  const observed = gitObservationResponseSchema.parse({ ...committed, digest: edited.digest, canPreviewPatch: true });
  const selected = selectedPatchRequestSchema.parse({ version: 1, binding, headSha: committed.headSha, digest: edited.digest });
  const available = {
    status: "available", headSha: selected.headSha, digest: selected.digest, observedAt: "2026-12-16T08:06:15.000Z",
    patch: "diff --git a/page.html b/page.html\n--- a/page.html\n+++ b/page.html\n@@ -1 +1 @@\n-Old\n+<img src=x onerror=alert(1)>\n",
  };

  it("explicitly opts in on a host comparison without fetching a patch or changing the original request body", async () => {
    const { draw, requests } = session(observed);
    const action = draw(completed).action!;
    function previewOf(block: Record<string, unknown>) {
      const actions = draw(block).action!;
      return findAll(GitObservations({ block, actions, t, locale: "en" }), "binding")[0]?.props.preview;
    }
    expect(previewOf(completed)).toBeTypeOf("function");
    expect(previewOf(summary)).toBeUndefined();
    expect(previewOf({ ...completed, gitObservations: [binding, { ...binding, repositoryId: "0".repeat(64) }] })).toBeUndefined();
    const signal = new AbortController().signal;
    expect(await action.read(summary.taskId, binding, signal, { includeSelectedPatch: true })).toEqual(observed);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:8765/tasks/task_code/diff-status?includeSelectedPatch=1");
    expect(await requests[0]!.json()).toEqual(binding);
    await expect(action.read(summary.taskId, binding, signal)).rejects.toThrow();
    const closed = { status: "closed" } as const;
    expect(view(observed)).not.toContain("data-selected-patch");
    expect(view(gitObservationResponseSchema.parse(edited), "en", closed)).not.toContain("data-selected-patch");
    for (const comparison of [observed, gitObservationResponseSchema.parse({ ...current, canPreviewPatch: true })]) {
      expect(view(comparison, "en", closed)).toContain('aria-expanded="false">Show current patch</button>');
      expect(view(comparison, "vi", closed)).toContain("Xem bản vá hiện tại");
      expect(view(comparison, "en", closed)).not.toContain("<pre");
    }
  });

  it("posts the original binding and both compared identifiers on an authenticated, cancelable, uncached read", async () => {
    const { draw, requests, client } = session(available);
    const controller = new AbortController();
    const { signal } = controller;
    const preview = draw(completed).action!.preview!;
    expect(await preview(summary.taskId, selected, signal)).toEqual(available);
    const request = requests[0]!;
    expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_code/selected-patch");
    expect(request.method).toBe("POST");
    expect(request.headers.get("authorization")).toBe("Bearer test");
    expect(request.cache).toBe("no-store");
    expect(request.redirect).toBe("error");
    expect(await request.json()).toEqual(selected);
    expect(request.signal.aborted).toBe(false);
    controller.abort();
    expect(request.signal.aborted).toBe(true);

    const fresh = new AbortController().signal;
    const other = draw(completed, { active: "conv_two" }).action!;
    expect(await other.preview!(summary.taskId, selected, fresh)).toEqual({ status: "unavailable" });
    const extra = { ...selected, path: "page.html" };
    await expect(preview(summary.taskId, extra, fresh)).rejects.toThrow();
    await expect(client.previewSelectedPatch("../other", selected, fresh)).rejects.toThrow();
    expect(requests).toHaveLength(1);
    const anonymous = session(available, "");
    expect(await anonymous.client.previewSelectedPatch(summary.taskId, selected, fresh)).toEqual({ status: "unavailable" });
    expect(anonymous.requests).toHaveLength(0);
  });

  it("withholds text on a changed revision, lost access, a mismatched HEAD or digest, and malformed responses", async () => {
    const read = (answer: unknown) => session(answer).client.previewSelectedPatch(summary.taskId, selected, new AbortController().signal);
    for (const status of ["changed", "unavailable"] as const) {
      expect(await read({ status })).toEqual({ status });
      const html = view(observed, "en", { status });
      expect(html).toContain(`data-selected-patch-status="${status}"`);
      expect(html).toContain(status === "changed" ? "Compare again." : "inspect the task’s working copy.");
      expect(html).toContain("Diff digest cccccccccccc");
      expect(html).not.toMatch(/<pre|data-selected-patch-open|data-selected-patch-close/u);
      expect(view(observed, "vi", { status })).toContain(status === "changed" ? "Hãy đối chiếu lại." : "kiểm tra bản sao của tác vụ.");
    }
    for (const change of [{ headSha: binding.headSha }, { digest: binding.digest }]) {
      expect(await read({ ...available, ...change })).toEqual({ status: "unavailable" });
    }
    for (const change of [{ status: "changed" }, { path: "/private" }, { patch: "" }, { patch: "ế".repeat(12_000) }]) {
      await expect(read({ ...available, ...change })).rejects.toThrow();
    }
  });

  it("offers cancellation while checking and shows only escaped, keyboard-scrollable text with the base and fresh time", () => {
    const pending = view(observed, "en", { status: "pending" });
    expect(pending).toContain('data-selected-patch-close="true" aria-expanded="true">Hide patch</button>');
    expect(pending).not.toContain("<pre");
    const patch = selectedPatchResponseSchema.parse(available);
    const html = view(observed, "en", patch);
    expect(html).toContain("Patch against base aaaaaaaaaaaa");
    expect(html).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(available.observedAt)));
    expect(html).toContain('tabindex="0" data-selected-patch="true"');
    expect(html).toContain("+&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|href=|approved|reviewed|data-diff-keyboard/u);
    expect(view(observed, "vi", patch)).toContain("Bản vá so với commit gốc aaaaaaaaaaaa");
    for (const status of ["pending", "failed", "unavailable"] as const) {
      expect(view({ status }, "en", patch)).not.toContain("data-selected-patch");
    }
  });

  it("offers review only inside an opted-in preview and sends both compared identifiers once on a press", async () => {
    const offered = { ...available, canReview: true };
    const previewSession = session(offered);
    const preview = previewSession.draw(completed).action!.preview!;
    const signal = new AbortController().signal;
    const patch = await preview(summary.taskId, selected, signal, { includeReview: true });
    expect(previewSession.requests[0]!.url).toBe("http://127.0.0.1:8765/tasks/task_code/selected-patch?includeReview=1");
    expect(await previewSession.requests[0]!.json()).toEqual(selected);
    await expect(preview(summary.taskId, selected, signal)).rejects.toThrow();
    if (patch.status !== "available") throw new Error("Expected the compared patch");

    const { draw, requests } = session({ status: "queued", workId: "work_review" });
    const review = draw(completed).action!.review!;
    const requestReview = reviewControls(review, patch);
    const controls = { requestReview };
    for (const state of [{ status: "closed" } as const, { status: "pending" } as const, selectedPatchResponseSchema.parse(available)]) {
      expect(view(observed, "en", state, controls)).not.toContain("data-patch-review-request");
    }
    expect(view(observed, "en", patch)).not.toContain("data-patch-review-request");
    expect(view({ status: "unavailable" }, "en", patch, controls)).not.toContain("data-patch-review-request");
    const html = view(observed, "en", patch, controls);
    expect(html).toContain("configured background model");
    expect(html).toContain("can’t change files");
    expect(html).toContain('aria-disabled="false">Review this patch</button>');
    expect(html).not.toContain("data-patch-review-stop");
    expect(view(observed, "vi", patch, controls)).toContain("Rà soát bản vá này");
    expect(requests).toHaveLength(0);

    await Promise.all([requestReview.start(), requestReview.start()]);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.url).toBe("http://127.0.0.1:8765/tasks/task_code/review-selected-patch");
    expect(request.method).toBe("POST");
    expect(request.cache).toBe("no-store");
    expect(request.redirect).toBe("error");
    expect(request.headers.get("authorization")).toBe("Bearer test");
    expect(await request.json()).toEqual(selected);

    const receipt = (status: typeof requestReview.status) => view(observed, "en", patch, {
      requestReview: { ...requestReview, status, showStop: true, canStop: status === "queued" },
    });
    expect(receipt("queued")).toContain('aria-disabled="true">Review this patch</button>');
    expect(receipt("queued")).toContain('aria-disabled="false">Stop review</button>');
    expect(receipt("requested")).toContain('aria-disabled="true">Stop review</button>');
    expect(receipt("requested")).toContain("The review may still be running.");
    expect(receipt("requested")).not.toContain("The review stopped.");
    expect(receipt("stopped")).toContain("The review stopped.");
    expect(receipt("already-ended")).toContain("had already ended");
    expect(receipt("stopFailed")).toContain("Couldn’t confirm the stop request");
    expect(receipt("unconfirmed")).toContain('aria-disabled="false">Check review status</button>');
    expect(receipt("checking")).toContain('aria-disabled="true">Check review status</button>');
    expect(receipt("unknown")).not.toContain("Check review status");
    for (const status of ["unknown", "unconfirmed", "checking", "requested", "running"] as const) {
      expect(receipt(status)).toContain('aria-disabled="true">Review this patch</button>');
    }
    for (const status of ["done", "failed", "interrupted", "reported", "stopped", "dequeued", "already-ended"] as const) {
      expect(receipt(status)).toContain('aria-disabled="false">Review again</button>');
    }
    expect(requests).toHaveLength(1);
  });

  it("keeps the same receipt when a patch is hidden, reopened or recomputed with a new timestamp", () => {
    const active = { status: "running", workId: "work_review", revision: selected } as const;
    const uncertain = { status: "unknown", revision: selected } as const;
    const reopened = { ...selected, observedAt: current.observedAt };
    for (const preview of [undefined, reopened]) {
      expect(reviewForPreview(active, preview)).toEqual({ status: "running", previous: false, showStop: true });
      expect(reviewForPreview(uncertain, preview)).toEqual({ status: "unknown", previous: false, showStop: false });
    }
    for (const next of [{ ...selected, digest: binding.digest }, { ...selected, headSha: binding.headSha }]) {
      expect(reviewForPreview(active, next)).toEqual({ status: "running", previous: true, showStop: true });
      expect(reviewForPreview({ ...active, status: "failed" }, next).status).toBe("idle");
      expect(reviewForPreview(uncertain, next).status).toBe("idle");
      expect(reviewForPreview(uncertain, reopened).status).toBe("unknown");
      expect(reviewForPreview({ status: "busy", revision: next }, reopened, [selected]).status).toBe("unknown");
    }
  });

  it("reads the accepted work only and stops polling after a verified terminal result", async () => {
    vi.useFakeTimers();
    const entry = { workId: "work_review", kind: "background", conversationId: binding.conversationId, state: "running" };
    const { draw, requests } = session({ work: [{ ...entry, workId: "work_other", state: "done" }, entry] });
    const review = draw(completed).action!.review!;
    const states: string[] = [];
    const stop = watchPatchReview(entry.workId, review.read, (status) => states.push(status));
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(states).toEqual(["running"]);
      expect(requests[0]!.url).toBe("http://127.0.0.1:8765/work?includeFinished=1&conversationId=conv_one&finishedWorkId=work_review");
      expect(requests[0]!.method).toBe("GET");
      expect(requests[0]!.cache).toBe("no-store");
      expect(requests[0]!.redirect).toBe("error");
      expect(requests[0]!.headers.get("authorization")).toBe("Bearer test");
      entry.state = "failed";
      await vi.advanceTimersByTimeAsync(60_000);
      expect(states).toEqual(["running", "failed"]);
      expect(requests).toHaveLength(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("never turns missing, conflicting or wrong-conversation work into an outcome", async () => {
    const entry = { workId: "work_review", kind: "background", conversationId: binding.conversationId, state: "done" };
    for (const work of [undefined, [], [entry, entry], [{ ...entry, kind: "command" }], [{ ...entry, conversationId: "conv_two" }],
      [{ ...entry, workId: "work_other" }], [{ ...entry, state: "unexpected" }]]) {
      expect(await session({ work }).client.backgroundWorkState(binding.conversationId, entry.workId, new AbortController().signal)).toBeUndefined();
    }
    vi.useFakeTimers();
    const recovered: (typeof entry)[] = [];
    const { draw, requests } = session({ work: recovered });
    const states: string[] = [];
    const stop = watchPatchReview(entry.workId, draw(completed).action!.review!.read, (status) => states.push(status));
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(states).toEqual(["unconfirmed"]);
      expect(requests).toHaveLength(3);
      stop();
      expect(requests[0]!.signal.aborted).toBe(true);
      recovered.push({ ...entry, state: "interrupted" });
      const recheck = watchPatchReview(entry.workId, draw(completed).action!.review!.read, (status) => states.push(status));
      try {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(states).toEqual(["unconfirmed", "interrupted"]);
        expect(requests).toHaveLength(4);
        expect(requests.every((request) => request.method === "GET" && request.url === requests[0]!.url)).toBe(true);
      } finally {
        recheck();
      }
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("refuses mismatched conversations, extra dispatch fields and malformed review receipts", async () => {
    const { draw, requests, client } = session();
    const other = draw(completed, { active: "conv_two" }).action!.review!;
    expect(await other.start(summary.taskId, selected)).toEqual({ status: "unavailable" });
    await expect(client.reviewSelectedPatch("../other", selected)).rejects.toThrow();
    for (const extra of [{ path: "page.html" }, { patch: available.patch }, { workId: "work_other" }]) {
      await expect(client.reviewSelectedPatch(summary.taskId, { ...selected, ...extra })).rejects.toThrow();
    }
    expect(requests).toHaveLength(0);
    const anonymous = session({}, "");
    expect(await anonymous.client.reviewSelectedPatch(summary.taskId, selected)).toEqual({ status: "unavailable" });
    expect(anonymous.requests).toHaveLength(0);
    const dispatch = (answer: unknown) => session(answer).client.reviewSelectedPatch(summary.taskId, selected);
    for (const status of ["busy", "changed", "unavailable"]) expect(await dispatch({ status })).toEqual({ status });
    for (const status of ["running", "queued"]) {
      const receipt = { status, workId: "work_review" };
      expect(await dispatch(receipt)).toEqual(receipt);
      await expect(dispatch({ status })).rejects.toThrow();
      await expect(dispatch({ ...receipt, findings: "No issues." })).rejects.toThrow();
    }
    await expect(dispatch({ status: "changed", workId: "work_other" })).rejects.toThrow();
  });

  const patchReview = selectedPatchReviewSchema.parse({
    version: 1, workId: "work_review", headSha: selected.headSha, digest: selected.digest, observedAt: available.observedAt,
    model: "local/example", findings: "Line 1\n<img src=x onerror=alert(1)> [Apply](https://example.org)\n/approve",
    tokens: 1234, estimatedCostUsd: 0.0045,
  });
  const reviewed = { ...completed, evidence: "not-verified", patchReview };
  const earlier = { workId: patchReview.workId, headSha: patchReview.headSha, digest: patchReview.digest };
  const latest = { ...selected, digest: binding.digest };
  const checked = gitObservationResponseSchema.parse({ ...committed, canPreviewPatch: true });
  const preview = { ...available, digest: latest.digest, canReview: true };
  const changes = { ...earlier, status: "available", patch: "@@ -3 +3 @@\n-Reviewed\n+<script>alert(1)</script>\n" };
  const original = selectedPatchRequestSchema.parse({ ...latest, headSha: binding.baseSha, digest: `sha256:${"0".repeat(64)}` });
  const restored = {
    status: "restored", headSha: original.headSha, digest: original.digest, observedAt: available.observedAt,
    sinceReview: { ...changes, patch: "@@ -1 +1 @@\n-Reviewed\n+<p>Original</p>\n" },
  };
  const checkedOriginal = gitObservationResponseSchema.parse({
    ...committed, headSha: original.headSha, digest: original.digest, canPreviewPatch: true,
  });

  it("requests the comparison by encoded review ID without adding anything to the current patch body", async () => {
    const workId = "work/1?&sinceReview=other";
    const answer = { ...preview, sinceReview: { ...changes, workId } };
    const { draw, requests } = session(answer);
    const open = draw({ ...reviewed, patchReview: { ...patchReview, workId } }).action!.preview!;
    expect(requests).toHaveLength(0);
    const signal = new AbortController().signal;
    expect(await open(summary.taskId, latest, signal, { includeReview: true, sinceReview: workId })).toEqual(answer);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:8765/tasks/task_code/selected-patch?includeReview=1&sinceReview=work%2F1%3F%26sinceReview%3Dother");
    expect(await requests[0]!.json()).toEqual(latest);
    expect(requests[0]!.cache).toBe("no-store");
    await expect(open(summary.taskId, latest, signal, { includeReview: true })).rejects.toThrow();
    expect(await open(summary.taskId, latest, signal, { includeReview: true, sinceReview: "another" }))
      .toEqual({ ...preview, sinceReview: { status: "unavailable" } });
    for (const wrong of [{ headSha: binding.headSha }, { digest: selected.digest }]) {
      const client = session({ ...answer, ...wrong }).client;
      expect(await client.previewSelectedPatch(summary.taskId, latest, signal, { includeReview: true, sinceReview: workId }))
        .toEqual({ status: "unavailable" });
    }
  });

  it("shows a verified reversal with a hide control and no current patch or new review", async () => {
    const { draw, requests } = session(restored);
    const actions = draw(reviewed).action!;
    const patch = await actions.preview!(summary.taskId, original, new AbortController().signal,
      { includeReview: true, sinceReview: earlier.workId });
    expect(patch).toEqual(restored);
    const requestReview = reviewControls(actions.review!, patch);
    const html = view(checkedOriginal, "en", patch, { patchReview, requestReview });
    expect(html).toContain('data-patch-review-comparison="stale"');
    expect(html).toContain('data-selected-patch-close="true" aria-expanded="true">Hide patch</button>');
    expect(html).toContain('data-selected-patch-status="restored" data-since-review-status="available"');
    expect(html).toContain('tabindex="0" data-since-review-patch="true" aria-label="Changes since this review"');
    expect(html).toContain("-Reviewed\n+&lt;p&gt;Original&lt;/p&gt;");
    expect(html).toContain("The file matched the original commit aaaaaaaaaaaa");
    expect(html).toContain("There’s no current patch to review.");
    expect(html).not.toMatch(/data-selected-patch="true"|data-patch-review-request|configured background model/u);
    expect(view(checkedOriginal, "vi", patch, { patchReview })).toContain("tệp khớp với commit gốc aaaaaaaaaaaa");
    await requestReview.start();
    expect(requests).toHaveLength(1);
  });

  it("never claims a restored file without a requested comparison matching both revisions and the review ID", async () => {
    const signal = new AbortController().signal;
    const options = { includeReview: true, sinceReview: earlier.workId } as const;
    const client = session(restored).client;
    await expect(client.previewSelectedPatch(summary.taskId, original, signal, { includeReview: true })).rejects.toThrow();
    for (const wrong of [{ headSha: binding.headSha }, { digest: binding.digest },
      { sinceReview: { ...restored.sinceReview, workId: "other" } }]) {
      expect(await session({ ...restored, ...wrong }).client.previewSelectedPatch(summary.taskId, original, signal, options))
        .toEqual({ status: "unavailable" });
    }
    const patch = selectedPatchResponseSchema.parse(restored);
    for (const html of [
      view(checkedOriginal, "en", patch), view(checked, "en", patch, { patchReview }),
      ...[{ workId: "other" }, { headSha: binding.headSha }, { digest: binding.digest },
        { headSha: original.headSha, digest: original.digest }].map((wrong) =>
        view(checkedOriginal, "en", patch, { patchReview: { ...patchReview, ...wrong } })),
    ]) {
      expect(html).toContain('data-selected-patch-status="unavailable"');
      expect(html).not.toMatch(/data-since-review|matched the original commit|-Reviewed|data-patch-review-request/u);
    }
  });

  it("keeps the literal, scrollable changes since review separate from the full patch and its review action", async () => {
    const patch = selectedPatchResponseSchema.parse({ ...preview, sinceReview: changes });
    const { draw, requests } = session({ status: "queued", workId: "work_next" });
    const requestReview = reviewControls(draw(reviewed).action!.review!, patch);
    const html = view(checked, "en", patch, { patchReview, requestReview });
    expect(html).toContain('data-patch-review-comparison="stale"');
    expect(html).toContain('data-since-review-status="available">Changes since this review');
    expect(html).toContain('tabindex="0" data-since-review-patch="true" aria-label="Changes since this review"');
    expect(html).toContain("-Reviewed\n+&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/<script|work_review/u);
    expect(html.indexOf("data-since-review-patch")).toBeLessThan(html.indexOf("Patch against base"));
    expect(html).toContain('data-selected-patch="true"');
    expect(html).toContain("only the current patch against the base commit");
    expect(html).toContain('aria-disabled="false">Review this patch</button>');
    expect(view(checked, "vi", patch, { patchReview })).toContain("Thay đổi kể từ lần rà soát này");
    for (const hidden of [
      view(checked, "en", patch), view(observed, "en", patch, { patchReview }),
      view(checked, "en", { status: "closed" }, { patchReview }), view(checked, "en", { status: "pending" }, { patchReview }),
      view(checked, "en", { status: "changed" }, { patchReview }), view({ status: "idle" }, "en", patch, { patchReview }),
    ]) expect(hidden).not.toMatch(/data-since-review|-Reviewed/u);
    expect(requests).toHaveLength(0);
    await requestReview.start();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:8765/tasks/task_code/review-selected-patch");
    expect(await requests[0]!.json()).toEqual(latest);
  });

  it("keeps the current patch when the old version is missing, expired or belongs to another review or revision", () => {
    for (const sinceReview of [undefined, { status: "unavailable" }, { ...changes, workId: "other" },
      { ...changes, digest: binding.digest }, { ...changes, headSha: binding.headSha },
      { ...earlier, status: "same", workId: "other" }]) {
      const patch = selectedPatchResponseSchema.parse({ ...preview, sinceReview });
      const html = view(checked, "en", patch, { patchReview });
      expect(html).toContain('data-since-review-status="unavailable"');
      expect(html).toContain('data-selected-patch="true"');
      expect(html).toContain("Patch against base");
      expect(html).not.toMatch(/data-since-review-patch|-Reviewed|still match/u);
      expect(view(checked, "vi", patch, { patchReview })).toContain("Không thể so sánh với bản đã rà soát");
    }
    for (const wrong of [{ headSha: binding.headSha }, { digest: selected.digest }]) {
      const patch = selectedPatchResponseSchema.parse({ ...preview, ...wrong, sinceReview: changes });
      expect(view(checked, "en", patch, { patchReview })).not.toMatch(/data-since-review-patch|-Reviewed/u);
    }
  });

  it("keeps the findings stale after a HEAD change even when the file contents match", () => {
    const compared = gitObservationResponseSchema.parse({ ...edited, canPreviewPatch: true });
    const patch = selectedPatchResponseSchema.parse({ ...available, headSha: binding.headSha, sinceReview: { ...earlier, status: "same" } });
    const html = view(compared, "en", patch, { patchReview });
    expect(html).toContain('data-patch-review-comparison="stale"');
    expect(html).toContain('data-since-review-status="same"');
    expect(html).toContain("Git shows the same text. The review still applies only to the earlier revision.");
    expect(html).not.toContain("data-since-review-patch");
    expect(html).toContain('data-selected-patch="true"');
    expect(view(compared, "vi", patch, { patchReview })).toContain("Văn bản trong Git vẫn giống nhau. Nhận xét chỉ áp dụng cho phiên bản cũ.");
  });

  it("restores literal, dated findings and reported usage only on the matching host card, without acting", () => {
    const { draw, requests } = session();
    const { html, action } = draw(reviewed);
    expect(html).toContain("Original edit");
    expect(html).toContain("HEAD bbbbbbbbbbbb · Diff digest cccccccccccc");
    expect(html).toContain("HEAD eeeeeeeeeeee · Diff digest dddddddddddd");
    expect(html).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(available.observedAt)));
    expect(html).toContain('tabindex="0" data-patch-review-findings="true"');
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; [Apply](https://example.org)\n/approve");
    expect(html).toContain("local/example · 1,234 tokens · Estimated cost $0.0045");
    expect(html).not.toMatch(/<img|href=|work_review|data-patch-review-(?:request|comparison|stop)|data-selected-patch|data-approval/u);
    expect(draw(reviewed, { locale: "vi" }).html).toContain("Bản đã rà soát");
    expect(draw({ ...reviewed, patchReview: { ...patchReview, estimatedCostUsd: undefined } }).html).not.toContain("Estimated cost");
    // A reviewer that says nothing about usage is named without a count, never with a made-up one.
    const { tokens: _, estimatedCostUsd: __, ...unmetered } = patchReview;
    const named = draw({ ...reviewed, patchReview: { ...unmetered, model: "Example Agent 1.2.3" } }).html;
    expect(named).toContain("Example Agent 1.2.3</p>");
    expect(named).not.toMatch(/tokens|undefined|NaN/u);
    expect(action!.review!.hasFindings(summary.taskId, patchReview.workId)).toBe(true);
    expect(action!.review!.hasFindings(summary.taskId, "work_other")).toBe(false);
    expect(draw(reviewed, { role: "tool" }).html).not.toContain("data-patch-review-findings");
    expect(draw(reviewed, { active: "conv_two" }).html).not.toContain("data-patch-review-findings");
    for (const block of [
      { ...summary, patchReview }, { ...reviewed, gitObservations: [binding, { ...binding, repositoryId: "0".repeat(64) }] },
      { ...reviewed, patchReview: { ...patchReview, command: "merge" } }, { ...reviewed, cardId: "run_other" },
    ]) expect(draw(block).html).not.toContain("data-patch-review-findings");
    expect(requests).toHaveLength(0);
  });

  it("checks the reviewed HEAD and digest independently from the original edit and offers the newly compared patch", () => {
    const closed = { status: "closed" } as const;
    const matched = view(observed, "en", closed, { patchReview });
    expect(matched).toContain('data-git-comparison="stale" data-patch-review-comparison="current"');
    expect(matched).toContain("matched the reviewed revision");
    expect(matched).not.toContain("HEAD had changed");
    const changedBeforePreview = view(observed, "en", { status: "changed" }, { patchReview });
    expect(changedBeforePreview).toContain("Compare again.");
    expect(changedBeforePreview).not.toContain("data-patch-review-comparison");
    for (const check of [current, edited, committed]) {
      const compared = gitObservationResponseSchema.parse({ ...check, canPreviewPatch: true });
      const html = view(compared, "en", closed, { patchReview });
      expect(html).toContain('data-patch-review-comparison="stale"');
      expect(html).toContain("These findings apply only to the reviewed revision");
      expect(html).not.toContain("matched the recording");
      expect(html).toContain("Show current patch");
      expect(view(compared, "vi", closed, { patchReview })).toContain("Nhận xét chỉ áp dụng cho bản đã rà soát");
    }
    for (const status of ["pending", "failed", "unavailable"] as const) {
      const html = view({ status }, "en", closed, { patchReview });
      expect(html).toContain("data-patch-review-findings");
      expect(html).not.toContain("data-patch-review-comparison");
    }
  });
});

describe("why a change cannot be opened or written", () => {
  const vi_ = (key: MessageKey) => CATALOGS.vi[key];
  const nothing = () => {};

  it("requests and sends the reviewed checkout separately from the source revision", async () => {
    const destination = { repositoryId: binding.repositoryId, ref: "refs/heads/main", headSha: binding.baseSha };
    const read = session({
      status: "available", project: "Atlas", branch: "main", destination, headSha: binding.headSha, digest: binding.digest,
      files: [{ path: "index.ts", change: "modified", state: "ready" }], brought: 0,
    });
    const shown = await read.client.readAgentChanges(summary.taskId, binding, new AbortController().signal);
    expect(await read.requests[0]?.json()).toEqual({ version: 2, binding });
    if (shown.status !== "available") throw new Error("Expected a preview.");
    const write = session({ status: "changed" });
    const request = { version: 2 as const, binding, destination: shown.destination, headSha: shown.headSha, digest: shown.digest, files: ["index.ts"] };
    expect(await write.client.bringAgentChanges(summary.taskId, request)).toEqual({ status: "changed" });
    expect(await write.requests[0]?.json()).toEqual({ ...request, destination });
  });

  it("says of each file why it cannot be written, and that one only got a new name", () => {
    const view = {
      status: "available" as const, project: "Atlas", headSha: binding.headSha, digest: binding.digest,
      destination: { repositoryId: binding.repositoryId, ref: null, headSha: binding.baseSha }, brought: 0, files: [
        { path: "old.ts", change: "deleted" as const, state: "ready" as const, renamedTo: "new.ts" },
        { path: "new.ts", change: "added" as const, state: "ready" as const, renamedFrom: "old.ts" },
        { path: "vendor/x.txt", change: "added" as const, state: "unsupported" as const, why: "repository" as const },
      ],
    };
    const html = renderToStaticMarkup(createElement(AgentChangesList, {
      view, left: new Set<string>(), moving: undefined, outcome: undefined, t: vi_, onToggle: nothing, onChoose: nothing, onMove: nothing,
    }));
    expect(html).toContain("chỉ đổi tên, nay là new.ts");
    expect(html).toContain("chỉ đổi tên, trước đây là old.ts");
    expect(html).toContain("Thêm mới · nằm trong một kho Git khác bên trong dự án");
    expect(html).toContain("commit aaaaaaaaaaaa, hiện không ở nhánh nào");
  });

  it("says why the comparison is unavailable when another repository lies in the copy", () => {
    for (const locale of ["en", "vi"] as const) {
      const html = renderToStaticMarkup(createElement(GitObservationView, {
        binding, ordinal: 1, multiple: false, onCheck: nothing, locale, t: (key: MessageKey) => CATALOGS[locale][key],
        result: gitObservationResponseSchema.parse({ status: "unavailable", why: "repository" }),
      }));
      expect(html).toContain(CATALOGS[locale]["blocks.git.repository-inside"]);
    }
  });

  it("accepts the reasons a patch cannot be opened, each with its own words", () => {
    for (const why of ["repository", "staged", "too-large", "not-text"] as const) {
      expect(selectedPatchResponseSchema.parse({ status: "unavailable", why })).toEqual({ status: "unavailable", why });
      expect(CATALOGS.vi[`blocks.selectedPatch.why.${why}`]).not.toBe(CATALOGS.en[`blocks.selectedPatch.why.${why}`]);
    }
  });
});
