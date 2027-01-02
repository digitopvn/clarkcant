import { EventEmitter } from "node:events";

import { expect } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { controlAppProgress, measureVoiceTurn } from "./voice-turn-timing.ts";

const signal = Buffer.from([0, 1]); // 256 in little-endian PCM16.
const quiet = Buffer.from([255, 0]);
const request = { type: "transcript", role: "user", text: "question", final: true };
const answer = { type: "transcript", role: "assistant", text: "result", final: true };
const receipt = { ...answer, acknowledgement: true };
const speaking = { type: "state", state: "speaking" };
const readingReceipt = { ...speaking, acknowledgement: true };
const listening = { type: "state", state: "listening" };
const control = { type: "app-intent" };
const attachment = { type: "attachments-used" };

// One millisecond per frame, starting immediately after the last input sample.
function replay(frames: (Record<string, unknown> | Buffer)[]) {
  let at = 1;
  const turn = measureVoiceTurn((text) => text === answer.text, () => at);
  const socket = new EventEmitter();
  turn.opening();
  turn.observe(socket);
  socket.emit("framesent", { payload: JSON.stringify({ type: "auth" }) });
  socket.emit("framereceived", { payload: JSON.stringify({ type: "ready" }) });
  socket.emit("framesent", { payload: signal });
  const timeOf = (frame: Record<string, unknown>) => 2 + frames.indexOf(frame);
  for (const frame of frames) {
    at++;
    socket.emit("framereceived", { payload: Buffer.isBuffer(frame) ? frame : JSON.stringify(frame) });
  }
  return turn.report(timeOf(request), frames.includes(attachment)
    ? { attachmentReceipt: timeOf(attachment) }
    : { controlDecision: timeOf(control), acceptedPageReport: timeOf(control) + 1 }).msFromEstimatedInputEnd;
}

const progress = { type: "voice-progress", version: 1, turnId: "msg_request", conversationId: "conv_voice" };
const start = { ...progress, event: { type: "tool-start", name: "control_app", toolCallId: "call", label: "Open", args: {} } };
const finish = { ...progress, event: { type: "tool-end", toolCallId: "call", status: "done", result: "ok" } };
const end = { ...progress, event: { type: "end", messageId: "msg_reply" } };

test("a receipt before settlement leaves the control tool observable until the real answer", () => {
  const observer = controlAppProgress();
  // The two assistant captions deliberately have identical content.
  [receipt, request, start, { ...answer, final: false }, finish, end].forEach(observer.observe);
  expect(observer.state).toEqual({ toolStarted: true, toolFinished: true, progressEnded: true, replied: false, failed: false });
  observer.observe(answer);
  expect(observer.state.replied).toBe(true);
  observer.observe(answer);
  expect(observer.state.failed).toBe(true);
});

test("a reply cannot claim late, failed, mismatched or missing control tool progress", () => {
  for (const frames of [
    [answer, start, finish, end],
    [start, { ...finish, event: { ...finish.event, status: "failed" } }, end, answer],
    [start, { ...finish, turnId: "msg_other" }, end, answer],
    [start, { ...finish, event: { ...finish.event, toolCallId: "other" } }, end, answer],
    [start, finish, answer],
  ]) {
    const observer = controlAppProgress();
    frames.forEach(observer.observe);
    expect(observer.state.progressEnded).toBe(false);
  }
});

test("an answer caption cannot relabel the remaining receipt audio", () => {
  expect(replay([receipt, readingReceipt, signal, request, control, answer, signal, listening, speaking, quiet, signal]))
    .toMatchObject({
      acknowledgementText: 1, firstAcknowledgementPcmFrame: 3,
      finalTranscript: 4, controlDecision: 5, finalReply: 6, firstReturnPcmFrame: 11,
    });
});

test("even a receipt starting after the answer caption cannot supply exact text or answer audio", () => {
  expect(replay([request, attachment, receipt, { ...answer, final: false }, answer, readingReceipt, quiet, signal, speaking, signal]))
    .toMatchObject({
      acknowledgementText: 3, firstAcknowledgementPcmFrame: 8, firstExactText: 4,
      finalReply: 5, firstReturnPcmFrame: 10,
    });
});

test("a direct answer needs no acknowledgement", () => {
  expect(replay([request, control, answer, speaking, signal])).toMatchObject({
    acknowledgementText: null, firstAcknowledgementPcmFrame: null, finalReply: 3, firstReturnPcmFrame: 5,
  });
});

const rejectionCases: [string, (Record<string, unknown> | Buffer)[]][] = [
  ["a receipt alone", [request, control, receipt, readingReceipt, signal]],
  ["late receipt audio without an answer reader", [receipt, request, control, readingReceipt, answer, signal]],
  ["a silent receipt", [receipt, readingReceipt, quiet, request, control, answer, speaking, signal]],
  ["a silent answer", [receipt, readingReceipt, signal, request, control, answer, speaking, quiet]],
  ["unattributed audio", [request, control, answer, signal, speaking, signal]],
  ["a receipt reader without a receipt", [request, control, answer, readingReceipt, signal, speaking, signal]],
  ["duplicate receipt captions", [receipt, receipt, readingReceipt, signal, request, control, answer, speaking, signal]],
  ["duplicate answer captions", [request, control, answer, answer, speaking, signal]],
  ["duplicate answer readers", [request, control, answer, speaking, signal, speaking, signal]],
  ["duplicate requests", [request, request, control, answer, speaking, signal]],
  ["missing control evidence", [request, answer, speaking, signal]],
  ["duplicate control decisions", [request, control, control, answer, speaking, signal]],
  ["duplicate attachment receipts", [request, attachment, attachment, answer, speaking, signal]],
  ["a receipt as the only exact text", [request, attachment, receipt, readingReceipt, signal, { ...answer, text: "other" }, speaking, signal]],
  ["a reader failure", [request, control, answer, speaking, signal, { type: "error" }]],
];

for (const [reason, frames] of rejectionCases) {
  test(`timing rejects ${reason}`, () => {
    expect(() => replay(frames)).toThrow();
  });
}
