import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ConversationId, Instant } from "@clarkcant/contracts";
import { requestEmergencyStop, type CoordinationDeps } from "@clarkcant/core";
import { getWorkRun, listAuditEvents, recordWorkRun } from "@clarkcant/storage";

import { createDurablePilot, durablePilotEnabled, type DurablePilot } from "../src/durable-pilot.ts";
import { sweepDurableRuns } from "../src/durable-runs-cleanup.ts";
import { bootRuntime, type Runtime } from "../src/node.ts";
import { createWorkJournal } from "../src/work-journal.ts";
import { recoverUnfinishedWork, type WorkRecoveryDeps } from "../src/work-recovery.ts";
import { createWorkSupervisor, type WorkSupervisor } from "../src/work-supervisor.ts";

/** The pilot runs on a scripted model; what is under test is who owns a run and what reaches it. */

const AT = "2026-10-01T07:00:00.000Z" as Instant;
const CONVERSATION_ID = "conv_durable" as ConversationId;

const runtimes: Runtime[] = [];
const pilots: DurablePilot[] = [];

afterEach(async () => {
  for (const pilot of pilots.splice(0)) await pilot.close();
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
    rmSync(runtime.dataDir, { recursive: true, force: true });
  }
});

function boot(): Runtime {
  const runtime = bootRuntime({ dataDir: mkdtempSync(join(tmpdir(), "cc-durable-pilot-")), label: "durable pilot test node" });
  runtimes.push(runtime);
  runtime.db
    .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run(CONVERSATION_ID, runtime.identity.nodeId, AT, AT);
  return runtime;
}

let counter = 0;
const coordinationOf = (node: Runtime): CoordinationDeps => ({
  db: node.db,
  nodeId: node.identity.nodeId,
  now: () => AT,
  newId: (prefix) => `${prefix}_durable_${String((counter += 1))}`,
});

function pilotOn(node: Runtime, slow = false, extra: Partial<Parameters<typeof createDurablePilot>[0]> = {}): DurablePilot {
  const pilot = createDurablePilot({
    coordination: coordinationOf(node),
    principalId: node.identity.ownerPrincipalId,
    dataDir: node.dataDir,
    ...(slow ? { tokensPerSecond: 5 } : {}),
    ...extra,
  });
  pilots.push(pilot);
  return pilot;
}

function supervisorOn(node: Runtime): WorkSupervisor {
  return createWorkSupervisor({ journal: createWorkJournal({ db: node.db, nodeId: node.identity.nodeId }) });
}

const GOAL = "summarise the note ".repeat(20).trim();

/** Submit one durable run through the supervisor and answer with how it ended. */
function submit(supervisor: WorkSupervisor, pilot: DurablePilot, workId: string): { ended: Promise<string> } {
  let settle: (value: string) => void = () => {};
  const ended = new Promise<string>((resolve) => (settle = resolve));
  supervisor.submitBackground({
    workId,
    conversationId: CONVERSATION_ID,
    title: "summary",
    requestText: GOAL,
    backend: "pi-durable",
    run: async (signal) => {
      try {
        settle(await pilot.run({ workId, text: GOAL, signal }));
      } catch (cause) {
        settle("ended without an answer");
        throw cause;
      }
    },
  });
  return { ended };
}

const streaming = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

describe("the Durable pilot", () => {
  it("is off unless asked for by name", () => {
    expect(durablePilotEnabled({})).toBe(false);
    expect(durablePilotEnabled({ CC_DURABLE_PILOT: "1" })).toBe(false);
    expect(durablePilotEnabled({ CC_DURABLE_PILOT: "faux" })).toBe(true);
  });

  it("records the owner and the transcript's id before answering, and audits the run", async () => {
    const node = boot();
    const pilot = pilotOn(node);

    await expect(submit(supervisorOn(node), pilot, "bg-1").ended).resolves.toContain(GOAL);

    expect(pilot.owns("bg-1")).toBe(true);
    expect(getWorkRun(node.db, "bg-1")).toMatchObject({ backend: "pi-durable", backendRef: expect.any(String) });
    expect(listAuditEvents(node.db, node.identity.ownerPrincipalId).some((event) => event.ref === "bg-1" && event.kind === "model" && event.outcome === "done")).toBe(true);
  });

  it("records a legacy run as the Pi coding agent's", () => {
    const node = boot();

    supervisorOn(node).submitBackground({ workId: "bg-2", conversationId: CONVERSATION_ID, title: "t", run: async () => {} });

    expect(getWorkRun(node.db, "bg-2")?.backend).toBe("pi-coding-agent");
  });

  it("stops the Durable run when the supervisor stops it, for good", async () => {
    const node = boot();
    const pilot = pilotOn(node, true);
    const supervisor = supervisorOn(node);
    const { ended } = submit(supervisor, pilot, "bg-3");
    await streaming();

    supervisor.cancelBackground("stopped");
    await expect(ended).resolves.toBe("ended without an answer");

    await expect(pilot.run({ workId: "bg-3", text: GOAL, signal: new AbortController().signal })).rejects.toThrow(/stopped/);
  });

  it("does not run while an emergency stop holds the node", async () => {
    const node = boot();
    requestEmergencyStop(coordinationOf(node), { scope: "all", reason: "emergency stop" });
    const pilot = pilotOn(node);

    await expect(pilot.run({ workId: "bg-4", text: GOAL, signal: new AbortController().signal })).rejects.toThrow(/no longer allows/);

    expect(pilot.owns("bg-4")).toBe(false);
  });

  it("continues, after a shutdown, what it left unfinished", async () => {
    const node = boot();
    const first = pilotOn(node, true);
    const supervisor = supervisorOn(node);
    submit(supervisor, first, "bg-5");
    await streaming();
    await supervisor.drain(1_000);
    await first.close();

    await expect(pilotOn(node).run({ workId: "bg-5", text: GOAL, signal: new AbortController().signal })).resolves.toContain(GOAL);
  });
});

describe("recovery of a run the Durable backend owns", () => {
  function recover(node: Runtime, overrides: Partial<WorkRecoveryDeps>) {
    const said: string[] = [];
    const reruns: string[] = [];
    const report = recoverUnfinishedWork({
      db: node.db,
      nodeId: node.identity.nodeId,
      nodeBootId: "boot-current",
      machineBootId: undefined,
      now: () => AT,
      newId: coordinationOf(node).newId,
      policyMode: () => "autonomous",
      report: (_conversationId, text) => said.push(text),
      rerun: (run) => {
        reruns.push(run.workId);
        return true;
      },
      ...overrides,
    });
    return { report, said, reruns };
  }

  const leftRun = (node: Runtime, workId: string, backend?: "pi-durable") =>
    recordWorkRun(node.db, {
      workId,
      nodeId: node.identity.nodeId,
      kind: "background",
      conversationId: CONVERSATION_ID,
      title: workId,
      requestText: GOAL,
      nodeBootId: "boot-previous",
      state: "running",
      effectful: false,
      attempt: 0,
      startedAt: AT,
      ...(backend === undefined ? {} : { backend }),
    });

  it("asks the Durable backend to continue it and never re-runs it", () => {
    const node = boot();
    leftRun(node, "bg-6", "pi-durable");
    leftRun(node, "bg-7");
    const continued: string[] = [];

    const { reruns } = recover(node, {
      durableOwns: (workId) => workId === "bg-7",
      resumeDurable: (run) => {
        continued.push(run.workId);
        return true;
      },
    });

    expect(continued.sort()).toEqual(["bg-6", "bg-7"]);
    expect(reruns).toEqual([]);
  });

  it("reports it unfinished when the pilot is off, without running it again", () => {
    const node = boot();
    leftRun(node, "bg-8", "pi-durable");

    const { said, reruns } = recover(node, {});

    expect(reruns).toEqual([]);
    expect(said).toHaveLength(1);
  });
});

describe("what the pilot is given and what it counts as an answer", () => {
  /** Run one piece of work with its row recorded, as the supervisor records it before anything runs. */
  const run = (node: Runtime, pilot: DurablePilot, workId: string, maxTokens?: number): Promise<string> => {
    recordWorkRun(node.db, {
      workId,
      nodeId: node.identity.nodeId,
      kind: "background",
      conversationId: CONVERSATION_ID,
      title: "summary",
      requestText: GOAL,
      state: "running",
      effectful: false,
      attempt: 1,
      startedAt: AT,
      nodeBootId: "boot",
      backend: "pi-durable",
    });
    return pilot.run({ workId, text: GOAL, signal: new AbortController().signal, ...(maxTokens === undefined ? {} : { maxTokens }) });
  };

  it("gives the run the person's instructions after its own, and nothing when they are off", async () => {
    const node = boot();
    const seen: string[] = [];
    let written: string | undefined = "ANSWER-AS-A-LIST";
    const pilot = pilotOn(node, false, { personalInstructions: () => written, onInstructions: (text) => void seen.push(text) });

    await run(node, pilot, "bg-with");
    written = undefined;
    await run(node, pilot, "bg-without");

    expect(seen[0]).toContain("You may only read.");
    expect(seen[0]).toContain("ANSWER-AS-A-LIST");
    expect(seen.at(-1)).not.toContain("ANSWER-AS-A-LIST");
  });

  it("refuses an answer that cost more than the work was allowed", async () => {
    const node = boot();

    await expect(run(node, pilotOn(node), "bg-budget", 1)).rejects.toThrow("token-budget");

    expect(listAuditEvents(node.db, node.identity.ownerPrincipalId).some((event) => event.ref === "bg-budget" && event.outcome === "failed")).toBe(true);
  });

  it("stops before a read once the budget is spent", async () => {
    const node = boot();
    let read = 0;
    const tool = { name: "note_read", description: "read a note", parameters: { type: "object" }, version: "1", run: async () => String((read += 1)) };

    await expect(run(node, pilotOn(node, false, { tools: [tool], callTool: "note_read" }), "bg-spent", 1)).rejects.toThrow("token-budget");

    expect(read).toBe(0);
  });

  it("answers within its budget as before", async () => {
    const node = boot();

    await expect(run(node, pilotOn(node), "bg-within", 16_000)).resolves.toContain(GOAL);
  });

  it("does not take a cut-off answer for the outcome", async () => {
    const node = boot();

    await expect(run(node, pilotOn(node, false, { cutOff: true }), "bg-cut")).rejects.toThrow(/without an answer/);
  });

  it("removes the files of work whose conversation was deleted, and keeps the rest", async () => {
    const node = boot();
    const pilot = pilotOn(node);
    await run(node, pilot, "bg-keep");
    await run(node, pilot, "bg-gone");
    const directory = join(node.dataDir, "durable-runs");
    mkdirSync(join(directory, "not-a-run"));
    node.db.prepare("DELETE FROM work_runs WHERE work_id = ?").run("bg-gone");

    const swept = sweepDurableRuns({ db: node.db, nodeId: node.identity.nodeId, dataDir: node.dataDir });

    expect(swept).toBe(1);
    expect(pilot.owns("bg-keep")).toBe(true);
    expect(pilot.owns("bg-gone")).toBe(false);
    expect(existsSync(join(directory, "not-a-run"))).toBe(true);
  });
});
