import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootNodeServices, createNodeServer, type NodeServices } from "@clarkcant/runtime";

import { type CliIo, runCli } from "../src/cli.ts";

/** Letting a browser in from the command line, against a real node, and shutting it out again. */
let dir: string;
let services: NodeServices;
let server: Server;
let url: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-cli-web-"));
  services = bootNodeServices({ dataDir: dir, label: "home server" });
  server = createNodeServer({ services, origin: "http://127.0.0.1", onWarning: () => undefined });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    env: { CLARKCANT_URL: url, CLARKCANT_DATA_DIR: dir },
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
  const code = await runCli(argv, io);
  return { code, out: out.join(""), err: err.join("") };
}

/** Sign a browser in with a code the way its page does. */
async function signIn(code: string): Promise<{ status: number; cookie: string; proof: string }> {
  const response = await fetch(`${url}/web-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ version: 1, code }),
  });
  const body = (await response.json()) as { proof?: string };
  return { status: response.status, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "", proof: body.proof ?? "" };
}

describe("clarkcant web", () => {
  it("issues a code that signs one browser in, lists it by name, and revokes it", async () => {
    const issued = await run("web", "code", "--label", "Kitchen tablet", "--origin", "https://clark.example.com");
    expect(issued.code).toBe(0);
    const code = /#signin=([0-9A-Z-]{19})/.exec(issued.out)?.[1] ?? "";
    expect(issued.out).toContain(`https://clark.example.com/#signin=${code}`);
    expect(issued.out).toContain("It works once, until ");
    expect(issued.out).not.toContain(services.runtime.identity.localToken);

    const browser = await signIn(code);
    expect(browser.status).toBe(201);
    expect((await signIn(code)).status).toBe(403);

    const listed = await run("web", "sessions");
    expect(listed.out).toContain("Kitchen tablet");
    expect(listed.out).toContain("last used");
    const id = /web_[0-9a-f]+/.exec(listed.out)?.[0] ?? "";
    const revoked = await run("web", "revoke", id);
    expect(revoked).toMatchObject({ code: 0, out: "Signed out 1 browser. Anything they had open is closed.\n" });
    const after = await fetch(`${url}/conversations`, { headers: { cookie: browser.cookie, authorization: `Bearer ${browser.proof}` } });
    expect(after.status).toBe(401);
    expect((await run("web", "revoke", id)).code).toBe(1);
  });

  it("revokes every browser at once", async () => {
    for (let count = 0; count < 2; count += 1) {
      const issued = JSON.parse((await run("web", "code", "--json")).out) as { code: string; links: string[] };
      expect(issued.links).toEqual([]);
      expect((await signIn(issued.code)).status).toBe(201);
    }
    expect((await run("web", "revoke", "--all")).out).toContain("Signed out 2 browsers.");
    expect((await run("web", "sessions")).out).toContain("No browser is signed in.");
  });

  it("asks for what is missing instead of guessing", async () => {
    for (const argv of [["web"], ["web", "code", "extra"], ["web", "unknown"], ["web", "revoke"], ["web", "revoke", "web_1", "--all"], ["web", "code", "--origin", "not an address"]]) {
      const answer = await run(...argv);
      expect([argv.join(" "), answer.code]).toEqual([argv.join(" "), 1]);
      expect(answer.err).not.toBe("");
    }
  });

  it("says a node from before browser sign-in has to be upgraded", async () => {
    const older = createServer((_request, response) => {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "NOT_FOUND", message: "no handler for POST /web-sessions/codes" }));
    });
    await new Promise<void>((resolve) => older.listen(0, "127.0.0.1", resolve));
    try {
      const here = url;
      url = `http://127.0.0.1:${String((older.address() as AddressInfo).port)}`;
      const answer = await run("web", "code");
      url = here;
      expect(answer.code).toBe(1);
      expect(answer.err).toContain("this node is older than browser sign-in; upgrade it, then try again");
    } finally {
      await new Promise<void>((resolve) => older.close(() => resolve()));
    }
  });
});
