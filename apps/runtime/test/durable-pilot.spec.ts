import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ConversationId, Instant } from "@clarkcant/contracts";
import { requestEmergencyStop, type CoordinationDeps } from "@clarkcant/core";
import { getWorkRun, listAuditEvents, recordWorkRun } from "@clarkcant/storage";

import { createDurablePilot, durablePilotEnabled, type DurablePilot } from "../src/durable-pilot.ts";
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

function pilotOn(node: Runtime, slow = false): DurablePilot {
  const pilot = createDurablePilot({
    coordination: coordinationOf(node),
    principalId: node.identity.ownerPrincipalId,
    dataDir: node.dataDir,
    ...(slow ? { tokensPerSecond: 5 } : {}),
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
