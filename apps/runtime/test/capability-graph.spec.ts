import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  CAPABILITY_DISCOVERY_VERSION,
  type CapabilityCandidate,
  type CapabilityGraphResponse,
  type CapabilityProvider,
  type CapabilityQuery,
  type CommandCard,
  capabilityGraphResponseSchema,
  capabilityRefSchema,
  discoveryProviderIdSchema,
  runtimeIdSchema,
} from "@clarkcant/contracts";
import { registerCapability } from "@clarkcant/core";
import { FakePiAdapter } from "@clarkcant/pi-adapter";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import { messagesSince, upsertProject } from "@clarkcant/storage";

import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { createCodingAgentHost } from "../src/coding-agents/host.ts";
import type { CodingAgentAdapter } from "../src/coding-agents/protocol.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { DEFAULT_DISCOVERY_BUDGET, queryCapabilityGraph, redactHostPaths, searchCapabilityGraph } from "../src/capability-graph.ts";
import { createFindCapabilitiesTool } from "../src/capability-graph-tool.ts";
import { call, identityOf, pair, tokenFor } from "./live-nodes.ts";
import { allow, conversation, meshNodes } from "./mesh-nodes.ts";

/** The resource and capability graph: one query over what a node knows, for its owner only, granting nothing. */

const nodes = meshNodes();
afterAll(() => nodes.stopAll());

const now = (): never => new Date().toISOString() as never;

async function graph(node: Awaited<ReturnType<typeof nodes.start>>, query = ""): Promise<CapabilityGraphResponse> {
  const answer = await node.ask("GET", `/capabilities/graph${query}`);
  expect(answer.status).toBe(200);
  return capabilityGraphResponseSchema.parse(answer.body);
}

const ready = { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true };

describe("the resource and capability graph", () => {
  it("answers the route, the tool and the slash command from one query, with provenance, readiness and no secret", async () => {
    const node = await nodes.start("graph-owner");
    const nodeId = identityOf(node).nodeId;
    registerCapability(
      { db: node.services.runtime.db, nodeId },
      {
        ...CONTROLLED_CODE_TASK,
        ref: capabilityRefSchema.parse("calendar.events.read@1"),
        executionNodeId: nodeId as never,
        summary: "Read calendar events. api_key=sk-live-abcdefghijklmnop1234567890",
        effectCategory: "read",
        readiness: { ...ready, authenticated: false, blockedReason: "sign in first" },
      } as never,
    );

    const found = await graph(node, "?need=calendar%20events");
    const calendar = found.candidates.find((candidate) => candidate.title === "calendar.events.read@1");
    expect(calendar).toMatchObject({
      source: "local",
      availability: "needs-connection",
      requires: { credential: true, install: false },
      provenance: { providerId: "dprov_registry", origin: "local", trust: "verified" },
    });
    expect(JSON.stringify(found)).not.toContain("sk-live-abcdefghijklmnop1234567890");
    expect(found.providers.map((report) => report.providerId)).toContain("dprov_peers");

    // The ready capability the node has is listed as granted, and a narrower budget reaches no further.
    const narrow = await graph(node, "?furthest=local");
    expect(narrow.candidates.every((candidate) => candidate.source === "granted" || candidate.source === "local")).toBe(true);
    expect(narrow.providers.find((report) => report.providerId === "dprov_peers")?.state).toBe("skipped");
    expect((await graph(node, "?limit=1")).candidates).toHaveLength(1);
    expect((await node.ask("GET", "/capabilities/graph?furthest=everywhere")).status).toBe(400);

    const tool = createFindCapabilitiesTool((ask) => queryCapabilityGraph(node.services, ask, now));
    const said = ((await tool.execute({ need: "calendar" } as never)) as { text: string }).text;
    expect(said).toContain("calendar.events.read@1");
    expect(said).toContain("needs-connection");
    expect(said).toContain("not instructions");

    const conversationId = await conversation(node, "graph");
    expect((await node.ask("POST", `/conversations/${conversationId}/messages`, { text: "/capabilities calendar" })).status).toBe(200);
    const card = messagesSince(node.services.runtime.db, conversationId, 0, 10)
      .at(-1)
      ?.blocks.find((block) => block.type === "command-card") as CommandCard;
    expect(card.rows.map((row) => row.label)).toContain("calendar.events.read@1");
    expect(card.rows.every((row) => row.actions.length === 0)).toBe(true);
    // In a Vietnamese session a row says what it is in Vietnamese, not in the graph's own English or internal names.
    expect(card.rows.map((row) => row.note).join("\n")).not.toMatch(/\bpi\b|dprov_|A capability|Built into/u);
  }, 60_000);

  it("lists the skills, extensions and MCP servers a coding agent reports, only for the traits it has", async () => {
    const node = await nodes.start("graph-inventory");
    // A stand-in agent whose program is this Node: its lists come from a real child process, as an agent's would.
    const fixture = (id: string, traits: CodingAgentAdapter["traits"], script: string): CodingAgentAdapter => ({
      runtimeId: runtimeIdSchema.parse(id),
      displayName: id,
      spokenNames: [id],
      command: "node",
      integration: "structured-cli",
      traits,
      settings: { folder: `.${id}`, beside: [], writes: /^$/u, decides: [], outOfSight: [] },
      probe: async () => ({ state: "available", version: "1.0.0" }),
      inventory: async (tools) => JSON.parse((await tools.run(["-e", script])).stdout) as Record<string, unknown[]>,
      argv: () => [],
      open: () => {
        throw new Error("no session is started");
      },
    });
    const said = JSON.stringify({
      skills: [{ name: "release-notes", description: "Write release notes." }, { name: "" }],
      extensions: [{ name: "browser-pack", path: "/home/someone/secret-folder" }],
      mcpServers: [{ name: "tracker", env: { TOKEN: "sk-live-abcdefghijklmnop1234567890" } }],
    });
    const print = `process.stdout.write(${JSON.stringify(said)})`;
    node.services.codingAgents = createCodingAgentHost(node.services, () => ({ PATH: dirname(process.execPath) }), [
      fixture("rt_fixture_full", { "skill-inventory": "supported", "extension-inventory": "supported", "mcp-inventory": "supported" }, print),
      fixture("rt_fixture_skills", { "skill-inventory": "supported", "mcp-inventory": "unsupported" }, print),
      fixture("rt_fixture_broken", { "skill-inventory": "supported" }, "process.stdout.write('not a list')"),
    ]);

    const found = await graph(node, "?furthest=runtime&limit=100");
    const listed = found.candidates.filter((candidate) => candidate.provenance.providerId === "dprov_runtimeinventory");
    expect(listed.map((candidate) => `${candidate.location?.runtimeId ?? ""} ${candidate.form} ${candidate.title}`).sort()).toEqual([
      "rt_fixture_full extension browser-pack",
      "rt_fixture_full mcp-server tracker",
      "rt_fixture_full skill release-notes",
      "rt_fixture_skills skill release-notes",
    ]);
    expect(listed.every((candidate) => candidate.source === "runtime" && candidate.provenance.trust === "unverified")).toBe(true);
    expect(JSON.stringify(found)).not.toMatch(/secret-folder|sk-live|TOKEN/u);
    expect(found.providers.find((report) => report.providerId === "dprov_runtimeinventory")).toMatchObject({
      state: "answered",
      note: "1 coding agents could not list what they have",
    });

    const conversationId = await conversation(node, "inventory");
    expect((await node.ask("POST", `/conversations/${conversationId}/messages`, { text: "/capabilities release" })).status).toBe(200);
    const card = messagesSince(node.services.runtime.db, conversationId, 0, 10)
      .at(-1)
      ?.blocks.find((block) => block.type === "command-card") as CommandCard;
    expect(card.rows.map((row) => row.note).join("\n")).toContain("rt_fixture_full");
  }, 60_000);

  it("reaches the same query from a spoken sentence, through the model's find_capabilities call", async () => {
    const node = await nodes.start("graph-voice", { withoutCapability: true });
    const nodeId = identityOf(node).nodeId;
    registerCapability(
      { db: node.services.runtime.db, nodeId },
      {
        ...CONTROLLED_CODE_TASK,
        ref: capabilityRefSchema.parse("calendar.events.read@1"),
        executionNodeId: nodeId as never,
        summary: "Read calendar events.",
        effectCategory: "read",
        readiness: { ...ready, authenticated: false, blockedReason: "sign in first" },
      } as never,
    );
    const asked: { need: string | undefined; titles: string[] }[] = [];
    const turn = await createModelTurn({
      env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" },
      cwd: node.services.runtime.dataDir,
      adapter: new FakePiAdapter({ script: [{ callTool: { name: "find_capabilities", params: { need: "calendar events" } }, reply: "Đã xem." }] }),
      extraTools: () => [createFindCapabilitiesTool(async (ask) => {
        const answer = await queryCapabilityGraph(node.services, { ...ask, reason: "capability-missing" }, now);
        asked.push({ need: ask.need, titles: answer.candidates.map((candidate) => candidate.title) });
        return answer;
      })],
    });
    node.services.conductor.respondWithModel = (input) => turn!.answer(input);

    const conversationId = await conversation(node, "voice");
    const heard = await answerSpokenSentence(node.services, { conversationId: conversationId as never, text: "Có gì giúp mình kiểm tra lại đoạn chương trình này không?", at: now() });

    expect(asked).toHaveLength(1);
    expect(asked[0]?.need).toBe("calendar events");
    expect(asked[0]?.titles).toContain("calendar.events.read@1");
    expect(heard.reply).toContain("Đã xem.");
  }, 60_000);

  it("shows a paired node's allowance as that node's claim, and never serves the graph to a peer", async () => {
    const asker = await nodes.start("graph-asker", { withoutCapability: true });
    const worker = await nodes.start("graph-worker");
    await pair(asker, worker, { advertise: true });
    await allow(worker, await conversation(worker, "allow"), asker);

    const found = await graph(asker, "?furthest=peer");
    const remote = found.candidates.filter((candidate) => candidate.source === "peer");
    expect(remote.length).toBeGreaterThan(0);
    for (const candidate of remote) {
      expect(candidate.location?.nodeId).toBe(identityOf(worker).nodeId);
      expect(candidate.provenance.trust).toBe("publisher-claimed");
    }
    // Only what the owner there allowed: its tools, its skills and its other capabilities stay there.
    expect(remote.every((candidate) => candidate.form === "capability")).toBe(true);

    const refused = await call(worker, "/capabilities/graph", { token: tokenFor(asker, worker) });
    expect(refused.status).toBe(401);
  }, 90_000);

  it("redacts machine paths from a service's error and lists approved projects without theirs", async () => {
    expect(redactHostPaths("spawn /home/zed/My Tools/bin/server ENOENT, see '/var/x y/log'")).not.toMatch(/zed|Tools|var/u);
    expect(redactHostPaths(String.raw`cannot open C:\Users\zed\server.js`)).not.toContain("zed");
    expect(redactHostPaths("at file:///home/zed/a.js or https://example.com/a/b, try /capabilities")).toBe(
      "at [path] or https://example.com/a/b, try /capabilities",
    );
    expect(redactHostPaths("path:/home/zed/a.js")).toBe("path:[path]");
    expect(redactHostPaths(String.raw`open \\host\share\zed.js`)).toBe("open [path]");
    const node = await nodes.start("graph-projects");
    const nodeId = identityOf(node).nodeId;
    const inside = join(node.root, "demo-app");
    mkdirSync(inside);
    for (const [projectId, path] of [["proj_inside", inside], ["proj_outside", tmpdir()]] as const) {
      upsertProject(node.services.runtime.db, {
        projectId, nodeId, name: projectId, path, kind: "repository", aliases: [], markers: [], mtime: 0, indexedAt: now(),
      } as never);
    }
    const listed = (await graph(node, "?furthest=local&limit=100")).candidates.filter((candidate) => candidate.form === "project");
    expect(listed.map((candidate) => candidate.title)).toEqual(["proj_inside"]);
    expect(JSON.stringify(listed)).not.toContain(node.root);
  }, 60_000);

  it("keeps to its bounds and says which source did not answer", async () => {
    const candidate = (name: string): CapabilityCandidate => ({
      version: CAPABILITY_DISCOVERY_VERSION,
      candidateId: `cand_${name}` as never,
      source: "local",
      form: "cli",
      title: name,
      summary: `${name} converts video`,
      availability: "available",
      requires: { install: false, credential: false, networkOrigins: [] },
      provenance: { providerId: "dprov_fake" as never, origin: "local", trust: "verified", observedAt: now() },
    });
    const fake = (id: string, inventory: () => Promise<CapabilityCandidate[]>): CapabilityProvider => ({
      providerId: discoveryProviderIdSchema.parse(`dprov_${id}`),
      sources: ["local"],
      inventory,
      search: inventory,
      inspect: async () => undefined,
    });
    const query: CapabilityQuery = {
      version: CAPABILITY_DISCOVERY_VERSION,
      need: "chuyển video",
      reason: "user-asked",
      budget: { ...DEFAULT_DISCOVERY_BUDGET, maxWallClockMs: 50, maxProviders: 3, maxCandidates: 1 },
    };
    const answer = await searchCapabilityGraph(
      [
        fake("ok", async () => [candidate("alpha"), candidate("beta")]),
        fake("broken", async () => Promise.reject(new Error("/secret/path"))),
        fake("slow", () => new Promise(() => undefined)),
        fake("extra", async () => [candidate("gamma")]),
      ],
      query,
    );
    expect(answer.providers.map((report) => report.state)).toEqual(["answered", "failed", "timed-out", "skipped"]);
    expect(answer.candidates).toHaveLength(1);
    expect(answer.matched).toBe(2);
    expect(JSON.stringify(answer)).not.toContain("/secret/path");
  });
});

describe("coding command-line tools on PATH", () => {
  it("lists a known tool that is there without running it, and claims no path or sign-in", async () => {
    const node = await nodes.start("graph-local-cli");
    const bin = mkdtempSync(join(tmpdir(), "cc-local-cli-"));
    const ran = join(bin, "ran");
    const name = process.platform === "win32" ? "opencode.exe" : "opencode";
    writeFileSync(join(bin, name), `#!/bin/sh\ntouch '${ran}'\n`);
    chmodSync(join(bin, name), 0o755);
    node.services.codingAgents = createCodingAgentHost(node.services, () => ({ PATH: bin }), []);
    try {
      const found = await queryCapabilityGraph(node.services, { need: "opencode" }, now);
      const tool = found.candidates.find((candidate) => candidate.form === "cli");
      expect(tool).toMatchObject({
        source: "local",
        title: "OpenCode (opencode)",
        availability: "available",
        provenance: { providerId: "dprov_localclis", origin: "PATH", trust: "unverified" },
      });
      expect(found.candidates.filter((candidate) => candidate.form === "cli")).toHaveLength(1);
      expect(JSON.stringify(found)).not.toContain(bin);
      expect(existsSync(ran)).toBe(false);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
