import { expect, type WebSocket } from "@playwright/test";

// A peak floor of about -42 dBFS estimates the edge of a clean recording.
// Keep only timing and counts. The signal cannot establish what someone heard.
function lastSignalSample(pcm: Buffer): number | undefined {
  if (pcm.length % 2) throw new Error("Incomplete PCM16 sample on the voice socket.");
  for (let end = pcm.length; end > 0; end -= 2) {
    if (Math.abs(pcm.readInt16LE(end - 2)) >= 256) return end / 2;
  }
  return undefined;
}

type Evidence = { attachmentReceipt: number } | { controlDecision: number; acceptedPageReport: number };

/** Observe one WAV request. All checkpoints use Playwright's clock, including HTTP receipts. */
export function voiceTurnTiming(exactAnswer?: (text: string) => boolean) {
  if (process.env.CC_LIVE_VOICE_TIMING !== "1") return;
  let sockets = 0;
  let requests = 0;
  let replies = 0;
  let receipts = 0;
  let decisions = 0;
  let opening = 0;
  let authSent = 0;
  let ready = 0;
  let firstPcm = 0;
  let firstSpeechFrame = 0;
  let firstInterim = 0;
  let inputEnd = 0;
  let firstExact = 0;
  let finalReply = 0;
  let firstReturn = 0;
  let ambiguous = false;

  return {
    opening() {
      opening = performance.now();
    },
    observe(socket: WebSocket) {
      sockets++;
      socket.on("framesent", ({ payload }) => {
        const at = performance.now();
        if (!Buffer.isBuffer(payload)) {
          if ((JSON.parse(payload) as { type?: string }).type === "auth") {
            if (authSent) ambiguous = true;
            authSent = at;
          }
          return;
        }
        firstPcm ||= at;
        const end = lastSignalSample(payload);
        if (end === undefined) return;
        firstSpeechFrame ||= at;
        if (requests) ambiguous = true;
        // Remove the quiet tail of the last input frame at 16 samples per millisecond.
        inputEnd = at - (payload.length / 2 - end) / 16;
      });
      socket.on("framereceived", ({ payload }) => {
        const at = performance.now();
        if (Buffer.isBuffer(payload)) {
          if (firstReturn || lastSignalSample(payload) === undefined) return;
          if (!finalReply) ambiguous = true;
          else firstReturn = at;
          return;
        }
        const frame = JSON.parse(payload) as Record<string, unknown>;
        if (frame.type === "ready") {
          if (ready) ambiguous = true;
          ready = at;
        }
        if (frame.type === "attachments-used") receipts++;
        if (frame.type === "app-intent") decisions++;
        if (frame.type === "error" || frame.type === "denied") ambiguous = true;
        if (frame.type !== "transcript" || typeof frame.text !== "string" || !frame.text.trim()) return;
        if (frame.role === "user" && frame.final === false) firstInterim ||= at;
        if (frame.role === "user" && frame.final === true) requests++;
        if (frame.role !== "assistant") return;
        if (!requests) ambiguous = true;
        if (!firstExact && exactAnswer?.(frame.text)) firstExact = at;
        if (frame.final === true) {
          replies++;
          finalReply = at;
        }
      });
    },
    async waitForAudio() {
      await expect.poll(() => !!firstReturn, {
        message: "Expected non-silent return PCM after the final answer", timeout: 15_000,
      }).toBe(true);
    },
    report(finalTranscript: number, evidence: Evidence) {
      // Multiple turns could pair one request's answer with another's audio.
      expect({ sockets, requests, replies, ambiguous }).toEqual({ sockets: 1, requests: 1, replies: 1, ambiguous: false });
      expect(opening).toBeGreaterThan(0);
      expect(authSent).toBeGreaterThanOrEqual(opening);
      expect(ready).toBeGreaterThanOrEqual(authSent);
      expect(firstPcm).toBeGreaterThanOrEqual(ready);
      expect(firstSpeechFrame).toBeGreaterThanOrEqual(firstPcm);
      expect(inputEnd).toBeGreaterThan(0);
      expect(finalTranscript).toBeGreaterThanOrEqual(inputEnd);
      if ("attachmentReceipt" in evidence) {
        expect({ receipts, decisions }).toEqual({ receipts: 1, decisions: 0 });
        expect(firstExact).toBeGreaterThanOrEqual(evidence.attachmentReceipt);
      } else {
        expect({ receipts, decisions }).toEqual({ receipts: 0, decisions: 1 });
        expect(evidence.acceptedPageReport).toBeGreaterThanOrEqual(evidence.controlDecision);
      }
      const elapsed = (at: number) => Math.round(at - inputEnd);
      const recognizer = process.env.CC_LIVE_VOICE_RECOGNIZER?.trim();
      console.log("Voice timing", JSON.stringify({
        requestedRecognizer: recognizer === "gemini-transcribe" || recognizer === "gemini-transcribe-live-1" ? recognizer : "live",
        requestedToolDisclosure: process.env.CLARKCANT_TOOL_DISCLOSURE?.trim().toLowerCase() === "progressive" ? "progressive" : "all",
        msFromOpenAttempt: {
          authSent: Math.round(authSent - opening),
          ready: Math.round(ready - opening),
          firstInputFrame: Math.round(firstPcm - opening),
          firstSignalFrame: Math.round(firstSpeechFrame - opening),
          firstInterim: firstInterim ? Math.round(firstInterim - opening) : null,
          estimatedInputEnd: Math.round(inputEnd - opening),
          finalTranscript: Math.round(finalTranscript - opening),
        },
        msFromEstimatedInputEnd: {
          finalTranscript: elapsed(finalTranscript),
          ...("attachmentReceipt" in evidence
            ? { attachmentReceipt: elapsed(evidence.attachmentReceipt), firstExactText: elapsed(firstExact) }
            : { controlDecision: elapsed(evidence.controlDecision), acceptedPageReport: elapsed(evidence.acceptedPageReport) }),
          finalReply: elapsed(finalReply),
          firstReturnPcmFrame: elapsed(firstReturn),
        },
      }));
    },
  };
}
