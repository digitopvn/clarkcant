import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { createBrowserHandoff, openerFor } from "../src/browser-handoff.ts";
import { madeOnThisComputer } from "../src/exposure.ts";

type Started = { file: string; args: readonly string[]; options: Record<string, unknown> };

/** A process that ends the way the test says, or never. */
function opener(ends?: { code: number } | { error: Error }) {
  const started: Started[] = [];
  const spawnImpl = ((file: string, args: readonly string[], options: Record<string, unknown>) => {
    started.push({ file, args, options });
    const child = Object.assign(new EventEmitter(), { unref: () => undefined });
    if (ends !== undefined) setImmediate(() => ("code" in ends ? child.emit("exit", ends.code) : child.emit("error", ends.error)));
    return child;
  }) as unknown as typeof spawn;
  return { started, spawnImpl };
}

const DESKTOP = { DISPLAY: ":0", PATH: "/usr/bin", GEMINI_API_KEY: "synthetic" };

describe("handing an address to this computer's browser", () => {
  it.each([
    ["linux", "xdg-open", ["https://www.google.com/"]],
    ["darwin", "/usr/bin/open", ["https://www.google.com/"]],
    ["win32", "C:\\Windows\\System32\\rundll32.exe", ["url.dll,FileProtocolHandler", "https://www.google.com/"]],
  ])("starts the opener of %s itself, with the address as one argument and no shell", async (platform, file, args) => {
    const { started, spawnImpl } = opener({ code: 0 });
    const browser = createBrowserHandoff({ platform, variables: DESKTOP, spawnImpl });
    expect(await browser.open("https://www.google.com/")).toEqual({ handed: true });
    expect(started).toMatchObject([{ file, args, options: { shell: false } }]);
    // The browser it starts inherits the desktop session and none of the node's keys.
    expect(started[0]!.options["env"]).toEqual({ DISPLAY: ":0", PATH: "/usr/bin" });
  });

  it("starts nothing for an address that is not plain https, or where there is no desktop", async () => {
    const { started, spawnImpl } = opener({ code: 0 });
    const browser = createBrowserHandoff({ platform: "linux", variables: DESKTOP, spawnImpl });
    for (const address of ["http://www.google.com/", "file:///etc/hosts", "javascript:alert(1)", "https://user:pass@www.google.com/", "--help", ""]) {
      expect(await browser.open(address)).toEqual({ handed: false, why: "failed" });
    }
    for (const [platform, variables] of [["linux", {}], ["aix", DESKTOP]] as const) {
      const none = createBrowserHandoff({ platform, variables, spawnImpl });
      expect(none.available()).toBe(false);
      expect(await none.open("https://www.google.com/")).toEqual({ handed: false, why: "no-browser" });
    }
    expect(openerFor("aix", "https://www.google.com/")).toBeUndefined();
    expect(started).toEqual([]);
  });

  it("claims a hand-off only when the opener took it", async () => {
    const open = (ends?: Parameters<typeof opener>[0]) =>
      createBrowserHandoff({ platform: "linux", variables: DESKTOP, spawnImpl: opener(ends).spawnImpl, handedAfterMs: 20 }).open("https://www.google.com/");
    expect(await open({ code: 3 })).toEqual({ handed: false, why: "failed" });
    expect(await open({ error: new Error("ENOENT") })).toEqual({ handed: false, why: "failed" });
    // Some systems run the browser in the opener's own process, which then does not end.
    expect(await open()).toEqual({ handed: true });
  });
});

describe("whether the person is at this computer", () => {
  const at = (remoteAddress: string | undefined, host: string, headers: Record<string, string> = {}, publicOrigin?: string) =>
    madeOnThisComputer({ trustedHosts: ["192.168.1.9"], ...(publicOrigin === undefined ? {} : { publicOrigin }) }, { remoteAddress, headers: { host, ...headers } });

  it("reads it from the connection and never takes the public address for this one", () => {
    expect(at("127.0.0.1", "127.0.0.1:4173")).toBe(true);
    expect(at("::ffff:127.0.0.1", "localhost:4173")).toBe(true);
    expect(at("::1", "[::1]:4173")).toBe(true);
    expect(at(undefined, "localhost")).toBe(true);
    expect(at("192.168.1.20", "192.168.1.9:4173")).toBe(false);
    const origin = "https://clark.example";
    expect(at("127.0.0.1", "clark.example", { "x-forwarded-for": "203.0.113.7" }, origin)).toBe(false);
    // The proxy is on this computer and names nobody: the person is wherever the public address was opened.
    expect(at("127.0.0.1", "clark.example", {}, origin)).toBe(false);
    expect(at("127.0.0.1", "127.0.0.1:4173", {}, origin)).toBe(true);
  });
});
