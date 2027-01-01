import { type ChildProcess, execFile, spawn } from "node:child_process";
import { chownSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A node of a journey's own, the way somebody runs one on a server: the real entry point in its own process, serving
 * the built page itself, with nothing between it and the browser. The suite's shared node is opened with its token in
 * the address and its page comes from another server, so nothing about signing in could be seen there.
 */
export interface OwnNode {
  origin: string;
  dataDir: string;
  /** Everything the process has printed. */
  output: () => string;
  /** Run the command-line client on the node's machine, and read what it printed as JSON. */
  cli: (...args: string[]) => Promise<unknown>;
  /** The owner's own token, to look for where it must not be. */
  localToken: string;
  /** Type a line in the node's terminal. Only for a node started with a seat. */
  type: (line: string) => void;
  /** Let this much time pass on the node's clock. */
  advance: (ms: number) => Promise<void>;
  /** Kill the process and start it again on the same data and the same address. */
  restart: () => Promise<void>;
  stop: () => Promise<void>;
}

/** Somebody sits at the node's own machine: it runs in a terminal they can type in, and opens windows on their screen. */
export interface Seat {
  /** The X display the windows open on. */
  display: string;
  /** More of the node's own arguments. */
  args: readonly string[];
}

/**
 * Chromium keeps no sandbox for root, so a node that has to decode a picture cannot run as root. Where the suite does, as
 * in a container, such a node and the Git project it works on belong to the system's ordinary user instead.
 */
export const ORDINARY_USER = process.getuid?.() === 0 ? { uid: 65_534, gid: 65_534 } : undefined;

const ROOT = join(import.meta.dirname, "..", "..", "..");
const CLOCK = pathToFileURL(join(import.meta.dirname, "fixtures", "moved-clock.mjs")).href;

async function freePort(): Promise<number> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const { port } = holder.address() as AddressInfo;
  await new Promise<void>((resolve) => holder.close(() => resolve()));
  return port;
}

/** A scripted model and voice, no provider key from the developer's shell, no Marketplace, and no screen to find. */
function serverEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CC_MODEL_FIXTURE: "1",
    CC_SESSION_FIXTURE: "1",
    CC_VOICE_FIXTURE: "1",
    CC_OFFICIAL_MARKETPLACE: "off",
    CC_WEB_DIST: join(ROOT, "apps", "web", "dist"),
    GEMINI_API_KEY: "",
    TYPESAFE_API_KEY: "",
    OPENROUTER_API_KEY: "",
    ...extra,
  };
  for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "PULSE_SERVER", "DBUS_SESSION_BUS_ADDRESS"]) delete env[name];
  return env;
}

const quoted = (word: string): string => `'${word.replaceAll("'", String.raw`'\''`)}'`;

/**
 * `fixtures` are gates of the node's own environment a journey turns on, such as a stand-in service. `host` is the private
 * address of a node that other devices may open, the way one on a VPN is started.
 */
export async function startOwnNode(
  label: string,
  fixtures: Record<string, string> = {},
  user?: typeof ORDINARY_USER,
  seat?: Seat,
  host = "127.0.0.1",
): Promise<OwnNode> {
  const directory = mkdtempSync(join(tmpdir(), "clarkcant-own-node-"));
  if (user) chownSync(directory, user.uid, user.gid);
  const dataDir = join(directory, "data");
  const clock = join(directory, "clock");
  const pid = join(directory, "pid");
  writeFileSync(clock, "0");
  const port = await freePort();
  const origin = `http://${host}:${String(port)}`;
  let output = "";
  let child: ChildProcess;
  let exited: Promise<void>;
  const kill = async (): Promise<void> => {
    if (child.exitCode === null) {
      // In a terminal the child is the terminal, which ends with the node in it.
      if (seat) process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
      else child.kill("SIGKILL");
    }
    await exited;
  };
  const stop = async (): Promise<void> => {
    await kill();
    await removeTestDirectory(directory);
  };
  const start = async (): Promise<void> => {
    const seen = output.length;
    const args = ["--import", CLOCK, "apps/runtime/src/main.ts", "--no-env-file", "--data-dir", dataDir, "--port", String(port), "--label", label, ...(host === "127.0.0.1" ? [] : ["--host", host, "--trusted-network"]), ...(seat?.args ?? [])];
    const started = serverEnvironment({ ...fixtures, CC_TEST_CLOCK_FILE: clock, ...(user && { HOME: directory }) });
    if (seat) Object.assign(started, { DISPLAY: seat.display, SHELL: "/bin/sh" });
    child = seat
      ? spawn(
          "script",
          ["-qfec", `stty cols 200 rows 50; echo $$ > ${quoted(pid)}; exec ${[process.execPath, ...args].map(quoted).join(" ")}`, "/dev/null"],
          { cwd: ROOT, env: started, stdio: ["pipe", "pipe", "pipe"], ...user },
        )
      : spawn(process.execPath, args, { cwd: ROOT, env: started, stdio: ["ignore", "pipe", "pipe"], ...user });
    // Decoded as one stream: a letter of a prompt can come in two pieces.
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", (text: string) => (output += text));
    exited = new Promise<void>((resolve) => child.on("close", () => resolve()));

    const deadline = Date.now() + 30_000;
    while (!output.slice(seen).includes("listening on")) {
      if (Date.now() > deadline || child.exitCode !== null) {
        await stop();
        throw new Error(`the node did not start:\n${output}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await start();

  const { localToken } = JSON.parse(readFileSync(join(dataDir, "identity.json"), "utf8")) as { localToken: string };
  // A classic run (playwright.config.ts) keeps every node's journeys on the classic layout, as the shared node is.
  if (process.env.CC_E2E_LAYOUT === "classic") {
    const chosen = await fetch(`${origin}/preferences/experience.shell`, {
      method: "PUT",
      headers: { authorization: `Bearer ${localToken}`, "content-type": "application/json" },
      body: JSON.stringify({ value: "classic" }),
    });
    if (!chosen.ok) throw new Error(`could not choose the classic layout: ${String(chosen.status)}`);
  }
  const cli = (...args: string[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        ["apps/cli/src/main.ts", "--url", origin, "--data-dir", dataDir, "--json", ...args],
        { cwd: ROOT, env: serverEnvironment({}) },
        (failure, stdout, stderr) => (failure === null ? resolve(JSON.parse(stdout)) : reject(new Error(stderr || failure.message))),
      );
    });
  let ahead = 0;
  const advance = async (ms: number): Promise<void> => {
    ahead += ms;
    writeFileSync(clock, String(ahead));
    // Longer than the clock takes to be looked at.
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  const restart = async (): Promise<void> => {
    await kill();
    await start();
  };
  const type = (line: string): void => { child.stdin?.write(`${line}\r`); };
  return { origin, dataDir, output: () => output, cli, localToken, type, advance, restart, stop };
}
