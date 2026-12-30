import { mkdtempSync, rmSync } from "node:fs";
import { type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { nodeEventSchema, parseSseChunk, type Instant, type NodeEvent } from "@clarkcant/contracts";
import { appendMessage, nextMessageSequence } from "@clarkcant/storage";

import { attachApiSocket, type ApiSocket } from "../src/api-socket.ts";
import { closeNodeEvents } from "../src/node-events.ts";
import { openNodeEventHub } from "../src/node-event-hub.ts";
import { recordNodeNotice } from "../src/notices.ts";
import { createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** The node's event stream, read over real HTTP and a real WebSocket. */

let dir: string;
let services: NodeServices;
let server: Server;
let socket: ApiSocket;
let base: string;
const open: (() => void)[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-events-"));
  services = bootNodeServices({ dataDir: dir, label: "events" });
  server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: () => undefined });
  socket = attachApiSocket({ server, services });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterEach(async () => {
  for (const leave of open.splice(0)) leave();
  closeNodeEvents(services);
  await socket.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

const token = (): string => services.runtime.identity.localToken;
const auth = (extra: Record<string, string> = {}): Record<string, string> => ({ authorization: `Bearer ${token()}`, ...extra });

interface Frame {
  event: string;
  data: Record<string, unknown>;
  id?: string;
}

async function stream(headers: Record<string, string> = auth()) {
  const leave = new AbortController();
  open.push(() => leave.abort());
  const response = await fetch(`${base}/events`, { headers, signal: leave.signal });
  const frames: Frame[] = [];
  let raw = "";
  let ended = false;
  if (response.ok) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      let buffer = "";
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (chunk.done) break;
        const text = decoder.decode(chunk.value, { stream: true });
        raw += text;
        buffer += text;
        const whole = buffer.split("\n\n");
        buffer = whole.pop() ?? "";
        for (const block of whole) {
          const [parsed] = parseSseChunk(`${block}\n\n`).events;
          if (parsed === undefined) continue;
          const id = /^id: (.*)$/mu.exec(block)?.[1];
          frames.push({ event: parsed.event, data: JSON.parse(parsed.data) as Record<string, unknown>, ...(id === undefined ? {} : { id }) });
        }
      }
      ended = true;
    })();
  }
  return { response, frames, raw: () => raw, ended: () => ended, leave: () => leave.abort() };
}

async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const types = (frames: readonly Frame[]): string[] => frames.filter((frame) => frame.event !== "ready").map((frame) => frame.event);

async function newConversation(): Promise<string> {
  const response = await fetch(`${base}/conversations`, { method: "POST", headers: auth({ "content-type": "application/json" }), body: "{}" });
  return ((await response.json()) as { conversationId: string }).conversationId;
}

/** What something other than this page does: a write that reaches no route. */
function write(conversationId: string, words: string): void {
  const { db, identity } = services.runtime;
  appendMessage(
    db,
    {
      messageId: services.conductor.newId("msg") as never,
      conversationId: conversationId as never,
      role: "assistant",
      blocks: [{ type: "text", format: "plain", content: words, streaming: false }],
      authorNodeId: identity.nodeId as never,
      createdAt: new Date().toISOString() as never,
      delivery: "accepted",
    },
    nextMessageSequence(db, conversationId),
  );
}

describe("who may listen", () => {
  it("refuses a missing, a wrong and a relayed caller, and keeps the frame grant to its frame", async () => {
    expect((await fetch(`${base}/events`)).status).toBe(401);
    expect((await fetch(`${base}/events`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    for (const surface of ["relay", "mcp", "cli-api"]) {
      const answer = await fetch(`${base}/events`, { headers: auth({ "x-clarkcant-surface": surface }) });
      expect(answer.status, surface).toBe(403);
      expect(((await answer.json()) as { code: string }).code).toBe("EVENT_STREAM_NOT_RELAYED");
    }
    expect((await fetch(`${base}/frame/anything/events`)).status).not.toBe(200);
    expect((await fetch(`${base}/events`, { method: "POST", headers: auth() })).status).toBe(405);
  });

  it("ends a signed-in browser's stream when its session is revoked", async () => {
    const origin = base;
    const made = await fetch(`${base}/web-sessions/codes`, { method: "POST", headers: auth({ "content-type": "application/json" }), body: "{}" });
    const { code } = (await made.json()) as { code: string };
    const signed = await fetch(`${base}/web-session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ version: 1, code }),
    });
    const cookie = (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const { proof } = (await signed.json()) as { proof: string };

    // A proof without its cookie is nobody.
    expect((await fetch(`${base}/events`, { headers: { authorization: `Bearer ${proof}` } })).status).toBe(401);

    const listening = await stream({ authorization: `Bearer ${proof}`, cookie, origin });
    expect(listening.response.status).toBe(200);
    await until(() => listening.frames.length > 0);

    await fetch(`${base}/web-sessions`, { method: "DELETE", headers: auth() });
    await until(listening.ended);
    expect(types(listening.frames)).toEqual(["error"]);
  });
});

describe("what it says", () => {
  it("tells of a message written elsewhere by id alone", async () => {
    const conversationId = await newConversation();
    const listening = await stream();
    await until(() => listening.frames.length > 0);
    expect(listening.frames[0]).toMatchObject({ event: "ready", data: { v: 1, resumed: false } });

    write(conversationId, "a private sentence");
    await until(() => listening.frames.some((frame) => frame.event === "conversation.updated" && frame.data["conversationId"] === conversationId));
    expect(listening.raw()).not.toContain("private sentence");
    for (const frame of listening.frames.slice(1)) expect(nodeEventSchema.parse(frame.data)).toBeTruthy();
  });

  it("tells of a notice without its words", async () => {
    const listening = await stream();
    await until(() => listening.frames.length > 0);
    recordNodeNotice(services, {
      sourceKind: "background",
      category: "result",
      severity: "success",
      title: "a private title",
      dedupKey: "background:bg_events",
      at: new Date().toISOString() as Instant,
    });
    await until(() => types(listening.frames).includes("inbox.changed"));
    expect(listening.raw()).not.toContain("private title");
  });

  it("says nothing on a node where nothing happens, however often the node is read", async () => {
    const conversationId = await newConversation();
    write(conversationId, "hello");
    // Some settings are written the first time they are read.
    await fetch(`${base}/preferences`, { headers: auth() });
    const listening = await stream();
    await until(() => listening.frames.length > 0);
    const hub = openNodeEventHub(services);
    for (let round = 0; round < 3; round += 1) {
      for (const path of ["/inbox", "/inbox/summary", "/work", "/background-sessions", "/terminals", "/readiness", "/preferences", `/conversations/${conversationId}/timeline?window=latest`]) {
        expect((await fetch(`${base}${path}`, { headers: auth() })).status, path).toBe(200);
      }
      await hub.checkDerived();
      hub.flush();
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(types(listening.frames)).toEqual([]);
  });
});

describe("reconnecting", () => {
  it("sends what was missed after the cursor, and asks for a full read for a cursor it cannot honour", async () => {
    const conversationId = await newConversation();
    const first = await stream();
    await until(() => first.frames.length > 0);
    const cursor = first.frames[0]!.id!;
    first.leave();
    await until(() => true);

    write(conversationId, "while away");

    const second = await stream(auth({ "last-event-id": cursor }));
    await until(() => types(second.frames).includes("conversation.updated"));
    expect(second.frames[0]).toMatchObject({ event: "ready", data: { resumed: true, cursor } });

    const stranger = await stream(auth({ "last-event-id": "deadbeef-4" }));
    await until(() => stranger.frames.length > 0);
    expect(stranger.frames[0]).toMatchObject({ event: "ready", data: { resumed: false } });
  });

  it("ends every stream when the node closes", async () => {
    const listening = await stream();
    await until(() => listening.frames.length > 0);
    closeNodeEvents(services);
    await until(listening.ended);
  });
});

describe("while nobody listens", () => {
  const noted = (): number => (services.runtime.db.prepare("SELECT COUNT(*) AS rows FROM temp.node_changes").get() as { rows: number }).rows;

  it("notes no writes after the last reader has gone or the node's stream closed, and notes them again on return", async () => {
    const conversationId = await newConversation();
    const hub = openNodeEventHub(services);
    const nothing = (): void => undefined;
    vi.useFakeTimers();
    try {
      hub.subscribe(nothing, undefined, nothing)!.unsubscribe();
      vi.advanceTimersByTime(61_000);
    } finally {
      vi.useRealTimers();
    }
    for (let count = 0; count < 20; count += 1) write(conversationId, "nobody there");
    expect(noted()).toBe(0);

    const seen: (string | undefined)[] = [];
    hub.subscribe((record) => seen.push(record.event.conversationId), undefined, nothing);
    write(conversationId, "back");
    hub.flush();
    expect(seen).toContain(conversationId);

    hub.close();
    write(conversationId, "closed");
    expect(noted()).toBe(0);
  });
});

describe("over the WebSocket", () => {
  async function connect(secret: string) {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
    open.push(() => ws.terminate());
    const frames: Record<string, unknown>[] = [];
    ws.on("message", (data) => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
    await new Promise((resolve) => ws.once("open", resolve));
    ws.send(JSON.stringify({ type: "auth", token: secret }));
    return { ws, frames };
  }

  it("subscribes, resumes and unsubscribes, and takes no token but the owner's", { timeout: 30_000 }, async () => {
    const refused = await connect("nope");
    await new Promise((resolve) => refused.ws.once("close", resolve));
    refused.ws.removeAllListeners();

    const conversationId = await newConversation();
    const client = await connect(token());
    await until(() => client.frames.length > 0);
    client.ws.send(JSON.stringify({ type: "request", id: 1, method: "GET", path: "/events" }));
    await until(() => client.frames.some((frame) => frame["code"] === "USE_SUBSCRIBE"));

    client.ws.send(JSON.stringify({ type: "subscribe" }));
    await until(() => client.frames.some((frame) => frame["type"] === "subscribed"));
    write(conversationId, "over the socket");
    await until(() => client.frames.some((frame) => (frame["data"] as NodeEvent | undefined)?.conversationId === conversationId));
    expect(JSON.stringify(client.frames)).not.toContain("over the socket");

    // A quiet node still says it is there.
    await until(() => client.frames.some((frame) => frame["type"] === "keepalive"), 17_000);
    client.ws.send(JSON.stringify({ type: "unsubscribe" }));
    await until(() => client.frames.some((frame) => frame["type"] === "unsubscribed"));
    const count = client.frames.length;
    write(conversationId, "after leaving");
    openNodeEventHub(services).flush();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.frames).toHaveLength(count);
  });
});

describe("what no write shows", () => {
  it("tells of a Pi session appearing on this machine and of a package service changing state", async () => {
    let sessions: { ref: string; title: string; active: boolean }[] = [];
    let state = "starting";
    services.piSessions = { ...services.piSessions, list: () => sessions as never };
    services.serviceHost = { ...services.serviceHost, status: () => [{ key: "notes", state }] as never } as never;
    const hub = openNodeEventHub(services);
    const seen: string[] = [];
    const subscription = hub.subscribe((record) => seen.push(record.event.type), undefined, () => undefined)!;
    open.push(subscription.unsubscribe);
    await hub.checkDerived();
    seen.length = 0;

    sessions = [{ ref: "one", title: "a session", active: true }];
    await hub.checkDerived();
    expect(seen).toContain("work.changed");

    state = "ready";
    hub.flush();
    expect(seen).toContain("readiness.changed");
  });
});
