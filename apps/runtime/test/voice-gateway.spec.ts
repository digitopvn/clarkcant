import { fork } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type AppIntentDecision, type AttachmentRef, COMPOSER_SURFACE_HEADER, type Instant, instantSchema, nodeIdSchema, nowInstant, principalIdSchema,
  voiceProgressSchema, WIDGET_PERFORM_VERSION,
  type VoiceCapabilities, type VoiceState, type VoiceTranscriptFragment, type WebsiteReview, VOICE_PREVIEW_MAX_BYTES,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createInstance, createTask, recordVoiceTranscript, requestApproval, writeRegisteredPreference } from "@clarkcant/core";
import { TABLE } from "@clarkcant/data-canvas";
import {
  allRows, createConversation, deleteAttachmentsForConversation, effectsForTask, eventsSince, migrate, messagesSince, openDatabase,
} from "@clarkcant/storage";
import { GeminiLiveAdapter, GeminiTranscribeLiveAdapter, type VoiceProviderAdapter } from "@clarkcant/voice-adapters";
import { definitionDigest } from "@clarkcant/widget-host";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UNKNOWN_CALLER_BODY_LIMIT } from "../src/request-bounds.ts";
import { answerSpokenQuestion, answerSpokenSentence, spokenWidgetAction, voiceQuestion } from "../src/bootstrap/voice-bootstrap.ts";
import { blobsDir } from "../src/blobs.ts";
import { handleRequest, interactionDepsFor } from "../src/gateway.ts";
import { AGENT_SYMBOL_QUESTION, buildQuestionCard, createQuestion, pendingForConversation, PROJECT_LOOKUP_QUESTION, README_QUESTION, WORK_QUESTION } from "../src/interactions.ts";
import { readmeTaskId } from "../src/readme-images-tool.ts";
import { learnedNameDeps } from "../src/heard-name-offer.ts";
import { correctHeardName } from "../src/learned-names.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { appendHostReply } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher } from "../src/task-dispatch.ts";
import { bindWorkerEdit } from "../src/worker-edit.ts";
import { workerEnvironment } from "../src/worker-process.ts";
import { sessionCookieName } from "../src/authorization.ts";
import { LOOPBACK_ONLY } from "../src/exposure.ts";
import { WebAccess } from "../src/web-sessions.ts";
import {
  attachVoiceGateway,
  voiceAdapterDefaults,
  type VoiceGateway,
  type VoiceGatewayOptions,
} from "../src/voice-session.ts";
import { interpretDecision } from "../src/spoken-decision.ts";
import { stopTurnOnNode } from "../src/application/stop-turn.ts";
import { cancelActionRuns, conversationActionRunning } from "../src/application/action-runs.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork } from "../src/work-supervisor.ts";
import { png } from "./fixtures/selected-images.ts";

/**
 * The voice socket's boundary.
 *
 * These tests are about what the node refuses and what it records — the two places where a voice
 * session can go wrong in a way nobody notices until later. They run against a real socket and a
 * real database, with only the provider replaced, because the properties under test are the
 * transport's and the storage's rather than the adapter's.
 */

const AT = instantSchema.parse("2026-09-17T03:00:00.000Z") as Instant;
const NODE = nodeIdSchema.parse("node_voice_test");
const CONVERSATION = "conv_voice" as never;
const TOKEN = "test_local_token_value";
const REVIEW = {
  version: 1, conversationId: CONVERSATION, taskId: "task_shots", cardId: "review", revision: "reordered",
  shots: [
    { slot: "section", digest: `sha256:${"a".repeat(64)}` },
    { slot: "overview", digest: `sha256:${"b".repeat(64)}` },
  ],
};
const EDIT = { version: 2, revision: REVIEW.revision, count: 2 };

let counter = 0;
function buildDeps() {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  createConversation(db, { conversationId: CONVERSATION, homeNodeId: NODE, title: "voice", at: AT });
  return {
    db,
    nodeId: NODE,
    sampleRecipes: [],
    now: () => AT,
    newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}`,
  };
}

/** A provider that answers on command, so the socket can be tested without a network. */
class FakeAdapter implements VoiceProviderAdapter {
  readonly provider = "fake-live";
  /** Declared so the test double matches the interface the real adapters implement. */
  readonly capabilities: VoiceCapabilities = {
    provider: "fake-live",
    supportsVoiceSelection: false,
    voices: [],
    supportsPreview: false,
  };
  connected = 0;
  disconnected = 0;
  muted = false;
  readonly frames: Uint8Array[] = [];
  activity: (event: { kind: "start" | "end"; sample: number }) => void = () => {};
  onVoiceActivity(listener: (event: { kind: "start" | "end"; sample: number }) => void): () => void {
    this.activity = listener;
    return () => { this.activity = () => {}; };
  }
  #onState: ((state: VoiceState) => void) | undefined;
  #onTranscript: Parameters<VoiceProviderAdapter["onTranscript"]>[0] | undefined;
  #onAudio: ((pcm16: Uint8Array) => void) | undefined;
  #onInterrupted: (() => void) | undefined;

  async connect(): Promise<void> {
    this.connected += 1;
    this.#onState?.("listening");
  }
  async disconnect(): Promise<void> {
    this.disconnected += 1;
  }
  sendAudio(frame: Uint8Array): void {
    this.frames.push(frame);
  }
  onTranscript(listener: Parameters<VoiceProviderAdapter["onTranscript"]>[0]): () => void {
    this.#onTranscript = listener;
    return () => undefined;
  }
  onAudio(listener: Parameters<VoiceProviderAdapter["onAudio"]>[0]): () => void {
    this.#onAudio = listener;
    return () => undefined;
  }
  onPlaybackInterrupted(listener: () => void): () => void {
    this.#onInterrupted = listener;
    return () => {
      this.#onInterrupted = undefined;
    };
  }
  interrupt(): void {
    this.#onInterrupted?.();
  }
  startSpeaking(pcm16: Uint8Array): void {
    // Gemini delivers the first frame before announcing the speaking state.
    this.sendAudioBack(pcm16);
    this.#onState?.("speaking");
  }
  finishSpeaking(): void {
    this.#onState?.("listening");
  }
  loseConnection(): void {
    this.#onState?.("failed");
  }
  onStateChange(listener: (state: VoiceState) => void): () => void {
    this.#onState = listener;
    return () => undefined;
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** Everything the gateway asked this session to say out loud. */
  readonly spoken: string[] = [];

  speak(text: string): void {
    this.spoken.push(text);
  }

  #userUtterance = 0;
  #userIndex = 0;

  /** A transcript fragment the provider would have produced, for either side. */
  emitTranscript(text: string, role: "user" | "assistant" = "assistant", final = false, extra: Partial<VoiceTranscriptFragment> = {}): void {
    this.#onTranscript?.({
      voiceSessionId: "session",
      utteranceId: role === "user" ? "session:u" + this.#userUtterance : "session:a0",
      fragmentIndex: role === "user" ? this.#userIndex++ : 0,
      isFinal: final,
      text,
      role,
      at: AT,
      sequence: 0,
      ...extra,
    });
    if (role === "user" && final) {
      this.#userUtterance++;
      this.#userIndex = 0;
    }
  }

  /** Audio the provider would send back, so the socket's forwarding can be asserted. */
  sendAudioBack(pcm16: Uint8Array): void {
    this.#onAudio?.(pcm16);
  }
}

class Reader extends FakeAdapter {
  pendingOutput: "speech" | undefined;
  override speak(text: string) {
    this.pendingOutput = "speech";
    super.speak(text);
  }
  override finishSpeaking() {
    this.pendingOutput = undefined;
    super.finishSpeaking();
  }
}

type Control = Record<string, unknown>;
type Received = { binary: true; bytes: Uint8Array } | { binary: false; control: Control };

async function startGateway(
  credential: () => string | undefined,
  adapter: FakeAdapter,
  options: Partial<VoiceGatewayOptions> = {},
): Promise<{ url: string; gateway: VoiceGateway; server: Server; deps: ReturnType<typeof buildDeps>; webAccess: WebAccess }> {
  const deps = buildDeps();
  const identity = { localToken: TOKEN, nodeId: NODE, ownerPrincipalId: "person" };
  const webAccess = new WebAccess({ db: deps.db, identity, now: () => nowInstant() });
  const services = {
    runtime: { identity, db: deps.db },
    webAccess,
    exposure: LOOPBACK_ONLY,
    conductor: deps as never,
    model: null,
    describe: () => ({ node: "test", platform: "test", arch: "test" }),
  } as unknown as NodeServices;

  const server = createServer();
  const gateway = attachVoiceGateway({ server, services, credential, createAdapter: () => adapter, ...options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `ws://127.0.0.1:${port}/voice`, gateway, server, deps, webAccess };
}

/** A finished utterance, the way the adapter reports one: the words, then an empty closing fragment. */
function sayFor(adapter: FakeAdapter, text: string): void {
  adapter.emitTranscript(text, "user", false);
  adapter.emitTranscript("", "user", true);
}

function connect(url: string, headers?: Record<string, string>) {
  const ws = new WebSocket(url, headers ? { headers } : {});
  const received: Received[] = [];
  const waiters: Array<{ match: (message: Received) => boolean; resolve: (message: Received) => void }> = [];

  ws.on("message", (data: Buffer, isBinary: boolean) => {
    const message: Received = isBinary
      ? { binary: true, bytes: new Uint8Array(data) }
      : { binary: false, control: JSON.parse(data.toString()) as Control };
    received.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });

  const opened = new Promise<void>((resolve) => ws.on("open", () => resolve()));
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );

  const waitFor = (match: (message: Received) => boolean, label: string): Promise<Received> =>
    new Promise((resolve, reject) => {
      const found = received.find(match);
      if (found !== undefined) {
        resolve(found);
        return;
      }
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 3000);
      waiters.push({
        match,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });

  return {
    ws,
    received,
    opened,
    closed,
    waitFor,
    auth: (token: string, conversationId?: string): void =>
      ws.send(JSON.stringify({ type: "auth", token, playbackVersion: 1, ...(conversationId === undefined ? {} : { conversationId }) })),
    send: (payload: Control): void => ws.send(JSON.stringify(payload)),
    sendAudio: (bytes: number[]): void => ws.send(Buffer.from(bytes), { binary: true }),
    control: (type: string): Promise<Received> =>
      waitFor((message) => !message.binary && message.control["type"] === type, type),
  };
}

let context: Awaited<ReturnType<typeof startGateway>> | undefined;

describe("one spoken turn with selected files", () => {
  let dir: string;
  let services: NodeServices;
  let adapter: FakeAdapter;
  let clock: Instant;
  let url: string;
  let gateway: VoiceGateway;
  let gatewayOptions: VoiceGatewayOptions;
  let boundReviews: WebsiteReview[];
  let server: Server;
  let token: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cc-voice-selection-"));
    services = bootNodeServices({ dataDir: dir, label: "voice attachments" });
    token = services.runtime.identity.localToken;
    createConversation(services.runtime.db, {
      conversationId: CONVERSATION, homeNodeId: services.conductor.nodeId, title: "voice", at: AT,
    });
    clock = AT;
    boundReviews = [];
    adapter = new FakeAdapter();
    server = createServer();
    gatewayOptions = {
      server, services, now: () => clock, credential: () => "fixture", createAdapter: () => adapter,
      answer: (input) => {
        if (input.websiteReview) boundReviews.push(input.websiteReview);
        return answerSpokenSentence(services, input);
      },
      pendingFor: (id) => {
        const question = pendingForConversation(interactionDepsFor(services, id)).at(-1);
        return question && voiceQuestion(question);
      },
      answerQuestion: (input) => answerSpokenQuestion(services, input),
    };
    gateway = attachVoiceGateway(gatewayOptions);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/voice`;
  });

  afterEach(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    services.runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function upload(name: string, image?: Buffer) {
    const response = await handleRequest({ services }, {
      method: "POST", path: "/attachments", query: {}, headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        filename: name, conversationId: CONVERSATION, mime: image ? "image/png" : "text/plain",
        contentBase64: (image ?? Buffer.from(name)).toString("base64"),
      }),
    });
    expect(response.status).toBe(201);
    return (response.body as { attachmentRef: AttachmentRef }).attachmentRef;
  }

  async function openSelection(attachmentIds: string[], conversationId: string = CONVERSATION, version = 1) {
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId, attachmentSelection: { version, attachmentIds } });
    return client;
  }

  function spokenTurns() {
    return messagesSince(services.runtime.db, CONVERSATION, 0)
      .filter((message) => message.role === "user")
      .map(({ blocks }) => ({
        text: blocks.find((block) => block.type === "text")?.content,
        refs: blocks.flatMap((block) => block.type === "attachment" ? [block.attachment] : []),
      }));
  }

  function receipts(client: ReturnType<typeof connect>) {
    return client.received.filter((msg) => !msg.binary && msg.control["type"] === "attachments-used");
  }

  async function picking() {
    const files = await Promise.all(["c.png", "b.png", "a.png"].map((name, i) => upload(name, png(10 + i))));
    const ids = files.map((file) => file.attachmentId);
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, attachmentPickVersion: 1,
      attachmentSelection: { version: 1, attachmentIds: ids } });
    expect(await client.control("ready")).toMatchObject({ control: { attachmentPickVersion: 1 } });
    const pick = (sequence: number, through: number, index: number, selected = true, since = through) =>
      client.send({ type: "attachment-pick", version: 1, sequence, since, through, attachmentId: ids[index], selected });
    const confirm = (sequence: number, attachmentIds: string[]) =>
      client.send({ type: "attachment-picks-frozen", version: 1, sequence, attachmentIds });
    const audio = (samples = 2048) => client.ws.send(Buffer.alloc(samples * 2, 1), { binary: true });
    return { client, files, ids, pick, confirm, audio };
  }

  function waitForApproval() {
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    const deps = { ...services.conductor, now: () => clock };
    const task = createTask(deps, {
      conversationId: CONVERSATION, goal: "Update the README",
      principal: { kind: "user", nodeId: nodeIdSchema.parse(nodeId), principalId: principalIdSchema.parse(ownerPrincipalId) },
    });
    applyTaskEvent(deps, task.taskId, "resolve.start");
    advanceResolving(deps, task.taskId, { kind: "ready", executionNodeId: nodeId });
    applyTaskEvent(deps, task.taskId, "dispatch.acknowledged");
    expect(applyTaskEvent(deps, task.taskId, "run.needs_approval").ok).toBe(true);
    requestApproval(deps, {
      taskId: task.taskId, operationDigest: `sha256:task-effect:${task.taskId}:readme.write@1`,
      operationDescription: task.goal, effectCategory: "local-write", ttlMs: 900_000,
    });
  }

  it("hears a misheard project's right name from the next spoken sentence on, and never reruns the first", async () => {
    const path = join(dir, "projects", "clarkcant");
    mkdirSync(join(path, ".git"), { recursive: true });
    services.projects.roots = () => [join(dir, "projects")];
    expect(indexDirectoryPath(services.projects, path)).toMatchObject({ ok: true });
    const asked: string[] = [];
    services.conductor.respondWithModel = async ({ text }) => {
      asked.push(text);
      return { text: "Xong.", segments: [{ kind: "text", text: "Xong." }], provider: "test", model: "test", elapsedMs: 1 };
    };
    gatewayOptions.correctName = ({ conversationId, text }) => correctHeardName(learnedNameDeps(services), conversationId, text);
    const client = connect(url);
    await client.opened;
    client.auth(token, CONVERSATION);
    await client.control("ready");
    const say = async (text: string) => {
      const answered = adapter.spoken.length;
      sayFor(adapter, text);
      await expect.poll(() => adapter.spoken.length).toBe(answered + 1);
      return adapter.spoken.at(-1);
    };
    const finals = () => client.received.flatMap((message) =>
      !message.binary && message.control["type"] === "transcript" && message.control["role"] === "user" && message.control["final"] === true
        ? [message.control["text"]] : []);

    expect(await say("Tìm dự án Clark Can.")).toContain("chưa xác minh");
    expect(await say("Ý tôi là clarkcant")).toContain("“Clark Can” là clarkcant");
    // Correcting a name answers the correction. It does not send the earlier sentence to anything again.
    expect(asked).toEqual([]);
    await say("Kiểm tra lỗi trong dự án Clark Can.");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Kiểm tra lỗi trong dự án clarkcant.");
    // Someone of that name is not the project.
    await say("Clark Can là ai vậy?");
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("Clark Can là ai vậy?");
    const sentences = ["Tìm dự án Clark Can.", "Ý tôi là clarkcant", "Kiểm tra lỗi trong dự án clarkcant.", "Clark Can là ai vậy?"];
    expect(finals()).toEqual(sentences);
    expect(spokenTurns().map((turn) => turn.text)).toEqual(sentences);
    client.ws.close();
    await client.closed;
  });

  it("binds opted-in progress to the accepted sentence and ends it at the stored answer", async () => {
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, progressVersion: 1 });
    expect(await client.control("ready")).toMatchObject({ control: { progressVersion: 1 } });
    const frames = () => client.received.flatMap((message) =>
      !message.binary && message.control["type"] === "voice-progress" ? [voiceProgressSchema.parse(message.control)] : []);
    const { release } = delayReply();
    try {
      sayFor(adapter, "Review the project.");
      await client.control("voice-progress");
      const stored = messagesSince(services.runtime.db, CONVERSATION, 0);
      expect(stored.map((message) => message.role)).toEqual(["user"]);
      expect(frames()).toMatchObject([{
        conversationId: CONVERSATION, turnId: stored[0]?.messageId, event: { type: "begin" },
      }]);
      expect(adapter.spoken).toHaveLength(0);
    } finally {
      release();
    }
    await expect.poll(() => frames().at(-1)?.event.type).toBe("end");
    const [user, assistant] = messagesSince(services.runtime.db, CONVERSATION, 0);
    expect(assistant?.role).toBe("assistant");
    expect(frames().at(-1)).toMatchObject({
      turnId: user?.messageId, event: { type: "end", messageId: assistant?.messageId },
    });
    client.ws.close();
    await client.closed;
  });

  it.each(["request", "question continuation"])(
    "carries the live limit to the model on a spoken %s without storing it", async (kind) => {
      if (kind === "question continuation") {
        const questions = interactionDepsFor(services, CONVERSATION);
        const asked = createQuestion(questions, { kind: "text", question: "Which branch should I use?" });
        if (!asked.ok) throw new Error(asked.message);
      }
      const client = connect(url);
      await client.opened;
      client.auth(token, CONVERSATION);
      await client.control("ready");
      const seen: { forbidden: boolean }[] = [];
      let release!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      services.conductor.respondWithModel = async ({ commandLimit }) => {
        if (commandLimit) seen.push(commandLimit);
        await pending;
        const text = "Understood.";
        return { text, segments: [{ kind: "text", text }], provider: "test", model: "test", elapsedMs: 1 };
      };
      try {
        sayFor(adapter, kind === "request" ? "Review the project." : "The main branch.");
        await expect.poll(() => seen[0]?.forbidden).toBe(false);
        sayFor(adapter, "Do not run commands.");
        await expect.poll(() => seen[0]?.forbidden).toBe(true);
        expect(seen).toHaveLength(1);
      } finally {
        release();
      }
      const first = kind === "request" ? "Understood." : "Đã ghi câu trả lời của bạn.";
      await expect.poll(() => adapter.spoken).toEqual([first, "Understood."]);
      expect(client.received.some((msg) => !msg.binary && msg.control["type"] === "voice-progress")).toBe(false);
      expect(seen[1]?.forbidden).toBe(true);
      expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0))).not.toContain("commandLimit");
      expect(client.received.some((msg) => !msg.binary && "commandLimit" in msg.control)).toBe(false);
      client.ws.close();
      await client.closed;
  });

  async function openLookup(start: "initial" | "continuation" = "continuation") {
    const questions = interactionDepsFor(services, CONVERSATION);
    if (start === "continuation") {
      const asked = createQuestion(questions, { kind: "text", question: "Which project?" }, "project-lookup");
      if (!asked.ok) throw new Error(asked.message);
    }
    const client = connect(url);
    await client.opened;
    client.auth(token, CONVERSATION);
    await client.control("ready");
    return { client, questions };
  }

  it.each([
    ["vi", "Mở website Google lên đi.", "À không, Facebook đi.", "Được, chờ tui chút!", "Rõ, để tui đổi sang Facebook."],
    ["vi", "website Google đi", "À không, Facebook đi.", "Được, chờ tui chút!", "Rõ, để tui đổi sang Facebook."],
    ["en", "Open the website Atlas.", "Actually, Northwind instead.", "Sure, one moment.", "Got it, switching to Northwind."],
  ] as const)("speaks both acknowledgements before the same pending answer finishes (%s, %s)", async (language, initial, correction, first, second) => {
    gatewayOptions.speechLocale = () => language;
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, progressVersion: 1, progressRevisions: true });
    await client.control("ready");
    const events = () => client.received.flatMap((message) =>
      !message.binary && message.control["type"] === "voice-progress" ? [voiceProgressSchema.parse(message.control)] : []);
    const { requests, release } = delayReply();
    let current: Parameters<NonNullable<VoiceGatewayOptions["answer"]>>[0]["voiceRevision"];
    const answer = gatewayOptions.answer!;
    gatewayOptions.answer = (input) => {
      current = input.voiceRevision;
      return answer(input);
    };
    try {
      sayFor(adapter, initial);
      await expect.poll(() => adapter.spoken).toEqual([first]);
      const before = current?.();
      expect(before?.text).toBe(initial);
      adapter.activity({ kind: "start", sample: 0 });
      const pending = before?.beforeTool();
      expect(pending).toBeInstanceOf(Promise);
      sayFor(adapter, correction);
      await expect.poll(() => adapter.spoken).toEqual([first, second]);
      expect(await pending).toBe(false);
      expect(before?.signal.aborted).toBe(true);
      expect(current?.().text).toContain(language === "en" ? "Northwind" : "Facebook");
      expect(current?.().text).not.toContain(language === "en" ? "Atlas" : "Google");
      expect(requests).toHaveLength(1);
      expect(spokenTurns().map((turn) => turn.text)).toEqual([initial, correction]);
      await expect.poll(() => events().map((frame) => frame.event.type)).toEqual(["begin", "revised"]);
      expect(events()[0]?.turnId).toBe(events()[1]?.turnId);
    } finally {
      release();
    }
    await expect.poll(() => adapter.spoken).toEqual([first, second, "Done."]);
    await expect.poll(() => events().map((frame) => frame.event.type)).toEqual(["begin", "revised", "end"]);
    client.ws.close();
    await client.closed;
  });

  it("speaks an immediate acknowledgement for an ordinary request while the answer is pending", async () => {
    gatewayOptions.acknowledgeRequests = true;
    gatewayOptions.speechLocale = () => "vi";
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, progressVersion: 1, progressRevisions: true });
    await client.control("ready");
    const { requests, release } = delayReply();
    try {
      sayFor(adapter, "Tóm tắt giúp mình nội dung cuộc họp.");
      await expect.poll(() => requests.length).toBe(1);
      await expect.poll(() => adapter.spoken).toEqual(["Được, chờ tui chút!"]);
      // The shared adapter, like Gemini, delivers PCM before its speaking callback.
      adapter.startSpeaking(new Uint8Array([1, 2]));
      adapter.finishSpeaking();
      await client.waitFor((m) => m.binary, "shared reader receipt");
      expect(spokenTurns().map((turn) => turn.text)).toEqual(["Tóm tắt giúp mình nội dung cuộc họp."]);
    } finally {
      release();
    }
    await expect.poll(() => adapter.spoken).toEqual(["Được, chờ tui chút!", "Done."]);
    adapter.startSpeaking(new Uint8Array([3, 4]));
    adapter.finishSpeaking();
    await client.waitFor((m) => m.binary && m.bytes[0] === 3, "shared reader answer");
    expect(client.received.flatMap((m) => m.binary ? ["audio"] :
      m.control["type"] === "state" && m.control["state"] === "speaking"
        ? [m.control["acknowledgement"] === true ? "receipt" : "answer"] : []))
      .toEqual(["receipt", "audio", "answer", "audio"]);
    client.ws.close();
    await client.closed;
  });

  async function openFocusedTable() {
    const { instanceId } = createInstance(services.conductor, {
      definition: TABLE, packageDigest: definitionDigest(TABLE),
      ownerPrincipalId: principalIdSchema.parse(services.runtime.identity.ownerPrincipalId),
      props: { datasetRef: "ds_bookings", title: "Bookings", columns: [{ key: "class", label: "Class" }] },
    });
    gatewayOptions.acknowledgeRequests = true;
    gatewayOptions.widgetAction = (input) => spokenWidgetAction(services, input);
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, widgetPerform: WIDGET_PERFORM_VERSION });
    await client.control("ready");
    const focus = async (id?: string) => {
      client.send({ type: "focus", instanceId: id });
      await new Promise<void>((resolve) => {
        client.ws.once("pong", () => resolve());
        client.ws.ping();
      });
    };
    await focus(instanceId);
    return { client, focus, instanceId };
  }

  it.each([
    ["vi", "Hủy một chỗ đã đặt của lớp Gốm trong Sổ chỗ.", "Được, chờ tui chút!"],
    ["en", "Cancel a booking for the pottery class.", "Sure, one moment."],
  ] as const)("acknowledges a focused widget cancellation once before the answer arrives (%s)", async (language, words, receipt) => {
    gatewayOptions.speechLocale = () => language;
    const { client } = await openFocusedTable();
    const { requests, release } = delayReply();
    try {
      adapter.activity({ kind: "start", sample: 0 });
      adapter.emitTranscript(words, "user");
      adapter.activity({ kind: "end", sample: 16000 });
      expect(adapter.spoken).toEqual([]);
      adapter.emitTranscript("", "user", true);
      await expect.poll(() => requests).toEqual([words]);
      expect(adapter.spoken).toEqual([receipt]);
      adapter.startSpeaking(new Uint8Array([1, 2]));
      adapter.finishSpeaking();
      await client.waitFor((frame) => frame.binary, "widget request receipt");
      release();
      await expect.poll(() => adapter.spoken).toEqual([receipt, "Done."]);
      expect(requests).toEqual([words]);
      expect(client.received.filter((frame) => !frame.binary && frame.control["type"] === "transcript" &&
        frame.control["acknowledgement"] === true)).toHaveLength(1);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it("withholds a focused widget cancellation receipt after focus moved away and back during speech", async () => {
    const { client, focus, instanceId } = await openFocusedTable();
    const { requests, release } = delayReply();
    try {
      adapter.activity({ kind: "start", sample: 0 });
      await focus();
      await focus(instanceId);
      sayFor(adapter, "Cancel a booking.");
      await expect.poll(() => requests).toEqual(["Cancel a booking."]);
      expect(adapter.spoken).toEqual([]);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it("answers an explicit job cancellation with the host's no-work result alone while a widget is focused", async () => {
    const { client } = await openFocusedTable();
    sayFor(adapter, "Cancel that job, please.");
    await expect.poll(() => adapter.spoken[0]).toMatch(/không có việc nào|no active jobs/iu);
    expect(adapter.spoken).toHaveLength(1);
    client.ws.close();
    await client.closed;
  });

  it.each(["Mở Google lên đi.", "website Google đi"].flatMap((initial) =>
    ["joined", "separate", "echo", "withdrawn"].map((kind) => ({ initial, kind })),
  ))(
    "holds a homepage when the next speech starts before the Live final ($initial, $kind)", async ({ initial, kind }) => {
      const readers: Reader[] = [];
      gatewayOptions.acknowledgeRequests = true;
      gatewayOptions.speechLocale = () => "vi";
      gatewayOptions.createReader = () => {
        const reader = new Reader();
        readers.push(reader);
        return reader;
      };
      await gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server = createServer();
      gateway = attachVoiceGateway({ ...gatewayOptions, server });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/voice`;
      const proposed: string[] = [];
      services.conductor.respondWithModel = async ({ voiceRevision }) => {
        if (!voiceRevision) throw Error("Missing voice binding");
        // The model retries a superseded, undispatched proposal against the installed revision.
        for (let i = 0; i < 2; i++) {
          const revision = voiceRevision();
          const target = revision.websiteTarget!;
          if (await revision.beforeTool("run_command", { command: "open https://www." + target.toLowerCase() + ".com" })) {
            proposed.push(target);
          }
          if (voiceRevision() === revision) break;
        }
        return { text: "Done.", segments: [{ kind: "text", text: "Done." }], provider: "test", model: "test", elapsedMs: 1 };
      };
      const { client } = await openLookup("initial");
      try {
        adapter.activity({ kind: "start", sample: 0 });
        adapter.emitTranscript(initial, "user", false);
        adapter.activity({ kind: "end", sample: 16000 });
        await expect.poll(() => readers[0]?.spoken).toEqual(["Được, chờ tui chút!"]);
        readers[0]!.startSpeaking(new Uint8Array([1, 2]));
        await client.waitFor((m) => m.binary, "audible receipt");
        adapter.activity({ kind: "start", sample: 20000 });
        if (kind === "separate" || kind === "echo") {
          adapter.emitTranscript("", "user", true);
          await client.waitFor((m) => !m.binary && m.control["final"] === true && m.control["role"] === "user", "first final");
        }
        expect(proposed).toEqual([]);
        adapter.emitTranscript(kind === "echo" ? "Được, chờ tui chút!" :
          kind === "withdrawn" ? "À không, thôi." : "À không, Facebook đi.", "user", false);
        adapter.activity({ kind: "end", sample: 42000 });
        expect(proposed).toEqual([]);
        adapter.emitTranscript("", "user", true);
        if (kind === "withdrawn") {
          await client.control("error");
          expect(proposed).toEqual([]);
        } else {
          await expect.poll(() => proposed).toEqual([kind === "echo" ? "Google" : "Facebook"]);
          if (kind !== "echo") expect(spokenTurns().map((turn) => turn.text)).toEqual([
            initial, "À không, Facebook đi.",
          ]);
        }
      } finally {
        client.ws.close();
        await client.closed;
      }
    },
  );

  it("binds a corrected website before a previous answer releases the queue", async () => {
    gatewayOptions.acknowledgeRequests = true;
    gatewayOptions.speechLocale = () => "vi";
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply();
    const answer = gatewayOptions.answer!;
    const targets: string[] = [];
    gatewayOptions.answer = (input) => {
      const target = input.voiceRevision?.().websiteTarget;
      if (target) targets.push(target);
      return answer(input);
    };
    try {
      sayFor(adapter, "Tóm tắt tài liệu này.");
      await expect.poll(() => requests.length).toBe(1);
      adapter.activity({ kind: "start", sample: 16000 });
      sayFor(adapter, "Mở Google lên đi.");
      await expect.poll(() => adapter.spoken.at(-1)).toBe("Rõ, để tui xem nhé.");
      adapter.activity({ kind: "start", sample: 32000 });
      sayFor(adapter, "À không, Facebook đi.");
      await expect.poll(() => adapter.spoken.at(-1)).toBe("Rõ, để tui đổi sang Facebook.");
      expect(requests).toHaveLength(1);
      release();
      await expect.poll(() => targets).toEqual(["Facebook"]);
      await expect.poll(() => adapter.spoken.at(-1)).toBe("Done.");
      expect(spokenTurns().map((turn) => turn.text)).toEqual([
        "Tóm tắt tài liệu này.", "Mở Google lên đi.", "À không, Facebook đi.",
      ]);
      expect(requests).toHaveLength(2);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it("does not release a later correction when an earlier progress question settles", async () => {
    gatewayOptions.speechLocale = () => "en";
    const { client } = await openLookup("initial");
    const { release } = delayReply();
    const answer = gatewayOptions.answer!;
    let current: Parameters<typeof answer>[0]["voiceRevision"];
    gatewayOptions.answer = (input) => {
      current = input.voiceRevision;
      return answer(input);
    };
    try {
      sayFor(adapter, "Open the website Atlas.");
      await expect.poll(() => adapter.spoken).toEqual(["Sure, one moment."]);
      const prior = current!();
      sayFor(adapter, "How is the work going?");
      const proposed = prior.beforeTool("run_command", { command: "open https://atlas.com" });
      adapter.activity({ kind: "start", sample: 16_000 });
      await expect.poll(() => client.received.some((item) => !item.binary &&
        item.control["role"] === "user" && item.control["text"] === "How is the work going?")).toBe(true);
      sayFor(adapter, "Actually, Northwind instead.");
      expect(await proposed).toBe(false);
      expect(prior.signal.aborted).toBe(true);
      await expect.poll(() => adapter.spoken.at(-1)).toBe("Got it, switching to Northwind.");
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  describe("checking or cancelling live work", () => {
    let previous: ReturnType<typeof nodeWork>;
    let finishReport: () => Promise<void>;
    function startJob(title: string, conversationId: string = CONVERSATION, state: "running" | "queued" = "running") {
      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const accepted = nodeWork().submitBackground({
        conversationId, title, requestText: title,
        run(signal) {
          signal.addEventListener("abort", finish, { once: true });
          return done;
        },
      });
      expect(accepted).toMatchObject({ accepted: true, state });
      return () => { finish(); return done; };
    }
    beforeEach(() => {
      previous = nodeWork();
      configureNodeWork(createWorkSupervisor());
      finishReport = startJob("Private report");
      startJob("Private calendar");
    });
    afterEach(async () => {
      await nodeWork().drain(1_000);
      configureNodeWork(previous);
    });
    const askFromAnotherClient = () => answerSpokenSentence(services, {
      conversationId: CONVERSATION, text: "Cancel that job, please.", at: services.conductor.now(),
    });

    it("keeps a named job cancellation silent while a widget is focused and the answer is pending", async () => {
      const { client } = await openFocusedTable();
      const { requests, release } = delayReply();
      try {
        sayFor(adapter, "Cancel Private report.");
        await expect.poll(() => requests).toEqual(["Cancel Private report."]);
        expect(adapter.spoken).toEqual([]);
        expect(nodeWork().list()).toHaveLength(2);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it("pins a spoken addition to the named edit at onset and drains only its Pi queue", async () => {
      await nodeWork().drain(1_000);
      configureNodeWork(createWorkSupervisor());
      gatewayOptions.speechLocale = () => "en";
      const { client } = await openLookup("initial");
      const dispatcher = createTaskDispatcher({
        conductor: services.conductor, projectRoots: () => [], ownedRoots: () => [],
        onSettled: () => { throw new Error("An addition cannot start a new task"); },
      });
      const workers = ["account.js", "legacy.js"].map((file, index) => {
        const taskId = "task_symbol_" + index;
        const runId = "run_edit_" + index;
        const child = fork(new URL("../../worker/test/fixtures/running-edit.ts", import.meta.url), [taskId, runId], {
          execArgv: [], env: workerEnvironment("fake", undefined), stdio: ["ignore", "ignore", "inherit", "ipc"],
        });
        const edit = bindWorkerEdit(services.conductor, child, {
          version: 1, taskId, runId, taskRevision: 2, leaseEpoch: 1,
        }, CONVERSATION, file, async () => undefined, () => true);
        const finished = new Promise<number | null>((resolve) => child.once("exit", resolve));
        const received: string[] = [];
        child.on("message", (value: { additions?: string[] }) => {
          if (value.additions) received.push(...value.additions);
        });
        return { child, edit, finished, received };
      });
      const edits = workers.map(({ edit }) => edit);
      dispatcher.runningEdits = () => [...edits];
      dispatcher.work = () => edits.map(({ taskId, file }) => ({
        workId: taskId, title: file, conversationId: CONVERSATION, kind: "task", state: "running", startedAt: AT,
      }));
      services.taskDispatch = dispatcher;
      const detach = nodeWork().addSource({ kind: "task", list: dispatcher.work, cancel: () => false });
      try {
        await expect.poll(() => edits.every((edit) => edit.ready()), { timeout: 10_000 }).toBe(true);
        const first = workers[0]!;
        const command = {
          type: "edit-addition", version: 1, taskId: first.edit.taskId, runId: first.edit.runId,
          taskRevision: 2, leaseEpoch: 1, kind: "unit-tests",
        };
        for (const invalid of [{ version: 2 }, { runId: "run_old" }, { leaseEpoch: 2 }, { taskRevision: 1 },
          { taskId: workers[1]!.edit.taskId }, { prompt: "custom text" }, { kind: "custom" }]) {
          first.child.send({ ...command, ...invalid });
        }
        const speak = async (text: string, result: RegExp) => {
          const index = adapter.spoken.length;
          sayFor(adapter, text);
          await expect.poll(() => adapter.spoken[index]).toMatch(result);
        };
        await speak("Add unit tests too.", /name one exact file/i);
        await speak("Add unit tests to other.js.", /name one exact file/i);
        adapter.activity({ kind: "start", sample: 0 });
        edits[1] = { ...edits[1]!, runId: "run_replacement" };
        await speak("Add unit tests to legacy.js.", /skipped/i);
        edits[1] = workers[1]!.edit;
        await speak("Thêm unit test cho legacy.js.", /queued/i);
        await speak("Add unit tests to legacy.js.", /skipped/i);
        const typed = async (person: boolean, stream: boolean) => {
          const response = await handleRequest({ services }, {
            method: "POST", path: "/conversations/" + CONVERSATION + "/messages" + (stream ? "/stream" : ""), query: {},
            headers: { authorization: "Bearer " + token, ...(person && { [COMPOSER_SURFACE_HEADER]: "composer" }) },
            body: JSON.stringify({ text: "Cover edge cases for legacy.js.", surface: "composer", origin: "person" }),
          });
          if (response.stream) await response.stream.run(() => undefined);
          const message = messagesSince(services.runtime.db, CONVERSATION, 0).at(-1);
          expect(message?.role).toBe("assistant");
          const reply = message?.blocks[0];
          return reply?.type === "text" && reply.content;
        };
        expect(await typed(false, false)).toMatch(/skipped|bỏ qua/i);
        expect(await typed(true, true)).toMatch(/queued|đã nhận/i);
        expect(await typed(true, false)).toMatch(/skipped|bỏ qua/i);
        for (const { child } of workers) child.send("release");
        expect(await Promise.all(workers.map(({ finished }) => finished))).toEqual([0, 0]);
        expect(workers[0]!.received).toEqual([]);
        expect(workers[1]!.received).toEqual([
          expect.stringContaining("Also add unit tests"), expect.stringContaining("Also handle edge cases"),
        ]);
      } finally {
        detach();
        for (const { child } of workers) if (child.connected) child.disconnect();
        await Promise.all(workers.map(({ finished }) => finished));
        client.ws.close();
        await client.closed;
      }
    }, 20_000);

    it.each(["detached", "ended", "new job", "alongside Pi"] as const)(
      "never starts or steers a different task for an unsupported addition (%s)", async (mode) => {
        await nodeWork().drain(1_000);
        configureNodeWork(createWorkSupervisor());
        gatewayOptions.speechLocale = () => "en";
        const { client } = await openLookup("initial");
        const { requests, release } = delayReply();
        const finish = mode === "new job" ? undefined : startJob("Detached report");
        const joined: string[] = [];
        const active = mode === "alongside Pi";
        services.turnControl = {
          running: () => active ? [CONVERSATION] : [],
          watchAnswer: () => () => active,
          interrupt: () => { throw new Error("An addition cannot cancel work"); },
          runInBackground: async () => { throw new Error("An addition cannot start work"); },
          steer: async (_, text) => { joined.push(text); return true; },
        };
        try {
          if (active) {
            sayFor(adapter, "Review this function.");
            await expect.poll(() => requests).toEqual(["Review this function."]);
          }
          adapter.activity({ kind: "start", sample: 0 });
          if (mode === "ended") {
            await finish!();
            await expect.poll(() => nodeWork().list()).toEqual([]);
          }
          if (mode === "new job") startJob("Replacement report");
          sayFor(adapter, "Add unit tests too.");
          await expect.poll(() => adapter.spoken.length + requests.length + joined.length).toBeGreaterThan(active ? 1 : 0);
          expect(requests).toEqual(active ? ["Review this function."] : []);
          expect(joined).toEqual([]);
          expect(adapter.spoken[0]).toMatch(/skipped/i);
        } finally {
          release();
          client.ws.close();
          await client.closed;
        }
      },
    );

    it("answers spoken progress before a pending reply, once and only for this conversation", async () => {
      startJob("Private finance", "another-conversation");
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply();
      try {
        sayFor(adapter, "Explain recursion.");
        await expect.poll(() => requests).toEqual(["Explain recursion."]);
        const jobs = nodeWork().list();
        const history = messagesSince(services.runtime.db, CONVERSATION, 0);
        const words = "Đang làm tới đâu rồi?";
        adapter.emitTranscript(words, "user");
        await client.waitFor((m) => !m.binary && m.control["text"] === words, "interim");
        expect(adapter.spoken).toEqual([]);
        adapter.emitTranscript("", "user", true);
        await expect.poll(() => adapter.spoken).toEqual(["Có 2 việc đang chạy."]);
        adapter.emitTranscript(words, "user", true, { utteranceId: "session:u1", fragmentIndex: 0 });
        await finishReport();
        sayFor(adapter, "Clark ơi, làm đến đâu rồi?");
        await expect.poll(() => adapter.spoken).toEqual(["Có 2 việc đang chạy.", "Có 1 việc đang chạy."]);
        expect(nodeWork().list()).toEqual(jobs.filter((job) => job.title !== "Private report"));
        expect(messagesSince(services.runtime.db, CONVERSATION, 0)).toEqual(history);
        expect(JSON.stringify(client.received)).not.toContain("Private");
        release();
        await client.waitFor((m) => !m.binary && String(m.control["text"]).startsWith("Done."), "first reply");
        expect(requests).toEqual(["Explain recursion."]);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it("keeps the work choice open across attention, a thinking pause and progress", async () => {
      gatewayOptions.speechLocale = () => "en";
      const { client, questions } = await openLookup("initial");
      sayFor(adapter, "Cancel that job, please.");
      await expect.poll(() => adapter.spoken.length).toBe(1);
      const card = pendingForConversation(questions)[0]!;
      sayFor(adapter, "Hey Clark!");
      await expect.poll(() => adapter.spoken[1]).toBe("I'm here.");
      sayFor(adapter, "Let me think.");
      sayFor(adapter, "How is the work going?");
      await expect.poll(() => adapter.spoken[2]).toBe("2 jobs are running.");
      expect(pendingForConversation(questions)).toEqual([card]);
      expect(nodeWork().list()).toHaveLength(2);
      sayFor(adapter, "Skip.");
      await expect.poll(() => pendingForConversation(questions)).toEqual([]);
      expect(nodeWork().list()).toHaveLength(2);
      client.ws.close();
      await client.closed;
    });

    it("counts queued work but keeps progress silent when the person has started speaking again", async () => {
      startJob("Private finance", "another-conversation");
      startJob("Private waiting", CONVERSATION, "queued");
      const { start, transcript } = transcriptSource("dedicated");
      const { client } = await openLookup("initial");
      start();
      transcript("Tiến độ thế nào rồi?", true);
      start();
      const status = "Có 2 việc đang chạy và 1 việc đang chờ.";
      await client.waitFor((m) => !m.binary && m.control["final"] === true && m.control["text"] === status, "progress caption");
      expect(adapter.spoken).toEqual([]);
      expect(nodeWork().list()).toHaveLength(4);
      expect(spokenTurns()).toEqual([]);
      client.ws.close();
      await client.closed;
    });

    it("withholds progress for a conversation owned by another node", async () => {
      const other = "conv_other";
      createConversation(services.runtime.db, { conversationId: other, homeNodeId: "another-node", at: AT });
      startJob("Private finance", other);
      const client = connect(url);
      await client.opened;
      client.auth(token, other);
      await client.control("ready");
      sayFor(adapter, "Any progress?");
      await expect.poll(() => adapter.spoken).toEqual(["Tui chưa xác minh được tiến độ trong cuộc trò chuyện này."]);
      expect(nodeWork().list()).toHaveLength(3);
      expect(messagesSince(services.runtime.db, other, 0)).toEqual([]);
      client.ws.close();
      await client.closed;
    });

    it.each(["during speech", "behind an earlier reply"])(
      "refuses a named cancellation when a job with the same title replaces it %s", async (timing) => {
        const dispatched: string[] = [];
        const answer = gatewayOptions.answer!;
        gatewayOptions.answer = (input) => { dispatched.push(input.text); return answer(input); };
        const { client, questions } = await openLookup("initial");
        const { requests, release } = delayReply();
        const command = "Cancel Private report.";
        const queued = timing === "behind an earlier reply";
        try {
          if (queued) {
            sayFor(adapter, "Explain recursion.");
            await expect.poll(() => requests).toEqual(["Explain recursion."]);
            sayFor(adapter, command);
            await client.waitFor((msg) => !msg.binary && msg.control["text"] === command && msg.control["final"] === true,
              "queued named cancellation");
          } else adapter.activity({ kind: "start", sample: 0 });
          await finishReport();
          expect(nodeWork().list()).toMatchObject([{ title: "Private calendar" }]);
          startJob("Private report");
          const running = nodeWork().list();
          if (!queued) sayFor(adapter, command);
          release();
          await expect.poll(() => adapter.spoken.length).toBe(queued ? 2 : 1);
          expect(dispatched).toEqual(queued ? ["Explain recursion."] : []);
          expect(adapter.spoken.at(-1)).toMatch(/Danh sách việc đã thay đổi|The job list changed/u);
          expect(nodeWork().list()).toEqual(running);
          expect(pendingForConversation(questions)).toEqual([]);
        } finally {
          release();
          client.ws.close();
          await client.closed;
        }
      },
    );

    it("never treats a negated suffix as a fresh cancellation after a pause", async () => {
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply();
      try {
        adapter.emitTranscript("Do not", "user");
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(requests).toEqual([]);
        adapter.emitTranscript(" cancel Private report.", "user", true);
        release();
        await expect.poll(() => adapter.spoken.length).toBeGreaterThan(0);
        expect(requests).toEqual(["Do not cancel Private report."]);
        expect(nodeWork().list()).toHaveLength(2);
        sayFor(adapter, "Cancel Private report.");
        await expect.poll(() => requests).toEqual(["Do not cancel Private report.", "Cancel Private report."]);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it("waits for a late negation before dispatching a spoken job name", async () => {
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply();
      try {
        adapter.emitTranscript("Cancel Private report", "user");
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(requests).toEqual([]);
        adapter.emitTranscript(", no, leave it running.", "user", true);
        await expect.poll(() => requests).toEqual(["Cancel Private report, no, leave it running."]);
        expect(nodeWork().list()).toHaveLength(2);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it.each(["Stop", "voice end"])("drops a queued named cancellation after %s", async (reason) => {
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply();
      const command = "Cancel Private report.";
      try {
        sayFor(adapter, "Explain recursion.");
        await expect.poll(() => requests).toEqual(["Explain recursion."]);
        sayFor(adapter, command);
        await client.waitFor((msg) => !msg.binary && msg.control["text"] === command && msg.control["final"] === true,
          "queued named cancellation");
        if (reason === "Stop") stopTurnOnNode(services, { conversationId: CONVERSATION, source: "chat" });
        else {
          client.send({ type: "end" });
          await client.closed;
        }
        release();
        await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(requests).toEqual(["Explain recursion."]);
        expect(nodeWork().list()).toHaveLength(2);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it("waits for a final number, keeps titles private and says the actual outcome once", async () => {
      const { client, questions } = await openLookup("initial");
      sayFor(adapter, "Hủy việc đó đi.");
      await expect.poll(() => adapter.spoken.length).toBe(1);
      const card = pendingForConversation(questions)[0]!;
      expect(adapter.spoken).toEqual([card.prompt]);
      expect(voiceQuestion(card).options.map((option) => option.label)).toEqual(["1", "2"]);
      sayFor(adapter, "stop");
      await client.waitFor((msg) => !msg.binary && msg.control["text"] === "stop" && msg.control["final"] === true, "Stop");
      adapter.emitTranscript("one", "user");
      await new Promise((resolve) => setTimeout(resolve, 25));
      adapter.emitTranscript(" or two", "user", true);
      await expect.poll(() => adapter.spoken.length).toBe(2);
      for (const invalid of [card.options[0]!.label, "do not cancel 2", "9"]) {
        const count = adapter.spoken.length;
        sayFor(adapter, invalid);
        await expect.poll(() => adapter.spoken.length).toBe(count + 1);
      }
      expect(nodeWork().list()).toHaveLength(2);
      expect(pendingForConversation(questions)).toEqual([card]);
      sayFor(adapter, "Chọn số hai.");
      await expect.poll(() => nodeWork().list()).toHaveLength(1);
      expect(card.options[0]!.label).toContain(nodeWork().list()[0]!.title);
      expect(pendingForConversation(questions)).toEqual([]);
      expect(adapter.spoken.slice(5)).toEqual(["Đã yêu cầu dừng. Đang chờ việc kết thúc."]);
      expect(adapter.spoken.join(" ")).not.toContain("Private");
      client.ws.close();
      await client.closed;
    });

    it.each(["Name Private report.", "Name: Private report.", "Tên, Private report."])(
      "accepts a unique spoken job title without reading private titles aloud via %s", async (name) => {
        const { client, questions } = await openLookup("initial");
        sayFor(adapter, "Hủy việc đó đi.");
        await expect.poll(() => adapter.spoken.length).toBe(1);
        expect(adapter.spoken[0]).toMatch(/1, việc nền, \d{2}:\d{2}:\d{2}\. 2, việc nền/u);
        sayFor(adapter, "Name Private.");
        await expect.poll(() => adapter.spoken.length).toBe(2);
        expect(nodeWork().list()).toHaveLength(2);
        expect(pendingForConversation(questions)).toHaveLength(1);
        sayFor(adapter, name);
        await expect.poll(() => nodeWork().list()).toHaveLength(1);
        expect(nodeWork().list()[0]?.title).toBe("Private calendar");
        expect(adapter.spoken.join(" ")).not.toContain("Private");
        client.ws.close();
        await client.closed;
      },
    );

    it("rejects a near match to a spoken job title and keeps the numbered choice available", async () => {
      const { client, questions } = await openLookup("initial");
      sayFor(adapter, "Hủy việc đó đi.");
      await expect.poll(() => adapter.spoken.length).toBe(1);
      const card = pendingForConversation(questions)[0]!;
      for (const attempt of ["Name: private report", "Name:", "Name: Private report, Private calendar", "nein motion"]) {
        const count = adapter.spoken.length;
        sayFor(adapter, attempt);
        await expect.poll(() => adapter.spoken.length).toBe(count + 1);
        expect(nodeWork().list()).toHaveLength(2);
        expect(pendingForConversation(questions)).toEqual([card]);
      }
      sayFor(adapter, "Số hai.");
      await expect.poll(() => nodeWork().list()).toHaveLength(1);
      expect(card.options[0]!.label).toContain(nodeWork().list()[0]!.title);
      client.ws.close();
      await client.closed;
    });

    it("never moves a late number onto a new list and only dismisses the current card on skip", async () => {
      const { client, questions } = await openLookup("initial");
      await askFromAnotherClient();
      adapter.activity({ kind: "start", sample: 0 });
      await askFromAnotherClient();
      const waiting = pendingForConversation(questions);
      sayFor(adapter, "two");
      await expect.poll(() => adapter.spoken[0]).toContain("bỏ qua lựa chọn");
      expect(pendingForConversation(questions)).toEqual(waiting);
      sayFor(adapter, "skip");
      await expect.poll(() => adapter.spoken[1]).toContain("không hủy việc nào");
      expect(pendingForConversation(questions)).toEqual(waiting.slice(0, -1));
      expect(nodeWork().list()).toHaveLength(2);
      client.ws.close();
      await client.closed;
    });

    it("honors Stop while the number is still in the recognition queue", async () => {
      const { client, questions } = await openLookup("initial");
      await askFromAnotherClient();
      sayFor(adapter, "one");
      expect(stopTurnOnNode(services, { conversationId: CONVERSATION, source: "chat" }).stopped).toBe(true);
      await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
      expect(nodeWork().list()).toHaveLength(2);
      expect(pendingForConversation(questions)).toHaveLength(1);
      client.ws.close();
      await client.closed;
    });

    it.each(["chat Stop", "stop", "close", "new list", "another number"])(
      "discards a queued work choice on %s", async (reason) => {
        const { client, questions } = await openLookup("initial");
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        gatewayOptions.answer = async () => { await held; return undefined; };
        const final = (text: string) => client.waitFor((msg) =>
          !msg.binary && msg.control["text"] === text && msg.control["final"] === true, text);
        try {
          sayFor(adapter, "Explain recursion.");
          await final("Explain recursion.");
          await askFromAnotherClient();
          sayFor(adapter, "one");
          await final("one");
          expect(conversationActionRunning(CONVERSATION)).toBe(true);
          if (reason === "chat Stop") {
            expect(stopTurnOnNode(services, { conversationId: CONVERSATION, source: "chat" }).stopped).toBe(true);
          } else if (reason === "close") {
            client.send({ type: "end" });
            await client.closed;
          } else if (reason === "new list") await askFromAnotherClient();
          else {
            const text = reason === "stop" ? "stop" : "two";
            sayFor(adapter, text);
            await final(text);
          }
          const waiting = pendingForConversation(questions);
          release();
          await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
          expect(nodeWork().list()).toHaveLength(2);
          expect(pendingForConversation(questions)).toEqual(waiting);
        } finally {
          release();
          client.ws.close();
          await client.closed;
        }
      },
    );
  });

  async function rejectFolder(questions: ReturnType<typeof interactionDepsFor>) {
    const asked = createQuestion(questions, { kind: "text", question: "Which folder?" }, "project-lookup");
    if (!asked.ok) throw new Error(asked.message);
    const rejected = await answerSpokenQuestion(services, {
      conversationId: CONVERSATION, questionId: asked.interaction.questionId, text: "~/unindexed",
      commandLimit: { forbidden: false },
    });
    expect(rejected.message).toMatch(/thư mục được phép|approved folder/u);
  }

  function delayReply(replyFor: (text: string) => string = () => "Done.") {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const requests: string[] = [];
    services.conductor.respondWithModel = async ({ text }) => {
      requests.push(text);
      await held;
      const reply = replyFor(text);
      return { text: reply, segments: [{ kind: "text", text: reply }], provider: "test", model: "test", elapsedMs: 1 };
    };
    return { requests, release };
  }

  it.each(["Add unit tests to.", "Please include unit tests for…", "À thêm unit test cho", "Kiểm tra cả trường hợp biên cho."])(
    "keeps a spoken addition with a missing target local (%s)", async (text) => {
      gatewayOptions.speechLocale = () => "en";
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply();
      try {
        sayFor(adapter, text);
        await expect.poll(() => requests.length > 0 || client.received.some((frame) =>
          !frame.binary && frame.control["type"] === "error" && frame.control["code"] === "VOICE_ANSWER_FAILED")).toBe(true);
        expect(requests).toEqual([]);
        expect(adapter.spoken).toEqual([]);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    },
  );

  it.each(["on connect", "while speaking"])("does not fork or steer another voice session's task %s", async (when) => {
    gatewayOptions.speechLocale = () => "en";
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply();
    let active = when === "on connect";
    const calls: string[] = [];
    services.turnControl = {
      running: () => active ? [CONVERSATION] : [],
      watchAnswer: () => () => true,
      interrupt: () => { calls.push("interrupt"); return false; },
      runInBackground: async () => { throw new Error("A follow-up cannot create a new job"); },
      steer: async () => { calls.push("steer"); return true; },
    };
    try {
      adapter.emitTranscript("À thêm unit test", "user", false);
      active = true;
      adapter.emitTranscript(" luôn nhé.", "user", true);
      await expect.poll(() => adapter.spoken[0]).toMatch(/skipped/i);
      expect(requests).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it.each(["accepted", "refused", "replaced", "unavailable", "unknown outcome"] as const)(
    "keeps an additive request on the same spoken Pi turn (%s)", async (mode) => {
      gatewayOptions.speechLocale = () => "en";
      const { client } = await openLookup("initial");
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const requests: string[] = [];
      let limit: { forbidden: boolean } | undefined;
      services.conductor.respondWithModel = async ({ text, commandLimit }) => {
        requests.push(text);
        limit = commandLimit;
        await held;
        return { text: "Finished.", segments: [{ kind: "text", text: "Finished." }], provider: "test", model: "test", elapsedMs: 1 };
      };
      let revision = 0;
      const joined: string[] = [];
      let verified = false;
      if (mode !== "unavailable") services.turnControl = {
        running: () => [CONVERSATION],
        watchAnswer: () => {
          const observed = revision;
          return () => revision === observed;
        },
        interrupt: () => { throw new Error("An addition cannot cancel work"); },
        runInBackground: async () => { throw new Error("An addition cannot fork work"); },
        steer: async (id, text, origin, target, asked) => {
          joined.push(text);
          // An addition is one of a fixed few requirements for the work going on, never a change to the canvas, so it
          // joins that work whoever's turn it is rather than being skipped.
          verified = id === CONVERSATION && origin === "person" && !!target &&
            target.commandLimit === limit && target.current() && asked === undefined;
          if (mode === "unknown outcome") throw new Error("Disconnected");
          return mode === "accepted";
        },
      };
      try {
        sayFor(adapter, "Review this function.");
        await expect.poll(() => requests).toEqual(["Review this function."]);
        adapter.emitTranscript("Please include unit", "user", false);
        if (mode === "replaced") revision++;
        adapter.emitTranscript(" tests too.", "user", true);
        await expect.poll(() => adapter.spoken).toHaveLength(1);
        expect(verified).toBe(mode !== "replaced" && mode !== "unavailable");
        expect(joined).toEqual(mode === "replaced" || mode === "unavailable" ? [] : ["Add unit tests too."]);
        expect(adapter.spoken[0]).toMatch(mode === "accepted" ? /queued/i : mode === "unknown outcome" ? /verify/i : /skipped/i);
        release();
        await expect.poll(() => adapter.spoken.at(-1)).toMatch(/^Finished/u);
        expect(requests).toEqual(["Review this function."]);
        expect(JSON.stringify(client.received)).not.toContain("commandLimit");
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    },
  );

  it("reports foreground progress without steering, and sends a compound request through normally", async () => {
    gatewayOptions.speechLocale = () => "en";
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply((text) => text === "Explain recursion." ? "First reply." : "Done.");
    try {
      sayFor(adapter, "Explain recursion.");
      await expect.poll(() => requests).toEqual(["Explain recursion."]);
      sayFor(adapter, "How's the work going?");
      await expect.poll(() => adapter.spoken).toEqual(["I'm still working on your request."]);
      const next = "How is the work going? Include a diagram too.";
      sayFor(adapter, next);
      release();
      await expect.poll(() => requests).toEqual(["Explain recursion.", next]);
      await expect.poll(() => adapter.spoken.at(-1)).toMatch(/^Done\./u);
      expect(adapter.spoken).toHaveLength(2);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it.each(["~/private-marker", "Thử lại."])("keeps a queued folder correction local when a delayed reply lands before %s", async (correction) => {
    const { client, questions } = await openLookup("initial");
    const { requests, release } = delayReply();
    try {
      sayFor(adapter, "Explain recursion.");
      await expect.poll(() => requests).toEqual(["Explain recursion."]);
      await rejectFolder(questions);
      sayFor(adapter, correction);
      await client.waitFor((msg) => !msg.binary && msg.control["text"] === correction && msg.control["final"] === true, "queued correction");
      release();
      await expect.poll(() => adapter.spoken.length).toBe(2);
      expect(adapter.spoken[1]).toContain("tìm lại dự án");
      expect(requests).toEqual(["Explain recursion."]);
      const db = services.runtime.db;
      expect(JSON.stringify(messagesSince(db, CONVERSATION, 0))).not.toContain("private-marker");
      expect(JSON.stringify(allRows(db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
      expect(allRows(db, "SELECT task_id FROM tasks")).toEqual([]);
      sayFor(adapter, "Search for my files.");
      await expect.poll(() => requests).toEqual(["Explain recursion.", "Search for my files."]);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  function transcriptSource(source: "Live" | "dedicated") {
    if (source === "Live") return {
      start: () => adapter.activity({ kind: "start", sample: 0 }),
      transcript: (text: string, final: boolean) => adapter.emitTranscript(text, "user", final),
    };
    let deliver!: (payload: string) => void;
    gatewayOptions.createRecognizer = () => new GeminiTranscribeLiveAdapter({
      createSocket: () => ({
        onOpen: (listener) => queueMicrotask(listener),
        onMessage: (listener) => {
          deliver = listener;
          queueMicrotask(() => listener(JSON.stringify({ setupComplete: {} })));
        },
        onClose() {}, onError() {}, close() {}, send() {},
      }),
    });
    return {
      start: () => deliver(JSON.stringify({ voiceActivity: { type: "ACTIVITY_START", audioOffset: "0s" } })),
      transcript: (text: string, final: boolean) => deliver(JSON.stringify({
        serverContent: { [final ? "inputTranscription" : "interimInputTranscription"]: { text } },
      })),
    };
  }

  it.each([
    ["Live", "vi", "Clark ơi!", "Tui đây.", "Ờ, để mình nghĩ.", "Clark ơi, giải thích đệ quy."],
    ["Live", "vi", "Cờ lạc ơi!", "Tui đây.", "Để mình nghĩ.", "Cờ lạc ơi, giải thích đệ quy."],
    ["dedicated", "en", "Clark, are you there?", "I'm here.", "Let me think.", "Let me think about the design with you."],
  ] as const)("handles standalone attention and a thinking pause locally on %s in %s for %s", async (source, language, call, reply, pause, mixed) => {
    gatewayOptions.speechLocale = () => language;
    const { start, transcript } = transcriptSource(source);
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply();
    release();
    const heard = (text: string) => client.waitFor((m) => !m.binary && m.control["role"] === "user" &&
      m.control["final"] === true && m.control["text"] === text, "settled words");
    start();
    transcript(call, false);
    await client.waitFor((m) => !m.binary && m.control["text"] === call, "interim call");
    expect(adapter.spoken).toEqual([]);
    transcript(source === "Live" ? "" : call, true);
    await heard(call);
    expect(adapter.spoken).toEqual([reply]);
    adapter.startSpeaking(new Uint8Array([1, 2]));
    await client.waitFor((m) => m.binary, "spoken acknowledgement");
    // The recognizer can pick the acknowledgement up from the speaker.
    start();
    transcript(reply.replace("'", "’"), true);
    adapter.finishSpeaking();
    start();
    transcript(pause, true);
    await heard(pause);
    expect(adapter.spoken).toEqual([reply]);
    expect(requests).toEqual([]);
    expect(messagesSince(services.runtime.db, CONVERSATION, 0)).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    start();
    transcript(mixed, true);
    await expect.poll(() => requests).toEqual([mixed]);
    await expect.poll(() => adapter.spoken.at(-1)).toMatch(/^Done\./u);
    expect(adapter.spoken).toHaveLength(2);
    client.ws.close();
    await client.closed;
  });

  it("keeps a delayed reply audible across attention and a thinking pause while idle", async () => {
    const { start, transcript } = transcriptSource("dedicated");
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply();
    try {
      start();
      transcript("Explain recursion.", true);
      await expect.poll(() => requests).toEqual(["Explain recursion."]);
      start();
      transcript("Clark ơi.", true);
      await expect.poll(() => adapter.spoken).toEqual(["Tui đây."]);
      adapter.startSpeaking(new Uint8Array([1, 2]));
      adapter.finishSpeaking();
      await client.waitFor((m) => m.binary, "attention");
      start();
      transcript("Để mình nghĩ.", true);
      await client.waitFor((m) => !m.binary && m.control["final"] === true && m.control["text"] === "Để mình nghĩ.", "pause");
      release();
      await expect.poll(() => adapter.spoken[1]).toMatch(/^Done\./u);
      expect(requests).toEqual(["Explain recursion."]);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it("limits echo suppression to the audible attention reply", async () => {
    gatewayOptions.speechLocale = () => "en";
    const { client } = await openLookup("initial");
    const { requests, release } = delayReply();
    release();
    sayFor(adapter, "Hey, Clark.");
    await expect.poll(() => adapter.spoken).toEqual(["I'm here."]);
    adapter.startSpeaking(new Uint8Array([1, 2]));
    adapter.finishSpeaking();
    await client.waitFor((m) => m.binary, "spoken acknowledgement");
    client.send({ type: "playback-drained", version: 1, through: 1 });
    client.sendAudio([1, 2]);
    await expect.poll(() => adapter.frames).toHaveLength(1);
    await sayAndWait(client, "I'm here.");
    expect(requests).toEqual(["I'm here."]);
  });

  it("keeps a folder correction open across attention and a thinking pause", async () => {
    const { client, questions } = await openLookup("initial");
    await rejectFolder(questions);
    const before = messagesSince(services.runtime.db, CONVERSATION, 0);
    await sayAndWait(client, "Hey Clark");
    sayFor(adapter, "Let me think");
    await sayAndWait(client, "~/unindexed-again");
    expect(adapter.spoken).toHaveLength(2);
    expect(adapter.spoken[1]).toContain("thư mục được phép");
    const history = messagesSince(services.runtime.db, CONVERSATION, 0).slice(before.length);
    expect(JSON.stringify(history)).not.toMatch(/Hey Clark|Let me think|unindexed-again/u);
  });

  it.each(["idle", "speaking again", "muted", "new request"] as const)(
    "plays a delayed answer after a dedicated progress check only while still idle (%s)", async (state) => {
      const { start, transcript } = transcriptSource("dedicated");
      const { client } = await openLookup("initial");
      const { requests, release } = delayReply((text) => text === "Explain recursion." ? "Done." : "Second reply.");
      try {
        start();
        transcript("Explain recursion.", true);
        await expect.poll(() => requests).toEqual(["Explain recursion."]);
        start();
        transcript("Đang làm tới đâu rồi?", true);
        await expect.poll(() => adapter.spoken).toEqual(["Tui vẫn đang xử lý yêu cầu của bạn."]);
        adapter.startSpeaking(new Uint8Array([1, 2]));
        adapter.finishSpeaking();
        await client.waitFor((m) => m.binary, "spoken progress");
        client.send({ type: "playback-drained", version: 1, through: 1 });
        if (state === "speaking again") start();
        if (state === "muted") {
          client.send({ type: "mute", muted: true });
          await expect.poll(() => adapter.muted).toBe(true);
        }
        if (state === "new request") {
          start();
          transcript("Explain iteration.", true);
          await client.waitFor((m) => !m.binary && m.control["text"] === "Explain iteration." && m.control["final"] === true, "next request");
        }
        release();
        await client.waitFor((m) => !m.binary && String(m.control["text"]).startsWith("Done."), "original reply");
        if (state === "new request") {
          await client.waitFor((m) => !m.binary && String(m.control["text"]).startsWith("Second reply."), "next reply");
          expect(requests).toEqual(["Explain recursion.", "Explain iteration."]);
        }
        const speak = state === "idle" || state === "new request";
        const expected = state === "new request" ? /^Second reply\./u : /^Done\./u;
        expect(adapter.spoken.slice(1)).toEqual(speak ? [expect.stringMatching(expected)] : []);
        adapter.startSpeaking(new Uint8Array([3, 4]));
        adapter.finishSpeaking();
        client.send({ type: "end" });
        await client.control("ended");
        expect(client.received.filter((m) => m.binary).map((m) => [...m.bytes])).toEqual(speak ? [[1, 2], [3, 4]] : [[1, 2]]);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    },
  );

  it("reads the current question once the dedicated progress check finishes speaking", async () => {
    const { start, transcript } = transcriptSource("dedicated");
    const { client, questions } = await openLookup("initial");
    const { requests, release } = delayReply();
    const answer = gatewayOptions.answer!;
    gatewayOptions.answer = async (input) => {
      const result = await answer(input);
      if (!result) return;
      const asked = createQuestion(questions, { kind: "text", question: "Which branch?" });
      if (!asked.ok) throw new Error(asked.message);
      return { ...result, pendingInteraction: voiceQuestion(asked.interaction) };
    };
    try {
      start();
      transcript("Explain recursion.", true);
      await expect.poll(() => requests).toEqual(["Explain recursion."]);
      start();
      transcript("Any progress?", true);
      await expect.poll(() => adapter.spoken).toEqual(["Tui vẫn đang xử lý yêu cầu của bạn."]);
      adapter.startSpeaking(new Uint8Array([1, 2]));
      release();
      await client.waitFor((m) => !m.binary && String(m.control["text"]).includes("Which branch?"), "current question");
      expect(adapter.spoken).toHaveLength(1);
      adapter.sendAudioBack(new Uint8Array([3, 4]));
      adapter.finishSpeaking();
      expect(adapter.spoken[1]).toContain("Which branch?");
      adapter.startSpeaking(new Uint8Array([5, 6]));
      adapter.finishSpeaking();
      await client.waitFor((m) => m.binary && m.bytes[0] === 5, "spoken question");
      expect(client.received.filter((m) => m.binary).map((m) => [...m.bytes])).toEqual([[1, 2], [3, 4], [5, 6]]);
      expect(pendingForConversation(questions)).toMatchObject([{ status: "waiting" }]);
      expect(requests).toEqual(["Explain recursion."]);
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  async function verifyPine(questions: ReturnType<typeof interactionDepsFor>) {
    services.projects.roots = () => [dir];
    const path = join(dir, "Pine");
    mkdirSync(path);
    expect(indexDirectoryPath(services.projects, path).ok).toBe(true);
    await rejectFolder(questions);
    await answerSpokenSentence(services, { conversationId: CONVERSATION, text: "Pine", at: clock });
    expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0).at(-1))).toContain("“Pine”");
  }

  it.each(["Live", "dedicated"] as const)(
    "keeps a %s correction private if the first slash arrives after another reply and the mic closes", async (source) => {
      const { transcript } = transcriptSource(source);
      const { client, questions } = await openLookup("initial");
      try {
        await verifyPine(questions);
        const prefix = "I meant ";
        transcript(prefix, false);
        await client.waitFor((m) => !m.binary && String(m.control["text"]).trim() === prefix.trim(), "interim");
        appendHostReply(services, { conversationId: CONVERSATION, text: "Other reply.", at: clock });
        const path = "~/private-marker";
        transcript(source === "Live" ? path : prefix + path, false);
        await client.waitFor((m) => !m.binary && String(m.control["text"]).endsWith(path), "path");
        client.send({ type: "end" });
        await client.closed;
        const db = services.runtime.db;
        expect(JSON.stringify(messagesSince(db, CONVERSATION, 0))).not.toContain("private-marker");
        expect(JSON.stringify(allRows(db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
        expect(allRows(db, "SELECT task_id FROM tasks")).toEqual([]);
      } finally {
        client.ws.close();
        await client.closed;
      }
    },
  );

  it.each(["~/private-marker", "private-marker"])(
    "keeps a verified path correction private when the recognizer drops the cue before %s", async (revision) => {
      const { transcript } = transcriptSource("dedicated");
      const { client, questions } = await openLookup("initial");
      try {
        await verifyPine(questions);
        const { requests, release } = delayReply();
        release();
        const words = "I meant ~/private-marker";
        transcript(words, false);
        await client.waitFor((m) => !m.binary && m.control["text"] === words && m.control["final"] === false, "interim");
        appendHostReply(services, { conversationId: CONVERSATION, text: "Other reply.", at: clock });
        transcript(revision, true);
        await expect.poll(() => adapter.spoken.length).toBe(1);
        expect(requests).toEqual([]);
        expect(adapter.spoken[0]).toContain("tìm lại dự án");
        expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0))).not.toContain("private-marker");
        expect(JSON.stringify(allRows(services.runtime.db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
      } finally {
        client.ws.close();
        await client.closed;
      }
    },
  );

  it("does not answer a new folder prompt with an acknowledgement that began earlier", async () => {
    const { transcript } = transcriptSource("dedicated");
    const { client, questions } = await openLookup("initial");
    try {
      await verifyPine(questions);
      transcript("Thanks", false);
      await client.waitFor((m) => !m.binary && m.control["text"] === "Thanks" && m.control["final"] === false, "interim");
      await rejectFolder(questions);
      const { requests, release } = delayReply();
      release();
      transcript("Thanks.", true);
      await expect.poll(() => adapter.spoken.length).toBe(1);
      expect(requests).toEqual(["Thanks."]);
    } finally {
      client.ws.close();
      await client.closed;
    }
  });

  for (const source of ["Live", "dedicated"] as const) {
    it.each(["correction", "independent request", "correction before another lookup"] as const)(
      "binds only a spoken %s to the verified lookup at the start of " + source, async (kind) => {
        const { start, transcript } = transcriptSource(source);
        const { client, questions } = await openLookup("initial");
        try {
          await verifyPine(questions);
          const { requests, release } = delayReply();
          release();
          const correcting = kind !== "independent request";
          const words = correcting ? "I meant Cedar" : "~/Pine";
          const rest = correcting ? "." : " needs a README update.";
          if (kind === "correction before another lookup") {
            start();
            await answerSpokenSentence(services, { conversationId: CONVERSATION, text: "I meant Pine.", at: clock });
            expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0).at(-1))).toContain("“Pine”");
            transcript(words + rest, true);
          } else {
            transcript(words, false);
            await client.waitFor((m) => !m.binary && m.control["text"] === words && m.control["final"] === false, "interim");
            appendHostReply(services, { conversationId: CONVERSATION, text: "Other reply.", at: clock });
            transcript(source === "Live" ? rest : words + rest, true);
          }
          await expect.poll(() => adapter.spoken.length).toBe(1);
          expect(requests).toEqual(correcting ? [] : [words + rest]);
          if (correcting) {
            expect(adapter.spoken[0]).toContain("tìm lại dự án");
            expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0))).not.toContain("Cedar");
          }
        } finally {
          client.ws.close();
          await client.closed;
        }
      },
    );
  }

  it.each(["Live", "dedicated"] as const)("keeps a %s final with an unfinished quoted folder path local", async (source) => {
    const { transcript } = transcriptSource(source);
    const { client, questions } = await openLookup("initial");
    const { requests, release } = delayReply();
    release();
    try {
      await rejectFolder(questions);
      const path = '"~/private-marker Folder';
      transcript(path, false);
      transcript(source === "Live" ? "" : path, true);
      await expect.poll(() => adapter.spoken.length).toBe(1);
      expect(requests).toEqual([]);
      expect(adapter.spoken[0]).toContain("thư mục được phép");
      const db = services.runtime.db;
      expect(JSON.stringify(messagesSince(db, CONVERSATION, 0))).not.toContain("private-marker");
      expect(JSON.stringify(allRows(db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
    } finally {
      client.ws.close();
      await client.closed;
    }
  });

  it.each(["Live", "dedicated"] as const)("allows an independent %s request beginning with a folder path", async (source) => {
    const { transcript } = transcriptSource(source);
    const { client, questions } = await openLookup("initial");
    const { requests, release } = delayReply();
    release();
    try {
      await rejectFolder(questions);
      transcript("~/Pine", false);
      const request = "~/Pine needs a README update.";
      transcript(source === "Live" ? " needs a README update." : request, true);
      await expect.poll(() => adapter.spoken.length).toBe(1);
      expect(requests).toEqual([request]);
      expect(adapter.spoken[0]).toContain("Done.");
    } finally {
      client.ws.close();
      await client.closed;
    }
  });

  it.each([
    ["Live", "close", "~/private-marker"], ["dedicated", "close", "~/private-marker"],
    ["Live", "final", "~/private-marker"], ["dedicated", "final", "~/private-marker"],
    ["Live", "pause", "~/private-marker"], ["dedicated", "revision", "~/private-marker"],
    ["Live", "close", '"~/private-marker Folder'], ["dedicated", "close", '"~/private-marker Folder'],
    ["Live", "final", '"~/private-marker Folder'], ["dedicated", "final", '"~/private-marker Folder'],
    ["dedicated", "revision", '"~/private-marker Folder'],
  ] as const)(
    "keeps a %s interim folder path private when an unrelated reply lands before %s for %s", async (source, boundary, path) => {
      const { transcript } = transcriptSource(source);
      const { client, questions } = await openLookup("initial");
      const { requests, release } = delayReply();
      try {
        transcript("Explain recursion.", true);
        await expect.poll(() => requests).toEqual(["Explain recursion."]);
        await rejectFolder(questions);
        transcript(path, false);
        await client.waitFor((m) => !m.binary && m.control["text"] === path && m.control["final"] === false, "interim path");
        release();
        await client.waitFor((m) => !m.binary && m.control["final"] === true && String(m.control["text"]).startsWith("Done."), "older answer");
        if (boundary !== "close") {
          if (boundary === "pause") {
            await new Promise((resolve) => setTimeout(resolve, 40));
            transcript("/private-marker-tail", true);
          } else if (boundary === "revision") {
            transcript("private-marker", true);
          } else {
            const suffix = path.startsWith('"') ? '"' : "";
            transcript(source === "dedicated" ? path + suffix : suffix, true);
          }
          transcript("Search for my files.", true);
          await expect.poll(() => requests.at(-1)).toBe("Search for my files.");
        }
        client.send({ type: "end" });
        await client.closed;
        expect(requests).toEqual(boundary === "close" ? ["Explain recursion."] : ["Explain recursion.", "Search for my files."]);
        const db = services.runtime.db;
        expect(JSON.stringify(messagesSince(db, CONVERSATION, 0))).not.toContain("private-marker");
        expect(JSON.stringify(allRows(db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    },
  );

  it("does not apply a final to a different folder retry that arrived while recognition was queued", async () => {
    const { client, questions } = await openLookup("initial");
    await rejectFolder(questions);
    sayFor(adapter, "~/private-marker");
    // A second client answers another lookup before this final leaves the recognition queue.
    await rejectFolder(questions);
    await expect.poll(() => adapter.spoken[0]).toContain("tìm lại dự án");
    expect(spokenTurns()).toHaveLength(2);
    sayFor(adapter, "~/current-marker");
    await expect.poll(() => adapter.spoken[1]).toMatch(/thư mục được phép|approved folder/u);
    expect(spokenTurns()).toHaveLength(3);
    adapter.emitTranscript("~/partial-marker", "user");
    client.send({ type: "end" });
    await client.closed;
    expect(spokenTurns()).toHaveLength(3);
    expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0))).not.toContain("-marker");
  });

  it.each([["chat", false], ["stop", false], ["dừng lại", false], ["stop", true]] as const)(
    "stops a spoken project answer via %s even if another card opens (%s)", async (source, newer) => {
    const { client, questions } = await openLookup("initial");
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const requests: string[] = [];
    services.conductor.respondWithModel = async ({ text }) => {
      requests.push(text);
      await held;
      const reply = "Finished.";
      return { text: reply, segments: [{ kind: "text", text: reply }], provider: "test", model: "test", elapsedMs: 1 };
    };
    try {
      sayFor(adapter, "Explain recursion.");
      await expect.poll(() => requests.length).toBe(1);
      const asked = createQuestion(questions, { kind: "text", question: "Which project?" }, "project-lookup");
      if (!asked.ok) throw new Error(asked.message);
      sayFor(adapter, "Pine");
      await client.waitFor((msg) => !msg.binary && msg.control["text"] === "Pine" && msg.control["final"] === true, "queued answer");
      if (newer) {
        const extra = createQuestion(questions, { kind: "text", question: "Which other project?" }, "project-lookup");
        if (!extra.ok) throw new Error(extra.message);
      }
      const waiting = pendingForConversation(questions);
      expect(waiting).toHaveLength(newer ? 2 : 1);
      if (source === "chat") {
        expect(stopTurnOnNode(services, { conversationId: CONVERSATION, source: "chat" }).stopped).toBe(true);
      } else {
        sayFor(adapter, source);
        await client.waitFor((msg) => !msg.binary && msg.control["text"] === source && msg.control["final"] === true, "spoken Stop");
      }
      release();
      await expect.poll(() => adapter.spoken.length).toBeGreaterThan(0);
      await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
      expect(requests).toHaveLength(1);
      expect(pendingForConversation(questions)).toEqual(waiting);
      sayFor(adapter, "Maple");
      await expect.poll(() => requests.length).toBe(2);
      expect(requests[1]).toContain("Maple");
      expect(pendingForConversation(questions)).toEqual(waiting.slice(0, -1));
    } finally {
      release();
      client.ws.close();
      await client.closed;
    }
  });

  it.each(["initial", "continuation"] as const)("redacts the %s lookup prompt and respects Stop before selection", async (start) => {
    const { client, questions } = await openLookup(start);
    const next = buildQuestionCard(questions, {
      kind: "single-choice", question: "Which folder?", voicePrompt: "private narration",
      options: [
        { id: "app", label: "App" }, { id: "mail", label: "private@example.test" },
        { id: "path", label: "/private/folder" }, { id: "site", label: "Site" },
      ],
    });
    if (!next.ok) throw new Error(next.message);
    next.card.questionId = PROJECT_LOOKUP_QUESTION + next.card.questionId;
    const seen: boolean[] = [];
    services.conductor.respondWithModel = async ({ projectLookupOnly, channel }) => {
      seen.push(projectLookupOnly === true && channel === "voice");
      const text = seen.length === 1 ? "I need a folder." : "Found Pine at site/Pine.";
      return {
        text, provider: "private-provider", model: "private-model", elapsedMs: 1, withheldNote: "private system detail",
        segments: seen.length === 1
          ? [{ kind: "text", text }, { kind: "host-card", block: next.card }]
          : [
              { kind: "block", block: { type: "reasoning", content: "private reasoning", startedAt: AT, endedAt: AT } },
              { kind: "block", block: {
                type: "tool-activity", toolCallId: "call_find", name: "find_project", label: "Search", status: "done",
                args: { query: "Pine" }, result: "private tool details", startedAt: AT, endedAt: AT,
              } },
              { kind: "text", text },
            ],
      };
    };
    sayFor(adapter, start === "initial" ? "Where is Pine?" : "Pine");
    const prompt = "Which folder? App, [redacted], <path> hay Site?";
    await client.waitFor((msg) => !msg.binary && msg.control["text"] === prompt, "the redacted question");
    const replies = client.received.flatMap((msg) =>
      !msg.binary && msg.control["role"] === "assistant" ? [msg.control["text"]] : []);
    expect(replies).toEqual([prompt]);
    expect(adapter.spoken).toEqual([prompt]);
    sayFor(adapter, "stop");
    await client.waitFor((msg) => !msg.binary && msg.control["text"] === "stop" && msg.control["final"] === true, "Stop");
    sayFor(adapter, "Elsewhere");
    await expect.poll(() => adapter.spoken[1]).toContain(prompt);
    expect(pendingForConversation(questions)).toMatchObject([{ questionId: next.card.questionId }]);
    sayFor(adapter, "Site");
    await client.waitFor((msg) => !msg.binary && msg.control["text"] === "Found Pine at site/Pine.", "the lookup result");
    expect(adapter.spoken).toEqual([prompt, expect.stringContaining(prompt), "Found Pine at site/Pine."]);
    expect(adapter.spoken.join(" ")).not.toContain("private");
    expect(JSON.stringify(client.received)).not.toContain("private");
    expect(seen).toEqual([start === "continuation", true]);
    expect(pendingForConversation(questions)).toEqual([]);
    client.ws.close();
    await client.closed;
  });

  it.each(["missing", "failed"])("speaks a retry after answering a lookup when the model is %s", async (kind) => {
    const { client, questions } = await openLookup();
    if (kind === "missing") delete services.conductor.respondWithModel;
    else services.conductor.respondWithModel = async () => { throw new Error("private failure detail"); };
    sayFor(adapter, "Pine");
    await client.waitFor((msg) => !msg.binary && msg.control["role"] === "assistant" && msg.control["final"] === true, "retry");
    expect(adapter.spoken).toEqual([expect.stringMatching(/thư mục được phép|approved folder/u)]);
    expect(JSON.stringify(client.received)).not.toContain("private");
    const stored = messagesSince(services.runtime.db, CONVERSATION, 0).at(-1)?.blocks[0];
    if (kind === "missing") expect(stored).toMatchObject({ type: "text", content: adapter.spoken[0] });
    else expect(stored).toMatchObject({ type: "system-card", status: "blocked" });
    expect(pendingForConversation(questions)).toEqual([]);
    client.ws.close();
    await client.closed;
  });

  it("keeps a stopped lookup's partial answer in chat and out of subsequent speech", async () => {
    const { client, questions } = await openLookup();
    services.conductor.respondWithModel = async ({ projectLookupOnly }) => {
      const text = projectLookupOnly ? "Partial lookup" : "Next reply";
      return { text, segments: [{ kind: "text", text }], provider: "test", model: "test", elapsedMs: 1,
        ...(projectLookupOnly ? { stopped: true as const } : {}) };
    };
    sayFor(adapter, "Pine");
    await expect.poll(() => pendingForConversation(questions)).toEqual([]);
    sayFor(adapter, "Hello");
    await client.waitFor((msg) => !msg.binary && String(msg.control["text"]).startsWith("Next reply"), "the next reply");
    expect(adapter.spoken.map((reply) => reply.split("\n")[0])).toEqual(["Next reply"]);
    expect(JSON.stringify(client.received)).not.toContain("Partial lookup");
    expect(JSON.stringify(messagesSince(services.runtime.db, CONVERSATION, 0))).toContain("Partial lookup");
    client.ws.close();
    await client.closed;
  });

  it("keeps a spoken condition when a confirmation is reduced to a choice", async () => {
    const client = connect(url);
    await client.opened;
    client.auth(token, CONVERSATION);
    await client.control("ready");
    const questions = interactionDepsFor(services, CONVERSATION);
    const asked = createQuestion(questions, { kind: "confirm", question: "Summarize this project?" });
    if (!asked.ok) throw new Error(asked.message);
    const seen: boolean[] = [];
    services.conductor.respondWithModel = async ({ channel, commandLimit }) => {
      seen.push(channel === "voice" && commandLimit?.forbidden === true);
      return { text: "OK", segments: [{ kind: "text", text: "OK" }], provider: "test", model: "test", elapsedMs: 1 };
    };
    sayFor(adapter, "Yes, but do not run commands.");
    await expect.poll(() => seen).toEqual([true]);
    expect(pendingForConversation(questions)).toEqual([]);
    client.ws.close();
    await client.closed;
  });

  it("refuses to start picking while a task awaits approval in the conversation", async () => {
    const files = await Promise.all(["a.png", "b.png"].map((name, i) => upload(name, png(10 + i))));
    waitForApproval();
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, attachmentPickVersion: 1,
      attachmentSelection: { version: 1, attachmentIds: files.map((file) => file.attachmentId) } });
    const response = await client.waitFor((msg) => !msg.binary &&
      ["denied", "ready"].includes(String(msg.control["type"])), "pick authentication");
    expect(response).toMatchObject({ control: { type: "denied", code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    expect(adapter.connected).toBe(0);
    expect(spokenTurns()).toEqual([]);
  });

  it("does not send files picked while speaking with a change to a line of a diff", async () => {
    const checked: boolean[] = [];
    gatewayOptions.diffLine = {
      check: ({ withFiles }) => {
        checked.push(withFiles);
        return Promise.resolve({ state: "files" } as never);
      },
      meant: () => ({ kind: "say", say: "Nothing was done.", marks: { state: "none", targets: [] } }),
      close: () => {},
    };
    const { client, ids, pick, confirm, audio } = await picking();
    pick(1, 0, 1);
    audio();
    await expect.poll(() => adapter.frames.length).toBe(1);
    adapter.activity({ kind: "start", sample: 0 });
    adapter.activity({ kind: "end", sample: 2048 });
    sayFor(adapter, "Change this line to 50");
    await client.control("freeze-attachment-picks");
    confirm(1, [ids[1]!]);
    await expect(client.control("error")).resolves.toMatchObject({
      control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE", message: "Nothing was done." },
    });
    await client.closed;
    expect(checked).toEqual([true]);
    expect(spokenTurns()).toEqual([]);
    expect(receipts(client)).toHaveLength(0);
  });

  it("never binds the second sentence's pick to a delayed first final", async () => {
    const { client, pick, audio } = await picking();
    audio();
    pick(1, 2048, 2);
    audio();
    audio();
    pick(2, 6144, 1);
    audio();
    await expect.poll(() => adapter.frames.length).toBe(4);
    // All the provider events arrive late. The two gesture positions straddle the real end of speech.
    adapter.activity({ kind: "start", sample: 0 });
    adapter.activity({ kind: "end", sample: 4096 });
    sayFor(adapter, "Describe this image");
    const first = await client.waitFor((msg) => !msg.binary &&
      ["error", "freeze-attachment-picks"].includes(String(msg.control["type"])), "reject the ambiguous selection");
    expect(first).toMatchObject({ control: { type: "error", code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    await client.closed;
    expect(spokenTurns()).toEqual([]);
    expect(receipts(client)).toHaveLength(0);
  });

  it.each(["before onset", "straddling the end", "second onset", "no onset", "future offset", "late change"])(
    "rejects gestures with ambiguous speech boundaries (%s)", async (reason) => {
      const { client, pick, audio } = await picking();
      audio();
      pick(1, 2048, 1);
      audio();
      await expect.poll(() => adapter.frames.length).toBe(2);
      if (reason !== "no onset") adapter.activity({ kind: "start", sample: reason === "before onset" ? 2304 : 0 });
      if (reason === "second onset") adapter.activity({ kind: "start", sample: 3000 });
      adapter.activity({ kind: "end", sample: reason === "straddling the end" ? 4095 : reason === "future offset" ? 4200 : 4096 });
      if (reason === "late change") pick(2, 4096, 2);
      await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
      await client.closed;
      expect(spokenTurns()).toEqual([]);
      expect(receipts(client)).toHaveLength(0);
    },
  );

  it.each(["delayed microphone frame", "delayed click", "invalid range"])(
    "does not bind a gesture whose bounds cross the utterance for a %s", async (reason) => {
      const { client, pick, audio } = await picking();
      audio();
      audio();
      await expect.poll(() => adapter.frames.length).toBe(2);
      adapter.activity({ kind: "start", sample: 1024 });
      // The page had received only the first chunk when the person pressed the button.
      // The worklet confirms after the second arrives, so the third must still fit.
      pick(1, 4096, 1, true, reason === "delayed click" ? 0 : reason === "invalid range" ? 4097 : 2048);
      if (reason === "delayed microphone frame") {
        audio();
        await expect.poll(() => adapter.frames.length).toBe(3);
        adapter.activity({ kind: "end", sample: 4096 });
      }
      await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
      await client.closed;
      expect(spokenTurns()).toEqual([]);
      expect(receipts(client)).toHaveLength(0);
    },
  );

  it("binds corrected picks in gesture order across a pause, then waits for agreement on the exact subset", async () => {
    const { client, files, ids, pick, confirm, audio } = await picking();
    audio();
    pick(1, 2048, 2);
    audio();
    await expect.poll(() => adapter.frames.length).toBe(2);
    adapter.activity({ kind: "start", sample: 1024 });
    adapter.emitTranscript("So sánh ảnh này", "user");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(spokenTurns()).toEqual([]);
    expect(client.received.some((x) => !x.binary && x.control["type"] === "freeze-attachment-picks")).toBe(false);
    pick(2, 4096, 0);
    pick(3, 4096, 0, false);
    pick(4, 4096, 1);
    audio();
    await expect.poll(() => adapter.frames.length).toBe(3);
    const other = connect(url);
    await other.opened;
    other.auth(token, CONVERSATION);
    expect(await other.control("denied")).toMatchObject({ control: { code: "VOICE_SESSION_BUSY" } });
    adapter.emitTranscript(" với ảnh này", "user", true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(spokenTurns()).toEqual([]);
    expect(client.received.some((msg) => !msg.binary && msg.control["type"] === "freeze-attachment-picks")).toBe(false);
    adapter.activity({ kind: "end", sample: 6144 });
    const expected = [ids[2]!, ids[1]!];
    expect(await client.control("freeze-attachment-picks")).toMatchObject({
      control: { version: 1, sequence: 4, attachmentIds: expected },
    });
    expect(spokenTurns()).toEqual([]);
    confirm(4, expected);
    expect(await client.control("attachments-used")).toMatchObject({ control: { attachmentIds: expected } });
    sayFor(adapter, "Cảm ơn");
    await expect.poll(spokenTurns).toEqual([
      { text: "So sánh ảnh này với ảnh này", refs: [files[2], files[1]] }, { text: "Cảm ơn", refs: [] },
    ]);
    expect(receipts(client)).toHaveLength(1);
  });

  it.each(["reordered", "replayed", "wrong clock", "foreign", "no audio", "too old", "no picks", "muted"])(
    "does not fall back to all files or a text-only command for %s pointing input", async (reason) => {
      const { client, pick, audio } = await picking();
      if (reason !== "no picks") pick(1, 0, 0);
      if (reason === "reordered") pick(3, 0, 1);
      if (reason === "replayed") pick(1, 0, 0);
      if (reason === "wrong clock") pick(2, 1, 1);
      if (reason === "foreign") client.send({
        type: "attachment-pick", version: 1, sequence: 2, since: 0, through: 0, selected: true,
        attachmentId: (await upload("outside.txt")).attachmentId,
      });
      if (reason === "no audio") sayFor(adapter, "Use this image");
      if (reason === "too old") for (let i = 0; i < 16; i++) audio(16_000);
      if (reason === "no picks") {
        audio();
        await expect.poll(() => adapter.frames.length).toBe(1);
        sayFor(adapter, "Use these");
      }
      if (reason === "muted") client.send({ type: "mute", muted: true });
      await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
      await client.closed;
      expect(spokenTurns()).toEqual([]);
      expect(receipts(client)).toHaveLength(0);
    },
  );

  it.each(["late gesture", "different files", "stale sequence", "another client", "approval", "changed bytes", "expired", "provider loss", "end"])(
    "abandons a frozen request with no effect on %s", async (reason) => {
      const { client, files, ids, pick, confirm, audio } = await picking();
      pick(1, 0, 1);
      audio();
      await expect.poll(() => adapter.frames.length).toBe(1);
      adapter.activity({ kind: "start", sample: 0 });
      adapter.activity({ kind: "end", sample: 2048 });
      sayFor(adapter, "Show this picture");
      await client.control("freeze-attachment-picks");
      if (reason === "approval") waitForApproval();
      if (reason === "another client") {
        const result = await handleRequest({ services }, {
          method: "POST", path: `/conversations/${CONVERSATION}/messages`, query: {},
          headers: { authorization: `Bearer ${token}`, "x-clarkcant-surface": "composer" },
          body: JSON.stringify({ text: "Separate question" }),
        });
        expect(result.status).toBe(202);
      }
      if (reason === "changed bytes") writeFileSync(join(blobsDir(dir), files[1]!.blobRef), png(42));
      if (reason === "expired") clock = instantSchema.parse("2026-09-17T03:02:00.000Z");
      if (reason === "late gesture") pick(2, 2048, 2);
      else if (reason === "provider loss") adapter.loseConnection();
      else if (reason === "end") client.send({ type: "end" });
      else confirm(reason === "stale sequence" ? 2 : 1, [ids[reason === "different files" ? 0 : 1]!]);
      if (reason !== "end") await client.control("error");
      await client.closed;
      expect(spokenTurns().map((turn) => turn.text)).toEqual(reason === "another client" ? ["Separate question"] : []);
      expect(receipts(client)).toHaveLength(0);
    },
  );

  it("keeps the files when the branch for a spoken edit is unclear", async () => {
    const dispatched: string[] = [];
    const answer = gatewayOptions.answer!;
    gatewayOptions.answer = (input) => { dispatched.push(input.text); return answer(input); };
    const file = await upload("api.txt");
    const client = await openSelection([file.attachmentId]);
    await client.control("ready");
    sayFor(adapter, "Giao Claude sửa get user I D trên main, A0, nhánh dev.");
    const first = await client.waitFor((msg) => !msg.binary &&
      ["error", "attachments-used"].includes(String(msg.control["type"])), "branch clarification");
    expect(first).toMatchObject({ control: {
      type: "error", code: "VOICE_ATTACHMENTS_UNAVAILABLE", message: expect.stringMatching(/một nhánh|one branch/iu),
    } });
    await client.closed;
    expect(dispatched).toEqual([]);
    expect(receipts(client)).toEqual([]);
    expect(spokenTurns()).toEqual([]);
    const retry = await openSelection([file.attachmentId]);
    await retry.control("ready");
    sayFor(adapter, "Describe this file.");
    await expect(retry.control("attachments-used")).resolves.toMatchObject({ control: { attachmentIds: [file.attachmentId] } });
    await expect.poll(spokenTurns).toEqual([{ text: "Describe this file.", refs: [file] }]);
  });

  it("stores the exact order once, even when the next sentence arrives while the files are being checked", async () => {
    const files = await Promise.all(["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => upload(name)));
    const refs = files.reverse();
    const ids = refs.map((file) => file.attachmentId);
    const client = await openSelection(ids);
    expect(await client.control("ready")).toMatchObject({ control: { attachmentSelectionVersion: 1 } });
    sayFor(adapter, "So sánh bốn tệp này");
    sayFor(adapter, "Cảm ơn");
    await expect(client.control("attachments-used")).resolves.toMatchObject({ control: { attachmentIds: ids } });
    await expect.poll(spokenTurns).toEqual([{ text: "So sánh bốn tệp này", refs }, { text: "Cảm ơn", refs: [] }]);
    expect(receipts(client)).toHaveLength(1);
  });

  describe("following the page's tray", () => {
    const tray = (client: ReturnType<typeof connect>, attachmentIds: string[], items = attachmentIds.length) =>
      client.send({ type: "tray", version: 1, items, attachmentIds });
    const settled = (client: ReturnType<typeof connect>) => new Promise<void>((resolve) => {
      // The gateway answers frames in order, so a pong means the ones before it were read.
      client.ws.once("pong", () => resolve());
      client.ws.ping();
    });

    it("sends the files the tray holds when the sentence is said, not the ones it was opened with", async () => {
      const files = await Promise.all(["a.txt", "b.txt", "c.txt"].map((name) => upload(name)));
      const ids = files.map((file) => file.attachmentId);
      const client = await openSelection(ids);
      expect(await client.control("ready")).toMatchObject({ control: { trayVersion: 1 } });
      tray(client, [ids[0]!, ids[2]!]);
      await settled(client);
      sayFor(adapter, "So sánh hai tệp này");
      await expect(client.control("attachments-used")).resolves.toMatchObject({ control: { attachmentIds: [ids[0], ids[2]] } });
      expect(spokenTurns()).toEqual([{ text: "So sánh hai tệp này", refs: [files[0], files[2]] }]);
    });

    it("carries no file once the tray was cleared, and a pinned one again with the next sentence", async () => {
      const [pinned, other] = await Promise.all(["a.txt", "b.txt"].map((name) => upload(name)));
      const client = await openSelection([pinned!.attachmentId, other!.attachmentId]);
      await client.control("ready");
      await sayAndWait(client, "Đọc hai tệp này");
      tray(client, [pinned!.attachmentId]);
      await settled(client);
      await sayAndWait(client, "Đọc lại tệp này");
      tray(client, []);
      await settled(client);
      await sayAndWait(client, "Cảm ơn");
      expect(spokenTurns().map(({ refs }) => refs.map((ref) => ref.filename))).toEqual([["a.txt", "b.txt"], ["a.txt"], []]);
    });

    it("gives an ordinary microphone no file, and ends a session that names one this conversation does not have", async () => {
      const file = await upload("a.txt");
      const ordinary = connect(url);
      await ordinary.opened;
      ordinary.auth(token, CONVERSATION);
      await ordinary.control("ready");
      tray(ordinary, [file.attachmentId]);
      await settled(ordinary);
      await sayAndWait(ordinary, "Cảm ơn");
      expect(spokenTurns()).toEqual([{ text: "Cảm ơn", refs: [] }]);
      ordinary.ws.close();
      await ordinary.closed;

      adapter = new FakeAdapter();
      const chosen = await openSelection([file.attachmentId]);
      await chosen.control("ready");
      tray(chosen, ["att_missing0001"]);
      await expect(chosen.control("denied")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    });

    it("tells the resolver of commands how much the tray holds", async () => {
      const counts: (number | undefined)[] = [];
      gatewayOptions.resolveAppIntent = ({ trayItems }) => {
        counts.push(trayItems);
        return { kind: "none" };
      };
      const client = connect(url);
      await client.opened;
      client.auth(token, CONVERSATION);
      await client.control("ready");
      await sayAndWait(client, "Bỏ ảnh thứ hai");
      client.send({ type: "tray", version: 1, items: 4 });
      await settled(client);
      await sayAndWait(client, "Bỏ ảnh thứ hai");
      expect(counts).toEqual([undefined, 4]);
    });
  });

  it("preserves an explicit selection across attention and a thinking pause", async () => {
    const ref = await upload("report.txt");
    const client = await openSelection([ref.attachmentId]);
    await client.control("ready");
    await sayAndWait(client, "Clark ơi!");
    expect(adapter.spoken).toEqual(["Tui đây."]);
    sayFor(adapter, "Ờ, để mình nghĩ.");
    await sayAndWait(client, "Read this report.");
    expect(receipts(client)).toHaveLength(1);
    expect(spokenTurns()).toEqual([{ text: "Read this report.", refs: [ref] }]);
  });

  it("refuses to move a speech-timed selection from an attention call to a later request", async () => {
    const { client, pick, audio } = await picking();
    audio();
    pick(1, 2048, 1);
    audio();
    await expect.poll(() => adapter.frames.length).toBe(2);
    adapter.activity({ kind: "start", sample: 0 });
    adapter.activity({ kind: "end", sample: 4096 });
    sayFor(adapter, "Hey Clark.");
    await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    await client.closed;
    expect(spokenTurns()).toEqual([]);
    expect(receipts(client)).toHaveLength(0);
  });

  it("keeps a progress question with an explicitly selected file on the attachment path", async () => {
    const ref = await upload("report.txt");
    const client = await openSelection([ref.attachmentId]);
    await client.control("ready");
    await sayAndWait(client, "How is the work going?");
    expect(receipts(client)).toHaveLength(1);
    expect(spokenTurns()).toEqual([{ text: "How is the work going?", refs: [ref] }]);
  });

  const incomplete = "Thêm mấy ảnh này vào. của";
  const correction = "Thêm mấy ảnh vừa rồi vào README của Atlas.";

  async function sayAndWait(client: ReturnType<typeof connect>, text: string) {
    const start = client.received.length;
    sayFor(adapter, text);
    await client.waitFor(
      (msg) => !msg.binary && msg.control["type"] === "transcript" && msg.control["role"] === "assistant" &&
        msg.control["final"] === true && client.received.indexOf(msg) >= start,
      "the next completed answer",
    );
    adapter.finishSpeaking();
  }

  it("keeps an explicit file selection out of a screenshot retake and available for the next request", async () => {
    const ref = await upload("notes.txt");
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, websiteReview: REVIEW,
      attachmentSelection: { version: 1, attachmentIds: [ref.attachmentId] } });
    await client.control("ready");
    await sayAndWait(client, "Retake screenshot 1.");
    expect(receipts(client)).toHaveLength(0);
    expect(client.received.some((x) => !x.binary && x.control["type"] === "freeze-website-review")).toBe(false);
    await sayAndWait(client, "Read my file");
    expect(spokenTurns()).toEqual([{ text: "Retake screenshot 1.", refs: [] }, { text: "Read my file", refs: [ref] }]);
    expect(receipts(client)).toHaveLength(1);
  });

  it("preserves a selected file when a screenshot edit is unavailable", async () => {
    const ref = await upload("notes.txt");
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, websiteReview: REVIEW, websiteEdit: EDIT,
      attachmentSelection: { version: 1, attachmentIds: [ref.attachmentId] } });
    expect(await client.control("ready")).not.toHaveProperty("control.websiteEditVersion");
    await sayAndWait(client, "Swap the screenshots.");
    expect(spokenTurns()).toEqual([]);
    expect(receipts(client)).toHaveLength(0);
    expect(client.received.some((x) => !x.binary && x.control["type"] === "freeze-website-edit")).toBe(false);
    await sayAndWait(client, "Read my file");
    expect(spokenTurns()).toEqual([{ text: "Read my file", refs: [ref] }]);
  });

  it("keeps voice available to answer an open question without accepting a screenshot edit", async () => {
    const questions = interactionDepsFor(services, CONVERSATION);
    const asked = createQuestion(questions, { kind: "text", question: "Which branch should I use?" });
    if (!asked.ok) throw new Error(asked.message);
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, websiteReview: REVIEW, websiteEdit: EDIT });
    expect(await client.control("ready")).toMatchObject({ control: { websiteEditVersion: 2, websiteReviewVersion: 1 } });
    await sayAndWait(client, "Swap the screenshots.");
    expect(pendingForConversation(questions)).toMatchObject([{ questionId: asked.interaction.questionId, status: "waiting" }]);
    expect(client.received.some((x) => !x.binary && x.control["type"] === "freeze-website-edit")).toBe(false);
    await sayAndWait(client, "Use the main branch.");
    expect(pendingForConversation(questions)).toEqual([]);
  });

  it("negotiates the screenshot edit protocol while a pending approval prevents an edit", async () => {
    waitForApproval();
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, websiteReview: REVIEW, websiteEdit: EDIT });
    expect(await client.control("ready")).toMatchObject({ control: { websiteEditVersion: 2 } });
    clock = instantSchema.parse("2026-09-17T03:16:00.000Z");
    await sayAndWait(client, "Swap the screenshots.");
    expect(client.received.some((x) => !x.binary && x.control["type"] === "freeze-website-edit")).toBe(false);
    expect(boundReviews).toEqual([]);
  });

  it("does not use a review if an approval opens while the page is checking it", async () => {
    const client = connect(url);
    await client.opened;
    client.send({ type: "auth", token, conversationId: CONVERSATION, websiteReview: REVIEW });
    await client.control("ready");
    sayFor(adapter, "Retake screenshot 1.");
    const freeze = await client.control("freeze-website-review");
    if (freeze.binary) throw new Error("Expected a review request");
    waitForApproval();
    client.send({ type: "website-review-current", requestId: freeze.control["requestId"], current: true });
    await client.waitFor((msg) => !msg.binary && msg.control["role"] === "assistant" && msg.control["final"] === true, "clarification");
    expect(boundReviews).toEqual([]);
    expect(spokenTurns()).toEqual([{ text: "Retake screenshot 1.", refs: [] }]);
  });

  async function openWithImages() {
    for (const name of ["Atlas", "Research and Development"]) {
      const path = join(dir, name);
      mkdirSync(path);
      expect(indexDirectoryPath({ ...services.projects, roots: () => [dir] }, path).ok).toBe(true);
    }
    const first = await upload("a.png", png(50));
    const second = await upload("b.png", png(190));
    const refs = [second, first];
    const ids = refs.map((ref) => ref.attachmentId);
    const client = await openSelection(ids);
    await client.control("ready");
    clock = instantSchema.parse("2026-09-17T03:01:00.000Z");
    return { client, refs, ids };
  }

  async function askWithImages(text = incomplete) {
    const { client, refs, ids } = await openWithImages();
    await sayAndWait(client, text);
    await expect(client.control("attachments-used")).resolves.toMatchObject({ control: { attachmentIds: ids } });
    expect(spokenTurns()).toEqual([{ text, refs }]);
    const { db, identity } = services.runtime;
    const [original] = messagesSince(db, CONVERSATION, 0);
    const taskId = readmeTaskId(identity.nodeId, identity.ownerPrincipalId, CONVERSATION, original!.messageId);
    return { client, refs, taskId };
  }

  it.each(["during", "after"])("keeps one image correction across a progress check %s the original reply", async (when) => {
    const { client, refs } = await openWithImages();
    const answer = gatewayOptions.answer!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    gatewayOptions.answer = async (input) => {
      const reply = await answer(input);
      await held;
      return reply;
    };
    try {
      sayFor(adapter, incomplete);
      await client.control("attachments-used");
      if (when === "during") await sayAndWait(client, "Any progress?");
      release();
      await client.waitFor((m) => !m.binary && String(m.control["text"]).includes("2 ảnh vào đâu?"), "image clarification");
      adapter.finishSpeaking();
      if (when === "after") await sayAndWait(client, "Any progress?");
      await sayAndWait(client, correction);
      await sayAndWait(client, correction);
      expect(spokenTurns()).toEqual([{ text: incomplete, refs }, { text: correction, refs }, { text: correction, refs: [] }]);
      expect(receipts(client)).toHaveLength(1);
    } finally {
      release();
    }
  });

  it.each([
    { request: incomplete, prompt: /2 ảnh vào đâu\?.*mấy ảnh vừa rồi.*tên dự án/u, text: correction },
    { request: incomplete, prompt: /2 ảnh vào đâu/u, text: "Add those same images to the Research and Development README." },
    {
      request: "Add these images to the README for.",
      prompt: /Where.*2 selected images\?.*those same images.*project name/u,
      text: "Add those same images to the Atlas README.",
    },
  ])(
    "speaks a clarification, then reuses the same images once without a second receipt for $request",
    async ({ request, prompt, text }) => {
      const { client, refs } = await askWithImages(request);
      expect(adapter.spoken).toEqual([expect.stringMatching(prompt)]);
      const replies = messagesSince(services.runtime.db, CONVERSATION, 0).filter((message) => message.role === "assistant");
      expect(replies).toMatchObject([{ blocks: [{ type: "text", content: adapter.spoken[0] }] }]);
      clock = instantSchema.parse("2026-09-17T03:01:59.999Z");
      await sayAndWait(client, text);
      await sayAndWait(client, text);
      expect(spokenTurns()).toEqual([{ text: request, refs }, { text, refs }, { text, refs: [] }]);
      expect(adapter.spoken.at(-1)).toMatch(/chọn lại ảnh|select the images again/u);
      expect(receipts(client)).toHaveLength(1);
    },
  );

  it.each([
    "Add those same images to the canvas, not the README.",
    "Add those same images to the README of Atlas only if I agree.",
    "Add those same images to the README of Atlas after I confirm.",
    "Add those same images to the README of Atlas when I say go.",
    "Thêm mấy ảnh vừa rồi vào README của Atlas sau khi mình đồng ý.",
    "Add those same images to the README of a different project.",
    "Thêm mấy ảnh vừa rồi vào README của Atlas nếu mình đồng ý.",
  ])("does not reattach images when the destination is conditional or negated: %s", async (text) => {
    const { client, refs } = await askWithImages();
    await sayAndWait(client, text);
    expect(spokenTurns()).toEqual([{ text: incomplete, refs }, { text, refs: [] }]);
    expect(receipts(client)).toHaveLength(1);
  });

  it("forgets the selection after an unrelated sentence", async () => {
    const { client, refs } = await askWithImages();
    await sayAndWait(client, "thanks");
    await sayAndWait(client, correction);
    expect(spokenTurns()).toEqual([
      { text: incomplete, refs }, { text: "thanks", refs: [] }, { text: correction, refs: [] },
    ]);
    expect(receipts(client)).toHaveLength(1);
  });

  it("does not recover images from the same conversation on a new voice connection", async () => {
    const { client, refs } = await askWithImages();
    client.send({ type: "end" });
    await client.closed;
    const next = connect(url);
    await next.opened;
    next.auth(token, CONVERSATION);
    await next.control("ready");
    await sayAndWait(next, correction);
    expect(spokenTurns()).toEqual([{ text: incomplete, refs }, { text: correction, refs: [] }]);
    expect(receipts(next)).toHaveLength(0);
  });

  async function expectRejectedCorrection({ client, taskId }: Awaited<ReturnType<typeof askWithImages>>) {
    const { db } = services.runtime;
    const before = messagesSince(db, CONVERSATION, 0);
    const taskEvents = () => eventsSince(db, { conversationId: CONVERSATION, stream: "task", afterSequence: 0 });
    const previousEvents = taskEvents();
    sayFor(adapter, correction);
    await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    await client.closed;
    expect(messagesSince(db, CONVERSATION, 0)).toEqual(before);
    expect(taskEvents()).toEqual(previousEvents);
    expect(effectsForTask(db, taskId)).toEqual([]);
    expect(receipts(client)).toHaveLength(1);
  }

  it.each(["Any progress?", "Clark ơi!"])("does not extend the original image expiry after %s", async (interlude) => {
    const request = await askWithImages();
    clock = instantSchema.parse("2026-09-17T03:01:59.000Z");
    await sayAndWait(request.client, interlude);
    clock = instantSchema.parse("2026-09-17T03:02:00.000Z");
    await expectRejectedCorrection(request);
  });

  it.each(["expired", "revoked", "modified"])("rejects a correction when the original selection is %s", async (reason) => {
    const request = await askWithImages();
    if (reason === "expired") clock = instantSchema.parse("2026-09-17T03:02:00.000Z");
    if (reason === "revoked") deleteAttachmentsForConversation(services.runtime.db, CONVERSATION);
    if (reason === "modified") writeFileSync(join(blobsDir(dir), request.refs[1]!.blobRef), png(120));
    await expectRejectedCorrection(request);
  });

  it("rejects reuse if a composer client sent a newer message in the same conversation", async () => {
    const request = await askWithImages();
    const result = await handleRequest({ services }, {
      method: "POST", path: `/conversations/${CONVERSATION}/messages`, query: {},
      headers: { authorization: `Bearer ${token}`, "x-clarkcant-surface": "composer" },
      body: JSON.stringify({ text: "What time is it?" }),
    });
    expect(result.status).toBe(202);
    const users = messagesSince(services.runtime.db, CONVERSATION, 0).filter((message) => message.role === "user");
    expect(users.map((message) => message.surface)).toEqual(["voice", "composer"]);
    await expectRejectedCorrection(request);
  });

  it("leaves a question raised during image verification unanswered and rejects the correction", async () => {
    const { client, refs, taskId } = await askWithImages();
    const questions = interactionDepsFor(services, CONVERSATION);
    sayFor(adapter, correction);
    // Let the recognition and answer queues start the file read, before any filesystem callback can run.
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    const asked = createQuestion(questions, { kind: "text", question: "Which branch should I use?" });
    if (!asked.ok) throw new Error(asked.message);
    await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    await client.closed;
    expect(pendingForConversation(questions)).toMatchObject([{ questionId: asked.interaction.questionId, status: "waiting" }]);
    expect(spokenTurns()).toEqual([{ text: incomplete, refs }]);
    expect(receipts(client)).toHaveLength(1);
    expect(effectsForTask(services.runtime.db, taskId)).toEqual([]);
  });

  it("does not reuse images from a request whose README task failed", async () => {
    const text = "Add these images to the Atlas README.";
    const request = await askWithImages(text);
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    createTask(services.conductor, {
      taskId: request.taskId, conversationId: CONVERSATION, goal: text,
      principal: { kind: "user", nodeId: nodeIdSchema.parse(nodeId), principalId: principalIdSchema.parse(ownerPrincipalId) },
    });
    expect(applyTaskEvent(services.conductor, request.taskId, "resolve.start").ok).toBe(true);
    expect(applyTaskEvent(services.conductor, request.taskId, "resolve.failed")).toMatchObject({ ok: true, task: { state: "failed" } });
    await expectRejectedCorrection(request);
  });

  it("rejects unavailable, malformed and cross-conversation selections before opening the provider", async () => {
    const { attachmentId } = await upload("private.txt");
    for (const [ids, conversation, version] of [
      [[attachmentId], "conv_elsewhere", 1], [[attachmentId], CONVERSATION, 2], [[attachmentId, attachmentId], CONVERSATION, 1],
      [[], CONVERSATION, 1], [["att_unknown"], CONVERSATION, 1], [[attachmentId], "", 1],
    ] as [string[], string, number][]) {
      const client = await openSelection(ids, conversation, version);
      await expect(client.control("denied")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
      await client.closed;
    }
    expect(adapter.connected).toBe(0);
  });

  it.each(["expired", "modified", "missing", "revoked"])("refuses a %s file without falling back to a text-only request", async (reason) => {
    const { attachmentId, blobRef } = await upload("chart.txt");
    const client = await openSelection([attachmentId]);
    await client.control("ready");
    const path = join(blobsDir(dir), blobRef);
    if (reason === "modified") writeFileSync(path, "other.txt");
    if (reason === "missing") rmSync(path);
    if (reason === "revoked") deleteAttachmentsForConversation(services.runtime.db, CONVERSATION);
    if (reason === "expired") clock = instantSchema.parse("2026-09-17T03:02:00.000Z");
    sayFor(adapter, "Describe this attachment");
    await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ATTACHMENTS_UNAVAILABLE" } });
    await client.closed;
    expect(messagesSince(services.runtime.db, CONVERSATION, 0)).toHaveLength(0);
    expect(receipts(client)).toHaveLength(0);
  });
});

afterEach(async () => {
  if (context === undefined) return;
  await context.gateway.close();
  await new Promise<void>((resolve) => context?.server.close(() => resolve()));
  context = undefined;
});

describe("one spoken adjustment for a local photo preview", () => {
  const photoEdit = { version: 1, revision: "22c83034-51a4-4f02-82d0-292050e37436" };
  const auth = { type: "auth", token: TOKEN, photoEdit };

  async function openPhoto(optIn: false | "photo-removal" | "photo-edits" = "photo-removal") {
    const adapter = new FakeAdapter();
    let clock = AT;
    const conversationCalls: string[] = [];
    const voiceLiveUtterance: VoiceGatewayOptions["voiceLiveUtterance"] = {};
    context = await startGateway(() => "credential", adapter, {
      now: () => clock,
      voiceLiveUtterance,
      recognitionContext: async () => { conversationCalls.push("vocabulary"); throw new Error("unexpected project read"); },
      pendingFor: () => { conversationCalls.push("question"); return undefined; },
      resolveAppIntent: () => { conversationCalls.push("intent"); return { kind: "none" }; },
      answer: async () => { conversationCalls.push("answer"); return undefined; },
    });
    const client = connect(context.url);
    await client.opened;
    client.send(auth);
    const ready = await client.control("ready");
    if (ready.binary) throw new Error("Expected a photo microphone");
    expect(ready.control).toEqual({
      type: "ready", sessionId: expect.any(String), photoEditVersion: 1, photoRemovalVersion: 1, photoEditsVersion: 2, inputSampleRateHz: 16000, willRecord: false,
    });
    expect(voiceLiveUtterance.sendUserText).toBeUndefined();
    if (optIn) client.send({ type: optIn, ...photoEdit, version: optIn === "photo-edits" ? 2 : 1 });
    client.sendAudio([1, 2]);
    await expect.poll(() => adapter.frames.length).toBe(1);
    const emit = (text: string, fragmentIndex: number, final = false) => {
      adapter.emitTranscript(text, "user", final, { voiceSessionId: String(ready.control["sessionId"]), fragmentIndex });
    };
    return {
      adapter, client, emit, conversationCalls, ...context,
      expire: () => { clock = instantSchema.parse("2026-09-17T03:00:31.000Z"); },
    };
  }

  it("keeps the original clarify intent for a client without removal support", async () => {
    const { client, emit } = await openPhoto(false);
    emit("Làm sáng ảnh này, xoá thùng rác bên cạnh", 0, true);
    await client.closed;
    expect(client.received.slice(1)).toEqual([{
      binary: false, control: { type: "photo-edit", ...photoEdit, edit: { kind: "clarify" } },
    }]);
  });

  const BRIGHTER = { kind: "adjust", field: "brightness", delta: 5 };
  it.each([
    ["Sáng hơn một chút, tăng tương phản rồi cắt vuông", [BRIGHTER, { kind: "adjust", field: "contrast", delta: 10 }, { kind: "crop", shape: "square" }]],
    ["Set brightness to 20", [{ kind: "set", field: "brightness", value: 20 }]],
    ["Độ bão hòa về 0", [{ kind: "set", field: "saturation", value: 0 }]],
    ["Hoàn tác", [{ kind: "undo" }]],
    ["Cắt vuông rồi gửi cho mẹ", [{ kind: "clarify" }]],
  ])("returns everything %s asks for to a client that takes several", async (text, edits) => {
    const { client, emit } = await openPhoto("photo-edits");
    emit(text, 0, true);
    await client.closed;
    expect(client.received.slice(1)).toEqual([{ binary: false, control: { type: "photo-edit", version: 2, revision: photoEdit.revision, edits } }]);
  });

  it.each(["Sáng hơn một chút, tăng tương phản rồi cắt vuông", "Đặt độ sáng 20", "Tăng độ bão hòa"])(
    "asks an older client to say %s again instead of doing part of it", async (text) => {
      const { client, emit } = await openPhoto();
      emit(text, 0, true);
      await client.closed;
      expect(client.received.slice(1)).toEqual([{ binary: false, control: { type: "photo-edit", ...photoEdit, edit: { kind: "clarify" } } }]);
    },
  );

  it.each([
    { type: "photo-edits", version: 1 }, { type: "photo-edits", version: 2, revision: "another" }, { type: "photo-edits", version: 2, extra: true },
  ])("revokes capture on an opt-in it does not know %j", async (option) => {
    const { client, emit } = await openPhoto(false);
    client.send({ ...photoEdit, ...option });
    await client.closed;
    emit("Undo", 0, true);
    expect(client.received).toHaveLength(1);
  });

  it.each(["photo-removal", "photo-edits"])("revokes capture if the %s opt-in arrives after audio", async (type) => {
    const { client, emit } = await openPhoto(false);
    client.send({ type, ...photoEdit, version: type === "photo-edits" ? 2 : 1 });
    await client.closed;
    emit("Remove the object", 0, true);
    expect(client.received).toHaveLength(1);
  });

  it.each([
    ["Làm sáng ảnh này", ".", { kind: "adjust", field: "brightness", delta: 10 }],
    ["Làm sáng ảnh này", ", xoá thùng rác bên cạnh.", { kind: "select-removal", brighten: true }],
    ["Làm sáng ảnh này", ", xoá thùng rác bên cạnh và gửi đi.", { kind: "clarify" }],
    ["Open settings", "", { kind: "clarify" }],
  ])("waits beyond a pause in %s and returns only the bound final", async (first, rest, edit) => {
    const { adapter, client, conversationCalls, emit, gateway, deps } = await openPhoto();
    adapter.startSpeaking(Uint8Array.of(1, 2));
    adapter.emitTranscript("undo", "assistant", true);
    emit(first, 0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(client.received).toHaveLength(1);
    emit(rest, 1);
    emit("", 2, true);
    emit("Undo", 0, true);
    await client.closed;
    expect(client.received.slice(1)).toEqual([{ binary: false, control: { type: "photo-edit", ...photoEdit, edit } }]);
    expect(conversationCalls).toEqual([]);
    expect(adapter.spoken).toEqual([]);
    expect(adapter.disconnected).toBe(1);
    expect(gateway.activeSessionCount()).toBe(0);
    expect(messagesSince(deps.db, CONVERSATION, 0)).toEqual([]);
  });

  it.each(["mute", "end", "focus", "lost", "expired", "gap"])("revokes a partial on %s before the final", async (reason) => {
    const { adapter, client, emit, expire, gateway } = await openPhoto();
    emit("Undo", 0);
    if (reason === "lost") adapter.loseConnection();
    else if (reason === "expired" || reason === "gap") {
      if (reason === "expired") expire();
      emit("", reason === "gap" ? 2 : 1, true);
    } else client.send({ type: reason, muted: true });
    await client.closed;
    emit("", 1, true);
    expect(client.received.some((message) => !message.binary && message.control["type"] === "photo-edit")).toBe(false);
    expect(adapter.disconnected).toBe(1);
    expect(gateway.activeSessionCount()).toBe(0);
  });

  it("refuses mixed, malformed and machine offers before opening any provider", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    for (const extra of [
      { conversationId: CONVERSATION }, { conversationId: "" }, { websiteEdit: EDIT }, { websiteReview: REVIEW },
      { attachmentSelection: {} }, { attachmentPickVersion: 1 }, { projectSelection: {} }, { widgetPerform: 1 },
      { photoEdit: null }, { photoEdit: EDIT }, { photoEdit: { ...photoEdit, version: 2 } },
      { photoEdit: { ...photoEdit, attachmentId: "attachment" } }, { image: "bytes" }, {},
    ]) {
      const client = connect(context.url, Object.keys(extra).length ? undefined : { "x-clarkcant-surface": "relay" });
      await client.opened;
      client.send({ ...auth, ...extra });
      expect(await client.control("denied")).toMatchObject({ control: { code: "VOICE_PHOTO_UNAVAILABLE" } });
      await client.closed;
    }
    expect(adapter.connected).toBe(0);
  });
});

describe("a spoken website review request", () => {
  const command = "Retake screenshot 1.";
  async function openReview(auth: Control = { websiteReview: REVIEW }, machine = false, locale: "en" | "vi" = "en") {
    const adapter = new FakeAdapter();
    const voiceLiveUtterance: VoiceGatewayOptions["voiceLiveUtterance"] = {};
    const requests: { text: string; websiteReview: WebsiteReview | undefined }[] = [];
    const commands: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      voiceLiveUtterance,
      speechLocale: () => locale,
      resolveAppIntent: ({ text }) => { commands.push(text); return { kind: "none" }; },
      answer: async ({ text, websiteReview }) => {
        requests.push({ text, websiteReview });
        return { reply: `reply ${requests.length}`, recordedMessages: 0 };
      },
    });
    const client = connect(context.url, machine ? { "x-clarkcant-surface": "relay" } : undefined);
    await client.opened;
    client.send({ type: "auth", token: TOKEN, conversationId: CONVERSATION, ...auth });
    const ready = await client.control("ready");
    const freezes = () => client.received.filter((x) => !x.binary && x.control["type"] === "freeze-website-review");
    const freeze = async () => {
      const frame = await client.control("freeze-website-review");
      if (frame.binary) throw new Error("Expected a review request");
      expect(frame.control).toEqual({ type: "freeze-website-review", requestId: expect.any(String) });
      return { type: "website-review-current", requestId: frame.control["requestId"], current: true };
    };
    const answered = (n: number) => client.waitFor((x) => !x.binary && x.control["text"] === `reply ${n}`, "reply");
    return { adapter, client, requests, commands, ready, freezes, freeze, answered, deps: context.deps, voiceLiveUtterance };
  }

  it.each([
    "Chụp lại số 2, chỉ lấy biểu đồ, bỏ sidebar.",
    "Thử lại ảnh dashboard.",
    "Thử lại ảnh dashboard, bỏ thanh bên.",
    "Retry the dashboard screenshot without the sidebar.",
  ])("binds %s to the exact displayed pair", async (text) => {
    const { adapter, client, requests, freeze, answered } = await openReview();
    sayFor(adapter, text);
    client.send(await freeze());
    await answered(1);
    expect(requests).toEqual([{ text, websiteReview: REVIEW }]);
  });

  it("does not bind a dashboard retry after a focus change or a second sentence", async () => {
    const { adapter, client, requests, freeze, freezes, answered } = await openReview();
    const text = "Retry the dashboard screenshot.";
    sayFor(adapter, text);
    const ack = await freeze();
    client.send({ type: "focus", instanceId: "widget_elsewhere" });
    client.send(ack);
    await answered(1);
    sayFor(adapter, text);
    await answered(2);
    expect(freezes()).toHaveLength(1);
    expect(requests).toEqual([{ text, websiteReview: undefined }, { text, websiteReview: undefined }]);
  });

  it.each(["machine", "injected", "ambiguous"])("keeps a %s dashboard retry unbound", async (source) => {
    const { adapter, requests, freezes, answered, voiceLiveUtterance } = await openReview({ websiteReview: REVIEW }, source === "machine");
    const text = source === "ambiguous" ? "Retry the dashboard screenshot and publish it." : "Retry the dashboard screenshot.";
    if (source === "injected") voiceLiveUtterance.sendUserText!(text);
    else sayFor(adapter, text);
    await answered(1);
    expect(freezes()).toHaveLength(0);
    expect(requests).toEqual([{ text, websiteReview: undefined }]);
  });

  it("waits through a pause, confirms the displayed order once and ignores a replay", async () => {
    const { adapter, client, ready, requests, freezes, freeze, answered } = await openReview();
    expect(ready).toMatchObject({ control: { websiteReviewVersion: 1 } });
    adapter.emitTranscript("Chụp lại hình thứ hai", "user");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(freezes()).toHaveLength(0);
    expect(requests).toEqual([]);
    adapter.emitTranscript(", bỏ sidebar.", "user", true);
    const ack = await freeze();
    expect(requests).toEqual([]);
    client.send(ack);
    client.send(ack);
    await answered(1);
    sayFor(adapter, command);
    await answered(2);
    expect(freezes()).toHaveLength(1);
    expect(requests).toEqual([
      { text: "Chụp lại hình thứ hai, bỏ sidebar.", websiteReview: REVIEW },
      { text: command, websiteReview: undefined },
    ]);
  });

  it.each(["unrelated", "ambiguous", "malformed", "other conversation", "machine"])(
    "never offers a target for an ineligible opening (%s)", async (reason) => {
      const review = reason === "other conversation" ? { ...REVIEW, conversationId: "conv_elsewhere" }
        : reason === "malformed" ? { ...REVIEW, shots: [REVIEW.shots[0], REVIEW.shots[0]] } : REVIEW;
      const { adapter, requests, freezes, answered } = await openReview({ websiteReview: review }, reason === "machine");
      sayFor(adapter, reason === "unrelated" ? "Hello" : reason === "ambiguous" ? "Retake screenshots 1 or 2." : command);
      await answered(1);
      sayFor(adapter, command);
      await answered(2);
      expect(freezes()).toHaveLength(0);
      expect(requests.map((request) => request.websiteReview)).toEqual([undefined, undefined]);
    },
  );

  it.each(["wrong id", "changed", "extra fields", "timeout", "changed focus", "mute", "provider loss", "another message", "later speech"])(
    "does not bind a stale confirmation after %s", async (reason) => {
      const { adapter, client, requests, freeze, answered, deps } = await openReview();
      sayFor(adapter, command);
      const ack = await freeze();
      if (reason === "wrong id") client.send({ ...ack, requestId: "earlier-request" });
      if (reason === "changed") client.send({ ...ack, current: false });
      if (reason === "extra fields") client.send({ ...ack, websiteReview: REVIEW });
      if (reason === "changed focus") client.send({ type: "focus", instanceId: "widget_elsewhere" });
      if (reason === "mute") client.send({ type: "mute", muted: true });
      if (reason === "provider loss") adapter.loseConnection();
      if (reason === "another message") recordVoiceTranscript(deps, {
        conversationId: CONVERSATION, userText: "Changed my mind", assistantText: "", at: AT,
      });
      if (reason === "later speech") adapter.emitTranscript("stop", "user");
      if (reason !== "timeout") client.send(ack);
      await answered(1);
      client.send(ack);
      expect(requests).toEqual([{ text: command, websiteReview: undefined }]);
    },
  );

  it("does not start a turn after ending with a review check in flight", async () => {
    const { adapter, client, requests, freeze } = await openReview();
    sayFor(adapter, command);
    const ack = await freeze();
    client.send({ type: "end" });
    client.send(ack);
    await client.closed;
    expect(requests).toEqual([]);
  });

  const both = { websiteReview: REVIEW, websiteEdit: EDIT };
  const swap = "Swap the screenshots.";
  async function openEdit(auth: Control = both, machine = false, locale: "en" | "vi" = "en") {
    const session = await openReview(auth, machine, locale);
    const { client } = session;
    const frames = (type: string) => client.received.filter((x) => !x.binary && x.control["type"] === type);
    const editCheck = async () => {
      const frame = await client.control("freeze-website-edit");
      if (frame.binary) throw new Error("Expected an edit check");
      expect(frame.control).toEqual({ type: "freeze-website-edit", requestId: expect.any(String) });
      return { type: "website-edit-current", requestId: frame.control["requestId"], current: true };
    };
    const reply = async (start = 0) => {
      const frame = await client.waitFor((x) => !x.binary && x.control["role"] === "assistant" && x.control["final"] === true &&
        client.received.indexOf(x) >= start, "spoken edit feedback");
      if (frame.binary) throw new Error("Expected a transcript");
      return frame.control["text"];
    };
    return { ...session, frames, editCheck, reply };
  }

  it.each(["Remove screenshots from the README.", "Swap the screenshots, in the README."])(
    "keeps %s outside the preview", async (text) => {
    const { adapter, requests, answered, frames } = await openEdit();
    sayFor(adapter, text);
    await answered(1);
    expect(requests).toEqual([{ text, websiteReview: undefined }]);
    expect(frames("freeze-website-edit")).toHaveLength(0);
  });

  it.each([
    [swap, { swap: [1, 2] }, "en", "Swapped pictures 1 and 2."],
    ["Swap the first two.", { swap: [1, 2] }, "en", "Swapped pictures 1 and 2."],
    ["Omit the first screenshot.", { omit: 1 }, "en", "Removed picture 1."],
    ["Bỏ ảnh số hai", { omit: 2 }, "vi", "Đã bỏ ảnh 2."],
    ["Hoàn tác chỉnh sửa ảnh chụp màn hình.", "undo", "vi", "Đã hoàn tác"],
  ] as const)("applies the spoken edit “%s” once and reports only the page's receipt", async (text, edit, locale, confirmation) => {
    const { adapter, client, commands, requests, ready, frames, editCheck, reply, answered } =
      await openEdit(edit === "undo" ? { websiteEdit: EDIT } : both, false, locale);
    expect(ready).toMatchObject({ control: { websiteEditVersion: 2 } });
    adapter.emitTranscript(text, "user");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(frames("freeze-website-edit")).toHaveLength(0);
    adapter.emitTranscript("", "user", true);
    const check = await editCheck();
    const receipt = { type: "website-edit-result", requestId: check.requestId, outcome: "applied" };
    client.send(receipt);
    client.send(check);
    const action = await client.control("apply-website-edit");
    expect(action).toEqual({ binary: false, control: {
      type: "apply-website-edit", requestId: check.requestId, revision: EDIT.revision, edit,
    } });
    expect(adapter.spoken).toEqual([]);
    client.send(check);
    client.send(receipt);
    client.send(receipt);
    expect(await reply()).toContain(confirmation);
    expect(adapter.spoken).toHaveLength(1);
    expect(commands).toEqual([]);
    expect(requests).toEqual([]);
    sayFor(adapter, command);
    await answered(1);
    expect(requests).toEqual([{ text: command, websiteReview: undefined }]);
    expect(frames("apply-website-edit")).toHaveLength(1);
  });

  it.each([
    ["Đổi chỗ ảnh 1 và ảnh 3", { swap: [1, 3] }, "missing", "Không có ảnh số 3. Bộ này có 2 ảnh, tui chưa đổi gì."],
    ["bỏ ảnh số 9", { omit: 9 }, "missing", "Không có ảnh số 9. Bộ này có 2 ảnh, tui chưa đổi gì."],
    ["bỏ ảnh 1", { omit: 1 }, "last", "tui không bỏ"],
    ["Hoàn tác chỉnh sửa ảnh", "undo", "nothing", "Không có thay đổi nào để hoàn tác."],
  ] as const)("says why “%s” changed nothing", async (text, edit, outcome, reason) => {
    const { adapter, client, requests, editCheck, reply } = await openEdit(both, false, "vi");
    sayFor(adapter, text);
    const check = await editCheck();
    client.send(check);
    expect(await client.control("apply-website-edit")).toMatchObject({ control: { edit } });
    client.send({ type: "website-edit-result", requestId: check.requestId, outcome });
    expect(await reply()).toContain(reason);
    expect(requests).toEqual([]);
  });

  it.each([
    ["mismatch", { ...both, websiteEdit: { ...EDIT, revision: "other" } }],
    ["extra fields", { ...both, websiteEdit: { ...EDIT, edit: { omit: 1 } } }],
    ["unsupported version", { ...both, websiteEdit: { version: 1, revision: EDIT.revision } }],
    ["other conversation", { ...both, websiteReview: { ...REVIEW, conversationId: "conv_other" } }],
    ["missing conversation", { websiteEdit: EDIT, conversationId: "conv_unknown" }],
    ["missing offer", { websiteReview: REVIEW }],
    ["machine", both],
    ["injected", both],
    ["ambiguous", both],
    ["retake", both],
  ] as const)(
    "keeps an ineligible spoken edit out of the page and the agent (%s)", async (reason, auth) => {
      const { adapter, client, ready, requests, commands, frames, reply, voiceLiveUtterance, freeze, answered } =
        await openEdit(auth, reason === "machine");
      if (!["injected", "ambiguous", "retake"].includes(reason)) {
        expect(ready).not.toHaveProperty("control.websiteEditVersion");
      }
      if (reason === "retake") {
        sayFor(adapter, command);
        client.send(await freeze());
        await answered(1);
      }
      const start = client.received.length;
      if (reason === "injected") voiceLiveUtterance.sendUserText!(swap);
      else sayFor(adapter, reason === "ambiguous" ? "Swap the screenshots and publish them." : swap);
      expect(await reply(start)).toMatch(reason === "ambiguous" ? /number of the picture/i : /preview/i);
      expect(frames("freeze-website-edit")).toHaveLength(0);
      expect(frames("apply-website-edit")).toHaveLength(0);
      expect(requests).toEqual(reason === "retake" ? [{ text: command, websiteReview: REVIEW }] : []);
      expect(commands).toEqual([]);
    },
  );

  it.each(["wrong id", "changed", "extra fields", "mute", "another message", "later speech"])(
    "rejects a stale spoken edit before applying it (%s)", async (reason) => {
      const { adapter, client, deps, editCheck, reply, frames, requests } = await openEdit();
      sayFor(adapter, swap);
      const check = await editCheck();
      if (reason === "wrong id") client.send({ ...check, requestId: "stale" });
      if (reason === "changed") client.send({ ...check, current: false });
      if (reason === "extra fields") client.send({ ...check, edit: "undo" });
      if (reason === "mute") client.send({ type: "mute", muted: true });
      if (reason === "another message") recordVoiceTranscript(deps, {
        conversationId: CONVERSATION, userText: "Changed my mind", assistantText: "", at: AT,
      });
      if (reason === "later speech") adapter.activity({ kind: "start", sample: 1024 });
      client.send(check);
      expect(await reply()).toMatch(/preview/i);
      expect(frames("apply-website-edit")).toHaveLength(0);
      expect(requests).toEqual([]);
    },
  );

  it.each(["refusal", "wrong id", "extra fields", "timeout"])(
    "never retries a spoken edit or claims success after a receipt: %s", async (reason) => {
      const { adapter, client, editCheck, reply, frames, requests } = await openEdit();
      sayFor(adapter, swap);
      const check = await editCheck();
      client.send(check);
      await client.control("apply-website-edit");
      const receipt = { type: "website-edit-result", requestId: check.requestId, outcome: "applied" };
      if (reason === "refusal") client.send({ ...receipt, outcome: "unavailable" });
      if (reason === "wrong id") client.send({ ...receipt, requestId: "stale" });
      if (reason === "extra fields") client.send({ ...receipt, revision: EDIT.revision });
      expect(await reply()).toMatch(reason === "refusal" ? /Nothing changed/i : /couldn’t confirm/i);
      client.send(receipt);
      const start = client.received.length;
      sayFor(adapter, swap);
      expect(await reply(start)).toMatch(/preview/i);
      expect(frames("freeze-website-edit")).toHaveLength(1);
      expect(frames("apply-website-edit")).toHaveLength(1);
      expect(requests).toEqual([]);
    },
  );
});

describe("the saved voice and its preview", () => {
  const auth = { type: "auth", token: TOKEN, voicePreview: { version: 1, voiceName: "Kore" } };

  async function setup(locale: "vi" | "en" = "en") {
    const mic = new FakeAdapter();
    Object.assign(mic.capabilities, new GeminiLiveAdapter().capabilities);
    const readers: Reader[] = [];
    const names: (string | undefined)[] = [];
    context = await startGateway(() => "credential", mic, {
      speechLocale: () => locale,
      createReader: (name) => {
        names.push(name);
        const reader = new Reader();
        readers.push(reader);
        return reader;
      },
      answer: async () => ({ reply: "A reply.", recordedMessages: 0 }),
    });
    const { deps, url, gateway } = context;
    function choose(value: string | null) {
      expect(writeRegisteredPreference(deps, { principalId: "person", key: "voice.voiceName", value }).ok).toBe(true);
    }
    choose("Kore");
    async function open(frame: Control = auth, headers?: Record<string, string>) {
      const client = connect(url, headers);
      await client.opened;
      client.send(frame);
      return client;
    }
    return { choose, open, deps, gateway, readers, names, mic };
  }

  it("opens each new reader with the voice selected at session start, including the provider default", async () => {
    const { open, choose, names, mic, readers } = await setup();
    for (const [index, next] of ["Puck", null, "Kore"].entries()) {
      const client = await open({ type: "auth", token: TOKEN, conversationId: CONVERSATION });
      await client.control("ready");
      choose(next);
      sayFor(mic, "Explain recursion.");
      await expect.poll(() => readers[index]?.spoken).toEqual(["A reply."]);
      client.send({ type: "end" });
      await client.closed;
    }
    expect(names).toEqual(["Kore", "Puck", undefined]);
  });

  it.each(["en", "vi"] as const)("plays one complete %s preview without capture or a transcript", async (locale) => {
    const { open, mic, names, readers, gateway, deps } = await setup(locale);
    const client = await open();
    await expect.poll(() => readers[0]?.spoken[0]).toMatch(locale === "en" ? /I'm Clark/ : /tui là Clark/);
    expect(names).toEqual(["Kore"]);
    expect(mic.connected).toBe(0);
    const reader = readers[0]!;
    reader.emitTranscript("must stay out of chat", "assistant", true);
    reader.startSpeaking(new Uint8Array([1, 2]));
    reader.sendAudioBack(new Uint8Array([3, 4]));
    const other = await open();
    expect(await other.control("denied")).toMatchObject({ control: { code: "VOICE_SESSION_BUSY" } });
    expect(client.received).toEqual([]);
    reader.finishSpeaking();
    await client.closed;
    expect(client.received).toEqual([{ binary: true, bytes: new Uint8Array([1, 2, 3, 4]) }]);
    expect(reader.disconnected).toBe(1);
    expect(gateway.activeSessionCount()).toBe(0);
    expect(messagesSince(deps.db, CONVERSATION, 0)).toEqual([]);
  });

  it("rejects unknown, stale, mixed and machine-surface requests before connecting", async () => {
    const { open, mic, names, choose } = await setup();
    for (const frame of [
      { ...auth, voicePreview: { version: 1, voiceName: "Puck" } },
      { ...auth, voicePreview: { ...auth.voicePreview, text: "other text" } },
      { ...auth, conversationId: CONVERSATION },
      { ...auth, voicePreview: { ...auth.voicePreview, version: 2 } },
    ]) await (await open(frame)).control("denied");
    await (await open(auth, { "x-clarkcant-surface": "mcp" })).control("denied");
    choose("Unknown");
    await (await open({ ...auth, voicePreview: { version: 1, voiceName: "Unknown" } })).control("denied");
    expect(names).toEqual([]);
    expect(mic.connected).toBe(0);
  });

  it.each(["close", "audio", "overflow", "interruption", "no audio"])("discards incomplete previews on %s", async (reason) => {
    const { open, readers, gateway, mic } = await setup();
    const client = await open();
    await expect.poll(() => readers[0]?.spoken.length).toBe(1);
    const reader = readers[0]!;
    if (reason !== "no audio") reader.startSpeaking(new Uint8Array([1, 2]));
    if (reason === "close") client.ws.close();
    if (reason === "audio") client.sendAudio([1, 2]);
    if (reason === "overflow") reader.sendAudioBack(new Uint8Array(VOICE_PREVIEW_MAX_BYTES));
    if (reason === "interruption") reader.interrupt();
    if (reason === "no audio") reader.finishSpeaking();
    await client.closed;
    await expect.poll(() => gateway.activeSessionCount()).toBe(0);
    expect(reader.disconnected).toBe(1);
    expect(client.received.some((frame) => frame.binary)).toBe(false);
    expect(reader.frames).toEqual([]);
    expect(mic.connected).toBe(0);
  });
});

describe("opening a voice session", () => {
  it("keeps the replacement session's slot when the previous Live connection fails late", async () => {
    const prior = new FakeAdapter();
    const current = new FakeAdapter();
    let fail!: (error: Error) => void;
    prior.connect = () => new Promise<void>((_, reject) => {
      fail = reject;
      prior.finishSpeaking();
    });
    let first = true;
    context = await startGateway(() => "credential", prior, {
      createAdapter: () => {
        if (!first) return current;
        first = false;
        return prior;
      },
    });
    const previous = connect(context.url);
    await previous.opened;
    previous.auth(TOKEN, CONVERSATION);
    await previous.control("state");
    previous.send({ type: "end" });
    await previous.control("ended");

    const next = connect(context.url);
    await next.opened;
    next.auth(TOKEN, CONVERSATION);
    await next.control("ready");
    const owner = context.gateway.activeSessionHolder();
    fail(new Error("late failure"));
    prior.emitTranscript("stale", "user", true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(context.gateway.activeSessionHolder()).toBe(owner);

    const other = connect(context.url);
    await other.opened;
    other.auth(TOKEN, CONVERSATION);
    expect(await other.control("denied")).toMatchObject({ control: { code: "VOICE_SESSION_BUSY", heldBy: owner } });
    current.emitTranscript("still here", "user", true);
    expect(await next.control("transcript")).toMatchObject({ control: { text: "still here" } });
    expect(current.disconnected).toBe(0);
  });

  it("sends no late state, transcript or ready while ending during Live setup", async () => {
    const adapter = new FakeAdapter();
    let complete!: () => void;
    adapter.connect = () => new Promise<void>((resolve) => {
      complete = resolve;
      adapter.finishSpeaking();
    });
    adapter.disconnect = async () => {
      adapter.finishSpeaking();
      adapter.emitTranscript("late", "user", true);
      complete();
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("state");
    client.send({ type: "end" });
    await client.closed;
    expect(client.received.map((frame) => !frame.binary && frame.control["type"])).toEqual(["state", "ended"]);
    expect(messagesSince(context.deps.db, CONVERSATION, 0)).toEqual([]);
  });

  it("refuses audio that arrives before authentication, and never connects a provider", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.sendAudio([1, 2, 3]);

    const denial = await client.control("denied");
    expect(denial.binary === false && denial.control["code"]).toBe("UNAUTHENTICATED");
    expect(adapter.connected).toBe(0);
    // The socket is closed rather than left open for a second attempt.
    await expect(client.closed).resolves.toMatchObject({ code: 1008 });
  });

  it("holds a frame sent before signing in to the bound of a request body, and hears the next caller", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    for (const frame of [Buffer.alloc(UNKNOWN_CALLER_BODY_LIMIT + 1, 1), "x".repeat(UNKNOWN_CALLER_BODY_LIMIT + 1)]) {
      const stranger = connect(context.url);
      stranger.ws.on("error", () => undefined);
      await stranger.opened;
      stranger.ws.send(frame);
      // Too big to be read at all: the node never answers it as a sign-in, wrong or right.
      await expect(stranger.closed).resolves.toMatchObject({ code: 1009 });
      expect(stranger.received).toEqual([]);
    }
    expect(adapter.connected).toBe(0);

    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    client.ws.send(Buffer.alloc(4096, 1), { binary: true });
    await vi.waitFor(() => expect(adapter.frames).toHaveLength(1));
    client.send({ type: "end" });
    await client.closed;
  });

  it("closes a socket that never signs in, and leaves one that did open", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter, { authTimeoutMs: 150 });
    const silent = connect(context.url);
    const client = connect(context.url);
    await Promise.all([silent.opened, client.opened]);
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    await expect(silent.closed).resolves.toEqual({ code: 4401, reason: "unauthenticated" });
    await new Promise<void>((resolve) => { setTimeout(resolve, 200); });
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.send({ type: "end" });
    await client.closed;
  });

  it("closes a signed-in browser's microphone when the owner revokes that browser", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const { webAccess, url } = context;
    const { host } = new URL(url);
    const signed = webAccess.signIn({ typed: webAccess.mintCode({}).code, client: "test" });
    if (!signed.ok) throw new Error("could not sign in");
    const cookie = `${sessionCookieName(NODE, false)}=${signed.cookieValue}`;

    const client = connect(url, { cookie, origin: `http://${host}` });
    await client.opened;
    client.auth(signed.proof, CONVERSATION);
    await client.control("ready");
    webAccess.end(signed.session.sessionId, "revoked");
    // What it still sends is not heard, whether or not it has noticed that the socket is closing.
    client.sendAudio([1, 2, 3]);
    await expect(client.closed).resolves.toEqual({ code: 4401, reason: "session ended" });
    await vi.waitFor(() => expect(adapter.disconnected).toBe(1));
    expect(adapter.frames).toEqual([]);
    expect(context.gateway.activeSessionHolder()).toBeUndefined();
  });

  it("refuses a first frame that is not an auth message", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.send({ type: "hello" });

    const denial = await client.control("denied");
    expect(denial.binary === false && denial.control["code"]).toBe("UNAUTHENTICATED");
    expect(adapter.connected).toBe(0);
  });

  it("refuses a wrong token with the same answer as a missing one", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.auth("wrong-token-value", CONVERSATION);

    const denial = await client.control("denied");
    expect(denial.binary === false && denial.control["message"]).toBe(
      "a valid bearer token is required to open a voice session",
    );
    expect(adapter.connected).toBe(0);
  });

  it("refuses with a reason when the node holds no provider credential", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => undefined, adapter);
    const client = connect(context.url);
    await client.opened;

    client.auth(TOKEN, CONVERSATION);

    const denial = await client.control("denied");
    expect(denial.binary === false && denial.control["code"]).toBe("VOICE_NOT_CONFIGURED");
    expect(adapter.connected).toBe(0);
  });

  it("opens a session, reports the audio formats, and says whether the transcript will be stored", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.auth(TOKEN, CONVERSATION);

    const ready = await client.control("ready");
    expect(ready.binary === false && ready.control).toMatchObject({
      inputSampleRateHz: 16000,
      outputSampleRateHz: 24000,
      willRecord: true,
    });
    expect(adapter.connected).toBe(1);
  });

  it("reports plainly when a session has no conversation to record into", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.auth(TOKEN);

    const ready = await client.control("ready");
    expect(ready.binary === false && ready.control["willRecord"]).toBe(false);
  });

  it("refuses a second session and names the tab that holds the first", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const first = connect(context.url);
    await first.opened;
    first.auth(TOKEN, CONVERSATION);
    await first.control("ready");

    const second = connect(context.url);
    await second.opened;
    second.auth(TOKEN, CONVERSATION);

    const denial = await second.control("denied");
    expect(denial.binary === false && denial.control["code"]).toBe("VOICE_SESSION_BUSY");
    expect(typeof (denial.binary === false ? denial.control["heldBy"] : undefined)).toBe("string");
    await expect(second.closed).resolves.toMatchObject({ code: 1013 });
    // The first session is untouched by the refusal.
    expect(context.gateway.activeSessionCount()).toBe(1);
  });
});

describe("a live session", () => {
  it("carries audio in both directions", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    client.sendAudio([7, 8, 9]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(adapter.frames.map((frame) => [...frame])).toEqual([[7, 8, 9]]);

    adapter.emitTranscript("hello from the model");
    const transcript = await client.control("transcript");
    expect(transcript.binary === false && transcript.control).toMatchObject({
      role: "assistant",
      text: "hello from the model",
    });

    /*
     * What used to be asserted here - that this audio reached the socket - is now asserted the other way round, in the
     * test about what the agent asked to be said. The rule narrowed on purpose: a frame with no request behind it is the
     * model talking on its own, and that is what a person heard coming out of the speaker.
     */
    adapter.sendAudioBack(new Uint8Array([4, 5, 6]));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  it("does not play audio the agent never asked to be said", async () => {
    const adapter = new FakeAdapter();
    // An answer is what gives the session something of its own to read aloud; audio arriving with no such request is
    // the model talking on its own, which is the thing this refuses.
    context = await startGateway(() => "credential", adapter, {
      answer: async () => ({ reply: "troi nang", recordedMessages: 1 }),
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    // First the volunteered audio, then something the agent actually asked to be said. The order is the evidence: if
    // the volunteered frame had been played, it would be the first binary frame the socket saw, and the assertion below
    // would find [9, 9, 9] instead of the reply's own audio.
    adapter.sendAudioBack(new Uint8Array([9, 9, 9]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(adapter.spoken).toEqual([]);

    adapter.emitTranscript("what is the weather", "user", false);
    adapter.emitTranscript("", "user", true);
    for (let attempt = 0; attempt < 20 && adapter.spoken.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(adapter.spoken.length).toBeGreaterThan(0);

    adapter.sendAudioBack(new Uint8Array([4, 5, 6]));
    const audio = await client.waitFor((message) => message.binary, "an audio frame");
    expect(audio.binary && [...audio.bytes]).toEqual([4, 5, 6]);
  });

  it("interrupts playback and drops late audio while the next answer keeps running", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    let finishAnswer!: () => void;
    const working = new Promise<void>((resolve) => {
      finishAnswer = resolve;
    });
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text, onText }) => {
        asked.push(text);
        if (text === "second") {
          onText?.("working");
          await working;
        }
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    const heard = (text: string) => client.waitFor(
      (message) => !message.binary && message.control["text"] === text,
      text,
    );
    sayFor(adapter, "first");
    await heard("answer to first");
    adapter.sendAudioBack(new Uint8Array([1, 2]));
    await client.waitFor((message) => message.binary, "the first answer's audio");
    sayFor(adapter, "second");
    await heard("working");

    // No state change is needed for an interruption, even with audio still queued in the page.
    adapter.interrupt();
    adapter.sendAudioBack(new Uint8Array([3, 4]));
    await client.control("playback-interrupted");
    expect(adapter.disconnected).toBe(0);
    finishAnswer();
    await heard("answer to second");
    adapter.sendAudioBack(new Uint8Array([5, 6]));
    await client.waitFor((message) => message.binary && message.bytes[0] === 5, "the new answer's audio");
    const audio = client.received.filter((message) => message.binary);
    expect(audio.map((message) => [...message.bytes])).toEqual([[1, 2], [5, 6]]);
    expect(asked).toEqual(["first", "second"]);
    expect(adapter.spoken).toEqual(["answer to first", "answer to second"]);
  });

  it.each([1, 2, 3])("only accepts a drain report through the latest output frame (reported %i)", async (through) => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text }) => ({ reply: `answer to ${text}`, recordedMessages: 1 }),
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    expect(await client.control("ready")).toMatchObject({ control: { playbackVersion: 1 } });
    sayFor(adapter, "begin");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to begin", "the first answer");
    adapter.sendAudioBack(new Uint8Array([1, 2]));
    adapter.sendAudioBack(new Uint8Array([3, 4]));
    adapter.finishSpeaking();
    await client.waitFor((m) => m.binary && m.bytes[0] === 3, "the second chunk");
    client.send({ type: "playback-drained", version: 1, through });
    // The pong orders this client report before the next provider event.
    await new Promise<void>((resolve) => {
      client.ws.once("pong", () => resolve());
      client.ws.ping();
    });
    sayFor(adapter, "stop");
    await client.waitFor((m) => !m.binary && m.control["text"] === "stop" && m.control["final"] === true, "the stop");
    expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(through === 2 ? 0 : 1);
  });

  it.each([true, false])("uses playback at speech onset across drain and a late final (receipts %s)", async (supportsDrain) => {
    const adapter = new FakeAdapter();
    const requests: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text }) => {
        requests.push(text);
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.send({ type: "auth", token: TOKEN, conversationId: CONVERSATION, ...(supportsDrain ? { playbackVersion: 1 } : {}) });
    await client.control("ready");
    sayFor(adapter, "begin");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to begin", "first answer");
    adapter.sendAudioBack(new Uint8Array(4800));
    adapter.emitTranscript("stop", "user", false);
    adapter.finishSpeaking();
    await client.waitFor((m) => m.binary, "the audio");
    if (supportsDrain) {
      client.send({ type: "playback-drained", version: 1, through: 1 });
      await new Promise<void>((resolve) => {
        client.ws.once("pong", () => resolve());
        client.ws.ping();
      });
    } else {
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
    adapter.emitTranscript("", "user", true);
    sayFor(adapter, "dừng lại");
    sayFor(adapter, "next");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to next", "next answer");
    expect(requests).toEqual(["begin", "dừng lại", "next"]);
    const finalStops = client.received.filter((m) => !m.binary && m.control["text"] === "stop" && m.control["final"] === true);
    expect(finalStops).toHaveLength(1);
    expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(0);
  });

  it("preserves a stop begun in silence when a different reply starts before the final", async () => {
    const adapter = new FakeAdapter();
    const requests: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text, onText }) => {
        requests.push(text);
        if (text === "begin") {
          onText?.("working");
          await pending;
        }
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    sayFor(adapter, "begin");
    await client.waitFor((m) => !m.binary && m.control["text"] === "working", "a pending reply");
    adapter.emitTranscript("dừng lại", "user", false);
    release();
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to begin", "the late reply");
    adapter.emitTranscript("", "user", true);
    sayFor(adapter, "next");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to next", "the follow-up");
    expect(requests).toEqual(["begin", "dừng lại", "next"]);
    expect(client.received.some((m) => !m.binary && m.control["type"] === "playback-interrupted")).toBe(false);
  });

  it("keeps a paused stop prefix with its task name until the final transcript", async () => {
    const adapter = new FakeAdapter();
    const requests: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text }) => {
        requests.push(text);
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    sayFor(adapter, "begin");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to begin", "the first answer");
    adapter.emitTranscript("stop", "user", false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(client.received.some((m) => !m.binary && m.control["type"] === "playback-interrupted")).toBe(false);
    adapter.emitTranscript(" Alpha", "user", true);
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to stop Alpha", "the named request");
    expect(requests).toEqual(["begin", "stop Alpha"]);
  });

  it("stops accepting sessions once it has ended one", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    client.send({ type: "end" });
    const ended = await client.control("ended");
    expect(ended.binary === false).toBe(true);
    expect(context.gateway.activeSessionCount()).toBe(0);

    const next = connect(context.url);
    await next.opened;
    next.auth(TOKEN, CONVERSATION);
    await expect(next.control("ready")).resolves.toBeDefined();
  });
});

describe("recording the transcript", () => {
  it("writes both sides to the timeline once, and not a second time on close", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    // The user's side comes from the adapter's transcript events, as it does in production.
    adapter.emitTranscript("what is the weather", "user", false);
    // ...and the model's. The adapter distinguishes the roles; the socket only forwards them.
    await new Promise((resolve) => setTimeout(resolve, 20));

    client.send({ type: "end" });
    const ended = await client.control("ended");
    expect(ended.binary === false && ended.control["recordedMessages"]).toBeGreaterThan(0);

    const afterEnd = messagesSince(context.deps.db, CONVERSATION as never, 0);
    // Closing the socket afterwards must not append a second copy.
    client.ws.close();
    await client.closed;
    const afterClose = messagesSince(context.deps.db, CONVERSATION as never, 0);
    expect(afterClose.length).toBe(afterEnd.length);
  });

  it("does not run a model turn when recording a finished session", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    adapter.emitTranscript("an answer nobody needs to regenerate");
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.send({ type: "end" });
    await client.control("ended");

    const messages = messagesSince(context.deps.db, CONVERSATION as never, 0);
    // Exactly one stored message: the spoken answer. A second one would mean voice had become a
    // conversational path and asked the model again.
    expect(messages.length).toBe(1);
    expect(messages[0]?.role).toBe("assistant");
  });

  it("records nothing for a session that was never authenticated", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;

    client.sendAudio([1]);
    await client.control("denied");
    await client.closed;

    expect(messagesSince(context.deps.db, CONVERSATION as never, 0).length).toBe(0);
  });
});

describe("the conversation a session targets", () => {
  it("reports the transcript it stored, so the caller is not left guessing", async () => {
    const adapter = new FakeAdapter();
    context = await startGateway(() => "credential", adapter);
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    adapter.emitTranscript("the only thing said");
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.send({ type: "end" });

    const ended = await client.control("ended");
    const stored = messagesSince(context.deps.db, CONVERSATION as never, 0);
    expect(ended.binary === false && ended.control["recordedMessages"]).toBe(stored.length);
    expect(JSON.stringify(stored[0]?.blocks)).toContain("the only thing said");
  });
});

/**
 * A sentence becoming a message.
 *
 * Voice is an input channel to the agent rather than a second assistant: what is said becomes a
 * message in the conversation, the agent answers it with whatever tools it needs, and the words that
 * come back are read aloud by the session. These tests are about that path and about the two ways it
 * could quietly go wrong - answering twice, or going silent after one failure.
 */
describe("a spoken sentence the agent answers", () => {
  const REPLY = "Đã chuyển xong ba tệp.";

  function clientFor(): ReturnType<typeof connect> {
    return context === undefined ? (undefined as never) : connect(context.url);
  }

  async function opened(options: Partial<VoiceGatewayOptions>, adapter: FakeAdapter) {
    context = await startGateway(() => "credential", adapter, options);
    const client = clientFor();
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    return client;
  }

  /** A finished utterance, the way the adapter reports one: text, then an empty closing fragment. */
  const say = (adapter: FakeAdapter, text: string): void => {
    adapter.emitTranscript(text, "user", false);
    adapter.emitTranscript("", "user", true);
  };

  describe("a foreground reply during progress", () => {
    it("speaks on a pause before Live settles without submitting provisional words or acknowledging twice", async () => {
      const mic = new FakeAdapter();
      const receipt = new Reader();
      const result = new Reader();
      const requests: string[] = [];
      let reads = 0;
      const client = await opened({
        acknowledgeRequests: true, speechLocale: () => "vi", prepareReply: true,
        createReader: () => reads++ === 0 ? receipt : result,
        answer: async ({ text }) => {
          requests.push(text);
          return { reply: REPLY, recordedMessages: 1 };
        },
      }, mic);
      try {
        mic.activity({ kind: "start", sample: 0 });
        mic.emitTranscript("Tóm tắt buổi họp", "user", false);
        expect(receipt.spoken).toEqual([]);
        mic.activity({ kind: "end", sample: 24000 });
        await expect.poll(() => receipt.spoken).toEqual(["Được, chờ tui chút!"]);
        receipt.startSpeaking(new Uint8Array([1, 2]));
        await client.waitFor((m) => m.binary, "audio receipt while the provider still holds the final");
        expect(client.received.flatMap((m) => !m.binary && m.control["acknowledgement"] === true
          ? [m.control["type"]] : [])).toEqual(["transcript", "state"]);
        receipt.finishSpeaking();
        mic.activity({ kind: "end", sample: 24500 });
        expect(requests).toEqual([]);
        mic.emitTranscript(" hôm qua.", "user", true);
        await expect.poll(() => result.spoken).toEqual([REPLY]);
        expect(requests).toEqual(["Tóm tắt buổi họp hôm qua."]);
        expect(reads).toBe(2);
      } finally {
        client.ws.close();
        await client.closed;
      }
    });

    it.each(["Stop", "Dừng lại", "Để mình nghĩ", "Clark ơi", "Đang làm tới đâu rồi?"])(
      "never adds a receipt on an unfinished local cue or control (%s)", async (words) => {
        const mic = new FakeAdapter();
        const receipt = new Reader();
        const client = await opened({
          acknowledgeRequests: true, createReader: () => receipt,
          answer: async () => { throw new Error("No model dispatch before final"); },
        }, mic);
        try {
          mic.activity({ kind: "start", sample: 0 });
          mic.emitTranscript(words, "user", false);
          mic.activity({ kind: "end", sample: 16000 });
          await client.waitFor((m) => !m.binary && m.control["text"] === words, "provisional words");
          expect(receipt.spoken).toEqual([]);
        } finally {
          client.ws.close();
          await client.closed;
        }
      },
    );

    it.each(["complete", "reader failure", "echo"] as const)("preserves a fast answer during receipt playback (%s)", async (path) => {
      const mic = new FakeAdapter();
      const receipt = new Reader();
      const result = new Reader();
      let reads = 0;
      const requests: string[] = [];
      const client = await opened({
        acknowledgeRequests: true, speechLocale: () => "en",
        createReader: () => reads++ === 0 ? receipt : result,
        answer: async ({ text }) => {
          requests.push(text);
          return { reply: REPLY, recordedMessages: 1 };
        },
      }, mic);
      try {
        say(mic, "Summarize the document.");
        await client.waitFor((m) => !m.binary && m.control["text"] === REPLY, "quick answer");
        expect(receipt.spoken).toEqual(["Sure, one moment."]);
        expect(result.spoken).toEqual([]);
        if (path === "reader failure") receipt.loseConnection();
        else {
          receipt.startSpeaking(new Uint8Array([1, 2]));
          await client.waitFor((m) => m.binary, "first receipt frame");
          if (path === "echo") {
            mic.activity({ kind: "start", sample: 500 });
            say(mic, "Sure, one moment.");
          }
          receipt.finishSpeaking();
        }
        await expect.poll(() => result.spoken).toEqual([REPLY]);
        result.startSpeaking(new Uint8Array([3, 4]));
        result.finishSpeaking();
        await client.waitFor((m) => m.binary && m.bytes[0] === 3, "final answer frame");
        const captions = client.received.flatMap((m) => !m.binary && m.control["type"] === "transcript" &&
          m.control["role"] === "assistant" && m.control["final"] === true ? [m.control["acknowledgement"]] : []);
        const readings = client.received.flatMap((m) => !m.binary && m.control["type"] === "state" &&
          m.control["state"] === "speaking" ? [m.control["acknowledgement"]] : []);
        expect(captions).toEqual([true, undefined]);
        expect(readings).toEqual(path === "reader failure" ? [undefined] : [true, undefined]);
        expect(reads).toBe(2);
        expect(requests).toEqual(["Summarize the document."]);
      } finally {
        client.ws.close();
        await client.closed;
      }
    });

    it("acknowledges the next question immediately, once, while the first answer is still pending", async () => {
      const mic = new FakeAdapter();
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const requests: string[] = [];
      const client = await opened({
        acknowledgeRequests: true, speechLocale: () => "vi",
        answer: async ({ text }) => {
          requests.push(text);
          await held;
          return { reply: text + "!", recordedMessages: 1 };
        },
      }, mic);
      try {
        say(mic, "Câu đầu");
        await expect.poll(() => requests).toEqual(["Câu đầu"]);
        mic.activity({ kind: "start", sample: 16000 });
        say(mic, "Câu tiếp");
        const receipts = ["Được, chờ tui chút!", "Rõ, để tui xem nhé."];
        await expect.poll(() => mic.spoken).toEqual(receipts);
        expect(requests).toEqual(["Câu đầu"]);
        release();
        await expect.poll(() => mic.spoken.at(-1)).toBe("Câu tiếp!");
        expect(requests).toEqual(["Câu đầu", "Câu tiếp"]);
        expect(mic.spoken).toEqual([...receipts, "Câu tiếp!"]);
      } finally {
        release();
        client.ws.close();
        await client.closed;
      }
    });

    it.each(["final", "mute", "cold"] as const)("only prepares an empty reply connection after provisional words (%s)", async (mode) => {
      const mic = new FakeAdapter();
      const candidate = new Reader();
      let reads = 0;
      const client = await opened({
        ...(mode === "cold" ? {} : { prepareReply: true }),
        createReader: () => { reads++; return candidate; },
        answer: async () => ({ reply: REPLY, recordedMessages: 1 }),
      }, mic);
      try {
        mic.activity({ kind: "start", sample: 0 });
        expect(reads).toBe(0);
        mic.emitTranscript("Explain", "user", false);
        mic.emitTranscript(" recursion", "user", false);
        expect(reads).toBe(mode === "cold" ? 0 : 1);
        expect(candidate.spoken).toEqual([]);
        if (mode === "mute") {
          client.send({ type: "mute", muted: true });
          await expect.poll(() => candidate.disconnected).toBe(1);
          expect(candidate.spoken).toEqual([]);
          return;
        }
        mic.emitTranscript("", "user", true);
        await expect.poll(() => candidate.spoken).toEqual([REPLY]);
        expect(reads).toBe(1);
        expect(candidate.connected).toBe(1);
      } finally {
        client.ws.close();
        await client.closed;
      }
    });

    async function queueReply(path: "shared" | "isolated", { delayMs = 0, attention = false, interim = "" } = {}) {
      const mic = new FakeAdapter();
      const progress = path === "isolated" ? new Reader() : mic;
      const result = path === "isolated" ? new Reader() : mic;
      let reads = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const requests: string[] = [];
      const client = await opened({
        ...(path === "isolated" && { createReader: () => reads++ === 0 ? progress : result }),
        speechLocale: () => attention ? "en" : "vi",
        answer: async ({ text }) => {
          requests.push(text);
          await held;
          return { reply: "Finished.", recordedMessages: 1 };
        },
      }, mic);
      try {
        say(mic, "Explain recursion.");
        await expect.poll(() => requests).toEqual(["Explain recursion."]);
        say(mic, attention ? "Hey Clark" : "Any progress?");
        await expect.poll(() => progress.spoken).toEqual([attention ? "I'm here." : "Tui vẫn đang xử lý yêu cầu của bạn."]);
        progress.startSpeaking(new Uint8Array([1, 2]));
        await client.waitFor((m) => m.binary, "first progress frame");
        if (delayMs) vi.advanceTimersByTime(delayMs);
        if (interim) {
          mic.activity({ kind: "start", sample: 16_000 });
          mic.emitTranscript(interim, "user");
        }
        release();
        await client.waitFor((m) => !m.binary && m.control["text"] === "Finished.", "foreground reply");
        expect(result.spoken).not.toContain("Finished.");
        return { mic, progress, result, requests, client, readCount: () => reads };
      } finally {
        release();
      }
    }

    describe.each(["shared", "isolated"] as const)("%s playback", (path) => {
      const timings = ["activity", "words", "late answer"];
      if (path === "shared") timings.push("provider interruption");
      it.each(timings)("keeps the original answer through an audible acknowledgement echo (%s)", async (timing) => {
        const duringEcho = timing === "late answer";
        const { mic, progress, result, requests, client } = await queueReply(path, { attention: true, interim: duringEcho ? "I’m" : "" });
        if (timing === "provider interruption") {
          mic.interrupt();
          progress.finishSpeaking();
        }
        if (!duringEcho) {
          if (timing !== "words") mic.activity({ kind: "start", sample: 16_000 });
          mic.emitTranscript("I’m", "user");
        }
        progress.sendAudioBack(new Uint8Array([3, 4]));
        if (timing === "activity" || duringEcho) progress.finishSpeaking();
        expect(result.spoken).not.toContain("Finished.");
        mic.emitTranscript(" here.", "user", true);
        await client.waitFor((m) => !m.binary && m.control["text"] === "I’m here." && m.control["final"] === true, "echo");
        if (timing === "words") progress.finishSpeaking();
        expect(result.spoken.filter((text) => text === "Finished.")).toHaveLength(1);
        expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(1);
        result.startSpeaking(new Uint8Array([5, 6]));
        result.finishSpeaking();
        client.send({ type: "end" });
        await client.control("ended");
        expect(client.received.filter((m) => m.binary).map((m) => [...m.bytes])).toEqual([[1, 2], [5, 6]]);
        expect(requests).toEqual(["Explain recursion."]);
      });

      it.each(["Stop", "Stop before reply", "Let me think.", "mute", "new speech", "expired"])("drops the held answer on %s", async (event) => {
        if (event === "expired") vi.useFakeTimers({ toFake: ["performance"] });
        try {
          const interim = event === "Stop before reply" ? "Stop" : "";
          const { mic, progress, result, requests, client } = await queueReply(path, { attention: true, interim });
          if (!interim) mic.activity({ kind: "start", sample: 16_000 });
          await client.control("playback-interrupted");
          const words = interim || (event === "Stop" || event === "Let me think." ? event : "I'm here.");
          if (!interim) mic.emitTranscript(words, "user");
          if (event === "mute") {
            for (const muted of [true, false]) {
              client.send({ type: "mute", muted });
              await expect.poll(() => mic.muted).toBe(muted);
            }
          }
          if (event === "new speech") mic.activity({ kind: "start", sample: 32_000 });
          if (event === "expired") vi.advanceTimersByTime(30_001);
          mic.emitTranscript("", "user", true);
          await client.waitFor((m) => !m.binary && m.control["text"] === words && m.control["role"] === "user" && m.control["final"] === true, "final");
          progress.finishSpeaking();
          client.send({ type: "end" });
          await client.control("ended");
          expect(result.spoken).not.toContain("Finished.");
          expect(requests).toEqual(["Explain recursion."]);
        } finally {
          if (vi.isFakeTimers()) vi.useRealTimers();
        }
      });

      it.each(["complete", "barge-in", "stop", "mute"])("respects the active audio boundary on %s", async (event) => {
        const { mic, progress, result, requests, client } = await queueReply(path);
        if (event === "barge-in") mic.activity({ kind: "start", sample: 16_000 });
        if (event === "stop") say(mic, "Stop");
        const interrupted = event === "barge-in" || event === "stop";
        if (interrupted) await client.control("playback-interrupted");
        if (event === "mute") {
          client.send({ type: "mute", muted: true });
          await expect.poll(() => mic.muted).toBe(true);
        }
        progress.sendAudioBack(new Uint8Array([3, 4]));
        progress.finishSpeaking();
        if (event === "complete") {
          await expect.poll(() => result.spoken.at(-1)).toBe("Finished.");
          result.startSpeaking(new Uint8Array([5, 6]));
          result.finishSpeaking();
        }
        client.send({ type: "end" });
        await client.control("ended");
        const frames = client.received.filter((m) => m.binary).map((m) => [...m.bytes]);
        const expected = interrupted ? [[1, 2]] : [[1, 2], [3, 4]];
        if (event === "complete") expected.push([5, 6]);
        expect(frames).toEqual(expected);
        expect(result.spoken.filter((text) => text === "Finished.")).toHaveLength(event === "complete" ? 1 : 0);
        expect(requests).toEqual(["Explain recursion."]);
        if (path === "isolated") expect(mic.spoken).toEqual([]);
      });
    });

    const failures = ["disconnect", "timeout", "both readers fail", "interruption", "expired", "input lost", "mute", "barge-in", "stop"];
    it.each(failures)("only reads a current answer once after status reader failure (%s)", async (event) => {
      const timeout = event === "timeout";
      if (timeout) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      if (event === "expired") vi.useFakeTimers({ toFake: ["performance"] });
      try {
        const { mic, progress, result, requests, client, readCount } = await queueReply("isolated", { delayMs: timeout ? 1_000 : 0 });
        if (event === "input lost") mic.loseConnection();
        if (event === "barge-in") mic.activity({ kind: "start", sample: 16_000 });
        if (event === "stop") say(mic, "Stop");
        if (event === "barge-in" || event === "stop") await client.control("playback-interrupted");
        if (event === "mute") {
          client.send({ type: "mute", muted: true });
          await expect.poll(() => mic.muted).toBe(true);
        }
        if (event === "expired") vi.advanceTimersByTime(30_001);
        if (event === "interruption") progress.interrupt();
        if (timeout) vi.advanceTimersByTime(29_000);
        else progress.loseConnection();
        progress.sendAudioBack(new Uint8Array([3, 4]));
        progress.finishSpeaking();
        const eligible = timeout || event === "disconnect" || event === "both readers fail";
        expect(readCount()).toBe(eligible ? 2 : 1);
        if (eligible) {
          await expect(client.control("error")).resolves.toMatchObject({ control: { code: "VOICE_ANSWER_FAILED" } });
          expect(result.spoken).toEqual(["Finished."]);
          if (event === "both readers fail") result.loseConnection();
          else {
            result.startSpeaking(new Uint8Array([5, 6]));
            result.finishSpeaking();
          }
        }
        client.send({ type: "end" });
        await client.control("ended");
        const frames = client.received.filter((m) => m.binary).map((m) => [...m.bytes]);
        expect(frames).toEqual(timeout || event === "disconnect" ? [[1, 2], [5, 6]] : [[1, 2]]);
        expect(readCount()).toBe(eligible ? 2 : 1);
        expect(requests).toEqual(["Explain recursion."]);
        expect(mic.spoken).toEqual([]);
      } finally {
        if (vi.isFakeTimers()) vi.useRealTimers();
      }
    });
  });

  async function answerDuringProviderSpeech() {
    const adapter = new FakeAdapter();
    const requests: string[] = [];
    const client = await opened({
      answer: async ({ text }) => {
        requests.push(text);
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    }, adapter);
    say(adapter, "first");
    adapter.startSpeaking(new Uint8Array([1, 2]));
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to first", "the fast answer");
    return { adapter, client, requests };
  }

  it("waits out unrequested speech before sending a fast answer and plays only its turn", async () => {
    const { adapter, client } = await answerDuringProviderSpeech();
    // Sending text during this turn interrupts it, before the requested audio starts.
    adapter.sendAudioBack(new Uint8Array([3, 4]));
    expect(adapter.spoken).toEqual([]);
    adapter.finishSpeaking();
    expect(adapter.spoken).toEqual(["answer to first"]);
    adapter.startSpeaking(new Uint8Array([5, 6]));
    adapter.sendAudioBack(new Uint8Array([7, 8]));
    adapter.finishSpeaking();
    adapter.startSpeaking(new Uint8Array([9, 10]));
    client.send({ type: "end" });
    await client.control("ended");
    expect(client.received.filter((m) => m.binary).map((m) => [...m.bytes])).toEqual([[5, 6], [7, 8]]);
    expect(adapter.spoken).toEqual(["answer to first"]);
  });

  it.each(["interruption", "stop", "speech", "activity", "failure", "end"])(
    "discards a deferred answer on %s even if listening arrives late", async (reason) => {
      const { adapter, client, requests } = await answerDuringProviderSpeech();
      if (reason === "interruption") adapter.interrupt();
      if (reason === "stop") say(adapter, "stop");
      if (reason === "speech") adapter.emitTranscript("another", "user");
      if (reason === "activity") adapter.activity({ kind: "start", sample: 16_000 });
      if (reason === "failure") adapter.loseConnection();
      if (reason === "end") {
        client.send({ type: "end" });
        await client.control("ended");
      }
      adapter.finishSpeaking();
      adapter.startSpeaking(new Uint8Array([3, 4]));
      if (reason !== "end") {
        client.send({ type: "end" });
        await client.control("ended");
      }
      expect(requests).toEqual(["first"]);
      expect(adapter.spoken).toEqual([]);
      expect(client.received.filter((m) => m.binary)).toEqual([]);
    },
  );

  it("reads only the latest answer when two settle during unrequested speech", async () => {
    const { adapter, client, requests } = await answerDuringProviderSpeech();
    say(adapter, "second");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to second", "the new answer");
    adapter.finishSpeaking();
    expect(requests).toEqual(["first", "second"]);
    expect(adapter.spoken).toEqual(["answer to second"]);
  });

  it("leaves an expired reply in the transcript and keeps the next turn usable", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const { adapter, client } = await answerDuringProviderSpeech();
      vi.advanceTimersByTime(30_001);
      adapter.finishSpeaking();
      expect(adapter.spoken).toEqual([]);
      say(adapter, "second");
      await client.waitFor((m) => !m.binary && m.control["text"] === "answer to second", "the next reply");
      expect(adapter.spoken).toEqual(["answer to second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { onset: "words", quiet: false },
    { onset: "words", quiet: true },
    { onset: "activity", quiet: false },
    { onset: "activity", quiet: true },
  ])("keeps a late answer silent after fresh $onset (already listening $quiet)", async ({ onset, quiet }) => {
    const adapter = new FakeAdapter();
    const client = await opened({
      answer: async ({ text }) => {
        if (text === "first") {
          if (onset === "activity") adapter.activity({ kind: "start", sample: 16_000 });
          else adapter.emitTranscript("se", "user");
          if (quiet) adapter.finishSpeaking();
        }
        return { reply: `answer to ${text}`, recordedMessages: 1 };
      },
    }, adapter);
    say(adapter, "first");
    adapter.startSpeaking(new Uint8Array([1, 2]));
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to first", "the late answer");
    if (!quiet) adapter.finishSpeaking();
    expect(adapter.spoken).toEqual([]);
    if (onset === "activity") adapter.emitTranscript("se", "user");
    adapter.emitTranscript("cond", "user", true);
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to second", "the new answer");
    expect(adapter.spoken).toEqual(["answer to second"]);
  });

  it("discards unstarted audio when a new question arrives without activity events", async () => {
    const { adapter, client, requests } = await answerDuringProviderSpeech();
    adapter.finishSpeaking();
    adapter.emitTranscript("ne", "user");
    adapter.startSpeaking(new Uint8Array([3, 4]));
    adapter.finishSpeaking();
    adapter.emitTranscript("xt", "user", true);
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to next", "the new answer");
    expect(client.received.filter((m) => m.binary)).toEqual([]);
    expect(requests).toEqual(["first", "next"]);
    expect(adapter.spoken).toEqual(["answer to first", "answer to next"]);
  });

  it("revokes a submitted reply when fresh activity precedes its first audio", async () => {
    const { adapter, client, requests } = await answerDuringProviderSpeech();
    adapter.finishSpeaking();
    expect(adapter.spoken).toEqual(["answer to first"]);
    adapter.activity({ kind: "start", sample: 16_000 });
    adapter.startSpeaking(new Uint8Array([3, 4]));
    adapter.finishSpeaking();
    say(adapter, "stop");
    say(adapter, "next");
    await client.waitFor((m) => !m.binary && m.control["text"] === "answer to next", "the new answer");
    expect(client.received.filter((m) => m.binary)).toEqual([]);
    expect(requests).toEqual(["first", "next"]);
    expect(adapter.spoken).toEqual(["answer to first", "answer to next"]);
  });

  it("sends the utterance to the agent and reads its answer back", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    const client = await opened(
      {
        answer: async ({ text }) => {
          asked.push(text);
          return { reply: REPLY, recordedMessages: 2 };
        },
      },
      adapter,
    );

    say(adapter, "chuyển ba tệp giúp tôi");

    const transcript = await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["role"] === "assistant" &&
        message.control["text"] === REPLY,
      "the agent's answer",
    );
    expect(transcript.binary === false && transcript.control["final"]).toBe(true);
    // The agent was asked once, with what was said and nothing else.
    expect(asked).toEqual(["chuyển ba tệp giúp tôi"]);
    // And the words are the agent's: the session is only the voice that reads them.
    expect(adapter.spoken).toEqual([REPLY]);
  });

  it("keeps a quiet transcript provisional until the provider ends the sentence", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      answer: async ({ text }) => {
        asked.push(text);
        return { reply: REPLY, recordedMessages: 1 };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");

    adapter.emitTranscript("chuyển ba tệp giúp tôi", "user", false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(asked).toEqual([]);
    adapter.emitTranscript("", "user", true);
    adapter.emitTranscript("chuyển ba tệp giúp tôi", "user", true, { utteranceId: "session:u0" });

    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
      "the agent's answer",
    );
    expect(asked).toEqual(["chuyển ba tệp giúp tôi"]);
  });

  it("sends one message per utterance, however many fragments it arrived in", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    const client = await opened(
      {
        answer: async ({ text }) => {
          asked.push(text);
          return { reply: REPLY, recordedMessages: 1 };
        },
      },
      adapter,
    );

    // A provider transcribes as the person speaks, so an utterance arrives in pieces and is closed
    // by an empty final fragment rather than by the text being repeated.
    adapter.emitTranscript("chuyển ", "user", false);
    adapter.emitTranscript("ba tệp ", "user", false);
    adapter.emitTranscript("giúp tôi", "user", false);
    adapter.emitTranscript("", "user", true);

    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
      "the agent's answer",
    );
    expect(asked).toEqual(["chuyển ba tệp giúp tôi"]);
  });

  it("does not repeat the live model's own words once the agent is answering", async () => {
    const adapter = new FakeAdapter();
    const client = await opened({ answer: async () => ({ reply: REPLY, recordedMessages: 1 }) }, adapter);

    say(adapter, "câu hỏi");
    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
      "the agent's answer",
    );
    // The session reads the reply back, so its own transcription of that reading is the same words a
    // second time. Two answers in the transcript is the failure this avoids.
    adapter.emitTranscript("Đã chuyển xong ba tệp.");
    await new Promise((resolve) => setTimeout(resolve, 20));

    const answers = client.received.filter(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
    );
    expect(answers.length).toBe(1);
  });

  it("shows the answer while it is being written, not only once the turn is done", async () => {
    const adapter = new FakeAdapter();
    const client = await opened(
      {
        answer: async ({ onText }) => {
          onText?.("Đang");
          onText?.("Đang chuyển");
          return { reply: REPLY, recordedMessages: 1 };
        },
      },
      adapter,
    );

    say(adapter, "câu hỏi");
    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["text"] === "Đang chuyển",
      "a partial answer",
    );

    // The text so far, not a fragment: the surface replaces what it shows rather than pasting pieces.
    const partials = client.received
      .filter(
        (message) =>
          !message.binary &&
          message.control["type"] === "transcript" &&
          message.control["role"] === "assistant" &&
          message.control["final"] === false,
      )
      .map((message) => (!message.binary ? message.control["text"] : undefined));
    expect(partials).toEqual(["Đang", "Đang chuyển"]);

    // And the durable answer still arrives, once, marked final.
    const final = await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["role"] === "assistant" &&
        message.control["final"] === true,
      "the final answer",
    );
    expect(final.binary === false && final.control["text"]).toBe(REPLY);
  });

  it("does not store the session's own reading of the answer as a second message", async () => {
    const adapter = new FakeAdapter();
    const client = await opened({ answer: async () => ({ reply: REPLY, recordedMessages: 2 }) }, adapter);

    say(adapter, "câu hỏi");
    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["role"] === "assistant" &&
        message.control["final"] === true,
      "the answer",
    );

    // The session reads the answer back, and its own transcription of that reading arrives here. Keeping
    // it would store the same answer twice - the duplicate that appeared when the fallback was added.
    adapter.emitTranscript(REPLY);
    client.send({ type: "end" });

    const ended = await client.control("ended");
    expect(ended.binary === false && ended.control["recordedMessages"]).toBe(2);
    const gateway = context;
    if (gateway === undefined) throw new Error("the gateway was not started");
    expect(messagesSince(gateway.deps.db, CONVERSATION as never, 0).length).toBe(0);
  });

  it("reports what the agent wrote, not nothing, when the session ends", async () => {
    const adapter = new FakeAdapter();
    const client = await opened({ answer: async () => ({ reply: REPLY, recordedMessages: 3 }) }, adapter);

    say(adapter, "câu hỏi");
    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
      "the agent's answer",
    );

    client.send({ type: "end" });
    const ended = await client.control("ended");
    // The messages were written while the sentence was being answered, so the closing report counts
    // them rather than recording the transcript a second time.
    expect(ended.binary === false && ended.control["recordedMessages"]).toBe(3);
  });

  it("stays open when the agent fails, so the next sentence gets its own attempt", async () => {
    const adapter = new FakeAdapter();
    let attempt = 0;
    const client = await opened(
      {
        answer: async () => {
          attempt += 1;
          if (attempt === 1) throw new Error("the model was unreachable");
          return { reply: REPLY, recordedMessages: 1 };
        },
      },
      adapter,
    );

    say(adapter, "câu hỏi đầu");
    const failure = await client.control("error");
    expect(failure.binary === false && failure.control["code"]).toBe("VOICE_ANSWER_FAILED");

    say(adapter, "câu hỏi thứ hai");
    await client.waitFor(
      (message) => !message.binary && message.control["type"] === "transcript" && message.control["role"] === "assistant",
      "the second answer",
    );
    expect(adapter.spoken).toEqual([REPLY]);
  });

  it.each([["vi", "Có lỗi trên máy chạy Clark"], ["en", "Something went wrong on the computer Clark runs on"]] as const)(
    "says in the person's language (%s) that a sentence failed, and keeps the error's own words off the screen", async (language, said) => {
      const adapter = new FakeAdapter();
      const client = await opened({
        speechLocale: () => language,
        answer: async () => { throw new Error("SQLITE_IOERR: /home/somebody/private/node.sqlite"); },
      }, adapter);
      say(adapter, "câu hỏi đầu");
      const failure = await client.control("error");
      const message = failure.binary === false ? String(failure.control["message"]) : "";
      expect(message).toContain(said);
      expect(message).not.toMatch(/SQLITE|\/home/u);
    });

  it.each(["Do not run commands.", "Không chạy lệnh."])(
    "limits active and queued answers as soon as the user finishes saying %s", async (restriction) => {
      const adapter = new FakeAdapter();
      type AnswerInput = Parameters<NonNullable<VoiceGatewayOptions["answer"]>>[0];
      const requests: { text: string; limit: AnswerInput["commandLimit"] }[] = [];
      const forbiddenAtStart: (boolean | undefined)[] = [];
      let release!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      const client = await opened({
        answer: async ({ text, commandLimit, onText }) => {
          requests.push({ text, limit: commandLimit });
          forbiddenAtStart.push(commandLimit?.forbidden);
          if (requests.length === 1) {
            onText?.("working");
            await pending;
          }
          return { reply: `answer to ${text}`, recordedMessages: 1 };
        },
      }, adapter);
      const first = "Review this project.";
      const queued = ["Check the README.", "Summarize the changes."];
      const next = "What time is it?";
      try {
        say(adapter, first);
        await client.waitFor((m) => !m.binary && m.control["text"] === "working", "the first answer starting");
        for (const sentence of queued) say(adapter, sentence);
        adapter.emitTranscript(restriction, "user");
        await client.waitFor(
          (m) => !m.binary && m.control["final"] === false && m.control["text"] === restriction,
          "the unfinished restriction",
        );
        expect(requests[0]?.limit?.forbidden).not.toBe(true);
        adapter.emitTranscript("", "user", true);
        await client.waitFor(
          (m) => !m.binary && m.control["final"] === true && m.control["text"] === restriction,
          "the accepted restriction",
        );
        // The first answer still holds the queue. Its host must already see the restriction.
        expect(requests).toHaveLength(1);
        expect(requests[0]?.limit?.forbidden).toBe(true);
      } finally {
        release();
      }
      await client.waitFor((m) => !m.binary && m.control["text"] === `answer to ${restriction}`, "the queued answers");
      say(adapter, next);
      await client.waitFor((m) => !m.binary && m.control["text"] === `answer to ${next}`, "an independent answer");
      const sentences = [first, ...queued, restriction, next];
      expect(requests.map((request) => request.text)).toEqual(sentences);
      expect(adapter.spoken).toEqual(sentences.map((text) => `answer to ${text}`));
      expect(forbiddenAtStart).toEqual([false, true, true, true, false]);
      expect(new Set(requests.map((request) => request.limit)).size).toBe(sentences.length);
      expect(requests[0]?.limit?.forbidden).toBe(true);
    },
  );

  it("answers in the order the sentences were said, even when the first one is slow", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    const client = await opened(
      {
        answer: async ({ text }) => {
          asked.push(text);
          if (text === "câu thứ nhất") await new Promise((resolve) => setTimeout(resolve, 40));
          return { reply: `đáp cho: ${text}`, recordedMessages: 1 };
        },
      },
      adapter,
    );

    say(adapter, "câu thứ nhất");
    say(adapter, "câu thứ hai");

    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["text"] === "đáp cho: câu thứ hai",
      "the second answer",
    );
    // Asked in order, and read back in order: a reply spoken over the question before it is worse
    // than a reply that arrives late.
    expect(asked).toEqual(["câu thứ nhất", "câu thứ hai"]);
    expect(adapter.spoken).toEqual(["đáp cho: câu thứ nhất", "đáp cho: câu thứ hai"]);
  });
});

beforeEach(() => {
  counter = 0;
});

/**
 * What the live session is told to be.
 *
 * A requirement rather than a detail: left to itself the model answers whatever it hears, and the
 * same question then has two answers in the room - the model's guess, made without a tool and
 * without the conversation, next to the agent's, which is the only one that could read the file.
 */
describe("the instruction the live session runs under", () => {
  it("makes it the voice, not the mind: silent while the person speaks, and reading back what it is given", () => {
    const defaults = voiceAdapterDefaults({});

    expect(defaults?.systemInstruction).toBeTruthy();
    // The provider transcribes the input on its own, so the model is told to say nothing at all while somebody
    // speaks. Asking it to transcribe as well is what had it reading the person's own sentence back to them,
    // before it had any answer to give.
    expect(defaults?.systemInstruction).toMatch(/giữ im lặng/i);
    expect(defaults?.systemInstruction).toMatch(/không chép lại/i);
    expect(defaults?.systemInstruction).toMatch(/đọc nguyên văn/i);
  });

  it("keeps microphone and reply usage distinct without reporting counters by default", () => {
    const observed: unknown[] = [];
    const options = { onLiveUsage: (role: string, counts: unknown) => observed.push({ role, counts }) };
    expect(voiceAdapterDefaults({}, "microphone")?.onUsage).toBeUndefined();
    expect(voiceAdapterDefaults({}, "reader")?.onUsage).toBeUndefined();
    voiceAdapterDefaults(options, "microphone")?.onUsage?.({ promptTokenCount: 7 });
    voiceAdapterDefaults(options, "reader")?.onUsage?.({ responseTokenCount: 11 });
    expect(observed).toEqual([
      { role: "microphone", counts: { promptTokenCount: 7 } },
      { role: "reader", counts: { responseTokenCount: 11 } },
    ]);
  });

  it("limits only the isolated microphone socket to a short discarded response", () => {
    const mic = voiceAdapterDefaults({ model: "gemini-live-1" }, "microphone");
    expect(mic).toMatchObject({ model: "gemini-live-1", systemInstruction: expect.stringContaining("say only OK") });
    expect(voiceAdapterDefaults({}, "reader")?.systemInstruction).toMatch(/đọc nguyên văn/i);
    expect(voiceAdapterDefaults({ model: "gemini-3.8-live" }, "microphone")?.systemInstruction).toMatch(/giữ im lặng/i);
  });

  it("still pins the model it was configured with", () => {
    expect(voiceAdapterDefaults({ model: "gemini-live-test-model" })).toMatchObject({
      model: "gemini-live-test-model",
    });
  });
});

/**
 * A command the user approves by speaking.
 *
 * A voice session is a person holding a microphone, not a mouse: a turn that proposes a command ends with a
 * card nobody is going to click. So the session asks out loud, takes the spoken answer as the decision, and
 * carries it out through the same path the button uses - the same digest, the same receipt.
 */
describe("approving a command by voice", () => {
  const PROPOSAL = {
    approvalId: "appr_9",
    digest: "sha256:abc123",
    description: "Chạy git clone trong D:/work",
  };

  async function withProposal(
    decideApproval: (input: { approvalId: string; decision: string; digest: string }) => Promise<{
      ok: boolean;
      message: string;
    }>,
  ) {
    const adapter = new FakeAdapter();
    const calls: Array<{ approvalId: string; decision: string; digest: string }> = [];
    context = await startGateway(() => "credential", adapter, {
      answer: async () => ({
        reply: "Tui cần chạy một lệnh.",
        recordedMessages: 2,
        pendingInteraction: { kind: "approval", ...PROPOSAL },
      }),
      decideApproval: async (input) => {
        // Only what the decision consists of: the conversation is implied by the session.
        calls.push({ approvalId: input.approvalId, decision: input.decision, digest: input.digest });
        return decideApproval(input);
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    return { adapter, client, calls };
  }

  // A question the session asked about the decision: the first one names the operation, and the second teaches the
  // two words that would decide it.
  const asked = (message: Received): boolean =>
    !message.binary &&
    message.control["type"] === "transcript" &&
    typeof message.control["text"] === "string" &&
    (message.control["text"].includes("cho phép chạy") || message.control["text"].includes("chưa rõ ý bạn"));

  const said = (text: string) => (message: Received): boolean =>
    !message.binary && message.control["type"] === "transcript" && message.control["text"] === text;

  it("skips a missing prefix and an overlong sentence instead of granting approval from their tails", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "decision recorded" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    adapter.emitTranscript("yes", "user", true, { fragmentIndex: 1 });
    adapter.emitTranscript(" ".repeat(7999), "user");
    adapter.emitTranscript("yes", "user", true);
    sayFor(adapter, "không cho phép");
    await client.waitFor(said("decision recorded"), "the refusal");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "denied", digest: PROPOSAL.digest }]);
  });

  it("never grants approval from a paused yes before a correction", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "decision recorded" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    adapter.emitTranscript("đồng ý", "user");
    await client.waitFor(said("đồng ý"), "the provisional reading");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls).toEqual([]);
    adapter.emitTranscript(", à không, đừng chạy.", "user", true);
    await client.waitFor((message) => asked(message) && !message.binary && String(message.control["text"]).includes("chưa rõ"), "a clarification");
    expect(calls).toEqual([]);
    sayFor(adapter, "không cho phép");
    await client.waitFor(said("decision recorded"), "the refusal");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "denied", digest: PROPOSAL.digest }]);
  });

  it("asks about the operation, and takes a spoken yes as the decision", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "đã chạy" }));

    sayFor(adapter, "clone giúp tui một repo");
    // The question names the operation and reaches the person as words, not as a card they cannot press.
    await client.waitFor(asked, "the approval question");

    sayFor(adapter, "đồng ý");
    // What the node reports the decision came to is what is said; never a "running it now" before anyone knows.
    await client.waitFor(said("đã chạy"), "the decision");

    // Exactly the binding the button sends: the same approval and the same digest that was displayed.
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "granted", digest: PROPOSAL.digest }]);
  });

  it("preserves an approval across attention, a thinking pause and progress without reading the operation again", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "decision recorded" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    sayFor(adapter, "Clark ơi");
    await client.waitFor(said("Tui đây."), "attention reply");
    sayFor(adapter, "Ờ, để mình nghĩ.");
    sayFor(adapter, "Đang làm tới đâu rồi?");
    await client.waitFor(said("Tui đang chờ bạn xác nhận."), "pending approval");
    expect(calls).toEqual([]);
    sayFor(adapter, "không cho phép");
    await client.waitFor(said("decision recorded"), "the refusal");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "denied", digest: PROPOSAL.digest }]);
  });

  it.each(["Do not run commands.", "Không chạy lệnh."])(
    "keeps an approval pending until an explicit decision after %s", async (restriction) => {
      const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "declined" }));
      sayFor(adapter, "clone giúp tui một repo");
      const prompt = await client.waitFor(asked, "the approval question");
      sayFor(adapter, restriction);
      await client.waitFor((m) => m !== prompt && asked(m), "a clarification");
      expect(calls).toEqual([]);
      sayFor(adapter, "không cho phép");
      await client.waitFor(said("declined"), "the explicit refusal");
      expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "denied", digest: PROPOSAL.digest }]);
    },
  );

  it("silences a spoken question without taking a bare stop as an approval decision", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "đã chạy" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    sayFor(adapter, "Stop!");
    await client.waitFor((m) => said("Stop!")(m) && !m.binary && m.control["final"] === true, "the control");
    sayFor(adapter, "đồng ý");
    await client.waitFor(said("đã chạy"), "the actual decision");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "granted", digest: PROPOSAL.digest }]);
    expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(1);
  });

  it("keeps a late Vietnamese stop after barge-in out of the decision path", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "đã chạy" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    const spoken = [...adapter.spoken];
    adapter.interrupt();
    await client.control("playback-interrupted");
    sayFor(adapter, "DỪNG.".normalize("NFD"));
    await client.waitFor((m) => !m.binary && m.control["role"] === "user" &&
      m.control["final"] === true && String(m.control["text"]).normalize() === "DỪNG.", "the stop");
    sayFor(adapter, "đồng ý");
    await client.waitFor(said("đã chạy"), "the actual decision");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "granted", digest: PROPOSAL.digest }]);
    expect(adapter.spoken).toEqual([...spoken, "đã chạy"]);
    expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(1);
  });

  it.each([true, false])("keeps an approval open after generation finished with provider interruption %s", async (interrupted) => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "đã chạy" }));
    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    adapter.sendAudioBack(new Uint8Array([1, 2]));
    adapter.finishSpeaking();
    if (interrupted) adapter.interrupt();
    sayFor(adapter, "Stop!");
    await client.waitFor((m) => said("Stop!")(m) && !m.binary && m.control["final"] === true, "the control");
    if (!interrupted) adapter.interrupt();
    sayFor(adapter, "đồng ý");
    await client.waitFor(said("đã chạy"), "the actual decision");
    expect(calls).toEqual([{ approvalId: PROPOSAL.approvalId, decision: "granted", digest: PROPOSAL.digest }]);
    expect(client.received.filter((m) => !m.binary && m.control["type"] === "playback-interrupted")).toHaveLength(1);
  });

  it("carries out a spoken refusal, and runs nothing", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "" }));

    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    sayFor(adapter, "không cho phép");

    await client.waitFor(said("Đã từ chối. Không có gì được chạy."), "the refusal");
    expect(calls.map((call) => call.decision)).toEqual(["denied"]);
  });

  it("asks again when the answer could have meant anything, and decides nothing", async () => {
    const { adapter, client, calls } = await withProposal(async () => ({ ok: true, message: "" }));

    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    sayFor(adapter, "để tui suy nghĩ thêm đã");
    await new Promise((resolve) => setTimeout(resolve, 30));

    const questions = client.received.filter(asked);
    // Asked twice, and nothing was decided: an operation that is about to run on the machine is not decided by
    // a sentence that could have meant anything.
    expect(questions.length).toBe(2);
    expect(calls).toEqual([]);
  });

  it("reports what the node said when a decision is refused", async () => {
    const { adapter, client } = await withProposal(async () => ({ ok: false, message: "đã hết hạn" }));

    sayFor(adapter, "clone giúp tui một repo");
    await client.waitFor(asked, "the approval question");
    sayFor(adapter, "ok");

    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        typeof message.control["text"] === "string" &&
        message.control["text"].includes("đã hết hạn"),
      "the node's refusal",
    );
  });
});

/**
 * What a spoken answer means.
 *
 * This decides whether a command runs, so it is a keyword match rather than a model call: a decision a
 * provider could paraphrase is a decision nobody can predict.
 */
describe("reading a spoken decision", () => {
  it("reads a refusal before a permission, because one word can contain the other", () => {
    expect(interpretDecision("không được")).toBe("denied");
    expect(interpretDecision("ừ, đồng ý")).toBe("granted");
    expect(interpretDecision("cho phép chạy đi")).toBe("granted");
    expect(interpretDecision("để tui xem lại đã")).toBeUndefined();
  });

  it("accepts the spellings a transcriber may drop the marks from", () => {
    expect(interpretDecision("dong y")).toBe("granted");
    expect(interpretDecision("tu choi")).toBe("denied");
  });

  it("matches whole words only, so a word that merely contains a decision word decides nothing", () => {
    // "ừ" inside "từ", "ok" inside "book" and "look", "no" inside "know" and "now".
    expect(interpretDecision("từ từ đã")).toBeUndefined();
    expect(interpretDecision("để tôi xem lại từ đầu")).toBeUndefined();
    expect(interpretDecision("I want to book a table")).toBeUndefined();
    expect(interpretDecision("look at the chart first")).toBeUndefined();
    expect(interpretDecision("I know")).toBeUndefined();
    expect(interpretDecision("yes, now")).toBe("granted");
    expect(interpretDecision("ok")).toBe("granted");
    expect(interpretDecision("đồng ý")).toBe("granted");
    expect(interpretDecision("không")).toBe("denied");
    expect(interpretDecision("no")).toBe("denied");
  });

  it("reads a transcript in decomposed form the same as a composed one", () => {
    expect(interpretDecision("đồng ý".normalize("NFD"))).toBe("granted");
    expect(interpretDecision("Không.".normalize("NFD"))).toBe("denied");
  });

  it("takes no yes from a longer sentence that only contains one: it is asked again", () => {
    expect(interpretDecision("yes I would like you to open the report and then email it to the whole team")).toBeUndefined();
  });

  it("decides only a sentence whose every word is a yes, a no or a filler", () => {
    for (const granted of ["ok", "okay", "yes please", "yeah sure", "go ahead", "do it", "ok luôn", "được", "làm đi nhé", "ừ", "có ạ", "vâng", "Đồng ý nhé!"]) {
      expect(interpretDecision(granted), granted).toBe("granted");
    }
    for (const denied of ["no", "nope", "cancel", "stop", "don't", "no thanks", "không", "thôi", "đừng", "hủy", "khỏi", "không được", "thôi nhé", "dạ không", "vâng không", "dạ không ạ"]) {
      expect(interpretDecision(denied), denied).toBe("denied");
    }
  });

  it("decides nothing when a word it does not know could reverse the sentence", () => {
    // Every one of these was granted by the whole-word search, which looked for a yes anywhere in a short sentence.
    for (const negated of [
      "not ok",
      "not okay",
      "I'm not ok with that",
      "cannot say ok",
      "isn't ok",
      "never ok",
      "ok wait",
      "okay hold on",
      "chưa được",
      "chua duoc",
      "hông được",
      "hổng được",
      "sao được",
      "làm sao được",
      "ừ, để tui nghĩ đã",
      "ờ được",
    ]) {
      expect(interpretDecision(negated), negated).toBeUndefined();
    }
  });

  it("decides nothing on a question", () => {
    for (const question of ["is it ok", "what does yes do", "what happens if I say yes", "ok what is this", "ok chưa?", "được không?", "ok?", "ok‽", "được à", "ok à", "có à", "đồng ý à", "được rồi à"]) {
      expect(interpretDecision(question), question).toBeUndefined();
    }
  });

  it("decides nothing on a sentence that says both yes and no, and reads “không sao” as no refusal", () => {
    for (const mixed of ["yes, don't", "yes but no", "ok không", "không sao, làm đi", "không sao", "khong sao"]) {
      expect(interpretDecision(mixed), mixed).toBeUndefined();
    }
  });
});

/**
 * Answering a question by voice.
 *
 * The same path a click takes: the session matches the words against the question's own options and hands the
 * result to the one function the HTTP route also calls. What only this suite shows is that a spoken sentence
 * becomes exactly the answer a button would have sent — the option id, not the word that was heard.
 */
describe("answering a question by voice", () => {
  const QUESTION = {
    kind: "question" as const,
    questionId: "q_1",
    questionType: "single-choice" as const,
    prompt: "Chọn môi trường triển khai.",
    options: [
      { id: "staging", label: "Staging" },
      { id: "production", label: "Production" },
    ],
    allowOther: false,
    voicePrompt: "Chọn môi trường triển khai. Staging hay Production?",
  };

  const spoken = (text: string) => (message: Received): boolean =>
    !message.binary && message.control["type"] === "transcript" && message.control["text"] === text;

  async function withQuestion(): Promise<{
    adapter: FakeAdapter;
    client: ReturnType<typeof connect>;
    calls: Array<{ questionId: string; optionIds?: string[]; confirmed?: boolean }>;
  }> {
    const adapter = new FakeAdapter();
    const calls: Array<{ questionId: string; optionIds?: string[]; confirmed?: boolean }> = [];
    context = await startGateway(() => "credential", adapter, {
      answer: async () => ({
        reply: "Tui cần biết bạn muốn môi trường nào.",
        recordedMessages: 1,
        pendingInteraction: QUESTION,
      }),
      answerQuestion: async (input) => {
        calls.push({
          questionId: input.questionId,
          ...(input.optionIds === undefined ? {} : { optionIds: input.optionIds }),
          ...(input.confirmed === undefined ? {} : { confirmed: input.confirmed }),
        });
        return { ok: true, message: "đã ghi" };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    return { adapter, client, calls };
  }

  it.each(["stop", "stop now", "stop generating", "dừng trả lời"])("keeps idle %s on the conversation route when a question closes mid-sentence", async (command) => {
    const adapter = new FakeAdapter();
    let present = true;
    const commands: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      pendingFor: () => present ? QUESTION : undefined,
      answerQuestion: async () => { throw new Error("Stop cannot answer the card"); },
      resolveAppIntent: ({ text }) => {
        commands.push(text);
        return { kind: "refused", say: "No running reply." };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    adapter.emitTranscript(command, "user");
    present = false;
    adapter.emitTranscript("", "user", true);
    await client.waitFor((m) => !m.binary && m.control["role"] === "assistant", "stop or stale notice");
    expect(commands).toEqual([command]);
  });

  it("skips a queued option if a newer question takes its place before recording", async () => {
    const adapter = new FakeAdapter();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let current: typeof QUESTION | undefined;
    const recorded: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      pendingFor: () => current,
      answer: async () => {
        current = QUESTION;
        await held;
        return { reply: "Finished", recordedMessages: 0 };
      },
      answerQuestion: async ({ questionId }) => {
        recorded.push(questionId);
        return { ok: true, message: "đã ghi" };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    try {
      sayFor(adapter, "triển khai giúp tui");
      await expect.poll(() => current).toEqual(QUESTION);
      sayFor(adapter, "production");
      await client.waitFor((message) => spoken("production")(message) &&
        !message.binary && message.control["final"] === true, "the queued choice");
      current = { ...QUESTION, questionId: "q_new" };
      release();
      await client.waitFor((message) => spoken("Câu hỏi đã thay đổi khi bạn đang nói. Tui đã bỏ qua câu trả lời đó. Hãy kiểm tra câu hỏi hiện tại và trả lời lại.")(message) ||
        spoken("Đã ghi câu trả lời của bạn.")(message), "the first outcome");
      expect(recorded).toEqual([]);

      sayFor(adapter, "staging");
      await client.waitFor(spoken("Đã ghi câu trả lời của bạn."), "the fresh answer");
      expect(recorded).toEqual(["q_new"]);
    } finally {
      release();
    }
  });

  it("reads and answers the same latest question when two cards have overlapping choices", async () => {
    const adapter = new FakeAdapter();
    const latest = { ...QUESTION, questionId: "q_2", voicePrompt: "Chọn máy chủ thứ hai." };
    let offered = false;
    const recorded: string[] = [];
    context = await startGateway(() => "credential", adapter, {
      pendingFor: () => offered ? latest : undefined,
      answer: async () => {
        offered = true;
        return { reply: "", recordedMessages: 2, pendingInteraction: QUESTION };
      },
      answerQuestion: async ({ questionId }) => {
        recorded.push(questionId);
        return { ok: true, message: "đã ghi" };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    sayFor(adapter, "chọn môi trường");
    const prompt = await client.waitFor((m) => !m.binary && m.control["role"] === "assistant", "spoken question");
    expect(spoken(latest.voicePrompt)(prompt)).toBe(true);
    sayFor(adapter, "staging");
    await client.waitFor(spoken("Đã ghi câu trả lời của bạn."), "the answer to the spoken card");
    expect(recorded).toEqual(["q_2"]);
  });

  it("keeps an option already in progress from answering a new question", async () => {
    const { adapter, client, calls } = await withQuestion();
    sayFor(adapter, "triển khai giúp tui");
    adapter.activity({ kind: "start", sample: 16_000 });
    await client.waitFor(spoken(QUESTION.voicePrompt), "the question read out loud");
    sayFor(adapter, "production");
    await client.waitFor(spoken("Câu hỏi đã thay đổi khi bạn đang nói. Tui đã bỏ qua câu trả lời đó. Hãy kiểm tra câu hỏi hiện tại và trả lời lại."), "skipped stale choice");
    expect(calls).toEqual([]);

    sayFor(adapter, "staging");
    await client.waitFor(spoken("Đã ghi câu trả lời của bạn."), "the new answer");
    expect(calls).toEqual([{ questionId: "q_1", optionIds: ["staging"] }]);
  });

  it("reads the question out with its own options, and takes a spoken option as the answer", async () => {
    const { adapter, client, calls } = await withQuestion();

    sayFor(adapter, "triển khai giúp tui");
    await client.waitFor(spoken(QUESTION.voicePrompt), "the question read out loud");

    sayFor(adapter, "production");
    await client.waitFor(spoken("Đã ghi câu trả lời của bạn."), "the answer being recorded");

    expect(calls).toEqual([{ questionId: "q_1", optionIds: ["production"] }]);
  });

  async function withNumbered(questionId: string, message: string, options = [{ id: "first", label: "1. Codex · Rename it" }, { id: "second", label: "2. Claude Code · Rename it" }]) {
    const adapter = new FakeAdapter();
    const calls: Array<{ optionIds?: string[]; text?: string }> = [];
    let open = true;
    context = await startGateway(() => "credential", adapter, {
      pendingFor: () => open ? { ...QUESTION, questionId, options, voicePrompt: "1, Codex. 2, Claude Code." } : undefined,
      answerQuestion: async ({ optionIds, text }) => {
        calls.push({ ...(optionIds && { optionIds }), ...(text === undefined ? {} : { text }) });
        open = false;
        return { ok: true, message };
      },
    });
    const client = connect(context.url);
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    return { adapter, client, calls };
  }

  it("says aloud that the agent is at work once the chosen name started it, never that nothing did", async () => {
    const started = "Số 2. Claude Code đang làm trong demo-app, trên nhánh main.";
    const { adapter, client, calls } = await withNumbered(`${AGENT_SYMBOL_QUESTION}abc`, started, [{ id: "first", label: "1. getUserId" }, { id: "second", label: "2. getUserID" }]);
    sayFor(adapter, "chọn số hai");
    await client.waitFor(spoken(started), "what the choice started");
    expect(calls).toEqual([{ optionIds: ["second"] }]);
    await expect.poll(() => adapter.spoken.at(-1)).toBe(started);
    expect(adapter.spoken.join(" ")).not.toContain("Chưa chạy tác vụ");
  });

  it.each([["cái đầu tiên", "first"], ["số hai", "second"], ["cái trong packages", "second"], ["the one in apps", "first"]])(
    "takes “%s” for one of two READMEs and says what it started", async (words, id) => {
      const started = "Đã xếp hàng tạo bản nháp README cho Atlas.";
      const { adapter, client, calls } = await withNumbered(`${README_QUESTION}msg_1`, started, [{ id: "first", label: "apps/web" }, { id: "second", label: "packages/web" }]);
      sayFor(adapter, words);
      await client.waitFor(spoken(started), "what the answer started");
      expect(calls).toEqual([{ optionIds: [id] }]);
    });

  it("asks which README again when the words fit both", async () => {
    const { adapter, client, calls } = await withNumbered(`${README_QUESTION}msg_1`, "", [{ id: "first", label: "apps/web" }, { id: "second", label: "packages/web" }]);
    sayFor(adapter, "cái web ấy");
    await client.waitFor((m) => !m.binary && String(m.control["text"]).startsWith("Tui chưa khớp được"), "the question again");
    expect(calls).toEqual([]);
  });

  it.each(["stop the second one", "the second one", "Stop number two.", "dừng cái thứ hai", "Dừng số 2 đi", "việc thứ hai"])(
    "takes “%s” for the second job while it asks which one to stop", async (words) => {
      const { adapter, client, calls } = await withNumbered(`${WORK_QUESTION}abc`, "Việc đã chọn đã dừng.");
      sayFor(adapter, words);
      await client.waitFor(spoken("Việc đã chọn đã dừng."), "the stop");
      expect(calls).toEqual([{ optionIds: ["second"] }]);
    });

  it.each(["stop one", "stop the ninth one", "stop the first and the second one", "don't stop the second one", "không phải cái thứ hai"])(
    "asks again on “%s”, which names no one job", async (words) => {
      const { adapter, client, calls } = await withNumbered(`${WORK_QUESTION}abc`, "Việc đã chọn đã dừng.");
      sayFor(adapter, words);
      await client.waitFor((m) => !m.binary && String(m.control["text"]).startsWith("Tui chưa khớp được"), "the question again");
      expect(calls).toEqual([]);
    });

  it("asks again when the words do not fit the question, and records nothing", async () => {
    const { adapter, client, calls } = await withQuestion();

    sayFor(adapter, "triển khai giúp tui");
    await client.waitFor(spoken(QUESTION.voicePrompt), "the question read out loud");
    sayFor(adapter, "cái gì cũng được");
    await new Promise((resolve) => setTimeout(resolve, 30));

    const asked = client.received.filter(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        typeof message.control["text"] === "string" &&
        message.control["text"].includes("chưa khớp được câu trả lời"),
    );
    // Asked again rather than guessed at, because a misheard choice is not recoverable the way a second question is.
    expect(asked.length).toBe(1);
    expect(calls).toEqual([]);
  });
});

/*
 * A spoken command to the application.
 *
 * The property under test is that the voice path is the same path as a click: the node's registry decides, the
 * decision travels as its own frame, and only the one executable member is acted on. The second property is that
 * a spoken quit cannot happen on one sentence, because the executable decision only ever comes back after the
 * node has spent a token.
 */
describe("a spoken command to the application", () => {
  function clientFor(): ReturnType<typeof connect> {
    return context === undefined ? (undefined as never) : connect(context.url);
  }

  async function opened(options: Partial<VoiceGatewayOptions>, adapter: FakeAdapter) {
    context = await startGateway(() => "credential", adapter, options);
    const client = clientFor();
    await client.opened;
    client.auth(TOKEN, CONVERSATION);
    await client.control("ready");
    return client;
  }

  const say = (adapter: FakeAdapter, text: string): void => {
    adapter.emitTranscript(text, "user", false);
    adapter.emitTranscript("", "user", true);
  };

  const OPEN_SETTINGS: AppIntentDecision = {
    kind: "intent",
    intent: { kind: "settings.open" },
    requiresConfirmation: false,
    readBack: "Tui mở Cài đặt nhé.",
  };

  const QUIT_QUESTION: AppIntentDecision = {
    kind: "needs-confirmation",
    intent: { kind: "app.quit" },
    readBack: "Tui hiểu là bạn muốn thoát ứng dụng. Bạn xác nhận chứ?",
    confirmationToken: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
  };

  /** Frames whose decision a page would act on. Nothing should produce one unless a question was answered. */
  const executableFrames = (client: ReturnType<typeof connect>): unknown[] =>
    client.received.filter(
      (message) =>
        !message.binary &&
        message.control["type"] === "app-intent" &&
        (message.control["decision"] as { kind?: string } | undefined)?.kind === "intent",
    );

  it("hands a sentence the mini-app the page last said is open, and nothing once it says none is", async () => {
    const adapter = new FakeAdapter();
    const asked: unknown[] = [];
    const client = await opened({ resolveAppIntent: ({ text, openMiniApp }) => { asked.push([text, openMiniApp]); return OPEN_SETTINGS; } }, adapter);
    for (const [index, frame] of [{ instanceId: "inst_open" }, {}, { instanceId: 7 }, { instanceId: "x".repeat(200) }].entries()) {
      client.send({ type: "mini-app", ...frame });
      client.send({ type: "focus" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      say(adapter, `save this ${String(index)}`);
      await expect.poll(() => asked.length).toBe(index + 1);
    }
    expect(asked).toEqual([["save this 0", "inst_open"], ["save this 1", undefined], ["save this 2", undefined], ["save this 3", undefined]]);
  });

  for (const stop of ["close", "stop"] as const) it("keeps a queued Pi edit out of app actions and cancels it on " + stop, async () => {
    const adapter = new FakeAdapter();
    let resume!: () => void;
    const held = new Promise<void>((resolve) => { resume = resolve; });
    const turns: string[] = [];
    const commands: string[] = [];
    const client = await opened({
      resolveAppIntent: ({ text }) => {
        commands.push(text);
        return text.includes("settings") ? OPEN_SETTINGS : { kind: "none" };
      },
      answer: async ({ text }) => {
        turns.push(text);
        await held;
        return { reply: "Finished", recordedMessages: 0 };
      },
    }, adapter);
    try {
      say(adapter, "First question");
      await expect.poll(() => turns).toEqual(["First question"]);
      say(adapter, "Ask Pi to edit the selected file to open settings");
      await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(true);
      expect(commands).toEqual(["First question"]);
      if (stop === "close") {
        client.ws.close();
        await client.closed;
      } else {
        expect(cancelActionRuns(CONVERSATION)).toBe(1);
      }
      resume();
      await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
      expect(turns).toEqual(["First question"]);
      expect(executableFrames(client)).toEqual([]);
    } finally {
      resume();
    }
  });

  it.each([
    ["en", "Ask Pi to edit the selected file to return null",
      "I skipped the new request. Check the conversation to see if Pi's edit was queued. If it wasn't, choose the code name again and retry."],
    ["vi", "Giao Pi sửa tệp vừa chọn để trả về null",
      "Đã bỏ qua yêu cầu mới. Hãy xem trong cuộc trò chuyện yêu cầu Pi sửa tệp đã được xếp hàng chưa. Nếu chưa, hãy chọn lại tên mã rồi thử lại."],
  ] as const)("explains an interrupted Pi edit without claiming the task stopped (%s)", async (locale, request, notice) => {
    const adapter = new FakeAdapter();
    let resume!: () => void;
    const held = new Promise<void>((resolve) => { resume = resolve; });
    let signal: AbortSignal | undefined;
    const turns: string[] = [];
    const client = await opened({
      speechLocale: () => locale,
      resolveAppIntent: () => OPEN_SETTINGS,
      answer: async ({ text, symbolSignal }) => {
        turns.push(text);
        signal = symbolSignal;
        await held;
        return { reply: "Late edit response", recordedMessages: 0 };
      },
    }, adapter);
    try {
      say(adapter, request);
      await expect.poll(() => signal?.aborted).toBe(false);
      say(adapter, "open settings");
      const frame = await client.waitFor((message) => !message.binary && message.control["type"] === "transcript" &&
        message.control["role"] === "assistant" && message.control["final"] === true, "the interruption notice");
      expect(signal?.aborted).toBe(true);
      expect(frame.binary === false && frame.control["text"]).toBe(notice);
    } finally {
      resume();
    }
    await expect.poll(() => conversationActionRunning(CONVERSATION)).toBe(false);
    expect(adapter.spoken).toEqual([notice]);
    expect(turns).toEqual([request]);
    expect(executableFrames(client)).toEqual([]);
  });

  it("handles attention and progress without interrupting a pending Pi edit or dispatching it again", async () => {
    const adapter = new FakeAdapter();
    let resume!: () => void;
    const held = new Promise<void>((resolve) => { resume = resolve; });
    const turns: string[] = [];
    let signal: AbortSignal | undefined;
    const client = await opened({
      answer: async ({ text, symbolSignal }) => {
        turns.push(text);
        signal = symbolSignal;
        await held;
        return { reply: "Edit response", recordedMessages: 0 };
      },
    }, adapter);
    const request = "Ask Pi to edit the selected file to return null";
    try {
      say(adapter, request);
      await expect.poll(() => signal?.aborted).toBe(false);
      say(adapter, "Clark ơi!");
      await expect.poll(() => adapter.spoken).toEqual(["Tui đây."]);
      say(adapter, "Để mình nghĩ.");
      say(adapter, "Đang làm tới đâu rồi?");
      await expect.poll(() => adapter.spoken).toEqual(["Tui đây.", "Tui vẫn đang xử lý yêu cầu của bạn."]);
      expect(signal?.aborted).toBe(false);
    } finally {
      resume();
    }
    await client.waitFor((m) => !m.binary && m.control["text"] === "Edit response", "original edit reply");
    expect(turns).toEqual([request]);
    expect(conversationActionRunning(CONVERSATION)).toBe(false);
  });

  it("answers with the intent frame and never asks the agent", async () => {
    const adapter = new FakeAdapter();
    let asked = 0;
    const client = await opened(
      {
        resolveAppIntent: () => OPEN_SETTINGS,
        answer: async () => {
          asked += 1;
          return { reply: "không nên tới đây", recordedMessages: 0 };
        },
      },
      adapter,
    );

    say(adapter, "mở settings");

    const frame = await client.waitFor(
      (message) => !message.binary && message.control["type"] === "app-intent",
      "the app-intent frame",
    );
    expect(frame.binary === false && frame.control["decision"]).toEqual(OPEN_SETTINGS);
    // A command is not a question: the agent is not asked, and the decision is what gets acted on.
    expect(asked).toBe(0);
    expect(adapter.spoken).toEqual([OPEN_SETTINGS.readBack]);
  });

  it("asks before quitting and sends nothing a page could act on", async () => {
    const adapter = new FakeAdapter();
    const confirmed: unknown[] = [];
    const client = await opened(
      {
        resolveAppIntent: () => QUIT_QUESTION,
        confirmAppIntent: (input) => {
          confirmed.push(input);
          return { kind: "refused", say: "không" };
        },
      },
      adapter,
    );

    say(adapter, "thoát ứng dụng");
    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "app-intent" &&
        (message.control["decision"] as { kind?: string }).kind === "needs-confirmation",
      "the confirmation question",
    );

    // The token is on the wire, but nothing executable is, and no confirmation has been taken.
    expect(executableFrames(client)).toHaveLength(0);
    expect(confirmed).toHaveLength(0);
  });

  it("never uses a yes already in progress to confirm an application prompt that appears later", async () => {
    const adapter = new FakeAdapter();
    const answers: string[] = [];
    const client = await opened({
      resolveAppIntent: () => QUIT_QUESTION,
      confirmAppIntent: ({ decision }) => {
        answers.push(decision);
        return { kind: "refused", say: "Skipped." };
      },
    }, adapter);

    say(adapter, "thoát ứng dụng");
    // The gateway may still be settling previous words when the next sentence starts.
    adapter.emitTranscript("đồng ý", "user");
    await client.waitFor((message) => !message.binary && message.control["type"] === "app-intent", "the new question");
    adapter.emitTranscript("", "user", true);
    await client.waitFor((message) => !message.binary &&
      message.control["text"] === "Câu hỏi đã thay đổi khi bạn đang nói. Tui đã bỏ qua câu trả lời đó. Hãy kiểm tra câu hỏi hiện tại và trả lời lại.", "skipped stale confirmation");
    expect(answers).toEqual([]);
    say(adapter, "không");
    await client.waitFor((message) => !message.binary && message.control["text"] === "Skipped.", "the fresh answer");
    expect(answers).toEqual(["denied"]);
    expect(executableFrames(client)).toEqual([]);
  });

  it("turns a spoken yes into the executable decision, and a no into nothing", async () => {
    const adapter = new FakeAdapter();
    const client = await opened(
      {
        resolveAppIntent: () => QUIT_QUESTION,
        confirmAppIntent: ({ token, decision }) =>
          decision === "granted" && token === QUIT_QUESTION.confirmationToken
            ? {
                kind: "intent",
                intent: { kind: "app.quit" },
                requiresConfirmation: false,
                readBack: "Tui thoát ứng dụng nhé.",
              }
            : { kind: "refused", say: "Tui đã bỏ qua câu lệnh đó." },
      },
      adapter,
    );

    say(adapter, "thoát ứng dụng");
    await client.waitFor(
      (message) =>
        !message.binary &&
        (message.control["decision"] as { kind?: string } | undefined)?.kind === "needs-confirmation",
      "the confirmation question",
    );

    say(adapter, "đồng ý");
    const granted = await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "app-intent" &&
        (message.control["decision"] as { kind?: string }).kind === "intent",
      "the executable decision",
    );
    const decided =
      granted.binary === false ? (granted.control["decision"] as { intent: { kind: string } }) : undefined;
    expect(decided?.intent.kind).toBe("app.quit");
    expect(executableFrames(client)).toHaveLength(1);
  });

  it("asks again in the person's language, and confirms nothing, on a negated yes", async () => {
    const adapter = new FakeAdapter();
    const decisions: string[] = [];
    const client = await opened(
      {
        speechLocale: () => "en",
        resolveAppIntent: () => QUIT_QUESTION,
        confirmAppIntent: ({ decision }) => {
          decisions.push(decision);
          return { kind: "refused", say: "Skipped." };
        },
      },
      adapter,
    );

    say(adapter, "thoát ứng dụng");
    await client.waitFor(
      (message) =>
        !message.binary &&
        (message.control["decision"] as { kind?: string } | undefined)?.kind === "needs-confirmation",
      "the confirmation question",
    );
    say(adapter, "not ok");
    await client.waitFor(
      (message) =>
        !message.binary && message.control["type"] === "transcript" && message.control["text"] === "I did not catch that. Say “yes” or “no”, please.",
      "the question asked again",
    );
    expect(decisions).toEqual([]);
  });

  it("says it does not understand a command it cannot match, and runs nothing", async () => {
    const adapter = new FakeAdapter();
    let asked = 0;
    const refused: AppIntentDecision = { kind: "refused", say: "Tui chưa hiểu câu lệnh đó." };
    const client = await opened(
      {
        resolveAppIntent: () => refused,
        answer: async () => {
          asked += 1;
          return { reply: "không nên tới đây", recordedMessages: 0 };
        },
      },
      adapter,
    );

    say(adapter, "mở cửa sổ trời");
    await client.waitFor(
      (message) =>
        !message.binary && message.control["type"] === "transcript" && message.control["text"] === refused.say,
      "the refusal",
    );

    // Refused means refused: no action, and the agent does not get to improvise a guess either.
    expect(asked).toBe(0);
    expect(executableFrames(client)).toHaveLength(0);
  });

  it("leaves a question that merely mentions settings to the agent", async () => {
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    const client = await opened(
      {
        resolveAppIntent: () => ({ kind: "none" }),
        answer: async ({ text }) => {
          asked.push(text);
          return { reply: "Đây là phần cài đặt của node.", recordedMessages: 2 };
        },
      },
      adapter,
    );

    say(adapter, "xem cài đặt của máy chủ này giúp tôi");
    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["text"] === "Đây là phần cài đặt của node.",
      "the agent's answer",
    );

    expect(asked).toEqual(["xem cài đặt của máy chủ này giúp tôi"]);
    expect(executableFrames(client)).toHaveLength(0);
  });

  it("reads a spoken command as an unclear answer while an approval is waiting", async () => {
    const adapter = new FakeAdapter();
    const resolved: string[] = [];
    const decisions: string[] = [];
    let turns = 0;
    const client = await opened(
      {
        resolveAppIntent: ({ text }) => {
          resolved.push(text);
          // Only a sentence that really is a command maps to one. The first sentence is a work request, so the
          // registry passes it on: this test is about the ordering, not about matching.
          return text.includes("settings") ? OPEN_SETTINGS : { kind: "none" };
        },
        answer: async () => {
          turns += 1;
          return turns === 1
            ? {
                reply: "Tui cần bạn duyệt lệnh này.",
                recordedMessages: 2,
                pendingInteraction: { kind: "approval", approvalId: "appr_1", digest: "digest", description: "chạy lệnh" },
              }
            : { reply: "xong", recordedMessages: 1 };
        },
        decideApproval: async ({ decision }) => {
          decisions.push(decision);
          return { ok: true, message: "Đã duyệt." };
        },
      },
      adapter,
    );

    say(adapter, "chạy lệnh này giúp tui");
    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["text"] === "chạy lệnh. Bạn cho phép chạy hay là không?",
      "the approval question",
    );

    // Now a sentence that would otherwise open Settings. It has to be read as an answer to the question that is
    // already waiting, because an operation about to run on the machine is the more dangerous of the two, and a
    // sentence must not be able to decide both.
    say(adapter, "mở settings");
    await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        String(message.control["text"]).includes("Tui chưa rõ ý bạn"),
      "the ask-again sentence",
    );

    // The registry saw the first sentence, which was not a command. The second one never reached it: a
    // sentence said while a question is waiting is an answer to that question and nothing else.
    expect(resolved).toEqual(["chạy lệnh này giúp tui"]);
    expect(decisions).toEqual([]);
    expect(executableFrames(client)).toHaveLength(0);
  });
});

describe("a lease whose peer cannot be reached", () => {
  it("is released, because one vanished peer would otherwise hold the node's only slot forever", async () => {
    /*
     * Measured before this existed: with a proxy frozen in the middle — the peer gone, this side's socket still
     * open — the next session was refused `VOICE_SESSION_BUSY` naming the gone peer, and only a restart changed
     * that. The socket is real here and the peer is made unreachable by pausing it, which is what a frozen path
     * looks like from the node: connected, silent, never closing.
     */
    const adapter = new FakeAdapter();
    context = await startGateway(() => "key", adapter, { heartbeatMs: 40 });
    const gone = connect(context.url);
    await gone.opened;
    gone.auth(TOKEN);
    await gone.control("ready");
    expect(context.gateway.activeSessionCount()).toBe(1);

    // No close frame and no FIN: the peer stops reading, so it never answers a ping.
    gone.ws.pause();

    const released = Date.now() + 3000;
    while (context.gateway.activeSessionCount() > 0 && Date.now() < released) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    // What matters is not the count but the slot: somebody else has to be let in.
    expect(context.gateway.activeSessionCount()).toBe(0);
    const next = connect(context.url);
    await next.opened;
    next.auth(TOKEN);
    const ready = await next.control("ready");
    expect(ready.binary === false && ready.control["type"]).toBe("ready");
  });

  it("is kept while the peer keeps answering, so a live session is never ended for being quiet", async () => {
    /*
     * The other half of the same rule, and the half that would do damage if it were wrong: a heartbeat that ends
     * live sessions is worse than the leak it fixes. Nothing is sent from the page across these intervals — the
     * pong is the transport's own, which is also why a browser answers it with its tab in the background.
     */
    const adapter = new FakeAdapter();
    /*
     * 200 ms, not 20.
     *
     * At 20 ms this failed in a full-suite run: a loaded machine cannot schedule a pong inside one 20 ms window, so the
     * server did exactly what it is supposed to do and ended a peer it could not reach. The property under test is that
     * a peer which answers keeps its session, and a window no scheduler can meet tests the machine rather than the rule.
     */
    context = await startGateway(() => "key", adapter, { heartbeatMs: 200 });
    const live = connect(context.url);
    await live.opened;
    live.auth(TOKEN);
    await live.control("ready");

    // Three intervals, so a missed pong would have to happen three times in a row.
    await new Promise((resolve) => setTimeout(resolve, 650));

    expect(context.gateway.activeSessionCount()).toBe(1);
    expect(adapter.disconnected).toBe(0);
    expect(live.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("shutting the gateway down while a peer cannot be reached", () => {
  it("closes within a bounded time even when a client never completes the closing handshake", async () => {
    /*
     * A socket that is paused stops reading entirely: no close frame is ever acknowledged, and no FIN
     * arrives. `wss.close(cb)` alone waits for every open connection to finish closing before its
     * callback fires, so a gateway shutdown that only calls that, without terminating stuck sockets or
     * bounding the wait, hangs forever on a peer like this one — exactly the shape a node restart hits
     * when a tab died without a clean disconnect.
     */
    const adapter = new FakeAdapter();
    // A long heartbeat on purpose: the property under test is what `close()` itself bounds, not
    // what the heartbeat would eventually clean up on its own.
    context = await startGateway(() => "key", adapter, { heartbeatMs: 60_000 });
    const stuck = connect(context.url);
    await stuck.opened;
    stuck.auth(TOKEN);
    await stuck.control("ready");
    expect(context.gateway.activeSessionCount()).toBe(1);

    stuck.ws.pause();

    const startedAt = Date.now();
    await context.gateway.close();
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(context.gateway.activeSessionCount()).toBe(0);

    // The gateway owns its own shutdown from here; afterEach's close() is idempotent.
  });
});

describe("a spoken sentence with nowhere to be answered", () => {
  it("is answered by saying so, instead of being transcribed and dropped", async () => {
    /*
     * The failure this replaces was silent: the words were transcribed, `ask` returned early because the session had
     * no conversation, and nothing else happened. No reply, no error, and a surface that read "listening" — which is
     * what a person reports as "voice does not work" while every other layer checks out.
     *
     * Measured on the real path: the same audio with a conversation bound produced the agent's answer and 468 KB of
     * speech back; without one it produced neither.
     */
    const adapter = new FakeAdapter();
    const asked: string[] = [];
    context = await startGateway(() => "key", adapter, {
      answer: async ({ text }) => {
        asked.push(text);
        return undefined;
      },
    });

    const client = connect(context.url);
    await client.opened;
    // No conversation id: the session is not bound to one.
    client.auth(TOKEN);
    await client.control("ready");

    sayFor(adapter, "xin chào");

    const said = await client.waitFor(
      (message) =>
        !message.binary &&
        message.control["type"] === "transcript" &&
        message.control["final"] === true &&
        String(message.control["text"]).includes("chưa gắn với hội thoại"),
      "the explanation that there is nowhere to answer",
    );

    // Spoken as well as written: the person is in a voice session and is owed the reason out loud.
    expect(adapter.spoken.join(" ")).toContain("chưa gắn với hội thoại");
    expect(said.binary === false && typeof said.control["text"]).toBe("string");
    // The agent is never asked: there is no conversation for an answer to belong to.
    expect(asked).toEqual([]);
  });
});
