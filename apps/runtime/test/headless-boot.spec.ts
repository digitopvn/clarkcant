import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * The node as a server runs it: the real entry point, in its own process, with no screen, sound or graphics to find.
 */
const ROOT = join(import.meta.dirname, "..", "..", "..");
const RECORDER = pathToFileURL(join(import.meta.dirname, "fixtures", "record-modules.mjs")).href;
/** What a desktop, a sound device or a graphics card would be reached through. */
const DESKTOP_MODULES = /(?:^|[/\\:])(?:electron|node-web-audio-api|naudiodon2?|speaker|mic|node-record-lpcm16|portaudio|robotjs|nut-js|@nut-tree[^/]*|gl|headless-gl|webgpu|@?tensorflow|@napi-rs[/\\]canvas|canvas)(?:[/\\.]|$)/i;

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 30_000);

async function freePort(): Promise<number> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const { port } = holder.address() as AddressInfo;
  await new Promise<void>((resolve) => holder.close(() => resolve()));
  return port;
}

function withoutDisplay(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "PULSE_SERVER", "DBUS_SESSION_BUS_ADDRESS"]) delete env[name];
  return env;
}

interface Started {
  child: ChildProcess;
  exited: Promise<number | null>;
  output: () => string;
}

function startNode(args: string[], env: NodeJS.ProcessEnv): Started {
  const child = spawn(process.execPath, ["--import", RECORDER, "apps/runtime/src/main.ts", "--no-env-file", ...args], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  const exited = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
  cleanups.push(async () => {
    if (child.exitCode === null) child.kill("SIGKILL");
    await exited;
  });
  return { child, exited, output: () => output };
}

async function listening(started: Started): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (!started.output().includes("listening on")) {
    if (Date.now() > deadline || started.child.exitCode !== null) throw new Error(`the node did not start:\n${started.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function dataDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), "clarkcant-headless-"));
  cleanups.push(async () => await removeTestDirectory(dir));
  return dir;
}

describe("a node on a server", () => {
  it("starts with no display, sound or graphics, never asks for them, and serves the page", async () => {
    const dir = dataDirectory();
    const page = join(dir, "page");
    mkdirSync(page);
    writeFileSync(join(page, "index.html"), "<!doctype html><title>Clark</title>");
    const log = join(dir, "modules.log");
    writeFileSync(log, "");
    const port = await freePort();
    const node = startNode(
      ["--data-dir", join(dir, "data"), "--port", String(port), "--label", "headless"],
      withoutDisplay({ CC_TEST_MODULE_LOG: log, CC_WEB_DIST: page }),
    );
    await listening(node);

    expect((await fetch(`http://127.0.0.1:${String(port)}/health`)).status).toBe(200);
    const served = await fetch(`http://127.0.0.1:${String(port)}/`);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("<title>Clark</title>");

    const { localToken } = JSON.parse(readFileSync(join(dir, "data", "identity.json"), "utf8")) as { localToken: string };
    const environment = (await (
      await fetch(`http://127.0.0.1:${String(port)}/environment`, { headers: { authorization: `Bearer ${localToken}` } })
    ).json()) as { headless: boolean };
    // Only Linux can tell that nobody is sitting at a screen.
    expect(environment.headless).toBe(process.platform === "linux");

    const loaded = readFileSync(log, "utf8").split("\n");
    // The recorder has to have seen the node load itself, or an empty log would pass.
    expect(loaded.some((line) => line.endsWith("exposure.ts"))).toBe(true);
    expect(loaded.filter((line) => DESKTOP_MODULES.test(line))).toEqual([]);
    expect(node.output()).toContain("clarkcant web code");
    expect(node.output()).not.toContain(localToken);

    node.child.kill("SIGTERM");
    if (process.platform !== "win32") expect(await node.exited).toBe(0);
  }, 60_000);

  it("refuses to be reachable from a network without protection, before it opens anything", async () => {
    const dir = dataDirectory();
    const node = startNode(["--data-dir", join(dir, "data"), "--host", "0.0.0.0", "--port", String(await freePort())], withoutDisplay({}));
    expect(await node.exited).toBe(2);
    expect(node.output()).toContain("Refusing to bind 0.0.0.0.");
    expect(node.output()).toContain("--public-origin https://<host>");
    expect(() => readFileSync(join(dir, "data", "identity.json"))).toThrow();
  }, 60_000);
});
