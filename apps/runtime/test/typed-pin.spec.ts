import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER } from "@clarkcant/contracts";

import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** The words on the Pin button under a sample, typed: the host pins what was shown, with no model. */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-typed-pin-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  deps = { services, now: () => "2026-10-05T04:00:00.000Z", newConversationId: () => "conv_pin" };
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

async function request(method: string, path: string, body?: unknown, composer = true): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...(composer && { [COMPOSER_SURFACE_HEADER]: "composer" }) },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

interface Timeline {
  pins: { instanceId: string; displayMode: string }[];
  instances: { instanceId: string; definitionId: string }[];
  messages: { role: string; blocks: { type: string; content?: string }[] }[];
}

async function send(text: string, demo = false): Promise<{ timeline: Timeline; said: string }> {
  await request("POST", "/conversations/conv_pin/messages", { text, ...(demo && { demo: true }) });
  const timeline = (await request("GET", "/conversations/conv_pin/timeline")).body as Timeline;
  const said = timeline.messages.filter((message) => message.role === "assistant").at(-1)?.blocks.map((block) => block.content ?? "").join("") ?? "";
  return { timeline, said };
}

describe("typed words that ask to pin what was just shown", () => {
  beforeEach(async () => {
    await request("POST", "/conversations", { title: "Pin" });
  });

  it.each(["ghim lại", "Ghim cái này", "ghim cai nay đi", "pin this"])("%s pins the widget shown last", async (words) => {
    await send("cho tui xem biểu đồ", true);
    const shown = await send("cho tui xem bảng dữ liệu", true);
    const { timeline, said } = await send(words);

    expect(timeline.pins).toEqual([expect.objectContaining({ instanceId: shown.timeline.instances.at(-1)?.instanceId, displayMode: "compact" })]);
    expect(said).toContain("Ghim rồi");
  });

  it("says so when it is already pinned, in the person's language", async () => {
    await request("PUT", "/preferences/experience.language", { value: "en" });
    await send("cho tui xem biểu đồ", true);
    await send("pin it");
    const { timeline, said } = await send("pin it");

    expect(timeline.pins).toHaveLength(1);
    expect(said).toBe("That one is already pinned, so nothing changed.");
  });

  it("is only the person's: the same words from a program on the API are a message", async () => {
    await send("cho tui xem biểu đồ", true);
    await request("POST", "/conversations/conv_pin/messages", { text: "ghim lại" }, false);

    expect(((await request("GET", "/conversations/conv_pin/timeline")).body as Timeline).pins).toEqual([]);
  });

  it("is an ordinary message when nothing was shown, or when it is about something else", async () => {
    expect((await send("ghim lại")).said).not.toContain("Ghim rồi");
    await send("cho tui xem biểu đồ", true);
    for (const words of ["ghìm lại", "ghim bài viết này lên tường"]) {
      const { timeline } = await send(words);
      expect(timeline.pins, words).toEqual([]);
    }
  });

  it("is an ordinary message once the talk has moved on", async () => {
    await send("cho tui xem biểu đồ", true);
    await send("chuyện khác nhé");
    const { timeline, said } = await send("ghim lại");

    expect(timeline.pins).toEqual([]);
    expect(said).not.toContain("Ghim rồi");
  });
});
