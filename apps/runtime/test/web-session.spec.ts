import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WEB_SESSION_ABSOLUTE_MS, WEB_SESSION_IDLE_MS, WEB_SIGN_IN_CODE_TTL_MS } from "@clarkcant/contracts";
import { listAuditEvents } from "@clarkcant/storage";

import { type Caller, sessionCookieName } from "../src/authorization.ts";
import type { Exposure } from "../src/exposure.ts";
import { type GatewayRequest, SURFACE_HEADER } from "../src/routes/http.ts";
import { handleWebSessionsRoutes } from "../src/routes/web-session.ts";
import { type BrowserNode, Browser, asOwner, mintCode, send, signedIn, startBrowserNode } from "./web-browser.ts";

/**
 * A browser let in by a single-use code, over real HTTP and real sockets.
 *
 * Each block proves what a session gives next to what it refuses, because a sign-in that also lets in a browser that
 * did not sign in would pass every test of the first kind.
 */
let node: BrowserNode;

beforeEach(async () => {
  node = await startBrowserNode();
});

afterEach(async () => {
  await node.stop();
});

const codeOf = (body: Record<string, unknown>): unknown => body["code"];

describe("signing a browser in", () => {
  it("trades a code once for a cookie the page cannot read and a proof it can", async () => {
    const browser = new Browser(node);
    expect((await browser.request("GET", "/web-session")).json()).toEqual({ signedIn: false, protocol: { min: 1, max: 1 }, ended: "none" });

    const { code } = await mintCode(node, "Living-room tablet");
    const answer = await browser.signIn(code);
    expect(answer.status).toBe(201);
    expect(answer.headers["cache-control"]).toBe("no-store");
    const cookie = answer.headers["set-cookie"]?.[0] ?? "";
    expect(cookie).toMatch(/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    expect(cookie).toContain("; Path=/;");
    // The proof is handed to the page; what the cookie holds is not in the answer the page reads.
    expect(browser.proof).toMatch(/^wsp_/);
    expect(answer.text).not.toContain(browser.cookie.split("=")[1] ?? "missing");
    expect(answer.json()).toMatchObject({ signedIn: true, session: { label: "Living-room tablet", workspaceId: "default", current: true } });

    expect((await browser.request("GET", "/conversations")).status).toBe(200);
    // A page opened again holds the cookie only, and asks for its proof.
    const reopened = new Browser(node);
    reopened.cookie = browser.cookie;
    expect((await reopened.request("GET", "/web-session")).json()).toMatchObject({ signedIn: true, proof: browser.proof });
  });

  it("refuses a code that was already used", async () => {
    const { code } = await mintCode(node);
    expect((await new Browser(node).signIn(code)).status).toBe(201);
    const replay = await new Browser(node).signIn(code);
    expect(replay.status).toBe(403);
    expect(codeOf(replay.json())).toBe("WEB_CODE_USED");
    expect(replay.headers["set-cookie"]).toBeUndefined();
  });

  it("refuses a code after ten minutes", async () => {
    const { code } = await mintCode(node);
    node.advance(WEB_SIGN_IN_CODE_TTL_MS);
    const late = await new Browser(node).signIn(code);
    expect(late.status).toBe(403);
    expect(codeOf(late.json())).toBe("WEB_CODE_EXPIRED");
  });

  it("reads a code the way people type one", async () => {
    const { code } = await mintCode(node);
    expect((await new Browser(node).signIn(` ${code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")} `)).status).toBe(201);
  });

  it("makes a client that keeps guessing wait, then lets it try again", async () => {
    const browser = new Browser(node);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await browser.signIn("0000-0000-0000-0000")).status).toBe(403);
    }
    const { code } = await mintCode(node);
    const held = await browser.signIn(code);
    expect(held.status).toBe(429);
    expect(codeOf(held.json())).toBe("WEB_SIGN_IN_THROTTLED");
    expect(held.json()["retryAfterSeconds"]).toBeGreaterThan(0);
    // The right code was not spent by the attempt that was held back.
    node.advance(61_000);
    expect((await browser.signIn(code)).status).toBe(201);
  });

  it("says which side is behind when the page and the node speak different versions", async () => {
    const { code } = await mintCode(node);
    const newer = await new Browser(node).request("POST", "/web-session", { version: 2, code, somethingNew: true });
    expect(newer.status).toBe(409);
    expect(newer.json()).toMatchObject({ code: "WEB_SESSION_VERSION_UNSUPPORTED", protocol: { min: 1, max: 1 } });
    expect(String(newer.json()["message"])).toContain("upgrade the node");
    const older = await new Browser(node).request("POST", "/web-session", { version: 0, code });
    expect(older.status).toBe(409);
    expect(String(older.json()["message"])).toContain("reload the page");
    // A mismatch costs nobody their code.
    expect((await new Browser(node).signIn(code)).status).toBe(201);
  });

  it("replaces the session of a browser that signs in again", async () => {
    const browser = await signedIn(node);
    const first = browser.sessionId;
    await browser.signIn((await mintCode(node)).code);
    expect(browser.sessionId).not.toBe(first);
    const { sessions } = (await asOwner(node, "GET", "/web-sessions")).json() as { sessions: { sessionId: string }[] };
    expect(sessions.map((session) => session.sessionId)).toEqual([browser.sessionId]);
  });
});

describe("another site", () => {
  it("cannot sign in, act or read through a browser that is signed in", async () => {
    const browser = await signedIn(node);
    const elsewhere = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
    const { code } = await mintCode(node);

    const refusedSignIn = await browser.request("POST", "/web-session", { version: 1, code }, { headers: elsewhere });
    expect(refusedSignIn.status).toBe(403);
    expect(codeOf(refusedSignIn.json())).toBe("ORIGIN_REFUSED");

    for (const [method, path] of [["POST", "/conversations"], ["POST", "/stop"], ["DELETE", "/web-sessions"], ["GET", "/conversations"]] as const) {
      const answer = await browser.request(method, path, method === "GET" ? undefined : {}, { headers: elsewhere });
      expect([path, answer.status]).toEqual([path, 401]);
    }
    // Another server on the same host name is a different origin, and `Sec-Fetch-Site` calls it the same site.
    const neighbour = await browser.request("POST", "/conversations", {}, { headers: { origin: "http://127.0.0.1:1", "sec-fetch-site": "same-site" } });
    expect(neighbour.status).toBe(401);
    expect((await browser.request("GET", "/conversations")).status).toBe(200);
  });

  it("gets nothing with the cookie alone, which is all a browser sends for it", async () => {
    const browser = await signedIn(node);
    const cookieOnly = await browser.request("GET", "/conversations", undefined, { headers: { authorization: "" } });
    expect(cookieOnly.status).toBe(401);
    // And nothing with the proof alone, should a page ever leak it.
    const proofOnly = await send(node.port, "GET", "/conversations", { headers: { authorization: `Bearer ${browser.proof}` } });
    expect(proofOnly.status).toBe(401);
  });

  it("is refused under a name this node was never given", async () => {
    const rebound = new Browser(node, `attacker.example:${String(node.port)}`);
    const { code } = await mintCode(node);
    const answer = await rebound.signIn(code);
    expect(answer.status).toBe(403);
    expect(codeOf(answer.json())).toBe("HOST_REFUSED");

    const browser = await signedIn(node);
    const under = await browser.request("GET", "/conversations", undefined, { headers: { host: "attacker.example" } });
    expect(under.status).toBe(401);
  });
});

describe("a code its owner is showing to a phone", () => {
  const state = async (ref: string, method: "GET" | "DELETE" = "GET"): Promise<unknown> =>
    (await asOwner(node, method, `/web-sessions/codes/${ref}`)).json()["state"];

  it("can be asked about without being spent, and says when it was used or ran out", async () => {
    const { code, ref } = await mintCode(node);
    expect(ref).not.toContain(code.replaceAll("-", ""));
    expect(await state(ref)).toBe("waiting");
    expect((await new Browser(node).signIn(code)).status).toBe(201);
    expect(await state(ref)).toBe("used");
    // Too late to take back: the answer says so instead of claiming the phone was kept out.
    expect(await state(ref, "DELETE")).toBe("used");

    const late = await mintCode(node);
    node.advance(WEB_SIGN_IN_CODE_TTL_MS);
    expect(await state(late.ref)).toBe("expired");
  });

  it("lets nobody in once it is taken back", async () => {
    const { code, ref } = await mintCode(node);
    expect(await state(ref, "DELETE")).toBe("withdrawn");
    expect((await new Browser(node).signIn(code)).status).toBe(403);
    expect((await asOwner(node, "GET", `/web-sessions/codes/${ref}`)).status).toBe(404);
  });

  it("is the owner's business only", async () => {
    const { ref } = await mintCode(node);
    const browser = await signedIn(node);
    for (const method of ["GET", "DELETE"] as const) {
      expect((await browser.request(method, `/web-sessions/codes/${ref}`)).status).toBe(403);
    }
    // A model or a program acting for one cannot shut the person's phone out.
    const relayed = await send(node.port, "DELETE", `/web-sessions/codes/${ref}`, {
      headers: { authorization: `Bearer ${node.services.runtime.identity.localToken}`, [SURFACE_HEADER]: "mcp" },
    });
    expect(relayed.status).toBe(403);
    expect(await state(ref)).toBe("waiting");
  });

  it("is offered only where a phone can open the page", () => {
    const openAt = (exposure: Exposure, host: string, servesPage = true, caller: Caller = { kind: "owner-token" }): unknown => {
      node.services.exposure = exposure;
      const request = { method: "GET", path: "/web-sessions", query: {}, headers: { host }, body: "" } as unknown as GatewayRequest;
      const answer = handleWebSessionsRoutes({ services: node.services, request, segments: ["web-sessions"], caller, servesPage });
      return (answer?.body as { openAt?: unknown }).openAt;
    };
    const vpn: Exposure = { trustedHosts: ["100.64.0.9"] };
    expect(openAt({ publicOrigin: "https://clark.example.com", trustedHosts: [] }, "127.0.0.1:4317")).toBe("https://clark.example.com");
    expect(openAt(vpn, "100.64.0.9:4317")).toBe("http://100.64.0.9:4317");
    // Names only this computer answers to are nowhere a phone can go.
    expect(openAt({ trustedHosts: [] }, "127.0.0.1:4317")).toBeNull();
    expect(openAt({ publicOrigin: "https://localhost:8443", trustedHosts: [] }, "localhost:4317")).toBeNull();
    expect(openAt(vpn, "100.64.0.9:4317", false)).toBeNull();
    // A signed-in browser cannot let in another, so it is not told where one could go.
    expect(openAt(vpn, "100.64.0.9:4317", true, { kind: "web-session", session: { sessionId: "web_x", workspaceId: "default", label: "x" } })).toBeUndefined();
  });
});

describe("a declared public address", () => {
  it("gives a cookie only that https host can have", async () => {
    node.services.exposure = { publicOrigin: "https://clark.example.com", trustedHosts: [] };
    const answer = await send(node.port, "POST", "/web-session", {
      headers: { host: "clark.example.com", origin: "https://clark.example.com", "sec-fetch-site": "same-origin" },
      body: { version: 1, code: (await mintCode(node)).code },
    });
    expect(answer.status).toBe(201);
    const cookie = answer.headers["set-cookie"]?.[0] ?? "";
    expect(cookie.startsWith(`${sessionCookieName(node.services.runtime.identity.nodeId, true)}=`)).toBe(true);
    expect(cookie).toMatch(/^__Host-/);
    expect(cookie).toMatch(/; Secure$/);
    // The same page over plain http at that name is not the declared address.
    const plain = await send(node.port, "POST", "/web-session", {
      headers: { host: "clark.example.com", origin: "http://clark.example.com" },
      body: { version: 1, code: (await mintCode(node)).code },
    });
    expect(plain.status).toBe(403);
  });

  it("counts failed attempts against the client the proxy names, not against the proxy", async () => {
    node.services.exposure = { publicOrigin: "https://clark.example.com", trustedHosts: [] };
    const attempt = (client: string, code: string): Promise<{ status: number }> =>
      send(node.port, "POST", "/web-session", {
        headers: { host: "clark.example.com", origin: "https://clark.example.com", "x-forwarded-for": `10.9.9.9, ${client}` },
        body: { version: 1, code },
      });
    for (let count = 0; count < 5; count += 1) await attempt("203.0.113.7", "0000-0000-0000-0000");
    expect((await attempt("203.0.113.7", "0000-0000-0000-0000")).status).toBe(429);
    expect((await attempt("203.0.113.8", (await mintCode(node)).code)).status).toBe(201);
  });
});

describe("strangers guessing at a public address", () => {
  it("slows each of them down and never keeps the owner out, nor fills the record of what happened", async () => {
    node.services.exposure = { publicOrigin: "https://clark.example.com", trustedHosts: [] };
    const attempt = async (client: string, code: string): Promise<number> =>
      (
        await send(node.port, "POST", "/web-session", {
          headers: { host: "clark.example.com", origin: "https://clark.example.com", "x-forwarded-for": client },
          body: { version: 1, code },
        })
      ).status;
    // One machine has more addresses than this in the block it is given.
    for (let client = 0; client < 40; client += 1) {
      for (let count = 0; count < 5; count += 1) expect(await attempt(`2001:db8::${client.toString(16)}`, "0000-0000-0000-0000")).toBe(403);
    }
    expect(await attempt("2001:db8::1", "0000-0000-0000-0000")).toBe(429);
    expect(await attempt("203.0.113.8", (await mintCode(node)).code)).toBe(201);

    const { db, identity } = node.services.runtime;
    const refused = listAuditEvents(db, identity.ownerPrincipalId, { limit: 1_000 }).filter((event) => event.kind === "web-session" && event.outcome === "refused");
    expect(refused.length).toBeGreaterThan(20);
    expect(refused.length).toBeLessThanOrEqual(120);
  });
});

describe("the end of a session", () => {
  it("comes when it is not used for a week, and a month after signing in however much it is used", async () => {
    const idle = await signedIn(node, "idle");
    node.advance(WEB_SESSION_IDLE_MS - 60_000);
    expect((await idle.request("GET", "/conversations")).status).toBe(200);
    node.advance(WEB_SESSION_IDLE_MS);
    const over = await idle.request("GET", "/conversations");
    expect(over.status).toBe(401);
    expect(over.json()).toMatchObject({ code: "SESSION_ENDED", reason: "expired" });

    const busy = await signedIn(node, "busy");
    for (let day = 0; day < WEB_SESSION_ABSOLUTE_MS / (WEB_SESSION_IDLE_MS / 7) - 1; day += 1) {
      node.advance(WEB_SESSION_IDLE_MS / 7);
      expect((await busy.request("GET", "/conversations")).status).toBe(200);
    }
    node.advance(WEB_SESSION_IDLE_MS / 7);
    expect((await busy.request("GET", "/conversations")).json()).toMatchObject({ code: "SESSION_ENDED", reason: "expired" });
  });

  it("refuses a browser signed in to another workspace", async () => {
    const browser = await signedIn(node);
    node.services.runtime.db.prepare("UPDATE web_sessions SET workspace_id = 'other' WHERE session_id = ?").run(browser.sessionId);
    const answer = await browser.request("GET", "/conversations");
    expect(answer.status).toBe(401);
    expect(answer.json()).toMatchObject({ code: "SESSION_ENDED", reason: "wrong-workspace" });
    expect((await browser.request("GET", "/web-session")).json()).toMatchObject({ signedIn: false, ended: "wrong-workspace" });
  });

  it("is told to the page, and signing out forgets the cookie", async () => {
    const browser = await signedIn(node);
    const out = await browser.request("DELETE", "/web-session");
    expect(out.status).toBe(200);
    expect(out.headers["set-cookie"]?.[0]).toMatch(/=; .*Max-Age=0$/);
    expect((await browser.request("GET", "/conversations")).json()).toMatchObject({ code: "SESSION_ENDED", reason: "signed-out" });
  });

  it("can be asked for one browser or for all of them, from the owner's machine and from a browser", async () => {
    const laptop = await signedIn(node, "laptop");
    const phone = await signedIn(node, "phone");
    const tablet = await signedIn(node, "tablet");
    const listed = (await laptop.request("GET", "/web-sessions")).json() as { sessions: { label: string; current: boolean; createdAt: string; lastSeenAt: string }[] };
    expect(listed.sessions.map((session) => [session.label, session.current]).sort()).toEqual([["laptop", true], ["phone", false], ["tablet", false]]);
    expect(listed.sessions.every((session) => session.createdAt !== "" && session.lastSeenAt !== "")).toBe(true);

    expect((await laptop.request("DELETE", `/web-sessions/${phone.sessionId}`)).json()).toEqual({ ended: 1 });
    expect((await phone.request("GET", "/conversations")).json()).toMatchObject({ code: "SESSION_ENDED", reason: "revoked" });
    expect((await laptop.request("DELETE", "/web-sessions?keep=current")).json()).toEqual({ ended: 1 });
    expect((await tablet.request("GET", "/conversations")).status).toBe(401);
    expect((await laptop.request("GET", "/conversations")).status).toBe(200);

    expect((await asOwner(node, "DELETE", "/web-sessions")).json()).toEqual({ ended: 1 });
    expect((await laptop.request("GET", "/conversations")).status).toBe(401);
    expect((await asOwner(node, "DELETE", `/web-sessions/${phone.sessionId}`)).status).toBe(404);
  });
});

describe("a session that ends while something is open", () => {
  /** A turn that has said one thing and is still working, until the test lets it finish. */
  function holdTurn(): { finish: () => void; finished: () => boolean } {
    let release = (): void => undefined;
    let done = false;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = new Set<string>();
    node.services.turnControl = {
      running: () => [...running],
      interrupt: () => false,
      steer: async () => false,
      runInBackground: async () => "",
    };
    node.services.conductor = {
      ...node.services.conductor,
      respondWithModel: async (input) => {
        running.add(input.conversationId);
        input.onEvent?.({ type: "text-delta", text: "working on it" });
        await held;
        done = true;
        running.delete(input.conversationId);
        const text = "the report is ready";
        return { text, segments: [{ kind: "text" as const, text }], provider: "test-provider", model: "test-model", elapsedMs: 1 };
      },
    };
    return { finish: () => release(), finished: () => done };
  }

  it("closes the event stream at once, while the work it was watching goes on for the next browser", async () => {
    const turn = holdTurn();
    const first = await signedIn(node, "first");
    const { conversationId } = (await first.request("POST", "/conversations", { title: "report" })).json() as { conversationId: string };
    let heard = "";
    const stream = first.request("POST", `/conversations/${conversationId}/messages/stream`, { text: "write the report" }, {
      onChunk: (text) => {
        heard += text;
      },
    });
    await vi.waitFor(() => expect(heard).toContain("working on it"));

    expect((await asOwner(node, "DELETE", `/web-sessions/${first.sessionId}`)).json()).toEqual({ ended: 1 });
    // The answer ends by itself: nothing here closes the connection.
    const ended = await stream;
    expect(ended.text).toContain("event: error");
    expect(ended.text).toContain("SESSION_ENDED");
    expect(turn.finished()).toBe(false);
    expect((await first.request("GET", `/conversations/${conversationId}/timeline`)).status).toBe(401);

    // The next browser finds the work half way: what was asked, and that it is still being answered.
    const second = await signedIn(node, "second");
    const read = async () =>
      (await second.request("GET", `/conversations/${conversationId}/timeline`)).json() as { replying: boolean; messages: { role: string }[] };
    expect(await read()).toMatchObject({ replying: true, messages: [{ role: "user" }] });

    turn.finish();
    await vi.waitFor(async () => {
      const timeline = await read();
      expect(timeline.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
      expect(JSON.stringify(timeline)).toContain("the report is ready");
      expect(timeline.replying).toBe(false);
    });
    expect(heard).not.toContain("the report is ready");
  });

  it("closes the API socket and the terminal socket at once", async () => {
    const browser = await signedIn(node);
    const api = browser.socket("/ws");
    const terminal = browser.socket("/terminal");
    await vi.waitFor(() => {
      expect(api.frames[0]).toMatchObject({ type: "ready" });
      expect(terminal.frames[0]).toMatchObject({ type: "ready" });
    });
    api.ws.send(JSON.stringify({ type: "request", id: 1, method: "GET", path: "/conversations" }));
    await vi.waitFor(() => expect(api.frames[1]).toMatchObject({ type: "response", id: 1, status: 200 }));

    await asOwner(node, "DELETE", "/web-sessions");
    expect(await api.closed).toEqual({ code: 4401, reason: "session ended" });
    expect(await terminal.closed).toEqual({ code: 4401, reason: "session ended" });
  });

  it("closes them when it expires, without waiting to be asked", async () => {
    const browser = await signedIn(node);
    const api = browser.socket("/ws");
    await vi.waitFor(() => expect(api.frames[0]).toMatchObject({ type: "ready" }));
    node.advance(WEB_SESSION_ABSOLUTE_MS);
    expect(await api.closed).toEqual({ code: 4401, reason: "session ended" });
  });

  it("opens no socket for a browser that is signed out, revoked, or on another site's page", async () => {
    const stranger = new Browser(node);
    const revoked = await signedIn(node);
    await asOwner(node, "DELETE", `/web-sessions/${revoked.sessionId}`);
    const live = await signedIn(node);
    // The voice socket has its own code for a refusal, and the same one for every reason.
    for (const [path, refused] of [["/ws", 4401], ["/terminal", 4401], ["/voice", 1008]] as const) {
      for (const socket of [stranger.socket(path), revoked.socket(path), live.socket(path, { origin: "https://evil.example" })]) {
        expect([path, (await socket.closed).code]).toEqual([path, refused]);
        expect(socket.frames.map((frame) => frame["code"])).toEqual(["UNAUTHENTICATED"]);
      }
    }
  });

  it("does not let a browser reach a program's routes through the API socket either", async () => {
    const browser = await signedIn(node);
    const api = browser.socket("/ws");
    await vi.waitFor(() => expect(api.frames[0]).toMatchObject({ type: "ready" }));
    api.ws.send(JSON.stringify({ type: "request", id: "a", method: "POST", path: "/web-sessions/codes", body: {} }));
    await vi.waitFor(() => expect(api.frames[1]).toMatchObject({ type: "response", id: "a", status: 403 }));
    api.ws.close();
  });
});

describe("what is written down", () => {
  it("keeps neither the code, the cookie nor the proof in the database, the audit trail or the log", async () => {
    const { code, links } = await mintCode(node, "tablet");
    const browser = new Browser(node);
    await browser.signIn(code);
    await browser.signIn(code);
    const { db, identity } = node.services.runtime;
    const kept = JSON.stringify([
      db.prepare("SELECT * FROM web_sign_in_codes").all(),
      db.prepare("SELECT * FROM web_sessions").all(),
      listAuditEvents(db, identity.ownerPrincipalId),
      node.warnings,
    ]);
    expect(kept).toContain("tablet");
    expect(links).toEqual([]);
    for (const secret of [code, code.replaceAll("-", ""), browser.cookie.split("=")[1] ?? "missing", browser.proof, identity.localToken]) {
      expect(kept.includes(secret)).toBe(false);
    }
    expect(kept).toContain("a browser's sign-in was refused: the code was used");
  });

  it("answers a browser with nothing its cache may keep", async () => {
    const browser = await signedIn(node);
    for (const path of ["/conversations", "/web-session", "/web-sessions", "/environment"]) {
      expect([path, (await browser.request("GET", path)).headers["cache-control"]]).toEqual([path, "no-store"]);
    }
  });
});
