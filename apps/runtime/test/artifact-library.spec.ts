import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ARTIFACT_LIBRARY_LIMITS, artifactLibraryResponseSchema, type ArtifactLibraryResponse } from "@clarkcant/contracts";
import { createInstance, pinInstance } from "@clarkcant/core";
import { TABLE } from "@clarkcant/data-canvas";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { composeLayout } from "../src/compose-layout.ts";
import { type GatewayDeps, type GatewayResponse, handleRequest } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { readStatedData } from "../src/stated-data.ts";
import { surveyMiniApp } from "../src/test-support/survey-mini-app.ts";

/**
 * The library's list over the wire the app uses: only what exists is listed, each under one kind, and a create is
 * offered only where something can carry it out.
 */

const AT = "2026-12-20T09:00:00.000Z";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let previousIndex: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-artifact-library-"));
  previousIndex = process.env["CC_DIRECTORY_INDEX"];
  delete process.env["CC_DIRECTORY_INDEX"];
  services = bootNodeServices({ dataDir: dir, label: "artifact library test" });
  deps = { services, now: () => AT as never };
});

afterEach(async () => {
  if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
  else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
  services.runtime.close();
  await removeTestDirectory(dir);
});

async function call(method: string, path: string, body?: unknown, authed = true): Promise<GatewayResponse> {
  const [pathname = "", search = ""] = path.split("?");
  return handleRequest(deps, {
    method,
    path: pathname,
    query: Object.fromEntries(new URLSearchParams(search)),
    headers: authed ? { authorization: `Bearer ${services.runtime.identity.localToken}` } : {},
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

async function library(query = ""): Promise<ArtifactLibraryResponse> {
  const response = await call("GET", `/library${query}`);
  expect(response.status).toBe(200);
  return artifactLibraryResponseSchema.parse(response.body);
}

async function conversation(): Promise<string> {
  const created = await call("POST", "/conversations", { title: "thư viện" });
  return (created.body as { conversationId: string }).conversationId;
}

async function upload(conversationId: string, filename: string, mime: string, content: string): Promise<string> {
  const uploaded = await call("POST", "/attachments", { conversationId, filename, mime, contentBase64: Buffer.from(content).toString("base64") });
  expect(uploaded.status).toBe(201);
  return (uploaded.body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
}

async function send(conversationId: string, attachmentIds: string[]): Promise<void> {
  const sent = await call("POST", `/conversations/${conversationId}/messages`, { text: "giữ giúp tôi", attachmentIds });
  expect(sent.status).toBeLessThan(300);
}

/** A widget instance of `definitionId`, held in the conversation by a pin. */
function placeWidget(conversationId: string, definitionId: string, title: string): string {
  const { instanceId } = createInstance(services.conductor, {
    definition: { ...TABLE, id: definitionId },
    packageDigest: "sha256:library-test",
    ownerPrincipalId: services.runtime.identity.ownerPrincipalId as never,
    props: { title, datasetRef: "dataset_none", columns: ["name"] },
  });
  expect(pinInstance(services.conductor, { conversationId, instanceId, displayMode: "compact", maxPins: 8 }).ok).toBe(true);
  return instanceId;
}

describe("GET /library", () => {
  it("is refused without the token every local read needs", async () => {
    expect((await call("GET", "/library", undefined, false)).status).toBe(401);
  });

  it("lists nothing on a new node, and offers to create only what needs no installed widget", async () => {
    const read = await library();

    expect(read).toMatchObject({ items: [], total: 0, truncated: false, problems: [] });
    expect(read.kinds.map((kind) => kind.id)).toEqual(["document", "design-canvas", "spreadsheet", "slides", "dashboard", "mini-app", "image", "file"]);
    expect(read.kinds.filter((kind) => kind.create !== undefined).map((kind) => kind.id)).toEqual(["dashboard", "mini-app"]);
    expect(read.kinds.every((kind) => kind.count === 0)).toBe(true);
  });

  it("lists a file only once a message carried it, under the kind its type belongs to", async () => {
    const conversationId = await conversation();
    const notes = await upload(conversationId, "Kế hoạch ra mắt.md", "text/markdown", "# Kế hoạch\n");
    const costs = await upload(conversationId, "chi-phi.csv", "text/csv", "tên,tiền\nA,1\n");
    expect((await library()).items).toEqual([]);

    await send(conversationId, [notes, costs]);
    const read = await library();

    expect(Object.fromEntries(read.items.map((item) => [item.title, item.kindId]))).toEqual({
      "Kế hoạch ra mắt.md": "document",
      "chi-phi.csv": "spreadsheet",
    });
    expect(read.items.find((item) => item.kindId === "document")).toMatchObject({
      itemId: `attachment:${notes}`,
      target: { source: "attachment", attachmentId: notes, conversationId, mimeType: "text/markdown" },
    });
  });

  it("lists a file a widget finished, and a held widget of a recognised kind, but no other widget", async () => {
    const conversationId = await conversation();
    const sheet = placeWidget(conversationId, "com.clarkcant.reference.spreadsheet.main@1", "Ngân sách quý");
    const other = placeWidget(conversationId, TABLE.id, "Một bảng khác");

    const widget = `/conversations/${conversationId}/widgets/${other}/artifacts`;
    const created = await call("POST", widget, { mimeType: "text/markdown", name: "Ghi chú họp.md" });
    expect(created.status).toBe(201);
    const { artifactId } = (created.body as { artifactRef: { artifactId: string } }).artifactRef;
    await call("POST", `${widget}/${artifactId}/chunks`, { offset: 0, contentBase64: Buffer.from("# Họp\n").toString("base64") });
    expect((await library()).items.map((item) => item.title)).toEqual(["Ngân sách quý"]);

    expect((await call("POST", `${widget}/${artifactId}/finalize`)).status).toBe(200);
    const read = await library();

    expect(read.items.map((item) => [item.title, item.kindId, item.target.source]).sort()).toEqual([
      ["Ghi chú họp.md", "document", "artifact"],
      ["Ngân sách quý", "spreadsheet", "widget"],
    ]);
    expect(read.items.find((item) => item.target.source === "widget")?.target).toEqual({ source: "widget", conversationId, instanceId: sheet });
  });

  it("does not list a file a listed widget's saved state holds beside that widget", async () => {
    const conversationId = await conversation();
    const document = placeWidget(conversationId, "com.clarkcant.reference.text-editor.document@1", "Kế hoạch");
    const widget = `/conversations/${conversationId}/widgets/${document}/artifacts`;
    const created = await call("POST", widget, { mimeType: "text/markdown", name: "Kế hoạch.md" });
    const { artifactId } = (created.body as { artifactRef: { artifactId: string } }).artifactRef;
    await call("POST", `${widget}/${artifactId}/chunks`, { offset: 0, contentBase64: Buffer.from("# Kế hoạch\n").toString("base64") });
    await call("POST", `${widget}/${artifactId}/finalize`);
    expect((await library()).items.map((item) => item.target.source).sort()).toEqual(["artifact", "widget"]);

    services.runtime.db
      .prepare("INSERT INTO widget_state (instance_id, state_version, state_revision, document, updated_at) VALUES (?, 0, 1, ?, ?)")
      .run(document, JSON.stringify({ revisions: [{ n: 1, ref: { v: 1, artifactId } }] }), new Date().toISOString());

    expect((await library()).items.map((item) => [item.title, item.target.source])).toEqual([["Kế hoạch", "widget"]]);
  });

  it("lists a composed surface with a chart or figures as a dashboard, and no other composed surface", async () => {
    const conversationId = await conversation();
    const compose = (messageId: string, title: string, widget: string): string => {
      const data = readStatedData({ rows: { rows: [{ month: "Nov", total: 3 }, { month: "Dec", total: 5 }] } });
      if (!data.ok) throw new Error(data.problem);
      const made = composeLayout(services.compose, {
        conversationId,
        messageId,
        principalId: services.runtime.identity.ownerPrincipalId,
        layout: { kind: "stack", children: [{ kind: "widget", widget, label: title, props: widget === "canvas.bar@1" ? { datasetRef: "rows", series: ["total"] } : { datasetRef: "rows" } }] },
        title,
        statedDatasets: data.datasets,
      } as never);
      if (!made.ok) throw new Error(JSON.stringify(made));
      expect(pinInstance(services.conductor, { conversationId, instanceId: made.instanceId, displayMode: "compact", maxPins: 8 }).ok).toBe(true);
      return made.instanceId;
    };
    const figures = compose("msg_library_figures", "Chi phí theo tháng", "canvas.bar@1");
    compose("msg_library_table", "Danh sách", "canvas.table@1");

    const read = await library();

    expect(read.items).toEqual([
      expect.objectContaining({
        kindId: "dashboard",
        title: "Chi phí theo tháng",
        target: { source: "widget", conversationId, instanceId: figures },
      }),
    ]);
  });

  it("lists a saved tool as a mini-app with its version", async () => {
    const conversationId = await conversation();
    const data = readStatedData(surveyMiniApp.data);
    if (!data.ok) throw new Error(data.problem);
    const made = composeLayout(services.compose, {
      conversationId,
      messageId: "msg_library_survey",
      principalId: services.runtime.identity.ownerPrincipalId,
      layout: surveyMiniApp.layout,
      title: surveyMiniApp.title,
      statedDatasets: data.datasets,
      state: surveyMiniApp.state,
    } as never);
    if (!made.ok) throw new Error(JSON.stringify(made));
    const saved = await call("POST", "/saved-tools", { instanceId: made.instanceId, name: "Khảo sát hiện trường" });
    expect(saved.status).toBe(201);
    const { toolId } = saved.body as { toolId: string };

    const read = await library();

    expect(read.items).toEqual([
      expect.objectContaining({ kindId: "mini-app", title: "Khảo sát hiện trường", version: 1, target: { source: "saved-tool", toolId } }),
    ]);
  });

  it("searches names without minding accents, and counts each kind among what was found", async () => {
    const conversationId = await conversation();
    await send(conversationId, [
      await upload(conversationId, "Kế hoạch beta.md", "text/markdown", "a"),
      await upload(conversationId, "Kế hoạch quý.csv", "text/csv", "a,b\n"),
      await upload(conversationId, "Biên bản.md", "text/markdown", "b"),
    ]);

    const found = await library("?q=ke%20hoach");
    expect(found.items).toHaveLength(2);
    expect(found.total).toBe(2);

    const filtered = await library("?q=ke%20hoach&kind=document");
    expect(filtered.items.map((item) => item.title)).toEqual(["Kế hoạch beta.md"]);
    // The filter narrows the cards, not the counts beside the other filters.
    expect(filtered.total).toBe(2);
    expect(Object.fromEntries(filtered.kinds.map((kind) => [kind.id, kind.count]))).toMatchObject({ document: 1, spreadsheet: 1 });
  });

  it("finds by name what is older than the newest of its source, and says when it left some out", async () => {
    const insert = services.runtime.db.prepare(
      `INSERT INTO artifacts
         (artifact_id, digest, size_bytes, mime_type, classification, origin_node_id, created_at, owner_principal_id, kind, state, display_name)
       VALUES (?, 'sha256:x', 1, 'text/csv', 'private', ?, ?, ?, 'finalized', 'sealed', ?)`,
    );
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    for (let index = 0; index <= ARTIFACT_LIBRARY_LIMITS.perSource; index += 1) {
      const at = new Date(Date.parse(AT) + index * 1000).toISOString();
      insert.run(`art_${String(index)}`, nodeId, at, ownerPrincipalId, index === 0 ? "Sổ cũ nhất.csv" : `bảng ${String(index)}.csv`);
    }

    const all = await library();
    expect(all.truncated).toBe(true);
    expect(all.total).toBe(ARTIFACT_LIBRARY_LIMITS.perSource);
    expect(all.items.map((item) => item.title)).not.toContain("Sổ cũ nhất.csv");

    const found = await library("?q=so%20cu");
    expect(found.items.map((item) => item.title)).toEqual(["Sổ cũ nhất.csv"]);
    expect(found).toMatchObject({ total: 1, truncated: false });
  });

  it("orders by name when asked, reading numbers as numbers, over everything rather than the newest", async () => {
    const insert = services.runtime.db.prepare(
      `INSERT INTO artifacts
         (artifact_id, digest, size_bytes, mime_type, classification, origin_node_id, created_at, owner_principal_id, kind, state, display_name)
       VALUES (?, 'sha256:x', 1, 'text/csv', 'private', ?, ?, ?, 'finalized', 'sealed', ?)`,
    );
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    for (let index = 0; index <= ARTIFACT_LIBRARY_LIMITS.perSource; index += 1) {
      const at = new Date(Date.parse(AT) + index * 1000).toISOString();
      insert.run(`art_${String(index)}`, nodeId, at, ownerPrincipalId, index === 0 ? "An.csv" : `bảng ${String(index)}.csv`);
    }

    const byName = await library("?sort=name");

    expect(byName.items.slice(0, 4).map((item) => item.title)).toEqual(["An.csv", "bảng 1.csv", "bảng 2.csv", "bảng 3.csv"]);
    expect(byName).toMatchObject({ total: ARTIFACT_LIBRARY_LIMITS.perSource + 1, truncated: true });
    expect((await library("?sort=recent")).items[0]?.title).toBe(`bảng ${String(ARTIFACT_LIBRARY_LIMITS.perSource)}.csv`);
  });

  it("finds words inside a text file, and says when a match is not in the name", async () => {
    const conversationId = await conversation();
    await send(conversationId, [
      await upload(conversationId, "Biên bản.md", "text/markdown", "# Họp\nChốt ngân sách máy chủ.\n"),
      await upload(conversationId, "ngân sách.csv", "text/csv", "a,b\n"),
      await upload(conversationId, "cấu hình.json", "application/json", JSON.stringify({ hidden_key: "giá trị" })),
    ]);

    const found = await library("?q=ngan%20sach");
    expect(Object.fromEntries(found.items.map((item) => [item.title, item.matched]))).toEqual({
      "Biên bản.md": "content",
      "ngân sách.csv": undefined,
    });
    expect(found).toMatchObject({ total: 2, contentPartial: false });
    // A JSON file is searched by what it holds, not by the names of its fields.
    expect((await library("?q=gia%20tri")).items.map((item) => item.title)).toEqual(["cấu hình.json"]);
    expect((await library("?q=hidden_key")).items).toEqual([]);
  });

  it("says when a file was too large to search all of", async () => {
    const conversationId = await conversation();
    await send(conversationId, [
      await upload(conversationId, "dài.txt", "text/plain", `${"a ".repeat(ARTIFACT_LIBRARY_LIMITS.searchFileBytes)}cuối tệp`),
    ]);

    expect(await library("?q=cuoi%20tep")).toMatchObject({ items: [], contentPartial: true });
  });

  it("finds a listed widget by what it shows and by its current file, not by its definition", async () => {
    const conversationId = await conversation();
    const document = placeWidget(conversationId, "com.clarkcant.reference.text-editor.document@1", "Kế hoạch");
    const widget = `/conversations/${conversationId}/widgets/${document}/artifacts`;
    const created = await call("POST", widget, { mimeType: "text/markdown", name: "v1.md" });
    const { artifactId } = (created.body as { artifactRef: { artifactId: string } }).artifactRef;
    await call("POST", `${widget}/${artifactId}/chunks`, { offset: 0, contentBase64: Buffer.from("Ra mắt tháng Ba\n").toString("base64") });
    await call("POST", `${widget}/${artifactId}/finalize`);
    services.runtime.db
      .prepare("INSERT INTO widget_state (instance_id, state_version, state_revision, document, updated_at) VALUES (?, 0, 1, ?, ?)")
      .run(document, JSON.stringify({ comments: ["hỏi lại anh Nam"], revisions: [{ ref: { artifactId } }] }), AT);

    for (const q of ["ra%20mat", "anh%20nam", "dataset_none"]) {
      expect((await library(`?q=${q}`)).items.map((item) => [item.title, item.matched])).toEqual([["Kế hoạch", "content"]]);
    }
    expect((await library("?q=reference.text-editor")).items).toEqual([]);
  });

  it("refuses a query it does not understand", async () => {
    expect((await call("GET", "/library?sort=size")).status).toBe(400);
    expect((await call("GET", `/library?q=${"a".repeat(121)}`)).status).toBe(400);
  });
});

describe("a kind an installed package declares", () => {
  const PACKAGE_ID = "com.example.ledger";
  const VERSION = "1.0.0";
  const DIGEST = "sha256:ledger-digest";

  function install(): void {
    const root = join(dir, "package");
    mkdirSync(join(root, "kinds"), { recursive: true });
    writeFileSync(
      join(root, "clarkcant.json"),
      JSON.stringify({
        schemaVersion: 2,
        id: PACKAGE_ID,
        version: VERSION,
        displayName: "Example ledger",
        description: "A kind a package declares.",
        hostApi: { min: 1, max: 1 },
        facets: [{ kind: "artifact-kinds", id: "ledger", entry: "kinds/ledger.json", isolation: "declarative" }],
        requestedCapabilities: [],
        permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
        platforms: ["web"],
      }),
    );
    writeFileSync(
      join(root, "kinds", "ledger.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "ledger",
        names: { en: "Ledger", vi: "Sổ cái" },
        icon: "sheet",
        recognise: [{ type: "file", mimeTypes: ["application/json"] }],
      }),
    );
    const index = join(dir, "directory.json");
    writeFileSync(
      index,
      JSON.stringify([
        {
          packageId: PACKAGE_ID,
          version: VERSION,
          displayName: "Example ledger",
          description: "A kind a package declares.",
          source: { kind: "local", path: root },
          publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
          preview: {},
          facets: ["artifact-kinds"],
          isolations: [{ facetKind: "artifact-kinds", isolation: "declarative" }],
          platforms: ["linux-x64"],
          hostApi: { min: 1, max: 1 },
          permissionsSummary: [],
          riskTier: "declarative",
          sizeBytes: 1024,
          digest: DIGEST,
        },
      ]),
    );
    process.env["CC_DIRECTORY_INDEX"] = index;
    services.runtime.db
      .prepare(
        `INSERT INTO package_generations
           (generation_id, package_id, version, digest, node_id, code_generation, activated_at, superseded_at, document)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        "gen_ledger",
        PACKAGE_ID,
        VERSION,
        DIGEST,
        services.runtime.identity.nodeId,
        "code-1",
        AT,
        JSON.stringify({
          generationId: "gen_ledger",
          packageId: PACKAGE_ID,
          version: VERSION,
          digest: DIGEST,
          nodeId: services.runtime.identity.nodeId,
          codeGeneration: "code-1",
          activatedAt: AT,
          uiOnlyFacets: [],
          grantedCapabilities: [],
        }),
      );
  }

  it("takes the files of its own type ahead of the catch-all", async () => {
    const conversationId = await conversation();
    await send(conversationId, [await upload(conversationId, "so.json", "application/json", "{}")]);
    expect((await library()).items.map((item) => item.kindId)).toEqual(["file"]);

    install();
    const read = await library();

    expect(read.problems).toEqual([]);
    expect(read.items.map((item) => item.kindId)).toEqual(["ledger"]);
    expect(read.kinds.find((kind) => kind.id === "ledger")).toMatchObject({ names: { vi: "Sổ cái" }, count: 1 });
  });

  it("leaves a file another widget made where it was listed", async () => {
    const conversationId = await conversation();
    const other = placeWidget(conversationId, TABLE.id, "Một bảng khác");
    const widget = `/conversations/${conversationId}/widgets/${other}/artifacts`;
    const created = await call("POST", widget, { mimeType: "application/json", name: "xuất.json" });
    expect(created.status).toBe(201);
    const { artifactId } = (created.body as { artifactRef: { artifactId: string } }).artifactRef;
    await call("POST", `${widget}/${artifactId}/chunks`, { offset: 0, contentBase64: Buffer.from("{}").toString("base64") });
    expect((await call("POST", `${widget}/${artifactId}/finalize`)).status).toBe(200);

    install();

    expect((await library()).items.map((item) => [item.title, item.kindId])).toEqual([["xuất.json", "file"]]);
  });
});
