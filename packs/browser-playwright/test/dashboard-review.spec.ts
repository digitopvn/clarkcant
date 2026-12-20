import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digestSchema } from "@clarkcant/contracts";
import { chromium } from "playwright";
import { beforeAll, expect, it, vi } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import * as pack from "../src/index.ts";
import { MAX_CAPTURE_BYTES } from "../src/capture.ts";
import { checkedReview, reviewInProcess } from "../src/dashboard-review.ts";
import { inspectReviewPng } from "../src/inspect-captures.ts";
import { protectedWorkerEnvironment } from "../src/protected-process.ts";

const input = {
  nodeId: "node_local", projectName: "Sổ tay", taskId: "task_1", conversationId: "conv_2", language: "vi" as const,
  signInUrl: "http://127.0.0.1:18700/login", documentUrl: "http://127.0.0.1:18700/read",
  accountSelector: "#account", signedOutSelector: "#signed-out",
};
const digestOf = (bytes: Uint8Array) => digestSchema.parse("sha256:" + createHash("sha256").update(bytes).digest("hex"));
let frame: { png: string; digest: string; width: number; height: number; maskCount: number };
const regions: (typeof frame)[] = [];

beforeAll(async () => {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const width = 1280, height = 720;
    const page = await browser.newPage({ offline: true, viewport: { width, height } });
    await page.setContent("<header>Private reader</header><main style='margin-top:200px'>Overview</main>");
    const bytes = await page.screenshot();
    const digest = digestOf(bytes);
    const image = await inspectReviewPng(browser, {
      bytes, digest, width, height, contentType: "image/png",
      mask: { sourceDigest: digest, space: "image-px", rectangles: [{ x: 0, y: 0, width, height: 100 }] },
    }, AbortSignal.timeout(15_000));
    if (!image?.ok || image.digest === digest) throw new Error("No verified masked PNG.");
    frame = { width, height, digest: image.digest, maskCount: 1, png: Buffer.from(image.bytes).toString("base64") };
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.setContent("<main style='background:black;height:45px'></main>Chart");
    for (const [width, height] of [[511, 247], [1281, 240], [320, 721]] as const) {
      const bytes = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
      regions.push({ width, height, maskCount: 1, digest: digestOf(bytes), png: bytes.toString("base64") });
    }
  } finally {
    await browser.close();
  }
}, 60_000);

// Use an actual JSON IPC channel, including queued messages, disconnection and process exit.
// The offline PNG travels through stdin so it appears in neither a file nor the process arguments.
function operator(script: string, request = input) {
  const child = spawn(process.execPath, ["--input-type=module"], {
    env: protectedWorkerEnvironment(), stdio: ["pipe", "ignore", "ignore", "ipc"], serialization: "json",
    detached: process.platform !== "win32", windowsHide: true,
  });
  child.stdin!.end(`
    import assert from "node:assert/strict";
    process.once("message", (start) => {
      const { session } = start;
      assert.deepEqual(start, { type: "start", session, ...${JSON.stringify(request)} });
      const back = { type: "handback", session };
      const image = { type: "reviewed", session, ...${JSON.stringify(frame)} };
      const finish = (value) => process.send(value, () => process.disconnect());
      function handback(release) {
        process.once("message", (reply) => {
          if (reply.type === "cancel") {
            assert.deepEqual(reply, { type: "cancel", session });
            process.exitCode = 23;
            return process.disconnect();
          }
          assert.deepEqual(reply, { type: "allow", session });
          release();
        });
        process.send(back);
      }
      ${script}
    });
  `);
  return child;
}

const release = () => operator("handback(() => finish(image));");
const current = async () => true;

it("returns only one exact masked revision after clean shutdown and three successful checks", async () => {
  let checks = 0;
  let child: ChildProcess | undefined;
  const result = await reviewInProcess(input, AbortSignal.timeout(10_000), async () => {
    checks++;
    if (checks === 3) return child?.exitCode === 0 && !child.connected;
    return true;
  }, () => child = release());
  expect(checks).toBe(3);
  const { png, ...metadata } = frame;
  expect(result).toEqual({ ...metadata, bytes: Buffer.from(png, "base64") });
});

it("passes a sidebar preference only to the operator and still requires fresh handback", async () => {
  const request = { ...input, preferWithoutSidebar: true as const };
  const launch = () => operator("handback(() => finish(image));", request);
  let checks = 0;
  expect(await reviewInProcess(request, AbortSignal.timeout(10_000), async () => ++checks !== 2, launch)).toBeUndefined();
  expect(checks).toBe(2);
  const { png, ...metadata } = frame;
  expect(await reviewInProcess(request, AbortSignal.timeout(10_000), current, launch))
    .toEqual({ ...metadata, bytes: Buffer.from(png, "base64") });
});

it("keeps operator selection private and refuses a piped terminal before asking for authority", async () => {
  for (const name of ["reviewInProcess", "checkedReview", "checkedDashboardStart", "protectedWorkerEnvironment"]) {
    expect(pack).not.toHaveProperty(name);
  }
  const entry = new URL("../src/index.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { requestDashboardReview } from ${JSON.stringify(entry)};
    await requestDashboardReview(${JSON.stringify(input)}, new AbortController().signal, async () => {
      process.exitCode = 1;
      return false;
    });
  `], { env: protectedWorkerEnvironment(), stdio: "ignore" });
  expect((await once(child, "close"))[0]).toBe(0);
});

it("excludes inherited debug settings, runtime options and credentials from the owner process", () => {
  const names = ["PWDEBUG", "DEBUG", "NODE_OPTIONS", "OPENAI_API_KEY", "GITHUB_TOKEN", "PLAYWRIGHT_WS_ENDPOINT"];
  try {
    for (const name of names) vi.stubEnv(name, randomUUID());
    const env = protectedWorkerEnvironment();
    expect(env.NODE_V8_COVERAGE).toBe("");
    for (const name of names) expect(name in env).toBe(false);
    if (process.platform === "win32") expect(env.SystemRoot).toBe(process.env.SystemRoot);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("rejects stale, extended, noncanonical, oversized, unmasked or corrupt results", () => {
  const session = randomUUID();
  const message = { ...frame, session, type: "reviewed" };
  const corrupt = Buffer.from(frame.png, "base64");
  corrupt.writeUInt32BE(0, corrupt.length - 4);
  for (const change of [
    { type: "frame" }, { session: randomUUID() }, { label: "private" }, { maskCount: 0 }, { maskCount: 1.5 },
    { maskCount: 129 }, { width: 1279 }, { height: 721 }, { digest: "sha256:" + "0".repeat(64) },
    { png: frame.png + " " }, { png: corrupt.toString("base64"), digest: digestOf(corrupt) },
    { png: "A".repeat(4 * Math.ceil(MAX_CAPTURE_BYTES / 3) + 4) },
  ]) expect(checkedReview({ ...message, ...change }, session)).toBeUndefined();
  expect(checkedReview({ ...message, maskCount: 128 }, session)?.maskCount).toBe(128);
});

it("accepts the exact reviewed region while bounding its decoded size by the protected viewport", () => {
  const session = randomUUID();
  for (const { png, ...metadata } of regions) {
    const message = { type: "reviewed", session, png, ...metadata };
    if (metadata.width > 1280 || metadata.height > 720) {
      expect(checkedReview(message, session)).toBeUndefined();
      continue;
    }
    expect(checkedReview(message, session)).toEqual({ bytes: Buffer.from(png, "base64"), ...metadata });
    for (const change of [{ width: 1280 }, { height: 720 }, { height: metadata.height + 1 }, { width: 0 }, { digest: frame.digest }]) {
      expect(checkedReview({ ...message, ...change }, session)).toBeUndefined();
    }
  }
});

for (const [name, script] of [
  ["premature image", "finish(image)"],
  ["explicit refusal", "finish({ type: 'refused', session })"],
  ["unexpected handback field", "finish({ ...back, extra: true })"],
  ["stale handback", "finish({ ...back, session: 'old' })"],
  ["duplicate handback", "process.send(back); finish(back)"],
  ["duplicate result", "handback(() => { process.send(image); finish(image); })"],
  ["late refusal", "handback(() => { process.send(image); finish({ type: 'refused', session }); })"],
  ["channel loss", "handback(() => process.disconnect())"],
  ["child failure", "handback(() => { process.exitCode = 1; finish(image); })"],
] as const) {
  it("discards the entire session on " + name, async () => {
    expect(await reviewInProcess(input, AbortSignal.timeout(10_000), current, () => operator(script))).toBeUndefined();
  });
}

it("stops at each authorization boundary, including when the owner is waiting for handback", async () => {
  for (const deniedAt of [1, 2, 3]) {
    let checks = 0;
    let child: ChildProcess | undefined;
    const result = await reviewInProcess(input, AbortSignal.timeout(10_000),
      async () => ++checks !== deniedAt, () => child = release());
    expect(result).toBeUndefined();
    expect(checks).toBe(deniedAt);
    if (deniedAt === 1) expect(child).toBeUndefined();
    if (deniedAt === 2) expect(child?.exitCode).toBe(23);
  }
});

it("discards late authorization and keeps Stop responsive even when policy never settles", async () => {
  for (const stoppedAt of [1, 2, 3]) {
    const stop = new AbortController();
    let checks = 0;
    const result = await reviewInProcess(input, stop.signal, async () => {
      if (++checks !== stoppedAt) return true;
      stop.abort();
      return new Promise<boolean>(() => undefined);
    }, release);
    expect(result).toBeUndefined();
    expect(checks).toBe(stoppedAt);
  }
});

it("rejects a frame while the handback check is still pending", async () => {
  let checks = 0;
  const signal = AbortSignal.timeout(10_000);
  const result = await reviewInProcess(input, signal, async () => {
    if (++checks === 1) return true;
    return new Promise<boolean>(() => undefined);
  }, () => operator("process.send(back); finish(image)"));
  expect(result).toBeUndefined();
  expect(checks).toBe(2);
  expect(signal.aborted).toBe(false);
});

it("discards a valid frame on Stop before the child closes", async () => {
  const stop = new AbortController();
  let checks = 0;
  const result = await reviewInProcess(input, stop.signal, async () => { checks++; return true; }, () => {
    const child = operator("handback(() => { process.once('message', () => process.disconnect()); process.send(image); })");
    child.on("message", (message) => {
      if ((message as { type: string }).type === "reviewed") queueMicrotask(() => stop.abort());
    });
    return child;
  });
  expect(result).toBeUndefined();
  expect(checks).toBe(2);
  expect(stop.signal.aborted).toBe(true);
});

it("does not start a second prompt while the first is open or retry after a failed check", async () => {
  let checks = 0;
  const first = reviewInProcess(input, AbortSignal.timeout(10_000), async () => {
    if (++checks === 2) throw new Error("private diagnostic");
    return true;
  }, release);
  expect(await reviewInProcess(input, AbortSignal.timeout(10_000), current, release)).toBeUndefined();
  expect(await first).toBeUndefined();
  expect(checks).toBe(2);
});

it("requires an exact bound destination before checking authority or starting a child", async () => {
  let checks = 0;
  for (const invalid of [
    { projectName: "Atlas\nREADY" }, { taskId: "conv_2" }, { documentUrl: "https://example.org/view" },
    { signInUrl: input.documentUrl }, { expectedAccount: "private" }, { output: "file" }, { session: randomUUID() },
  ]) {
    expect(await reviewInProcess({ ...input, ...invalid }, AbortSignal.timeout(10_000),
      async () => { checks++; return false; }, release)).toBeUndefined();
  }
  expect(checks).toBe(0);
});

it("bounds the shutdown wait and reaps a child that ignores cancellation before the node deadline", async () => {
  expect(await pack.drainDashboardReview(0)).toBe(true);
  const stop = new AbortController();
  let child: ChildProcess | undefined;
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => { ready = resolve; });
  const task = reviewInProcess(input, stop.signal, current, () => {
    child = operator("process.on('message', () => {}); setTimeout(() => process.exit(1), 15000); process.send(back)");
    child.once("message", ready);
    return child;
  });
  try {
    await Promise.race([task, waiting]);
    stop.abort();
    expect(await pack.drainDashboardReview(20)).toBe(false);
    expect(await pack.drainDashboardReview(4_000)).toBe(true);
    expect(await task).toBeUndefined();
    expect(child?.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    pack.stopDashboardReviewNow();
    await task;
  }
});

function running(pid: number) {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
      return stat[stat.lastIndexOf(")") + 2] !== "Z";
    }
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

it("reaps the live operator and its sandboxed Chromium on a second shutdown signal", async () => {
  // A forced browser exit can skip Playwright's profile cleanup. Keep all scratch files under a test-owned root.
  const directory = mkdtempSync(join(tmpdir(), "clarkcant-review-stop-"));
  const stop = new AbortController();
  let started!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => { started = resolve; });
  let child: ChildProcess | undefined;
  const task = reviewInProcess(input, stop.signal, current, () => {
    child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { chromium } from "@playwright/test";
      process.on("message", () => {});
      const browser = await chromium.launch({ chromiumSandbox: true, timeout: 15000 });
      const session = await browser.newBrowserCDPSession();
      const { processInfo } = await session.send("SystemInfo.getProcessInfo");
      process.stdout.write(String(processInfo.find((p) => p.type === "browser").id));
      setTimeout(() => process.exit(1), 15000);
    `], {
      env: { ...protectedWorkerEnvironment(), TEMP: directory, TMP: directory, TMPDIR: directory },
      detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "ignore", "ipc"],
    });
    child.stdout!.once("data", (chunk: Buffer) => started(Number(chunk.toString())));
    return child;
  });
  try {
    const browserPid = await Promise.race([ready, task.then(() => 0)]);
    expect(browserPid).toBeGreaterThan(1);
    expect(running(browserPid)).toBe(true);
    stop.abort();
    pack.stopDashboardReviewNow();
    expect(await pack.drainDashboardReview(4_000)).toBe(true);
    expect(await task).toBeUndefined();
    expect(child?.exitCode !== null || child.signalCode !== null).toBe(true);
    await vi.waitFor(() => expect(running(browserPid)).toBe(false), { timeout: 3_000 });
    pack.stopDashboardReviewNow();
  } finally {
    pack.stopDashboardReviewNow();
    await task;
    await removeTestDirectory(directory);
  }
}, 60_000);
