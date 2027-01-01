import { mkdtempSync } from "node:fs";
import { type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Instant, parseSseChunk } from "@clarkcant/contracts";
import { getNotification } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { recordNodeNotice } from "../src/notices.ts";
import { createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** The MCP tools and resources an external agent uses to follow work, over real HTTP with the node's token. */

let dir: string;
let services: NodeServices;
let server: Server;
let base: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-mcp-"));
  services = bootNodeServices({ dataDir: dir, label: "mcp work" });
  server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  services.runtime.close();
  await removeTestDirectory(dir);
});

const auth = (): Record<string, string> => ({ authorization: `Bearer ${services.runtime.identity.localToken}` });

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<{ result?: Record<string, unknown>; error?: { code: number; message: string } }> {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth() },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await response.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<{ isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> }> {
  const answer = await rpc("tools/call", { name, arguments: args });
  return answer.result as never;
}

describe("MCP work and automation tools", () => {
  it("offers them, and none that approves, installs or answers for the person", async () => {
    const names = ((await rpc("tools/list")).result as { tools: { name: string }[] }).tools.map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(["list_work", "stop_work", "list_automations", "search_history"]));
    expect(names.some((name) => /approv|install|grant|reconcile|allow/u.test(name))).toBe(false);
  });

  it("lists work and automations, searches history, and says when there is no such work", async () => {
    expect((await tool("list_work", { includeFinished: true })).structuredContent).toMatchObject({ work: [] });
    expect((await tool("list_automations")).structuredContent).toEqual({ automations: [] });
    expect((await tool("search_history", { query: "weekly report" })).structuredContent).toMatchObject({ searched: "weekly report" });

    const stopped = await tool("stop_work", { workId: "bg_missing" });
    expect(stopped.isError).toBe(true);
    expect(stopped.content[0]?.text).toContain("WORK_NOT_FOUND");
  });

  it("snoozes a notice by hours or by instant, and refuses both at once", async () => {
    const { notificationId } = recordNodeNotice(services, {
      sourceKind: "background",
      category: "result",
      severity: "success",
      title: "Done",
      dedupKey: "background:bg_snooze",
      at: new Date().toISOString() as Instant,
    });
    const both = await tool("act_on_notice", { noticeId: notificationId, action: "snooze", snoozeHours: 2, until: new Date().toISOString() });
    expect(both.isError).toBe(true);
    expect(getNotification(services.runtime.db, services.runtime.identity.ownerPrincipalId, notificationId)?.notice.snoozedUntil).toBeUndefined();

    const before = Date.now();
    const snoozed = await tool("act_on_notice", { noticeId: notificationId, action: "snooze", snoozeHours: 2 });
    const until = Date.parse(String(snoozed.structuredContent?.snoozedUntil));
    expect(until).toBeGreaterThanOrEqual(before + 2 * 3_600_000);
    expect(until).toBeLessThan(before + 2 * 3_600_000 + 60_000);
  });
});

describe("MCP ask_clark", () => {
  it("streams progress before the result when the client asks and can read a stream", async () => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...auth() },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ask_clark", arguments: { text: "hello" }, _meta: { progressToken: "t1" } } }),
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const messages = parseSseChunk(await response.text()).events.map((event) => JSON.parse(event.data) as Record<string, unknown>);
    const progress = messages.filter((message) => message.method === "notifications/progress") as { params: { progressToken: string; progress: number } }[];
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.map((message) => message.params.progress)).toEqual(progress.map((_, index) => index + 1));
    expect(progress.every((message) => message.params.progressToken === "t1")).toBe(true);
    const last = messages.at(-1) as { id: number; result: { isError?: boolean; structuredContent: { conversationId: string; reply: string } } };
    expect(last.id).toBe(7);
    expect(last.result.isError).toBeUndefined();
    expect(last.result.structuredContent.reply.length).toBeGreaterThan(0);
  });

  it("answers as plain JSON to a client that did not ask", async () => {
    const answer = await rpc("tools/call", { name: "ask_clark", arguments: { text: "hello" }, _meta: { progressToken: "t2" } });
    expect(answer.result).toMatchObject({ structuredContent: { conversationId: expect.any(String) } });
  });

  it("sends an uploaded file and refuses one the node does not hold", async () => {
    const created = await tool("create_conversation", { title: "files" });
    const conversationId = String(created.structuredContent?.conversationId);
    const uploaded = await fetch(`${base}/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth() },
      body: JSON.stringify({ conversationId, filename: "note.txt", mime: "text/plain", contentBase64: Buffer.from("remember the milk").toString("base64") }),
    });
    const { attachmentRef } = (await uploaded.json()) as { attachmentRef: { attachmentId: string } };

    const sent = await tool("ask_clark", { conversationId, text: "read this", attachmentIds: [attachmentRef.attachmentId] });
    expect(sent.isError).toBeUndefined();

    const refused = await tool("ask_clark", { conversationId, text: "read this", attachmentIds: ["att_nothing"] });
    expect(refused.isError).toBe(true);
    const homeless = await tool("ask_clark", { text: "read this", attachmentIds: [attachmentRef.attachmentId] });
    expect(homeless.isError).toBe(true);

    const read = await rpc("resources/read", { uri: `clarkcant://attachments/${attachmentRef.attachmentId}` });
    expect(read.result).toMatchObject({ contents: [{ text: "remember the milk" }] });
  });
});

describe("MCP resources", () => {
  it("lists and reads transcripts and memory, and says when a resource is not there", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.result).toMatchObject({ capabilities: { resources: {} } });

    const asked = await tool("ask_clark", { text: "a question for the transcript" });
    const conversationId = String(asked.structuredContent?.conversationId);
    const listed = (await rpc("resources/list")).result as { resources: { uri: string }[] };
    expect(listed.resources.map((entry) => entry.uri)).toEqual(
      expect.arrayContaining(["clarkcant://memory", `clarkcant://conversations/${conversationId}`]),
    );
    const transcript = (await rpc("resources/read", { uri: `clarkcant://conversations/${conversationId}` })).result as { contents: { text: string }[] };
    expect(transcript.contents[0]?.text).toContain("a question for the transcript");
    expect((await rpc("resources/read", { uri: "clarkcant://memory" })).result).toMatchObject({ contents: [{ mimeType: "application/json" }] });
    expect((await rpc("resources/templates/list")).result).toHaveProperty("resourceTemplates");

    for (const uri of ["clarkcant://artifacts/art_none", "clarkcant://conversations/c_none", "file:///etc/passwd", "clarkcant://memory/x"]) {
      expect((await rpc("resources/read", { uri })).error).toMatchObject({ code: -32002 });
    }
  });
});
