import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER, isPersonOnlyRoute, skillRevisionAnswerSchema } from "@clarkcant/contracts";
import { RealPiAdapter } from "@clarkcant/pi-adapter";
import { listNotifications } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { skillFileFor, skillUse } from "../src/skill-revisions.ts";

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
    skillUse(services, ["review-pr"], `msg_${String(index)}`)();
    await new Promise((resolve) => setTimeout(resolve, 50));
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
});
