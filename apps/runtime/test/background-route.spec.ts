import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nowInstant } from "@clarkcant/contracts";
import { createConversation, getWorkRun, recordWorkRun, type WorkRunRecord } from "@clarkcant/storage";

import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { retryBackgroundWork, startBackgroundWork } from "../src/routes/conversations.ts";
import { handleRequest, type GatewayDeps, type GatewayRequest } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createWorkJournal } from "../src/work-journal.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";

/**
 * Asking for background work directly.
 *
 * The decider is one way a background request happens; a person highlighting a passage and saying "do this elsewhere"
 * is the other, and it must not depend on the decider having an opinion. The success path needs a model, which this
 * node deliberately has none of, so what is asserted here is the contract around it: a body it cannot use is refused
 * with a reason, and a node that cannot run background work says so instead of accepting and doing nothing.
 */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-bg-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  deps = { services, now: () => "2026-09-19T01:00:00.000Z" };
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

async function post(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const request: GatewayRequest = {
    method: "POST",
    path: "/background-sessions",
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  };
  const response = await handleRequest(deps, request);
  return { status: response.status, body: response.body as Record<string, unknown> };
}

describe("a background request", () => {
  it("is refused when it does not say what to run", async () => {
    const missingText = await post({ conversationId: "c1", text: "   " });
    expect(missingText.status).toBe(400);

    const missingConversation = await post({ text: "làm việc này" });
    expect(missingConversation.status).toBe(400);
  });

  it("is refused by a node with no model, rather than accepted and forgotten", async () => {
    // Accepting would be the worse failure: the caller would show a worker that never runs and never reports.
    const response = await post({ conversationId: "c1", text: "làm việc này" });
    expect(response.status).toBe(409);
    expect(String(response.body.message)).toContain("việc nền");
  });
});

describe("what is running, and stopping one piece of it", () => {
  let previous: WorkSupervisor;

  beforeEach(() => {
    previous = nodeWork();
    configureNodeWork(createWorkSupervisor({ backgroundLimit: () => 1 }));
  });

  afterEach(() => {
    configureNodeWork(previous);
  });

  async function call(method: string, path: string, query: Record<string, string> = {}) {
    const request: GatewayRequest = {
      method,
      path,
      query,
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "content-type": "application/json" },
      body: method === "POST" ? "{}" : "",
    };
    const response = await handleRequest(deps, request);
    return { status: response.status, body: response.body as Record<string, unknown> };
  }

  function held(conversationId: string): string {
    const started = nodeWork().submitBackground({
      conversationId,
      title: `work in ${conversationId}`,
      requestText: "x",
      run: (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error))),
    });
    if (!started.accepted) throw new Error("should be admitted");
    return started.workId;
  }

  it("counts running and waiting work, with the limit it was admitted under", async () => {
    held("c1");
    held("c1");
    const response = await call("GET", "/background-sessions");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ running: 1, queued: 1, limit: 1 });
  });

  it("lists work per conversation without a pid or a path", async () => {
    const mine = held("c1");
    held("c2");

    const response = await call("GET", "/work", { conversationId: "c1" });
    const work = response.body.work as { workId: string }[];
    expect(work.map((entry) => entry.workId)).toEqual([mine]);
    expect(JSON.stringify(response.body)).not.toMatch(/"pid"|"cwd"/);
  });

  it("returns an interrupted review after restart only for its exact conversation and finished work id", async () => {
    const { db, identity } = services.runtime;
    const conversationId = "conv_review";
    const startedAt = nowInstant();
    createConversation(db, { conversationId, homeNodeId: identity.nodeId, at: startedAt });
    const review = { workId: "bg-review", kind: "background" as const, conversationId, title: "Review selected change", startedAt };
    createWorkJournal({ db, nodeId: identity.nodeId }).opened({
      ...review, state: "running", effectful: false, attempt: 0,
    });
    services.runtime.close();
    services = bootNodeServices({ dataDir: dir, label: "test node" });
    deps = { ...deps, services };
    expect(recoverNodeTasks(services, services.conductor.newId("boot"))).toMatchObject({ interrupted: 1, rerun: 0 });
    const endedAt = getWorkRun(services.runtime.db, review.workId)?.endedAt;
    expect(endedAt).toBeDefined();

    const query = { conversationId, includeFinished: "1", finishedWorkId: review.workId };
    for (const missing of [
      { conversationId, includeFinished: "1" },
      { conversationId, finishedWorkId: review.workId },
      { includeFinished: "1", finishedWorkId: review.workId },
      { ...query, conversationId: "conv_other" },
      { ...query, finishedWorkId: "bg-other" },
    ] as const) {
      expect((await call("GET", "/work", missing)).body.work).toEqual([]);
    }
    const active = held(conversationId);
    const response = await call("GET", "/work", query);
    expect(response.body.work).toEqual([
      expect.objectContaining({ workId: active, state: "running" }),
      { ...review, state: "interrupted", endedAt },
    ]);
    await nodeWork().drain(1_000);
  });

  it("adds only a local, ended background receipt and keeps the journal's private fields out of the list", async () => {
    const { db, identity } = services.runtime;
    const query = { conversationId: "c1", includeFinished: "1", finishedWorkId: "bg-receipt" };
    const receipt = {
      workId: query.finishedWorkId, kind: "background", conversationId: query.conversationId,
      title: "Previous work", startedAt: nowInstant(), state: "done", endedAt: nowInstant(),
    } as const;
    const run: WorkRunRecord = {
      ...receipt, nodeId: identity.nodeId, nodeBootId: "old", attempt: 0, effectful: false, requestText: "private request",
    };
    recordWorkRun(db, run);
    expect((await call("GET", "/work", query)).body.work).toEqual([receipt]);
    for (const override of [
      { nodeId: "other-node" }, { kind: "command" }, { kind: "task" }, { state: "running" }, { state: "queued" },
    ] as const) {
      const workId = services.conductor.newId("work");
      recordWorkRun(db, { ...run, ...override, workId });
      expect((await call("GET", "/work", { ...query, finishedWorkId: workId })).body.work).toEqual([]);
    }
    delete run.endedAt;
    recordWorkRun(db, run);
    expect((await call("GET", "/work", query)).body.work).toEqual([]);
  });

  it("keeps a finished item already listed by the supervisor exactly once", async () => {
    const { db, identity } = services.runtime;
    const journal = createWorkJournal({ db, nodeId: identity.nodeId });
    configureNodeWork(createWorkSupervisor({ backgroundLimit: () => 1, journal }));
    held("c1");
    const finishedWorkId = held("c1");
    expect(nodeWork().cancel(finishedWorkId)).toBe("dequeued");
    expect(getWorkRun(db, finishedWorkId)?.state).toBe("stopped");
    const query = { conversationId: "c1", includeFinished: "1" };
    const listed = await call("GET", "/work", query);
    expect(listed.body.work).toContainEqual(expect.objectContaining({ workId: finishedWorkId, state: "stopped" }));
    expect(await call("GET", "/work", { ...query, finishedWorkId })).toEqual(listed);
    await nodeWork().drain(1_000);
  });

  it("distinguishes a signal from removing a queued request and rejects an unknown id", async () => {
    const workId = held("c1");
    const waiting = held("c2");
    expect(await call("POST", `/work/${waiting}/cancel`)).toMatchObject({
      status: 200, body: { workId: waiting, outcome: "dequeued" },
    });

    const stopped = await call("POST", `/work/${workId}/cancel`);
    expect(stopped).toMatchObject({ status: 200, body: { workId, outcome: "requested" } });

    const unknown = await call("POST", "/work/nope/cancel");
    expect(unknown).toMatchObject({ status: 404, body: { code: "WORK_NOT_FOUND" } });
  });

  it("returns conflicts for an ambiguous owner and for a stop the owner refuses", async () => {
    const workId = held("c1");
    const work = nodeWork().list().find((entry) => entry.workId === workId);
    if (!work) throw new Error("expected admitted work");
    const owner = new AbortController();
    const remove = nodeWork().addSource({
      kind: "command",
      list: () => [{ ...work, kind: "command" }],
      cancel: () => {
        owner.abort();
        return true;
      },
    });
    expect(await call("POST", `/work/${workId}/cancel`)).toMatchObject({
      status: 409, body: { code: "WORK_AMBIGUOUS", workId },
    });
    expect(owner.signal.aborted).toBe(false);
    remove();
    expect(nodeWork().list().map((entry) => entry.workId)).toContain(workId);
    nodeWork().addSource({
      kind: "task",
      list: () => [{ ...work, kind: "task", workId: "unavailable" }],
      cancel: () => false,
    });
    expect(await call("POST", "/work/unavailable/cancel")).toMatchObject({
      status: 409, body: { code: "WORK_STOP_FAILED", workId: "unavailable" },
    });
    await nodeWork().drain(1_000);
  });
});

describe("the token limit of a request that was interrupted", () => {
  let previous: WorkSupervisor;

  beforeEach(() => {
    previous = nodeWork();
  });

  afterEach(async () => {
    await nodeWork().drain(1_000);
    configureNodeWork(previous);
  });

  /** A node with a journalled supervisor and a model that records the limit each run was given. */
  function wire(boot: string, given: (number | undefined)[]): void {
    const journal = createWorkJournal({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId, nodeBootId: boot });
    configureNodeWork(createWorkSupervisor({ backgroundLimit: () => 2, journal }));
    services.turnControl = {
      runInBackground: async (input: { maxTokens?: number }) => {
        given.push(input.maxTokens);
        return "";
      },
    } as unknown as NonNullable<NodeServices["turnControl"]>;
  }

  it("is kept for the run after a restart and for a run the person asks for again", async () => {
    const { identity } = services.runtime;
    createConversation(services.runtime.db, { conversationId: "conv_budget", homeNodeId: identity.nodeId, at: nowInstant() });
    const owner = { principalId: identity.ownerPrincipalId, kind: "user", nodeId: identity.nodeId } as never;
    // The run a node was in when it went away.
    createWorkJournal({ db: services.runtime.db, nodeId: identity.nodeId, nodeBootId: "boot_before" }).opened({
      workId: "bg-budget", kind: "background", conversationId: "conv_budget", title: "t", requestText: "read it",
      maxTokens: 5_000, state: "running", effectful: false, attempt: 0, startedAt: nowInstant(),
    });
    const given: (number | undefined)[] = [];
    wire("boot_after", given);
    expect(recoverNodeTasks(services, "boot_after")).toMatchObject({ rerun: 1 });
    await vi.waitFor(() => expect(getWorkRun(services.runtime.db, "bg-budget")?.state).not.toBe("running"));
    expect(given).toEqual([5_000]);
    expect(getWorkRun(services.runtime.db, "bg-budget")?.maxTokens).toBe(5_000);

    services.runtime.db.prepare("UPDATE work_runs SET state = 'failed' WHERE work_id = ?").run("bg-budget");
    const again = retryBackgroundWork(services, owner, nowInstant, "bg-budget");
    if (!again.ok) throw new Error(again.message);
    await vi.waitFor(() => expect(given).toEqual([5_000, 5_000]));

    const fresh = startBackgroundWork(services, owner, nowInstant, "conv_budget", "another", { maxTokens: 900 });
    if ("refusal" in fresh) throw new Error(fresh.refusal);
    expect(getWorkRun(services.runtime.db, fresh.sessionId)?.maxTokens).toBe(900);
  });
});
