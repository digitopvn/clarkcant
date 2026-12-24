import { mkdtempSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WebSocket } from "ws";

import { type Instant, nowInstant } from "@clarkcant/contracts";

import { attachApiSocket, type ApiSocket } from "../src/api-socket.ts";
import { createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { attachTerminalGateway, type TerminalGateway } from "../src/terminal-gateway.ts";
import { attachVoiceGateway, type VoiceGateway } from "../src/voice-session.ts";
import { WebAccess } from "../src/web-sessions.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A node with everything a browser talks to, and browsers to talk to it.
 *
 * A browser here is what the node sees of one: it keeps the cookie it is given, names its page in `Origin` on a write
 * and in `Sec-Fetch-Site` on everything, and holds the page proof in memory. It is written over `node:http` because
 * `fetch` will not let a test set `Host` or `Cookie`, and those are what is under test.
 */
export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: () => Record<string, unknown>;
}

export interface BrowserNode {
  services: NodeServices;
  port: number;
  /** Move this node's clock for sign-in codes and sessions. */
  advance: (ms: number) => void;
  /** Everything the node wrote to its log. */
  warnings: string[];
  stop: () => Promise<void>;
}

export async function startBrowserNode(options: { sweepEveryMs?: number } = {}): Promise<BrowserNode> {
  const dir = mkdtempSync(join(tmpdir(), "clarkcant-web-"));
  const services = bootNodeServices({ dataDir: dir, label: "home server" });
  let ahead = 0;
  services.webAccess = new WebAccess({
    db: services.runtime.db,
    identity: services.runtime.identity,
    now: () => new Date(Date.parse(nowInstant()) + ahead).toISOString() as Instant,
    sweepEveryMs: options.sweepEveryMs ?? 20,
  });
  const warnings: string[] = [];
  const server: Server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: (line) => warnings.push(line) });
  const api: ApiSocket = attachApiSocket({ server, services });
  const terminal: TerminalGateway = attachTerminalGateway({
    server,
    access: services,
    terminals: services.terminals,
    piSessions: services.piSessions,
  });
  const voice: VoiceGateway = attachVoiceGateway({ server, services, credential: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    services,
    port: (server.address() as AddressInfo).port,
    advance: (ms) => {
      ahead += ms;
    },
    warnings,
    stop: async () => {
      services.webAccess.stop();
      services.terminals.stopAll();
      await Promise.all([api.close(), terminal.close(), voice.close()]);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      services.runtime.close();
      await removeTestDirectory(dir);
    },
  };
}

export interface SendOptions {
  headers?: Record<string, string>;
  body?: unknown;
  /** Called with each piece of the answer as it arrives, for a stream. */
  onChunk?: (text: string) => void;
}

export function send(port: number, method: string, path: string, options: SendOptions = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const body =
      options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        agent: false,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }),
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          options.onChunk?.(chunk.toString("utf8"));
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text,
            json: () => JSON.parse(text) as Record<string, unknown>,
          });
        });
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

/** A request with the node's own token, the way the command line makes one. */
export function asOwner(node: BrowserNode, method: string, path: string, body?: unknown): Promise<Answer> {
  return send(node.port, method, path, {
    headers: { authorization: `Bearer ${node.services.runtime.identity.localToken}` },
    ...(body === undefined ? {} : { body }),
  });
}

export async function mintCode(node: BrowserNode, label?: string): Promise<{ code: string; ref: string; links: string[]; expiresAt: string }> {
  const answer = await asOwner(node, "POST", "/web-sessions/codes", label === undefined ? {} : { label });
  if (answer.status !== 201) throw new Error(`no code: ${String(answer.status)} ${answer.text}`);
  return answer.json() as { code: string; ref: string; links: string[]; expiresAt: string };
}

export class Browser {
  readonly port: number;
  /** The name in the address bar. */
  readonly host: string;
  cookie = "";
  proof = "";
  sessionId = "";

  constructor(node: BrowserNode, host = `127.0.0.1:${String(node.port)}`) {
    this.port = node.port;
    this.host = host;
  }

  /** What this browser adds to a request its own page makes. */
  headers(method = "GET"): Record<string, string> {
    return {
      host: this.host,
      "sec-fetch-site": "same-origin",
      ...(method === "GET" ? {} : { origin: `http://${this.host}` }),
      ...(this.cookie === "" ? {} : { cookie: this.cookie }),
      ...(this.proof === "" ? {} : { authorization: `Bearer ${this.proof}` }),
    };
  }

  request(method: string, path: string, body?: unknown, options: Omit<SendOptions, "body"> = {}): Promise<Answer> {
    return send(this.port, method, path, {
      ...options,
      headers: { ...this.headers(method), ...options.headers },
      ...(body === undefined ? {} : { body }),
    });
  }

  async signIn(code: string, label?: string): Promise<Answer> {
    const answer = await this.request("POST", "/web-session", { version: 1, code, ...(label === undefined ? {} : { label }) });
    if (answer.status === 201) {
      this.cookie = (answer.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
      const body = answer.json() as { proof: string; session: { sessionId: string } };
      this.proof = body.proof;
      this.sessionId = body.session.sessionId;
    }
    return answer;
  }

  /** Open a socket the way a page does: the browser adds the cookie to the upgrade, the page sends the proof first. */
  socket(path: string, options: { origin?: string; token?: string } = {}): OpenSocket {
    const ws = new WebSocket(`ws://127.0.0.1:${String(this.port)}${path}`, {
      headers: { host: this.host, origin: options.origin ?? `http://${this.host}`, ...(this.cookie === "" ? {} : { cookie: this.cookie }) },
    });
    const frames: Record<string, unknown>[] = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: options.token ?? this.proof })));
    ws.on("message", (data, binary) => {
      if (!binary) frames.push(JSON.parse(String(data)) as Record<string, unknown>);
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws.on("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
      ws.on("error", () => resolve({ code: -1, reason: "connection failed" }));
    });
    return { ws, frames, closed };
  }
}

export interface OpenSocket {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  closed: Promise<{ code: number; reason: string }>;
}

/** A browser that has been let in. */
export async function signedIn(node: BrowserNode, label?: string): Promise<Browser> {
  const browser = new Browser(node);
  const answer = await browser.signIn((await mintCode(node, label)).code);
  if (answer.status !== 201) throw new Error(`could not sign in: ${String(answer.status)} ${answer.text}`);
  return browser;
}
