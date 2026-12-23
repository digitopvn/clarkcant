import { describe, expect, it } from "vitest";

import { NODE_ENVIRONMENT_VERSION } from "@clarkcant/contracts";

import { GatewayClient, GatewayError, replyWasCutOff } from "../src/api.ts";

/** The gateway client of a browser that is signed in, and of one that holds the node's own token. */

type Answer = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function client(answer: Answer, signedIn = true) {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const ended: (string | undefined)[] = [];
  const gateway = new GatewayClient({
    baseUrl: "https://clark.example.test",
    token: "wsp_proof",
    ...(signedIn ? { session: { onEnded: (why?: "signed-out") => void ended.push(why) } } : {}),
    fetchImpl: (async (input: string, init?: RequestInit) => {
      requests.push({
        method: init?.method ?? "GET",
        path: input.replace("https://clark.example.test", ""),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return answer(input, init);
    }) as unknown as typeof fetch,
  });
  return { gateway, requests, ended };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A reply that arrives in pieces, and ends the way the test says. */
function streaming(chunks: string[], end: "closed" | "dropped"): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next !== undefined) controller.enqueue(encoder.encode(next));
      else if (end === "closed") controller.close();
      else controller.error(new TypeError("network error"));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("a session that ends", () => {
  it("is noticed on whichever request the node refuses first", async () => {
    const { gateway, ended } = client(() => json(401, { code: "SESSION_ENDED", message: "signed out" }));
    await expect(gateway.listConversations()).rejects.toMatchObject({ status: 401 });
    expect(ended).toEqual([undefined]);
  });

  it("is not read out of a refusal that is about the request", async () => {
    const { gateway, ended } = client(() => json(403, { code: "ORIGIN_REFUSED", message: "no" }));
    await expect(gateway.listConversations()).rejects.toMatchObject({ status: 403 });
    expect(ended).toEqual([]);
  });

  it("means nothing to a client that holds the node's own token", async () => {
    const { gateway, ended } = client(() => json(401, { code: "UNAUTHENTICATED", message: "no" }), false);
    await expect(gateway.listConversations()).rejects.toMatchObject({ status: 401 });
    expect(ended).toEqual([]);
    expect(gateway.isWebSession).toBe(false);
  });

  it("is noticed in the middle of a reply, whose message the node has already taken", async () => {
    const { gateway, ended } = client(() =>
      streaming(['event: delta\ndata: {"text":"Xin"}\n\n', 'event: error\ndata: {"code":"SESSION_ENDED","message":"signed out"}\n\n'], "closed"),
    );
    const failure = await gateway
      .streamMessage("conv_1", "xin chào", { onEvent: () => undefined, onDone: () => undefined })
      .catch((cause: unknown) => cause);
    expect(ended).toEqual([undefined]);
    expect(replyWasCutOff(failure)).toBe(true);
  });

  it("signs this browser out and says that it was asked to", async () => {
    const { gateway, requests, ended } = client(() => json(200, { signedOut: true }));
    await gateway.signOut();
    expect(requests).toEqual([{ method: "DELETE", path: "/web-session", body: undefined }]);
    expect(ended).toEqual(["signed-out"]);
  });
});

describe("a reply whose connection drops", () => {
  it("is told apart from a message that never reached the node", async () => {
    const dropped = client(() => streaming(['event: delta\ndata: {"text":"Xin"}\n\n'], "dropped"));
    const send = (gateway: GatewayClient) =>
      gateway.streamMessage("conv_1", "xin chào", { onEvent: () => undefined, onDone: () => undefined }).catch((cause: unknown) => cause);
    const cutOff = await send(dropped.gateway);
    expect(cutOff).toBeInstanceOf(GatewayError);
    expect(cutOff).toMatchObject({ code: "STREAM_INCOMPLETE" });
    expect(replyWasCutOff(cutOff)).toBe(true);

    const neverSent = client(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(replyWasCutOff(await send(neverSent.gateway))).toBe(false);
  });
});

describe("the other requests of a signed-in browser", () => {
  it("signs out one browser, every other one, or all of them", async () => {
    const { gateway, requests } = client(() => json(200, { revoked: 1 }));
    await gateway.revokeWebSession("wss_2");
    await gateway.revokeWebSessions({ keepThis: true });
    await gateway.revokeWebSessions({ keepThis: false });
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "DELETE /web-sessions/wss_2",
      "DELETE /web-sessions?keep=current",
      "DELETE /web-sessions",
    ]);
  });

  it("names an upload and cancels it by that name", async () => {
    const { gateway, requests } = client((_url, init) =>
      json(200, init?.method === "DELETE" ? { cancelled: true, removed: false } : { attachmentRef: { attachmentId: "att_1" } }),
    );
    await gateway.uploadAttachment({ conversationId: "conv_1", filename: "a.txt", mime: "text/plain", contentBase64: "YQ==", uploadId: "up_12345678" });
    await gateway.cancelUpload("up_12345678");
    expect(requests[0]?.body).toMatchObject({ uploadId: "up_12345678" });
    expect(requests[1]).toMatchObject({ method: "DELETE", path: "/attachments/uploads/up_12345678" });
  });

  it("knows a file the node no longer holds from a node that did not answer", async () => {
    expect(await client(() => json(200, { attachmentId: "att_1" })).gateway.holdsAttachment("att_1")).toBe(true);
    expect(await client(() => json(404, { code: "ATTACHMENT_NOT_FOUND", message: "no" })).gateway.holdsAttachment("att_1")).toBe(false);
    await expect(client(() => json(500, { code: "INTERNAL", message: "no" })).gateway.holdsAttachment("att_1")).rejects.toMatchObject({ status: 500 });
  });

  it("reads what the node has, and says so when the node describes itself in a later version", async () => {
    const environment = {
      version: NODE_ENVIRONMENT_VERSION,
      node: { nodeId: "node_1", label: "home-server", platform: "linux" },
      workspaceId: "default",
      headless: true,
      resources: {
        projects: { available: true, count: 2 },
        commands: { available: true },
        terminals: { available: false, reason: "no pty" },
        model: { available: true },
        voice: { available: false },
      },
      pairedNodes: [],
    };
    // A field a later build adds without changing the version does not stop this page.
    const same = client(() => json(200, { ...environment, somethingNew: true }));
    expect(await same.gateway.environment()).toMatchObject({ kind: "known", environment: { headless: true } });
    const later = client(() => json(200, { version: NODE_ENVIRONMENT_VERSION + 1, machine: "a shape this page has never seen" }));
    expect(await later.gateway.environment()).toEqual({ kind: "node-newer" });
  });
});
