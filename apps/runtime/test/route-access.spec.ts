import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WEB_SESSION_ABSOLUTE_MS } from "@clarkcant/contracts";

import { ROUTE_ACCESS, routeAccess } from "../src/routes/access.ts";
import { type BrowserNode, Browser, asOwner, signedIn, startBrowserNode } from "./web-browser.ts";

/**
 * Who may call what, held to the routes that exist.
 *
 * The table in `routes/access.ts` is only worth something if a route cannot be missing from it, so the route modules
 * are read here: a family one of them answers and the table does not name fails this test before it fails a person.
 */
const SRC = join(import.meta.dirname, "..", "src");

const sources = (directory: string): { name: string; text: string }[] =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => ({ name, text: readFileSync(join(directory, name), "utf8") }));

/** Every place a route module decides whether a path is its own, and what it compares the path with. */
function routesInSource(): { file: string; matched: string }[] {
  const constants = new Map<string, string>();
  for (const { text } of [...sources(SRC), ...sources(join(SRC, "..", "..", "..", "packages", "contracts", "src"))]) {
    for (const [, name, value] of text.matchAll(/const ([A-Z][A-Z0-9_]+) = "(\/[^"]*)"/g)) constants.set(name ?? "", value ?? "");
  }
  const modules = [...sources(join(SRC, "routes")), { name: "gateway.ts", text: readFileSync(join(SRC, "gateway.ts"), "utf8") }];
  const found: { file: string; matched: string }[] = [];
  for (const { name: file, text } of modules) {
    for (const [, first] of text.matchAll(/segments\[0\] [!=]== "([^"]+)"/g)) found.push({ file, matched: `/${first ?? ""}` });
    for (const [, literal, constant] of text.matchAll(/request\.path(?: [!=]== |\.startsWith\()(?:"([^"]+)"|([A-Z][A-Z0-9_]+))/g)) {
      const matched = literal ?? constants.get(constant ?? "");
      if (matched === undefined) throw new Error(`${file} compares a path with ${constant ?? "?"}, which this test cannot read`);
      found.push({ file, matched });
    }
  }
  return found;
}

describe("the table", () => {
  it("names every route family a module answers", () => {
    const routes = routesInSource();
    // The scan itself has to be reading something, or an empty list would pass.
    expect(routes.length).toBeGreaterThan(60);
    const unnamed = routes.filter(({ matched }) => routeAccess(matched) === undefined);
    expect(unnamed, "add the family to ROUTE_ACCESS in apps/runtime/src/routes/access.ts and decide who it answers").toEqual([]);
  });

  it("names no family that no module answers", () => {
    const answered = new Set(routesInSource().map(({ matched }) => matched.split("/")[1]));
    const stale = ROUTE_ACCESS.filter((rule) => rule.access !== "public" && !answered.has(rule.prefix.split("/")[1]));
    expect(stale).toEqual([]);
  });

  it("decides by the longest prefix, and by whole segments", () => {
    expect(routeAccess("/web-sessions")).toBe("person");
    expect(routeAccess("/web-sessions/codes")).toBe("owner-token");
    expect(routeAccess("/peers")).toBe("person");
    expect(routeAccess("/peers/messages")).toBe("own-credential");
    expect(routeAccess("/conversationsX")).toBeUndefined();
    expect(routeAccess("/not-decided/yet")).toBeUndefined();
  });
});

describe("every family, asked by a browser that may not", () => {
  let node: BrowserNode;
  const callers = new Map<string, Browser>();
  const SECRET = "the attachment nobody else may read";
  /** Reads that would give away what a person said, made or attached. */
  let reads: string[] = [];

  beforeAll(async () => {
    node = await startBrowserNode();
    const owner = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> =>
      (await asOwner(node, method, path, body)).json();
    const conversationId = String((await owner("POST", "/conversations", { title: SECRET }))["conversationId"]);
    const { attachmentRef } = (await owner("POST", "/attachments", {
      conversationId,
      filename: "note.txt",
      mime: "text/plain",
      contentBase64: Buffer.from(SECRET).toString("base64"),
    })) as { attachmentRef: { attachmentId: string } };
    reads = [
      "/conversations",
      `/conversations/${conversationId}/timeline`,
      `/attachments/${attachmentRef.attachmentId}`,
      `/attachments/${attachmentRef.attachmentId}/content`,
    ];
    for (const path of reads.slice(1)) expect([path, (await asOwner(node, "GET", path)).status]).toEqual([path, 200]);

    const signedOut = await signedIn(node);
    await signedOut.request("DELETE", "/web-session");
    const revoked = await signedIn(node);
    await asOwner(node, "DELETE", `/web-sessions/${revoked.sessionId}`);
    const expired = await signedIn(node);
    node.advance(WEB_SESSION_ABSOLUTE_MS);
    const elsewhere = await signedIn(node);
    node.services.runtime.db.prepare("UPDATE web_sessions SET workspace_id = 'other' WHERE session_id = ?").run(elsewhere.sessionId);
    callers.set("never signed in", new Browser(node)).set("signed out", signedOut).set("revoked", revoked);
    callers.set("expired", expired).set("signed in to another workspace", elsewhere);
  });

  afterAll(async () => {
    await node.stop();
  });

  it.each(["never signed in", "signed out", "revoked", "expired", "signed in to another workspace"])(
    "answers 401 on every guarded route to a browser that is %s",
    async (who) => {
      const browser = callers.get(who) ?? new Browser(node);
      const wrong: string[] = [];
      for (const { prefix, access } of ROUTE_ACCESS) {
        if (access !== "person" && access !== "owner-token") continue;
        for (const [method, path] of [["GET", prefix], ["POST", prefix], ["GET", `${prefix}/any-id`], ["DELETE", `${prefix}/any-id`]] as const) {
          // A longer rule may own the made-up path, and that one is not guarded by this check.
          if (routeAccess(path) !== access) continue;
          const answer = await browser.request(method, path, method === "POST" ? {} : undefined);
          if (answer.status !== 401) wrong.push(`${method} ${path} answered ${String(answer.status)}`);
        }
      }
      expect(wrong).toEqual([]);
      for (const path of [...reads, "/a-route-nobody-wrote"]) {
        const answer = await browser.request("GET", path);
        expect([path, answer.status]).toEqual([path, 401]);
        expect(answer.text).not.toContain(SECRET);
      }
    },
  );

  it("answers a route that proves its caller another way with a refusal, signed in or not", async () => {
    const browser = await signedIn(node);
    for (const { prefix, access } of ROUTE_ACCESS) {
      if (access !== "own-credential" || prefix === "/web-session") continue;
      for (const caller of [new Browser(node), browser]) {
        for (const [method, path] of [["GET", `${prefix}/any-id`], ["POST", prefix]] as const) {
          const answer = await caller.request(method, path, method === "POST" ? {} : undefined);
          expect([method, path, answer.status >= 400]).toEqual([method, path, true]);
        }
      }
    }
  });

  it("answers a signed-in browser on a person's routes and on no others", async () => {
    const browser = await signedIn(node);
    for (const path of reads) expect([path, (await browser.request("GET", path)).status]).toEqual([path, 200]);
    expect((await browser.request("GET", reads.at(-1) ?? "")).text).toBe(SECRET);
    for (const { prefix, access } of ROUTE_ACCESS) {
      if (access !== "owner-token") continue;
      const answer = await browser.request("POST", prefix, {});
      expect([prefix, answer.status, answer.json()["code"]]).toEqual([prefix, 403, "OWNER_TOKEN_REQUIRED"]);
    }
    // A family nobody decided about is refused, so forgetting the table closes a route instead of opening it.
    const undecided = await browser.request("GET", "/a-route-nobody-wrote");
    expect([undecided.status, undecided.json()["code"]]).toEqual([403, "OWNER_TOKEN_REQUIRED"]);
    expect((await asOwner(node, "GET", "/a-route-nobody-wrote")).status).toBe(404);
  });
});
