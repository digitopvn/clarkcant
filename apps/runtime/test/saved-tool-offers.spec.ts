import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant, SavedToolDetail, SavedToolFile, SavedToolOffers, SavedToolSummary } from "@clarkcant/contracts";
import { createConversation } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { composeLayout } from "../src/compose-layout.ts";
import { type GatewayResponse, handleRequest } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { readStatedData } from "../src/stated-data.ts";
import { surveyMiniApp } from "../src/test-support/survey-mini-app.ts";

/**
 * A tool published as a package: one node exports it, another installs the package that carries the file and is offered
 * it. The node under test adds it only when asked.
 */

const AT = "2026-12-01T09:00:00.000Z";
const PACKAGE_ID = "com.example.survey";
const FACET_ID = "com.example.survey.tool";
const DIGEST = "sha256:survey-package";

const dirs: string[] = [];
const running = new Set<NodeServices>();
let previousIndex: string | undefined;

interface Node {
  services: NodeServices;
  dir: string;
  call: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<{ status: number; body: T }>;
}

function boot(): Node {
  const dir = mkdtempSync(join(tmpdir(), "clarkcant-tool-offers-"));
  dirs.push(dir);
  const services = bootNodeServices({ dataDir: dir, label: "tool offers", respondWithModel: () => Promise.reject(new Error("no turn may start from a tool")) });
  running.add(services);
  const call: Node["call"] = async (method, path, body) => {
    const answer: GatewayResponse = await handleRequest({ services, now: () => AT as never }, {
      method, path, query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    return { status: answer.status, body: answer.body as never };
  };
  return { services, dir, call };
}

/** The file another node writes for a tool a person saved there. */
async function exportedTool(): Promise<SavedToolFile> {
  const author = boot();
  createConversation(author.services.runtime.db, { conversationId: "conv_first", homeNodeId: author.services.runtime.identity.nodeId, title: "Project", at: AT as Instant });
  const data = readStatedData(surveyMiniApp.data);
  if (!data.ok) throw new Error(data.problem);
  const made = composeLayout(author.services.compose, {
    conversationId: "conv_first", messageId: "msg_survey", principalId: author.services.runtime.identity.ownerPrincipalId,
    layout: surveyMiniApp.layout, title: surveyMiniApp.title, statedDatasets: data.datasets, ...(surveyMiniApp.state === undefined ? {} : { state: surveyMiniApp.state }),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const saved = await author.call<SavedToolSummary>("POST", "/saved-tools", { instanceId: made.instanceId, name: "Khảo sát hiện trường" });
  expect(saved.status).toBe(201);
  const exported = await author.call<{ file: SavedToolFile }>("GET", `/saved-tools/${saved.body.toolId}/export`);
  expect(exported.status).toBe(200);
  return exported.body.file;
}

/** A package holding `contents` as its tool file, installed and running on `node`. */
function install(node: Node, contents: string): void {
  const root = join(node.dir, "package");
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(join(root, "tools", "survey.clark-tool.json"), contents);
  const facet = { kind: "saved-tools", id: FACET_ID, entry: "tools/survey.clark-tool.json", isolation: "declarative" };
  writeFileSync(join(root, "clarkcant.json"), JSON.stringify({
    schemaVersion: 2, id: PACKAGE_ID, version: "1.0.0", displayName: "Site survey", description: "A tool.", hostApi: { min: 1, max: 1 },
    facets: [facet], requestedCapabilities: [],
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] }, platforms: ["web"],
  }));
  const index = join(node.dir, "directory.json");
  writeFileSync(index, JSON.stringify([{
    packageId: PACKAGE_ID, version: "1.0.0", displayName: "Site survey", description: "A tool.", source: { kind: "local", path: root },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" }, preview: {}, facets: ["saved-tools"],
    isolations: [{ facetKind: "saved-tools", isolation: "declarative" }], platforms: ["linux-x64"], hostApi: { min: 1, max: 1 },
    permissionsSummary: [], riskTier: "declarative", sizeBytes: 1024, digest: DIGEST,
  }]));
  process.env["CC_DIRECTORY_INDEX"] = index;
  const { nodeId } = node.services.runtime.identity;
  node.services.runtime.db
    .prepare(
      `INSERT INTO package_generations
         (generation_id, package_id, version, digest, node_id, code_generation, activated_at, superseded_at, document)
       VALUES ('gen_survey', ?, '1.0.0', ?, ?, 'code-1', ?, NULL, ?)`,
    )
    .run(PACKAGE_ID, DIGEST, nodeId, AT, JSON.stringify({
      generationId: "gen_survey", packageId: PACKAGE_ID, version: "1.0.0", digest: DIGEST, nodeId, codeGeneration: "code-1",
      activatedAt: AT, uiOnlyFacets: [], grantedCapabilities: [],
    }));
}

const offersOn = async (node: Node): Promise<SavedToolOffers> => (await node.call<SavedToolOffers>("GET", "/saved-tools/offers")).body;
const toolsOn = async (node: Node): Promise<SavedToolSummary[]> => (await node.call<{ tools: SavedToolSummary[] }>("GET", "/saved-tools")).body.tools;

beforeEach(() => {
  previousIndex = process.env["CC_DIRECTORY_INDEX"];
  delete process.env["CC_DIRECTORY_INDEX"];
});
afterEach(async () => {
  if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
  else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
  for (const services of running) services.runtime.close();
  running.clear();
  for (const dir of dirs.splice(0)) await removeTestDirectory(dir);
});

describe("a tool an installed package carries", () => {
  it("is offered, added once as the person's own, and stays when the package goes", async () => {
    const file = await exportedTool();
    const node = boot();
    install(node, JSON.stringify(file));

    const found = await offersOn(node);
    expect(found.problems).toEqual([]);
    expect(found.offers).toMatchObject([{ packageId: PACKAGE_ID, packageName: "Site survey", facetId: FACET_ID, name: "Khảo sát hiện trường", state: "ready" }]);
    expect(await toolsOn(node)).toEqual([]);

    const [offer] = found.offers;
    const request = { packageId: offer?.packageId, facetId: offer?.facetId, digest: offer?.digest };
    const added = await node.call<SavedToolSummary>("POST", "/saved-tools/offers", request);
    expect(added.status).toBe(201);
    const again = await node.call<SavedToolSummary>("POST", "/saved-tools/offers", request);
    expect(again.body.toolId).toBe(added.body.toolId);
    expect(await toolsOn(node)).toHaveLength(1);
    expect((await offersOn(node)).offers).toEqual([]);
    const detail = await node.call<SavedToolDetail>("GET", `/saved-tools/${added.body.toolId}`);
    expect(detail.body.recipe?.provenance.from).toBe("file");

    // Deleted, it is offered again, and adding brings the same copy back.
    expect((await node.call("DELETE", `/saved-tools/${added.body.toolId}`)).status).toBe(200);
    expect((await offersOn(node)).offers).toHaveLength(1);
    expect((await node.call<SavedToolSummary>("POST", "/saved-tools/offers", request)).body.toolId).toBe(added.body.toolId);
    expect(await toolsOn(node)).toHaveLength(1);

    node.services.runtime.db.prepare("UPDATE package_generations SET superseded_at = ? WHERE generation_id = 'gen_survey'").run(AT);
    expect((await offersOn(node)).offers).toEqual([]);
    expect(await toolsOn(node)).toHaveLength(1);
  });

  it("adds nothing for a tool that is not the one shown", async () => {
    const node = boot();
    install(node, JSON.stringify(await exportedTool()));
    const changed = await node.call<{ code: string }>("POST", "/saved-tools/offers", { packageId: PACKAGE_ID, facetId: FACET_ID, digest: `sha256:${"0".repeat(64)}` });
    expect([changed.status, changed.body.code]).toEqual([409, "SAVED_TOOL_OFFER_CHANGED"]);
    const unknown = await node.call<{ code: string }>("POST", "/saved-tools/offers", { packageId: PACKAGE_ID, facetId: "com.example.other", digest: `sha256:${"0".repeat(64)}` });
    expect([unknown.status, unknown.body.code]).toEqual([404, "SAVED_TOOL_OFFER_UNKNOWN"]);
    expect(await toolsOn(node)).toEqual([]);
  });

  it("is not offered when the file was edited after it was exported", async () => {
    const file = await exportedTool();
    const node = boot();
    install(node, JSON.stringify({ ...file, tool: { ...file.tool, name: "Something else" } }));
    expect(await offersOn(node)).toEqual({ offers: [], problems: [{ packageId: PACKAGE_ID, packageName: "Site survey", facetId: FACET_ID, reason: "unreadable" }] });
    expect(await toolsOn(node)).toEqual([]);
  });

  it("says when the file is in a format only a newer ClarkCant reads", async () => {
    const file = await exportedTool();
    const node = boot();
    install(node, JSON.stringify({ ...file, schemaVersion: file.schemaVersion + 1 }));
    expect((await offersOn(node)).problems).toMatchObject([{ reason: "newer-format" }]);
  });

  it("reads a file an editor put a byte order mark in front of", async () => {
    const file = await exportedTool();
    const node = boot();
    install(node, `\uFEFF${JSON.stringify(file)}`);
    expect((await offersOn(node)).offers).toHaveLength(1);
  });

  it("is added again, afresh, after the deleted copy is past keeping", async () => {
    const node = boot();
    install(node, JSON.stringify(await exportedTool()));
    const [offer] = (await offersOn(node)).offers;
    const request = { packageId: offer?.packageId, facetId: offer?.facetId, digest: offer?.digest };
    const added = await node.call<SavedToolSummary>("POST", "/saved-tools/offers", request);
    expect((await node.call("DELETE", `/saved-tools/${added.body.toolId}`)).status).toBe(200);
    node.services.runtime.db.prepare("UPDATE saved_tools SET deleted_at = ?").run("2020-01-01T00:00:00.000Z");

    const afresh = await node.call<SavedToolSummary>("POST", "/saved-tools/offers", request);
    expect([afresh.status, afresh.body.toolId]).toEqual([201, added.body.toolId]);
    expect(await toolsOn(node)).toHaveLength(1);
  });
});
