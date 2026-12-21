import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  type AppIntentDecision,
  type Instant,
  type RecognitionContext,
  type RecognitionProvenance,
  type RecognizedUtterance,
  type SpeechRecognitionCapabilities,
  type VoiceState,
  instantSchema,
  nodeIdSchema,
} from "@clarkcant/contracts";
import { createConversation, messagesSince, migrate, openDatabase } from "@clarkcant/storage";
import {
  GeminiLiveAdapter,
  GeminiTranscribeLiveAdapter,
  type LiveSocket,
  type SpeechRecognitionAdapter,
  type UtteranceRetry,
  type VoiceActivity,
  type VoiceProviderAdapter,
  buildRecognitionContext,
  recognizerRetry,
} from "@clarkcant/voice-adapters";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeRecognition, recognitionWiring } from "../src/bootstrap/voice-bootstrap.ts";
import { createReplyReader } from "../src/live-reply-reader.ts";
import type { NodeServices } from "../src/services.ts";
import { type VoiceGateway, type VoiceGatewayOptions, attachVoiceGateway } from "../src/voice-session.ts";

/**
 * Where the person's words come from, and what is done to them before they mean anything.
 *
 * A real socket and a real database, with both providers replaced: what is under test is that one settled, canonical
 * utterance is dispatched per thing said - through the same routing a live transcript takes - and that a recognizer
 * that fails leaves the session hearing rather than deaf.
 */

const AT = instantSchema.parse("2026-10-06T03:00:00.000Z") as Instant;
const NODE = nodeIdSchema.parse("node_voice_recognition");
const CONVERSATION = "conv_voice_recognition" as never;
const TOKEN = "test_local_token_value";
const photoEdit = { version: 1, revision: "7858c1cb-912d-4105-8433-c18aa69d6674" };
const CONTEXT: RecognitionContext = buildRecognitionContext({ symbols: ["voiceSession", "voice_session"] });

class FakeLive implements VoiceProviderAdapter {
  readonly provider = "fake-live";
  readonly capabilities = { provider: "fake-live", supportsVoiceSelection: false, voices: [], supportsPreview: false };
  readonly frames: Uint8Array[] = [];
  readonly spoken: string[] = [];
  muted = false;
  disconnected = 0;
  #onTranscript: Parameters<VoiceProviderAdapter["onTranscript"]>[0] | undefined;
  #onState: ((state: VoiceState) => void) | undefined;
  #fragments = 0;
  #index = 0;
  #utterance = 0;

  async connect(): Promise<void> {
    this.#onState?.("listening");
  }
  report(state: VoiceState): void {
    this.#onState?.(state);
  }
  async disconnect(): Promise<void> {
    this.disconnected += 1;
  }
  sendAudio(frame: Uint8Array): void {
    this.frames.push(frame);
  }
  speak(text: string): void {
    this.spoken.push(text);
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }
  onTranscript(listener: Parameters<VoiceProviderAdapter["onTranscript"]>[0]): () => void {
    this.#onTranscript = listener;
    return () => undefined;
  }
  onAudio(): () => void {
    return () => undefined;
  }
  onStateChange(listener: (state: VoiceState) => void): () => void {
    this.#onState = listener;
    return () => undefined;
  }

  /** What the live session's input transcription would report for one sentence: the words, then the close. */
  hear(text: string): void {
    for (const [fragment, isFinal] of [[text, false], ["", true]] as const) {
      this.#onTranscript?.({
        voiceSessionId: "session",
        utteranceId: "session:u" + this.#utterance,
        fragmentIndex: this.#index++,
        isFinal,
        text: fragment,
        role: "user",
        at: AT,
        sequence: ++this.#fragments,
      });
    }
    this.#utterance++;
    this.#index = 0;
  }

  replay(id: number, text: string): void {
    this.#onTranscript?.({
      voiceSessionId: "session", utteranceId: "session:u" + id, fragmentIndex: 0, isFinal: true,
      text, role: "user", at: AT, sequence: ++this.#fragments,
    });
  }

  /** Words only. The sentence is still in progress. */
  hearPartial(text: string): void {
    this.#onTranscript?.({
      voiceSessionId: "session",
      utteranceId: "session:u" + this.#utterance,
      fragmentIndex: this.#index++,
      isFinal: false,
      text,
      role: "user",
      at: AT,
      sequence: ++this.#fragments,
    });
  }
}

class FakeRecognizer implements SpeechRecognitionAdapter {
  readonly provider = "fake-recognizer";
  readonly model = "fake-model";
  readonly capabilities: SpeechRecognitionCapabilities = {
    provider: "fake-recognizer",
    model: "fake-model",
    interimResults: true,
    languageDetection: false,
    confidence: "span",
    vocabulary: true,
    maxVocabularyTerms: 100,
    contextUpdate: "next-connection",
    utteranceRetry: true,
  };
  readonly frames: Uint8Array[] = [];
  started: RecognitionContext | undefined;
  startCount = 0;
  stopped = 0;
  audioEnded = 0;
  muted = false;
  failStart = false;
  /** A provider that accepts the connection and never completes setup: start waits until stopped. */
  hangStart = false;
  #utterance: ((utterance: RecognizedUtterance) => void) | undefined;
  activity: (event: VoiceActivity) => void = () => {};
  onVoiceActivity(listener: (event: VoiceActivity) => void): () => void {
    this.activity = listener;
    return () => { this.activity = () => {}; };
  }
  #state: ((state: VoiceState) => void) | undefined;
  #sequence = 0;
  #release: ((cause: Error) => void) | undefined;

  async start(input: { context?: RecognitionContext }): Promise<void> {
    this.startCount += 1;
    if (this.failStart) throw new Error("socket refused");
    if (this.hangStart) {
      await new Promise<void>((_, reject) => {
        this.#release = reject;
      });
    }
    this.started = input.context;
    this.#state?.("listening");
  }
  async stop(): Promise<void> {
    this.stopped += 1;
    this.#release?.(new Error("stopped"));
  }
  sendAudio(frame: Uint8Array): void {
    this.frames.push(frame);
  }
  endAudio(): void {
    this.audioEnded += 1;
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }
  updateContext(): void {}
  onUtterance(listener: (utterance: RecognizedUtterance) => void): () => void {
    this.#utterance = listener;
    return () => undefined;
  }
  onStateChange(listener: (state: VoiceState) => void): () => void {
    this.#state = listener;
    return () => undefined;
  }

  emit(id: string, text: string, isFinal: boolean, extra: Partial<RecognizedUtterance> = {}): void {
    this.#utterance?.({
      voiceSessionId: "voice-1",
      utteranceId: id,
      revision: this.#sequence,
      isFinal,
      text,
      provider: this.provider,
      model: this.model,
      contextApplied: true,
      at: AT,
      sequence: this.#sequence++,
      ...extra,
    });
  }

  fail(state: "failed" | "ended" | "reconnecting" = "failed"): void {
    this.#state?.(state);
  }
}

/** The provider's socket, for the real recognizer: what it is sent, and what the provider says back. */
class TranscribeSocket implements LiveSocket {
  readonly sent: string[] = [];
  #onOpen: (() => void) | undefined;
  #onMessage: ((payload: string) => void) | undefined;
  #onClose: ((info: { code: number; reason: string }) => void) | undefined;

  send(payload: string): void {
    this.sent.push(payload);
  }
  close(): void {}
  onOpen(listener: () => void): void {
    this.#onOpen = listener;
  }
  onMessage(listener: (payload: string) => void): void {
    this.#onMessage = listener;
  }
  onClose(listener: (info: { code: number; reason: string }) => void): void {
    this.#onClose = listener;
  }
  onError(): void {}

  open(): void {
    this.#onOpen?.();
  }
  deliver(frame: unknown): void {
    this.#onMessage?.(JSON.stringify(frame));
  }
  drop(code: number, reason: string): void {
    this.#onClose?.({ code, reason });
  }
}

/** Wait for a condition the session reaches asynchronously, bounded so a regression fails rather than hangs. */
async function until(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for the condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type Control = Record<string, unknown>;

let running: { gateway: VoiceGateway; server: Server } | undefined;

afterEach(async () => {
  if (running === undefined) return;
  await running.gateway.close();
  await new Promise<void>((resolve) => running?.server.close(() => resolve()));
  running = undefined;
});

async function openBeforeReady(options: Partial<VoiceGatewayOptions>, live: VoiceProviderAdapter, conversation = true, auth: Control = {}) {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  createConversation(db, { conversationId: CONVERSATION, homeNodeId: NODE, title: "voice", at: AT });
  let counter = 0;
  const conductor = { db, nodeId: NODE, now: () => AT, newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}` };
  const services = {
    runtime: { identity: { localToken: TOKEN, nodeId: NODE, ownerPrincipalId: "owner" }, db },
    conductor,
    model: null,
    describe: () => ({ node: "test", platform: "test", arch: "test" }),
  } as unknown as NodeServices;
  const server = createServer();
  const gateway = attachVoiceGateway({ server, services, credential: () => "credential", createAdapter: () => live, ...options });
  running = { gateway, server };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice`);
  const received: Control[] = [];
  const audio: number[][] = [];
  const waiters: Array<{ match: (control: Control) => boolean; resolve: (control: Control) => void }> = [];
  ws.on("message", (data: Buffer, isBinary: boolean) => {
    if (isBinary) {
      audio.push([...data]);
      return;
    }
    const control = JSON.parse(data.toString()) as Control;
    received.push(control);
    for (const waiter of [...waiters]) {
      if (!waiter.match(control)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(control);
    }
  });
  const waitFor = (match: (control: Control) => boolean, label: string): Promise<Control> =>
    new Promise((resolve, reject) => {
      const found = received.find(match);
      if (found !== undefined) {
        resolve(found);
        return;
      }
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 3000);
      waiters.push({
        match,
        resolve: (control) => {
          clearTimeout(timer);
          resolve(control);
        },
      });
    });
  await new Promise<void>((resolve) => ws.on("open", () => resolve()));
  ws.send(JSON.stringify({ type: "auth", token: TOKEN, ...(conversation ? { conversationId: CONVERSATION } : {}), ...auth }));
  return {
    ws,
    db,
    received,
    audio,
    waitFor,
    userLines: (): Array<{ text: unknown; final: unknown }> =>
      received.filter((control) => control["type"] === "transcript" && control["role"] === "user").map((control) => ({ text: control["text"], final: control["final"] })),
    sendAudio: (bytes: number[]): void => ws.send(Buffer.from(bytes), { binary: true }),
    send: (payload: Control): void => ws.send(JSON.stringify(payload)),
  };
}

async function open(options: Partial<VoiceGatewayOptions>, live: VoiceProviderAdapter, conversation = true) {
  const client = await openBeforeReady(options, live, conversation);
  await client.waitFor((control) => control["type"] === "ready", "ready");
  return client;
}

/** An agent that records what it was asked and answers each sentence once. */
function recordingAgent(): { asked: string[]; answer: NonNullable<VoiceGatewayOptions["answer"]> } {
  const asked: string[] = [];
  return {
    asked,
    answer: async ({ text }) => {
      asked.push(text);
      return { reply: `ok ${asked.length}`, recordedMessages: 0 };
    },
  };
}

const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("a microphone turn on the same socket as the spoken answer", () => {
  function liveWithSocket() {
    const socket = new TranscribeSocket();
    const live = new GeminiLiveAdapter({
      createSocket: () => {
        queueMicrotask(() => {
          socket.open();
          socket.deliver({ setupComplete: {} });
        });
        return socket;
      },
    });
    return { socket, live };
  }

  const frame = (data: string) => ({ serverContent: {
    modelTurn: { parts: [{ inlineData: { data, mimeType: "audio/pcm;rate=24000" } }] },
  } });

  describe("preparing a single-use reply reader", () => {
    function setup(first = liveWithSocket()) {
      const next = liveWithSocket();
      const audio: number[][] = [];
      const outcomes: string[] = [];
      let opened = 0;
      const reader = createReplyReader({
        create: () => opened++ === 0 ? first.live : next.live,
        sessionId: "voice-1", tokenProvider: async () => TOKEN, timeoutMs: 30_000,
        play: (pcm) => audio.push([...pcm]), settled: (outcome) => outcomes.push(outcome),
      });
      return { reader, first, next, audio, outcomes, count: () => opened };
    }

    it.each(["connecting", "ready"])("claims a %s reader for exactly one approved reply", async (state) => {
      const { reader, first, next, audio, outcomes, count } = setup();
      reader.prepare();
      reader.prepare();
      expect(reader.busy()).toBe(false);
      if (state === "ready") {
        await until(() => first.live.state === "listening");
        expect(first.socket.sent).toHaveLength(1);
        expect(first.socket.sent[0]).toContain('"setup"');
      }
      reader.read("First answer.");
      expect(reader.busy()).toBe(true);
      reader.prepare();
      reader.read("Unexpected second text.");
      await reader.discardPreparation();
      await until(() => first.live.pendingOutput === "speech");
      expect(count()).toBe(1);
      expect(first.socket.sent.filter((line) => line.includes('"clientContent"'))).toEqual([expect.stringContaining("First answer.")]);
      first.socket.deliver(frame("AQI="));
      first.socket.deliver({ serverContent: { turnComplete: true } });
      expect(reader.busy()).toBe(false);
      expect(first.live.state).toBe("ended");
      reader.read("Next answer.");
      await until(() => next.live.pendingOutput === "speech");
      first.socket.deliver(frame("AwQ="));
      next.socket.deliver(frame("BQY="));
      next.socket.drop(1011, "lost after submission");
      expect(count()).toBe(2);
      expect(audio).toEqual([[1, 2], [5, 6]]);
      expect(outcomes).toEqual(["completed", "failed"]);
    });

    it("counts only complete PCM16 samples from the current reading, regardless of volume", async () => {
      const { reader, first, next, audio, outcomes } = setup();
      reader.prepare();
      reader.read("First answer.");
      await until(() => first.live.pendingOutput === "speech");
      first.socket.deliver(frame("AAAB")); // One silent sample and a trailing byte.
      first.socket.deliver({ serverContent: { turnComplete: true } });
      reader.read("Next answer.");
      await until(() => next.live.pendingOutput === "speech");
      next.socket.deliver(frame(""));
      next.socket.deliver(frame("AQ=="));
      next.socket.deliver({ serverContent: { turnComplete: true } });
      expect(audio).toEqual([[0, 0]]);
      expect(outcomes).toEqual(["completed", "failed"]);
      expect(reader.busy()).toBe(false);
    });

    it.each(["discard", "stop", "lost", "unsolicited audio"])("silently discards an unused reader on %s", async (event) => {
      const { reader, first, next, audio, outcomes } = setup();
      reader.prepare();
      if (event === "discard") await reader.discardPreparation();
      else if (event === "stop") await reader.stop();
      else {
        await until(() => first.live.state === "listening");
        if (event === "lost") first.socket.drop(1011, "setup lost");
        else first.socket.deliver(frame("AQI="));
      }
      expect(first.live.state).toBe(event === "lost" ? "failed" : "ended");
      reader.read("Fresh answer.");
      await until(() => next.live.pendingOutput === "speech");
      expect(first.socket.sent.some((line) => line.includes('"clientContent"'))).toBe(false);
      expect(next.socket.sent.at(-1)).toContain("Fresh answer.");
      await reader.stop();
      expect(audio).toEqual([]);
      expect(outcomes).toEqual([]);
    });

    it.each(["connecting", "listening"])("expires an unused %s reader after five seconds despite repeated preparation", async (state) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const socket = new TranscribeSocket();
      const { reader, first, outcomes, count } = setup(state === "connecting"
        ? { live: new GeminiLiveAdapter({ createSocket: () => socket }), socket }
        : undefined);
      try {
        reader.prepare();
        await vi.advanceTimersByTimeAsync(4_900);
        expect(first.live.state).toBe(state);
        reader.prepare();
        await vi.advanceTimersByTimeAsync(100);
        expect(first.live.state).toBe("ended");
        expect(count()).toBe(1);
        expect(outcomes).toEqual([]);
      } finally {
        await reader.stop();
        vi.useRealTimers();
      }
    });

    it("uses dedicated interim words only to prepare, then reads the answer to the corrected final", async () => {
      const input = liveWithSocket();
      const output = liveWithSocket();
      const agent = recordingAgent();
      const recognizer = new FakeRecognizer();
      const client = await open({
        prepareReply: true, createRecognizer: () => recognizer, createReader: () => output.live, answer: agent.answer,
      }, input.live);
      recognizer.emit("voice-1:s0", "Draft request", false);
      await until(() => output.live.state === "listening");
      expect(output.socket.sent).toHaveLength(1);
      expect(output.socket.sent[0]).toContain('"setup"');
      expect(agent.asked).toEqual([]);
      recognizer.emit("voice-1:s0", "Corrected request", true);
      await until(() => output.live.pendingOutput === "speech");
      expect(agent.asked).toEqual(["Corrected request"]);
      expect(output.socket.sent.at(-1)).toContain("ok 1");
      client.send({ type: "end" });
      await client.waitFor((m) => m["type"] === "ended", "end");
    });
  });

  it("keeps an oversized photo correction from becoming a truncated undo", async () => {
    const { live, socket } = liveWithSocket();
    const client = await openBeforeReady({}, live, false, { photoEdit });
    await client.waitFor((control) => control["photoEditVersion"] === 1, "ready");
    client.sendAudio([0, 1]);
    await until(() => live.audioFrameCounts.sent === 1);
    socket.deliver({ serverContent: { inputTranscription: { text: "undo".padEnd(8000) + "actually redo", finished: true } } });
    await until(() => client.ws.readyState === WebSocket.CLOSED);
    expect(client.received.some((control) => control["type"] === "photo-edit")).toBe(false);
    expect(client.received.some((control) => control["code"] === "VOICE_PHOTO_UNAVAILABLE")).toBe(true);
  });

  it("retires a Live session before an oversized final can complete its prefix", async () => {
    const { live, socket } = liveWithSocket();
    const agent = recordingAgent();
    const client = await open({ answer: agent.answer }, live);
    socket.deliver({ serverContent: { inputTranscription: { text: "yes" } } });
    socket.deliver({ serverContent: { inputTranscription: { text: " ".repeat(8000) + "actually no", finished: true } } });
    socket.deliver({ serverContent: { turnComplete: true } });
    await settle();
    expect(agent.asked).toEqual([]);
    await client.waitFor((control) => control["code"] === "VOICE_INPUT_TOO_LONG", "request to reconnect");
    await until(() => client.ws.readyState === WebSocket.CLOSED);
    expect(messagesSince(client.db, CONVERSATION, 0)).toHaveLength(0);
  });

  it.each(["turn complete", "lost"])("requires a complete Live photo utterance across a pause (%s)", async (boundary) => {
    const { live, socket } = liveWithSocket();
    const client = await openBeforeReady({}, live, false, { photoEdit });
    await client.waitFor((control) => control["photoEditVersion"] === 1, "ready");
    client.sendAudio([0, 1]);
    await until(() => live.audioFrameCounts.sent === 1);
    socket.deliver({ serverContent: { inputTranscription: { text: "Increase brightness" } } });
    await settle();
    expect(client.received).toHaveLength(1);
    if (boundary === "lost") socket.drop(1006, "connection lost");
    socket.deliver({ serverContent: { inputTranscription: { text: " by 20" }, turnComplete: true } });
    await until(() => client.ws.readyState === WebSocket.CLOSED);
    const results = client.received.filter((control) => control["type"] === "photo-edit");
    expect(results).toEqual(boundary === "lost" ? [] : [{
      type: "photo-edit", ...photoEdit, edit: { kind: "adjust", field: "brightness", delta: 20 },
    }]);
  });

  it("ends a text-only reading on barge-in without cancelling a task or accepting late reader audio", async () => {
    const input = liveWithSocket();
    const first = liveWithSocket();
    const next = liveWithSocket();
    const agent = recordingAgent();
    const recognizer = new FakeRecognizer();
    let count = 0;
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer,
      createReader: () => count++ === 0 ? first.live : next.live }, input.live);
    expect(count).toBe(0);
    recognizer.emit("voice-1:s0", "first", true);
    await until(() => first.live.pendingOutput === "speech");
    client.sendAudio([0, 1]);
    await until(() => input.live.audioFrameCounts.sent === 1);
    expect(first.live.audioFrameCounts.sent).toBe(0);
    first.socket.deliver(frame("AQI="));
    await until(() => client.audio.length === 1);
    recognizer.activity({ kind: "start", sample: 16_000 });
    await client.waitFor((m) => m["type"] === "playback-interrupted", "local interruption");
    expect(first.live.state).toBe("ended");
    first.socket.deliver(frame("AwQ="));
    recognizer.emit("voice-1:s1", "dừng", true);
    recognizer.emit("voice-1:s2", "stop Alpha", true);
    await until(() => next.live.pendingOutput === "speech");
    next.socket.deliver(frame("BQY="));
    client.send({ type: "end" });
    await client.waitFor((m) => m["type"] === "ended", "end");
    expect(agent.asked).toEqual(["first", "stop Alpha"]);
    expect(next.live.state).toBe("ended");
    expect(client.audio).toEqual([[1, 2], [5, 6]]);
  });

  it.each(["disconnect", "transcript only"])("keeps the text and reads the next answer after reader failure (%s)", async (failure) => {
    const input = liveWithSocket();
    const first = liveWithSocket();
    const next = liveWithSocket();
    const agent = recordingAgent();
    let count = 0;
    const client = await open({ answer: agent.answer, createReader: () => count++ ? next.live : first.live }, input.live);
    const sentence = (text: string) => input.socket.deliver({ serverContent: { inputTranscription: { text, finished: true } } });
    sentence("one");
    await until(() => first.live.pendingOutput === "speech");
    if (failure === "disconnect") first.socket.drop(1011, "private provider error");
    else first.socket.deliver({ serverContent: { outputTranscription: { text: "ok 1", finished: true }, turnComplete: true } });
    const error = await client.waitFor((m) => m["code"] === "VOICE_ANSWER_FAILED", "reader rejection");
    expect(JSON.stringify(error)).not.toContain("private");
    expect(client.received).toContainEqual(expect.objectContaining({ type: "transcript", role: "assistant", text: "ok 1", final: true }));
    expect(client.received.some((m) => m["state"] === "speaking")).toBe(false);
    sentence("two");
    await until(() => next.live.pendingOutput === "speech");
    expect(next.socket.sent.at(-1)).toContain("ok 2");
    expect(input.socket.sent.some((line) => line.includes("clientContent"))).toBe(false);
    first.socket.deliver(frame("AQI="));
    next.socket.deliver(frame("AwQ="));
    next.socket.deliver({ serverContent: { turnComplete: true } });
    client.send({ type: "end" });
    await client.waitFor((m) => m["type"] === "ended", "end");
    expect(next.live.state).toBe("ended");
    expect(agent.asked).toEqual(["one", "two"]);
    expect(count).toBe(2);
    expect(client.audio).toEqual([[3, 4]]);
    expect(client.received.filter((m) => m["type"] === "error")).toHaveLength(1);
  });

  it.each(["Summary only", ""])("submits the host approval prompt directly with summary %j", async (reply) => {
    const input = liveWithSocket();
    const output = liveWithSocket();
    const client = await open({
      createReader: () => output.live,
      answer: async () => ({
        reply, recordedMessages: 1,
        pendingInteraction: { kind: "approval", approvalId: "appr_9", digest: "sha256:abc123", description: "git clone" },
      }),
    }, input.live);
    input.socket.deliver({ serverContent: { inputTranscription: { text: "clone", finished: true } } });
    const prompt = await client.waitFor((m) => String(m["text"]).includes("git clone"), "the host prompt");
    await until(() => output.live.pendingOutput === "speech");
    expect(client.received.some((m) => m["text"] === "Summary only")).toBe(!!reply);
    expect(output.socket.sent.filter((f) => f.includes('"clientContent"'))).toEqual([expect.stringContaining(String(prompt["text"]))]);
    client.send({ type: "end" });
    await client.waitFor((m) => m["type"] === "ended", "end");
  });

  it("does not attribute a later stop to a reader cancelled before its first frame", async () => {
    const input = liveWithSocket();
    const output = liveWithSocket();
    const recognizer = new FakeRecognizer();
    const asked: string[] = [];
    const client = await open({
      createRecognizer: () => recognizer, createReader: () => output.live,
      answer: async ({ text }) => {
        asked.push(text);
        return text === "first" ? { reply: "first reply", recordedMessages: 0 } : undefined;
      },
    }, input.live);
    recognizer.emit("voice-1:s0", "first", true);
    await until(() => output.live.pendingOutput === "speech");
    recognizer.emit("voice-1:s1", "a silent action", true);
    await until(() => asked.length === 2);
    expect(output.live.state).toBe("ended");
    recognizer.emit("voice-1:s2", "stop", true);
    recognizer.emit("voice-1:s3", "last", true);
    await until(() => asked.includes("last"));
    expect(asked).toEqual(["first", "a silent action", "stop", "last"]);
    client.send({ type: "end" });
    await client.waitFor((m) => m["type"] === "ended", "end");
  });

  it("closes a connecting reader on end before any text can be submitted", async () => {
    const input = liveWithSocket();
    const socket = new TranscribeSocket();
    const reader = new GeminiLiveAdapter({ createSocket: () => socket });
    const client = await open({ createReader: () => reader, answer: recordingAgent().answer }, input.live);
    input.socket.deliver({ serverContent: { inputTranscription: { text: "one", finished: true } } });
    await until(() => reader.state === "connecting");
    client.send({ type: "end" });
    await client.waitFor((m) => m["type"] === "ended", "end");
    socket.open();
    socket.deliver({ setupComplete: {} });
    expect(reader.state).toBe("ended");
    expect(socket.sent).toEqual([]);
  });

  it.each(["before activity", "after completion"])(
    "reads only the approved answer when microphone metadata arrives %s", async (order) => {
      const input = liveWithSocket();
      const output = liveWithSocket();
      const recognizer = new FakeRecognizer();
      const agent = recordingAgent();
      const client = await open({ createRecognizer: () => recognizer, createReader: () => output.live,
        answer: agent.answer }, input.live);
      const frame = (data: string) => ({ modelTurn: { parts: [{ inlineData: { data, mimeType: "audio/pcm;rate=24000" } }] } });
      if (order === "after completion") input.socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" } });
      recognizer.emit("voice-1:s0", "first", true);
      await client.waitFor((control) => control["text"] === "ok 1", "the dedicated answer");
      if (order === "after completion") {
        input.socket.deliver({ voiceActivity: { type: "ACTIVITY_END", audioOffset: "1s" } });
        input.socket.deliver({ serverContent: { turnComplete: true } });
      }
      const texts = (socket: TranscribeSocket) => socket.sent.filter((f) => f.includes('"clientContent"'));
      await until(() => texts(output.socket).length + texts(input.socket).length > 0);
      input.socket.deliver({ serverContent: frame("AQI=") });
      input.socket.deliver({ serverContent: { inputTranscription: { text: "first", finished: true } } });
      output.socket.deliver({ serverContent: { ...frame("AwQ="), turnComplete: true } });
      input.socket.deliver({ serverContent: { ...frame("BQY="), turnComplete: true } });
      client.send({ type: "end" });
      await client.waitFor((control) => control["type"] === "ended", "the end");
      expect(agent.asked).toEqual(["first"]);
      expect(client.audio).toEqual([[3, 4]]);
      expect(texts(input.socket)).toEqual([]);
      expect(texts(output.socket)).toEqual([expect.stringContaining("ok 1")]);
      expect(output.live.audioFrameCounts.sent).toBe(0);
      expect(output.live.state).toBe("ended");
    },
  );

  it.each(["activity", "words", "bundled", "interrupted"])(
    "keeps late Live microphone PCM out after a fast dedicated answer (%s)", async (source) => {
      const { socket, live } = liveWithSocket();
      const recognizer = new FakeRecognizer();
      const agent = recordingAgent();
      const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
      recognizer.emit("voice-1:s0", "first", true);
      await client.waitFor((control) => control["text"] === "ok 1", "the fast dedicated answer");
      const turns = () => socket.sent.filter((frame) => frame.includes('"clientContent"'));
      expect(turns()).toHaveLength(1);

      const inputTranscription = { text: "first", finished: true };
      if (source === "activity") socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" } });
      if (source === "words") socket.deliver({ serverContent: { inputTranscription } });
      socket.deliver({ serverContent: {
        ...(source === "bundled" ? { inputTranscription } : {}),
        ...(source === "interrupted" ? { interrupted: true } : {}),
        modelTurn: { parts: [{ inlineData: { data: "AQI=", mimeType: "audio/pcm;rate=24000" } }] },
        turnComplete: true,
      } });
      expect(turns()).toHaveLength(1);
      recognizer.emit("voice-1:s1", "second", true);
      await client.waitFor((control) => control["text"] === "ok 2", "the next dedicated answer");
      expect(turns()).toHaveLength(2);
      socket.deliver({ serverContent: {
        modelTurn: { parts: [{ inlineData: { data: "AwQ=", mimeType: "audio/pcm;rate=24000" } }] },
        turnComplete: true,
      } });
      client.send({ type: "end" });
      await client.waitFor((control) => control["type"] === "ended", "the end");
      expect(agent.asked).toEqual(["first", "second"]);
      expect(client.audio).toEqual([[3, 4]]);
    },
  );

  it("uses Live activity after the dedicated recognizer fails, before the first word arrives", async () => {
    const { socket, live } = liveWithSocket();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    recognizer.emit("voice-1:s0", "first", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    expect(socket.sent.filter((frame) => frame.includes('"clientContent"'))).toHaveLength(1);
    recognizer.fail();
    socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "1s" } });
    socket.deliver({ serverContent: {
      modelTurn: { parts: [{ inlineData: { data: "AQI=", mimeType: "audio/pcm;rate=24000" } }] },
      turnComplete: true,
    } });
    socket.deliver({ serverContent: { inputTranscription: { text: "next", finished: true }, turnComplete: true } });
    await client.waitFor((control) => control["text"] === "ok 2", "the Live answer");
    expect(agent.asked).toEqual(["first", "next"]);
    expect(client.audio).toEqual([]);
  });

  it.each(["audio", "silent", "waiting", "both"])(
    "keeps the first unsolicited frame out even when the agent answers before it (%s)", async (boundary) => {
      const { socket, live } = liveWithSocket();
      const client = await open({ answer: recordingAgent().answer }, live);
      const turns = () => socket.sent.filter((frame) => frame.includes('"clientContent"'));
      const audio = (data: string) => socket.deliver({
        serverContent: { modelTurn: { parts: [{ inlineData: { data, mimeType: "audio/pcm;rate=24000" } }] } },
      });
      socket.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" } });
      socket.deliver({ serverContent: { inputTranscription: { text: "first", finished: true } } });
      socket.deliver({ voiceActivity: { type: "ACTIVITY_END", audioOffset: "1s" } });
      await client.waitFor((control) => control["text"] === "ok 1", "the fast answer");
      if (boundary === "audio") audio("AQI=");
      if (boundary === "waiting") {
        socket.deliver({ serverContent: { waitingForInput: true } });
        expect(turns()).toEqual([]);
        audio("AQI=");
      }
      const earlyTurns = turns();
      socket.deliver({ serverContent: { waitingForInput: boundary === "both", turnComplete: true } });
      expect(turns()).toEqual([expect.stringContaining("ok 1")]);
      audio("AwQ=");
      socket.deliver({ serverContent: { turnComplete: true } });
      audio("BQY=");
      client.send({ type: "end" });
      await client.waitFor((control) => control["type"] === "ended", "the end");
      expect(client.audio).toEqual([[3, 4]]);
      expect(earlyTurns).toEqual([]);
      expect(turns()).toHaveLength(1);
    },
  );
});

describe("a single photo request with a dedicated recognizer", () => {
  async function openPhoto(recognizer = new FakeRecognizer()) {
    const agent = recordingAgent();
    const live = new FakeLive();
    const otherSources: string[] = [];
    const client = await openBeforeReady({
      createRecognizer: () => recognizer,
      createAdapter: () => { otherSources.push("live"); return live; },
      recognitionContext: async () => { otherSources.push("vocabulary"); return CONTEXT; },
      onRecognition: () => { otherSources.push("normalization"); },
      answer: agent.answer,
      recognizerStartTimeoutMs: 100,
    }, live, false, { photoEdit });
    const capture = async () => {
      await client.waitFor((control) => control["photoEditVersion"] === 1, "ready");
      client.sendAudio([1, 2, 3, 4]);
      await until(() => recognizer.frames.length === 1);
    };
    const stopped = async () => {
      await until(() => client.ws.readyState === WebSocket.CLOSED);
      expect(recognizer.stopped).toBe(1);
      expect(running?.gateway.activeSessionCount()).toBe(0);
      expect(otherSources).toEqual([]);
      expect(agent.asked).toEqual([]);
      expect(client.userLines()).toEqual([]);
      expect(messagesSince(client.db, CONVERSATION, 0)).toEqual([]);
      return client.received.filter((control) => control["type"] === "photo-edit");
    };
    return { client, recognizer, capture, stopped };
  }

  it("takes only the corrected final, without vocabulary, another audio recipient or a second action", async () => {
    const { recognizer, capture, stopped } = await openPhoto();
    await capture();
    expect(recognizer.started).toBeUndefined();
    recognizer.emit("one", "Làm sáng ảnh này", false);
    recognizer.emit("one", "Giảm độ tương phản 20.", true, { settledBy: "provider" });
    recognizer.emit("one", "Undo", true);
    recognizer.emit("two", "Redo", true);
    expect(await stopped()).toEqual([{
      type: "photo-edit", ...photoEdit, edit: { kind: "adjust", field: "contrast", delta: -20 },
    }]);
  });

  it.each(["failed", "ended", "reconnecting", "session-end", "other session", "other utterance", "old revision"] as const)(
    "keeps a final out after %s and never falls back to Live", async (reason) => {
      const { recognizer, capture, stopped } = await openPhoto();
      await capture();
      recognizer.emit("one", "Undo", false);
      if (reason === "session-end") recognizer.emit("one", "Undo", true, { settledBy: "session-end" });
      else if (reason === "other session") recognizer.emit("one", "Undo", true, { voiceSessionId: "stale" });
      else if (reason === "other utterance") recognizer.emit("two", "Undo", true);
      else if (reason === "old revision") recognizer.emit("one", "Undo", true, { revision: 0 });
      else recognizer.fail(reason);
      recognizer.emit("one", "Undo", true, { settledBy: "provider" });
      expect(await stopped()).toEqual([]);
    },
  );

  it.each(["failed", "timeout", "cancelled"])("releases the slot on %s startup without awaiting a blocked start", async (reason) => {
    const recognizer = new FakeRecognizer();
    recognizer.failStart = reason === "failed";
    recognizer.hangStart = !recognizer.failStart;
    const { client, stopped } = await openPhoto(recognizer);
    await until(() => recognizer.startCount === 1);
    if (reason === "cancelled") client.send({ type: "end" });
    expect(await stopped()).toEqual([]);
    expect(client.received.some((control) => control["type"] === "ready")).toBe(false);
  });
});

describe("a session with a dedicated recognizer", () => {
  it("never starts a recognizer when vocabulary arrives after the person ends the session", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    let supply!: (value: RecognitionContext) => void;
    const vocabulary = new Promise<RecognitionContext>((resolve) => { supply = resolve; });
    const client = await openBeforeReady({
      createRecognizer: () => recognizer,
      recognitionContext: () => vocabulary,
    }, live);
    await client.waitFor((control) => control["state"] === "listening", "Live connected");
    live.hearPartial("keep these words");
    client.send({ type: "end" });
    await client.waitFor((control) => control["type"] === "ended", "ended");
    supply(CONTEXT);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(recognizer.startCount).toBe(0);
    expect(client.received.some((control) => control["type"] === "ready")).toBe(false);
    expect(JSON.stringify(messagesSince(client.db, CONVERSATION, 0))).toContain("keep these words");
  });

  it("stops a connecting recognizer when the client drops without waiting for the startup timeout", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    recognizer.hangStart = true;
    const client = await openBeforeReady({ createRecognizer: () => recognizer }, live);
    await until(() => recognizer.startCount === 1);
    client.ws.terminate();
    await until(() => live.disconnected > 0);
    expect(recognizer.stopped).toBe(1);
    expect(running?.gateway.activeSessionCount()).toBe(0);
  });

  it("stops a connecting recognizer if Live fails first", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    recognizer.hangStart = true;
    let fail!: (error: Error) => void;
    live.connect = () => new Promise<void>((_, reject) => { fail = reject; });
    const client = await openBeforeReady({ createRecognizer: () => recognizer }, live);
    await until(() => recognizer.startCount === 1);
    fail(new Error("failed connection with private details"));
    const denial = await client.waitFor((control) => control["type"] === "denied", "failure");
    expect(denial["code"]).toBe("VOICE_CONNECT_FAILED");
    expect(recognizer.stopped).toBe(1);
    expect(denial["message"]).not.toContain("private details");
    expect(running?.gateway.activeSessionCount()).toBe(0);
  });

  it.each(["failed", "ended"] as const)("denies startup if Live reports %s while the recognizer is opening", async (state) => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    let complete: (() => void) | undefined;
    recognizer.start = () => new Promise<void>((resolve) => { complete = resolve; });
    const client = await openBeforeReady({ createRecognizer: () => recognizer }, live);
    await client.waitFor((control) => control["state"] === "listening", "Live connected");
    await until(() => complete !== undefined);
    live.report(state);
    complete!();
    const outcome = await client.waitFor((control) => control["type"] === "denied" || control["type"] === "ready", "startup result");
    expect(outcome).toMatchObject({ type: "denied", code: "VOICE_CONNECT_FAILED" });
    expect(recognizer.stopped).toBe(1);
    expect(live.disconnected).toBe(1);
    expect(running?.gateway.activeSessionCount()).toBe(0);
    expect(client.received.some((control) => control["type"] === "ready")).toBe(false);
  });

  it.each(["failed", "ended"] as const)("falls back if the recognizer reports %s while Live is opening", async (state) => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    let complete!: () => void;
    live.connect = () => new Promise<void>((resolve) => { complete = resolve; });
    const client = await openBeforeReady({ createRecognizer: () => recognizer }, live);
    await until(() => recognizer.startCount === 1);
    recognizer.fail(state);
    complete();
    await client.waitFor((control) => control["type"] === "ready", "Live fallback");
    expect(recognizer.stopped).toBe(1);
    recognizer.emit("stale", "too late", true);
    live.hear("still listening");
    await client.waitFor((control) => control["final"] === true, "Live final");
    expect(client.userLines().filter((line) => line.final)).toEqual([{ text: "still listening", final: true }]);
  });

  it("ignores a successful start that races a terminal recognizer state", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    recognizer.start = async () => recognizer.fail();
    const client = await open({ createRecognizer: () => recognizer }, live);
    expect(recognizer.stopped).toBe(1);
    live.hear("still listening");
    await client.waitFor((control) => control["final"] === true, "Live final");
  });

  it.each(["Retake screenshot 1.", "Thử lại ảnh dashboard.", "Chụp ảnh trang web của Multix.", "Run pnpm test.", "yes"])("never routes %s from an interim, a session-end flush or a replay", async (text) => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);

    recognizer.emit("voice-1:s0", text, false);
    recognizer.emit("voice-1:s0", text, true, { settledBy: "session-end" });
    recognizer.emit("voice-1:s0", text, true, { settledBy: "provider" });
    recognizer.activity({ kind: "start", sample: 16_000 });
    recognizer.emit("voice-1:s1", "Chụp lại hình thứ hai, bỏ sidebar.", true, { settledBy: "provider" });
    await client.waitFor((control) => control["role"] === "assistant", "the settled reply");
    expect(agent.asked).toEqual(["Chụp lại hình thứ hai, bỏ sidebar."]);
    expect(client.userLines().filter((line) => line.final)).toEqual([{ text: agent.asked[0], final: true }]);
  });

  it("shows interim hypotheses, and dispatches only the settled final, once, in its canonical spelling", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open(
      { createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: agent.answer },
      live,
    );
    expect(recognizer.started).toBe(CONTEXT);

    recognizer.emit("voice-1:s0", "sửa lỗi stale", false);
    recognizer.emit("voice-1:s0", "sửa lỗi stale closer trong use effect", false);
    recognizer.emit("voice-1:s0", "sửa lỗi stale closer trong use effect", true);
    // The same utterance finalized again - a provider repeat, or a late revision - is not a second sentence.
    recognizer.emit("voice-1:s0", "sửa lỗi stale closer trong use effect", true);

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    await settle();
    expect(agent.asked).toEqual(["sửa lỗi stale closure trong useEffect"]);
    expect(client.userLines()).toEqual([
      { text: "sửa lỗi stale", final: false },
      { text: "sửa lỗi stale closer trong use effect", final: false },
      { text: "sửa lỗi stale closure trong useEffect", final: true },
    ]);
  });

  it("ignores the live session's reading of the same audio, so one sentence is never two messages", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: agent.answer }, live);

    live.hear("sửa lỗi stay closer trong use effect");
    recognizer.emit("voice-1:s0", "sửa lỗi stale closure trong useEffect", true);

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    await settle(450);
    expect(agent.asked).toEqual(["sửa lỗi stale closure trong useEffect"]);
    expect(client.userLines().filter((line) => line.text === "sửa lỗi stay closer trong use effect")).toEqual([]);
  });

  it("keeps a later voice onset separate from an earlier interim still awaiting its final", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    recognizer.emit("voice-1:s0", "begin", false);
    recognizer.activity({ kind: "start", sample: 16_000 });
    recognizer.emit("voice-1:s0", "begin", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    expect(live.spoken).toEqual([]);
    recognizer.emit("voice-1:s1", "continue", true);
    await client.waitFor((control) => control["text"] === "ok 2", "the new answer");
    expect(agent.asked).toEqual(["begin", "continue"]);
    expect(live.spoken).toEqual(["ok 2"]);
  });

  it("remembers dedicated activity arriving while the previous final awaits dispatch", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    live.report("speaking");
    recognizer.emit("voice-1:s0", "begin", true);
    recognizer.activity({ kind: "start", sample: 16_000 });
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    live.report("listening");
    expect(live.spoken).toEqual([]);
    recognizer.emit("voice-1:s1", "stop", false);
    recognizer.emit("voice-1:s1", "stop Alpha", false);
    recognizer.emit("voice-1:s1", "stop Alpha", true);
    await client.waitFor((control) => control["text"] === "ok 2", "the named request");
    expect(agent.asked).toEqual(["begin", "stop Alpha"]);
    expect(live.spoken).toEqual(["ok 2"]);
  });

  it("discards a deferred reply at the first dedicated words and still answers the new request", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    live.report("speaking");
    recognizer.emit("voice-1:s0", "begin", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    recognizer.emit("voice-1:s1", "stop", false);
    live.report("listening");
    expect(live.spoken).toEqual([]);
    recognizer.emit("voice-1:s1", "stop Alpha", true);
    await client.waitFor((control) => control["text"] === "ok 2", "the named request");
    expect(agent.asked).toEqual(["begin", "stop Alpha"]);
    expect(live.spoken).toEqual(["ok 2"]);
  });

  it("silences speech on a dedicated final once without swallowing near matches or longer requests", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    recognizer.emit("voice-1:s0", "begin", true);
    await client.waitFor((control) => control["role"] === "assistant", "the answer");
    recognizer.emit("voice-1:s1", "dừng", false);
    await settle();
    expect(agent.asked).toEqual(["begin"]);
    recognizer.emit("voice-1:s1", "dừng", true);
    recognizer.emit("voice-1:s1", "dừng", true);
    recognizer.emit("voice-1:s2", "đúng", true);
    recognizer.emit("voice-1:s3", "stop Alpha", true);
    await client.waitFor((control) => control["text"] === "stop Alpha", "the named request");
    await settle();
    expect(agent.asked).toEqual(["begin", "đúng", "stop Alpha"]);
    expect(client.userLines().filter((line) => line.final && line.text === "dừng")).toHaveLength(1);
  });

  it("dispatches successive utterances in the order they were said", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);

    recognizer.emit("voice-1:s0", "câu thứ nhất", true);
    recognizer.emit("voice-1:s1", "câu thứ hai", true);

    await client.waitFor((control) => control["type"] === "transcript" && control["text"] === "ok 2", "the second answer");
    expect(agent.asked).toEqual(["câu thứ nhất", "câu thứ hai"]);
    expect(live.spoken).toEqual(["ok 2"]);
  });

  it("routes the canonical text through the app-intent path exactly as a live transcript", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const seen: string[] = [];
    const decision: AppIntentDecision = { kind: "intent", intent: { kind: "settings.open" }, requiresConfirmation: false, readBack: "Mở Settings." };
    const client = await open(
      {
        createRecognizer: () => recognizer,
        recognitionContext: async () => CONTEXT,
        resolveAppIntent: ({ text }) => {
          seen.push(text);
          return decision;
        },
      },
      live,
    );

    recognizer.emit("voice-1:s0", "mở settings", true);

    const frame = await client.waitFor((control) => control["type"] === "app-intent", "the app-intent frame");
    expect(frame["decision"]).toEqual(decision);
    expect(seen).toEqual(["mở settings"]);
    expect(live.spoken).toEqual(["Mở Settings."]);
  });

  it("sends the audio to both, and the mute to both", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const client = await open({ createRecognizer: () => recognizer }, live);

    client.sendAudio([1, 2, 3, 4]);
    client.send({ type: "mute", muted: true });
    await settle();

    expect(live.frames.map((frame) => [...frame])).toEqual([[1, 2, 3, 4]]);
    expect(recognizer.frames.map((frame) => [...frame])).toEqual([[1, 2, 3, 4]]);
    expect(live.muted).toBe(true);
    expect(recognizer.muted).toBe(true);
    // The sentence before the mute is finalized now, not left open to be joined to whatever is said after it.
    expect(recognizer.audioEnded).toBe(1);
  });

  it("opens on the live transcription when the recognizer never finishes opening", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    recognizer.hangStart = true;
    const agent = recordingAgent();
    const client = await open(
      { createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: agent.answer, recognizerStartTimeoutMs: 50 },
      live,
    );
    expect(recognizer.stopped).toBe(1);

    live.hear("sửa lỗi stale closer trong use effect");
    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closure trong useEffect"]);
  });

  it("falls back within the startup bound when vocabulary is late and never starts a second source", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    let supply!: (value: RecognitionContext) => void;
    const vocabulary = new Promise<RecognitionContext>((resolve) => { supply = resolve; });
    const client = await open({
      createRecognizer: () => recognizer,
      recognitionContext: () => vocabulary,
      recognizerStartTimeoutMs: 50,
    }, live);
    supply(CONTEXT);
    live.hear("still listening");
    await client.waitFor((control) => control["type"] === "transcript" && control["final"] === true, "Live final");
    expect(recognizer.startCount).toBe(0);
  });

  it("falls back without doubling a sentence the live reading finished late", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);

    recognizer.emit("voice-1:s0", "sửa lỗi stale closure nhé", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    // The live reading of that same sentence arrives after the recognizer delivered it.
    live.hearPartial("sửa lỗi stale closure nhé");
    await settle(60);
    live.hearPartial(" mở file");
    recognizer.emit("voice-1:s1", "mở", false);
    recognizer.fail();
    await settle(50);
    expect(agent.asked).toHaveLength(1);
    live.hear("");

    await client.waitFor((control) => control["text"] === "ok 2", "the second answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closure nhé", "mở file"]);
  });

  it("falls back without losing a sentence the live reading started early", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);

    live.hearPartial("sửa lỗi stale closure nhé");
    await settle(60);
    // The next sentence's live reading arrives before the recognizer delivers the first.
    live.hearPartial(" mở file voice session");
    recognizer.emit("voice-1:s0", "sửa lỗi stale closure nhé", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");
    recognizer.emit("voice-1:s1", "mở", false);
    recognizer.fail();
    await settle(50);
    expect(agent.asked).toHaveLength(1);
    live.hear("");

    await client.waitFor((control) => control["text"] === "ok 2", "the second answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closure nhé", "mở file voice session"]);
  });

  function reconnectingTranscriber(carryTimeoutMs?: number) {
    const sockets: TranscribeSocket[] = [];
    const recognizer = new GeminiTranscribeLiveAdapter({
      ...(carryTimeoutMs === undefined ? {} : { carryTimeoutMs }),
      createSocket: () => {
        const socket = new TranscribeSocket();
        sockets.push(socket);
        // Accepts and completes setup as soon as the adapter has wired its listeners.
        queueMicrotask(() => {
          socket.open();
          socket.deliver({ setupComplete: {} });
        });
        return socket;
      },
    });
    return { sockets, recognizer };
  }

  it.each(["interim", "final", "combined"])("discards all retry results after an oversized %s transcription", async (stage) => {
    const primary = new FakeRecognizer();
    const retry = reconnectingTranscriber();
    const agent = recordingAgent();
    const client = await open({
      createRecognizer: () => primary,
      recognitionContext: async () => CONTEXT,
      utteranceRetry: recognizerRetry({ createRecognizer: () => retry.recognizer, tokenProvider: async () => "token", quietMs: 500 }),
      answer: agent.answer,
    }, new FakeLive());
    client.sendAudio([1, 2]);
    await until(() => primary.frames.length > 0);
    primary.emit("s0", "đổi tên biến voice session cho rõ hơn", true);
    await until(() => retry.sockets.length === 1 && retry.sockets[0]!.sent.length > 1);
    const socket = retry.sockets[0]!;
    socket.deliver({ serverContent: { inputTranscription: { text: "đổi tên biến voiceSession cho rõ hơn" } } });
    const continuation = { text: "x".repeat(stage === "combined" ? 7999 : 8001) };
    socket.deliver({ serverContent: stage === "interim"
      ? { interimInputTranscription: continuation } : { inputTranscription: continuation } });
    await settle(60);
    expect(agent.asked).toEqual([]);
    await client.waitFor((control) => control["code"] === "VOICE_INPUT_TOO_LONG", "retry refusal");
    await until(() => client.ws.readyState === WebSocket.CLOSED);
    expect(messagesSince(client.db, CONVERSATION, 0)).toHaveLength(0);
  });

  it("does not dispatch the independent Live reading after an oversized dedicated correction", async () => {
    const { sockets, recognizer } = reconnectingTranscriber();
    const live = new FakeLive();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    live.hear("yes");
    sockets[0]!.deliver({ serverContent: { interimInputTranscription: { text: "yes" } } });
    sockets[0]!.deliver({ serverContent: { inputTranscription: { text: "yes".padEnd(8000) + "actually no" } } });
    await settle();
    expect(agent.asked).toEqual([]);
    await client.waitFor((control) => control["code"] === "VOICE_INPUT_TOO_LONG", "request to reconnect");
    await until(() => client.ws.readyState === WebSocket.CLOSED);
    expect(messagesSince(client.db, CONVERSATION, 0)).toHaveLength(0);
  });

  it("does not lend a second speech start to a delayed final and then accept the early yes", async () => {
    const { sockets, recognizer } = reconnectingTranscriber();
    const decisions: string[] = [];
    const client = await open({
      createRecognizer: () => recognizer,
      resolveAppIntent: () => ({
        kind: "needs-confirmation", intent: { kind: "app.quit" }, readBack: "Quit?",
        confirmationToken: randomUUID(),
      }),
      confirmAppIntent: ({ decision }) => {
        decisions.push(decision);
        return { kind: "refused", say: "Skipped." };
      },
    }, new FakeLive());
    const activity = (type: string, audioOffset: string) => sockets[0]!.deliver({ voiceActivity: { type, audioOffset } });
    const final = (text: string) => sockets[0]!.deliver({ serverContent: { inputTranscription: { text } } });
    activity("ACTIVITY_START", "0s");
    activity("ACTIVITY_END", "1s");
    activity("ACTIVITY_START", "2s");
    final("quit");
    await client.waitFor((frame) => frame["text"] === "Quit?", "new prompt");
    final("yes");
    await client.waitFor((frame) => frame["text"] === "Skipped." ||
      String(frame["text"]).includes("Câu hỏi đã thay đổi"), "early reply");
    expect(decisions).toEqual([]);
    activity("ACTIVITY_END", "3s");
    activity("ACTIVITY_START", "4s");
    final("no");
    await client.waitFor((frame) => frame["text"] === "Skipped.", "new refusal");
    expect(decisions).toEqual(["denied"]);
  });

  it("recovers after an empty activity without losing an unchanged approval", async () => {
    const recognizer = new FakeRecognizer();
    const decisions: string[] = [];
    const client = await open({
      createRecognizer: () => recognizer,
      pendingFor: () => ({ kind: "approval", approvalId: "appr", digest: "d", description: "Run tests" }),
      decideApproval: async ({ decision }) => {
        decisions.push(decision);
        return { ok: true, message: "Recorded." };
      },
    }, new FakeLive());
    recognizer.activity({ kind: "start", sample: 0 });
    recognizer.activity({ kind: "end", sample: 8_000 });
    recognizer.activity({ kind: "start", sample: 16_000 });
    recognizer.emit("voice-1:s0", "no", true);
    await client.waitFor((m) => m["text"] === "Recorded.", "fresh response to the same approval");
    expect(decisions).toEqual(["denied"]);
  });

  it("keeps a delayed yes out of an approval even when a fresh start overtakes it", async () => {
    const recognizer = new FakeRecognizer();
    const decisions: string[] = [];
    let offered = false;
    const client = await open({
      createRecognizer: () => recognizer,
      pendingFor: () => offered ? { kind: "approval", approvalId: "card", digest: "d", description: "Run tests" } : undefined,
      decideApproval: async ({ decision }) => {
        decisions.push(decision);
        return { ok: true, message: "Recorded." };
      },
      answer: recordingAgent().answer,
    }, new FakeLive());
    recognizer.activity({ kind: "start", sample: 0 });
    recognizer.activity({ kind: "start", sample: 16_000 });
    recognizer.emit("voice-1:s0", "first", true);
    await client.waitFor((m) => m["text"] === "ok 1", "first response");
    offered = true;
    recognizer.activity({ kind: "start", sample: 32_000 });
    recognizer.emit("voice-1:s1", "yes", true);
    const refused = () => client.received.filter((m) => String(m["text"]).includes("không xác định được")).length;
    await expect.poll(refused).toBe(1);
    recognizer.emit("voice-1:s2", "yes", true);
    await expect.poll(refused).toBe(2);
    expect(decisions).toEqual([]);
    recognizer.activity({ kind: "start", sample: 48_000 });
    recognizer.emit("voice-1:s3", "no", true);
    await client.waitFor((m) => m["text"] === "Recorded.", "fresh refusal");
    expect(decisions).toEqual(["denied"]);
  });

  it("never sends a carried interim to the agent when the reopened connection times out", async () => {
    const { sockets, recognizer } = reconnectingTranscriber(10);
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, new FakeLive());
    let flushed = false;
    recognizer.onUtterance((utterance) => {
      if (utterance.settledBy === "session-end") flushed = true;
    });
    sockets[0]!.deliver({ serverContent: { interimInputTranscription: { text: "đồng ý" } } });
    await client.waitFor((control) => control["final"] === false, "provisional answer");
    sockets[0]!.drop(1000, "session limit");
    await until(() => flushed);
    // The adapter gives a delayed suffix a new id. It still has no evidence of a new speaker turn.
    sockets[1]!.deliver({ serverContent: { inputTranscription: { text: "yes" } } });
    sockets[1]!.deliver({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "1s" } });
    sockets[1]!.deliver({ serverContent: { inputTranscription: { text: "không đồng ý" } } });
    await client.waitFor((control) => control["text"] === "ok 1", "the completed answer");
    expect(agent.asked).toEqual(["không đồng ý"]);
    expect(client.userLines().filter((line) => line.final)).toEqual([{ text: "không đồng ý", final: true }]);
  });

  it("keeps a sentence whole across the provider's session limit, with the real recognizer", async () => {
    const live = new FakeLive();
    const agent = recordingAgent();
    const { sockets, recognizer } = reconnectingTranscriber();
    const createRecognizer = () => recognizer;
    const client = await open({ createRecognizer, answer: agent.answer }, live);
    expect(sockets).toHaveLength(1);

    sockets[0]!.deliver({ serverContent: { interimInputTranscription: { text: "mở file index" } } });
    // The provider ends every session at ten minutes, in the middle of whatever is being said.
    sockets[0]!.drop(1000, "session limit");
    await until(() => sockets.length === 2 && sockets[1]!.sent.length > 0);
    await settle();
    expect(agent.asked).toEqual([]);

    sockets[1]!.deliver({ serverContent: { inputTranscription: { text: "chấm ts giúp tui" } } });
    await client.waitFor((control) => control["text"] === "ok 1", "the answer");
    expect(agent.asked).toEqual(["mở file index chấm ts giúp tui"]);
    expect(client.userLines().filter((line) => line.final === true)).toEqual([{ text: "mở file index chấm ts giúp tui", final: true }]);
  });

  it("stops the recognizer when the session ends, and keeps an unfinished hypothesis as the person's words", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const client = await open({ createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: recordingAgent().answer }, live);

    recognizer.emit("voice-1:s0", "kiểm tra use effect", false);
    client.send({ type: "end" });
    const ended = await client.waitFor((control) => control["type"] === "ended", "ended");

    expect(recognizer.stopped).toBe(1);
    expect(live.disconnected).toBe(1);
    expect(ended["recordedMessages"]).toBe(1);
    const stored = messagesSince(client.db, CONVERSATION, 0);
    expect(JSON.stringify(stored)).toContain("kiểm tra useEffect");
  });

  it("opens on the live transcription when the recognizer cannot open", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    recognizer.failStart = true;
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: agent.answer }, live);

    live.hear("sửa lỗi stale closer trong use effect");

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closure trong useEffect"]);
    expect(recognizer.stopped).toBe(1);
  });

  it("never submits a provisional answer when the recognizer drops before Live hears anything", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);

    recognizer.emit("voice-1:s0", "đồng ý", false);
    recognizer.fail();
    await settle(80);
    expect(agent.asked).toEqual([]);
    expect(client.userLines()).toEqual([{ text: "đồng ý", final: false }]);
    live.hear("không đồng ý");
    await client.waitFor((control) => control["text"] === "ok 1", "the live answer");
    expect(agent.asked).toEqual(["không đồng ý"]);
    expect(client.userLines().filter((line) => line.final)).toEqual([{ text: "không đồng ý", final: true }]);
  });

  it("falls back to the live transcription mid-sentence when the recognizer fails, and still answers that sentence", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open(
      { createRecognizer: () => recognizer, recognitionContext: async () => CONTEXT, answer: agent.answer },
      live,
    );

    recognizer.emit("voice-1:s0", "câu đầu", true);
    await client.waitFor((control) => control["text"] === "ok 1", "the first answer");

    live.hearPartial("mở file voice session");
    recognizer.emit("voice-1:s1", "mở file", false);
    recognizer.fail();
    await settle(50);
    expect(agent.asked).toHaveLength(1);
    live.hear("");

    await client.waitFor((control) => control["text"] === "ok 2", "the second answer");
    expect(agent.asked).toEqual(["câu đầu", "mở file voice session"]);
    // After the fallback, a late result from the recognizer that failed is not dispatched.
    recognizer.emit("voice-1:s1", "mở file voiceSession", true);
    await settle(60);
    expect(agent.asked).toHaveLength(2);
  });

  it("does not turn a discarded hypothesis into an affirmative suffix during failover", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    live.hear("I did not say yes");
    recognizer.emit("s0", "I did not say", true, { settledBy: "session-end" });
    recognizer.fail();
    await client.waitFor((control) => control["type"] === "error", "repeat request");
    await settle();
    expect(agent.asked).toEqual([]);
    expect(client.userLines().filter((line) => line.final)).toEqual([]);
  });

  it.each(["jobs", "approval"])("never applies an old Live answer to a new %s card on failover", async (kind) => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const recorded: string[] = [];
    let offered = false;
    const client = await open({
      createRecognizer: () => recognizer,
      answer: recordingAgent().answer,
      pendingFor: () => !offered ? undefined : kind === "jobs" ? {
        kind: "question", questionId: "q_work_later", questionType: "single-choice", prompt: "Which one?",
        options: [{ id: "first", label: "First" }, { id: "second", label: "Second" }],
        allowOther: false, voicePrompt: "Choose 1 or 2.",
      } : { kind: "approval", approvalId: "approval_later", digest: "digest", description: "Run pnpm test" },
      answerQuestion: async ({ questionId }) => {
        recorded.push(questionId);
        return { ok: true, message: "answered" };
      },
      decideApproval: async ({ approvalId }) => {
        recorded.push(approvalId);
        return { ok: true, message: "answered" };
      },
    }, live);
    live.hear(kind === "jobs" ? "2" : "yes");
    offered = true;
    recognizer.emit("s0", "wait", false);
    recognizer.fail();
    await settle(80);
    expect(recorded).toEqual([]);
    await client.waitFor((control) => control["type"] === "error", "request a new answer");
    live.hear(kind === "jobs" ? "1" : "no");
    await client.waitFor((control) => control["text"] === "answered", "the fresh answer");
    expect(recorded).toEqual([kind === "jobs" ? "q_work_later" : "approval_later"]);
  });

  it.each(["partial", "complete"])("does not hand a %s buffered voice request to another widget after failover", async (state) => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({
      createRecognizer: () => recognizer,
      answer: agent.answer,
      widgetAction: async () => { throw new Error("unexpected widget press"); },
    }, live);
    const focus = async (instanceId: string) => {
      client.send({ type: "focus", instanceId });
      await new Promise<void>((resolve) => {
        client.ws.once("pong", () => resolve());
        client.ws.ping();
      });
    };

    await focus("first_sheet");
    if (state === "partial") live.hearPartial("Format ");
    else live.hear("Format the selection.");
    await focus("second_sheet");
    recognizer.fail();
    if (state === "partial") live.hear("the selection.");
    await client.waitFor((control) => control["type"] === "error" || control["text"] === "ok 1", "the buffered request");
    expect(agent.asked).toEqual([]);
    expect(client.received).toContainEqual(expect.objectContaining({ code: "VOICE_ANSWER_FAILED" }));
    live.hear("Describe the project.");
    await client.waitFor((control) => control["text"] === "ok 1", "the next live sentence");
    expect(agent.asked).toEqual(["Describe the project."]);
  });

  it("keeps a completed fallback separate from the next interrupted sentence", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const client = await open({ createRecognizer: () => recognizer, answer: agent.answer }, live);
    live.hear("Describe the project.");
    live.hearPartial("Run ");
    recognizer.fail();
    await client.waitFor((control) => control["text"] === "ok 1", "the complete fallback");
    expect(agent.asked).toEqual(["Describe the project."]);
    live.replay(0, "Describe the project.");
    live.hear("no commands.");
    await client.waitFor((control) => control["text"] === "ok 2", "the completed correction");
    expect(agent.asked).toEqual(["Describe the project.", "Run no commands."]);
  });

  it("dispatches the last dedicated final before live fallback even during a slow retry", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    let finishRetry!: (text: string) => void;
    let signalStart!: () => void;
    const retry = new Promise<string>((resolve) => { finishRetry = resolve; });
    const started = new Promise<void>((resolve) => { signalStart = resolve; });
    const client = await open({
      createRecognizer: () => recognizer,
      recognitionContext: async () => CONTEXT,
      utteranceRetry: () => {
        signalStart();
        return retry;
      },
      answer: agent.answer,
    }, live);
    client.sendAudio([1, 2]);
    await settle();
    const first = "đổi tên biến voice session cho rõ hơn";
    recognizer.emit("voice-1:s0", first, true);
    await started;
    recognizer.fail();
    live.hear("khoan, giữ lại tên cũ");
    await settle();
    finishRetry(first);
    await client.waitFor((control) => control["text"] === "ok 2", "the correction");
    expect(agent.asked).toEqual([first, "khoan, giữ lại tên cũ"]);
    expect(client.userLines().filter((line) => line.final).map((line) => line.text)).toEqual(agent.asked);
  });

  it("retries with the utterance's own audio but leaves a shared spoken alias unresolved", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const retried: Array<{ audio: number[]; reason: string; first: string | undefined }> = [];
    const retry: UtteranceRetry = async ({ audio, reason, context }) => {
      retried.push({ audio: [...audio], reason, first: context.terms[0]?.text });
      return "kiểm tra Playwright trong file này";
    };
    const provenance: RecognitionProvenance[] = [];
    const client = await open(
      {
        createRecognizer: () => recognizer,
        recognitionContext: async () => buildRecognitionContext({ symbols: ["playWrite"] }),
        utteranceRetry: retry,
        onRecognition: (entry) => provenance.push(entry),
        answer: agent.answer,
      },
      live,
    );

    client.sendAudio([9, 8, 7, 6]);
    await settle();
    recognizer.emit("voice-1:s0", "kiểm tra play write trong file này", true);

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["kiểm tra play write trong file này"]);
    expect(retried).toEqual([{ audio: [9, 8, 7, 6], reason: "ambiguous-technical-span", first: "playWrite" }]);
    expect(provenance).toHaveLength(1);
    expect(provenance[0]?.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "kept-original" });
    expect(provenance[0]?.abstained).toBe(1);
    // The operator line names what happened, never what was said.
    const line = describeRecognition(provenance[0]!);
    expect(line).toContain("retry=ambiguous-technical-span:kept-original");
    expect(line).not.toContain("kiểm tra");
    expect(line).not.toContain("Playwright");
  });

  it("keeps the original when the retry fails, and says so", async () => {
    const live = new FakeLive();
    const recognizer = new FakeRecognizer();
    const agent = recordingAgent();
    const provenance: RecognitionProvenance[] = [];
    const client = await open(
      {
        createRecognizer: () => recognizer,
        recognitionContext: async () => CONTEXT,
        utteranceRetry: async () => {
          throw new Error("provider down");
        },
        onRecognition: (entry) => provenance.push(entry),
        answer: agent.answer,
      },
      live,
    );

    client.sendAudio([1, 1]);
    await settle();
    recognizer.emit("voice-1:s0", "đổi tên biến voice session cho rõ hơn", true);

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["đổi tên biến voice session cho rõ hơn"]);
    expect(provenance[0]?.retry).toEqual({ reason: "ambiguous-technical-span", outcome: "failed" });
    expect(provenance[0]?.abstained).toBe(1);
  });
});

describe("a session on the live transcription", () => {
  it.each([
    ["Take a screenshot of the Multix website", " — actually, cancel that."],
    ["Run pnpm test", " — no, just list the tests."],
    ["Retake screenshot 1", " without the sidebar."],
    ["Retry the dashboard screenshot", " and publish it."],
  ])("waits for a provider final after %s even without a review", async (partial, rest) => {
    const live = new FakeLive();
    const agent = recordingAgent();
    const client = await open({ answer: agent.answer }, live);
    live.hearPartial(partial);
    await settle(500);
    expect(agent.asked).toEqual([]);
    live.hear(rest);
    await client.waitFor((control) => control["role"] === "assistant", "the complete request");
    expect(agent.asked).toEqual([partial + rest]);
  });

  it("dispatches the live reading as heard when there is no vocabulary, as before", async () => {
    const live = new FakeLive();
    const agent = recordingAgent();
    const client = await open({ answer: agent.answer }, live);

    live.hear("sửa lỗi stale closer trong use effect");

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closer trong use effect"]);
  });

  it("normalises the live reading against the session vocabulary and shows the canonical sentence", async () => {
    const live = new FakeLive();
    const agent = recordingAgent();
    const provenance: RecognitionProvenance[] = [];
    const client = await open({ answer: agent.answer, recognitionContext: async () => CONTEXT, onRecognition: (entry) => provenance.push(entry) }, live);

    live.hear("sửa lỗi stale closer trong use effect");

    await client.waitFor((control) => control["type"] === "transcript" && control["role"] === "assistant", "the answer");
    expect(agent.asked).toEqual(["sửa lỗi stale closure trong useEffect"]);
    // One line in progress, then the one final line that settles it: never the raw reading and a corrected copy.
    expect(client.userLines()).toEqual([
      { text: "sửa lỗi stale closer trong use effect", final: false },
      { text: "sửa lỗi stale closure trong useEffect", final: true },
    ]);
    expect(provenance[0]).toMatchObject({ provider: "fake-live", contextApplied: false, abstained: 0 });
    expect(provenance[0]?.normalization.map((change) => change.rule).sort()).toEqual(["alias", "spacing"]);
  });

  it.each(["opened", "replaced", "revised"])("does not approve a proposal %s during a Live pause", async (change) => {
    const live = new FakeLive();
    const decided: string[] = [];
    const proposal = { kind: "approval" as const, approvalId: "approval_1", digest: "d1", description: "Run tests" };
    let current = change === "opened" ? undefined : proposal;
    const client = await open({
      pendingFor: () => current,
      decideApproval: async ({ decision }) => {
        decided.push(decision);
        return { ok: true, message: "decided" };
      },
    }, live);
    live.hearPartial("yes");
    current = {
      ...proposal,
      approvalId: change === "replaced" ? "approval_2" : proposal.approvalId,
      digest: change === "revised" ? "d2" : proposal.digest,
    };
    live.hear("");
    await settle(50);
    expect(decided).toEqual([]);
    live.hear("no");
    await client.waitFor((control) => control["text"] === "decided", "new refusal");
    expect(decided).toEqual(["denied"]);
  });

  it.each([false, true])("keeps the session's approval when the separate question lookup is enabled (%s)", async (lookup) => {
    const live = new FakeLive();
    const decided: string[] = [];
    const client = await open(
      {
        recognitionContext: async () => CONTEXT,
        ...(lookup ? { pendingFor: () => undefined } : {}),
        answer: async () => ({
          reply: "Tui sẽ chạy lệnh.",
          recordedMessages: 0,
          pendingInteraction: { kind: "approval", approvalId: "approval_1", digest: "d", description: "Chạy pnpm test" },
        }),
        decideApproval: async ({ decision }) => {
          decided.push(decision);
          return { ok: true, message: "" };
        },
      },
      live,
    );

    live.hear("chạy test đi");
    await client.waitFor((control) => typeof control["text"] === "string" && (control["text"] as string).includes("cho phép"), "the question");
    live.hear("không");
    await settle(100);
    expect(decided).toEqual(["denied"]);
  });
});

describe("choosing the recognizer", () => {
  const services = { runtime: { db: undefined, identity: { ownerPrincipalId: "owner", nodeId: NODE } } } as unknown as NodeServices;

  it("keeps the live transcription by default and always builds the vocabulary", () => {
    const wiring = recognitionWiring({ services, env: {}, credential: () => "key", fixture: false });
    expect(wiring.createRecognizer).toBeUndefined();
    expect(wiring.utteranceRetry).toBeUndefined();
    expect(wiring.recognitionContext).toBeTypeOf("function");
  });

  it.each([
    ["gemini-transcribe", "gemini-3.5-transcribe-live"],
    ["gemini-transcribe-live-1", "gemini-transcribe-live-1"],
  ])("uses %s for both the initial reading and its retry, except on fixtures", async (choice, model) => {
    const env = { CC_VOICE_RECOGNIZER: choice, CC_VOICE_MODEL: "gemini-live-1" };
    const credential = () => undefined;
    const fixture = recognitionWiring({ services, env, credential, fixture: true });
    expect(fixture.createRecognizer).toBeUndefined();
    expect(fixture.utteranceRetry).toBeUndefined();

    const chosen = recognitionWiring({ services, env, credential, fixture: false });
    const primary = chosen.createRecognizer?.();
    expect(primary?.capabilities).toMatchObject({ provider: "gemini-transcribe", model });
    // Observe the real retry adapter. A missing credential stops it before it opens a socket.
    const start = vi.spyOn(GeminiTranscribeLiveAdapter.prototype, "start");
    try {
      await expect(chosen.utteranceRetry!({
        audio: new Uint8Array([1, 0]),
        context: CONTEXT,
        reason: "ambiguous-technical-span",
        signal: new AbortController().signal,
      })).rejects.toThrow("no credential for the recognizer");
      expect(start.mock.contexts).toHaveLength(1);
      expect(start.mock.contexts[0]).not.toBe(primary);
      expect(start.mock.contexts[0]).toMatchObject({ model });
    } finally {
      start.mockRestore();
    }
  });

  it.each(["whisper", "gemini-live-1", "gemini-transcribe-live", "gemini-transcribe-live-10", "constructor"])(
    "keeps the live transcription for an unrecognised choice %s",
    (choice) => {
      const unknown = recognitionWiring({ services, env: { CC_VOICE_RECOGNIZER: choice }, credential: () => undefined, fixture: false });
      expect(unknown.createRecognizer).toBeUndefined();
      expect(unknown.utteranceRetry).toBeUndefined();
    },
  );
});
