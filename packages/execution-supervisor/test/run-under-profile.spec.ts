import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BUILTIN_PROFILES, runUnderProfile, type ExecutionProfile } from "../src/index.ts";

const inspect = BUILTIN_PROFILES["read-only-inspect"]!;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-profile-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const node = (script: string, profile: ExecutionProfile = inspect, extra: { signal?: AbortSignal } = {}) =>
  runUnderProfile({ command: process.execPath, args: ["-e", script], cwd: dir, profile, ...extra });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    // A killed process that nobody has collected yet still answers; it is not running.
    return process.platform !== "linux" || !/\) Z /u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

describe("running under a profile", () => {
  it("does not hand the child a credential the node holds", async () => {
    process.env["OPENAI_API_KEY"] = "synthetic";
    try {
      const outcome = await node("process.stdout.write(String(process.env.OPENAI_API_KEY))");
      expect(outcome).toMatchObject({ status: "exited", code: 0, stdout: "undefined" });
    } finally {
      delete process.env["OPENAI_API_KEY"];
    }
  });

  it("refuses containment it cannot provide instead of running a plain process", async () => {
    const marker = join(dir, "ran");
    const outcome = await node(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`, BUILTIN_PROFILES["virtual-desktop"]!);
    expect(outcome.status).toBe("refused");
    expect(existsSync(marker)).toBe(false);
  });

  it("does not start a run that was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const marker = join(dir, "ran");
    const outcome = await node(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`, inspect, { signal: controller.signal });
    expect(outcome.status).toBe("cancelled");
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("stops what the command itself started", async () => {
    const pidFile = join(dir, "grandchild.pid");
    const script = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
      setInterval(() => {}, 1000);
    `;
    const outcome = await node(script, { ...inspect, timeoutMs: 2_000 });
    expect(outcome.status).toBe("timeout");
    const pid = Number(readFileSync(pidFile, "utf8"));
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(alive(pid)).toBe(false);
  });
});
