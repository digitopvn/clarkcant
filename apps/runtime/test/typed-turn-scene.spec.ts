import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TURN_SCENE_VERSION, WORKSPACE_LIMITS, workspaceViewSchema, type TurnSceneSent, type TurnSnapshot } from "@clarkcant/contracts";
import { allRows, createConversation } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayResponse } from "../src/gateway.ts";
import { answerSpokenQuestion } from "../src/bootstrap/voice-bootstrap.ts";
import { createQuestion } from "../src/interactions.ts";
import { listMemories, rememberMemory } from "../src/memory.ts";
import { interactionDepsFor } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { canvasFixtureReply } from "../src/test-support/fixture-canvas.ts";

/** A typed sentence that points at the screen it was sent from, through the routes the composer uses. */

const TALK = "conv_typed";
const AT = "2026-12-01T09:00:00.000Z";
let dir: string;
let services: NodeServices;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-typed-scene-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "typed scene test node" });
  createConversation(services.runtime.db, { conversationId: TALK, homeNodeId: services.runtime.identity.nodeId, at: AT as never, title: "Kế hoạch mở quán" });
});
afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-clarkcant-surface": "composer" }): Promise<GatewayResponse> =>
  handleRequest({ services, now: () => AT as never }, {
    method, path, query: {}, headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers }, body: body === undefined ? "" : JSON.stringify(body),
  });

async function canvas(...places: readonly (readonly [id: string, title: string, x: number, y: number])[]): Promise<TurnSnapshot> {
  const { scene } = workspaceViewSchema.parse((await call("GET", "/workspace")).body);
  const commands = places.map(([id, title, x, y], index) => ({
    v: 1, commandId: `cmd_typed${String(index)}`, base: scene.cursor, type: "item.add", itemId: `sitem_${id}`, target: { kind: "note" }, title, note: title, position: { x, y }, size: { width: 240, height: 160 },
  }));
  for (let from = 0; from < commands.length; from += WORKSPACE_LIMITS.commandsPerRequest) {
    const sent = await call("POST", `/workspace/scenes/${scene.sceneId}/commands`, { v: 1, clientId: "client_page", after: scene.cursor, commands: commands.slice(from, from + WORKSPACE_LIMITS.commandsPerRequest) });
    expect(sent.status).toBe(200);
  }
  return {
    v: TURN_SCENE_VERSION, clientId: "client_page", surface: "canvas", sceneId: scene.sceneId, sceneRevision: scene.revision, settled: true,
    things: places.map(([id, title, x, y]) => ({ ref: `item:sitem_${id}`, kind: "item", label: title, itemId: `sitem_${id}`, revision: 1, rect: { x, y, width: 240, height: 160 } })) as TurnSnapshot["things"],
    selection: [], focus: null, recent: [], pinned: [],
  };
}

/** Sends as the composer does and reads the events it gets back. */
async function type(text: string, snapshot?: TurnSnapshot, over: Partial<Omit<TurnSceneSent, "candidates">> & { candidates?: string[] } = {}, headers?: Record<string, string>): Promise<Record<string, Record<string, unknown>>> {
  const response = await call("POST", `/conversations/${TALK}/messages/stream`, { text, ...(snapshot && { turnScene: { version: TURN_SCENE_VERSION, snapshot, captures: null, ...over } }) }, headers);
  expect(response.status).toBe(200);
  const events: Record<string, Record<string, unknown>> = {};
  await response.stream?.run(async (frame) => {
    const [, name, data] = /^event: (\S+)\ndata: (.*)$/m.exec(String(frame)) ?? [];
    if (name !== undefined) events[name] = JSON.parse(data ?? "{}") as Record<string, unknown>;
    // What the page does with something Clark asks of it: carry it out and say so.
    if (name === "host-control") services.hostControl.settle((events[name]?.["decision"] as { controlId: string }).controlId, { ran: true, say: "Xong." });
  });
  return events;
}

describe("a typed sentence that points at the screen", () => {
  it("becomes the same typed action a click would, on the thing that was there", async () => {
    const snapshot = await canvas(["budget", "Ngân sách", 0, 0], ["photos", "Ảnh quán", 600, 0]);
    const events = await type("xóa cái bên trái", snapshot);
    expect(events["turn-targets"]).toEqual({ state: "found", targets: [{ ref: "item:sitem_budget", label: "Ngân sách", why: "place" }] });
    expect(events["done"]?.["appIntent"]).toMatchObject({ kind: "intent", intent: { kind: "canvas.remove", canvasItemIds: ["sitem_budget"] } });
  });

  it("needs no name for the canvas while it is in front of the person, and does nothing to it from the chat", async () => {
    services.conductor.respondWithModel = async () => ({ text: "Ý bạn là sao?", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 });
    const snapshot = await canvas(["budget", "Ngân sách", 0, 0]);
    for (const [text, intent] of [
      ["hoàn tác", { kind: "canvas.undo" }], ["undo that please", { kind: "canvas.undo" }], ["thu nhỏ lại", { kind: "canvas.view", canvasView: "out" }],
      ["cuộn sang phải", { kind: "canvas.view", canvasView: "right" }], ["sắp xếp lại các mục", { kind: "canvas.arrange" }], ["tách nhóm", { kind: "canvas.ungroup" }],
    ] as const) {
      expect((await type(text, snapshot))["done"]?.["appIntent"], text).toMatchObject({ kind: "intent", intent });
      expect((await type(text, { ...snapshot, surface: "chat" }))["done"]?.["appIntent"], `${text}, in the chat`).not.toMatchObject({ kind: "intent" });
    }
  });

  it("goes to the one thing on the canvas that a name can only mean, though it is out of sight, and gives Clark the rest", async () => {
    services.conductor.respondWithModel = async () => ({ text: "Để tôi xem.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 });
    const snapshot = await canvas(["budget", "Ngân sách quý 4", 0, 0], ["guests", "Khách mời khai trương", 9000, 0], ["ideas", "Opening ideas", 0, 9000]);
    const looking = { ...snapshot, things: snapshot.things.slice(0, 1) };
    for (const [text, it] of [["mở ghi chú khách mời", { canvasItemId: "sitem_guests" }], ["take me to the opening ideas", { canvasQuery: "the opening ideas" }], ["phóng to ngân sách quý 4", { canvasItemId: "sitem_budget" }]] as const) {
      expect((await type(text, looking))["done"]?.["appIntent"], text).toMatchObject({ kind: "intent", intent: { kind: "canvas.focus", ...it } });
      expect((await type(text, { ...looking, surface: "chat" }))["done"]?.["appIntent"], `${text}, in the chat`).toBeUndefined();
    }
    for (const text of ["mở ghi chú", "mở báo giá Việt Đức", "phóng to phần doanh thu"]) expect((await type(text, looking))["done"]?.["appIntent"], text).toBeUndefined();
  });

  it("removes, chooses and groups what is called by its name or its kind, and nothing when no single thing has that name", async () => {
    services.conductor.respondWithModel = async () => ({ text: "Để tôi xem.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 });
    const many = Array.from({ length: 70 }, (_, at) => [`n${String(at)}`, `Ghi chú ${String(at + 1)}`, at * 300, 0] as const);
    const snapshot = await canvas(["pay", "Bảng lương", 0, 900], ["cost", "Bảng chi phí", 9000, 900], ...many);
    const looking = { ...snapshot, things: snapshot.things.slice(0, 1) };
    const did = async (text: string, over: Partial<TurnSnapshot> = {}): Promise<unknown> => (await type(text, { ...looking, ...over }))["done"]?.["appIntent"];
    expect(await did("xóa bảng chi phí")).toMatchObject({ intent: { kind: "canvas.remove", canvasItemIds: ["sitem_cost"] } });
    expect(await did("chọn tất cả")).toMatchObject({ intent: { kind: "canvas.select" } });
    expect(((await did("select all the notes")) as { intent: { canvasItemIds: string[] } }).intent.canvasItemIds).toHaveLength(72);
    for (const text of ["xóa bảng", "xóa bảng lương rồi gửi cho chị Hà", "xóa hết", "xóa bảng doanh thu"]) expect(await did(text), text).toBeUndefined();
    expect(await did("xóa bảng chi phí", { surface: "chat" }), "in the chat").toBeUndefined();
  });

  it("takes a note about something for the one on the canvas in front, and for what Clark remembers only when none is there", async () => {
    const { runtime: { db, identity }, conductor } = services;
    const memory = { db, now: conductor.now, newId: conductor.newId };
    rememberMemory(memory, { principalId: identity.ownerPrincipalId, conversationId: TALK, kind: "preference", scope: "node", text: "Khách mời khai trương ăn chay" });
    const kept = () => listMemories(memory, identity.ownerPrincipalId).length;
    const both = await canvas(["guests", "Khách mời khai trương", 0, 0], ["trip", "Trip to Hue", 9000, 0]);
    const snapshot = { ...both, things: both.things.slice(0, 1) };
    for (const [text, id] of [["xóa ghi chú về khách mời", "sitem_guests"], ["xoa ghi chu ve khach moi", "sitem_guests"], ["delete the note about the trip", "sitem_trip"]] as const) {
      expect((await type(text, snapshot))["done"]?.["appIntent"], text).toMatchObject({ intent: { kind: "canvas.remove", canvasItemIds: [id] } });
    }
    expect(kept()).toBe(1);
    expect((await type("xóa ghi nhớ về khách mời khai trương", snapshot))["done"]?.["appIntent"]).toBeUndefined();
    expect(kept(), "what it remembers is asked for by its own word").toBe(0);
  });

  it("asks once when two fit, does nothing meanwhile, and takes a number for the answer", async () => {
    const snapshot = await canvas(["first", "Bảng giá", 0, 0], ["second", "Bảng ca", 0, 300], ["photos", "Ảnh quán", 600, 0]);
    const asked = await type("xóa cái bên trái", snapshot);
    expect(asked["turn-targets"]).toMatchObject({ state: "asking", targets: [{ ref: "item:sitem_first" }, { ref: "item:sitem_second" }] });
    expect(asked["done"]).not.toHaveProperty("appIntent");
    const answered = await type("số 2");
    expect(answered["done"]?.["appIntent"]).toMatchObject({ intent: { kind: "canvas.remove", canvasItemIds: ["sitem_second"] } });
  });

  it("still gives Clark the sentence when the pictures just taken could not be brought, with the reason beside it", async () => {
    const asked: { text: string; note: string; data: string }[] = [];
    services.conductor.respondWithModel = async (input) => {
      asked.push({ text: input.text, note: input.note ?? "", data: input.dataAtStart?.() ?? "" });
      return { text: "Tôi chưa xem được ảnh.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 };
    };
    const events = await type("so sánh hai ảnh vừa chụp", await canvas(), { captures: "off" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ text: "so sánh hai ảnh vừa chụp", note: expect.stringContaining("could not be brought") });
    expect(JSON.parse(asked[0]?.data ?? "{}")).toEqual({ picturesJustTaken: "not brought", why: expect.stringContaining("chưa được phép") });
    expect(events["done"]).not.toHaveProperty("appIntent");

    const both = await canvas(["budget", "Ngân sách", 0, 0], ["photos", "Ảnh quán", 600, 0]);
    await type("so sánh hai ảnh vừa chụp với cái bên trái", both, { captures: "none" });
    expect(JSON.parse(asked[1]?.data ?? "{}")).toMatchObject({ why: expect.stringContaining("không thấy ảnh nào"), pointedAt: [{ name: "Ngân sách" }] });
  });

  describe("when no name settles which pictures were meant", () => {
    const upload = async (filename: string, text: string): Promise<string> => {
      const contentBase64 = Buffer.from(text).toString("base64");
      const { body } = await call("POST", "/attachments", { filename, conversationId: TALK, mime: "text/plain", contentBase64 });
      return (body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
    };
    const messages = () => allRows<{ role: string; document: string }>(services.runtime.db, "SELECT role, document FROM messages WHERE conversation_id = ? ORDER BY sequence", TALK)
      .map(({ role, document }) => ({ role, blocks: (JSON.parse(document) as { blocks: { type: string; content?: string; attachment?: { attachmentId: string } }[] }).blocks }));
    const carried = (blocks: { attachment?: { attachmentId: string } }[] = []) => blocks.flatMap(({ attachment }) => attachment?.attachmentId ?? []);
    const asked: { text: string; note: string; data: string }[] = [];
    let candidates: string[];

    beforeEach(async () => {
      asked.length = 0;
      services.conductor.respondWithModel = async (input) => {
        asked.push({ text: input.text, note: input.note ?? "", data: input.dataAtStart?.() ?? "" });
        return { text: "Xong.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 };
      };
      candidates = [await upload("shot-1.txt", "one"), await upload("shot-2.txt", "two"), await upload("trang-gia-cu.txt", "three")];
    });
    const ask = async () => await type("so sánh mấy ảnh trang giá vừa chụp", await canvas(), { captures: "unsure", candidates });

    it("shows them with a number each, gives Clark none, and brings exactly the ones that are answered", async () => {
      const events = await ask();
      expect(asked, "no model was given the sentence or a picture").toEqual([]);
      expect(events["done"]).not.toHaveProperty("appIntent");
      const shown = messages().at(-1);
      expect(shown?.role).toBe("assistant");
      expect(shown?.blocks[0]?.content).toContain("“trang giá”");
      expect(shown?.blocks.slice(1).map((block) => block.content ?? block.attachment?.attachmentId)).toEqual(["Số 1", candidates[0], "Số 2", candidates[1], "Số 3", candidates[2]]);

      await type("số 1 và số 3");
      expect(asked).toHaveLength(1);
      expect(asked[0]?.note).toContain("exactly the ones they chose");
      expect(JSON.parse(asked[0]?.data ?? "{}")).toEqual({ request: "so sánh mấy ảnh trang giá vừa chụp", pictures: ["shot-1.txt", "trang-gia-cu.txt"] });
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual([candidates[0], candidates[2]]);
      // An answer counts once.
      await type("số 2");
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual([]);
    });

    it.each([["tất cả", 3], ["cả ba ảnh", 3], ["dùng ảnh thứ hai", 1], ["cái cuối cùng", 1], ["all of them", 3], ["the second one", 1], ["ảnh trang giá cũ", 1],
      ["hai cái đầu", 2], ["hai tấm cuối", 2], ["cả ba tấm", 3], ["tấm thứ hai", 1], ["the first two", 2]] as const)("understands the answer %s", async (answer, many) => {
      await ask();
      await type(answer);
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toHaveLength(many);
    });

    it.each(["thôi", "không", "số 7", "cả hai", "hôm nay thời tiết thế nào?"])("uses none after %s", async (answer) => {
      await ask();
      await type(answer);
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual([]);
      expect(asked.every(({ data }) => !data.includes("shot-1"))).toBe(true);
    });

    it("asks about a single one with yes or no", async () => {
      candidates = candidates.slice(0, 1);
      await ask();
      expect(messages().at(-1)?.blocks[0]?.content).toContain("Có phải ảnh này không?");
      await type("phải");
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual(candidates);
    });

    it.each(["không phải", "Không phải đâu ạ", "khong phai", "không phải ảnh này", "it's not this one", "no, not that one"])("takes “%s” for a no to a single one", async (answer) => {
      candidates = candidates.slice(0, 1);
      await ask();
      await type(answer);
      expect(messages().at(-1)?.blocks[0]?.content).toBe("Được, tôi không dùng ảnh nào cả.");
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual([]);
      expect(asked).toEqual([]);
    });

    it.each(["không phải à?", "Không phải, ảnh kia", "không phải ảnh này mà là ảnh hôm qua", "không phải lúc này"])("leaves “%s” to Clark, without the picture", async (answer) => {
      candidates = candidates.slice(0, 1);
      await ask();
      await type(answer);
      expect(carried(messages().findLast(({ role }) => role === "user")?.blocks)).toEqual([]);
      expect(asked).toHaveLength(1);
    });

    it("keeps what else the sentence pointed at, and says so when the pictures cannot be found", async () => {
      await type("so sánh ảnh trang giá vừa chụp với cái bên trái", await canvas(["budget", "Ngân sách", 0, 0], ["photos", "Ảnh quán", 600, 0]), { captures: "unsure", candidates });
      await type("số 2");
      expect(JSON.parse(asked[0]?.data ?? "{}")).toMatchObject({ pictures: ["shot-2.txt"], pointedAt: [{ name: "Ngân sách" }] });
      await type("so sánh mấy ảnh trang giá vừa chụp", await canvas(), { captures: "unsure", candidates: ["att_gone"] });
      expect(JSON.parse(asked[1]?.data ?? "{}")).toMatchObject({ picturesJustTaken: "not brought" });
    });
  });

  it("tells Clark what is selected without holding a remark to it, and holds a request to exactly that", async () => {
    const notes: string[] = [];
    services.conductor.respondWithModel = async (input) => {
      notes.push(input.note ?? "");
      expect(JSON.parse(input.dataAtStart?.() ?? "{}")).toMatchObject({ pointedAt: [{ name: "Ngân sách", chosenBecause: "selected" }] });
      return { text: "Ừ.", segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 };
    };
    const selected = { ...(await canvas(["budget", "Ngân sách", 0, 0], ["photos", "Ảnh quán", 600, 0])), selection: ["item:sitem_budget"] as TurnSnapshot["selection"] };
    await type("Cái này khó thật", selected);
    await type("Tóm tắt cái này thành ba ý", selected);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("does not limit");
    expect(notes[0]).not.toMatch(/use only/i);
    expect(notes[1]).toContain("use only those");
  });

  it("is only ever the person's: a program's message with a screen beside it does nothing to the canvas", async () => {
    const snapshot = await canvas(["budget", "Ngân sách", 0, 0], ["photos", "Ảnh quán", 600, 0]);
    const events = await type("xóa cái bên trái", snapshot, {}, {});
    expect(events["turn-targets"]).toBeUndefined();
    expect(events["done"] ?? {}).not.toHaveProperty("appIntent");
  });
});

describe("a request for the canvas that is Clark's to carry out", () => {
  const PERSONS = { "x-clarkcant-surface": "composer" };
  let said = "";
  /** Clark is scripted; the tool it calls and who it may do that for are the product's. */
  beforeEach(() => {
    services.conductor.respondWithModel = async (input) => {
      said = (await canvasFixtureReply({
        db: services.runtime.db, nodeId: services.runtime.identity.nodeId, principalId: input.principal.principalId, conversationId: input.conversationId, now: () => AT as never, newId: services.conductor.newId,
        onEvent: () => input.onEvent, channel: () => input.channel ?? "chat", personAsked: () => input.personAsked === true, hostControl: services.hostControl,
      }, input.text, input.dataAtStart?.() ?? "")) ?? "";
      return { text: said, segments: [], provider: "scripted", model: "scripted", elapsedMs: 1 };
    };
  });
  async function ask(text: string, snapshot?: TurnSnapshot, headers?: Record<string, string>): Promise<{ steps: unknown; said: string }> {
    const events = await type(text, snapshot, {}, headers);
    return { steps: (events["host-control"]?.["decision"] as { intent: { canvasSteps?: unknown } } | undefined)?.intent.canvasSteps, said };
  }

  it("does two things in one sentence, in order, each to the thing that was named, and says so once", async () => {
    const snapshot = await canvas(["prices", "Bảng giá", 0, 0], ["list", "Ghi chú họp", 600, 0], ["guests", "Khách mời", 1200, 0]);
    expect(await ask("mở bảng giá rồi xóa ghi chú họp", snapshot)).toEqual({
      steps: [{ do: "open", item: "sitem_prices" }, { do: "remove", items: ["sitem_list"] }],
      said: "Tôi đã mở bảng giá và xóa ghi chú họp. Nói “hoàn tác” để lấy lại.",
    });
    // The very next “hoàn tác” is about that, also from the chat.
    expect((await type("hoàn tác", { ...snapshot, surface: "chat" }))["done"]?.["appIntent"]).toMatchObject({ intent: { kind: "canvas.undo" } });
  });

  it("does neither of them while one of them could mean two things", async () => {
    const snapshot = await canvas(["prices", "Bảng giá", 0, 0], ["one", "Ghi chú họp", 600, 0], ["two", "Ghi chú mua sắm", 1200, 0]);
    const { steps, said } = await ask("mở bảng giá rồi xóa ghi chú", snapshot);
    expect(steps).toBeUndefined();
    expect(said).toMatch(/Bạn muốn nói thứ nào\?$/);
  });

  it("clears the canvas without a question, and says how many things and how to have them back", async () => {
    const snapshot = await canvas(["prices", "Bảng giá", 0, 0], ["list", "Ghi chú họp", 600, 0]);
    expect(await ask("Xóa hết mọi thứ trên canvas", snapshot)).toEqual({ steps: [{ do: "remove", items: ["sitem_prices", "sitem_list"] }], said: "Tôi đã dọn 2 thứ khỏi canvas. Nói “hoàn tác” để lấy lại." });
  });

  it("knows what “this” is for something the canvas has no words of its own for", async () => {
    const snapshot = await canvas(["prices", "Bảng giá", 0, 0], ["list", "Ghi chú họp", 600, 0]);
    const chosen = { ...snapshot, selection: ["item:sitem_prices"] as TurnSnapshot["selection"] };
    expect((await ask("đổi tên cái này thành Ngân sách", chosen)).steps).toEqual([{ do: "rename", item: "sitem_prices", name: "Ngân sách" }]);
  });

  it("carries on with it once the person answers which one was meant, and not when a program does", async () => {
    await canvas(["one", "Ghi chú họp", 0, 0], ["two", "Ghi chú mua sắm", 600, 0]);
    const scripted = services.conductor.respondWithModel;
    // Clark knows what it asked about, so the choice is enough to finish the request.
    services.conductor.respondWithModel = async (input) => (scripted as NonNullable<typeof scripted>)({ ...input, text: "xóa hết mọi thứ trên canvas" });
    const answer = async (headers?: Record<string, string>, asker: Record<string, string> | null = PERSONS): Promise<Record<string, unknown>> => {
      // What the turn that asks was sent, the way it arrives.
      if (asker !== null) await type("xóa ghi chú đi", undefined, {}, asker);
      const asked = createQuestion(interactionDepsFor(services, TALK), { question: "Bạn muốn xóa ghi chú nào?", kind: "single-choice", options: [{ id: "one", label: "Ghi chú họp" }, { id: "both", label: "Cả hai" }] });
      if (!asked.ok) throw new Error("test setup: the question was not created");
      const { status, body } = await call("POST", `/conversations/${TALK}/questions/${asked.interaction.questionId}/answer`, { optionIds: ["both"] }, headers);
      expect(status).toBe(200);
      return body as Record<string, unknown>;
    };
    expect(await answer()).toMatchObject({ hostControl: [{ kind: "intent", intent: { kind: "canvas.change", canvasSteps: [{ do: "remove", items: ["sitem_one", "sitem_two"] }] } }] });
    // Asked while carrying on from the person's own answer: still theirs.
    expect(await answer(undefined, null)).toHaveProperty("hostControl");
    // Nothing has run by the time Clark answers, and it does not say that it has.
    expect(said).toMatch(/chưa xác nhận được/);
    expect(await answer({ "x-clarkcant-surface": "mcp" })).not.toHaveProperty("hostControl");
  });

  it("hears from the screen that it was done when a clicked answer is read as a stream", async () => {
    await canvas(["one", "Ghi chú họp", 0, 0]);
    await type("xóa ghi chú đi");
    const asked = createQuestion(interactionDepsFor(services, TALK), { question: "Bạn chắc chứ?", kind: "confirm" });
    if (!asked.ok) throw new Error("test setup: the question was not created");
    const scripted = services.conductor.respondWithModel as NonNullable<typeof services.conductor.respondWithModel>;
    services.conductor.respondWithModel = async (input) => scripted({ ...input, text: "xóa hết mọi thứ trên canvas" });
    const response = await call("POST", `/conversations/${TALK}/questions/${asked.interaction.questionId}/answer`, { confirmed: true }, { ...PERSONS, accept: "text/event-stream" });
    const names: string[] = [];
    await response.stream?.run(async (frame) => {
      const [, name = "", data = "{}"] = /^event: (\S+)\ndata: (.*)$/m.exec(String(frame)) ?? [];
      names.push(name);
      // The page carries it out and says so while the turn is still going on.
      if (name === "host-control") services.hostControl.settle((JSON.parse(data) as { decision: { controlId: string } }).decision.controlId, { ran: true, say: "Xong." });
    });
    expect(names).toEqual(["host-control", "done"]);
    expect(said).not.toMatch(/chưa xác nhận được/);
  });

  it("does not take a yes to a question a program's request raised as the person asking for all of it", async () => {
    await canvas(["one", "Ghi chú họp", 0, 0]);
    await type("hỏi rồi xóa hết", undefined, {}, { "x-clarkcant-surface": "mcp" });
    const asked = createQuestion(interactionDepsFor(services, TALK), { question: "Tiếp tục chứ?", kind: "confirm" });
    if (!asked.ok) throw new Error("test setup: the question was not created");
    const scripted = services.conductor.respondWithModel as NonNullable<typeof services.conductor.respondWithModel>;
    services.conductor.respondWithModel = async (input) => scripted({ ...input, text: "xóa hết mọi thứ trên canvas" });
    const { body } = await call("POST", `/conversations/${TALK}/questions/${asked.interaction.questionId}/answer`, { confirmed: true }, PERSONS);
    expect(body).not.toHaveProperty("hostControl");
    expect(said).toMatch(/chưa thay đổi gì/);
  });

  it("carries on with it on the screen a spoken answer came from", async () => {
    await canvas(["one", "Ghi chú họp", 0, 0]);
    await type("xóa ghi chú đi");
    const asked = createQuestion(interactionDepsFor(services, TALK), { question: "Bạn chắc chứ?", kind: "confirm" });
    if (!asked.ok) throw new Error("test setup: the question was not created");
    const scripted = services.conductor.respondWithModel as NonNullable<typeof services.conductor.respondWithModel>;
    services.conductor.respondWithModel = async (input) => scripted({ ...input, text: "xóa hết mọi thứ trên canvas" });
    const sent: unknown[] = [];
    await answerSpokenQuestion(services, {
      conversationId: TALK as never, questionId: asked.interaction.questionId, confirmed: true, commandLimit: { forbidden: false },
      onAppIntent: (decision) => {
        sent.push(decision);
        services.hostControl.settle((decision as { controlId: string }).controlId, { ran: true, say: "Xong." });
      },
    });
    expect(sent).toMatchObject([{ intent: { kind: "canvas.change", canvasSteps: [{ do: "remove", items: ["sitem_one"] }] } }]);
  });

  it("changes nothing for a program, though it holds the same key", async () => {
    await canvas(["prices", "Bảng giá", 0, 0]);
    for (const headers of [{}, { "x-clarkcant-surface": "mcp" }, { "x-clarkcant-surface": "cli-api" }]) {
      expect(await ask("xóa hết mọi thứ trên canvas", undefined, headers as Record<string, string>)).toEqual({ steps: undefined, said: "Tôi chỉ đổi những gì trên canvas khi chính bạn nói với tôi ở đây, nên tôi chưa thay đổi gì cả." });
    }
  });
});
