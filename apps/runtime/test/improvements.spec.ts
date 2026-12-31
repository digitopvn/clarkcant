import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER, type CommandCard, improvementsResponseSchema, sentenceSlashCommand } from "@clarkcant/contracts";
import { messagesSince } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** The improvement observer: worked out from the node's records, shown when asked, changing nothing. */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-improve-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "test node" });
  deps = { services, now: () => new Date().toISOString(), newConversationId: () => "conv_improve" };
  expect((await call("POST", "/conversations", { title: "improve" })).status).toBe(201);
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown) {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

/** An ended coding run with words added to it, which the observer may count and must never read. */
function endedRun(index: number, state: "succeeded" | "failed", at = new Date().toISOString()): void {
  const runId = `run_${String(index)}`;
  services.runtime.db
    .prepare(
      `INSERT INTO coding_agent_runs (run_id, task_id, node_id, conversation_id, runtime_id, runtime_name, posture,
         checkout_task_id, state, started_at, ended_at)
       VALUES (?, ?, ?, 'conv_improve', 'rt_one', 'Some Agent', 'restricted', ?, ?, ?, ?)`,
    )
    .run(runId, `task_${String(index)}`, services.runtime.identity.nodeId, `task_${String(index)}`, state, at, at);
  services.runtime.db
    .prepare("INSERT INTO coding_agent_amendments (run_id, words, status, at) VALUES (?, 'SECRET-WORDS-sk-123', 'accepted', ?)")
    .run(runId, at);
}

async function improvements() {
  const response = await call("GET", "/improvements");
  expect(response.status).toBe(200);
  return improvementsResponseSchema.parse(response.body);
}

describe("GET /improvements", () => {
  it("says nothing after one failed run", async () => {
    endedRun(1, "failed");
    expect((await improvements()).hypotheses).toEqual([]);
  });

  it("proposes with counts and record ids once a pattern recurs, and carries no recorded words", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, index < 3 ? "failed" : "succeeded");
    const answer = await improvements();
    expect(answer.hypotheses.map((hypothesis) => [hypothesis.signal, hypothesis.evidence.count, hypothesis.evidence.total])).toEqual([
      ["assistant-needed-more", 6, 6],
      ["assistant-failed", 3, 6],
    ]);
    expect(answer.hypotheses[1]?.finding).toContain("3/6");
    expect(JSON.stringify(answer)).not.toContain("SECRET-WORDS");
  });

  it("ignores records older than the window", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, "failed", "2020-01-01T00:00:00.000Z");
    expect((await improvements()).hypotheses).toEqual([]);
  });
});

describe("/improvements in the conversation", () => {
  it("is also a whole sentence, in English and Vietnamese", () => {
    expect(sentenceSlashCommand("What keeps going wrong?")?.command).toBe("improvements");
    expect(sentenceSlashCommand("Có gì cần cải thiện?")?.command).toBe("improvements");
    expect(sentenceSlashCommand("what could work better in this design?")).toBeUndefined();
  });

  it("answers with a card that has no buttons and changes nothing", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, "failed");
    const count = () => services.runtime.db.prepare("SELECT COUNT(*) AS n FROM permission_grants").get();
    const before = count();
    expect((await call("POST", "/conversations/conv_improve/messages", { text: "/improvements" })).status).toBe(200);
    const last = messagesSince(services.runtime.db, "conv_improve", 0, 40).at(-1);
    const card = last?.blocks.find((block) => block.type === "command-card") as CommandCard | undefined;
    expect(card?.command).toBe("improvements");
    expect(card?.rows).toHaveLength(2);
    expect(card?.rows.every((row) => row.actions.length === 0)).toBe(true);
    expect(count()).toEqual(before);
  });
});
