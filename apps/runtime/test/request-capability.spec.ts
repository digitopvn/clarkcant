import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type CapabilityGraphResponse,
  type Instant,
  directoryEntrySchema,
  inboxResponseSchema,
  platformForHost,
} from "@clarkcant/contracts";
import { digestOfDirectory } from "@clarkcant/core";
import { allRows, latestMessages } from "@clarkcant/storage";

import { packageInstallDepsOf } from "../src/application/package-install.ts";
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
