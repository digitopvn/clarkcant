import type { RecognitionContext, RecognizedUtterance, SpeechRecognitionCapabilities, VoiceState } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { buildRecognitionContext } from "../src/coding-vocabulary.ts";
import type { SpeechRecognitionAdapter } from "../src/recognition.ts";
import {
  UtteranceAudioBuffer,
  type UtteranceRetry,
  focusContext,
  preferAlternative,
  recognizerRetry,
  settleUtterance,
  settleUtteranceNow,
} from "../src/utterance-settlement.ts";

/**
 * From a final recognition result to the canonical utterance: normalise, decide whether one utterance deserves a
 * second hearing, and keep the better reading by a fixed rule. Nothing here may ask a model to rewrite a sentence.
 */

const CONTEXT = buildRecognitionContext({ symbols: ["voiceSession", "voice_session"] });
const AUDIO = new Uint8Array([1, 2, 3, 4]);

function utterance(text: string, extra: Partial<RecognizedUtterance> = {}): RecognizedUtterance {
  return {
    voiceSessionId: "voice-1",
    utteranceId: "voice-1:s0",
    revision: 0,
    isFinal: true,
    text,
    provider: "fake",
    model: "fake-model",
    contextApplied: true,
    at: "2026-10-06T03:00:00.000Z" as never,
    sequence: 0,
    ...extra,
  };
}

const AMBIGUOUS = "đổi tên biến voice session cho rõ hơn";

describe("settling an utterance", () => {
  it("normalises a clear utterance without a retry, and records what changed", async () => {
    let called = 0;
    const settled = await settleUtterance({
      utterance: utterance("sửa lỗi stale closer trong use effect"),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => {
        called += 1;
        return undefined;
      },
    });
    expect(settled.text).toBe("sửa lỗi stale closure trong useEffect");
    expect(settled.heard).toBe("sửa lỗi stale closer trong use effect");
    expect(called).toBe(0);
    expect(settled.provenance.retry).toBeUndefined();
    expect(settled.provenance.normalization.map((change) => change.rule)).toEqual(["alias", "spacing"]);
    expect(settled.provenance).toMatchObject({ utteranceId: "voice-1:s0", provider: "fake", contextApplied: true, abstained: 0, termCount: CONTEXT.terms.length });
  });

  it("settles a spelled project locally on both recognition paths and preserves the original correction", async () => {
    const context = buildRecognitionContext({ repositories: ["Multix"] });
    const heard = "Không phải Maltix, là M U L T I X.";
    const input = { utterance: utterance(heard), context };
    const live = settleUtteranceNow(input);
    const dedicated = await settleUtterance({ ...input, audio: AUDIO, retry: async () => "Multits" });
    for (const settled of [live, dedicated]) {
      expect(settled.heard).toBe(heard);
      expect(settled.text).toBe("Không phải Maltix, là Multix.");
      expect(settled.provenance.retry).toBeUndefined();
      expect(settled.provenance.normalization).toEqual([{ from: "M U L T I X", to: "Multix", rule: "spacing", kind: "repository" }]);
    }
  });

  it("focuses the retry on its candidates but keeps indistinguishable symbol spellings ambiguous", async () => {
    const seen: Array<{ reason: string; first: string | undefined; bytes: number }> = [];
    const retry: UtteranceRetry = async ({ audio, context, reason }) => {
      seen.push({ reason, first: context.terms[0]?.text, bytes: audio.byteLength });
      return "đổi tên biến voiceSession cho rõ hơn";
    };
    const settled = await settleUtterance({ utterance: utterance(AMBIGUOUS), context: CONTEXT, audio: AUDIO, retry });
    expect(settled.text).toBe(AMBIGUOUS);
    expect(settled.provenance.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "kept-original" });
    expect(settled.provenance.abstained).toBe(1);
    expect(seen).toEqual([{ reason: "ambiguous-technical-span", first: "voiceSession", bytes: 4 }]);
  });

  it("keeps the original when the retry heard a different sentence", async () => {
    const settled = await settleUtterance({
      utterance: utterance(AMBIGUOUS),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => "hôm nay mình đi ăn phở voiceSession nhé",
    });
    expect(settled.text).toBe(AMBIGUOUS);
    expect(settled.provenance.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "kept-original" });
    expect(settled.provenance.abstained).toBe(1);
  });

  it("keeps the original when the retry fails or is too slow, and says so", async () => {
    const failed = await settleUtterance({
      utterance: utterance(AMBIGUOUS),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => {
        throw new Error("provider down");
      },
    });
    expect(failed.provenance.retry?.outcome).toBe("failed");

    let signal: AbortSignal | undefined;
    const slow = await settleUtterance({
      utterance: utterance(AMBIGUOUS),
      context: CONTEXT,
      audio: AUDIO,
      retry: (input) => {
        signal = input.signal;
        return new Promise(() => undefined);
      },
      retryTimeoutMs: 20,
    });
    expect(slow.text).toBe(AMBIGUOUS);
    expect(slow.provenance.retry?.outcome).toBe("failed");
    // Past its bound the retry is told to stop, so it does not keep a provider session open unseen.
    expect(signal?.aborted).toBe(true);
  });

  it("reports a retry as unavailable when there is no audio or no retry, never as done", async () => {
    const noAudio = await settleUtterance({ utterance: utterance(AMBIGUOUS), context: CONTEXT, retry: async () => "x" });
    expect(noAudio.provenance.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "unavailable" });
    const now = settleUtteranceNow({ utterance: utterance(AMBIGUOUS), context: CONTEXT });
    expect(now.provenance.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "unavailable" });
    expect(now.text).toBe(AMBIGUOUS);
  });

  it("retries a technical span the provider was unsure of, and carries the provider's confidence through", async () => {
    const text = "sửa lỗi use effect trong ui state";
    const start = text.indexOf("use effect");
    const unchanged = await settleUtterance({
      utterance: utterance(text, { spans: [{ start, end: start + "use effect".length, confidence: 0.3 }] }),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => "sửa lỗi use effect trong use state",
    });
    expect(unchanged.provenance.retry?.outcome).toBe("kept-original");
    expect(unchanged.text).toBe("sửa lỗi useEffect trong ui state");
    const settled = await settleUtterance({
      utterance: utterance(text, { confidence: 0.8, spans: [{ start, end: start + "use effect".length, confidence: 0.3 }] }),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => "sửa lỗi useEffect trong ui state",
    });
    expect(settled.provenance.retry).toEqual({ reason: "low-confidence-technical-span", outcome: "used-retry" });
    expect(settled.text).toBe("sửa lỗi useEffect trong ui state");
    expect(settled.provenance.confidence).toEqual({ utterance: 0.8, lowestSpan: 0.3, lowSpans: 1 });
  });

  it("does not retry an unsure span that is ordinary words", async () => {
    const text = "hôm nay trời đẹp";
    const settled = await settleUtterance({
      utterance: utterance(text, { spans: [{ start: 0, end: 3, confidence: 0.2 }] }),
      context: CONTEXT,
      audio: AUDIO,
      retry: async () => "x",
    });
    expect(settled.provenance.retry).toBeUndefined();
    expect(settled.provenance.confidence).toEqual({ lowestSpan: 0.2, lowSpans: 1 });
  });
});

describe("choosing between two readings", () => {
  it.each([
    ["đừng chạy git status cho voice session", "chạy git status cho voiceSession"],
    ["chạy git status cho voice session này nhé", "chạy git stash cho voiceSession này nhé"],
    ["đổi tên biến voice session trên nhánh main", "đổi tên biến voiceSession trên nhánh dev"],
    ["mở file voice session và sửa lỗi này", "mở file useEffect và sửa lỗi này"],
    ["giữ UserService và sửa voice session nhé", "giữ userService và sửa voiceSession nhé"],
  ])("refuses unrelated changes on a second hearing of %s", (original, retry) => {
    expect(preferAlternative(original, retry, CONTEXT)).toBe(false);
  });

  it("does not let a retry invent a case distinction that cannot be heard", () => {
    const context = buildRecognitionContext({ symbols: ["getUserID", "getUserId"] });
    expect(preferAlternative("đổi tên hàm get user ID cho rõ hơn", "đổi tên hàm getUserId cho rõ hơn", context)).toBe(false);
  });

  it("keeps shared aliases ambiguous even when the recognizer picks a spelling on retry", () => {
    const context = buildRecognitionContext({ symbols: ["playWrite"] });
    expect(preferAlternative("đừng sửa play write trong file", "đừng sửa Playwright trong file", context)).toBe(false);
    expect(preferAlternative("đừng sửa play write trong file", "sửa Playwright trong file", context)).toBe(false);
  });

  it("can resolve a fuzzy spelling to an exact provider only when all surrounding words stay intact", () => {
    const context = buildRecognitionContext({ providers: ["OpenCloud", "OpenClout"] });
    const original = "đừng thử openclou trong dự án";
    expect(preferAlternative(original, "đừng thử OpenCloud trong dự án", context)).toBe(true);
    expect(preferAlternative(original, "thử OpenCloud trong dự án", context)).toBe(false);
  });

  it.each(["OpenClouD", "Open-Cloud"])("keeps fuzzy readings ambiguous next to %s", (other) => {
    const context = buildRecognitionContext({ providers: ["OpenCloud", "OpenClout", other] });
    const original = "đừng thử openclou trong dự án";
    expect(preferAlternative(original, "đừng thử OpenCloud trong dự án", context)).toBe(false);
    expect(preferAlternative(original, `đừng thử ${other} trong dự án`, context)).toBe(false);
  });

  it("cannot remove a negation by introducing a symbol inside a broad confidence span", async () => {
    const text = "kiểm tra use effect rồi do not deploy";
    const result = await settleUtterance({
      utterance: utterance(text, { spans: [{ start: 0, end: text.length, confidence: 0.2 }] }),
      context: buildRecognitionContext({ symbols: ["doNow"] }),
      audio: AUDIO,
      retry: async () => "kiểm tra use effect rồi do now deploy",
    });
    expect(result.text).toBe("kiểm tra useEffect rồi do not deploy");
    expect(result.provenance.retry?.outcome).toBe("kept-original");
  });

  it("does not trade a changed command for additional vocabulary on a low-confidence retry", () => {
    expect(preferAlternative("chạy git status để kiểm tra ui state", "chạy git stash để kiểm tra use state", CONTEXT, 1)).toBe(false);
  });

  it("keeps the original on a tie", () => {
    expect(preferAlternative(AMBIGUOUS, AMBIGUOUS, CONTEXT)).toBe(false);
    expect(preferAlternative(AMBIGUOUS, "", CONTEXT)).toBe(false);
  });

  it("puts the uncertain candidates first at full weight for the retry", () => {
    const focused = focusContext(CONTEXT, ["voice_session"]);
    expect(focused.terms[0]).toMatchObject({ text: "voice_session", weight: 1 });
    expect(focused.terms).toHaveLength(CONTEXT.terms.length);
    expect(focusContext(CONTEXT, [])).toBe(CONTEXT);
  });
});

describe("the utterance audio buffer", () => {
  it("keeps only the newest audio within its bound, and is empty after a take", () => {
    const buffer = new UtteranceAudioBuffer(6);
    buffer.push(new Uint8Array([1, 2, 3]));
    buffer.push(new Uint8Array([4, 5, 6]));
    buffer.push(new Uint8Array([7, 8]));
    expect(buffer.byteLength).toBeLessThanOrEqual(6);
    expect([...buffer.take()]).toEqual([4, 5, 6, 7, 8]);
    expect(buffer.byteLength).toBe(0);
    buffer.push(new Uint8Array(10));
    expect(buffer.byteLength).toBe(0);
  });

  it("copies what it keeps, so a reused frame buffer cannot change it", () => {
    const buffer = new UtteranceAudioBuffer();
    const frame = new Uint8Array([1, 2]);
    buffer.push(frame);
    frame[0] = 9;
    expect([...buffer.take()]).toEqual([1, 2]);
  });
});

class ScriptedRecognizer implements SpeechRecognitionAdapter {
  readonly provider = "scripted";
  readonly model = "scripted-model";
  readonly capabilities: SpeechRecognitionCapabilities = {
    provider: "scripted",
    model: "scripted-model",
    interimResults: true,
    languageDetection: false,
    confidence: "none",
    vocabulary: true,
    maxVocabularyTerms: 100,
    contextUpdate: "next-connection",
    utteranceRetry: true,
  };
  bytes = 0;
  stopped = false;
  context: RecognitionContext | undefined;
  readonly reply: string;
  /** A provider that accepts the connection and never completes setup: start waits until stopped. */
  readonly hangsAtStart: boolean;
  #listener: ((utterance: RecognizedUtterance) => void) | undefined;
  #release: ((cause: Error) => void) | undefined;
  constructor(reply: string, hangsAtStart = false) {
    this.reply = reply;
    this.hangsAtStart = hangsAtStart;
  }
  async start(input: { context?: RecognitionContext }): Promise<void> {
    this.context = input.context;
    if (this.hangsAtStart) {
      await new Promise<void>((_, reject) => {
        this.#release = reject;
      });
    }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.#release?.(new Error("stopped"));
  }
  sendAudio(frame: Uint8Array): void {
    this.bytes += frame.byteLength;
  }
  endAudio(): void {
    this.#listener?.(utterance("tạm", { isFinal: false }));
    this.#listener?.(utterance(this.reply));
  }
  setMuted(): void {}
  updateContext(): void {}
  onUtterance(listener: (utterance: RecognizedUtterance) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = undefined;
    };
  }
  onStateChange(listener: (state: VoiceState) => void): () => void {
    void listener;
    return () => undefined;
  }
}

describe("a recognizer as a retry", () => {
  it("feeds one utterance's audio to a fresh session, collects its final, and closes it", async () => {
    const recognizers: ScriptedRecognizer[] = [];
    const retry = recognizerRetry({
      createRecognizer: () => {
        const recognizer = new ScriptedRecognizer("đổi tên biến voiceSession");
        recognizers.push(recognizer);
        return recognizer;
      },
      tokenProvider: async () => "key",
      quietMs: 10,
    });
    const audio = new Uint8Array(3200 * 2 + 100);
    const heard = await retry({ audio, context: CONTEXT, reason: "ambiguous-technical-span", signal: new AbortController().signal });

    expect(heard).toBe("đổi tên biến voiceSession");
    expect(recognizers).toHaveLength(1);
    expect(recognizers[0]?.bytes).toBe(audio.byteLength);
    expect(recognizers[0]?.context).toBe(CONTEXT);
    expect(recognizers[0]?.stopped).toBe(true);
  });

  it("answers nothing when the recognizer heard nothing", async () => {
    const retry = recognizerRetry({ createRecognizer: () => new ScriptedRecognizer("  "), tokenProvider: async () => "key", quietMs: 10 });
    expect(await retry({ audio: AUDIO, context: CONTEXT, reason: "ambiguous-technical-span", signal: new AbortController().signal })).toBeUndefined();
  });

  it("closes its session when the caller stops waiting, even one stuck opening", async () => {
    const recognizer = new ScriptedRecognizer("đổi tên biến voiceSession", true);
    const retry = recognizerRetry({ createRecognizer: () => recognizer, tokenProvider: async () => "key", quietMs: 10 });
    const settled = await settleUtterance({
      utterance: utterance(AMBIGUOUS),
      context: CONTEXT,
      audio: AUDIO,
      retry,
      retryTimeoutMs: 20,
    });
    expect(settled.provenance.retry?.outcome).toBe("failed");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(recognizer.stopped).toBe(true);
  });
});
