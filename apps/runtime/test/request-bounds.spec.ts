import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { attachApiSocket } from "../src/api-socket.ts";
import { API_SOCKET_PATH } from "../src/open-interfaces.ts";
import { UNKNOWN_CALLER_BODY_LIMIT, requestTarget } from "../src/request-bounds.ts";
import { ATTACHMENT_UPLOAD_BODY_LIMIT, GITHUB_WEBHOOK_BODY_LIMIT, createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * What a caller nobody knows can make the node do, over real connections: be refused, and nothing that holds a
 * connection open or fills memory.
 */

let dir: string;
let services: NodeServices;
let port: number;
let close: () => Promise<void>;
let reached: { path: string; bytes: number }[];
let warnings: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-bounds-"));
  services = bootNodeServices({ dataDir: dir, label: "Bounds" });
  reached = [];
  warnings = [];
  const server = createNodeServer({
    services, origin: "http://127.0.0.1", onWarning: (line) => warnings.push(line),
    // What a request reached is what is asserted: the routes themselves have their own tests.
    handle: async (_deps, request) => {
      reached.push({ path: request.path, bytes: request.rawBody?.byteLength ?? 0 });
      return { status: 200, body: { reached: true } };
    },
  });
  const socket = attachApiSocket({ server, services });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  close = async () => {
    await socket.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
});

afterEach(async () => {
  await close();
  services.runtime.close();
  await removeTestDirectory(dir);
});

/** Sends a request line exactly as written, which `fetch` would tidy up first, and answers with the first line back. */
function sendRaw(target: string, headers: readonly string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write([`GET ${target} HTTP/1.1`, "Host: 127.0.0.1", ...headers, "", ""].join("\r\n")));
    socket.setTimeout(3_000, () => { socket.destroy(); reject(new Error(`no answer to ${target}`)); });
    socket.once("data", (data) => { resolve(data.toString("utf8").split("\r\n")[0]!); socket.destroy(); });
    socket.once("error", reject);
    socket.once("close", () => { reject(new Error(`closed without an answer to ${target}`)); });
  });
}

function post(path: string, bytes: number, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ port, host: "127.0.0.1", path, method: "POST", headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
      response.on("end", () => { resolve({ status: response.statusCode ?? 0, body }); });
    });
    outgoing.on("error", reject);
    outgoing.end(Buffer.alloc(bytes, 120));
  });
}

const signedIn = () => ({ authorization: `Bearer ${services.runtime.identity.localToken}` });
const LARGE = UNKNOWN_CALLER_BODY_LIMIT + 1;

describe("a request that names no path here", () => {
  it("is answered 400 rather than left without an answer, and the next one is served", async () => {
    for (const target of ["//", "//example.com/health", "http://[/"]) expect(await sendRaw(target)).toBe("HTTP/1.1 400 Bad Request");
    expect(reached).toEqual([]);
    expect(await sendRaw("/health")).toBe("HTTP/1.1 200 OK");
    expect(await sendRaw("/health?q=a//b")).toBe("HTTP/1.1 200 OK");
    expect(reached.map((entry) => entry.path)).toEqual(["/health", "/health"]);
  });

  it("is answered 400 when it asks for a socket as well", async () => {
    const upgrade = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="];
    expect(await sendRaw("//", upgrade)).toBe("HTTP/1.1 400 Bad Request");
    expect(await sendRaw(API_SOCKET_PATH, upgrade)).toBe("HTTP/1.1 101 Switching Protocols");
  });

  it("reads every ordinary target as before", () => {
    expect(requestTarget(undefined)?.pathname).toBe("/");
    expect(requestTarget("/a/b?c=d")?.search).toBe("?c=d");
    expect(requestTarget("http://127.0.0.1/health")?.pathname).toBe("/health");
    expect(requestTarget("//")).toBeUndefined();
  });
});

const UPGRADE = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="];

describe("a socket asked for on a path that has none", () => {
  /** What the caller got back, and that the node ended the connection without the caller closing its own side. */
  function askForSocket(path: string): Promise<{ answer: string; ended: boolean }> {
    return new Promise((resolve, reject) => {
      // Half-open on purpose: a caller that never hangs up must not be able to keep the connection.
      const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => socket.write([`GET ${path} HTTP/1.1`, "Host: 127.0.0.1", ...UPGRADE, "", ""].join("\r\n")));
      let answer = "";
      socket.setTimeout(3_000, () => { socket.destroy(); resolve({ answer, ended: false }); });
      socket.on("data", (data) => { answer += data.toString("utf8"); });
      socket.once("end", () => { socket.destroy(); resolve({ answer, ended: true }); });
      socket.once("error", reject);
    });
  }

  it("is refused by name and closed, whoever asks", async () => {
    for (const path of ["/", "/nothing-here", "/health", `${API_SOCKET_PATH}/more`]) {
      const { answer, ended } = await askForSocket(path);
      expect(answer.split("\r\n")[0], path).toBe("HTTP/1.1 404 Not Found");
      expect(answer).toContain("NO_SOCKET_HERE");
      expect(ended, path).toBe(true);
    }
    expect(reached).toEqual([]);
    expect(await sendRaw(API_SOCKET_PATH, UPGRADE)).toBe("HTTP/1.1 101 Switching Protocols");
  });

  it("leaves the node running when the caller drops the connection in the middle of the refusal", async () => {
    const thrown: unknown[] = [];
    const note = (cause: unknown): void => { thrown.push(cause); };
    process.on("uncaughtException", note);
    try {
      for (let caller = 0; caller < 20; caller += 1) {
        await new Promise<void>((resolve) => {
          const socket = connect(port, "127.0.0.1", () => {
            socket.write([`GET ${caller % 2 === 0 ? "/nothing-here" : "//"} HTTP/1.1`, "Host: 127.0.0.1", ...UPGRADE, "", ""].join("\r\n"), () => { socket.resetAndDestroy(); });
          });
          socket.once("error", () => undefined);
          socket.once("close", () => { resolve(); });
        });
      }
      expect(await sendRaw("/health")).toBe("HTTP/1.1 200 OK");
      expect(thrown).toEqual([]);
    } finally {
      process.off("uncaughtException", note);
    }
  });
});

describe("a body from a caller the node does not know", () => {
  it("is held to one bound on every route, and told what the route would have said", async () => {
    for (const path of ["/command", "/conversations/conv_1/messages", "/attachments", "/nothing-here"]) {
      const answer = await post(path, LARGE);
      expect(answer.status, path).toBe(401);
      expect(answer.body).toContain("UNAUTHENTICATED");
    }
    expect((await post("/command", LARGE, { authorization: "Bearer not-the-token" })).status).toBe(401);
    // Where no sign-in would help, the size is the reason.
    for (const path of ["/health", "/web-session", "/peers/claim", "/peers/messages"]) {
      const answer = await post(path, LARGE);
      expect(answer.status, path).toBe(413);
      expect(answer.body).toContain(String(UNKNOWN_CALLER_BODY_LIMIT));
    }
    expect(reached).toEqual([]);
    // Within the bound the route answers for itself, as it always did.
    expect((await post("/command", UNKNOWN_CALLER_BODY_LIMIT)).status).toBe(200);
  });

  it("leaves a signed-in caller's upload to the route's own ceiling", async () => {
    const upload = 3 * 1024 * 1024;
    expect(upload).toBeLessThan(ATTACHMENT_UPLOAD_BODY_LIMIT);
    for (const path of ["/attachments", "/conversations/conv_1/messages"]) expect((await post(path, upload, signedIn())).status).toBe(200);
    expect(reached.map((entry) => entry.bytes)).toEqual([upload, upload]);
  });

  it("leaves a delivery that is signed over its body to its route's own ceiling", async () => {
    expect((await post("/signals/github", LARGE)).status).toBe(200);
    expect((await post("/signals/github", GITHUB_WEBHOOK_BODY_LIMIT + 1)).status).toBe(413);
  });
});
