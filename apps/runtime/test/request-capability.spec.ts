import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  type CapabilityGraphResponse,
  type Instant,
  capabilityRefSchema,
  directoryEntrySchema,
  inboxResponseSchema,
  platformForHost,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, advanceResolving, applyTaskEvent, createTask, digestOfDirectory, registerCapability, writeRegisteredPreference } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import { allRows, getTask, latestMessages } from "@clarkcant/storage";

import { packageInstallDepsOf } from "../src/application/package-install.ts";
import { resumeTasksWaitingOnCapability } from "../src/capability-waiters.ts";
import { attachNodeVoice } from "../src/bootstrap/voice-bootstrap.ts";
import { raiseGapsForParkedTasks } from "../src/gap-parked-tasks.ts";
import { FixtureLiveAdapter } from "../src/test-support/voice-fixture.ts";
import { acquisitionOptionFor, leastReachFirst } from "../src/capability-gap-plan.ts";
import { queryCapabilityGraph } from "../src/capability-graph.ts";
import { sweepExpired } from "../src/expiry-notices.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { createRequestCapabilityTool } from "../src/request-capability-tool.ts";
import { SURFACE_HEADER } from "../src/routes/http.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * A capability gap closed by adding a package: the host asks once on the person's own surface, binds the yes to what was
 * shown, and carries the conversation on afterwards.
 */

const PACKAGE_ID = "com.example.calendar";
const VERSION = "1.2.0";
const HOST_PLATFORM = platformForHost(process.platform, process.arch);

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let indexPath: string;
let repo: string;
let gitDigest: string;
let previousIndex: string | undefined;

function git(...args: string[]): string {
  const result = spawnSync("git", ["-C", repo, ...args]);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

/** Commit `content` as the package's only file and return the ref and the digest a real fetch of it produces. */
function commit(content: string): { ref: string; digest: string } {
  writeFileSync(join(repo, "widget.json"), content);
  git("add", ".");
  git("commit", "--quiet", "-m", "change");
  const digest = digestOfDirectory(repo, { exclude: [".git"] });
  if (!digest.ok) throw new Error(digest.message);
  return { ref: git("rev-parse", "HEAD"), digest: digest.digest };
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    packageId: PACKAGE_ID,
    version: VERSION,
    displayName: "Calendar Plus",
    description: "A compact agenda and week view.",
    source: { kind: "local", path: repo },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: [HOST_PLATFORM ?? "web"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: ["Reads your calendar"],
    riskTier: "isolated-ui",
    sizeBytes: 40_960,
    digest: gitDigest,
    ...overrides,
  };
}

function writeIndex(entries: readonly Record<string, unknown>[]): void {
  writeFileSync(indexPath, JSON.stringify(entries));
}

async function call(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

const codeOf = (response: GatewayResponse): unknown => (response.body as { code?: unknown }).code;

async function waiting() {
  const response = await call("GET", "/inbox");
  expect(response.status).toBe(200);
  return inboxResponseSchema.parse(response.body).waiting.filter((item) => item.kind === "install-approval");
}

function decide(approvalId: string, decision: "granted" | "denied", digest = gitDigest, headers: Record<string, string> = {}) {
  return call("POST", `/packages/approvals/${approvalId}/decision`, { decision, digest }, headers);
}

const installedVersions = (): string[] =>
  allRows<{ version: string }>(services.runtime.db, "SELECT version FROM package_generations WHERE package_id = ?", PACKAGE_ID).map(
    (row) => row.version,
  );

const approvalDecision = (approvalId: string): string | undefined =>
  allRows<{ decision: string }>(services.runtime.db, "SELECT decision FROM approvals WHERE approval_id = ?", approvalId)[0]?.decision;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-request-capability-"));
  repo = join(dir, "git-source");
  mkdirSync(repo, { recursive: true });
  git("init", "--quiet");
  git("config", "user.email", "fixture@example.com");
  git("config", "user.name", "fixture");
  ({ digest: gitDigest } = commit(JSON.stringify({ id: PACKAGE_ID })));
  indexPath = join(dir, "directory.json");
  services = bootNodeServices({ dataDir: dir, label: "request capability test node" });
  deps = { services, now: () => new Date().toISOString() as Instant };
  previousIndex = process.env["CC_DIRECTORY_INDEX"];
  process.env["CC_DIRECTORY_INDEX"] = indexPath;
  writeIndex([entry()]);
  });

afterEach(() => {
  if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
  else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});


async function conversation(): Promise<string> {
  const created = await call("POST", "/conversations", {});
  expect(created.status).toBeLessThan(300);
  return (created.body as { conversationId: string }).conversationId;
}

function tool(conversationId: string, participant = false) {
  return createRequestCapabilityTool({
    packages: packageInstallDepsOf(services),
    conversationId,
    findCapabilities: (ask) => queryCapabilityGraph(services, { ...ask, furthestSource: "package" }, deps.now as () => Instant),
    participantTurn: () => participant,
  });
}

const ask = async (conversationId: string, params: Record<string, unknown> = {}) =>
  (await tool(conversationId).execute({ need: "zyzzyva agenda", goal: "Show next week", packageId: PACKAGE_ID, ...params })).text;

const saidIn = (conversationId: string): string => JSON.stringify(latestMessages(services.runtime.db, conversationId, 50));

async function onlyQuestion() {
  const items = await waiting();
  expect(items).toHaveLength(1);
  const [item] = items;
  if (item?.kind !== "install-approval") throw new Error("expected an install question");
  return item;
}

describe("asking to close a capability gap", () => {
  it("asks once even where the mode would install, and installs nothing by asking", async () => {
    const conversationId = await conversation();

    expect(await ask(conversationId)).toContain("hộp thư");
    expect(installedVersions()).toEqual([]);
    const item = await onlyQuestion();
    expect(item).toMatchObject({ packageId: PACKAGE_ID, gapRequest: { goal: "Show next week" } });
    // The goal is the model's: it is not put into the node's own description of what is being decided.
    expect(item.description).not.toContain("Show next week");

    expect(await ask(conversationId)).toContain("chưa hỏi thêm");
    expect(await waiting()).toHaveLength(1);
  });

  it("is not answerable by a machine surface", async () => {
    await ask(await conversation());
    const item = await onlyQuestion();

    const relayed = await decide(item.approvalId, "granted", gitDigest, { [SURFACE_HEADER]: "mcp" });

    expect(relayed.status).toBe(403);
    expect(installedVersions()).toEqual([]);
    expect(approvalDecision(item.approvalId)).toBe("pending");
  });

  it("installs on the person's yes and carries the conversation on", async () => {
    const conversationId = await conversation();
    await ask(conversationId);
    const item = await onlyQuestion();

    expect((await decide(item.approvalId, "granted")).status).toBe(200);

    expect(installedVersions()).toEqual([VERSION]);
    await vi.waitFor(() => expect(saidIn(conversationId)).toContain("host-continuation"), { timeout: 20_000 });
  });

  it("carries the conversation on after a no, with nothing installed", async () => {
    const conversationId = await conversation();
    await ask(conversationId);
    const item = await onlyQuestion();

    expect((await decide(item.approvalId, "denied")).status).toBe(200);

    expect(installedVersions()).toEqual([]);
    await vi.waitFor(() => expect(saidIn(conversationId)).toContain("không đồng ý"), { timeout: 20_000 });
  });

  it("refuses a yes for a listing that reaches further than what was asked about", async () => {
    await ask(await conversation());
    const item = await onlyQuestion();
    writeIndex([entry({ declaredReach: { browserTokens: [], secrets: [], origins: [{ origin: "https://api.example.com", purpose: "Reads your agenda." }] } })]);

    const answered = await decide(item.approvalId, "granted");

    expect(answered.status).toBe(409);
    expect(codeOf(answered)).toBe("REACH_CHANGED");
    expect(installedVersions()).toEqual([]);
  });

  it("asks nothing when something usable is already here", async () => {
    const here = createRequestCapabilityTool({
      packages: packageInstallDepsOf(services),
      conversationId: await conversation(),
      findCapabilities: async () =>
        ({ candidates: [{ availability: "available", form: "skill", title: "agenda-reader" }] }) as unknown as CapabilityGraphResponse,
    });

    expect((await here.execute({ need: "agenda", goal: "Show next week" })).text).toContain("agenda-reader");
    expect(await waiting()).toEqual([]);
  });

  it("does not count what only a coding agent has as something usable here", async () => {
    const other = createRequestCapabilityTool({
      packages: packageInstallDepsOf(services),
      conversationId: await conversation(),
      findCapabilities: async () =>
        ({
          candidates: [
            { source: "runtime", availability: "available", form: "skill", title: "agenda-reader" },
            { source: "runtime", availability: "needs-connection", form: "mcp-server", title: "agenda-server" },
          ],
        }) as unknown as CapabilityGraphResponse,
    });

    const answer = (await other.execute({ need: "compact agenda", goal: "Show next week" })).text;

    expect(answer).not.toMatch(/agenda-reader|agenda-server/u);
    expect(await waiting()).toHaveLength(1);
  });

  it("names what is installed but not signed in instead of asking for more, unless a package is named", async () => {
    const blocked = createRequestCapabilityTool({
      packages: packageInstallDepsOf(services),
      conversationId: await conversation(),
      findCapabilities: async () =>
        ({
          candidates: [
            { availability: "needs-connection", form: "package", title: "agenda-sync", readiness: { blockedReason: "not signed in" } },
          ],
        }) as unknown as CapabilityGraphResponse,
    });

    const answer = (await blocked.execute({ need: "agenda", goal: "Show next week" })).text;
    expect(answer).toContain("agenda-sync");
    expect(answer).toContain("not signed in");
    expect(await waiting()).toEqual([]);

    await blocked.execute({ need: "agenda", goal: "Show next week", packageId: PACKAGE_ID });
    expect(await waiting()).toHaveLength(1);
  });

  it("raises no question for a channel participant's turn or a package no directory lists", async () => {
    const conversationId = await conversation();

    await tool(conversationId, true).execute({ need: "agenda", goal: "Show next week", packageId: PACKAGE_ID });
    await ask(conversationId, { packageId: "com.example.absent" });

    expect(await waiting()).toEqual([]);
  });
});

describe("what follows an answer", () => {
  const continuations = (conversationId: string): number =>
    latestMessages(services.runtime.db, conversationId, 50).filter((message) => "hostWritten" in (message as object)).length;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

  async function asked() {
    const conversationId = await conversation();
    await ask(conversationId);
    return { conversationId, item: await onlyQuestion() };
  }

  it("happens once, however often the decision is sent again", async () => {
    const { conversationId, item } = await asked();

    const both = await Promise.all([decide(item.approvalId, "granted"), decide(item.approvalId, "granted")]);
    expect((await decide(item.approvalId, "granted")).status).toBe(409);
    await vi.waitFor(() => expect(continuations(conversationId)).toBe(1), { timeout: 20_000 });
    await settle();

    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(continuations(conversationId)).toBe(1);
    expect(saidIn(conversationId)).not.toContain("không thành công");
  });

  it("closes a question whose listing changed, so it can be asked again", async () => {
    const { conversationId, item } = await asked();
    writeIndex([entry({ declaredReach: { browserTokens: [], secrets: [], origins: [{ origin: "https://api.example.com", purpose: "Reads." }] } })]);

    expect(codeOf(await decide(item.approvalId, "granted"))).toBe("REACH_CHANGED");

    expect(approvalDecision(item.approvalId)).toBe("expired");
    await vi.waitFor(() => expect(saidIn(conversationId)).toContain("đã thay đổi"), { timeout: 20_000 });
    expect(await ask(conversationId)).toContain("Đã hỏi");
  });

  it("binds the yes to the connection scopes and purposes shown, not only to what is reached", async () => {
    const connection = (scope: string) => ({
      browserTokens: [],
      secrets: [],
      origins: [],
      connections: [
        { provider: "example.calendar", displayName: "Calendar", scopes: [{ scope, purpose: "Reads events." }], endpoints: ["https://api.example.com"] },
      ],
    });
    writeIndex([entry({ declaredReach: connection("events.read") })]);
    const { item } = await asked();
    writeIndex([entry({ declaredReach: connection("events.write") })]);

    expect(codeOf(await decide(item.approvalId, "granted"))).toBe("REACH_CHANGED");
    expect(installedVersions()).toEqual([]);
  });

  it("does not put a denied package to the person again", async () => {
    const { conversationId, item } = await asked();
    await decide(item.approvalId, "denied");
    await vi.waitFor(() => expect(continuations(conversationId)).toBe(1), { timeout: 20_000 });

    expect(await ask(conversationId)).toContain("không hỏi lại");
    expect((await tool(conversationId).execute({ need: "agenda", goal: "Show next week" })).text).not.toContain("Đã hỏi");
    expect(await waiting()).toEqual([]);
  });

  it("goes on when nobody answers in time, without asking again by itself", async () => {
    const { conversationId } = await asked();

    sweepExpired(services, new Date(Date.now() + 11 * 60_000).toISOString() as Instant);

    await vi.waitFor(() => expect(saidIn(conversationId)).toContain("đã hết hạn"), { timeout: 20_000 });
    expect(await ask(conversationId)).toContain("không hỏi lại");
  });

  it("writes a no into the conversation when an emergency stop holds turns back", async () => {
    const { conversationId, item } = await asked();
    expect((await call("POST", "/stop", {})).status).toBeLessThan(300);

    expect((await decide(item.approvalId, "denied")).status).toBe(200);

    await vi.waitFor(() => expect(saidIn(conversationId)).toContain("Đang dừng khẩn cấp"), { timeout: 20_000 });
    expect(continuations(conversationId)).toBe(0);
  });
});

describe("which listing is recommended", () => {
  const listed = (packageId: string, overrides: Record<string, unknown>) => {
    const parsed = directoryEntrySchema.parse(entry({ packageId, source: { kind: "npm", name: packageId, version: VERSION }, ...overrides }));
    const option = acquisitionOptionFor(parsed, "node_test");
    if (option === undefined) throw new Error("expected an option");
    return { entry: parsed, option, matched: 1 };
  };

  it("puts no new credential before a smaller lane, and a smaller lane before fewer origins", () => {
    const keyed = listed("keyed", {
      isolations: [{ facetKind: "ui", isolation: "declarative" }],
      riskTier: "declarative",
      declaredReach: { browserTokens: [], origins: [], secrets: [{ name: "CALENDAR_API_KEY", purpose: "Signs requests in." }] },
    });
    const service = listed("service", { isolations: [{ facetKind: "ui", isolation: "service" }], riskTier: "service" });
    const online = listed("online", {
      declaredReach: { browserTokens: [], secrets: [], origins: [{ origin: "https://api.example.com", purpose: "Reads." }] },
    });
    const quiet = listed("quiet", {});

    expect([keyed, service, online, quiet].sort(leastReachFirst).map((one) => one.entry.packageId)).toEqual([
      "quiet",
      "online",
      "service",
      "keyed",
    ]);
  });
});

describe("how long a yes lasts, and the other choices", () => {
  const OTHER_ID = "com.example.zz-agenda";
  const CAPABILITY = `${PACKAGE_ID}.agenda@1`;
  const uninstall = async (): Promise<void> => {
    expect((await call("POST", `/packages/${PACKAGE_ID}/uninstall`, {})).status).toBe(200);
  };
  const drop = (): void => {
    services.runtime.db.prepare("DELETE FROM package_generations WHERE package_id = ?").run(PACKAGE_ID);
  };
  const consents = async (): Promise<{ consentId: string; scope: string }[]> =>
    (((await call("GET", "/packages/consents")).body as { consents: { consentId: string; scope: string }[] }).consents);
  const answer = (approvalId: string, extra: Record<string, unknown>) =>
    call("POST", `/packages/approvals/${approvalId}/decision`, { decision: "granted", digest: gitDigest, ...extra });

  it("goes on without asking under a standing yes, asks again once it is taken back", async () => {
    const conversationId = await conversation();
    await ask(conversationId);
    const item = await onlyQuestion();
    expect(item.gapRequest?.scopes).toEqual(["once", "standing"]);
    expect((await answer(item.approvalId, { scope: "standing" })).status).toBe(200);
    expect(await consents()).toMatchObject([{ scope: "standing" }]);
    // Gone from the node without the person removing it, as a development session's build goes.
    drop();

    expect(await ask(await conversation())).toContain("permission the user gave earlier");
    expect(await waiting()).toEqual([]);
    expect(installedVersions().length).toBeGreaterThan(0);

    const [held] = await consents();
    expect((await call("POST", `/packages/consents/${held?.consentId ?? ""}/revoke`, {})).status).toBe(200);
    drop();
    expect(await ask(await conversation())).toContain("hộp thư");
    expect(await waiting()).toHaveLength(1);
  });

  it("takes a standing yes back when the person removes the package", async () => {
    await ask(await conversation());
    const item = await onlyQuestion();
    expect((await answer(item.approvalId, { scope: "standing" })).status).toBe(200);

    await uninstall();

    expect(await consents()).toEqual([]);
    expect(await ask(await conversation())).toContain("hộp thư");
    expect(allRows(services.runtime.db, "SELECT 1 FROM package_generations WHERE superseded_at IS NULL")).toEqual([]);
    expect(await waiting()).toHaveLength(1);
  });

  it("never keeps a lasting yes for unconfined code offered beside a confined choice", async () => {
    writeIndex([
      entry(),
      entry({ packageId: OTHER_ID, displayName: "Agenda Other", isolations: [{ facetKind: "ui", isolation: "trusted-native" }], riskTier: "trusted-native" }),
    ]);
    await tool(await conversation()).execute({ need: "compact agenda", goal: "Show next week" });
    const item = await onlyQuestion();
    expect(item.gapRequest?.options.map((option) => [option.riskTier, option.scopes])).toEqual([
      ["isolated-ui", ["once", "standing"]],
      ["trusted-native", ["once"]],
    ]);
    const native = item.gapRequest?.options[1];

    expect(codeOf(await answer(item.approvalId, { candidateId: native?.candidateId, scope: "standing" }))).toBe("CHOICE_NOT_OFFERED");
    expect(approvalDecision(item.approvalId)).toBe("pending");
    expect(installedVersions()).toEqual([]);

    expect((await answer(item.approvalId, { candidateId: native?.candidateId })).status).toBe(200);
    expect(await consents()).toEqual([]);
  });

  it("does not stretch a standing yes to other bytes, and keeps none for a single yes", async () => {
    await ask(await conversation());
    const first = await onlyQuestion();
    expect((await answer(first.approvalId, { scope: "standing" })).status).toBe(200);
    drop();
    ({ digest: gitDigest } = commit(JSON.stringify({ id: PACKAGE_ID, changed: true })));
    writeIndex([entry()]);

    expect(await ask(await conversation())).toContain("hộp thư");
    const second = await onlyQuestion();
    const again = await answer(second.approvalId, {});
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await consents()).toHaveLength(1);
  });

  it("refuses a lifetime or a choice the question did not offer", async () => {
    await ask(await conversation());
    const item = await onlyQuestion();

    expect(codeOf(await answer(item.approvalId, { scope: "task" }))).toBe("CHOICE_NOT_OFFERED");
    expect(codeOf(await answer(item.approvalId, { candidateId: "cand_00000000000000000000000000000000" }))).toBe("CHOICE_NOT_OFFERED");
    expect(approvalDecision(item.approvalId)).toBe("pending");
    expect(installedVersions()).toEqual([]);
  });

  it("offers the other listing that could do it, and installs the one the person picks", async () => {
    writeIndex([
      entry(),
      entry({ packageId: OTHER_ID, displayName: "Agenda Other" }),
    ]);
    await tool(await conversation()).execute({ need: "compact agenda", goal: "Show next week" });
    const item = await onlyQuestion();
    expect(item.gapRequest?.options.map((option) => option.packageId)).toEqual([PACKAGE_ID, OTHER_ID]);

    const other = item.gapRequest?.options[1];
    const picked = await answer(item.approvalId, { candidateId: other?.candidateId });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);

    expect(allRows<{ package_id: string }>(services.runtime.db, "SELECT package_id FROM package_generations").map((row) => row.package_id)).toEqual([OTHER_ID]);
  });

  it("names the enable step in the same question and grants it with the same yes", async () => {
    writeFileSync(
      join(repo, "clarkcant.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: PACKAGE_ID,
        version: VERSION,
        displayName: "Calendar Plus",
        description: "A compact agenda and week view.",
        hostApi: { min: 1, max: 1 },
        facets: [{ kind: "widget", id: `${PACKAGE_ID}.main`, entry: "tool.js", definition: "tool.json", isolation: "isolated-ui" }],
        requestedCapabilities: [CAPABILITY],
        permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
        platforms: ["linux-x64", "darwin-arm64", "darwin-x64", "win32-x64"],
        publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
      }),
    );
    git("add", ".");
    git("commit", "--quiet", "-m", "manifest");
    const digest = digestOfDirectory(repo, { exclude: [".git"] });
    if (!digest.ok) throw new Error(digest.message);
    gitDigest = digest.digest;
    writeIndex([entry({ riskTier: "service", isolations: [{ facetKind: "ui", isolation: "service" }] })]);
    // The mode would ask about a capability in the service lane on its own; the gap's yes names it.
    const written = writeRegisteredPreference(
      { db: services.runtime.db, now: deps.now as () => Instant },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "destructive", decision: "ask" }] },
        source: "user",
      },
    );
    expect(written.ok).toBe(true);
    const conversationId = await conversation();
    const said = await ask(conversationId);
    expect(said).toContain("hộp thư");
    const item = await onlyQuestion();
    expect(item.gapRequest?.options[0]?.steps).toEqual([
      { kind: "install", items: [] },
      { kind: "enable", items: [CAPABILITY] },
    ]);

    const answered = await answer(item.approvalId, {});

    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect((answered.body as { pendingCapabilities: unknown[] }).pendingCapabilities).toEqual([]);
  });
});

describe("a background task parked on a capability", () => {
  const CAPABILITY = capabilityRefSchema.parse(`${PACKAGE_ID}.agenda@1`);

  async function park(at?: Instant): Promise<{ conversationId: string; taskId: string }> {
    const conversationId = await conversation();
    const conductor = at === undefined ? services.conductor : { ...services.conductor, now: () => at };
    const task = createTask(conductor, {
      conversationId: conversationId as never,
      goal: "Send me next week's agenda",
      principal: { principalId: services.runtime.identity.ownerPrincipalId, kind: "user", nodeId: services.runtime.identity.nodeId } as never,
    });
    applyTaskEvent(conductor, task.taskId, "resolve.start");
    advanceResolving(conductor, task.taskId, { kind: "needs-capability", capabilityRef: CAPABILITY });
    return { conversationId, taskId: task.taskId };
  }

  it("opens two conversations made within the same millisecond", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const made = [await conversation(), await conversation()];
    clock.mockRestore();
    expect(new Set(made).size).toBe(2);
  });

  it("raises the question once, may be allowed for the task, and runs after the yes", async () => {
    const ran: string[] = [];
    services.conductor.runTask = ({ taskId }) => void ran.push(taskId);
    const parked = await park();

    await raiseGapsForParkedTasks(services);
    await raiseGapsForParkedTasks(services);
    const item = await onlyQuestion();
    expect(item.gapRequest?.scopes).toEqual(["once", "task", "standing"]);
    expect(ran).toEqual([]);

    registerCapability(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
      {
        ...CONTROLLED_CODE_TASK,
        ref: CAPABILITY,
        executionNodeId: services.runtime.identity.nodeId as never,
        summary: "Read the agenda.",
        effectCategory: "read",
        readiness: CONTROLLED_CODE_TASK.readiness,
      } as never,
    );
    expect((await call("POST", `/packages/approvals/${item.approvalId}/decision`, { decision: "granted", digest: gitDigest, scope: "task" })).status).toBe(200);

    await vi.waitFor(() => expect(ran).toEqual([parked.taskId]), { timeout: 20_000 });
  });

  it("goes on to the next task when one cannot be asked about, and waits longer before each new try", async () => {
    await park();
    await park();
    const said: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (said.push(String(chunk)), true));
    const newId = services.conductor.newId;
    let tries = 0;
    services.conductor.newId = (prefix: string) => {
      if (prefix === "rxp") {
        tries += 1;
        throw new Error("no id to be had");
      }
      return newId(prefix);
    };
    let clock = 1_000_000;
    const pass = () => raiseGapsForParkedTasks(services, () => clock);

    await pass();
    expect(tries).toBe(2);
    await pass();
    expect(tries).toBe(2);
    clock += 60_000;
    await pass();
    expect(tries).toBe(4);
    clock += 60_000;
    await pass();
    expect(tries).toBe(4);

    services.conductor.newId = newId;
    clock += 60_000;
    await pass();
    write.mockRestore();
    // Each task's own conversation has its question.
    expect(await waiting()).toHaveLength(2);
    expect(said.join("")).toContain("tried again later");
  });

  it("goes on by itself when the package's service was still starting at the yes, in one language", async () => {
    const ran: string[] = [];
    services.conductor.runTask = ({ taskId }) => void ran.push(taskId);
    services.serviceHost = {
      reconcile: async () => {},
      status: () => [{ packageId: PACKAGE_ID, facetId: "svc", state: "starting" }],
    } as unknown as NonNullable<NodeServices["serviceHost"]>;
    const parked = await park();
    await raiseGapsForParkedTasks(services);
    const item = await onlyQuestion();

    await decide(item.approvalId, "granted");

    await vi.waitFor(() => expect(saidIn(parked.conversationId)).toContain("đang khởi động"), { timeout: 20_000 });
    expect(saidIn(parked.conversationId)).not.toContain("service is");
    expect(ran).toEqual([]);

    registerCapability(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
      {
        ...CONTROLLED_CODE_TASK,
        ref: CAPABILITY,
        executionNodeId: services.runtime.identity.nodeId as never,
        summary: "Read the agenda.",
        effectCategory: "read",
        // As the service host registers it: a package's own capability, which no task-runner listing includes.
        providedBy: { packageId: PACKAGE_ID, version: VERSION, digest: gitDigest, generation: `${PACKAGE_ID}@${VERSION}:g1` },
        readiness: CONTROLLED_CODE_TASK.readiness,
      } as never,
    );
    await raiseGapsForParkedTasks(services);
    await raiseGapsForParkedTasks(services);
    expect(ran).toEqual([parked.taskId]);
  });

  it("runs a task that waited more than a day after the yes, though the package's start resumes waiters first", async () => {
    const ran: string[] = [];
    services.conductor.runTask = ({ taskId }) => void ran.push(taskId);
    // As the node boots it: a service that starts resumes what waited, before the answer's own follow-up runs.
    services.serviceHost = {
      reconcile: async () => {
        registerCapability(
          { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
          {
            ...CONTROLLED_CODE_TASK,
            ref: CAPABILITY,
            executionNodeId: services.runtime.identity.nodeId as never,
            summary: "Read the agenda.",
            effectCategory: "read",
            readiness: CONTROLLED_CODE_TASK.readiness,
          } as never,
        );
        resumeTasksWaitingOnCapability(services);
      },
      status: () => [],
    } as unknown as NonNullable<NodeServices["serviceHost"]>;
    const parked = await park(new Date(Date.now() - 25 * 60 * 60_000).toISOString() as Instant);
    await raiseGapsForParkedTasks(services);
    const item = await onlyQuestion();

    await decide(item.approvalId, "granted");

    await vi.waitFor(() => expect(ran).toEqual([parked.taskId]), { timeout: 20_000 });
    expect(getTask(services.runtime.db, parked.taskId)?.state).not.toBe("cancelled");
  });

  it("says the task stays waiting after a no", async () => {
    const parked = await park();
    await raiseGapsForParkedTasks(services);
    const item = await onlyQuestion();

    await decide(item.approvalId, "denied");

    await vi.waitFor(() => expect(saidIn(parked.conversationId)).toContain("vẫn đang chờ"), { timeout: 20_000 });
    await raiseGapsForParkedTasks(services);
    expect(await waiting()).toEqual([]);
  });
});

describe("answering the gap question by voice", () => {
  let server: Server;
  let voice: ReturnType<typeof attachNodeVoice>;
  let words = "";
  let socket: WebSocket;
  const heard: { type: string; text?: string; role?: string }[] = [];

  beforeEach(async () => {
    heard.length = 0;
    server = createServer();
    voice = attachNodeVoice({
      server,
      services,
      env: {},
      fixtureVoice: { service: { setWords: () => undefined }, createAdapter: () => new FixtureLiveAdapter({ words: () => words }) },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    socket.close();
    await voice.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function open(conversationId: string): Promise<void> {
    socket = new WebSocket(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/voice`);
    socket.on("message", (data: Buffer, binary: boolean) => {
      if (!binary) heard.push(JSON.parse(data.toString()) as (typeof heard)[number]);
    });
    await new Promise((resolve) => socket.once("open", resolve));
    socket.send(JSON.stringify({ type: "auth", token: services.runtime.identity.localToken, playbackVersion: 1, conversationId }));
    await vi.waitFor(() => expect(heard.some((frame) => frame.type === "ready")).toBe(true), { timeout: 5_000 });
  }

  /** One spoken sentence: enough audio for the fixture to hear it. */
  function say(text: string): void {
    words = text;
    socket.send(Buffer.alloc(32_000), { binary: true });
  }

  const saidAloud = (): string => heard.filter((frame) => frame.type === "transcript" && frame.role === "assistant").map((frame) => frame.text).join("\n");

  async function askAloud(): Promise<string> {
    const conversationId = await conversation();
    services.conductor.respondWithModel = async () => {
      const text = await ask(conversationId);
      return { text, segments: [{ kind: "text", text }], provider: "test", model: "test", elapsedMs: 1 };
    };
    await open(conversationId);
    say("add an agenda view");
    await vi.waitFor(() => expect(saidAloud()).toContain("Bạn đồng ý cài lần này hay không?"), { timeout: 20_000 });
    services.conductor.respondWithModel = async () => ({ text: "ok", segments: [{ kind: "text", text: "ok" }], provider: "test", model: "test", elapsedMs: 1 });
    return conversationId;
  }

  it("reads the question out and installs on a spoken yes, once only", async () => {
    await askAloud();
    expect(saidAloud()).toContain("Calendar Plus");
    expect(saidAloud()).toContain("khung cách ly");

    say("đồng ý");

    await vi.waitFor(() => expect(installedVersions()).toEqual([VERSION]), { timeout: 20_000 });
    await vi.waitFor(() => expect(saidAloud()).toContain("Đã cài"), { timeout: 20_000 });
    expect(((await call("GET", "/packages/consents")).body as { consents: unknown[] }).consents).toEqual([]);
  });

  it("says how the code runs, and takes no spoken yes for code that runs unconfined", async () => {
    writeIndex([entry({ isolations: [{ facetKind: "ui", isolation: "trusted-native" }], riskTier: "trusted-native" })]);
    const conversationId = await conversation();
    services.conductor.respondWithModel = async () => {
      const text = await ask(conversationId);
      return { text, segments: [{ kind: "text", text }], provider: "test", model: "test", elapsedMs: 1 };
    };
    await open(conversationId);
    say("add an agenda view");
    await vi.waitFor(() => expect(saidAloud()).toContain("toàn quyền trên máy tính này"), { timeout: 20_000 });
    expect(saidAloud()).toContain("Tui không nhận đồng ý bằng giọng nói");
    expect(saidAloud()).not.toContain("Bạn đồng ý cài lần này hay không?");

    services.conductor.respondWithModel = async () => ({ text: "ok", segments: [{ kind: "text", text: "ok" }], provider: "test", model: "test", elapsedMs: 1 });
    say("đồng ý");
    await vi.waitFor(() => expect(saidAloud()).toContain("ok"), { timeout: 20_000 });
    expect(installedVersions()).toEqual([]);
    expect(await waiting()).toHaveLength(1);
  });

  it("does not take a sentence that is not a yes, and a spoken no installs nothing", async () => {
    await askAloud();

    say("để tui nghĩ đã nha bạn");
    await vi.waitFor(() => expect(saidAloud().split("\n").length).toBeGreaterThan(2), { timeout: 20_000 });
    expect(installedVersions()).toEqual([]);

    say("không");
    await vi.waitFor(() => expect(saidAloud()).toContain("Đã từ chối"), { timeout: 20_000 });
    expect(installedVersions()).toEqual([]);
  });
});
