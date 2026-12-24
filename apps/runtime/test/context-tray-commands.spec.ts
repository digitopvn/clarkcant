import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { messagesSince } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { SpokenTray } from "../src/spoken-tray.ts";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let conversationId: string;

const post = async (path: string, body: unknown) => {
  const response = await handleRequest(deps, {
    method: "POST",
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: response.body as Record<string, unknown> };
};
const type = (text: string, more: object = {}) => post(`/conversations/${conversationId}/messages`, { text, ...more });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-tray-"));
  services = bootNodeServices({ dataDir: dir, label: "tray node" });
  deps = { services, now: () => "2026-12-23T05:00:00.000Z" };
  conversationId = (await post("/conversations", { title: "tray" })).body["conversationId"] as string;
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a typed command about the context tray", () => {
  it("is decided from the count sent with the message, and leaves the attached file for the next one", async () => {
    const stored = await post("/attachments", {
      conversationId,
      filename: "notes.txt",
      mime: "text/plain",
      contentBase64: Buffer.from("notes").toString("base64"),
    });
    const { attachmentId } = (stored.body["attachmentRef"] ?? {}) as { attachmentId: string };

    const typed = await type("bỏ ảnh thứ hai", { trayItems: 4, attachmentIds: [attachmentId] });

    expect(typed.body).toMatchObject({
      appIntent: { kind: "intent", intent: { kind: "tray.remove", trayPosition: 2, trayThing: "picture" } },
    });
    const carried = messagesSince(services.runtime.db, conversationId, 0).flatMap(({ blocks }) => blocks.filter((block) => block.type === "attachment"));
    expect(carried).toEqual([]);
  });

  it("refuses a place that is not there and an unreadable count, and changes nothing", async () => {
    expect((await type("bỏ ảnh thứ hai", { trayItems: 1 })).body).toMatchObject({ appIntent: { kind: "refused" } });
    // A count that is not one is no count: the sentence is then read as if no tray were there.
    for (const trayItems of ["4", -1, 100, null]) {
      expect(JSON.stringify((await type("ghim ảnh đầu tiên", { trayItems })).body), String(trayItems)).not.toContain("tray.pin");
    }
  });

  it("reads several places in one sentence, and refuses them all when one is not there", async () => {
    expect((await type("bỏ ảnh 2 và 3", { trayItems: 4 })).body).toMatchObject({
      appIntent: { kind: "intent", readBack: expect.stringContaining("bỏ ảnh 2 và 3"), intent: { kind: "tray.remove", trayPositions: [2, 3], trayThing: "picture", trayNumbered: true } },
    });
    expect((await type("bỏ hết trừ ảnh đầu", { trayItems: 4 })).body).toMatchObject({
      appIntent: { kind: "intent", intent: { kind: "tray.remove", trayPositions: [1], trayExcept: "item" } },
    });
    expect((await type("bỏ ảnh 2 và 9", { trayItems: 4 })).body).toMatchObject({ appIntent: { kind: "refused" } });
    expect((await post("/app-intents", { kind: "tray.remove", trayPositions: [2, 3], source: "click", conversationId })).body).toMatchObject({
      decision: { kind: "intent", intent: { kind: "tray.remove", trayPositions: [2, 3] } },
    });
  });

  it("answers /tray like the sentence, and through /app-intents for a sentence typed during a reply", async () => {
    expect((await type("/tray remove 2", { trayItems: 4 })).body).toMatchObject({
      appIntent: { kind: "intent", intent: { kind: "tray.remove", trayPosition: 2, trayThing: "item" } },
    });
    expect((await type("/tray clear", { trayItems: 0 })).body).not.toHaveProperty("appIntent.intent");
    expect((await post("/app-intents", { text: "xoá hết", trayItems: 4, source: "chat", conversationId })).body).toMatchObject({
      decision: { kind: "intent", intent: { kind: "tray.clear" } },
    });
  });

  it("never lets a model change what it is shown", async () => {
    for (const source of ["agent", "voice-agent"]) {
      const asked = await post("/app-intents", { text: "dọn khay", trayItems: 4, source, conversationId });
      expect(JSON.stringify(asked.body), source).not.toContain('"tray.clear"');
      const named = await post("/app-intents", { kind: "tray.attach", source, conversationId });
      expect(JSON.stringify(named.body), source).not.toContain('"kind":"intent"');
      const several = await post("/app-intents", { kind: "tray.remove", trayPositions: [1, 2], source, conversationId });
      expect(JSON.stringify(several.body), source).not.toContain('"kind":"intent"');
    }
  });
});

describe("the tray one voice session knows", () => {
  const frame = (items: number, attachmentIds?: string[]) => ({ type: "tray", version: 1, items, ...(attachmentIds && { attachmentIds }) });

  it("counts for every session, and follows files only for one opened with them", () => {
    const ordinary = new SpokenTray();
    expect(ordinary.read(frame(2, ["att_a1b2c3d4"]))).toBeUndefined();
    expect(ordinary.items).toBe(2);

    const chosen = new SpokenTray();
    chosen.follow();
    expect(chosen.read(frame(2, ["att_a1b2c3d4", "att_b1b2c3d4"]))).toEqual(["att_a1b2c3d4", "att_b1b2c3d4"]);
    expect(chosen.read(frame(0, []))).toEqual([]);
    // A frame that says nothing about files leaves the selection as it was.
    expect(chosen.read(frame(1))).toBeUndefined();
  });

  it("does not hand a file to a second sentence before the first is stored, and does afterwards when it is pinned", () => {
    const tray = new SpokenTray();
    tray.follow();
    tray.take(["att_a1b2c3d4"]);
    expect(tray.read(frame(1, ["att_a1b2c3d4"]))).toEqual([]);
    tray.used(["att_a1b2c3d4"]);
    expect(tray.read(frame(1, ["att_a1b2c3d4"]))).toEqual(["att_a1b2c3d4"]);
  });

  it("ignores a frame it cannot read", () => {
    const tray = new SpokenTray();
    tray.follow();
    for (const bad of [{ type: "tray" }, { ...frame(1), version: 2 }, { ...frame(1), path: "/home/someone/a.png" }, frame(-1)]) {
      expect(tray.read(bad)).toBeUndefined();
    }
    expect(tray.items).toBeUndefined();
  });
});
