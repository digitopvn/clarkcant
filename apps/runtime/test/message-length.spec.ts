import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { messagesSince } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * A message is taken whole or refused whole. Cutting it would leave the person believing everything they pasted was
 * sent, with the end of it gone.
 */

const MESSAGE_MAX = 20_000;
const REPORT_MAX = 4_000;

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let conversationId: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-length-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "test node" });
  deps = { services, now: () => "2026-10-05T06:00:00.000Z", newConversationId: () => "conv_length_1" };
  const created = await call("POST", "/conversations", { title: "dài" });
  conversationId = (created.body as { conversationId: string }).conversationId;
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown) {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

const stored = () => messagesSince(services.runtime.db, conversationId, 0, 40);

describe.each(["messages", "messages/stream"])("POST /conversations/:id/%s with a long message", (route) => {
  const send = (text: string) => call("POST", `/conversations/${conversationId}/${route}`, { text });

  it("refuses a message over the limit and stores none of it", async () => {
    const response = await send("a".repeat(MESSAGE_MAX + 1));

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ code: "MESSAGE_TOO_LONG" });
    expect(JSON.stringify(response.body)).toContain("20.000");
    expect(stored()).toHaveLength(0);
  });

  it("refuses a /report description too long for the report, rather than filing the start of it", async () => {
    const response = await send(`/report bug ${"a".repeat(REPORT_MAX + 1)}`);

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ code: "MESSAGE_TOO_LONG" });
    expect(stored()).toHaveLength(0);
  });
});

describe("a message at the limit", () => {
  it("is kept to its last character", async () => {
    const text = `${"a".repeat(MESSAGE_MAX - 4)} END`;
    const response = await call("POST", `/conversations/${conversationId}/messages`, { text });

    expect(response.status).toBe(202);
    const said = stored().find((message) => message.role === "user")?.blocks.find((block) => block.type === "text");
    expect(said !== undefined && "content" in said ? said.content : "").toBe(text);
  });
});
