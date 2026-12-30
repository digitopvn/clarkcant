import { assembleUtterance, type VoiceState, type VoiceTranscriptFragment } from "@clarkcant/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GeminiLiveAdapter, type GeminiLiveOptions, type LiveSocket } from "../src/gemini-live.ts";
import type { GeminiLiveUsage, VoiceActivity } from "../src/index.ts";
import {
  DEFAULT_LIVE_MODEL,
  buildAudioMessage,
  buildSetupMessage,
  SILENCE_BEFORE_TURN_END_MS,
  buildTextMessage,
  containsCredential,
  parseServerMessage,
  sampleRateFromMime,
} from "../src/protocol.ts";

/**
 * A socket that records what was sent and lets a test deliver what the provider would.
 *
 * The transport is injected rather than mocked, so these tests exercise the adapter's real
 * mapping code with no network, no key and no quota.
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

  // Test-side controls.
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

const CREDENTIAL = "test-credential-value";

/** Start a connect and hand back the socket once the adapter has created it. */
async function begin(options: GeminiLiveOptions = {}): Promise<{ adapter: GeminiLiveAdapter; socket: FakeSocket; connected: Promise<void>; url: string }> {
  let resolver: (() => void) | undefined;
  const created = new Promise<void>((resolve) => {
    resolver = resolve;
  });
  let socket: FakeSocket | undefined;
  let url = "";

  const adapter = new GeminiLiveAdapter({
    ...options,
    createSocket: (endpoint) => {
      url = endpoint;
      socket = new FakeSocket();
      resolver?.();
      return socket;
    },
    now: () => "2026-09-17T00:00:00.000Z" as never,
  });

  const connected = adapter.connect({ sessionId: "session-1", tokenProvider: async () => CREDENTIAL });
  await created;
  if (socket === undefined) throw new Error("the adapter never created a socket");
  return { adapter, socket, connected, url };
}

describe("the setup message", () => {
  it("asks for audio, enables both transcripts, and pins the measured model", () => {
    const message = buildSetupMessage() as { setup: Record<string, unknown> };
    expect(DEFAULT_LIVE_MODEL).toBe("gemini-live-1");
    expect(message.setup["model"]).toBe("models/gemini-live-1");
    expect(message.setup["generationConfig"]).toEqual({ responseModalities: ["AUDIO"] });
    expect(message.setup["inputAudioTranscription"]).toEqual({});
    expect(message.setup["outputAudioTranscription"]).toEqual({});
  });

  it.each(["gemini-live-1", "gemini-4-live", "gemini-3.8-live"])("preserves the requested Live model on the wire (%s)", async (model) => {
    const { adapter, socket, connected } = await begin({ model });
    socket.open();
    expect(socket.sentObjects()).toEqual([buildSetupMessage({ model })]);
    expect(socket.sentObjects()[0]).toMatchObject({ setup: { model: `models/${model}` } });
    socket.deliver({ setupComplete: {} });
    await connected;
    await adapter.disconnect();
  });

  it("keeps the provider's fast default without extra generation options", () => {
    const serialised = JSON.stringify(buildSetupMessage({ systemInstruction: "be brief" }));
    expect(serialised).not.toContain("thinking");
    expect(serialised).not.toContain("affective");
  });

  it("omits the system instruction entirely when none was given, rather than sending an empty one", () => {
    const message = buildSetupMessage() as { setup: Record<string, unknown> };
    expect("systemInstruction" in message.setup).toBe(false);
  });

  it("asks the provider to finish a turn on a silence run, without which nothing is ever answered", () => {
    /*
     * The field that decides whether a live session answers at all.
     *
     * Measured against the real endpoint: with no `realtimeInputConfig`, a session streaming real speech started
     * activity and then produced two messages and no reply for as long as the audio ran — no input transcription, no
     * model turn — while looking perfectly live. With `silenceDurationMs` set, the same audio produced 65 messages, a
     * transcript and a spoken answer. Of the fields `automaticActivityDetection` offers, only this one changed the
     * outcome, which is why it is the only one sent.
     */
    const message = buildSetupMessage() as { setup: Record<string, unknown> };

    expect(message.setup["realtimeInputConfig"]).toEqual({
      automaticActivityDetection: { silenceDurationMs: SILENCE_BEFORE_TURN_END_MS },
    });
    // A zero here would be the same as omitting the field, so the value has to mean something.
    expect(SILENCE_BEFORE_TURN_END_MS).toBeGreaterThan(0);
  });
});

describe("the credential", () => {
  it("only opens the replacement when a connecting listener starts a new session", async () => {
    let supply!: (value: string) => void;
    const credential = new Promise<string>((resolve) => { supply = resolve; });
    const requested: string[] = [];
    const states: VoiceState[] = [];
    const sockets: FakeSocket[] = [];
    const adapter = new GeminiLiveAdapter({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    let replacing = false;
    let replacement!: Promise<void>;
    adapter.onStateChange((state) => {
      if (state !== "connecting" || replacing) return;
      replacing = true;
      void adapter.disconnect();
      replacement = adapter.connect({ sessionId: "second", tokenProvider: () => {
        requested.push("second");
        return credential;
      } });
    });
    adapter.onStateChange((state) => states.push(state));
    const original = adapter.connect({ sessionId: "first", tokenProvider: async () => {
      requested.push("first");
      return "obsolete";
    } });
    await expect(original).rejects.toThrow(/disconnect/);
    const before = sockets.length;
    supply(CREDENTIAL);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect({ requested, states, before, total: sockets.length }).toEqual({
      requested: ["second"], states: ["idle", "ended", "connecting"], before: 0, total: 1,
    });
    sockets[0]!.open();
    sockets[0]!.deliver({ setupComplete: {} });
    await replacement;
    expect(states).toEqual(["idle", "ended", "connecting", "listening"]);
    await adapter.disconnect();
  });

  it("closes a socket replaced during construction before it can complete another session", async () => {
    let supply!: (value: string) => void;
    const credential = new Promise<string>((resolve) => { supply = resolve; });
    const sockets: FakeSocket[] = [];
    let replacement!: Promise<void>;
    const adapter = new GeminiLiveAdapter({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        if (sockets.length === 1) {
          void adapter.disconnect();
          replacement = adapter.connect({ sessionId: "second", tokenProvider: () => credential });
        }
        return socket;
      },
    });
    const original = adapter.connect({ sessionId: "first", tokenProvider: async () => "obsolete" });
    await expect(original).rejects.toThrow(/disconnect/);
    const old = sockets[0]!;
    old.open();
    old.deliver({ setupComplete: {} });
    expect({ closed: old.closed, sent: old.sent.length, state: adapter.state }).toEqual({
      closed: true, sent: 0, state: "connecting",
    });
    supply(CREDENTIAL);
    await new Promise<void>((resolve) => setImmediate(resolve));
    sockets[1]!.open();
    sockets[1]!.deliver({ setupComplete: {} });
    await replacement;
    expect(adapter.state).toBe("listening");
    await adapter.disconnect();
  });

  it("disconnects while the credential is pending and never opens a socket with the late result", async () => {
    let supply!: (value: string) => void;
    const credential = new Promise<string>((resolve) => { supply = resolve; });
    const sockets: FakeSocket[] = [];
    const adapter = new GeminiLiveAdapter({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    const connected = adapter.connect({ sessionId: "voice-1", tokenProvider: () => credential });
    await adapter.disconnect();
    await expect(connected).rejects.toThrow(/disconnect/);
    supply(CREDENTIAL);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sockets).toHaveLength(0);
    expect(adapter.state).toBe("ended");
  });

  it("travels in the socket URL and in no message body", async () => {
    const { adapter, socket, connected, url } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    expect(url).toContain(encodeURIComponent(CREDENTIAL));
    expect(socket.sent.length).toBeGreaterThan(0);
    for (const payload of socket.sent) {
      expect(containsCredential(payload, CREDENTIAL)).toBe(false);
    }

    adapter.sendAudio(new Uint8Array([1, 2, 3, 4]));
    for (const payload of socket.sent) {
      expect(containsCredential(payload, CREDENTIAL)).toBe(false);
    }
  });

  it("refuses to open a session when the credential is empty", async () => {
    const adapter = new GeminiLiveAdapter({ createSocket: () => new FakeSocket() });
    await expect(adapter.connect({ sessionId: "s", tokenProvider: async () => "" })).rejects.toThrow(/no credential/);
  });

  it("reports the credential gate without consuming a credential", () => {
    const adapter = new GeminiLiveAdapter();
    expect(adapter.credentialAvailable(async () => CREDENTIAL)).toBe(true);
    expect(adapter.credentialAvailable("not a function" as never)).toBe(false);
  });
});

describe("sending audio", () => {
  it("drops frames sent before the session is ready, rather than queueing speech for later", async () => {
    const { adapter, socket } = await begin();
    adapter.sendAudio(new Uint8Array([1, 2]));
    expect(socket.sentObjects().some((m) => "realtimeInput" in m)).toBe(false);
    expect(adapter.audioFrameCounts).toEqual({ sent: 0, dropped: 1 });
  });

  it("forwards frames once ready, with the rate the provider reads", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    adapter.sendAudio(new Uint8Array([1, 2, 3, 4]));
    const audio = socket.sentObjects().find((m) => "realtimeInput" in m) as
      | { realtimeInput: { audio: { mimeType: string; data: string } } }
      | undefined;
    expect(audio?.realtimeInput.audio.mimeType).toBe("audio/pcm;rate=16000");
    expect(audio?.realtimeInput.audio.data).toBe(Buffer.from([1, 2, 3, 4]).toString("base64"));
    expect(adapter.audioFrameCounts.sent).toBe(1);
  });

  it("sends nothing while muted, and counts the frames it refused", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    adapter.setMuted(true);
    adapter.sendAudio(new Uint8Array([9, 9]));
    expect(socket.sentObjects().some((m) => "realtimeInput" in m)).toBe(false);

    adapter.setMuted(false);
    adapter.sendAudio(new Uint8Array([9, 9]));
    expect(adapter.audioFrameCounts).toEqual({ sent: 1, dropped: 1 });
  });

  it("refuses an implausibly large frame instead of forwarding a stuck producer", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    adapter.sendAudio(new Uint8Array(600 * 1024));
    expect(adapter.audioFrameCounts).toEqual({ sent: 0, dropped: 1 });
  });
});

describe("state", () => {
  it.each(["activity", "transcription"])("marks microphone output pending before reporting %s", async (source) => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    const pending: (typeof adapter.pendingOutput)[] = [];
    adapter.onVoiceActivity(() => pending.push(adapter.pendingOutput));
    adapter.onTranscript(() => pending.push(adapter.pendingOutput));
    adapter.sendAudio(new Uint8Array([0, 0]));
    expect(adapter.pendingOutput).toBeUndefined();
    if (source === "activity") socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" } });
    else socket.deliver({ serverContent: { inputTranscription: { text: "first", finished: true } } });
    expect(pending).toEqual(["microphone"]);
    expect(adapter.state).toBe("listening");
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(adapter.pendingOutput).toBeUndefined();
  });

  it("keeps microphone output pending across the interrupted reply's completion", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    adapter.speak("previous reply");
    expect(adapter.pendingOutput).toBe("speech");
    socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "2s" } });
    socket.deliver({ serverContent: { interrupted: true, waitingForInput: true, turnComplete: true } });
    expect(adapter.pendingOutput).toBe("microphone");
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(adapter.pendingOutput).toBeUndefined();
  });

  it("signals interrupted playback even when already listening, but lets completed audio drain", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    const events: string[] = [];
    adapter.onStateChange((state) => events.push(state));
    const unsubscribe = adapter.onPlaybackInterrupted(() => events.push("interrupted"));
    const part = { inlineData: { data: "AAA=", mimeType: "audio/pcm;rate=24000" } };
    const audio = { serverContent: { modelTurn: { parts: [part] } } };

    socket.deliver(audio);
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(events.splice(0)).toEqual(["listening", "speaking", "listening"]);

    socket.deliver(audio);
    socket.deliver({ serverContent: { interrupted: true } });
    expect(events.splice(0)).toEqual(["speaking", "interrupted", "listening"]);
    socket.deliver({ serverContent: { interrupted: true, turnComplete: true } });
    unsubscribe();
    socket.deliver({ serverContent: { interrupted: true } });
    expect(events).toEqual(["interrupted"]);
    expect(socket.closed).toBe(false);
  });

  it("moves connecting to listening to speaking and back to listening", async () => {
    const { adapter, socket, connected } = await begin();
    const seen: VoiceState[] = [];
    adapter.onStateChange((state) => seen.push(state));

    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "", mimeType: "audio/pcm;rate=24000" } }] } } });
    socket.deliver({ serverContent: { turnComplete: true } });

    expect(seen).toContain("connecting");
    expect(seen.at(-1)).toBe("listening");
    // The first audio of a turn is what "speaking" means; there is no separate signal for it.
    expect(socket.sent.length).toBeGreaterThan(0);
  });

  it("tells a late subscriber the current state instead of leaving it guessing", async () => {
    const { socket, adapter, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    const seen: VoiceState[] = [];
    adapter.onStateChange((state) => seen.push(state));
    expect(seen).toEqual(["listening"]);
  });

  it("reports an unexpected close as failed, not as a session the user ended", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.drop(1006, "network gone");
    expect(adapter.state).toBe("failed");
  });

  it("reports a provider error as failed", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.deliver({ error: { message: "quota exceeded" } });
    expect(adapter.state).toBe("failed");
  });

  it("reports a clean disconnect as ended", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    await adapter.disconnect();
    expect(adapter.state).toBe("ended");
    expect(socket.closed).toBe(true);
  });

  it("rejects a pending setup on disconnect and ignores late events from that socket", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    const states: VoiceState[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    adapter.onStateChange((state) => states.push(state));
    await adapter.disconnect();
    await expect(connected).rejects.toThrow(/disconnect/);
    expect(socket.closed).toBe(true);

    socket.open();
    socket.deliver({ setupComplete: {}, serverContent: { inputTranscription: { text: "too late" } } });
    socket.fail("late error");
    socket.drop();
    expect(socket.sent).toEqual([]);
    expect(states).toEqual(["connecting", "ended"]);
    expect(fragments).toEqual([]);
  });

  it("rejects a provider refusal during setup without passing through the provider message", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ error: { message: CREDENTIAL } });
    await expect(connected).rejects.toThrow(/setup/);
    await expect(connected).rejects.not.toThrow(CREDENTIAL);
    expect(socket.closed).toBe(true);
    socket.deliver({ setupComplete: {} });
    expect(adapter.state).toBe("failed");
  });
});

describe("Live usage diagnostics", () => {
  it("reports only valid counts from each frame, preserving zero and the provider's own total", async () => {
    const reports: GeminiLiveUsage[] = [];
    const { adapter, socket, connected } = await begin({ onUsage: (usage) => reports.push(usage) });
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({
      sessionResumptionUpdate: { newHandle: "private" },
      usageMetadata: {
        promptTokenCount: 0, responseTokenCount: 3, totalTokenCount: 11,
        label: CREDENTIAL, transcript: "private", price: 1, responseTokensDetails: [{ tokenCount: 5 }],
      },
    });
    socket.deliver({ usageMetadata: { promptTokenCount: 7, responseTokenCount: "9", totalTokenCount: -1 } });
    for (const usageMetadata of [null, [], "private", {}, {
      promptTokenCount: 0.5, responseTokenCount: true, totalTokenCount: Number.MAX_SAFE_INTEGER + 1,
    }]) socket.deliver({ usageMetadata });
    expect(reports).toEqual([{ promptTokenCount: 0, responseTokenCount: 3, totalTokenCount: 11 }, { promptTokenCount: 7 }]);
    expect(adapter.state).toBe("listening");
    await adapter.disconnect();
    socket.deliver({ usageMetadata: { totalTokenCount: 12 } });
    expect(reports).toHaveLength(2);
  });

  it("keeps microphone and reader counts separate even when their observers fail", async () => {
    const microphone: GeminiLiveUsage[] = [];
    const reader: GeminiLiveUsage[] = [];
    const input = await begin({ onUsage: (usage) => { microphone.push(usage); throw new Error("observer failed"); } });
    const output = await begin({ onUsage: async (usage) => { reader.push(usage); throw new Error("observer rejected"); } });
    for (const { socket, connected } of [input, output]) {
      socket.open();
      socket.deliver({ setupComplete: {} });
      await connected;
    }
    const heard: string[] = [];
    const audio: number[][] = [];
    input.adapter.onTranscript((part) => heard.push(part.text));
    output.adapter.onAudio((pcm) => audio.push([...pcm]));
    output.adapter.speak("Still working.");
    output.adapter.onStateChange((state) => {
      if (state === "listening" && !output.adapter.pendingOutput) void output.adapter.disconnect();
    });
    input.socket.deliver({
      usageMetadata: { promptTokenCount: 4 },
      serverContent: { inputTranscription: { text: "Any progress?", finished: true } },
    });
    output.socket.deliver({
      usageMetadata: { responseTokenCount: 2 },
      serverContent: { modelTurn: { parts: [{ inlineData: { data: "AQI=" } }] }, turnComplete: true },
    });
    expect(microphone).toEqual([{ promptTokenCount: 4 }]);
    expect(reader).toEqual([{ responseTokenCount: 2 }]);
    expect(heard).toEqual(["Any progress?"]);
    expect(audio).toEqual([[1, 2]]);
    expect(output.adapter.state).toBe("ended");
    await input.adapter.disconnect();
  });

  it("stops processing the frame if the usage observer ends the session", async () => {
    const { adapter, socket, connected } = await begin({ onUsage: () => { void adapter.disconnect(); } });
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({
      usageMetadata: { totalTokenCount: 1 },
      serverContent: { inputTranscription: { text: "late", finished: true } },
    });
    expect(adapter.state).toBe("ended");
    expect(adapter.pendingOutput).toBeUndefined();
  });
});

describe("Live connection retirement", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["gemini-live-1", "gemini-4-live"])("keeps a correction on the original socket until GoAway expires (%s)", async (model) => {
    const { adapter, socket, connected } = await begin({ model });
    const fragments: VoiceTranscriptFragment[] = [];
    const states: VoiceState[] = [];
    adapter.onStateChange((state) => states.push(state));
    adapter.onTranscript((part) => fragments.push(part));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { inputTranscription: { text: "main" } } });
    socket.deliver({ goAway: { timeLeft: "1.250s" }, sessionResumptionUpdate: { resumable: true, newHandle: "private" } });
    vi.advanceTimersByTime(1249);
    expect(adapter.state).toBe("listening");
    expect(adapter.pendingOutput).toBe("microphone");
    expect(fragments.map((part) => part.isFinal)).toEqual([false]);
    adapter.sendAudio(Uint8Array.of(1, 2));
    socket.deliver({ serverContent: { inputTranscription: { text: " actually dev", finished: true }, turnComplete: true } });
    expect(assembleUtterance(fragments).text).toBe("main actually dev");
    expect(socket.sentObjects()).toEqual([buildSetupMessage({ model }), buildAudioMessage(Uint8Array.of(1, 2))]);
    vi.advanceTimersByTime(1);
    expect(states).toEqual(["connecting", "listening", "listening", "failed"]);
    expect(socket.closed).toBe(true);
    expect(fragments.filter((part) => part.isFinal)).toHaveLength(1);
  });

  it("keeps requested PCM through the earliest GoAway deadline and never retries the reading", async () => {
    const { adapter, socket, connected } = await begin();
    const frames: number[][] = [];
    adapter.onAudio((frame) => frames.push([...frame]));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    adapter.speak("Still working.");
    const audio = (data: string) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] } } });
    socket.deliver(audio("AQI="));
    socket.deliver({ goAway: { timeLeft: "180s" } });
    vi.advanceTimersByTime(500);
    socket.deliver({ goAway: { timeLeft: "1s" } });
    vi.advanceTimersByTime(500);
    for (const timeLeft of ["3s", "-2s", "0.0000000001s", "2147483.648s", "1e9s", 0, null]) {
      socket.deliver({ goAway: { timeLeft } });
    }
    vi.advanceTimersByTime(499);
    expect(adapter.state).toBe("speaking");
    expect(vi.getTimerCount()).toBe(1);
    socket.deliver(audio("AwQ="));
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(adapter.state).toBe("listening");
    vi.advanceTimersByTime(1);
    expect(adapter.state).toBe("failed");
    socket.deliver(audio("BQY="));
    expect(frames).toEqual([[1, 2], [3, 4]]);
    expect(socket.sentObjects().filter((msg) => "clientContent" in msg)).toHaveLength(1);
  });

  it.each(["deadline", "late timer", "provider error", "transport error", "close"])("never commits a prefix or accepts a late final on %s", async (cause) => {
    if (cause === "late timer") {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["performance"] });
    }
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((part) => fragments.push(part));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { inputTranscription: { text: "approve" } }, goAway: { timeLeft: "2s" } });
    if (cause === "deadline" || cause === "late timer") vi.advanceTimersByTime(2000);
    if (cause === "provider error") socket.deliver({ error: { message: "unavailable" } });
    if (cause === "transport error") socket.fail("unavailable");
    if (cause === "close") socket.drop();
    socket.deliver({ serverContent: { inputTranscription: { text: "yes", finished: true }, turnComplete: true } });
    adapter.sendAudio(Uint8Array.of(1, 2));
    adapter.speak("old reply");
    adapter.sendUserText("old request");
    expect(fragments.map((part) => [part.text, part.isFinal])).toEqual([["approve", false]]);
    expect(adapter.state).toBe("failed");
    expect(adapter.pendingOutput).toBeUndefined();
    expect(socket.sentObjects()).toEqual([buildSetupMessage()]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["audio", "interruption", "final"])("respects a disconnect from a listener during %s delivery", async (event) => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ goAway: { timeLeft: "30s" } });
    const stop = () => { void adapter.disconnect(); };
    adapter.onAudio(stop);
    adapter.onPlaybackInterrupted(stop);
    adapter.onTranscript((part) => { if (part.isFinal) stop(); });
    if (event === "audio") socket.deliver({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AQI=" } }] } } });
    if (event === "interruption") socket.deliver({ serverContent: { interrupted: true } });
    if (event === "final") socket.deliver({ serverContent: { inputTranscription: { text: "one" }, turnComplete: true } });
    expect(adapter.state).toBe("ended");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fences old deadlines, callbacks and uncommitted words across an explicit new connection", async () => {
    const sockets: FakeSocket[] = [];
    const adapter = new GeminiLiveAdapter({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        queueMicrotask(() => {
          socket.open();
          socket.deliver({ setupComplete: {} });
        });
        return socket;
      },
    });
    const tokenProvider = async () => CREDENTIAL;
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((part) => fragments.push(part));
    await adapter.connect({ sessionId: "first", tokenProvider });
    const old = sockets[0]!;
    old.deliver({ serverContent: { inputTranscription: { text: "main" } }, goAway: { timeLeft: "1s" } });
    expect(vi.getTimerCount()).toBe(1);
    await adapter.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    expect(adapter.state).toBe("ended");
    await adapter.connect({ sessionId: "second", tokenProvider });
    old.deliver({ goAway: { timeLeft: "0s" }, serverContent: { turnComplete: true } });
    old.fail("late");
    old.drop();
    vi.advanceTimersByTime(2000);
    expect(adapter.state).toBe("listening");
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.sentObjects()).toEqual([buildSetupMessage()]);
    sockets[1]!.deliver({ serverContent: { inputTranscription: { text: "next", finished: true } } });
    expect(fragments.filter((part) => part.isFinal)).toMatchObject([{ voiceSessionId: "second", text: "next" }]);
    await adapter.disconnect();
  });

  it.each(["GoAway", "error", "close"])("rejects setup on %s without disclosing provider details", async (cause) => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    if (cause === "GoAway") socket.deliver({ goAway: { timeLeft: "0s" } });
    if (cause === "error") socket.fail(CREDENTIAL);
    if (cause === "close") socket.drop(1008, CREDENTIAL);
    socket.deliver({ setupComplete: {} });
    await expect(connected).rejects.not.toThrow(CREDENTIAL);
    expect(adapter.state).toBe("failed");
  });
});

describe("input voice activity", () => {
  it("delivers stream positions independently of a final transcript that precedes the end", async () => {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    const events: Array<VoiceActivity | string> = [];
    const unsubscribe = adapter.onVoiceActivity((activity) => events.push(activity));
    adapter.onTranscript((fragment) => events.push(fragment.text));

    socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "1s" } });
    socket.deliver({ serverContent: { inputTranscription: { text: "choose these", finished: true } } });
    socket.deliver({ voiceActivity: { type: "ACTIVITY_END", audioOffset: "5.600s" } });
    socket.deliver({ voiceActivity: null });
    unsubscribe();
    socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "6s" } });
    expect(events).toEqual([{ kind: "start", sample: 16_000 }, "choose these", { kind: "end", sample: 89_600 }, { kind: "invalid" }]);
  });

  it.each([
    ["0s", 0],
    ["0.000031249s", 0],
    ["1.000031250s", 16_001],
    ["0.999999999s", 16_000],
    ["562949953421.311968749s", Number.MAX_SAFE_INTEGER],
  ])("rounds %s to the nearest input sample", (audioOffset, sample) => {
    const events = parseServerMessage(JSON.stringify({ voiceActivity: { type: "ACTIVITY_END", audioOffset } }));
    expect(events).toEqual([{ kind: "voiceActivity", activity: { kind: "end", sample } }]);
  });

  it("rejects missing, malformed and unsafe offsets without inventing a boundary", () => {
    const offsets = [undefined, 1, "", " 1s", "1s ", "-1s", "+1s", ".1s", "1.s", "1", "1ms", "1e2s", "1.0000000000s", "562949953421.311968750s"];
    for (const audioOffset of offsets) {
      const events = parseServerMessage(JSON.stringify({ voiceActivity: { type: "ACTIVITY_START", audioOffset } }));
      expect(events, String(audioOffset)).toEqual([{ kind: "voiceActivity", activity: { kind: "invalid" } }]);
    }
  });
});

describe("transcripts", () => {
  it.each(["finished", "empty final", "turn completion"])("never finalizes a truncated input on %s", async (boundary) => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    const exact = "undo".padEnd(8000);
    socket.deliver({ serverContent: { inputTranscription: { text: exact, finished: true } } });
    expect(fragments.map((f) => f.text.length)).toEqual([8000]);
    socket.deliver({ serverContent: {
      inputTranscription: { text: exact + "actually redo", finished: boundary === "finished" },
      turnComplete: boundary === "turn completion",
    } });
    if (boundary === "empty final") socket.deliver({ serverContent: { inputTranscription: { text: "", finished: true } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "yes", finished: true } } });
    expect(fragments.map((f) => f.text.length)).toEqual([8000]);
    expect(adapter.state).toBe("failed");
    expect(socket.closed).toBe(true);
  });

  it("does not carry a rejected fragment into a new Live connection", async () => {
    const sockets: FakeSocket[] = [];
    const adapter = new GeminiLiveAdapter({
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        queueMicrotask(() => {
          socket.open();
          socket.deliver({ setupComplete: {} });
        });
        return socket;
      },
    });
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    const tokenProvider = async () => CREDENTIAL;
    await adapter.connect({ sessionId: "first", tokenProvider });
    sockets[0]!.deliver({ serverContent: { inputTranscription: { text: "undo" } } });
    sockets[0]!.deliver({ serverContent: { inputTranscription: { text: "x".repeat(8001) } } });
    expect(adapter.inputTooLong).toBe(true);
    await adapter.connect({ sessionId: "second", tokenProvider });
    expect(adapter.inputTooLong).toBe(false);
    expect(adapter.pendingOutput).toBeUndefined();
    sockets[0]!.deliver({ serverContent: { inputTranscription: { text: "late", finished: true } } });
    sockets[1]!.deliver({ serverContent: { turnComplete: true } });
    sockets[1]!.deliver({ serverContent: { inputTranscription: { text: "next", finished: true } } });
    expect(fragments.filter((f) => f.isFinal)).toMatchObject([
      { voiceSessionId: "second", text: "next", fragmentIndex: 0 },
    ]);
    await adapter.disconnect();
  });

  it("keeps output limits independent of the person's next request", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { outputTranscription: { text: "a".repeat(8001) } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "next", finished: true } } });
    expect(fragments.map((f) => [f.role, f.text.length])).toEqual([["assistant", 8000], ["user", 4]]);
    expect(socket.closed).toBe(false);
  });

  it.each(["alone", "together", "followed by completion"])("keeps input across a playback interruption %s", async (order) => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.deliver({ serverContent: { outputTranscription: { text: "Speaking" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "stop", finished: false } } });
    socket.deliver({ serverContent: { interrupted: true, turnComplete: order === "together" } });
    if (order === "followed by completion") socket.deliver({ serverContent: { turnComplete: true } });
    expect(fragments.filter((f) => f.role === "assistant").at(-1)?.isFinal).toBe(true);
    expect(fragments.some((f) => f.role === "user" && f.isFinal)).toBe(false);
    socket.deliver({ serverContent: { inputTranscription: { text: " Alpha", finished: true } } });
    socket.deliver({ serverContent: { turnComplete: true } });
    const user = fragments.filter((f) => f.role === "user");
    expect(user.map((f) => f.isFinal)).toEqual([false, true]);
    expect(assembleUtterance(user).text).toBe("stop Alpha");
    expect(new Set(user.map((f) => f.utteranceId)).size).toBe(1);
  });

  it("accepts a final with no new words after barge-in", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { interrupted: true } });
    socket.deliver({ serverContent: { inputTranscription: { text: "dừng" } } });
    socket.deliver({ serverContent: { inputTranscription: { finished: true } } });
    expect(fragments.map((f) => f.isFinal)).toEqual([false, true]);
    expect(assembleUtterance(fragments).text).toBe("dừng");
  });

  it("turns provider transcription into contract fragments that complete a turn", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));

    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.deliver({ serverContent: { interimInputTranscription: { text: "discard this guess" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "hello there" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: " how are you" } } });
    socket.deliver({ serverContent: { turnComplete: true } });

    const assembly = assembleUtterance(fragments);
    expect(assembly.complete).toBe(true);
    expect(assembly.text).toBe("hello there how are you");
    // Every fragment satisfies the contract, or the parse inside the adapter would have thrown.
    expect(fragments.every((fragment) => fragment.voiceSessionId === "session-1")).toBe(true);
  });

  it("distinguishes an inferred user close from the provider finishing an input transcript", async () => {
    const closes: number[] = [];
    const fragments: VoiceTranscriptFragment[] = [];
    const { adapter, socket, connected } = await begin({ onInferredInputFinal: () => closes.push(fragments.length) });
    adapter.onTranscript((fragment) => fragments.push(fragment));
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    socket.deliver({ serverContent: { inputTranscription: { text: "main" } } });
    socket.deliver({ serverContent: { turnComplete: true } });
    socket.deliver({ serverContent: { inputTranscription: { text: "dev" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: "", finished: true } } });
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(fragments.map((value) => value.isFinal)).toEqual([false, true, false, true]);
    expect(closes).toEqual([1]);
    await adapter.disconnect();
  });

  it("starts a new utterance for the next turn rather than appending to the last", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));

    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.deliver({ serverContent: { inputTranscription: { text: "first" } } });
    socket.deliver({ serverContent: { turnComplete: true } });
    socket.deliver({ serverContent: { inputTranscription: { text: "second" } } });
    socket.deliver({ serverContent: { turnComplete: true } });

    const utterances = new Set(fragments.map((fragment) => fragment.utteranceId));
    expect(utterances.size).toBe(2);
  });

  it("keeps the user's and the model's words in separate utterances", async () => {
    const { adapter, socket, connected } = await begin();
    const fragments: VoiceTranscriptFragment[] = [];
    adapter.onTranscript((fragment) => fragments.push(fragment));

    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;

    socket.deliver({ serverContent: { inputTranscription: { text: "what time is it" } } });
    socket.deliver({ serverContent: { outputTranscription: { text: "it is noon" } } });
    socket.deliver({ serverContent: { turnComplete: true } });

    const user = fragments.filter((fragment) => fragment.role === "user");
    const assistant = fragments.filter((fragment) => fragment.role === "assistant");
    expect(assembleUtterance(user).text).toBe("what time is it");
    expect(assembleUtterance(assistant).text).toBe("it is noon");
  });
});

describe("parsing", () => {
  it("reports GoAway without exposing the resumption handle or discarding the other events", () => {
    const events = parseServerMessage(JSON.stringify({
      goAway: { timeLeft: "179.000000001s" },
      sessionResumptionUpdate: { resumable: true, newHandle: "private" },
      serverContent: { turnComplete: true },
    }));
    expect(events).toEqual([{ kind: "turnComplete" }, { kind: "goAway", timeLeftMs: 179_001 }]);
  });

  it("gives a user role only to the provider's input transcription, never to what the model produced", () => {
    const said = "I'm just a language model and can't help with that.";
    for (const serverContent of [
      { modelTurn: { parts: [{ text: said }] } },
      { outputTranscription: { text: said, finished: true } },
      { modelTurn: { parts: [{ text: said }] }, turnComplete: true },
    ]) {
      const events = parseServerMessage(JSON.stringify({ serverContent }));
      expect(events.filter((event) => event.kind === "transcript" && event.role === "user")).toEqual([]);
    }
  });

  it("reports an unparseable frame rather than dropping it", () => {
    expect(parseServerMessage("not json")).toEqual([{ kind: "unrecognised", keys: ["unparseable"] }]);
  });

  it("reports unknown top-level fields, so a provider upgrade is visible", () => {
    expect(parseServerMessage(JSON.stringify({ somethingNew: {} }))).toEqual([
      { kind: "unrecognised", keys: ["somethingNew"] },
    ]);
  });

  it("stays quiet about frames it understands and does not act on", () => {
    expect(parseServerMessage(JSON.stringify({ usageMetadata: { totalTokenCount: 12 } }))).toEqual([]);
    expect(parseServerMessage(JSON.stringify({ sessionResumptionUpdate: { resumable: true } }))).toEqual([]);
  });

  it("reads several things out of one frame instead of only the first", () => {
    const events = parseServerMessage(
      JSON.stringify({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { data: "AAA=", mimeType: "audio/pcm;rate=24000" } }] },
          outputTranscription: { text: "hi" },
          turnComplete: true,
        },
      }),
    );
    expect(events.map((event) => event.kind)).toEqual(["audio", "transcript", "turnComplete"]);
  });

  it("falls back to the measured output rate when the MIME type does not carry one", () => {
    expect(sampleRateFromMime(undefined)).toBe(24000);
    expect(sampleRateFromMime("audio/pcm;rate=16000")).toBe(16000);
  });

  it("builds a text turn for tests and scripted sessions", () => {
    expect(buildTextMessage("hello")).toEqual({
      clientContent: { turns: [{ role: "user", parts: [{ text: "hello" }] }], turnComplete: true },
    });
  });

  it("carries the input rate in the MIME type where the provider reads it", () => {
    const message = buildAudioMessage(new Uint8Array([0])) as {
      realtimeInput: { audio: { mimeType: string } };
    };
    expect(message.realtimeInput.audio.mimeType).toBe("audio/pcm;rate=16000");
  });
});

/**
 * Reading the agent's reply out loud.
 *
 * The provider's voice, somebody else's words. These tests exist because the two are easy to
 * confuse: the call has to carry the text exactly, and it must not turn into a second question for
 * the model to answer.
 */
describe("reading a given text out loud", () => {
  async function ready(): Promise<{ adapter: GeminiLiveAdapter; socket: FakeSocket }> {
    const { adapter, socket, connected } = await begin();
    socket.open();
    socket.deliver({ setupComplete: {} });
    await connected;
    return { adapter, socket };
  }

  it("explicitly requests verbatim reading only for approved speech", async () => {
    const { adapter, socket } = await ready();

    adapter.speak("Xong rồi: ba tệp đã được chuyển.");

    const turn = socket.sentObjects().find((message) => "clientContent" in message);
    expect(turn).toEqual({
      clientContent: {
        turns: [{ role: "user", parts: [{
          text: "Read the following text aloud verbatim, in its original language. Do not reply, translate or add anything.\n\nXong rồi: ba tệp đã được chuyển.",
        }] }],
        turnComplete: true,
      },
    });
    // The reply is text, not a fabricated audio frame: the provider owns the audio.
    expect(socket.sentObjects().some((message) => "realtimeInput" in message)).toBe(false);
  });

  it("reports a requested turn ending without audio so the next turn cannot inherit playback", async () => {
    const { adapter, socket } = await ready();
    const states: VoiceState[] = [];
    adapter.onStateChange((state) => states.push(state));
    adapter.speak("read this");
    socket.deliver({ serverContent: { turnComplete: true } });
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(states).toEqual(["listening", "listening"]);
  });

  it("keeps a new speech request through late completion of an interrupted turn", async () => {
    const { adapter, socket } = await ready();
    socket.deliver({ serverContent: { interrupted: true } });
    const states: VoiceState[] = [];
    adapter.onStateChange((state) => states.push(state));
    adapter.speak("read this");
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(states).toEqual(["listening"]);
    socket.deliver({ serverContent: { turnComplete: true } });
    expect(states).toEqual(["listening", "listening"]);
  });

  it("says nothing when there is nothing to say", async () => {
    const { adapter, socket } = await ready();
    const before = socket.sent.length;

    adapter.speak("   ");

    // A silent turn still costs a round trip, and the silence it produces reads as a stall.
    expect(socket.sent.length).toBe(before);
  });

  it("is dropped before the session is ready, because setup has to be first on the socket", async () => {
    const { adapter, socket } = await begin();
    socket.open();
    const before = socket.sent.length;

    adapter.speak("quá sớm");

    expect(socket.sent.length).toBe(before);
  });

  it("does not throw when there is no session at all", () => {
    // A caller that has lost its session has nothing to recover with, so this must be a no-op
    // rather than an exception raised at the layer that cannot do anything about it.
    const adapter = new GeminiLiveAdapter({ createSocket: () => {
      throw new Error("no socket should ever be created here");
    } });

    expect(() => adapter.speak("xin chào")).not.toThrow();
  });
});
