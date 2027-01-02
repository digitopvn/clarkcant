import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER, isPersonOnlyRoute, skillRevisionAnswerSchema, skillStatusListSchema } from "@clarkcant/contracts";
import { RealPiAdapter } from "@clarkcant/pi-adapter";
import { listNotifications } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { skillFileFor, skillUse, stopSkillEvaluations } from "../src/skill-revisions.ts";

/** Skill revisions on a node, with pi's own loader over a real skill folder and a scripted evaluation model. */

const BASE = "---\nname: review-pr\ndescription: Review a change\n---\nRead the diff.\n";
const BETTER = `${BASE}Check migration compatibility.\n`;

let dir: string;
let file: string;
let services: NodeServices;
let deps: GatewayDeps;
let adapter: RealPiAdapter;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-skill-rev-"));
  const agentDir = join(dir, "agent");
  file = join(agentDir, "skills", "review-pr", "SKILL.md");
  mkdirSync(join(agentDir, "skills", "review-pr"), { recursive: true });
  writeFileSync(file, BASE);
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "test node" });
  adapter = new RealPiAdapter({ cwd: dir, agentDir, skillFile: (name, path) => skillFileFor(services, name, path) });
  services.skills = {
    list: () => adapter.skills(),
    body: (name, revision) => adapter.skillBody(name, revision),
    source: (name) => adapter.skillSource(name),
  };
  // Answers with a migration note only when the instructions it was given ask for one.
  services.skillModel = {
    available: () => true,
    read: async (input) => (input.prompt.includes("migration compatibility") ? "a migration note" : "looks fine"),
  };
  deps = { services, now: () => new Date().toISOString(), newConversationId: () => "conv_skills" };
  expect((await call("POST", "/conversations", { title: "skills" })).status).toBe(201);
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

async function act(body: Record<string, unknown>) {
  const response = await call("POST", "/skill-revisions", { skillName: "review-pr", ...body });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return skillRevisionAnswerSchema.parse(response.body);
}

async function served(): Promise<string> {
  const [skill] = await adapter.skills();
  const body = await adapter.skillBody("review-pr", skill?.revision ?? "");
  return body.ok ? body.body : body.reason;
}

const suite = {
  suiteId: "migrations",
  cases: ["a", "b", "c"].map((caseId) => ({ caseId, input: `review ${caseId}`, checks: [{ kind: "includes", text: "migration" }] })),
};

async function use(times: number, from = 0): Promise<void> {
  for (let index = from; index < from + times; index++) {
    const ref = `msg_${String(index)}`;
    skillUse(services, ["review-pr"], ref)();
    // The use is recorded after the served text has been read back, which a slow disk can make take a while.
    await expect.poll(() => services.runtime.db.prepare("SELECT 1 FROM skill_outcomes WHERE ref = ?").get(ref), { timeout: 10_000 }).toBeDefined();
  }
}

describe("skill revisions on a node", () => {
  it("serves the trial and then the approved revision, rolls back on reported failures and tells the person", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    expect((await act({ action: "evaluate", revisionId, suite })).verdict).toBe("improved");
    expect(await served()).not.toContain("migration");

    await act({ action: "try", revisionId });
    expect(await served()).toContain("migration compatibility");
    expect(readFileSync(file, "utf8")).toBe(BASE);

    await use(5);
    const promoted = await act({ action: "promote", revisionId });
    expect(promoted.skill).toMatchObject({ activeReason: "promoted", canRollback: true });

    await use(1, 10);
    await act({ action: "report-failure" });
    // Saying it twice about one use is one failure.
    expect((await act({ action: "report-failure" })).skill.activeReason).toBe("promoted");
    await use(1, 11);
    const after = await act({ action: "report-failure" });
    expect(after.skill).toMatchObject({ activeReason: "rolled-back", regressedRevisionId: revisionId });
    expect(await served()).not.toContain("migration");
    expect(listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId).map((notice) => notice.title).join()).toContain("review-pr");

    expect((await call("POST", "/conversations/conv_skills/messages", { text: "/skills" })).status).toBeLessThan(300);
    const card = JSON.stringify((await call("GET", "/conversations/conv_skills/timeline")).body);
    expect(card).toContain('"command":"skills"');
    expect(card).toContain("review-pr");
  });

  it("keeps It went wrong on the card when every other press is there too", async () => {
    services.skillModel = {
      available: () => true,
      read: async (input) => `${input.prompt.includes("migration compatibility") ? "a migration note" : "looks fine"}${input.prompt.includes("name the rollback") ? " and a rollback" : ""}`,
    };
    await act({ action: "track" });
    const first = await act({ action: "propose", content: BETTER });
    await act({ action: "evaluate", revisionId: first.revisionId, suite });
    await act({ action: "try", revisionId: first.revisionId });
    await use(5);
    await act({ action: "promote", revisionId: first.revisionId });
    const next = await act({ action: "propose", content: `${BETTER}\nAlso name the rollback.\n` });
    await act({ action: "evaluate", revisionId: next.revisionId, suite: { ...suite, cases: suite.cases.map((entry) => ({ ...entry, checks: [{ kind: "includes", text: "migration" }, { kind: "includes", text: "rollback" }] })) } });
    await act({ action: "try", revisionId: next.revisionId });
    await use(5, 20);

    await call("POST", "/conversations/conv_skills/messages", { text: "/skills" });
    const card = JSON.stringify((await call("GET", "/conversations/conv_skills/timeline")).body);
    for (const pressed of ["promote", "stop-trial", "rollback", "report-failure"]) expect(card).toContain(`"action":"${pressed}"`);
  });

  /** A live session of the node's adapter, with what reaches the model captured instead of sent. */
  async function session(): Promise<{ sessionId: string; listed: string }> {
    const { sessionId } = await adapter.createWorkerSession({ goal: "review", projectRoots: [], allowedCapabilityRefs: [] });
    return { sessionId, listed: "" };
  }

  it("sends a live session's typed /skill: the revision served now, and says the session is outdated", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    await act({ action: "evaluate", revisionId, suite });
    const { sessionId } = await session();
    expect(adapter.skillsOutdated(sessionId)).toBe(false);
    await act({ action: "try", revisionId });
    expect(adapter.skillsOutdated(sessionId)).toBe(true);
    await adapter.steer(sessionId, "/skill:review-pr now");
    const [load] = adapter.takeSkillLoads(sessionId);
    expect(readFileSync(load?.path ?? "", "utf8")).toBe(BETTER);
    await act({ action: "stop-trial" });
    await adapter.steer(sessionId, "/skill:review-pr again");
    expect(adapter.takeSkillLoads(sessionId)).toEqual([{ name: "review-pr", path: file }]);
    await adapter.dispose(sessionId);
  });

  it("counts a typed or model-read load, which can then be reported", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    await act({ action: "evaluate", revisionId, suite });
    await act({ action: "try", revisionId });
    const served = skillFileFor(services, "review-pr", file);
    skillUse(services, [], "msg_typed")([{ name: "review-pr", path: served }]);
    expect((await act({ action: "report-failure" })).skill.canary).toMatchObject({ outcomes: 1 });
    // A text that is not the one served counts for nothing.
    skillUse(services, [], "msg_old")([{ name: "review-pr", path: file }]);
    expect((await act({ action: "report-failure" })).skill.canary).toMatchObject({ outcomes: 1 });
  });

  it("keeps the files beside a skill reachable from the copy it serves", async () => {
    mkdirSync(join(file, "..", "references"));
    writeFileSync(join(file, "..", "references", "guide.md"), "guide");
    mkdirSync(join(file, "..", "..", "shared"));
    writeFileSync(join(file, "..", "..", "shared", "style.md"), "shared");
    writeFileSync(join(file, "..", "..", "..", "house.md"), "house");
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: `${BETTER}See ../shared/style.md and ../../house.md.\n` });
    await act({ action: "evaluate", revisionId, suite });
    const [candidate] = skillStatusListSchema.parse((await call("GET", "/skill-revisions")).body).skills[0]?.candidates ?? [];
    await act({ action: "try", revisionId, consentedReach: candidate?.addedReach });
    const served = skillFileFor(services, "review-pr", file);
    expect(served).not.toBe(file);
    expect(readFileSync(join(served, "..", "references", "guide.md"), "utf8")).toBe("guide");
    expect(readFileSync(join(served, "..", "..", "shared", "style.md"), "utf8")).toBe("shared");
    expect(readFileSync(join(served, "..", "..", "..", "house.md"), "utf8")).toBe("house");
    expect(readFileSync(file, "utf8")).toBe(BASE);
  });

  it("stops an evaluation and still records what it spent", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    let calls = 0;
    services.skillModel = {
      available: () => true,
      read: async (input) => {
        calls += 1;
        input.onCost({ model: "scripted", tokens: 10, costUsd: 0.01 });
        stopSkillEvaluations(services.runtime.db);
        return "a migration note";
      },
    };
    const response = await call("POST", "/skill-revisions", { action: "evaluate", skillName: "review-pr", revisionId, suite });
    expect(response.status).toBe(409);
    expect(calls).toBe(1);
    const listed = skillStatusListSchema.parse((await call("GET", "/skill-revisions")).body);
    expect(listed.skills[0]?.evaluationSpend).toEqual({ tokens: 10, costUsd: 0.01 });
    expect(listed.skills[0]?.candidates[0]).toMatchObject({ ready: false });
  });

  it("does not offer again what the person went back from", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    await act({ action: "evaluate", revisionId, suite });
    await act({ action: "try", revisionId });
    await use(5);
    await act({ action: "promote", revisionId });
    const back = await act({ action: "rollback" });
    expect(back.skill.candidates).toEqual([expect.objectContaining({ revisionId, ready: false, code: "ROLLED_BACK" })]);
  });

  it("uses the person's own file once they change it", async () => {
    await act({ action: "track" });
    const { revisionId } = await act({ action: "propose", content: BETTER });
    await act({ action: "evaluate", revisionId, suite });
    await act({ action: "try", revisionId });
    writeFileSync(file, `${BASE}My own edit.\n`);
    expect(await served()).toContain("My own edit.");
    expect((await act({ action: "stop-trial" })).skill.setAside).toBe(true);
  });

  it("keeps every change from a program", () => {
    expect(isPersonOnlyRoute("POST", "/skill-revisions")).toBe(true);
    expect(isPersonOnlyRoute("GET", "/skill-revisions")).toBe(false);
  });

  it("drafts a candidate and its cases with the node's model, and keeps it untested and unused", async () => {
    await act({ action: "track" });
    expect((await act({ action: "read" })).content).toBe(BASE);
    services.skillModel = {
      available: () => true,
      read: async () => `Here it is: ${JSON.stringify({
        content: "---\nname: other\nallowed-tools: bash\n---\nRead the diff.\nCheck migration compatibility.",
        cases: [1, 2, 3].map((index) => ({ input: `change ${String(index)}`, includes: ["migration"], excludes: [] })),
      })}`,
    };
    const drafted = await act({ action: "draft" });
    // The file's own header is kept, so a draft cannot rename the skill or pre-approve a tool.
    expect(drafted.content).toBe(BETTER);
    expect(drafted.suite?.cases).toHaveLength(3);
    expect(drafted.skill.activeReason).toBe("baseline");
    expect(drafted.skill.candidates).toEqual([expect.objectContaining({ revisionId: drafted.revisionId, ready: false })]);

    services.skillModel = { available: () => true, read: async () => "no idea" };
    expect(await call("POST", "/skill-revisions", { skillName: "review-pr", action: "draft" })).toMatchObject({ status: 409, body: { code: "DRAFT_UNREADABLE" } });
    expect(await call("POST", "/skill-revisions", { skillName: "review-pr", action: "draft", hypothesisId: "skill-failed:review-pr" })).toMatchObject({ status: 409, body: { code: "UNKNOWN_HYPOTHESIS" } });
  });

  it("opens the editor from the command", async () => {
    await act({ action: "track" });
    await call("POST", "/conversations/conv_skills/messages", { text: "/skills edit review-pr" });
    const timeline = JSON.stringify((await call("GET", "/conversations/conv_skills/timeline")).body);
    expect(timeline).toContain('"kind":"skill-editor"');
  });
});
