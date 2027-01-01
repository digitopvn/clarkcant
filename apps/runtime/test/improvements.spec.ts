import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER, type CommandCard, improvementsResponseSchema, sentenceSlashCommand } from "@clarkcant/contracts";
import { messagesSince } from "@clarkcant/storage";

import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { readImprovements } from "../src/improvements.ts";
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

  it("counts every record in the window, however many there are", async () => {
    for (let index = 0; index < 700; index += 1) endedRun(index, index < 300 ? "failed" : "succeeded");
    const failed = (await improvements()).hypotheses.find((hypothesis) => hypothesis.signal === "assistant-failed");
    expect(failed?.evidence).toMatchObject({ count: 300, total: 700 });
    expect(failed?.evidence.refs).toHaveLength(10);
  });

  it("counts expired and withdrawn questions among the times asked, and stops once it is remembered", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const ask = (index: number, decision: string) => {
      const id = `apr_${String(index)}`;
      services.runtime.db
        .prepare(
          `INSERT INTO approvals (approval_id, operation_digest, operation_description, effect_category, decider,
             decision, requested_at, expires_at) VALUES (?, 'd', 'secret text', 'communication', 'user', ?, ?, ?)`,
        )
        .run(id, decision, past, past);
      services.runtime.db
        .prepare("INSERT INTO permission_grant_offers (approval_id, principal_id, document) VALUES (?, ?, ?)")
        .run(id, services.runtime.identity.ownerPrincipalId, JSON.stringify({ subject: { kind: "capability", capabilityRef: "cap_mail" } }));
    };
    ["granted", "granted", "granted", "granted", "granted", "expired", "pending"].forEach((decision, index) => ask(index, decision));
    // Seven asks, all past their time: five of seven approved is under the share needed.
    expect((await improvements()).hypotheses).toEqual([]);
    for (let index = 7; index < 18; index += 1) ask(index, "granted");
    expect((await improvements()).hypotheses[0]?.evidence).toMatchObject({ count: 16, total: 18 });
    services.runtime.db
      .prepare("INSERT INTO permission_grants (grant_id, principal_id, document, created_at) VALUES ('perm_1', ?, ?, ?)")
      .run(services.runtime.identity.ownerPrincipalId, JSON.stringify({ subject: { kind: "capability", capabilityRef: "cap_mail" } }), past);
    expect((await improvements()).hypotheses).toEqual([]);
  });

  it("names a tool by its identifier, not by what its package says about it", async () => {
    services.runtime.db
      .prepare(
        `INSERT INTO capabilities (capability_ref, execution_node_id, readiness, effect_category, summary, document, updated_at)
         VALUES ('cap_mail', ?, 'ready', 'communication', 'PACKAGE WORDS', '{}', ?)`,
      )
      .run(services.runtime.identity.nodeId, new Date().toISOString());
    services.runtime.db
      .prepare(
        `INSERT INTO tasks (task_id, conversation_id, home_node_id, state, disposition, revision, goal, created_at, updated_at)
         VALUES ('task_x', 'conv_improve', ?, 'failed', 'background', 1, 'g', ?, ?)`,
      )
      .run(services.runtime.identity.nodeId, new Date().toISOString(), new Date().toISOString());
    for (let index = 0; index < 5; index += 1) {
      services.runtime.db
        .prepare(
          `INSERT INTO effects (effect_id, task_id, executor_node_id, category, capability_ref, external_supports_dedup,
             state, intent, operation_digest, prepared_at, submit_attempts)
           VALUES (?, 'task_x', ?, 'communication', 'cap_mail', 0, 'unknown', 'i', 'd', ?, 1)`,
        )
        .run(`eff_${String(index)}`, services.runtime.identity.nodeId, new Date().toISOString());
    }
    const answer = await improvements();
    expect(answer.hypotheses[0]?.subject.label).toBe("cap_mail");
    expect(JSON.stringify(answer)).not.toContain("PACKAGE WORDS");
  });

  it("finds a tool the person keeps refusing, and a skill they said went wrong", async () => {
    const now = new Date().toISOString();
    ["denied", "denied", "denied", "expired"].forEach((decision, index) => {
      const id = `apr_no_${String(index)}`;
      services.runtime.db
        .prepare(
          `INSERT INTO approvals (approval_id, operation_digest, operation_description, effect_category, decider,
             decision, requested_at, expires_at) VALUES (?, 'd', 'secret text', 'communication', 'user', ?, ?, ?)`,
        )
        .run(id, decision, now, now);
      services.runtime.db
        .prepare("INSERT INTO permission_grant_offers (approval_id, principal_id, document) VALUES (?, ?, ?)")
        .run(id, services.runtime.identity.ownerPrincipalId, JSON.stringify({ subject: { kind: "capability", capabilityRef: "cap_post" } }));
    });
    const node = services.runtime.identity.nodeId;
    services.runtime.db
      .prepare(
        `INSERT INTO skill_generations (generation_id, node_id, skill_name, revision_id, reason, activated_by, activated_at)
         VALUES ('gen_1', ?, 'review', 'r', 'promoted', 'p', ?)`,
      )
      .run(node, now);
    [1, 1, 0].forEach((failed, index) => {
      services.runtime.db
        .prepare("INSERT INTO skill_outcomes (subject_id, ref, failed, recorded_at) VALUES ('gen_1', ?, ?, ?)")
        .run(`use_${String(index)}`, failed, now);
    });
    const found = (await improvements()).hypotheses.map((entry) => [entry.hypothesisId, entry.subject.kind, entry.evidence.count]);
    expect(found).toEqual([
      ["approval-refused:cap_post", "tool", 3],
      ["skill-failed:review", "skill", 2],
    ]);
    // A finding about a skill is worked on by writing a new version of it, never by handing out code work.
    await call("POST", "/conversations/conv_improve/messages", { text: "/improvements work skill-failed:review" });
    expect(messagesSince(services.runtime.db, "conv_improve", 0, 40).at(-1)?.blocks).toEqual(
      expect.arrayContaining([expect.objectContaining({ picker: { kind: "skill-editor", skillName: "review", hypothesisId: "skill-failed:review" } })]),
    );
  });

  it("ignores records older than the window", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, "failed", "2020-01-01T00:00:00.000Z");
    expect((await improvements()).hypotheses).toEqual([]);
  });
});

describe("/improvements in the conversation", () => {
  it("is a whole sentence only when it asks for the list", () => {
    expect(sentenceSlashCommand("Show me the improvement suggestions.")?.command).toBe("improvements");
    expect(sentenceSlashCommand("Xem đề xuất cải thiện")?.command).toBe("improvements");
    for (const talk of ["What could go better?", "What keeps going wrong?", "Có gì cần cải thiện?"]) {
      expect(sentenceSlashCommand(talk)).toBeUndefined();
    }
  });

  const cardOf = (): CommandCard | undefined =>
    messagesSince(services.runtime.db, "conv_improve", 0, 40).at(-1)?.blocks.find((block) => block.type === "command-card") as
      | CommandCard
      | undefined;

  it("stores no finding in the message, and changes nothing", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, "failed");
    const count = () => services.runtime.db.prepare("SELECT COUNT(*) AS n FROM permission_grants").get();
    const before = count();
    expect((await call("POST", "/conversations/conv_improve/messages", { text: "/improvements" })).status).toBe(200);
    expect(cardOf()).toMatchObject({ command: "improvements", rows: [], picker: { kind: "improvements" } });
    expect(JSON.stringify(messagesSince(services.runtime.db, "conv_improve", 0, 40))).not.toContain("Some Agent");
    expect(count()).toEqual(before);
  });

  it("hides a finding the owner dismisses for the window, and shows it again on restore", async () => {
    for (let index = 0; index < 6; index += 1) endedRun(index, index < 3 ? "failed" : "succeeded");
    const say = (text: string) => call("POST", "/conversations/conv_improve/messages", { text });
    const id = "assistant-failed:rt_one";
    expect((await say(`/improvements dismiss ${id}`)).status).toBeLessThan(300);
    let answer = await improvements();
    expect(answer.dismissed).toBe(1);
    expect(answer.hypotheses.map((entry) => entry.hypothesisId)).not.toContain(id);

    // A dismissal lasts no longer than the records it was made about.
    const later = new Date(Date.now() + 31 * 86_400_000).toISOString();
    for (let index = 10; index < 16; index += 1) endedRun(index, "failed", later);
    const then = readImprovements(services, { at: later as never, locale: "en" });
    expect(then.dismissed).toBe(0);
    expect(then.hypotheses.map((entry) => entry.hypothesisId)).toContain(id);

    await say("/improvements restore");
    answer = await improvements();
    expect(answer.dismissed).toBe(0);
    expect(answer.hypotheses.map((entry) => entry.hypothesisId)).toContain(id);
  });

  it("can be asked aloud", async () => {
    await answerSpokenSentence(services, {
      conversationId: "conv_improve" as never,
      text: "show me the improvement suggestions",
      at: services.conductor.now(),
    });
    expect(cardOf()?.command).toBe("improvements");
  });
});
