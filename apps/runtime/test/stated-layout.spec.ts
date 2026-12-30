import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CompiledSection, type ConversationId, type GraphValues, type Instant, type Principal, deriveTables, graphFeedState, startCompositionDocument, tableView } from "@clarkcant/contracts";
import { FakePiAdapter, type WorkerBrief } from "@clarkcant/pi-adapter";
import { findBundleForMessage, findCompositionByMessage, getDatasetForPrincipal, insertAttachment, listDatasetsForPrincipal } from "@clarkcant/storage";
import { CatalogRegistry } from "@clarkcant/widget-host";

import { writeBlob } from "../src/blobs.ts";
import { composeLayout } from "../src/compose-layout.ts";
import { handleRequest } from "../src/gateway.ts";
import { resolveLiveSections } from "../src/mini-app-data.ts";
import { createModelTurn, SHOW_VIEW_TOOL } from "../src/model-turn.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { MAX_STATED_COLUMNS, keepStatedDataset } from "../src/stated-data.ts";
import { buildViewCatalog } from "../src/view-catalog.ts";
import { buildWidgetSemantic } from "../src/widget-semantic.ts";

const AT = "2026-12-17T13:00:00.000Z" as Instant;
const CONVERSATION = "conv_photos" as ConversationId;
const MESSAGE = "msg_photos";
const rows = [{ name: "Library", bytes: 426866 }, { name: "Station", bytes: 91546 }];
const data = { locatedPhotos: { rows, columns: ["name", "bytes"] } };
const table = { kind: "widget", widget: "canvas.table@1", props: { datasetRef: "locatedPhotos" } };
const bar = { kind: "widget", widget: "canvas.bar@1", props: { datasetRef: "locatedPhotos", series: ["bytes"] } };
const layout = { kind: "stack", children: [table, bar] };
const view = "canvas.overview@1";

class ToolAdapter extends FakePiAdapter {
  brief?: WorkerBrief;

  override async createWorkerSession(brief: WorkerBrief): ReturnType<FakePiAdapter["createWorkerSession"]> {
    this.brief = brief;
    return super.createWorkerSession(brief);
  }
}

let dir: string;
let services: NodeServices;
let principal: Principal;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-stated-layout-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  const { db, identity } = services.runtime;
  principal = { principalId: identity.ownerPrincipalId as Principal["principalId"], nodeId: identity.nodeId as Principal["nodeId"], kind: "user" };
  db.prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
    .run(CONVERSATION, identity.nodeId, AT, AT);
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

async function showView(registry = services.compose.registry) {
  const adapter = new ToolAdapter({ script: ["ok"] });
  const turn = await createModelTurn({
    env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" },
    cwd: dir,
    adapter,
    views: () => buildViewCatalog(services.conductor, { ...services.compose, registry }),
    keepStatedDataset: (input) => keepStatedDataset(services.compose, input),
  });
  await turn!.answer({ conversationId: CONVERSATION, principal, text: "So sánh kích thước ảnh", messageId: MESSAGE });
  const tool = adapter.brief?.customTools?.find((candidate) => candidate.name === SHOW_VIEW_TOOL);
  if (tool === undefined) throw new Error("show_view is absent");
  return tool;
}

function savedIds() {
  return listDatasetsForPrincipal(services.runtime.db, principal.principalId)
    .filter((entry) => entry.freshness === "cached")
    .map((entry) => entry.datasetId);
}

function stored() {
  const spec = findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId);
  if (spec === undefined) throw new Error("expected a composed surface");
  return spec;
}

function viewInstructions(tool: Awaited<ReturnType<typeof showView>>): string {
  const { properties } = tool.parameters as { properties: { view: { description: string } } };
  return properties.view.description;
}

describe("interactive calculations in the show_view brief", () => {
  it("advertises linked controls to Pi and compiles the example the model sees", async () => {
    const tool = await showView();
    expect(tool.promptSnippet).toContain("interactive");
    expect(tool.description).toContain(view);
    const guidance = tool.promptGuidelines?.join(" ");
    for (const term of [view, "props.layout", "props.state", "adjust", "undo", "scale", "compare", "Never use status or progress cards"]) {
      expect(guidance).toContain(term);
    }
    const example = viewInstructions(tool).match(/Example props: (\{.+\})/u)?.[1];
    if (!example) throw new Error("missing linked calculation example");
    const result = await tool.execute({ view, props: JSON.parse(example) as unknown });
    expect(result.text).toContain("Shown:");
    const { graph } = stored();
    expect(graph?.on[0]?.steps[0]?.op).toBe("adjust");
    expect(graph?.feed.map((feed) => feed.op)).toEqual(["scale", "compare"]);
  });

  it.each([view, "canvas.input@1", "canvas.details@1"])("omits reversible calculations without %s", async (missing) => {
    const registry = new CatalogRegistry();
    for (const entry of services.compose.registry.entries()) {
      if (entry.definition.id !== missing) registry.register(entry);
    }
    const tool = await showView(registry);
    expect(tool.promptSnippet).not.toContain("interactive");
    expect(tool.description).not.toContain(view);
    expect(tool.promptGuidelines?.join(" ")).not.toContain("adjust");
    expect(viewInstructions(tool)).not.toContain('"op":"adjust"');
    expect(tool.promptGuidelines?.join(" ")).toContain("canvas.table@1");
  });
});

describe("show_view with rows in a layout", () => {
  it("keeps calculated values out of the stated inputs and links the editable table and chart to the same rows", async () => {
    const tool = await showView();
    expect(viewInstructions(tool)).toContain("Omit calculated fields");
    const result = await tool.execute({
      view,
      data: { jobs: { rows: [{ name: "Cut", hours: 6, rate: 20 }] } },
      props: {
        tables: [{
          key: "jobs", label: "Jobs", columns: [
            { key: "name", type: "text" },
            { key: "hours", type: "number" },
            { key: "rate", type: "number" },
            { key: "cost", type: "number", calculate: { op: "multiply", args: [{ field: "hours" }, { field: "rate" }] } },
          ],
        }],
        layout: { kind: "stack", children: [
          { kind: "widget", widget: "canvas.table@1", rows: "jobs" },
          { kind: "widget", widget: "canvas.bar@1", rows: { table: "jobs", label: "name", value: "cost" } },
        ] },
      },
    });
    expect(result.text).toContain("Shown:");
    const spec = stored();
    expect(spec.sections.map((section) => section.rowsFrom))
      .toMatchObject([{ tables: ["jobs"] }, { tables: ["jobs"], label: "name", value: "cost" }]);
    const rows = findBundleForMessage(services.runtime.db, MESSAGE, principal.principalId)?.tableRows;
    if (!spec.data || !rows) throw new Error("missing editable table");
    const opened = startCompositionDocument(spec.data, rows);
    if (!opened.ok) throw new Error(opened.problems.join(", "));
    expect(deriveTables(spec.data, opened.document.tables)[0]?.rows[0]?.cells).toMatchObject({ name: "Cut", cost: 120 });
  });

  it("keeps a single owned dataset for both leaves and captures their stated rows", async () => {
    const tool = await showView();
    const result = await tool.execute({ view, data, props: { layout } });
    expect(result.text).toContain("saved data");
    const { db } = services.runtime;
    const owner = principal.principalId;
    const spec = stored();
    const ref = spec.sections[0]?.dataRefs[0];
    if (ref === undefined) throw new Error("no captured dataset");
    expect(ref).toMatch(/^stated_/u);
    expect(spec.sections.map((section) => section.props.datasetRef)).toEqual([ref, ref]);
    expect(spec.sections[0]?.props.columns).toEqual(["name", "bytes"]);
    expect(spec.sections[1]?.textAlternative).toContain("Dữ liệu đã lưu gồm 2 dòng");
    expect(buildWidgetSemantic(services.conductor, spec.instanceId)?.freshness).toBe("cached");
    expect(getDatasetForPrincipal(db, ref, owner)).toMatchObject({ freshness: "cached", document: data.locatedPhotos });
    expect(getDatasetForPrincipal(db, ref, "another_principal")).toBeUndefined();
    const history = findBundleForMessage(db, MESSAGE, owner);
    expect(history?.sections.map((section) => section.rows)).toEqual([rows, rows]);
    expect(history?.sourceRevisions).toEqual([{ ref, revision: expect.stringMatching(/^sha256:/u) }]);
    expect(findBundleForMessage(db, MESSAGE, "another_principal")).toBeUndefined();
    expect(savedIds()).toEqual([ref]);
  });

  it("keeps separate row sets in the same slot alongside the host's metrics and reuses them on replay", () => {
    const budget = [{ name: "Limit", bytes: 600000 }];
    const request = {
      conversationId: CONVERSATION, messageId: MESSAGE, principalId: principal.principalId, intent: "",
      layout: {
        kind: "stack",
        children: [
          { kind: "widget", widget: "canvas.metrics@1" },
          { ...bar, widget: "canvas.line@1" },
          { ...bar, widget: "canvas.donut@1", props: { datasetRef: "budget" } },
        ],
      },
      statedDatasets: [
        { ...data.locatedPhotos, name: "locatedPhotos" },
        { name: "budget", columns: ["name", "bytes"], rows: budget },
      ],
    };
    const outcome = composeLayout(services.compose, request);
    expect(outcome.ok).toBe(true);
    const ids = savedIds();
    expect(ids).toHaveLength(2);
    expect(composeLayout(services.compose, request)).toEqual(outcome);
    expect(savedIds()).toEqual(ids);
    const composition = stored();
    expect(composition.provenance.sourceRevisions.map(({ ref }) => ref).sort()).toEqual([...ids, "tasks"].sort());
    const live = resolveLiveSections(services.compose, { principalId: principal.principalId, composition, state: {} });
    expect(live.sections[0]?.props.datasetRef).toBe("inline:metrics:week");
    expect(live.sections.slice(1).map((section) => section.rows)).toEqual([rows, budget]);
    // The task figures move on their own, so reading this view again can show something else.
    expect(live.followsRecords).toBe(true);
  });

  it("applies a map selection to the saved rows after reloading the live composition", async () => {
    const tool = await showView();
    const map = {
      kind: "widget", widget: "canvas.map@1",
      props: { features: rows.map(({ name }, i) => ({ id: name, label: name, geometry: { type: "Point", coordinates: [105 + i, 21] } })) },
      on: [{ event: "map.select", steps: [{ op: "select-field", key: "place", field: "selectedId" }] }],
    };
    const filtered = { ...table, feed: [{ op: "filter-equals", key: "place", field: "name" }] };
    const props = {
      layout: { kind: "stack", children: [map, filtered, bar] },
      state: { place: { type: "string", initial: "" } },
    };
    expect((await tool.execute({ view, data, props })).text).toContain("saved data");
    const spec = stored();
    const { instanceId } = spec;
    const call = (method: string, route: string, body?: unknown) => handleRequest({ services, now: () => AT }, {
      method, path: `/conversations/${CONVERSATION}/widgets/${instanceId}/${route}`, query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    const live = (await call("GET", "live")).body as {
      revision: number; bindings: { actionBindingId: string; bindingDigest: string }[];
    };
    const binding = live.bindings[0]!;
    const result = await call("POST", "actions", {
      instanceId, actionBindingId: binding.actionBindingId, expectedBindingDigest: binding.bindingDigest, expectedRevision: live.revision,
      input: { event: "map.select", payload: { selectedId: "Station" } }, invocationId: "pick_station",
    });
    expect(result.status).toBe(200);
    const reloaded = (await call("GET", "live")).body as {
      sections: CompiledSection[]; availability: Record<string, string>; semanticState: { values: GraphValues };
    };
    expect(reloaded.availability).toEqual({ "map-1": "live", "table-1": "cached", "trend-1": "cached" });
    expect(reloaded.sections.slice(1).map((section) => section.rows)).toEqual([rows, rows]);
    const section = reloaded.sections[1]!;
    const filter = graphFeedState(spec.graph, reloaded.semanticState.values, { sectionId: section.sectionId, definitionId: section.definitionRef.id });
    expect(tableView(section.rows ?? [], filter).rows.map(({ row }) => row)).toEqual([rows[1]]);
    expect(findBundleForMessage(services.runtime.db, MESSAGE, principal.principalId)?.sections[1]?.rows).toEqual(rows);
  });

  it("never replaces missing, changed or foreign datasets with this period's task metrics", async () => {
    const tool = await showView();
    await tool.execute({ view, data, props: { layout } });
    const composition = stored();
    const resolve = (principalId: Principal["principalId"]) =>
      resolveLiveSections(services.compose, { principalId, composition, state: { period: "month" } });
    expect(resolve(principal.principalId).sections.map((section) => section.rows)).toEqual([rows, rows]);
    // Stated rows say the same however often they are read.
    expect(resolve(principal.principalId).followsRecords).toBe(false);
    const missing = (principalId: Principal["principalId"]) => {
      const { sections, availability } = resolve(principalId);
      expect(availability).toEqual({ "table-1": "missing", "trend-1": "missing" });
      expect(sections.every((section) => section.rows === undefined)).toBe(true);
    };
    missing("another_principal" as Principal["principalId"]);
    const { db } = services.runtime;
    const ref = composition.sections[0]!.dataRefs[0]!;
    db.prepare("UPDATE datasets SET document = ? WHERE dataset_id = ?").run(JSON.stringify({ rows: [{ name: "Other", bytes: 100 }] }), ref);
    missing(principal.principalId);
    db.prepare("DELETE FROM datasets WHERE dataset_id = ?").run(ref);
    missing(principal.principalId);
    expect(buildWidgetSemantic(services.conductor, composition.instanceId)?.freshness).toBe("unknown");
    expect(findBundleForMessage(db, MESSAGE, principal.principalId)?.sections[0]?.rows).toEqual(rows);
  });

  it("stops resolving a stated dataset when its owner is cleared, even though node-scoped datasets are ordinarily readable", async () => {
    const tool = await showView();
    await tool.execute({ view, data, props: { layout } });
    const composition = stored();
    const { db } = services.runtime;
    const ref = composition.sections[0]!.dataRefs[0]!;
    db.prepare("UPDATE datasets SET owner_principal_id = NULL WHERE dataset_id = ?").run(ref);
    expect(getDatasetForPrincipal(db, ref, principal.principalId)?.document).toEqual(data.locatedPhotos);
    const live = resolveLiveSections(services.compose, { principalId: principal.principalId, composition, state: {} });
    expect(live.availability).toEqual({ "table-1": "missing", "trend-1": "missing" });
    expect(live.sections.every((section) => section.rows === undefined)).toBe(true);
    expect(buildWidgetSemantic(services.conductor, composition.instanceId)?.freshness).toBe("unknown");
  });

  it("pins row key order because the first numeric field determines a donut's slices", async () => {
    const tool = await showView();
    const columns = ["name", "bytes", "count"];
    const original = [{ name: "Library", bytes: 426866, count: 1 }];
    const donut = { ...table, widget: "canvas.donut@1" };
    await tool.execute({ view, data: { locatedPhotos: { rows: original, columns } }, props: { layout: donut } });
    const composition = stored();
    const ref = composition.sections[0]!.dataRefs[0]!;
    const resolve = () => resolveLiveSections(services.compose, { principalId: principal.principalId, composition, state: {} });
    expect(resolve().sections[0]?.rows).toEqual(original);
    const reordered = [{ name: "Library", count: 1, bytes: 426866 }];
    services.runtime.db.prepare("UPDATE datasets SET document = ? WHERE dataset_id = ?").run(JSON.stringify({ columns, rows: reordered }), ref);
    expect(resolve().availability).toEqual({ "trend-1": "missing" });
    expect(resolve().sections[0]?.rows).toBeUndefined();
  });

  it.each([
    ["canvas.bar@1", { series: ["count", "bytes"] }, { count: 2 }, "bytes"],
    ["canvas.bar@1", {}, { bytes: null, count: 2 }, "bytes"],
    ["canvas.line@1", { series: ["bytes"] }, { bytes: "91546" }, "bytes"],
    ["canvas.line@1", { unit: "test runs" }, { bytes: 91546, runs: false }, "runs"],
    ["canvas.line@1", { unit: "lần" }, { bytes: 91546 }, "runs"],
    ["canvas.donut@1", {}, { bytes: "91546" }, "bytes"],
    ["canvas.donut@1", { series: ["bytes"] }, { bytes: null }, "bytes"],
  ] as const)("identifies the invalid row and field for %s with %j over %j", async (widget, props, invalid, field) => {
    const tool = await showView();
    const chart = { kind: "widget", widget, props: { datasetRef: "photos", ...props } };
    const photos = { rows: [{ bytes: 426866, count: 1, runs: 1 }, invalid] };
    const result = await tool.execute({ view, data: { photos }, props: { layout: chart } });
    expect(result.text).toContain(`rows[1].${field}`);
    expect(savedIds()).toEqual([]);
    expect(findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId)).toBeUndefined();
  });

  it("accepts a complete runs series even when the first numeric column has gaps", async () => {
    const tool = await showView();
    const line = { ...table, widget: "canvas.line@1", props: { ...table.props, unit: "lần" } };
    const locatedPhotos = { rows: [{ bytes: 426866, runs: 1 }, { bytes: null, runs: 0 }] };
    const result = await tool.execute({ view, data: { locatedPhotos }, props: { layout: line } });
    expect(result.text).toContain("saved data");
    expect(stored().sections[0]?.props.unit).toBe("lần");
  });

  it("refuses a non-finite value before saving a directly composed chart", () => {
    const outcome = composeLayout(services.compose, {
      conversationId: CONVERSATION, messageId: MESSAGE, principalId: principal.principalId, intent: "",
      layout: bar,
      statedDatasets: [{ name: "locatedPhotos", columns: ["bytes"], rows: [{ bytes: Number.POSITIVE_INFINITY }, { bytes: 1 }] }],
    });
    expect(outcome).toMatchObject({ ok: false, problems: [expect.stringContaining("rows[0].bytes")] });
    expect(savedIds()).toEqual([]);
  });

  it("checks the series a graph can select as well as the chart's own series", async () => {
    const tool = await showView();
    const chart = { ...bar, feed: [{ op: "filter-equals", field: "series", key: "metric" }] };
    const state = { metric: { type: "string", initial: "count" } };
    const locatedPhotos = { rows: [{ bytes: 426866, count: 1 }, { bytes: 91546, count: null }] };
    const result = await tool.execute({ view, data: { locatedPhotos }, props: { layout: chart, state } });
    expect(result.text).toContain("rows[1].count");
    expect(savedIds()).toEqual([]);
  });

  it.each([
    [{ props: { layout, datasets: data } }, "props.datasets"],
    [{ data, props: { layout, rows } }, "props.rows"],
    [{ data, props: { templateId: "overview" } }, "template"],
    [{ data, props: { layout, templateId: "overview" } }, "template"],
    [{ props: { layout } }, "props.datasetRef"],
    [{ data, props: { layout: { ...bar, props: { datasetRef: "inline:trend:week" } } } }, "props.datasetRef"],
    [{ data, props: { layout: { ...layout, children: [table, { ...bar, props: {} }] } } }, "props.datasetRef"],
    [{ data, props: { layout: { ...table, widget: "canvas.metrics@1" } } }, "cannot use stated data"],
    [{ data: { ...data, extra: { rows } }, props: { layout } }, "data.extra is unused"],
    [{ data: { locatedPhotos: { rows, columns: Array.from({ length: MAX_STATED_COLUMNS + 1 }, () => "bytes") } }, props: { layout } }, "columns has more than"],
    [{ data, props: { layout: { ...bar, props: { ...bar.props, series: ["name"] } } } }, "numeric field"],
    [{ data, props: { layout: { ...table, props: { ...table.props, columns: ["missing"] } } } }, "column"],
    [{ data, props: { layout: { ...table, feed: [{ op: "filter-equals", key: "place", field: "missing" }] } } }, "filter field"],
  ] as const)("refuses invalid layout sources %j", async (params, reason) => {
    const tool = await showView();
    const result = await tool.execute({ view, ...params });
    expect(result.text).toContain(reason);
    expect(findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId)).toBeUndefined();
    expect(savedIds()).toEqual([]);
  });

  it("reads a diagram's own layout word as its setting, not as a composed layout", async () => {
    const tool = await showView();
    const nodes = [{ id: "a", label: "Draft" }, { id: "b", label: "Publish" }];
    const props = { layout: "tree", nodes, edges: [{ from: "a", to: "b" }] };
    // A diagram draws no rows, so data beside it is refused for that, not because the word looks like a layout.
    const refused = await tool.execute({ view: "canvas.diagram@1", data, props });
    expect(refused.text).toContain("data.locatedPhotos is unused");
    expect(refused.text).not.toContain("composed layout");
    expect(savedIds()).toEqual([]);
    const result = await tool.execute({ view: "canvas.diagram@1", props });
    expect(result.text).toContain("Shown: canvas.diagram@1");
    expect(findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId)).toBeUndefined();
  });

  it("keeps nothing for a standalone view that reads no rows, even when its props name them", async () => {
    const tool = await showView();
    const drawing = buildViewCatalog(services.conductor, services.compose)
      .filter((entry) => entry.readsDatasetRef === true).map((entry) => entry.id).sort();
    expect(drawing).toEqual(["canvas.area@1", "canvas.bar@1", "canvas.calendar@1", "canvas.donut@1", "canvas.line@1", "canvas.metrics@1", "canvas.scatter@1", "canvas.table@1"]);
    for (const other of ["canvas.status@1", "canvas.list@1", "canvas.note@1"]) {
      const refused = await tool.execute({ view: other, data, props: { datasetRef: "locatedPhotos" } });
      expect(refused.text).toContain("This view draws no rows, so remove data");
    }
    expect(savedIds()).toEqual([]);
  });

  it("does not allow an existing dataset id to stand in for a name in this call", async () => {
    const tool = await showView();
    for (const principalId of [principal.principalId, "another_principal"]) {
      const datasetRef = keepStatedDataset(services.compose, { principalId, dataset: { ...data.locatedPhotos, name: "earlier" } });
      const result = await tool.execute({ view, props: { layout: { ...table, props: { datasetRef } } } });
      expect(result.text).toContain("this call's top-level data");
    }
    expect(findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId)).toBeUndefined();
  });

  it("rolls back the first dataset when another id collides and never replaces the original owner's rows", () => {
    const existing = keepStatedDataset(services.compose, {
      principalId: "another_principal", dataset: { ...data.locatedPhotos, name: "original" },
    });
    const ids = ["stated_first", existing];
    expect(() => composeLayout({
      ...services.compose,
      newId: (prefix) => prefix === "stated" ? ids.shift()! : services.compose.newId(prefix),
    }, {
      conversationId: CONVERSATION, messageId: MESSAGE, principalId: principal.principalId, intent: "",
      layout: { kind: "stack", children: [table, { ...table, props: { datasetRef: "another" } }] },
      statedDatasets: [
        { ...data.locatedPhotos, name: "locatedPhotos" },
        { name: "another", columns: ["name"], rows: [{ name: "Other" }] },
      ],
    })).toThrow("already in use");
    expect(savedIds()).toEqual([]);
    expect(getDatasetForPrincipal(services.runtime.db, existing, "another_principal")?.document).toEqual(data.locatedPhotos);
    expect(findCompositionByMessage(services.runtime.db, MESSAGE, principal.principalId)).toBeUndefined();
  });
});

describe("what a person sees in one part of a composed surface", () => {
  it("is kept for that part, so a reload reads the document page and the hidden series back", async () => {
    const bytes = new TextEncoder().encode("A line of the report.\n".repeat(300));
    const blob = writeBlob({ dataDir: dir, bytes, extension: "txt" });
    insertAttachment(services.runtime.db, {
      attachmentId: "att_report", principalId: principal.principalId, conversationId: CONVERSATION, filename: "report.txt",
      mime: "text/plain", kind: "text", sizeBytes: bytes.byteLength, sha256: blob.digest, blobPath: blob.blobPath, createdAt: AT,
    } as never);
    const tool = await showView();
    const months = { columns: ["month", "revenue", "cost"], rows: [{ month: "Jan", revenue: 10, cost: 4 }, { month: "Feb", revenue: 14, cost: 6 }] };
    const report = { kind: "widget", widget: "canvas.document@1", props: { attachmentId: "att_report" } };
    const area = { kind: "widget", widget: "canvas.area@1", props: { datasetRef: "sales", x: "month", y: ["revenue", "cost"] } };
    const shown = await tool.execute({ view, data: { sales: months }, props: { layout: { kind: "stack", children: [report, area] } } });
    expect(shown.text).toContain("saved data");
    const { instanceId } = stored();
    const call = (method: string, route: string, body?: unknown) => handleRequest({ services, now: () => AT }, {
      method, path: `/conversations/${CONVERSATION}/widgets/${instanceId}/${route}`, query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    type Live = {
      revision: number; state: Record<string, unknown>;
      spec: { actions: { actionBindingId: string; sectionId: string; operation?: string }[] };
      bindings: { actionBindingId: string; bindingDigest: string }[];
    };
    const read = async () => (await call("GET", "live")).body as Live;
    let pressed = 0;
    const press = async (operation: string, input: Record<string, unknown>) => {
      const live = await read();
      const action = live.spec.actions.find((candidate) => candidate.operation === operation);
      const binding = live.bindings.find((candidate) => candidate.actionBindingId === action?.actionBindingId);
      expect(binding, `no ${operation} binding`).toBeDefined();
      return call("POST", "actions", {
        instanceId, actionBindingId: binding!.actionBindingId, expectedBindingDigest: binding!.bindingDigest,
        expectedRevision: live.revision, input, invocationId: `part_view_${String(++pressed)}`,
      });
    };
    const sectionOf = async (operation: string) => (await read()).spec.actions.find((action) => action.operation === operation)?.sectionId ?? "";

    expect((await press("media.view", { page: 1 })).status).toBe(200);
    expect((await press("chart.view", { hiddenSeries: ["cost"] })).status).toBe(200);
    expect((await read()).state.parts).toEqual({
      [await sectionOf("media.view")]: { page: 1 },
      [await sectionOf("chart.view")]: { hiddenSeries: ["cost"] },
    });

    // Each is checked against the part it was made in.
    expect((await press("media.view", { page: 99 })).status).toBe(400);
    expect((await press("chart.view", { hiddenSeries: ["profit"] })).status).toBe(400);
  });
});
