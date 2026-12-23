import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { conversationIdSchema, nodeIdSchema, taskIdSchema } from "@clarkcant/contracts";
import { MAX_CAPTURE_BYTES } from "./capture.ts";
import { completePng } from "./inspect-captures.ts";
import { approvedDashboardScope, protectedWorkerEnvironment, UUID, type DashboardScope } from "./protected-process.ts";

type Input = DashboardScope & {
  nodeId: string;
  projectName: string;
  taskId: string;
  conversationId: string;
  language: "en" | "vi";
  preferWithoutSidebar?: true;
};
type Start = Input & { type: "start"; session: string };
type Reviewed = { bytes: Uint8Array; digest: string; width: number; height: number; maskCount: number };
const LIMIT_MS = 5 * 60_000;
const STOP_GRACE_MS = 1_500;
type ActiveReview = { ended: AbortController; done: Promise<void>; child?: ChildProcess };
let active: ActiveReview | undefined;

// Playwright starts Chromium in a separate POSIX group. Read only numeric process relationships,
// and accept a group only when its leader descends from our still-live, isolated operator.
function browserGroups(root: number) {
  const groups: number[] = [];
  const result = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid="], {
    encoding: "utf8", env: { LANG: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 500, killSignal: "SIGKILL",
  });
  if (result.status !== 0) return groups;
  const rows = result.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  if (!rows.some(([pid, parent, group]) => pid === root && parent === process.pid && group === root)) return groups;
  const owned = new Set([root]);
  for (const parent of owned) {
    for (const [pid, ppid, group] of rows) {
      if (ppid !== parent || !pid || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) continue;
      owned.add(pid);
      if (group === pid) groups.push(pid);
    }
  }
  return groups;
}

// Called immediately before process.exit on a second shutdown signal. An asynchronous tree kill
// or a delayed timer may never run. Never target a stored PID after the operator has exited.
function killOperator(child: ChildProcess) {
  const pid = child.pid;
  if (!pid || !Number.isSafeInteger(pid) || pid <= (process.platform === "win32" ? 4 : 1) ||
    pid === process.pid || pid === process.ppid ||
    child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") {
      const root = process.env.SystemRoot;
      if (root && isAbsolute(root) && spawnSync(join(root, "System32", "taskkill.exe"),
        ["/pid", String(pid), "/T", "/F"], {
          env: { SystemRoot: root }, stdio: "ignore", windowsHide: true, timeout: 750, killSignal: "SIGKILL",
        }).status === 0) return;
    } else {
      for (const group of browserGroups(pid)) {
        try { process.kill(-group, "SIGKILL"); } catch { /* The browser already closed. */ }
      }
      process.kill(-pid, "SIGKILL");
      return;
    }
  } catch {
    // The platform helper may be unavailable. The direct child handle still identifies our operator.
  }
  try { child.kill("SIGKILL"); } catch { /* Already exited. */ }
}

export function stopDashboardReviewNow(): void {
  const review = active;
  review?.ended.abort();
  if (review?.child) killOperator(review.child);
}

export async function drainDashboardReview(timeoutMs: number): Promise<boolean> {
  if (!active) return true;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([active.done.then(() => true), new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function validReviewSession(session: unknown): session is string {
  return typeof session === "string" && UUID.test(session);
}

// Both ends reconstruct the whole request. No account, output path, approval or extra terminal text can ride along.
export function checkedDashboardStart(message: unknown): Start | undefined {
  if (!message || typeof message !== "object") return;
  const { session, nodeId, projectName, taskId, conversationId, language,
    signInUrl, documentUrl, accountSelector, signedOutSelector, preferWithoutSidebar } = message as Start;
  const start: Start = { type: "start", session, nodeId, projectName, taskId, conversationId, language,
    signInUrl, documentUrl, accountSelector, signedOutSelector, ...(preferWithoutSidebar === true ? { preferWithoutSidebar } : {}) };
  if (!isDeepStrictEqual(message, start) || !validReviewSession(session) ||
    !approvedDashboardScope(start) || !nodeIdSchema.safeParse(nodeId).success ||
    !taskIdSchema.safeParse(taskId).success || !conversationIdSchema.safeParse(conversationId).success ||
    typeof projectName !== "string" || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,99}$/u.test(projectName) ||
    (language !== "en" && language !== "vi")) return;
  return start;
}

export function checkedReview(message: unknown, session: string): Reviewed | undefined {
  if (!message || typeof message !== "object") return;
  const { png, digest, width, height, maskCount } = message as Omit<Reviewed, "bytes"> & { png: string };
  if (!isDeepStrictEqual(message, { type: "reviewed", session, png, digest, width, height, maskCount }) ||
    !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2 || width > 1280 || height > 720 ||
    !Number.isSafeInteger(maskCount) || maskCount < 1 || maskCount > 128 ||
    typeof png !== "string" || png.length > 4 * Math.ceil(MAX_CAPTURE_BYTES / 3)) return;
  const bytes = Buffer.from(png, "base64");
  if (bytes.length > MAX_CAPTURE_BYTES || bytes.toString("base64") !== png || !completePng(bytes, width, height) ||
    "sha256:" + createHash("sha256").update(bytes).digest("hex") !== digest) return;
  return { bytes, digest, width, height, maskCount };
}

/** The local operator owns the terminal, sign-in and masking. Only the approved revision can return to the host. */
export async function requestDashboardReview(
  input: Input, signal: AbortSignal, current: () => Promise<boolean>,
): Promise<Reviewed | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  return reviewInProcess(input, signal, current, () => fork(new URL("../../../tools/dashboard-review-child.mjs", import.meta.url), [], {
    env: protectedWorkerEnvironment(), execArgv: [], detached: process.platform !== "win32",
    stdio: ["inherit", "inherit", "ignore", "ipc"], serialization: "json",
  }));
}

// Only pack-internal tests can substitute an operator. Never run two prompts against the same terminal.
export async function reviewInProcess(
  input: Input, stop: AbortSignal, current: () => Promise<boolean>, launch: () => ChildProcess,
): Promise<Reviewed | undefined> {
  if (active) return;
  const ended = new AbortController();
  let complete!: () => void;
  const review: ActiveReview = { ended, done: new Promise<void>((resolve) => { complete = resolve; }) };
  active = review;
  try {
    if ("session" in input || "type" in input) return;
    const start = checkedDashboardStart({ ...input, type: "start", session: randomUUID() });
    if (!start || stop.aborted) return;
    const deadline = performance.now() + LIMIT_MS;
    const signal = AbortSignal.any([stop, ended.signal, AbortSignal.timeout(LIMIT_MS)]);
    const canceled = new Promise<false>((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
    const live = () => !signal.aborted && performance.now() < deadline;
    const authorized = async () => live() && await Promise.race([current(), canceled]) === true && live();
    if (!await authorized() || signal.aborted) return;
    review.child = launch();
    const image = await exchange(review.child, start, signal, authorized);
    delete review.child;
    return image && await authorized() && !signal.aborted ? image : undefined;
  } catch {
    // Operator and authorization failures may contain private details.
    return;
  } finally {
    ended.abort();
    active = undefined;
    complete();
  }
}

function exchange(child: ChildProcess, start: Start, signal: AbortSignal, authorized: () => Promise<boolean>) {
  return new Promise<Reviewed | undefined>((resolve) => {
    const { session } = start;
    let state: "started" | "checking" | "allowed" | "received" | "canceled" | "closed" = "started";
    let image: Reviewed | undefined;
    let kill: NodeJS.Timeout | undefined;
    function finish(code: number | null) {
      clearTimeout(kill);
      signal.removeEventListener("abort", cancel);
      resolve(code === 0 && state === "received" && !signal.aborted ? image : undefined);
      state = "closed";
    }
    function cancel() {
      if (state === "canceled" || state === "closed") return;
      image = undefined;
      state = "canceled";
      if (child.exitCode !== null || child.signalCode !== null) return finish(null);
      kill = setTimeout(() => killOperator(child), STOP_GRACE_MS);
      if (!child.connected) return;
      const disconnect = () => { if (child.connected) child.disconnect(); };
      try {
        child.send({ type: "cancel", session }, disconnect);
      } catch {
        disconnect();
      }
    }
    function send(message: Start | { type: "allow"; session: string }) {
      if (signal.aborted || !child.connected) return cancel();
      try {
        child.send(message, (error) => { if (error) cancel(); });
      } catch {
        cancel();
      }
    }
    async function handback() {
      state = "checking";
      if (!await authorized() || state !== "checking") return cancel();
      state = "allowed";
      send({ type: "allow", session });
    }
    child.on("message", (message, handle) => {
      if (signal.aborted || handle) return cancel();
      if (state === "started" && isDeepStrictEqual(message, { type: "handback", session })) {
        void handback().catch(cancel);
        return;
      }
      if (state !== "allowed") return cancel();
      image = checkedReview(message, session);
      if (!image) return cancel();
      state = "received";
    });
    child.on("error", cancel);
    child.once("disconnect", () => { if (state !== "received") cancel(); });
    // A parent disconnect can omit close on Windows. Success waits for all queued replies and a clean exit.
    child.once("exit", (code) => { if (state === "canceled") finish(code); });
    child.once("close", finish);
    signal.addEventListener("abort", cancel, { once: true });
    send(start);
  });
}
