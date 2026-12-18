import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  gitObservationBindingSchema, gitObservationResponseSchema, selectedPatchRequestSchema, selectedPatchResponseSchema,
} from "@clarkcant/contracts";
import { GatewayClient, type TimelineMessage } from "../src/api.ts";
import { renderBlock, type BlockActions } from "../src/blocks.tsx";
import { GitObservations, GitObservationView } from "../src/git-observations.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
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
function view(result: View["result"], locale: "en" | "vi" = "en", patch?: NonNullable<View["patch"]>["state"]) {
  return renderToStaticMarkup(createElement(GitObservationView, {
    binding, ordinal: 1, multiple: false, result, locale, t: (key) => CATALOGS[locale][key],
    onCheck: () => { throw new Error("render must not act"); },
    ...(patch && { patch: { state: patch, toggle: () => { throw new Error("render must not act"); }, compare: null } }),
  }));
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
    expect(html).toContain("Selected file against base aaaaaaaaaaaa");
    expect(html).toContain(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(available.observedAt)));
    expect(html).toContain('tabindex="0" data-selected-patch="true"');
    expect(html).toContain("+&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|href=|approved|reviewed|data-diff-keyboard/u);
    expect(view(observed, "vi", patch)).toContain("Tệp đã chọn so với commit gốc aaaaaaaaaaaa");
    for (const status of ["pending", "failed", "unavailable"] as const) {
      expect(view({ status }, "en", patch)).not.toContain("data-selected-patch");
    }
  });
});
