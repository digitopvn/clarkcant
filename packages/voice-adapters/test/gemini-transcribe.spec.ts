import type { RecognizedUtterance, VoiceState } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { buildRecognitionContext } from "../src/coding-vocabulary.ts";
import type { LiveSocket } from "../src/gemini-live.ts";
import {
  GEMINI_TRANSCRIBE_LIVE_MODEL,
  GEMINI_TRANSCRIBE_MAX_VOCABULARY,
  GeminiTranscribeLiveAdapter,
  type TranscribeOrigin,
  buildTranscribeSetupMessage,
  describeTranscribeOrigin,
  parseTranscribeMessage,
  transcribeVocabulary,
  vocabularyBias,
} from "../src/gemini-transcribe.ts";
import type { VoiceActivity } from "../src/index.ts";
import { containsCredential } from "../src/protocol.ts";
import { focusContext } from "../src/utterance-settlement.ts";

/**
 * The dedicated recognizer against protocol fixtures shaped like the documented Live transcription messages.
 *
 * No network and no key: the transport is injected, so the real mapping code runs. Whether the provider answers like
 * this in practice is the live validation gate, which these tests do not claim to pass.
 */

class FakeSocket implements LiveSocket {
  readonly sent: string[] = [];
  closed = false;
  #onOpen: (() => void) | undefined;
  #onMessage: ((payload: string) => void) | undefined;
  #onClose: ((info: { code: number; reason: string }) => void) | undefined;
  #onError: ((message: string) => void) | undefined;

  send(payload: string): void {
    this.sent.push(payload);
  }
  close(): void {
    this.closed = true;
  }
  onOpen(listener: () => void): void {
    this.#onOpen = listener;
  }
  onMessage(listener: (payload: string) => void): void {
    this.#onMessage = listener;
  }
  onClose(listener: (info: { code: number; reason: string }) => void): void {
    this.#onClose = listener;
  }
  onError(listener: (message: string) => void): void {
    this.#onError = listener;
  }

  open(): void {
    this.#onOpen?.();
  }
  deliver(frame: unknown): void {
    this.#onMessage?.(JSON.stringify(frame));
  }
  fail(message: string): void {
    this.#onError?.(message);
  }
  drop(code = 1006, reason = ""): void {
    this.#onClose?.({ code, reason });
  }
  sentObjects(): Array<Record<string, unknown>> {
    return this.sent.map((payload) => JSON.parse(payload) as Record<string, unknown>);
  }
}

const CREDENTIAL = "test-transcribe-credential";
const CONTEXT = buildRecognitionContext({ symbols: ["useVoiceSession"], packages: ["@clarkcant/voice-adapters"] });

function harness(options: { model?: string; maxReopens?: number; setupTimeoutMs?: number; carryTimeoutMs?: number; onOrigin?: (origin: TranscribeOrigin) => void } = {}) {
  const sockets: FakeSocket[] = [];
  const urls: string[] = [];
  let created: (() => void) | undefined;
  const adapter = new GeminiTranscribeLiveAdapter({
    createSocket: (url) => {
      const socket = new FakeSocket();
      sockets.push(socket);
      urls.push(url);
      created?.();
      return socket;
    },
    ...options,
  });
  const utterances: RecognizedUtterance[] = [];
  const states: VoiceState[] = [];
  adapter.onUtterance((utterance) => utterances.push(utterance));
  adapter.onStateChange((state) => states.push(state));
  const nextSocket = (): Promise<FakeSocket> =>
    new Promise((resolve) => {
      const count = sockets.length;
      created = () => resolve(sockets[count]!);
    });
  return { adapter, sockets, urls, utterances, states, nextSocket };
}

async function started(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  const socketCreated = h.nextSocket();
  const starting = h.adapter.start({ sessionId: "voice-1", tokenProvider: async () => CREDENTIAL, context: CONTEXT });
  const socket = await socketCreated;
  socket.open();
  socket.deliver({ setupComplete: {} });
  await starting;
  return { ...h, socket };
}

describe("the transcription setup", () => {
  it("asks for verbatim transcription with automatic language detection and the session vocabulary", () => {
    const setup = buildTranscribeSetupMessage({ vocabulary: ["useVoiceSession"] });
    expect(setup).toEqual({
      setup: {
        model: `models/${GEMINI_TRANSCRIBE_LIVE_MODEL}`,
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: { languageCodes: [], customVocabulary: ["useVoiceSession"], mode: "VERBATIM" },
        realtimeInputConfig: { automaticActivityDetection: { disabled: false } },
      },
    });
  });

  it("sends canonical spellings only, most relevant first, never an alias, and never more than the bound", () => {
    const words = transcribeVocabulary(CONTEXT);
    expect(words.length).toBeLessThanOrEqual(GEMINI_TRANSCRIBE_MAX_VOCABULARY);
    expect(words).toContain("TypeScript");
    expect(words).toContain("stale closure");
    // "stale closer" is a known mis-hearing: biasing towards it would be the opposite of the point.
    expect(words).not.toContain("stale closer");
    expect(new Set(words.map((word) => word.toLowerCase())).size).toBe(words.length);
    expect(transcribeVocabulary(undefined)).toEqual([]);
    expect(transcribeVocabulary(CONTEXT, 3)).toHaveLength(3);
  });

  it("keeps project spellings local even when a retry focuses on their names", () => {
    const projects = ["Multix", "multiX"];
    const context = buildRecognitionContext({ repositories: projects });
    const baseline = transcribeVocabulary(buildRecognitionContext({}));
    expect(transcribeVocabulary(context)).toEqual(baseline);
    expect(transcribeVocabulary(focusContext(context, projects))).toEqual(baseline);
  });

  // Measured on audio: with these terms in the vocabulary, "Jeff" came back as Jev, "claude opus 3" as claude-opus-4
  // and setUser as getUser - and, with getUser withheld, as useState.
  it("sends no term the recognizer could write over a different word the person said", () => {
    const context = buildRecognitionContext({
      symbols: ["getUser", "redactSecrets"],
      models: ["claude-opus-4", "claude-sonnet-4-5", "gemini-3.5-transcribe-live", "gpt-5", "o3"],
      issues: ["#468"],
      branches: ["feat/468-code-switching-transcription"],
      paths: ["apps/runtime/src/voice-session.ts"],
      packages: ["@clarkcant/voice-adapters"],
      tools: ["control_app"],
      providers: ["Anthropic"],
    });
    const words = transcribeVocabulary(context);

    // Names that real words and other names sound like.
    for (const name of ["Jev", "Pi", "Zod"]) expect(words).not.toContain(name);
    // A version is the part a bias would change, so a model goes as its family.
    for (const numbered of ["claude-opus-4", "claude-sonnet-4-5", "gemini-3.5-transcribe-live", "gpt-5", "o3", "#468"]) {
      expect(words).not.toContain(numbered);
    }
    expect(words).toEqual(expect.arrayContaining(["claude-opus", "claude-sonnet", "gpt"]));
    expect(words.filter((word) => word.toLowerCase() === "gemini")).toHaveLength(1);
    // Identifiers have real neighbours and stay on the node, where the normaliser restores an exact spoken form.
    for (const identifier of ["getUser", "redactSecrets", "useEffect", "useState", "feat/468-code-switching-transcription", "apps/runtime/src/voice-session.ts", "@clarkcant/voice-adapters", "control_app", "git stash", "pnpm verify", "ClarkCant"]) {
      expect(words).not.toContain(identifier);
    }
    // Glossary words, providers and acronyms still go.
    expect(words).toEqual(expect.arrayContaining(["Anthropic", "Gemini", "TypeScript", "Playwright", "stale closure", "pnpm", "MCP", "API"]));
  });

  it("reads each rule from the term alone, so the same term is treated the same in every session", () => {
    expect(vocabularyBias({ text: "claude-opus-4", kind: "model", weight: 1 })).toBe("claude-opus");
    expect(vocabularyBias({ text: "gpt-5", kind: "model", weight: 1 })).toBe("gpt");
    expect(vocabularyBias({ text: "o3", kind: "model", weight: 1 })).toBeUndefined();
    expect(vocabularyBias({ text: "Jev", kind: "glossary", weight: 1 })).toBeUndefined();
    expect(vocabularyBias({ text: "SSE", kind: "glossary", weight: 1 })).toBe("SSE");
    expect(vocabularyBias({ text: "Playwright", kind: "glossary", weight: 1 })).toBe("Playwright");
    expect(vocabularyBias({ text: "getUser", kind: "symbol", weight: 1 })).toBeUndefined();
    expect(vocabularyBias({ text: "#468", kind: "issue", weight: 1 })).toBeUndefined();
  });

  it("cuts a digit from any term it sends, not only from a model id", () => {
    // No glossary or provider term has a digit today; this pins what would happen to one.
    expect(vocabularyBias({ text: "utf-8", kind: "glossary", weight: 1 })).toBe("utf");
    expect(vocabularyBias({ text: "S3", kind: "provider", weight: 1 })).toBeUndefined();
  });
});

describe("reading the provider's messages", () => {
  it("reads an interim hypothesis, a final utterance, readiness and an error", () => {
    expect(parseTranscribeMessage(JSON.stringify({ setupComplete: {} }))).toEqual([{ kind: "ready" }]);
    expect(parseTranscribeMessage(JSON.stringify({ serverContent: { interimInputTranscription: { text: "sửa lỗi" } } }))).toEqual([
      { kind: "interim", text: "sửa lỗi" },
    ]);
    expect(parseTranscribeMessage(JSON.stringify({ serverContent: { inputTranscription: { text: "sửa lỗi useEffect" } } }))).toEqual([
      { kind: "final", text: "sửa lỗi useEffect" },
    ]);
    expect(parseTranscribeMessage(JSON.stringify({ error: { message: "quota" } }))).toEqual([{ kind: "providerError", message: "quota" }]);
  });

  it("reports an unknown frame by its keys rather than dropping it, and stays quiet about known bookkeeping", () => {
    expect(parseTranscribeMessage(JSON.stringify({ somethingNew: {} }))).toEqual([{ kind: "unrecognised", keys: ["somethingNew"] }]);
    expect(parseTranscribeMessage("not json")).toEqual([{ kind: "unrecognised", keys: ["unparseable"] }]);
    expect(parseTranscribeMessage(JSON.stringify({ usageMetadata: {} }))).toEqual([]);
    expect(parseTranscribeMessage(JSON.stringify({ serverContent: { turnComplete: true } }))).toEqual([]);
  });
});

describe("a transcription session", () => {
  it.each(["interim", "final"])("never emits a truncated %s or accepts its suffix", async (stage) => {
    const { socket, adapter, utterances, sockets } = await started();
    const exact = "undo".padEnd(8000);
    socket.deliver({ serverContent: { inputTranscription: { text: exact } } });
    expect(utterances.map((u) => u.text.length)).toEqual([8000]);
    const oversized = { text: exact + "actually redo" };
    socket.deliver({ serverContent: stage === "interim"
      ? { interimInputTranscription: oversized, inputTranscription: { text: "yes" } }
      : { inputTranscription: oversized } });
    socket.deliver({ serverContent: { inputTranscription: { text: "yes" } } });
    socket.drop(1000, "session limit");
    await Promise.resolve();
    expect(utterances.map((u) => u.text.length)).toEqual([8000]);
    expect(adapter.state).toBe("failed");
    expect(socket.closed).toBe(true);
    expect(sockets).toHaveLength(1);
  });

  it("rejects an oversized blank interim before a final in the same frame", async () => {
    const { socket, adapter, utterances } = await started();
    socket.deliver({ serverContent: {
      interimInputTranscription: { text: " ".repeat(8001) }, inputTranscription: { text: "undo" },
    } });
    expect(utterances).toEqual([]);
    expect(adapter.state).toBe("failed");
  });

  it("checks the whole reopened sentence before emitting the new final", async () => {
    const { socket, adapter, utterances, nextSocket } = await started({ carryTimeoutMs: 10 });
    socket.deliver({ serverContent: { interimInputTranscription: { text: "a".repeat(7996) } } });
    const reopened = nextSocket();
    socket.drop(1000, "session limit");
    const second = await reopened;
    second.open();
    second.deliver({ setupComplete: {} });
    second.deliver({ serverContent: { inputTranscription: { text: "redo" } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(utterances.map((u) => u.isFinal)).toEqual([false]);
    expect(adapter.state).toBe("failed");
    expect(second.closed).toBe(true);
  });

  it("keeps activity independent of hypotheses and finals, including when they share a frame", async () => {
    const { socket, adapter, utterances } = await started();
    const activity: VoiceActivity[] = [];
    const unsubscribe = adapter.onVoiceActivity((event) => activity.push(event));
    socket.deliver({
      voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" },
      serverContent: { interimInputTranscription: { text: "choose" } },
    });
    socket.deliver({ serverContent: { inputTranscription: { text: "choose these", audioOffset: "0.1s" } } });
    expect(activity).toEqual([{ kind: "start", sample: 0 }]);
    expect(utterances.map((utterance) => [utterance.text, utterance.isFinal])).toEqual([["choose", false], ["choose these", true]]);

    socket.deliver({ voiceActivity: { type: "ACTIVITY_END", audioOffset: "1.125s" } });
    socket.deliver({ voiceActivity: { type: "UNKNOWN", audioOffset: "2s" } });
    unsubscribe();
    socket.deliver({ voiceActivity: null });
    expect(activity).toEqual([{ kind: "start", sample: 0 }, { kind: "end", sample: 18_000 }, { kind: "invalid" }]);
    expect(utterances).toHaveLength(2);
  });

  it("keeps the credential in the connection URL and out of every message body", async () => {
    const { socket, urls, adapter } = await started();
    adapter.sendAudio(new Uint8Array([1, 2, 3, 4]));

    expect(urls[0]).toContain(`key=${CREDENTIAL}`);
    for (const payload of socket.sent) expect(containsCredential(payload, CREDENTIAL)).toBe(false);
    const setup = socket.sentObjects()[0]?.["setup"] as Record<string, unknown>;
    expect((setup["inputAudioTranscription"] as Record<string, unknown>)["customVocabulary"]).toContain("TypeScript");
  });

  it.each([GEMINI_TRANSCRIBE_LIVE_MODEL, "gemini-transcribe-live-1"])("reports the configured model %s on setup and provider finals", async (model) => {
    const { adapter, socket, utterances } = await started({ model });
    expect(socket.sentObjects()[0]).toMatchObject({ setup: { model: `models/${model}` } });
    socket.deliver({ serverContent: { inputTranscription: { text: "chuyển sang dev" } } });
    expect(utterances).toMatchObject([{ model, provider: "gemini-transcribe", isFinal: true, settledBy: "provider", contextApplied: true }]);
    await adapter.stop();
    expect(socket.closed).toBe(true);
  });

  const REFUSAL = "I'm just a language model and can't help with that.";
  const MODEL_OUTPUT_FRAMES = [
    { serverContent: { modelTurn: { parts: [{ text: REFUSAL }] } } },
    { serverContent: { outputTranscription: { text: REFUSAL, finished: true } } },
    { serverContent: { modelTurn: { role: "model", parts: [{ text: REFUSAL }] }, turnComplete: true } },
  ];

  it("never turns what the model produced into an utterance, and keeps the heard words beside it", async () => {
    const { socket, utterances } = await started();
    for (const frame of MODEL_OUTPUT_FRAMES) socket.deliver(frame);
    expect(utterances).toEqual([]);

    socket.deliver({
      serverContent: {
        inputTranscription: { text: "chụp ảnh trang Multix" },
        modelTurn: { parts: [{ text: REFUSAL }] },
        outputTranscription: { text: REFUSAL },
      },
    });
    expect(utterances.map((utterance) => utterance.text)).toEqual(["chụp ảnh trang Multix"]);
  });

  it("records which channel a final came from, by field names only", async () => {
    const origins: TranscribeOrigin[] = [];
    const { socket, adapter } = await started({ onOrigin: (origin) => origins.push(origin) });
    socket.deliver(MODEL_OUTPUT_FRAMES[0]);
    socket.deliver({ serverContent: { turnCompleteReason: REFUSAL, "not a field name": 1 } });
    socket.deliver({ serverContent: { inputTranscription: { text: "private words" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "more private words" } } });
    socket.deliver(MODEL_OUTPUT_FRAMES[1]);
    await adapter.stop();

    expect(origins).toEqual([
      { utteranceId: "voice-1:s0", channel: "inputTranscription", modelOutput: ["modelTurn"], unknownFields: ["turnCompleteReason"] },
      { utteranceId: "voice-1:s1", channel: "inputTranscription", modelOutput: [], unknownFields: [] },
      { utteranceId: "voice-1:s2", channel: "no-final", modelOutput: ["outputTranscription"], unknownFields: [] },
    ]);
    const lines = origins.map(describeTranscribeOrigin).join("\n");
    expect(lines).not.toContain("private");
    expect(lines).not.toContain("language model");
  });

  it("reports interim revisions and then one final per utterance, with fresh ids for the next", async () => {
    const { socket, utterances } = await started();
    socket.deliver({ serverContent: { interimInputTranscription: { text: "sửa" } } });
    socket.deliver({ serverContent: { interimInputTranscription: { text: "sửa lỗi use effect" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "sửa lỗi useEffect" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "chạy pnpm test" } } });

    expect(utterances.map((utterance) => [utterance.utteranceId, utterance.revision, utterance.isFinal, utterance.text])).toEqual([
      ["voice-1:s0", 0, false, "sửa"],
      ["voice-1:s0", 1, false, "sửa lỗi use effect"],
      ["voice-1:s0", 2, true, "sửa lỗi useEffect"],
      ["voice-1:s1", 0, true, "chạy pnpm test"],
    ]);
    expect(utterances[2]).toMatchObject({ settledBy: "provider", contextApplied: true, provider: "gemini-transcribe" });
    // Nothing the provider does not report is invented.
    expect(utterances[2]?.confidence).toBeUndefined();
    expect(utterances[2]?.languages).toBeUndefined();
  });

  it("finalizes on the pause signal and refuses audio while muted", async () => {
    const { socket, adapter } = await started();
    adapter.setMuted(true);
    adapter.sendAudio(new Uint8Array([1, 2]));
    adapter.setMuted(false);
    adapter.sendAudio(new Uint8Array([3, 4]));
    adapter.endAudio();

    const sent = socket.sentObjects();
    expect(sent.filter((message) => message["realtimeInput"] !== undefined && "audio" in (message["realtimeInput"] as object))).toHaveLength(1);
    expect(sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
    expect(adapter.audioFrameCounts).toEqual({ sent: 1, dropped: 1 });
  });

  it("carries a sentence across a reopen as one utterance, with the audio said meanwhile", async () => {
    const { socket, adapter, utterances, nextSocket, states } = await started();
    socket.deliver({ serverContent: { interimInputTranscription: { text: "mở file index" } } });
    const reopened = nextSocket();
    // A close after a working session is the provider's ten-minute limit: the recognizer reopens with its context.
    socket.drop(1000, "session limit");

    // Half a sentence is not dispatched as if it were finished.
    expect(utterances.filter((utterance) => utterance.isFinal)).toEqual([]);
    expect(states.at(-1)).toBe("reconnecting");
    adapter.sendAudio(new Uint8Array([5, 6]));
    adapter.sendAudio(new Uint8Array([7, 8]));

    const second = await reopened;
    second.open();
    second.deliver({ setupComplete: {} });
    expect(second.sentObjects()[0]?.["setup"]).toBeDefined();
    // The words said while it reopened reach the new session rather than being dropped.
    expect(second.sentObjects().filter((message) => message["realtimeInput"] !== undefined)).toHaveLength(2);
    expect(adapter.audioFrameCounts.dropped).toBe(0);

    second.deliver({ serverContent: { interimInputTranscription: { text: "chấm ts" } } });
    second.deliver({ serverContent: { inputTranscription: { text: "chấm ts giúp tui" } } });
    expect(utterances.map((utterance) => [utterance.utteranceId, utterance.isFinal, utterance.text])).toEqual([
      ["voice-1:s0", false, "mở file index"],
      ["voice-1:s0", false, "mở file index chấm ts"],
      ["voice-1:s0", true, "mở file index chấm ts giúp tui"],
    ]);
  });

  it("finalizes a carried sentence on its own when the session ended exactly as the sentence did", async () => {
    const { socket, utterances, nextSocket } = await started({ carryTimeoutMs: 20 });
    socket.deliver({ serverContent: { interimInputTranscription: { text: "chạy pnpm test" } } });
    const reopened = nextSocket();
    socket.drop(1000, "session limit");
    const second = await reopened;
    second.open();
    second.deliver({ setupComplete: {} });

    // Nothing more is said: the carried words are the whole sentence, not the start of the next one.
    await new Promise((resolve) => setTimeout(resolve, 60));
    second.deliver({ serverContent: { inputTranscription: { text: "mở file index" } } });
    expect(utterances.filter((utterance) => utterance.isFinal).map((utterance) => [utterance.utteranceId, utterance.text, utterance.settledBy])).toEqual([
      ["voice-1:s0", "chạy pnpm test", "session-end"],
      ["voice-1:s1", "mở file index", "provider"],
    ]);
  });

  it("does not finalize a carried sentence the reopened session goes on with", async () => {
    const { socket, utterances, nextSocket } = await started({ carryTimeoutMs: 20 });
    socket.deliver({ serverContent: { interimInputTranscription: { text: "mở file" } } });
    const reopened = nextSocket();
    socket.drop(1000, "session limit");
    const second = await reopened;
    second.open();
    second.deliver({ setupComplete: {} });
    second.deliver({ serverContent: { interimInputTranscription: { text: "index" } } });

    await new Promise((resolve) => setTimeout(resolve, 60));
    second.deliver({ serverContent: { inputTranscription: { text: "index chấm ts" } } });
    expect(utterances.filter((utterance) => utterance.isFinal).map((utterance) => utterance.text)).toEqual(["mở file index chấm ts"]);
  });

  it("leaves an unfinished hypothesis as the last interim, not a final, when recognition cannot continue", async () => {
    const { socket, utterances, states } = await started({ maxReopens: 0 });
    socket.deliver({ serverContent: { interimInputTranscription: { text: "mở file" } } });
    socket.drop(1011, "internal");
    expect(states.at(-1)).toBe("failed");
    expect(utterances.map((utterance) => utterance.isFinal)).toEqual([false]);
  });

  it("gives up on a setup that never completes, within its bound", async () => {
    const h = harness({ setupTimeoutMs: 20 });
    const created = h.nextSocket();
    const starting = h.adapter.start({ sessionId: "voice-5", tokenProvider: async () => CREDENTIAL });
    const socket = await created;
    socket.open();
    await expect(starting).rejects.toThrow("did not complete within 20 ms");
    expect(socket.closed).toBe(true);
    expect(h.adapter.state).toBe("failed");
  });

  it("releases a start still waiting for setup when it is stopped", async () => {
    const h = harness();
    const created = h.nextSocket();
    const starting = h.adapter.start({ sessionId: "voice-6", tokenProvider: async () => CREDENTIAL });
    const socket = await created;
    await h.adapter.stop();
    await expect(starting).rejects.toThrow("stopped before it was listening");
    expect(socket.closed).toBe(true);
    socket.open();
    socket.deliver({ setupComplete: {}, serverContent: { inputTranscription: { text: "too late" } } });
    expect(socket.sent).toEqual([]);
    expect(h.utterances).toEqual([]);
    expect(h.adapter.state).toBe("ended");
  });

  it("stops while the credential is pending and ignores an empty result after cancellation", async () => {
    const h = harness();
    let supply!: (value: string) => void;
    const credential = new Promise<string>((resolve) => { supply = resolve; });
    const starting = h.adapter.start({ sessionId: "voice-6", tokenProvider: () => credential });
    await h.adapter.stop();
    await expect(starting).rejects.toThrow("stopped before it was listening");
    supply("");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.sockets).toHaveLength(0);
    expect(h.adapter.state).toBe("ended");
  });

  it("stays ended if stopped during a reopen", async () => {
    const { adapter, socket, nextSocket, states } = await started();
    const reopened = nextSocket();
    socket.drop();
    const pending = await reopened;
    await adapter.stop();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(pending.closed).toBe(true);
    expect(states.slice(-2)).toEqual(["reconnecting", "ended"]);
  });

  it("fails rather than reopening forever when the provider keeps closing", async () => {
    const { socket, states } = await started({ maxReopens: 0 });
    socket.drop(1011, "internal");
    expect(states.at(-1)).toBe("failed");
  });

  it("rejects the start when the provider refuses the setup, and when the socket closes before it", async () => {
    const refused = harness();
    const created = refused.nextSocket();
    const starting = refused.adapter.start({ sessionId: "voice-2", tokenProvider: async () => CREDENTIAL });
    const socket = await created;
    socket.open();
    socket.deliver({ error: { message: "model not found" } });
    await expect(starting).rejects.toThrow("model not found");
    expect(socket.closed).toBe(true);
    socket.deliver({ setupComplete: {} });
    expect(refused.adapter.state).toBe("failed");

    const dropped = harness();
    const createdAgain = dropped.nextSocket();
    const startingAgain = dropped.adapter.start({ sessionId: "voice-3", tokenProvider: async () => CREDENTIAL });
    (await createdAgain).drop(1008, "policy");
    await expect(startingAgain).rejects.toThrow("closed before setup");
  });

  it("refuses an empty credential without opening anything", async () => {
    const h = harness();
    await expect(h.adapter.start({ sessionId: "voice-4", tokenProvider: async () => "" })).rejects.toThrow("no credential");
    expect(h.sockets).toHaveLength(0);
  });

  it("stops cleanly and does not reopen after a stop", async () => {
    const { socket, adapter, sockets } = await started();
    await adapter.stop();
    socket.drop(1000, "");
    expect(socket.closed).toBe(true);
    expect(adapter.state).toBe("ended");
    expect(sockets).toHaveLength(1);
  });

  it("describes what it can do without claiming confidence or language it does not report", () => {
    const { adapter } = harness();
    expect(adapter.capabilities).toMatchObject({ interimResults: true, confidence: "none", languageDetection: false, vocabulary: true });
  });
});
