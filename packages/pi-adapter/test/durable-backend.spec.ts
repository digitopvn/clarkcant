import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { COMPACTING, CRASH_POINTS, type CrashPoint, GOAL, RUN_ID, answer, note, scriptedBackend, type Scripted } from "./fixtures/durable-run.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/durable-run.ts", import.meta.url));
const directories: string[] = [];
const backends: { close(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const workDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), "cc-durable-"));
  directories.push(directory);
  return directory;
};
const backendOn = (script: Scripted) => {
  const made = scriptedBackend(script);
  backends.push(made.backend);
  return made;
};
const reads = (directory: string): number => {
  try {
    return readFileSync(join(directory, "reads.log"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};

/** Run a process to the crash point and kill it there without letting it close anything. */
async function crashedAt(point: CrashPoint): Promise<string> {
  const directory = workDirectory();
  const child = spawn(process.execPath, [FIXTURE, directory, point], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("AT")) resolve();
    });
    child.once("exit", (code) => reject(new Error(`ended with ${String(code)} before ${point}: ${errors}`)));
  });
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await gone;
  return directory;
}

describe("the durable execution backend", () => {
  it("records itself as the owner, reads through the host's tool and answers", async () => {
    const directory = workDirectory();
    const { backend } = backendOn({ directory, steps: [note, answer("ship it")] });
    expect(backend.owns(RUN_ID)).toBe(false);

    await backend.admit({ runId: RUN_ID, goal: GOAL });

    expect(backend.owns(RUN_ID)).toBe(true);
    await expect(backend.result(RUN_ID)).resolves.toEqual({ status: "done", text: "ship it" });
    await backend.admit({ runId: RUN_ID, goal: GOAL });
    await expect(backend.admit({ runId: RUN_ID, goal: "something else" })).rejects.toThrow(/another request/);
    expect(reads(directory)).toBe(1);
    const usage = await backend.usage(RUN_ID);
    expect(usage.inputTokens).toBeGreaterThan(0);
    expect(usage.outputTokens).toBeGreaterThan(0);
  });

  it("asks the host again before each tool call", async () => {
    const directory = workDirectory();
    const { backend } = backendOn({ directory, steps: [note, answer("refused")], onAuthorize: (tool) => tool === undefined });

    await backend.admit({ runId: RUN_ID, goal: GOAL });

    await expect(backend.result(RUN_ID)).resolves.toMatchObject({ status: "done" });
    expect(reads(directory)).toBe(0);
  });

  it("stops a run that has passed its deadline", async () => {
    const { backend } = backendOn({
      directory: workDirectory(),
      steps: [answer("word ".repeat(400))],
      tokensPerSecond: 20,
      limits: { deadlineMs: 200 },
    });

    await backend.admit({ runId: RUN_ID, goal: GOAL });

    await expect(backend.result(RUN_ID)).resolves.toEqual({ status: "failed", reason: "deadline" });
  });

  it("keeps a finished run's answer when reopened after its deadline", async () => {
    const directory = workDirectory();
    const first = backendOn({ directory, steps: [answer("early")], limits: { deadlineMs: 400 } });
    await first.backend.admit({ runId: RUN_ID, goal: GOAL });
    await expect(first.backend.result(RUN_ID)).resolves.toEqual({ status: "done", text: "early" });
    await first.backend.close();
    await new Promise((resolve) => setTimeout(resolve, 450));

    const again = backendOn({ directory, steps: [] });

    await expect(again.backend.resumeOwnedWork()).resolves.toEqual([]);
    await expect(again.backend.result(RUN_ID)).resolves.toEqual({ status: "done", text: "early" });
  });

  it("stops the run's work and keeps it stopped after reopening", async () => {
    const directory = workDirectory();
    const first = backendOn({ directory, steps: [answer("word ".repeat(400))], tokensPerSecond: 20 });
    await first.backend.admit({ runId: RUN_ID, goal: GOAL });

    await first.backend.stop(RUN_ID);

    await expect(first.backend.result(RUN_ID)).resolves.toEqual({ status: "stopped" });
    await expect(first.backend.submit(RUN_ID, { requestId: "f", text: "more", mode: "follow-up" })).rejects.toThrow(/ended/);
    await first.backend.close();
    const again = backendOn({ directory, steps: [] });
    await expect(again.backend.resumeOwnedWork()).resolves.toEqual([]);
    expect(again.faux.state.callCount).toBe(0);
  });

  it("is held by one owner at a time", async () => {
    const directory = workDirectory();
    const first = backendOn({ directory, steps: [answer("ok")] });
    await first.backend.admit({ runId: RUN_ID, goal: GOAL });
    const second = backendOn({ directory, steps: [] });

    await expect(second.backend.result(RUN_ID)).rejects.toThrow(/Another process/);
  });

  it("does not write the owner record of a run another holder has locked", async () => {
    const directory = workDirectory();
    const runDirectory = join(directory, createHash("sha256").update(RUN_ID).digest("hex"));
    mkdirSync(runDirectory);
    const holder = new DatabaseSync(join(runDirectory, "owner.lock"));
    holder.exec("BEGIN EXCLUSIVE");
    const { backend } = backendOn({ directory, steps: [] });

    await expect(backend.admit({ runId: RUN_ID, goal: GOAL })).rejects.toThrow(/Another process/);

    expect(existsSync(join(runDirectory, "owner.json"))).toBe(false);
    holder.close();
  });

  it("reports a stored run it cannot resume", async () => {
    const directory = workDirectory();
    mkdirSync(join(directory, "broken"));
    writeFileSync(join(directory, "broken", "owner.json"), "{");
    const failed: string[] = [];
    const { backend } = backendOn({ directory, steps: [], onResumeError: (entry) => failed.push(entry) });

    await expect(backend.resumeOwnedWork()).resolves.toEqual([]);

    expect(failed).toEqual(["broken"]);
  });

  it("starts a goal whose owner was recorded but never submitted", async () => {
    const directory = workDirectory();
    const first = backendOn({ directory, steps: [answer("word ".repeat(400))], tokensPerSecond: 20 });
    await first.backend.admit({ runId: RUN_ID, goal: GOAL });
    await first.backend.close();
    const runDirectory = join(directory, readdirSync(directory)[0] ?? "");
    for (const file of readdirSync(runDirectory)) {
      if (file.startsWith("session.sqlite")) rmSync(join(runDirectory, file));
    }

    const again = backendOn({ directory, steps: [answer("from the record")] });
    await again.backend.resumeOwnedWork();

    await expect(again.backend.result(RUN_ID)).resolves.toEqual({ status: "done", text: "from the record" });
  });

  it("does not resume work the host no longer allows", async () => {
    const directory = await crashedAt("before-model-request");
    const { backend, faux } = backendOn({ directory, steps: [answer("no")], onAuthorize: () => false });

    await expect(backend.resumeOwnedWork()).resolves.toEqual([]);
    await expect(backend.result(RUN_ID)).resolves.toEqual({ status: "failed", reason: "not-allowed" });
    expect(faux.state.callCount).toBe(0);
  });

  it("does not resume work by admitting it again once the host disallows it", async () => {
    const directory = await crashedAt("before-model-request");
    const { backend, faux } = backendOn({ directory, steps: [answer("no")], onAuthorize: () => false });

    await expect(backend.admit({ runId: RUN_ID, goal: GOAL })).rejects.toThrow(/no longer allows/);

    expect(faux.state.callCount).toBe(0);
  });

  it("refuses a tool whose implementation changed while the work was suspended", async () => {
    const directory = await crashedAt("during-tool");
    const { backend } = backendOn({ directory, steps: [answer("without it")], version: "2" });

    await backend.resumeOwnedWork();

    await expect(backend.result(RUN_ID)).resolves.toEqual({ status: "done", text: "without it" });
    expect(reads(directory)).toBe(1);
  });
});

describe("a killed process", () => {
  /** What the resumed run is asked of the model, and how often the read has happened in all. */
  const expected: Record<Exclude<CrashPoint, "after-stop">, { steps: Scripted["steps"]; requests: number; reads: number }> = {
    "before-model-request": { steps: [answer("done")], requests: 1, reads: 0 },
    "during-stream": { steps: [answer("done")], requests: 1, reads: 0 },
    "before-tool": { steps: [answer("done")], requests: 1, reads: 1 },
    "during-tool": { steps: [answer("done")], requests: 1, reads: 2 },
    "after-tool-result": { steps: [answer("done")], requests: 1, reads: 1 },
    "during-compaction": { steps: [answer("summary"), answer("done")], requests: 2, reads: 1 },
    "queued-follow-up": { steps: [answer("done"), answer("and the date")], requests: 2, reads: 0 },
    "queued-steer": { steps: [answer("done"), answer("and the date")], requests: 2, reads: 0 },
  };

  it.each(CRASH_POINTS.filter((point) => point !== "after-stop"))("resumes from %s", async (point) => {
    const plan = expected[point as keyof typeof expected];
    const directory = await crashedAt(point);
    const { backend, faux } = backendOn({
      directory,
      steps: plan.steps,
      ...(point === "during-compaction" ? COMPACTING : {}),
    });

    await expect(backend.resumeOwnedWork()).resolves.toEqual([RUN_ID]);

    await expect(backend.result(RUN_ID)).resolves.toMatchObject({ status: "done" });
    if (point.startsWith("queued")) {
      await expect(backend.result(RUN_ID, "f1")).resolves.toMatchObject({ status: "done" });
    }
    expect(faux.state.callCount).toBe(plan.requests);
    expect(reads(directory)).toBe(plan.reads);
  });

  it("does not continue a run that was being stopped", async () => {
    const directory = await crashedAt("after-stop");
    const { backend, faux } = backendOn({ directory, steps: [answer("no")] });

    await expect(backend.resumeOwnedWork()).resolves.toEqual([]);

    await expect(backend.result(RUN_ID)).resolves.toEqual({ status: "stopped" });
    expect(faux.state.callCount).toBe(0);
  });

  it("shows a client that attaches later the committed state", async () => {
    const directory = await crashedAt("during-stream");
    const { backend } = backendOn({ directory, steps: [answer("done")] });
    const seen: string[] = [];

    const detach = await backend.watch(RUN_ID, (snapshot) => seen.push(snapshot.text));

    // Only what was stored before the kill, which is the start of that answer and nothing invented after it.
    expect("word ".repeat(400).startsWith(seen[0] ?? "no snapshot")).toBe(true);
    expect((seen[0] ?? "").length).toBeGreaterThan(0);
    await detach();
  });
});
