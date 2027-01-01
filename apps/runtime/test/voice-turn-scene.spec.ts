import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { COMPOSER_SURFACE_HEADER, workspaceViewSchema, type TurnSnapshot, type TurnTargets, type VoiceTranscriptFragment } from "@clarkcant/contracts";
import { createConversation } from "@clarkcant/storage";
import type { VoiceActivity, VoiceProviderAdapter } from "@clarkcant/voice-adapters";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayResponse } from "../src/gateway.ts";
import { meantAloud } from "../src/bootstrap/voice-bootstrap.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { attachVoiceGateway, type VoiceGateway, type VoiceGatewayOptions } from "../src/voice-session.ts";

/**
 * A spoken sentence is about the screen as it was when it began. A real node and socket, a page that answers what the
 * protocol asks, and a recognizer that says what it is told to.
 */

const TALK = "conv_voice";
const CHUNK = 1_600;

class ScriptedSpeech implements VoiceProviderAdapter {
  readonly provider = "scripted";
  readonly capabilities = { provider: "scripted", supportsVoiceSelection: false, voices: [], supportsPreview: false };
  heard = 0;
  #activity: ((event: VoiceActivity) => void) | undefined;
  #transcript: ((fragment: VoiceTranscriptFragment) => void) | undefined;
  #utterance = 0;
  #index = 0;
  readonly spoken: string[] = [];
  connect = (): Promise<void> => Promise.resolve();
  disconnect = (): Promise<void> => Promise.resolve();
  sendAudio(frame: Uint8Array): void {
    this.heard += frame.byteLength / 2;
  }
  onVoiceActivity(listener: (event: VoiceActivity) => void): () => void {
    this.#activity = listener;
    return () => undefined;
  }
  onTranscript(listener: (fragment: VoiceTranscriptFragment) => void): () => void {
    this.#transcript = listener;
    return () => undefined;
  }
  onAudio = (): (() => void) => () => undefined;
  onPlaybackInterrupted = (): (() => void) => () => undefined;
  onStateChange = (): (() => void) => () => undefined;
  setMuted = (): void => undefined;
  speak(text: string): void {
    this.spoken.push(text);
  }
  edge(kind: "start" | "end", sample = this.heard): void {
    this.#activity?.({ kind, sample });
  }
  words(text: string, isFinal = false): void {
    this.#transcript?.({ voiceSessionId: "session", utteranceId: `u${String(this.#utterance)}`, fragmentIndex: this.#index++, isFinal, text, role: "user", at: "2026-12-01T09:00:00.000Z", sequence: 0 } as VoiceTranscriptFragment);
    if (isFinal) {
      this.#utterance += 1;
      this.#index = 0;
    }
  }
  final(text: string): void {
    this.words(text);
    this.words("", true);
  }
}

type Frame = Record<string, unknown>;
type Placed = [id: string, title: string, x: number];

/** What a page does: counts its audio, remembers what it showed, and answers. */
class Page {
  readonly ws: WebSocket;
  readonly frames: Frame[] = [];
  readonly ready: Promise<void>;
  sent = 0;
  sequence = 0;
  shown: TurnSnapshot;
  captures: Frame = { attachmentIds: [], refused: "off" };
  /** Each moment it was asked about, newest last. */
  readonly asked: (number | null)[] = [];
  holdScenes = false;
  readonly held: Frame[] = [];

  constructor(url: string, token: string, first: TurnSnapshot, offer = true) {
    this.shown = first;
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve) => {
      this.ws.on("message", (data: Buffer) => {
        const frame = JSON.parse(data.toString()) as Frame;
        this.frames.push(frame);
        if (frame["type"] === "ready") resolve();
        if (frame["type"] === "turn-scene-ask") {
          this.asked.push(frame["sample"] as number | null);
          const answer = { type: "turn-scene", version: 1, turn: frame["turn"], snapshot: this.shown };
          if (this.holdScenes) this.held.push(answer);
          else this.send(answer);
        }
        if (frame["type"] === "turn-presses-ask") this.send({ type: "turn-presses-sent", version: 1, turn: frame["turn"], sequence: this.sequence });
        if (frame["type"] === "turn-captures-ask") this.send({ type: "turn-captures", version: 1, turn: frame["turn"], ...this.captures });
      });
    });
    this.ws.on("open", () => this.send({ type: "auth", token, conversationId: TALK, ...(offer && { turnScene: { version: 1, clientId: "page_1" } }) }));
  }
  send(frame: Frame): void {
    this.ws.send(JSON.stringify(frame));
  }
  audio(chunks = 1): void {
    for (let count = 0; count < chunks; count += 1) {
      this.ws.send(Buffer.alloc(CHUNK * 2));
      this.sent += CHUNK;
    }
  }
  press(id: string, more: Frame = {}): void {
    this.sequence += 1;
    const since = this.sent;
    this.audio();
    this.send({ type: "turn-press", version: 1, clientId: "page_1", sequence: this.sequence, since, through: this.sent, ref: `item:sitem_${id}`, label: id, ...more });
  }
  said = (): string[] => this.frames.flatMap((frame) => (frame["type"] === "transcript" && frame["role"] === "assistant" ? [String(frame["text"])] : []));
  intents = (): Frame[] => this.frames.flatMap((frame) => (frame["type"] === "app-intent" ? [(frame["decision"] as Frame)["intent"] as Frame] : []));
  marks = (): TurnTargets[] => this.frames.filter((frame) => frame["type"] === "turn-targets") as unknown as TurnTargets[];
}

let dir: string;
let services: NodeServices;
let speech: ScriptedSpeech;
let gateway: VoiceGateway;
let server: Server;
let url: string;
let page: Page | undefined;
let answered: Parameters<NonNullable<VoiceGatewayOptions["answer"]>>[0][];
let counter = 0;

const ITEMS: Placed[] = [["sea", "Ảnh biển", 0], ["hill", "Ảnh núi", 400], ["plan", "Kế hoạch", 800]];
const snapshot = (items: readonly Placed[] = ITEMS, more: Partial<TurnSnapshot> = {}): TurnSnapshot => ({
  v: 1, clientId: "page_1", surface: "canvas", sceneId: null, sceneRevision: null, settled: true, selection: [], focus: null, recent: [], pinned: [],
  things: items.map(([id, label, x]) => ({ ref: `item:sitem_${id}`, kind: "item", label, itemId: `sitem_${id}` as never, revision: null, rect: { x, y: 0, width: 300, height: 200 } })),
  ...more,
});

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<GatewayResponse> {
  return handleRequest({ services }, { method, path, query: {}, headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers }, body: body === undefined ? "" : JSON.stringify(body) });
}
async function change(commands: Frame[]): Promise<void> {
  const { workspace, scene } = workspaceViewSchema.parse((await call("GET", "/workspace")).body);
  const response = await call("POST", `/workspace/scenes/${workspace.defaultSceneId}/commands`, { v: 1, clientId: "client_1", after: scene.cursor, commands: commands.map((command) => ({ v: 1, commandId: `cmd_${String((counter += 1))}`, base: scene.cursor, ...command })) });
  expect((response.body as { outcomes: { status: string }[] }).outcomes.map((outcome) => outcome.status)).toEqual(commands.map(() => "applied"));
}

async function open(shown = snapshot(), offer = true): Promise<Page> {
  page = new Page(url, services.runtime.identity.localToken, shown, offer);
  await page.ready;
  return page;
}
/** The node has counted everything the page sent. */
const heard = (on: Page): Promise<void> => vi.waitFor(() => expect(speech.heard).toBe(on.sent));
/** Speech starts now, and the page has said what it was showing. */
async function begin(on: Page): Promise<void> {
  on.audio();
  await heard(on);
  const before = on.asked.length;
  speech.edge("start");
  await vi.waitFor(() => expect(on.asked).toHaveLength(before + 1));
}
async function finish(on: Page, text: string): Promise<void> {
  on.audio();
  await heard(on);
  speech.edge("end");
  speech.final(text);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-voice-scene-"));
  services = bootNodeServices({ dataDir: dir, label: "voice scene test node" });
  createConversation(services.runtime.db, { conversationId: TALK, homeNodeId: services.runtime.identity.nodeId, title: "voice", at: "2026-12-01T09:00:00.000Z" as never });
  await change(ITEMS.map(([id, title, x]) => ({ type: "item.add", itemId: `sitem_${id}`, title, target: { kind: "note" }, note: title, position: { x, y: 0 }, size: { width: 300, height: 200 } })));
  speech = new ScriptedSpeech();
  answered = [];
  server = createServer();
  gateway = attachVoiceGateway({
    server, services, credential: () => "scripted", createAdapter: () => speech,
    meantBySentence: (input) => meantAloud(services, input),
    answer: (input) => {
      answered.push(input);
      return Promise.resolve({ reply: "Xong.", recordedMessages: 2 });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/voice`;
});
afterEach(async () => {
  page?.ws.terminate();
  page = undefined;
  await gateway.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  services.runtime.close();
  await removeTestDirectory(dir);
});

describe("a sentence spoken about what is on the screen", () => {
  it.each([false, true])("asks when speech started on two different layouts before the first words arrived (late scenes: %s)", async (late) => {
    const on = await open();
    on.holdScenes = late;
    await begin(on);
    speech.edge("end");
    on.shown = snapshot([["plan", "Kế hoạch", 0], ["hill", "Ảnh núi", 400], ["sea", "Ảnh biển", 800]]);
    await begin(on);
    await finish(on, "Xóa cái bên trái");
    for (const answer of on.held.reverse()) on.send(answer);
    await vi.waitFor(() => expect(on.marks()).toMatchObject([{ state: "asking" }]));
    expect(on.intents()).toEqual([]);
    expect(answered).toEqual([]);
    on.holdScenes = false;
    await begin(on);
    await finish(on, "Ảnh biển");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
  });

  it("still acts when both starts identify the same thing and only the neighbours moved", async () => {
    const on = await open();
    await begin(on);
    speech.edge("end");
    on.shown = snapshot([["sea", "Ảnh biển", 0], ["plan", "Kế hoạch", 400], ["hill", "Ảnh núi", 800]]);
    await begin(on);
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
    expect(answered).toEqual([]);
  });

  it("asks when a ninth start displaced a possible first screen, then clears the uncertainty on the next sentence", async () => {
    const on = await open();
    await begin(on);
    on.shown = snapshot([["hill", "Ảnh núi", 0], ["sea", "Ảnh biển", 400], ["plan", "Kế hoạch", 800]]);
    for (let count = 1; count < 9; count++) {
      speech.edge("end");
      await begin(on);
    }
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(on.marks()).toHaveLength(1));
    expect(on.intents()).toEqual([]);
    expect(on.marks()[0]?.state).toBe("asking");
    expect(answered).toEqual([]);

    await begin(on);
    await finish(on, "Xóa cái bên phải");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_plan"] }]));
  });

  it("asks when an earlier start has no usable snapshot", async () => {
    const on = await open();
    on.holdScenes = true;
    await begin(on);
    speech.edge("end");
    on.holdScenes = false;
    await begin(on);
    await finish(on, "Xóa cái bên trái");
    on.send({ ...on.held[0], snapshot: null });
    await vi.waitFor(() => expect(on.marks()).toMatchObject([{ state: "asking" }]));
    expect(on.intents()).toEqual([]);
    expect(answered).toEqual([]);
  });

  it("does not let a late untimed answer fill the snapshot of a newly timed start", async () => {
    const on = await open();
    on.holdScenes = true;
    on.audio();
    await heard(on);
    speech.words("Xóa cái bên trái");
    await vi.waitFor(() => expect(on.asked).toEqual([null]));
    on.shown = snapshot([["plan", "Kế hoạch", 0], ["hill", "Ảnh núi", 400], ["sea", "Ảnh biển", 800]]);
    speech.edge("start");
    await vi.waitFor(() => expect(on.asked).toEqual([null, CHUNK]));
    for (const answer of on.held) on.send(answer);
    speech.edge("end");
    speech.words("", true);
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_plan"] }]));
    expect(answered).toEqual([]);
  });

  it("asks when the same target changed revision between speech starts", async () => {
    const on = await open();
    on.shown.things[0]!.revision = 1;
    await begin(on);
    speech.edge("end");
    on.shown = snapshot();
    on.shown.things[0]!.revision = 2;
    await begin(on);
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(on.marks()).toMatchObject([{ state: "asking" }]));
    expect(on.intents()).toEqual([]);
    expect(answered).toEqual([]);
  });

  it("means what stood there when it began, whatever stands there by the time the words are known", async () => {
    const on = await open();
    await begin(on);
    on.shown = snapshot([["plan", "Kế hoạch", 0], ["hill", "Ảnh núi", 400], ["sea", "Ảnh biển", 800]]);
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
    expect(on.marks()).toMatchObject([{ state: "found", targets: [{ ref: "item:sitem_sea", why: "place" }] }]);
    expect(answered).toEqual([]);
  });

  it("takes back what it did when it is corrected, and does what was meant", async () => {
    const on = await open();
    await begin(on);
    await finish(on, "Ờ, xóa giúp mình ảnh biển đi");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"], canvasTitle: "Ảnh biển" }]));
    on.shown = snapshot(ITEMS.slice(1));
    await begin(on);
    await finish(on, "À nhầm, ảnh núi.");
    await vi.waitFor(() => expect(on.intents().slice(1)).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_hill"], canvasInstead: true }]));
    await begin(on);
    await finish(on, "Hoàn tác đi");
    await vi.waitFor(() => expect(on.intents().slice(2)).toEqual([{ kind: "canvas.undo" }]));
    expect(answered).toEqual([]);
  });

  it("needs no name for the canvas while it is what they look at", async () => {
    const on = await open();
    await begin(on);
    await finish(on, "Hoàn tác giúp mình.");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.undo" }]));
    await begin(on);
    await finish(on, "Zoom out a bit.");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.undo" }, { kind: "canvas.view", canvasView: "out" }]));
    expect(answered).toEqual([]);
  });

  it("does nothing for words that are still being written down, and nothing twice", async () => {
    const on = await open();
    await begin(on);
    speech.words("Xóa cái bên trái");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect([on.intents(), on.said(), on.frames.filter((frame) => frame["type"] === "turn-presses-ask")]).toEqual([[], [], []]);
    speech.edge("end");
    speech.words("", true);
    await vi.waitFor(() => expect(on.intents()).toHaveLength(1));
    speech.words("", true);
    // The same words again, with nothing that began with them: the page now shows nothing.
    on.shown = snapshot([]);
    speech.final("Xóa cái bên trái");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(on.intents()).toHaveLength(1);
  });

  it("asks once about one that was removed while they spoke, and finishes with the answer", async () => {
    const on = await open();
    await begin(on);
    await change([{ type: "item.remove", itemId: "sitem_sea" }]);
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(on.said()).toHaveLength(1));
    expect(on.said()[0]).toContain("Ảnh biển");
    expect(on.intents()).toEqual([]);
    on.shown = snapshot(ITEMS.slice(1));
    await begin(on);
    await finish(on, "cái bên phải");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_plan"] }]));
    expect(answered).toEqual([]);
  });

  it("joins presses on two things, though the pointer ends over a third and the words come late", async () => {
    const on = await open(snapshot(ITEMS, { focus: "item:sitem_plan" }));
    await begin(on);
    on.press("sea");
    on.press("hill");
    on.audio(2);
    await heard(on);
    speech.edge("end");
    // Long after the sentence, before its words are known.
    on.audio(10);
    on.press("plan");
    await heard(on);
    speech.final("So sánh cái này với cái kia");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(JSON.parse(answered[0]?.pointed?.data() ?? "")).toMatchObject({ pointedAt: [{ name: "Ảnh biển", chosenBecause: "pressed" }, { name: "Ảnh núi" }] });
    // Both are notes, so a tool that hands files on is told their names and given nothing.
    expect(answered[0]?.pointed?.things()).toEqual([{ label: "Ảnh biển" }, { label: "Ảnh núi" }]);
    // The mark reaches the page over its socket, which can be after the model has been asked.
    await vi.waitFor(() => expect(on.marks()[0]?.targets.map((target) => target.ref)).toEqual(["item:sitem_sea", "item:sitem_hill"]));
  });

  it.each([
    ["has no time", (on: Page) => on.press("sea", { since: null, through: null })],
    ["claims a time beyond the audio", (on: Page) => on.press("sea", { since: on.sent + 90_000, through: on.sent + 90_001 })],
    ["arrives after one pressed later", (on: Page) => {
      const since = on.sent;
      on.audio();
      const mark = { type: "turn-press", version: 1, clientId: "page_1", since, through: on.sent, label: "" };
      on.send({ ...mark, sequence: 2, ref: "item:sitem_hill" });
      on.send({ ...mark, sequence: 1, ref: "item:sitem_sea" });
      on.sequence = 2;
    }],
    ["never arrives", (on: Page) => void (on.sequence += 1)],
  ])("asks instead of guessing when a press %s", async (_, press) => {
    const on = await open(snapshot(ITEMS, { selection: ["item:sitem_plan"] }));
    await begin(on);
    press(on);
    await finish(on, "Xóa cái này");
    await vi.waitFor(() => expect(on.said()).toHaveLength(1));
    expect(on.marks()).toMatchObject([{ state: "asking" }]);
    expect(on.intents()).toEqual([]);
  });

  it.each([1, 2])("checks the entire press interval crossing speech onset when the receipt says sequence %i", async (sequence) => {
    const on = await open(snapshot(ITEMS, { selection: ["item:sitem_sea"] }));
    await begin(on);
    on.sequence = sequence - 1;
    on.press("hill", { since: CHUNK - 1 });
    await finish(on, "Xóa cái này");
    await vi.waitFor(() => expect(on.marks()).toHaveLength(1));
    if (sequence === 1) {
      await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_hill"] }]));
    } else {
      expect(on.intents()).toEqual([]);
      expect(on.marks()[0]?.state).toBe("asking");
    }
    expect(answered).toEqual([]);
  });

  it("never joins a press or a screen that belongs to another window", async () => {
    const on = await open(snapshot(ITEMS, { selection: ["item:sitem_plan"] }));
    await begin(on);
    on.send({ type: "turn-press", version: 1, clientId: "page_2", sequence: 1, since: on.sent, through: on.sent, ref: "item:sitem_sea", label: "" });
    await finish(on, "Xóa cái này");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ canvasItemIds: ["sitem_plan"] }]));
    on.shown = { ...snapshot(), clientId: "page_2" };
    await begin(on);
    await finish(on, "Xóa cái bên trái");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(answered[0]?.pointed).toBeUndefined();
  });

  it("forgets what was seen when the microphone is muted", async () => {
    const on = await open();
    await begin(on);
    on.send({ type: "mute", muted: true });
    on.send({ type: "mute", muted: false });
    on.shown = snapshot([["hill", "Ảnh núi", 0]]);
    on.audio();
    await heard(on);
    speech.final("Xóa cái bên trái");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ canvasItemIds: ["sitem_hill"] }]));
    expect(on.asked).toEqual([CHUNK, null]);
  });

  it("is about what was open when it began, though something else is opened while they speak", async () => {
    const on = await open(snapshot(ITEMS, { focus: "item:sitem_sea" }));
    await begin(on);
    on.shown = snapshot(ITEMS, { focus: "item:sitem_plan", recent: ["item:sitem_sea"], selection: ["item:sitem_hill"] });
    await finish(on, "Xóa cái này");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
    expect(on.marks()).toMatchObject([{ targets: [{ ref: "item:sitem_sea", why: "open" }] }]);
    // The next sentence is about what is open by then.
    await begin(on);
    await finish(on, "Tóm tắt cái này");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(JSON.parse(answered[0]?.pointed?.data() ?? "")).toMatchObject({ pointedAt: [{ name: "Ảnh núi", chosenBecause: "selected" }] });
  });

  it("does not outlive its connection: what was pressed before it broke, and its late words, do nothing in the next one", async () => {
    const before = await open(snapshot(ITEMS, { selection: ["item:sitem_plan"] }));
    const lost = speech;
    await begin(before);
    before.press("sea");
    await heard(before);
    speech = new ScriptedSpeech();
    before.ws.terminate();

    const on = await open(snapshot(ITEMS, { selection: ["item:sitem_plan"] }));
    lost.edge("end");
    lost.final("Xóa cái này");
    await begin(on);
    // The first press of a new connection is number one again, and counts from its own audio.
    on.press("hill");
    await finish(on, "Xóa cái này");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_hill"] }]));
    await begin(on);
    await finish(on, "Tóm tắt cái này");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(JSON.parse(answered[0]?.pointed?.data() ?? "")).toMatchObject({ pointedAt: [{ name: "Kế hoạch", chosenBecause: "selected" }] });
    expect(on.intents()).toHaveLength(1);
    expect(before.intents()).toEqual([]);
  });

  it("starts over when the connection breaks between a question and its answer, and still does it once", async () => {
    const before = await open(snapshot([["sea", "Ảnh biển", 0], ["hill", "Ảnh núi", 10], ["plan", "Kế hoạch", 800]]));
    await begin(before);
    await finish(before, "Xóa cái bên trái");
    await vi.waitFor(() => expect(before.said()).toHaveLength(1));
    speech = new ScriptedSpeech();
    before.ws.terminate();
    const on = await open();
    await begin(on);
    await finish(on, "ảnh núi");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ canvasItemIds: ["sitem_hill"] }]));
    await begin(on);
    await finish(on, "ảnh núi");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(on.intents()).toHaveLength(1);
  });

  it("asks nothing of a page that cannot answer", async () => {
    const on = await open(snapshot(), false);
    on.audio();
    await heard(on);
    speech.edge("start");
    speech.final("Xóa cái bên trái");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(on.frames.filter((frame) => String(frame["type"]).startsWith("turn-"))).toEqual([]);
  });

  it("brings the pictures just taken, and gives Clark the sentence with the reason when that is not allowed", async () => {
    const on = await open();
    await begin(on);
    await finish(on, "So sánh hai ảnh vừa chụp giúp tôi");
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(on.frames.find((frame) => frame["type"] === "turn-captures-ask")).toMatchObject({ count: 2 });
    expect(answered[0]).toMatchObject({ text: "So sánh hai ảnh vừa chụp giúp tôi" });
    expect(answered[0]?.pointed?.data()).toContain("chưa được phép");

    await begin(on);
    await finish(on, "Đừng gửi ảnh vừa chụp");
    await vi.waitFor(() => expect(answered).toHaveLength(2));
    expect(on.frames.filter((frame) => frame["type"] === "turn-captures-ask"), "nothing is looked for").toHaveLength(1);
    answered.length = 0;

    const upload = await call("POST", "/attachments", { filename: "a.txt", conversationId: TALK, mime: "text/plain", contentBase64: Buffer.from("a").toString("base64") });
    const { attachmentId } = (upload.body as { attachmentRef: { attachmentId: string } }).attachmentRef;
    on.captures = { attachmentIds: [attachmentId], refused: null };
    await begin(on);
    await finish(on, "Đọc giúp tôi ảnh vừa chụp");
    await vi.waitFor(() => expect(answered[0]?.attachmentRefs).toMatchObject([{ attachmentId }]));
  });

  it("asks which pictures were meant when no name says, shows them, and brings the one that is answered", async () => {
    const files: string[] = [];
    for (const name of ["shot-1.txt", "shot-2.txt"]) {
      const { body } = await call("POST", "/attachments", { filename: name, conversationId: TALK, mime: "text/plain", contentBase64: Buffer.from(name).toString("base64") });
      files.push((body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId);
    }
    const on = await open();
    on.captures = { attachmentIds: files, refused: "unsure" };
    await begin(on);
    await finish(on, "So sánh mấy ảnh trang giá vừa chụp");
    await vi.waitFor(() => expect(on.said().join(" ")).toContain("“trang giá”"));
    expect(on.frames.find((frame) => frame["type"] === "turn-captures-ask")).toMatchObject({ count: null, about: "trang giá" });
    expect(answered).toEqual([]);
    expect(JSON.stringify((await call("GET", `/conversations/${TALK}/timeline`)).body)).toContain(files[1]);

    await begin(on);
    await finish(on, "Số 2");
    await vi.waitFor(() => expect(answered[0]?.attachmentRefs).toMatchObject([{ attachmentId: files[1] }]));
    expect(answered[0]?.pointed?.data()).toContain("So sánh mấy ảnh trang giá vừa chụp");
  });
});

const NUMBERS = { lensId: "lens_0123456789", undoable: false, chosen: [], entries: ITEMS.map(([id], index) => ({ number: index + 1, ref: `item:sitem_${id}`, stands: id !== "hill" })) };
const numbered = (more: Partial<TurnSnapshot> = {}): TurnSnapshot => snapshot(ITEMS, { lens: NUMBERS as unknown as NonNullable<TurnSnapshot["lens"]>, ...more });

describe("a sentence spoken while there are numbers on the screen", () => {
  it("asks when the numbers were reassigned during a pause before any words were known", async () => {
    const on = await open(numbered());
    await begin(on);
    speech.edge("end");
    const moved = { ...NUMBERS, lensId: "lens_9876543210", entries: [...NUMBERS.entries].reverse().map(({ ref }, index) => ({ number: index + 1, ref, stands: true })) };
    on.shown = numbered({ lens: moved as unknown as NonNullable<TurnSnapshot["lens"]> });
    await begin(on);
    await finish(on, "xóa số 1");
    await vi.waitFor(() => expect(on.marks()).toMatchObject([{ state: "asking" }]));
    expect(on.intents()).toEqual([]);
    expect(answered).toEqual([]);
    await begin(on);
    await finish(on, "Ảnh biển");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
    expect(answered).toEqual([]);
  });

  it("chooses by the numbers that were up when it began", async () => {
    const on = await open(numbered());
    await begin(on);
    on.shown = snapshot();
    await finish(on, "số 1 với số 3");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "lens.choose", lensId: "lens_0123456789", lensNumbers: [1, 3] }]));
    expect(on.marks(), "nothing was done with them, so nothing is marked").toEqual([]);
    expect(answered).toEqual([]);
  });

  it("does nothing while the numbers are still being said, and asks about one that no longer stands", async () => {
    const on = await open(numbered());
    await begin(on);
    speech.words("xóa số 2");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect([on.intents(), on.said()]).toEqual([[], []]);
    speech.edge("end");
    speech.words("", true);
    await vi.waitFor(() => expect(on.said().join(" ")).toContain("Số 2 không còn chỉ đúng mục lúc đầu nữa"));
    expect(on.intents()).toEqual([]);
    await begin(on);
    await finish(on, "xóa số 3");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_plan"] }]));
    expect(on.marks()).toMatchObject([{ state: "found", targets: [{ ref: "item:sitem_plan", why: "numbered" }] }]);
  });

  it("means the numbers that were up as it began, though others are put up while they speak", async () => {
    const on = await open(numbered());
    await begin(on);
    const moved = { ...NUMBERS, lensId: "lens_9876543210", entries: [...NUMBERS.entries].reverse().map(({ ref }, index) => ({ number: index + 1, ref, stands: true })) };
    on.shown = numbered({ lens: moved as unknown as NonNullable<TurnSnapshot["lens"]> });
    await finish(on, "xóa số 1");
    await vi.waitFor(() => expect(on.intents()).toMatchObject([{ kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }]));
  });

  it("leaves a number to Clark when there are none on the screen", async () => {
    const on = await open();
    await begin(on);
    await finish(on, "số 1 với số 3");
    await vi.waitFor(() => expect(answered.map((input) => input.text)).toEqual(["số 1 với số 3"]));
    expect(on.intents()).toEqual([]);
  });
});

describe("the same sentence typed", () => {
  const type = async (text: string, shown: TurnSnapshot | undefined): Promise<Frame> => {
    const response = await call("POST", `/conversations/${TALK}/messages`, { text, ...(shown && { turnScene: { version: 1, snapshot: shown, captures: null } }) }, { [COMPOSER_SURFACE_HEADER]: "composer" });
    return response.body as Frame;
  };

  it("comes to the same action, and to the same question", async () => {
    expect(await type("xóa cái bên trái", snapshot())).toMatchObject({ appIntent: { kind: "intent", intent: { kind: "canvas.remove", canvasItemIds: ["sitem_sea"] } }, turnTargets: { state: "found" } });
    const stacked = snapshot([["sea", "Ảnh biển", 0], ["hill", "Ảnh núi", 0]]);
    const asked = await type("xóa cái bên trái", stacked);
    expect(asked).toMatchObject({ turnTargets: { state: "asking", targets: [{ ref: "item:sitem_sea" }, { ref: "item:sitem_hill" }] } });
    expect(asked["appIntent"]).toBeUndefined();
    expect(await type("số 2", undefined)).toMatchObject({ appIntent: { intent: { kind: "canvas.remove", canvasItemIds: ["sitem_hill"] } } });
  });

  it("is found by its name, corrected and taken back the same way, and a program that says so takes nothing back", async () => {
    expect(await type("delete ảnh biển please", snapshot())).toMatchObject({ appIntent: { intent: { kind: "canvas.remove", canvasItemIds: ["sitem_sea"] }, readBack: expect.stringContaining("“Ảnh biển”") } });
    expect(await type("no, ảnh núi", snapshot(ITEMS.slice(1)))).toMatchObject({ appIntent: { intent: { canvasItemIds: ["sitem_hill"], canvasInstead: true }, readBack: expect.stringMatching(/^(?:Undoing that|Tui hoàn tác việc vừa rồi)\. .*“Ảnh núi”/u) } });
    const program = await call("POST", `/conversations/${TALK}/messages`, { text: "undo" });
    expect((program.body as Frame)["appIntent"]).toBeUndefined();
    expect(await type("hoàn tác", undefined)).toMatchObject({ appIntent: { intent: { kind: "canvas.undo" } } });
  });

  it("chooses by the numbers that are up, and a program that says a number chooses nothing", async () => {
    expect(await type("đánh số lên", undefined)).toMatchObject({ appIntent: { intent: { kind: "lens.open" } } });
    expect(await type("tất cả trừ số 3", numbered())).toMatchObject({ appIntent: { intent: { kind: "lens.choose", lensNumbers: [1] } } });
    const response = await call("POST", `/conversations/${TALK}/messages`, { text: "số 1", turnScene: { version: 1, snapshot: numbered(), captures: null } });
    expect((response.body as Frame)["appIntent"]).toBeUndefined();
  });
});
