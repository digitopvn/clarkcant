import { voiceProgressSchema } from "@clarkcant/contracts";
import { expect } from "@playwright/test";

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

type VoiceFrames = {
  on(event: "framesent" | "framereceived", listener: (frame: { payload: string | Buffer }) => void): void;
};

export function isFinalVoiceAnswer(frame: Record<string, unknown>) {
  return frame.type === "transcript" && frame.role === "assistant" && frame.final === true &&
    frame.acknowledgement === undefined && typeof frame.text === "string" && !!frame.text.trim();
}

/** Keep watching for a completed control_app call until the actual reply, even without timing enabled. */
export function controlAppProgress() {
  const state = { toolStarted: false, toolFinished: false, progressEnded: false, replied: false, failed: false };
  let tool: { id: string; turnId: string; conversationId: string } | undefined;
  return {
    state,
    observe(frame: Record<string, unknown>) {
      if (frame.type === "error" && frame.code === "VOICE_ANSWER_FAILED") state.failed = true;
      if (isFinalVoiceAnswer(frame)) {
        if (state.replied) state.failed = true;
        state.replied = true;
      }
      if (frame.type !== "voice-progress" || state.replied) return;
      const progress = voiceProgressSchema.safeParse(frame).data;
      if (!progress) return;
      const { event, turnId, conversationId } = progress;
      if (event.type === "tool-start" && event.name === "control_app") {
        if (tool) state.failed = true;
        tool = { id: event.toolCallId, turnId, conversationId };
        state.toolStarted = !!tool.id;
      }
      if (!tool || tool.turnId !== turnId || tool.conversationId !== conversationId) return;
      if (event.type === "tool-end" && event.toolCallId === tool.id) {
        if (state.toolFinished || event.status !== "done") state.failed = true;
        state.toolFinished = event.status === "done";
      }
      if (event.type === "end" && event.messageId && state.toolFinished) state.progressEnded = true;
    },
  };
}

/** Observe one WAV request. All checkpoints use Playwright's clock, including HTTP receipts. */
export function voiceTurnTiming(exactAnswer?: (text: string) => boolean) {
  if (process.env.CC_LIVE_VOICE_TIMING !== "1") return;
  const turn = measureVoiceTurn(exactAnswer);
  return {
    ...turn,
    report(finalTranscript: number, evidence: Evidence) {
      console.log("Voice timing", JSON.stringify(turn.report(finalTranscript, evidence)));
    },
  };
}

export function measureVoiceTurn(exactAnswer?: (text: string) => boolean, now = () => performance.now()) {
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
  let acknowledgementText = 0;
  let firstAcknowledgement = 0;
  let finalReply = 0;
  let firstReturn = 0;
  let speaking: "acknowledgement" | "answer" | undefined;
  let acknowledgementStarted = false;
  let answerStarted = false;
  let ambiguous = false;

  return {
    opening() {
      opening = now();
    },
    observe(socket: VoiceFrames) {
      sockets++;
      socket.on("framesent", ({ payload }) => {
        const at = now();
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
        const at = now();
        if (Buffer.isBuffer(payload)) {
          if (lastSignalSample(payload) === undefined) return;
          if (speaking === "acknowledgement") firstAcknowledgement ||= at;
          else if (speaking === "answer") firstReturn ||= at;
          else ambiguous = true;
          return;
        }
        const frame = JSON.parse(payload) as Record<string, unknown>;
        // A fast final caption can arrive while the receipt is still playing.
        // Only the reader's next speaking frame switches the source of PCM.
        if (frame.type === "state" && frame.state === "speaking") {
          if (frame.acknowledgement === true) {
            if (!acknowledgementText || acknowledgementStarted || answerStarted) ambiguous = true;
            acknowledgementStarted = true;
            speaking = "acknowledgement";
          } else {
            if (frame.acknowledgement !== undefined || !finalReply || answerStarted) ambiguous = true;
            answerStarted = true;
            speaking = "answer";
          }
        } else if (frame.type === "state" || frame.type === "playback-interrupted") {
          speaking = undefined;
        }
        if (frame.type === "ready") {
          if (ready) ambiguous = true;
          ready = at;
        }
        if (frame.type === "attachments-used") receipts++;
        if (frame.type === "app-intent") decisions++;
        if (frame.type === "error" || frame.type === "denied") ambiguous = true;
        if (frame.type !== "transcript") return;
        if (frame.role === "assistant" && frame.acknowledgement !== undefined) {
          if (frame.acknowledgement !== true || frame.final !== true || typeof frame.text !== "string" ||
              !frame.text.trim() || acknowledgementText || finalReply || !firstSpeechFrame) ambiguous = true;
          acknowledgementText = at;
          return;
        }
        if (typeof frame.text !== "string" || !frame.text.trim()) return;
        if (frame.role === "user" && frame.final === false) firstInterim ||= at;
        if (frame.role === "user" && frame.final === true) requests++;
        if (frame.role !== "assistant") return;
        if (!requests || finalReply) ambiguous = true;
        if (!firstExact && exactAnswer?.(frame.text)) firstExact = at;
        if (isFinalVoiceAnswer(frame)) {
          replies++;
          finalReply = at;
        }
      });
    },
    async waitForAudio() {
      await expect.poll(() => !!firstReturn, {
        message: "Expected non-silent PCM from the final answer reader", timeout: 15_000,
      }).toBe(true);
    },
    /** What was seen so far, for a caller that reports a turn that went wrong instead of failing on it. */
    marks() {
      return { inputEnd, acknowledgement: firstAcknowledgement, finalReply, firstReturn, requests, replies };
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
      expect(finalReply).toBeGreaterThanOrEqual(finalTranscript);
      expect(firstReturn).toBeGreaterThanOrEqual(finalReply);
      if (acknowledgementText) expect(firstAcknowledgement).toBeGreaterThanOrEqual(acknowledgementText);
      if ("attachmentReceipt" in evidence) {
        expect({ receipts, decisions }).toEqual({ receipts: 1, decisions: 0 });
        expect(evidence.attachmentReceipt).toBeGreaterThanOrEqual(finalTranscript);
        expect(firstExact).toBeGreaterThanOrEqual(evidence.attachmentReceipt);
      } else {
        expect({ receipts, decisions }).toEqual({ receipts: 0, decisions: 1 });
        expect(evidence.controlDecision).toBeGreaterThanOrEqual(finalTranscript);
        expect(evidence.acceptedPageReport).toBeGreaterThanOrEqual(evidence.controlDecision);
      }
      const elapsed = (at: number) => Math.round(at - inputEnd);
      const recognizer = process.env.CC_LIVE_VOICE_RECOGNIZER?.trim();
      return {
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
          acknowledgementText: acknowledgementText ? elapsed(acknowledgementText) : null,
          firstAcknowledgementPcmFrame: firstAcknowledgement ? elapsed(firstAcknowledgement) : null,
          ...("attachmentReceipt" in evidence
            ? { attachmentReceipt: elapsed(evidence.attachmentReceipt), firstExactText: elapsed(firstExact) }
            : { controlDecision: elapsed(evidence.controlDecision), acceptedPageReport: elapsed(evidence.acceptedPageReport) }),
          finalReply: elapsed(finalReply),
          firstReturnPcmFrame: elapsed(firstReturn),
        },
      };
    },
  };
}
