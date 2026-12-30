import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type InboxResponse, type Instant, platformForHost } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, digestOfDirectory, writeRegisteredPreference } from "@clarkcant/core";

import { createManagePackageTool } from "../src/manage-package-tool.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { performNoticeOperation } from "../src/notice-operations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { runUpdateCheckOnce } from "../src/update-checks.ts";

/**
 * A host upgrade: a package installed by a host that did not know one of its parts has a record of it, and this host
 * understands it. The node says so once, and nothing changes until the person turns it on.
 */

const AT = "2026-10-08T03:00:00.000Z";
const HOST_PLATFORM = platformForHost(process.platform, process.arch) ?? "web";
const ID = "com.example.upgraded";
const LATER = "com.example.upgraded.afterglow";

describe("parts an install skipped that this host now understands", () => {
  let dir: string;
  let services: NodeServices;
  let deps: GatewayDeps;
  let indexPath: string;
  let previousIndex: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clarkcant-new-parts-"));
    indexPath = join(dir, "directory.json");
    services = bootNodeServices({ dataDir: dir, label: "new parts test node" });
    deps = { services, now: () => AT as Instant };
    previousIndex = process.env["CC_DIRECTORY_INDEX"];
    process.env["CC_DIRECTORY_INDEX"] = indexPath;
    publish();
  });

  afterEach(() => {
    if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
    else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
    services.runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A package of two themes, listed by its folder. */
  function publish(description = "Two themes."): void {
    const folder = join(dir, "package");
    mkdirSync(join(folder, "themes"), { recursive: true });
    writeFileSync(
      join(folder, "clarkcant.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: ID,
        version: "1.0.0",
        displayName: "Upgraded",
        description,
        hostApi: { min: 1, max: 1 },
        facets: [
          { kind: "themes", id: "dusk", entry: "themes/dusk.json", isolation: "declarative" },
          { kind: "themes", id: LATER, entry: "themes/afterglow.json", isolation: "declarative" },
        ],
        requestedCapabilities: [],
        permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
        platforms: [HOST_PLATFORM],
      }),
    );
    writeFileSync(join(folder, "themes", "dusk.json"), JSON.stringify({ appearanceApi: { min: 1, max: 1 }, id: "dusk", displayName: "Dusk" }));
    writeFileSync(join(folder, "themes", "afterglow.json"), JSON.stringify({ appearanceApi: { min: 1, max: 1 }, id: LATER, displayName: "Afterglow" }));
    const digest = digestOfDirectory(folder, { exclude: [] });
    if (!digest.ok) throw new Error(digest.message);
    writeFileSync(
      indexPath,
      JSON.stringify([
        {
          packageId: ID,
          version: "1.0.0",
          displayName: "Upgraded",
          description,
          source: { kind: "local", path: folder },
          publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
          preview: {},
          facets: ["themes"],
          isolations: [{ facetKind: "themes", isolation: "declarative" }],
          platforms: [HOST_PLATFORM],
          hostApi: { min: 1, max: 1 },
          permissionsSummary: [],
          riskTier: "declarative",
          sizeBytes: 512,
          digest: digest.digest,
        },
      ]),
    );
  }

  function request(method: "GET" | "POST", path: string, body?: unknown): Promise<GatewayResponse> {
    return handleRequest(deps, {
      method,
      path,
      query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
  }

  /** Install, then record what an older host would have: the second facet skipped, as a kind it did not know. */
  async function installAsAnOlderHost(kind = "themes-later"): Promise<void> {
    const installed = await request("POST", "/packages/install", { packageId: ID, version: "1.0.0" });
    expect(installed.status, JSON.stringify(installed.body)).toBe(200);
    services.runtime.db
      .prepare("UPDATE package_generations SET document = json_set(document, '$.skippedFacets', json(?))")
      .run(JSON.stringify([{ kind, id: LATER, isolation: "declarative" }]));
  }

  function check(): void {
    runUpdateCheckOnce({
      services,
      dataDir: dir,
      installDeps: { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT as Instant, newId: services.conductor.newId },
      now: () => AT as Instant,
    });
  }

  const inbox = async (): Promise<InboxResponse> => (await request("GET", "/inbox")).body as InboxResponse;
  const themes = async (): Promise<string> => JSON.stringify(((await request("GET", "/themes")).body as { themes: unknown }).themes);
  const records = (): unknown[] =>
    (services.runtime.db.prepare("SELECT document FROM package_generations WHERE superseded_at IS NULL").all() as { document: string }[]).map(
      (row) => (JSON.parse(row.document) as { skippedFacets?: unknown }).skippedFacets,
    );

  async function partsNotice() {
    const notice = (await inbox()).notices.find((candidate) => candidate.subject?.kind === "package-parts");
    if (notice === undefined) throw new Error("expected a notice about new parts");
    return notice;
  }

  function ask(noticeId: string): Promise<GatewayResponse> {
    return request("POST", `/inbox/notices/${noticeId}/actions/turn-on-parts`, { source: "click" });
  }

  function askPolicy(): void {
    const written = writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT as Instant },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "ask" }] },
        source: "user",
      },
    );
    expect(written.ok).toBe(true);
  }

  it("says so once, with the parts and their lane, and changes nothing", async () => {
    await installAsAnOlderHost();
    check();
    check();
    const found = (await inbox()).notices.filter((candidate) => candidate.subject?.kind === "package-parts");
    expect(found).toHaveLength(1);
    expect(found[0]?.newParts).toEqual({ parts: [{ kind: "themes", id: LATER, lane: "declarative" }], lane: "declarative" });
    expect(found[0]?.actions).toContainEqual({ id: "turn-on-parts", placement: "primary" });
    expect(await themes()).not.toContain("Afterglow");
    expect(records()).toEqual([[{ kind: "themes-later", id: LATER, isolation: "declarative" }]]);
    const tool = createManagePackageTool({ packages: { runtime: services.runtime, conductor: services.conductor }, channel: () => "chat" });
    expect(((await tool.execute({ action: "list" })) as { text: string }).text).toContain(`${ID} 1.0.0: themes (declarative)`);
  });

  it("is the person's decision: an agent cannot turn them on", async () => {
    await installAsAnOlderHost();
    check();
    const notice = await partsNotice();
    const refused = await performNoticeOperation(services, { noticeId: notice.noticeId, action: "turn-on-parts", surface: "agent" }, () => AT as Instant);
    expect(refused).toMatchObject({ ok: false, code: "PERSON_ONLY" });
    expect(await themes()).not.toContain("Afterglow");
  });

  it("is offered to a sentence, which alone turns nothing on: spoken asks back, typed points at the button", async () => {
    await installAsAnOlderHost();
    check();
    const spoken = await request("POST", "/app-intents", { text: "turn on the new parts", source: "voice" });
    expect(spoken.body).toMatchObject({ decision: { kind: "needs-confirmation", intent: { noticeAction: "turn-on-parts" } } });
    const typed = await request("POST", "/app-intents", { text: "bật các phần mới", source: "chat" });
    expect(typed.body).toMatchObject({ decision: { kind: "intent", intent: { kind: "inbox.open" } } });
    expect(await themes()).not.toContain("Afterglow");
  });

  it("turns them on when the person presses, as a new generation of the same files", async () => {
    await installAsAnOlderHost();
    check();
    const answered = await ask((await partsNotice()).noticeId);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(await themes()).toContain("Afterglow");
    expect(records()).toEqual([undefined]);
    expect((await inbox()).notices.some((candidate) => candidate.subject?.kind === "package-parts")).toBe(false);
  });

  it("asks first when the execution policy says so, shows the parts on the question, and waits for the answer", async () => {
    await installAsAnOlderHost();
    askPolicy();
    check();
    const notice = await partsNotice();
    const answered = await ask(notice.noticeId);
    expect(answered.body).toMatchObject({ outcome: "approval-required" });
    expect(await themes()).not.toContain("Afterglow");
    const [waiting] = (await inbox()).waiting;
    expect(waiting).toMatchObject({ kind: "install-approval", newParts: { parts: [{ kind: "themes", id: LATER }] } });
    if (waiting?.kind !== "install-approval") throw new Error("expected an install approval");
    expect(waiting.description).toContain("themes");

    const approved = await request("POST", `/packages/approvals/${waiting.approvalId}/decision`, {
      decision: "granted",
      digest: waiting.operationDigest,
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await themes()).toContain("Afterglow");
    expect((await inbox()).notices.some((candidate) => candidate.subject?.kind === "package-parts")).toBe(false);
  });

  it("does not install a package again that was uninstalled after the question was asked", async () => {
    await installAsAnOlderHost();
    askPolicy();
    check();
    await ask((await partsNotice()).noticeId);
    const [waiting] = (await inbox()).waiting;
    if (waiting?.kind !== "install-approval") throw new Error("expected an install approval");
    services.runtime.db.prepare("UPDATE package_generations SET superseded_at = ?").run(AT);
    const approved = await request("POST", `/packages/approvals/${waiting.approvalId}/decision`, {
      decision: "granted",
      digest: waiting.operationDigest,
    });
    expect(approved.body).toMatchObject({ code: "PARTS_NOT_OFFERED" });
    expect(records()).toEqual([]);
  });

  it("says nothing about a kind it still does not know, or one it does not load", async () => {
    await installAsAnOlderHost();
    // The record names another facet: nothing this package now reads was skipped.
    services.runtime.db.prepare("UPDATE package_generations SET document = json_set(document, '$.skippedFacets', json(?))").run(
      JSON.stringify([{ kind: "agents", id: "com.example.upgraded.agents", isolation: "declarative" }]),
    );
    check();
    expect((await inbox()).notices).toEqual([]);
  });

  it("offers nothing once the directory no longer lists what is installed", async () => {
    await installAsAnOlderHost();
    check();
    const notice = await partsNotice();
    publish("Changed since.");
    const [now] = (await inbox()).notices;
    expect(now?.actions).toContainEqual({ id: "turn-on-parts", placement: "menu", unavailable: "listing-changed" });
    const answered = await ask(notice.noticeId);
    expect(answered.body).toMatchObject({ code: "ACTION_UNAVAILABLE" });
    expect(await themes()).not.toContain("Afterglow");
  });
});
