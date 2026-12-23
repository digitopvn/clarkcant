import { messageIdSchema, voiceProgressSchema, type VoiceProgress } from "@clarkcant/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConversationLiveReplyRow } from "../src/ConversationLiveReplyRow.tsx";
import { applyLiveEvent, applyVoiceProgress, visibleVoiceReply, type LiveSegment } from "../src/live-reply.ts";

/**
 * A reply that is arriving.
 *
 * The failure this guards against is quiet: a tool that starts and whose end is never matched leaves a
 * spinner turning forever in the interface, and nothing about the code that produced it looks wrong.
 * The reducer is pure for exactly this reason — the pairing is arithmetic, so it can be asked directly.
 */

function kinds(segments: readonly LiveSegment[]): string[] {
  return segments.map((segment) => (segment.kind === "tool" ? `tool:${String(segment.block.status)}` : segment.kind));
}

describe("a spoken reply in Chat", () => {
  const frame = (event: VoiceProgress["event"], turnId = "msg_words") => voiceProgressSchema.parse({
    type: "voice-progress", version: 1, conversationId: "conv_chat", turnId, event,
  });

  it("drops speculative steps only when this active request is revised", () => {
    let reply = applyVoiceProgress(undefined, frame({ type: "begin" }));
    reply = applyVoiceProgress(reply, frame({ type: "reasoning-delta", text: "First destination" }));
    expect(applyVoiceProgress(reply, frame({ type: "revised" }, "msg_other"))).toBe(reply);
    expect(applyVoiceProgress(reply, frame({ type: "revised" }))).toEqual({ turnId: "msg_words", segments: [] });
    const done = applyVoiceProgress(reply, frame({ type: "end", messageId: messageIdSchema.parse("msg_end") }));
    expect(applyVoiceProgress(done, frame({ type: "revised" }))).toBe(done);
  });

  it("shows thinking only upon acceptance and keeps the live steps in order until storage", () => {
    let reply = applyVoiceProgress(undefined, frame({ type: "begin" }));
    expect(reply).toEqual({ turnId: "msg_words", segments: [] });
    reply = applyVoiceProgress(reply, frame({ type: "text-delta", text: "Checking." }));
    reply = applyVoiceProgress(reply, frame({ type: "reasoning-delta", text: "Read the file" }));
    reply = applyVoiceProgress(reply, frame({ type: "tool-start", toolCallId: "read", name: "read", label: "Read", args: {} }));
    expect(kinds(reply!.segments)).toEqual(["text", "reasoning", "tool:running"]);
    reply = applyVoiceProgress(reply, frame({ type: "tool-end", toolCallId: "read", status: "failed", result: "Missing" }));
    reply = applyVoiceProgress(reply, frame({ type: "text-delta", text: "File not found." }));
    expect(kinds(reply!.segments)).toEqual(["text", "reasoning", "tool:failed", "text"]);
    expect(reply!.segments[2]).toMatchObject({ block: { result: "Missing" } });
    const messageId = messageIdSchema.parse("msg_answer");
    const settled = applyVoiceProgress(reply, frame({ type: "end", messageId }));
    expect(settled).toEqual({ ...reply, messageId });
    const unrelated = { role: "assistant" as const, messageId: "msg_other", blocks: [], createdAt: "2026-12-20T00:00:00Z" };
    expect(visibleVoiceReply(settled, [])).toBe(settled);
    expect(visibleVoiceReply(settled, [unrelated])).toBe(settled);
    expect(visibleVoiceReply(settled, [{ ...unrelated, messageId }, unrelated])).toBeUndefined();
    expect(applyVoiceProgress(settled, frame({ type: "text-delta", text: "late" }))).toBe(settled);
    expect(applyVoiceProgress(settled, frame({ type: "begin" }))).toBe(settled);
    expect(applyVoiceProgress(settled, frame({ type: "begin" }, "msg_next"))).toEqual({ turnId: "msg_next", segments: [] });
  });

  it("leaves no spinner during a failed or delayed read of an interrupted reply", () => {
    const begin = applyVoiceProgress(undefined, frame({ type: "begin" }));
    const end = frame({ type: "end", messageId: messageIdSchema.parse("msg_stopped") });
    expect(visibleVoiceReply(applyVoiceProgress(begin, end), [])).toBeUndefined();
    const text = applyVoiceProgress(begin, frame({ type: "text-delta", text: "Checking." }));
    const running = applyVoiceProgress(text, frame({ type: "tool-start", toolCallId: "read", name: "read", label: "Read", args: {} }));
    expect(visibleVoiceReply(applyVoiceProgress(running, end), [])?.segments).toEqual(text?.segments);
  });

  it("keeps the last visible content still while waiting for the saved row", () => {
    for (const kind of ["text", "reasoning"] as const) {
      const live = [{ kind, text: "Checking." }];
      const streaming = renderToStaticMarkup(createElement(ConversationLiveReplyRow, { live }));
      expect(streaming).toContain('data-live="true"');
      expect(streaming).toContain(kind === "text" ? 'data-streaming="true"' : 'data-writing="true"');
      const stopped = renderToStaticMarkup(createElement(ConversationLiveReplyRow, { live, settled: true }));
      expect(stopped).toContain("Checking.");
      expect(stopped).not.toMatch(/data-(live|streaming|writing|thinking)="true"/u);
    }
  });

  it("drops failed turns and ignores orphaned events, repeated starts and late events from a previous turn", () => {
    const late = frame({ type: "text-delta", text: "stale" });
    expect(applyVoiceProgress(undefined, late)).toBeUndefined();
    const first = applyVoiceProgress(undefined, frame({ type: "begin" }));
    const ended = applyVoiceProgress(first, frame({ type: "end" }));
    expect(ended).toBeUndefined();
    expect(applyVoiceProgress(ended, late)).toBeUndefined();
    const begin = frame({ type: "begin" }, "msg_second");
    const next = applyVoiceProgress(ended, begin);
    expect(applyVoiceProgress(next, begin)).toBe(next);
    expect(applyVoiceProgress(next, late)).toBe(next);
    expect(applyVoiceProgress(next, frame({ type: "end" }))).toBe(next);
  });
});

describe("a reply being streamed", () => {
  it("grows one text segment rather than one per delta", () => {
    let segments: LiveSegment[] = [];
    for (const text of ["Xin ", "chào", " bạn"]) {
      segments = applyLiveEvent(segments, { type: "text-delta", text });
    }
    expect(kinds(segments)).toEqual(["text"]);
    expect(segments[0]).toEqual({ kind: "text", text: "Xin chào bạn" });
  });

  it("keeps the order the turn produced: text, a call, then text", () => {
    let segments: LiveSegment[] = [];
    segments = applyLiveEvent(segments, { type: "text-delta", text: "Để tui xem." });
    segments = applyLiveEvent(segments, {
      type: "tool-start",
      toolCallId: "t1",
      name: "show_view",
      label: "Xem bảng",
      args: { view: "canvas.table@1" },
    });
    segments = applyLiveEvent(segments, { type: "text-delta", text: "Đây rồi." });

    expect(kinds(segments)).toEqual(["text", "tool:running", "text"]);
  });

  it("closes the widget its own start opened, leaving it in place", () => {
    let segments: LiveSegment[] = [];
    segments = applyLiveEvent(segments, { type: "tool-start", toolCallId: "t1", name: "a", label: "A", args: {} });
    segments = applyLiveEvent(segments, { type: "tool-start", toolCallId: "t2", name: "b", label: "B", args: {} });
    segments = applyLiveEvent(segments, { type: "tool-end", toolCallId: "t1", status: "done", result: "xong" });

    expect(kinds(segments)).toEqual(["tool:done", "tool:running"]);
    expect(segments[0]).toMatchObject({ block: { result: "xong", toolCallId: "t1" } });
    // A second widget, not a replacement for the first: two calls are two things that happened.
    expect(segments).toHaveLength(2);
  });

  it("keeps reasoning apart from the reply", () => {
    let segments: LiveSegment[] = [];
    segments = applyLiveEvent(segments, { type: "reasoning-delta", text: "nghĩ" });
    segments = applyLiveEvent(segments, { type: "reasoning-delta", text: " tiếp" });
    segments = applyLiveEvent(segments, { type: "text-delta", text: "Trả lời." });
    segments = applyLiveEvent(segments, { type: "reasoning-delta", text: "nghĩ nữa" });

    expect(kinds(segments)).toEqual(["reasoning", "text", "reasoning"]);
    expect(segments[0]).toEqual({ kind: "reasoning", text: "nghĩ tiếp" });
  });

  it("ignores an end whose start it never saw", () => {
    // Nothing to update is not an error: the stored message is what says what happened, and inventing
    // a widget here would draw a call that nothing reported starting.
    const segments = applyLiveEvent([], { type: "tool-end", toolCallId: "t9", status: "done", result: "x" });
    expect(segments).toEqual([]);
  });
});
