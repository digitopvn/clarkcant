import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  Instant,
  SavedToolBinding,
  SavedToolDetail,
  SavedToolDraft,
  SavedToolFile,
  SavedToolImportAnswer,
  SavedToolOpened,
  SavedToolPreview,
  SavedToolSummary,
} from "@clarkcant/contracts";
import { allRows, createConversation, findCompositionByInstance, getDatasetForPrincipal, getWidgetInstance, insertAttachment, oneRow } from "@clarkcant/storage";
import { CatalogRegistry } from "@clarkcant/widget-host";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { writeBlob } from "../src/blobs.ts";
import { composeLayout } from "../src/compose-layout.ts";
import { type GatewayResponse, handleRequest } from "../src/gateway.ts";
import { decideControlApp } from "../src/node-tools.ts";
import { toolDigest } from "../src/saved-tools/service.ts";
import { SAVED_TOOL_BODY_LIMIT, bodyLimitForPath } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { readStatedData } from "../src/stated-data.ts";
import { FIRST_PROJECT_TRACES, SECOND_PROJECT_CSV, surveyMiniApp } from "../src/test-support/survey-mini-app.ts";

/**
 * A mini-app kept as a tool and opened again on other data, over the wire the panel uses. Two nodes stand for two
 * projects on two devices: the only thing that passes between them is the exported file.
 */

const AT = "2026-12-01T09:00:00.000Z";
const dirs: string[] = [];
const running = new Set<NodeServices>();

interface Node {
  services: NodeServices;
  call: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<{ status: number; body: T }>;
  dir: string;
}

function boot(dir = mkdtempSync(join(tmpdir(), "clarkcant-saved-tools-"))): Node {
  if (!dirs.includes(dir)) dirs.push(dir);
  const services = bootNodeServices({ dataDir: dir, label: "saved tools", respondWithModel: () => Promise.reject(new Error("no turn may start from a tool")) });
  running.add(services);
  const call: Node["call"] = async (method, path, body) => {
    const [pathname = "", search = ""] = path.split("?");
    const answer: GatewayResponse = await handleRequest({ services, now: () => AT as never }, {
      method, path: pathname, query: Object.fromEntries(new URLSearchParams(search)),
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    return { status: answer.status, body: answer.body as never };
  };
  return { services, call, dir };
}

function stop(node: Node): void {
  if (running.delete(node.services)) node.services.runtime.close();
}

function conversation(node: Node, conversationId: string): string {
  createConversation(node.services.runtime.db, { conversationId, homeNodeId: node.services.runtime.identity.nodeId, title: "Project", at: AT as Instant });
  return conversationId;
}

const owner = (node: Node): string => node.services.runtime.identity.ownerPrincipalId;

function compose(node: Node, app: { title: string; state?: unknown; data?: unknown; layout: unknown }, conversationId = "conv_first"): string {
  const data = readStatedData(app.data);
  if (!data.ok) throw new Error(data.problem);
  const made = composeLayout(node.services.compose, {
    conversationId, messageId: `msg_${String(Math.random()).slice(2)}`, principalId: owner(node),
    layout: app.layout, title: app.title, statedDatasets: data.datasets, ...(app.state === undefined ? {} : { state: app.state }),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made.instanceId;
}

/** Every text this node's database holds, by table. */
function stored(node: Node, table?: string): string {
  const { db } = node.services.runtime;
  const tables = table === undefined
    ? allRows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'").map(({ name }) => name)
    : [table];
  return tables.map((name) => JSON.stringify(allRows<Record<string, unknown>>(db, `SELECT * FROM "${name}"`))).join("\n");
}

/** How many rows every table but the tools' own has. */
function footprint(node: Node): Record<string, number> {
  const { db } = node.services.runtime;
  return Object.fromEntries(allRows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'")
    .filter(({ name }) => !name.startsWith("saved_tool"))
    .map(({ name }) => [name, oneRow<{ count: number }>(db, `SELECT count(*) AS count FROM "${name}"`)?.count ?? 0]));
}

const tracesIn = (text: string): string[] => FIRST_PROJECT_TRACES.filter((trace) => text.includes(trace));

async function saveSurvey(node: Node, extra: Record<string, unknown> = {}): Promise<SavedToolSummary> {
  const saved = await node.call<SavedToolSummary>("POST", "/saved-tools", { instanceId: compose(node, surveyMiniApp), name: "Khảo sát hiện trường", ...extra });
  expect(saved.status).toBe(201);
  return saved.body;
}

const source = { sourceId: "file", name: "porto.csv", text: SECOND_PROJECT_CSV };
const siteName: SavedToolBinding = { inputId: "data-1", sourceId: "file", fields: { label: { column: "Site name" } } };
const keepEuros: SavedToolBinding = { inputId: "data-2", sourceId: "file", fields: { place: { column: "Site code" }, cost: { column: "Amount (EUR)", convert: { how: "keep" } } } };

let first: Node;
beforeEach(() => {
  first = boot();
  conversation(first, "conv_first");
});
afterEach(async () => {
  for (const services of running) services.runtime.close();
  running.clear();
  for (const dir of dirs.splice(0)) await removeTestDirectory(dir);
});

describe("saving a mini-app as a tool", () => {
  it("keeps the layout, its wiring and typed inputs, and none of the rows it showed", async () => {
    const tool = await saveSurvey(first);
    const detail = (await first.call<SavedToolDetail>("GET", `/saved-tools/${tool.toolId}`)).body;
    const { recipe } = detail;
    if (recipe === undefined) throw new Error("the tool cannot be read");
    expect(tracesIn(stored(first, "saved_tools") + stored(first, "saved_tool_versions"))).toEqual([]);
    expect(recipe.sample).toBeUndefined();
    expect(recipe.composition.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.map@1", "canvas.choice@1", "canvas.table@1", "canvas.bar@1"]);
    expect(recipe.composition.sections.every((section) => section.dataRefs.every((ref) => ref === "input:data-2"))).toBe(true);
    const cost = recipe.inputs[1]?.fields.find((field) => field.key === "cost");
    expect(cost).toMatchObject({ label: "Chi phí", type: "number", unit: { kind: "currency", code: "VND" }, required: true });
    // The option every project shares stays. The ones that were this project's sites are read again from new data.
    expect(recipe.composition.sections[1]?.props.options).toEqual([{ value: "all", label: "Tất cả" }]);
    expect(recipe.options).toEqual([{ sectionId: "choice-1", inputId: "data-2", field: "place" }]);
    expect(recipe.textFallback).toContain("Chi phí (số, VND)");
    expect(detail.compatibility).toEqual({ status: "ready" });
  });

  it("asks about words that repeat the data, and saves only once each is changed or kept on purpose", async () => {
    const layout = { kind: "stack", children: [{ ...surveyMiniApp.layout.children[2], feed: undefined, props: { ...surveyMiniApp.layout.children[2].props, title: "Chi phí cho Vé tàu SE7" } }] };
    const instanceId = compose(first, { title: "Kho Bình Sơn", data: surveyMiniApp.data, layout: JSON.parse(JSON.stringify(layout)) });
    const refused = await first.call<{ code: string; words: { path: string; text: string; trace: string }[] }>("POST", "/saved-tools", { instanceId, name: "Chi phí" });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("SAVED_TOOL_WORDS_REPEAT_DATA");
    const repeated = refused.body.words.map((word) => word.path);
    expect(refused.body.words.every((word) => word.text.includes("Vé tàu SE7") && word.trace === "contains")).toBe(true);
    expect((await first.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toEqual([]);

    const changed = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Chi phí", words: repeated.map((path) => ({ path, text: "Chi phí khảo sát" })) });
    expect(changed.status).toBe(201);
    expect(stored(first, "saved_tool_versions")).not.toContain("SE7");
    const kept = await first.call("POST", "/saved-tools", { instanceId, name: "Chi phí", keepWords: repeated });
    expect(kept.status).toBe(201);
    // A name typed into the save box is a word like any other.
    expect((await first.call("POST", "/saved-tools", { instanceId, name: "Vé tàu SE7", keepWords: repeated })).status).toBe(409);
  });

  it("lets go of a heading and an amount of the first rows everywhere the tool kept them", async () => {
    const rows = [{ "Hạng mục": "Vé tàu", "Giá An Phú": 1450000, AnPhu2: 3 }, { "Hạng mục": "Khách sạn", "Giá An Phú": 990000, AnPhu2: 5 }];
    const instanceId = compose(first, {
      title: "Chi phí", data: { costs: { rows } }, state: { budget: { type: "number", initial: 1450000 } },
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", props: { title: "Bảng", datasetRef: "costs", columns: [{ key: "Hạng mục", label: "Hạng mục" }, { key: "Giá An Phú", label: "Đơn giá", type: "number" }] } },
        { kind: "widget", widget: "canvas.bar@1", props: { title: "Cột", datasetRef: "costs", series: ["Giá An Phú"] } },
        { kind: "widget", widget: "canvas.input@1", props: { label: "Ngân sách", kind: "number", value: 1450000 }, on: [{ event: "input.change", steps: [{ op: "select-field", key: "budget", field: "value" }] }] },
      ] },
    });
    const { body: draft } = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    expect(draft.leftOut).toEqual([{ what: "Ngân sách", reason: "value" }]);
    // The chart's legend and any file say the heading, so it is shown although the table calls it something else.
    const heading = draft.words.find((word) => word.text === "Giá An Phú");
    const plain = draft.words.find((word) => word.text === "AnPhu2");
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", {
      instanceId, name: "Chi phí", sampleInputs: ["data-1"], words: [{ path: heading?.path, text: "Giá" }, { path: plain?.path, text: "Số đêm" }],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const kept = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body.recipe;
    expect(kept?.inputs[0]?.fields.map(({ key, label }) => [key, label])).toEqual([["Hạng mục", "Hạng mục"], ["Giá", "Đơn giá"], ["so-dem", "Số đêm"]]);
    expect(kept?.sample?.inputs[0]?.rows[0]).toEqual({ "Hạng mục": "Vé tàu", Giá: 1450000, "so-dem": 3 });
    const file = await first.call("GET", `/saved-tools/${saved.body.toolId}/export?withoutSample=1`);
    expect(JSON.stringify(file.body)).not.toMatch(/An ?Phú|AnPhu|1450000|knownAs/u);
    const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${saved.body.toolId}/open`, {
      conversationId: "conv_first", requestId: "request-0009", sources: [{ sourceId: "file", name: "x.csv", text: "Hạng mục,Giá,Số đêm\nTaxi,1200,2" }], bindings: [{ inputId: "data-1", sourceId: "file" }],
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const view = findCompositionByInstance(first.services.runtime.db, opened.body.instanceId, owner(first) as never);
    expect(view?.sections[1]?.props.series).toEqual(["Giá"]);

    // Changed later, on the tool itself, it goes from the same places.
    const words = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body.words;
    const again = await first.call<SavedToolSummary>("POST", `/saved-tools/${saved.body.toolId}/versions`, { expectedVersion: 1, words: [{ path: words.find((word) => word.text === "Giá")?.path, text: "Chi phí một lần" }] });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const next = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body.recipe;
    expect([next?.composition.sections[1]?.props.series, Object.keys(next?.sample?.inputs[0]?.rows[0] ?? {})]).toEqual([["Chi phí một lần"], ["Hạng mục", "Chi phí một lần", "so-dem"]]);
  });

  it("lists a column whose name in code says a client that its label does not, and renames it everywhere", async () => {
    const rows = [{ item: "Vé tàu", client: "An Phú", gia_an_phu: 1450000, minhChau: 3, so_dem: 2, gia_hoang_mai: 9 }, { item: "Khách sạn", client: "Lan Chi", gia_an_phu: 990000, minhChau: 5, so_dem: 1, gia_hoang_mai: 8 }];
    const instanceId = compose(first, {
      title: "Chi phí", data: { costs: { rows } },
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", props: { title: "Bảng", datasetRef: "costs", columns: [
          { key: "item", label: "Hạng mục" }, { key: "gia_an_phu", label: "Đơn giá", type: "number" }, { key: "minhChau", label: "Số người", type: "number" },
          { key: "so_dem", label: "Số đêm", type: "number" }, { key: "gia_hoang_mai", label: "Giá Hoàng Mai", type: "number" },
        ] } },
        { kind: "widget", widget: "canvas.bar@1", props: { title: "Cột", datasetRef: "costs", series: ["gia_an_phu"] } },
      ] },
    });
    const { body: draft } = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const named = draft.words.filter((word) => word.path.endsWith("/key"));
    // "An Phú" is in the rows, so it has to be decided about. Nothing says who Minh Châu is, so that one is only shown.
    expect(named.map(({ text, trace }) => [text, trace])).toEqual([["gia_an_phu", "contains"], ["minhChau", undefined]]);
    const refused = await first.call<{ code: string; details: { words: { text: string }[] } }>("POST", "/saved-tools", { instanceId, name: "Chi phí" });
    expect(refused).toMatchObject({ status: 409, body: { code: "SAVED_TOOL_WORDS_REPEAT_DATA" } });
    const labels = draft.words.filter((word) => word.text === "Giá Hoàng Mai");
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", {
      instanceId, name: "Chi phí", sampleInputs: ["data-1"],
      words: [{ path: named[0]?.path, text: "Giá khách trả" }, { path: named[1]?.path, text: "Số người" }, ...labels.map(({ path }) => ({ path, text: "Giá khác" }))],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const kept = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body;
    const priced = kept.recipe?.inputs[0]?.fields.map(({ key, label: called }) => [key, called]) ?? [];
    expect(priced).toEqual(expect.arrayContaining([["gia-khach-tra", "Đơn giá"], ["so-nguoi", "Số người"], ["so_dem", "Số đêm"], ["gia-khac", "Giá khác"]]));
    expect(kept.recipe?.composition.sections[1]?.props.series).toEqual(["gia-khach-tra"]);
    const file = await first.call("GET", `/saved-tools/${saved.body.toolId}/export?withoutSample=1`);
    expect(JSON.stringify(file.body)).not.toMatch(/an_phu|minhChau|hoang_mai|Hoàng Mai/u);
  });

  it("stores a sample only for the data the person picked, and opens it under a title that says so", async () => {
    const instanceId = compose(first, surveyMiniApp);
    const draft = (await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId })).body;
    expect(draft.samples.map((sample) => [sample.inputId, sample.rowCount])).toEqual([["data-1", 2], ["data-2", 3]]);
    const tool = (await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Có ví dụ", sampleInputs: ["data-2"] })).body;
    expect(tool.hasSample).toBe(true);
    const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${tool.toolId}/open`, { conversationId: "conv_first", requestId: "request-sample", sources: [], sample: true });
    expect(opened.status).toBe(201);
    const { db } = first.services.runtime;
    const view = findCompositionByInstance(db, opened.body.instanceId, owner(first) as never);
    // The map had no sample, so it is not drawn empty: it is left out.
    expect(view?.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.choice@1", "canvas.table@1", "canvas.bar@1"]);
    expect(getWidgetInstance(db, opened.body.instanceId as never)?.props.title).toBe("Khảo sát hiện trường (dữ liệu mẫu)");

    const refused = await first.call<{ code: string; blockers: { kind: string }[] }>("GET", `/saved-tools/${tool.toolId}/export`);
    expect([refused.status, refused.body.code, refused.body.blockers.map((blocker) => blocker.kind)]).toEqual([409, "SAVED_TOOL_NOT_PORTABLE", ["sample"]]);
    const plain = await first.call<{ file: SavedToolFile }>("GET", `/saved-tools/${tool.toolId}/export?withoutSample=1`);
    expect(plain.status).toBe(200);
    expect(tracesIn(JSON.stringify(plain.body))).toEqual([]);
    expect((await first.call<SavedToolSummary>("POST", `/saved-tools/${tool.toolId}/versions`, { expectedVersion: 1, dropSample: true })).body.hasSample).toBe(false);
  });

  it("says of a card it filled whether the values are the person's or the kept example's", async () => {
    const instanceId = compose(first, { title: "Build", layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.status@1", props: { title: "Build", label: "Passing", detail: "All checks green", tone: "success" } },
      { kind: "widget", widget: "canvas.progress@1", props: { title: "Coverage", label: "Lines", value: 61, max: 100 } },
    ] } });
    const filledFrom = (view: string): unknown[] =>
      findCompositionByInstance(first.services.runtime.db, view, owner(first) as never)?.sections.map((section) => section.valuesFrom) ?? [];
    // What Clark drew carries neither.
    expect(filledFrom(instanceId)).toEqual([undefined, undefined]);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Build", sampleInputs: ["data-1", "data-2"] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const tool = saved.body;
    const open = async (requestId: string, body: Record<string, unknown>): Promise<unknown[]> => {
      const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${tool.toolId}/open`, { conversationId: "conv_first", requestId, ...body });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
      return filledFrom(opened.body.instanceId);
    };
    expect(await open("request-given", { sources: [{ sourceId: "file", name: "next.csv", text: "label,detail,value,max\nFailing,Two checks red,44,90" }] })).toEqual(["given", "given"]);
    expect(await open("request-example", { sources: [], sample: true })).toEqual(["sample", "sample"]);
  });

  it("keeps example rows of cards drawn without their optional lines, and of text longer than an example holds", async () => {
    const instanceId = compose(first, { title: "Build", layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.status@1", props: { title: "Build", label: "Passing", tone: "success" } },
      { kind: "widget", widget: "canvas.progress@1", props: { title: "Coverage", value: 61, max: 100 } },
      { kind: "widget", widget: "canvas.timeline@1", props: { title: "History", entries: [{ id: "a", at: "2026-11-03", title: "Merged", description: "long ".repeat(160).trim() }] } },
    ] } });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Build", sampleInputs: ["data-1", "data-2", "data-3"] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { recipe } = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body;
    expect(recipe?.sample?.inputs.map(({ rows }) => Object.keys(rows[0] ?? {}).sort())).toEqual([["label"], ["max", "value"], ["at", "description", "title"]]);
    expect(recipe?.sample?.inputs[2]?.rows[0]?.description).toHaveLength(500);
    const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${saved.body.toolId}/open`, { conversationId: "conv_first", requestId: "request-bare", sources: [], sample: true });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  });
});

describe("the same tool in a second project on another device", () => {
  async function moved(): Promise<{ second: Node; toolId: string; file: SavedToolFile }> {
    const tool = await saveSurvey(first);
    const exported = (await first.call<{ file: SavedToolFile; filename: string }>("GET", `/saved-tools/${tool.toolId}/export`)).body;
    expect(exported.filename).toBe("khao-sat-hien-truong.clark-tool.json");
    const second = boot();
    conversation(second, "conv_second");
    const text = JSON.stringify(exported.file);
    const check = (await second.call<SavedToolImportAnswer>("POST", "/saved-tools/import/check", { text })).body;
    expect(check).toMatchObject({ status: "ok", name: "Khảo sát hiện trường", needs: [], compatibility: { status: "ready" } });
    expect((await second.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toEqual([]);
    const imported = await second.call<SavedToolSummary>("POST", "/saved-tools/import", { text });
    expect(imported.status).toBe(201);
    return { second, toolId: imported.body.toolId, file: exported.file };
  }

  it("proposes the renamed columns, asks where two would do, stops at the other currency, and opens once answered", async () => {
    const { second, toolId } = await moved();
    const proposed = (await second.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source] })).body;
    expect(proposed.ready).toBe(false);
    const columnOf = (preview: SavedToolPreview, input: number, key: string) => preview.inputs[input]?.fields.find((field) => field.key === key);
    expect([columnOf(proposed, 1, "place")?.column, columnOf(proposed, 1, "cost")?.column, columnOf(proposed, 1, "day")?.column]).toEqual([null, "Amount (EUR)", "Date"]);
    expect(columnOf(proposed, 1, "cost")?.issues).toEqual([{ code: "unit-conflict", choice: true, detail: { expected: "VND", found: "EUR" } }]);
    expect(columnOf(proposed, 1, "cost")?.examples[0]).toEqual({ from: "1,240.50", to: "1.240,50 €" });
    // Two columns fit each of these names equally well, so neither is taken and the person is told which two.
    const several = (found: string) => ({ column: null, why: "several", issues: [{ code: "several", choice: true, detail: { found } }] });
    expect(columnOf(proposed, 0, "label")).toMatchObject(several("Expense item, Site name"));
    expect(columnOf(proposed, 1, "place")).toMatchObject(several("Site code, Site name"));

    const refused = await second.call<{ code: string }>("POST", `/saved-tools/${toolId}/open`, { conversationId: "conv_second", requestId: "request-0001", sources: [source] });
    expect([refused.status, refused.body.code]).toEqual([409, "SAVED_TOOL_NOT_READY"]);

    const settled = (await second.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source], bindings: [siteName, keepEuros] })).body;
    expect(settled).toMatchObject({ ready: true, problems: [] });
    const emptied = settled.inputs.map(({ inputId }) => ({ inputId, sourceId: null }));
    expect((await second.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source], bindings: emptied })).body)
      .toMatchObject({ ready: false, reasons: [{ kind: "nothing-left" }] });
    expect(columnOf(settled, 0, "label")).toMatchObject({ column: "Site name", why: "chosen" });
    const before = footprint(second);
    const body = { conversationId: "conv_second", requestId: "request-0001", sources: [source], bindings: [siteName, keepEuros] };
    const opened = await second.call<SavedToolOpened>("POST", `/saved-tools/${toolId}/open`, body);
    expect(opened.status).toBe(201);
    const { db } = second.services.runtime;
    const view = findCompositionByInstance(db, opened.body.instanceId, owner(second) as never);
    const [map, choice, table, bar] = view?.sections ?? [];
    expect(map?.props.features).toEqual([
      expect.objectContaining({ id: "porto", label: "Porto depot", geometry: { type: "Point", coordinates: [-8.611, 41.149] } }),
      expect.objectContaining({ id: "braga", label: "Braga plant" }),
    ]);
    expect(choice?.props.options).toEqual([{ value: "all", label: "Tất cả" }, { value: "porto", label: "porto" }, { value: "braga", label: "braga" }]);
    expect(view?.graph?.on.find((rule) => rule.sectionId === choice?.sectionId)?.steps[0]).toMatchObject({ op: "map-field", map: { all: "", porto: "porto", braga: "braga" } });
    // Nothing was multiplied and nothing kept the old sign: the euros are shown as euros.
    expect(JSON.stringify(table?.props.columns)).toContain('"unit":"EUR"');
    expect(bar?.props.unit).toBe("EUR");
    const rows = (getDatasetForPrincipal(db, table?.dataRefs[0] ?? "", owner(second), "owned")?.document as { rows: Record<string, unknown>[] }).rows;
    expect(rows[0]).toEqual({ item: "Hotel Aurora", place: "porto", cost: 1240.5, day: "2027-02-10" });

    // Pressing Open twice, or once more after a lost answer, opens one view.
    const again = await second.call<SavedToolOpened>("POST", `/saved-tools/${toolId}/open`, body);
    expect(again.body).toEqual(opened.body);
    const after = footprint(second);
    expect((after.messages ?? 0) - (before.messages ?? 0)).toBe(1);
    expect([after.grants, after.effects, after.tasks]).toEqual([before.grants, before.effects, before.tasks]);
  });

  it("carries no row, sample, path, id or permission of the first project", async () => {
    const { second, toolId, file } = await moved();
    await second.call("POST", `/saved-tools/${toolId}/open`, { conversationId: "conv_second", requestId: "request-0002", sources: [source], bindings: [siteName, keepEuros] });
    await second.call("POST", `/saved-tools/${toolId}/variant`, { name: "Porto", sources: [source], bindings: [siteName, keepEuros] });
    const foreign = [
      first.dir, first.services.runtime.identity.nodeId, owner(first), "conv_first",
      ...allRows<{ dataset_id: string }>(first.services.runtime.db, "SELECT dataset_id FROM datasets WHERE dataset_id LIKE 'stated%'").map((row) => row.dataset_id),
      ...allRows<{ instance_id: string }>(first.services.runtime.db, "SELECT instance_id FROM widget_instances").map((row) => row.instance_id),
    ];
    expect(foreign.length).toBeGreaterThan(5);
    for (const text of [JSON.stringify(file), stored(second)]) {
      expect(tracesIn(text)).toEqual([]);
      expect(foreign.filter((value) => text.includes(value))).toEqual([]);
    }
  });

  it("saves the corrected fit as a variant, without its data and without touching the first tool", async () => {
    const { second, toolId } = await moved();
    const original = (await second.call<SavedToolDetail>("GET", `/saved-tools/${toolId}`)).body;
    const preview = (await second.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source], bindings: [siteName, keepEuros] })).body;
    const title = preview.words.find((word) => word.path === "/title");
    const variant = await second.call<SavedToolSummary>("POST", `/saved-tools/${toolId}/variant`, {
      name: "Khảo sát châu Âu", sources: [source], bindings: [siteName, keepEuros], words: [{ path: title?.path, text: "Site survey" }],
    });
    expect(variant.status).toBe(201);
    expect(variant.body.variantOf).toEqual({ toolId, name: "Khảo sát hiện trường" });
    const saved = (await second.call<SavedToolDetail>("GET", `/saved-tools/${variant.body.toolId}`)).body.recipe;
    expect(saved?.title).toBe("Site survey");
    expect(saved?.inputs[1]?.fields.find((field) => field.key === "cost")).toMatchObject({ unit: { kind: "currency", code: "EUR" }, knownAs: ["Amount (EUR)", "cost"] });
    expect(JSON.stringify(saved)).not.toMatch(/Hotel Aurora|porto|1240\.5|₫/u);
    expect((await second.call<SavedToolDetail>("GET", `/saved-tools/${toolId}`)).body).toEqual(original);

    // The next file with those headings fits at once, with nothing left to correct.
    const next = (await second.call<SavedToolPreview>("POST", `/saved-tools/${variant.body.toolId}/preview`, { sources: [{ ...source, text: SECOND_PROJECT_CSV.replaceAll("Porto", "Faro") }] })).body;
    expect(next.inputs.map((input) => input.fields[0]?.column)).toEqual(["Site name", "Expense item"]);
    expect(next.ready).toBe(true);
  });

  it("stops at money under a tool whose own unit is a word it does not know", async () => {
    const instanceId = compose(first, {
      title: "Chi phí", data: { spend: { rows: [{ week: "T1", cost: 12.5 }, { week: "T2", cost: 9 }] } },
      layout: { kind: "widget", widget: "canvas.bar@1", props: { datasetRef: "spend", title: "Chi phí theo tuần", series: ["cost"], unit: "triệu đồng" } },
    });
    const { body } = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Chi phí" });
    const ask = async (heading: string, extra: Partial<SavedToolBinding["fields"] & object> = {}) => (await first.call<SavedToolPreview>("POST", `/saved-tools/${body.toolId}/preview`, {
      sources: [{ sourceId: "file", name: "x.csv", text: `week,${heading}\nW1,1200\nW2,900` }], bindings: [{ inputId: "data-1", sourceId: "file", fields: extra }],
    })).body;
    const issues = (preview: SavedToolPreview) => preview.inputs[0]?.fields.flatMap((field) => field.issues.map((issue) => [field.key, issue.code, issue.detail.expected, issue.detail.found]));
    expect(issues(await ask("cost (USD)"))).toEqual([["cost", "unit-conflict", "triệu đồng", "USD"]]);
    expect(issues(await ask("cost"))).toEqual([["cost", "unit-unknown", "triệu đồng", undefined]]);
    const said = await ask("cost", { cost: { column: "cost", unit: { kind: "measure", symbol: "triệu đồng" } } });
    expect([issues(said), said.ready]).toEqual([[], true]);
  });

  it("converts only with a rate the person gave", async () => {
    const { second, toolId } = await moved();
    const rate: SavedToolBinding = { inputId: "data-2", sourceId: "file", fields: { place: { column: "Site code" }, cost: { column: "Amount (EUR)", convert: { how: "rate", rate: 30_000 } } } };
    const opened = await second.call<SavedToolOpened>("POST", `/saved-tools/${toolId}/open`, { conversationId: "conv_second", requestId: "request-0003", sources: [source], bindings: [siteName, rate] });
    expect(opened.status).toBe(201);
    const { db } = second.services.runtime;
    const view = findCompositionByInstance(db, opened.body.instanceId, owner(second) as never);
    const rows = (getDatasetForPrincipal(db, view?.sections[2]?.dataRefs[0] ?? "", owner(second), "owned")?.document as { rows: Record<string, unknown>[] }).rows;
    expect(rows.map((row) => row.cost)).toEqual([37_215_000, 2_586_000, 9_300_000]);
    expect(view?.sections[3]?.props.unit).toBe("₫");
  });

  it("refuses a column of words where the tool needs amounts, and leaves parts out only when told to", async () => {
    const { second, toolId } = await moved();
    const words: SavedToolBinding = { inputId: "data-2", sourceId: "file", fields: { place: { column: "Site code" }, cost: { column: "Expense item" } } };
    const wrong = (await second.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source], bindings: [siteName, words] })).body;
    expect(wrong.inputs[1]?.fields.find((field) => field.key === "cost")?.issues).toEqual([
      { code: "type", choice: false, detail: { count: 3, total: 3, expected: "number", example: "Hotel Aurora" } },
    ]);
    const opened = await second.call<SavedToolOpened>("POST", `/saved-tools/${toolId}/open`, {
      conversationId: "conv_second", requestId: "request-0004", sources: [source], bindings: [siteName, { inputId: "data-2", sourceId: null }],
    });
    const view = findCompositionByInstance(second.services.runtime.db, opened.body.instanceId, owner(second) as never);
    expect(view?.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.map@1"]);
  });
});

describe("what a tool may read of a node", () => {
  const withTasks = {
    title: "Tình hình",
    data: surveyMiniApp.data,
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.metrics@1", props: {} },
      { kind: "widget", widget: "canvas.table@1", props: { title: "Chi phí", datasetRef: "expenses", columns: ["item", "cost"] } },
    ] },
  };

  it("says what it could use, starts with none, and reads it only for the opening it was allowed in", async () => {
    const tool = (await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId: compose(first, withTasks), name: "Tình hình" })).body;
    const text = "item,cost\nTaxi,12\n";
    const request = { sources: [{ sourceId: "file", name: "taxi.csv", text }] };
    const preview = (await first.call<SavedToolPreview>("POST", `/saved-tools/${tool.toolId}/preview`, request)).body;
    expect(preview.needs).toEqual([expect.objectContaining({ needId: "tasks", allowed: false })]);
    const open = async (requestId: string, allow?: string[]): Promise<string[]> => {
      const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${tool.toolId}/open`, { ...request, conversationId: "conv_first", requestId, ...(allow === undefined ? {} : { allow }) });
      expect(opened.status).toBe(201);
      return findCompositionByInstance(first.services.runtime.db, opened.body.instanceId, owner(first) as never)?.sections.map((section) => section.definitionRef.id) ?? [];
    };
    expect(await open("request-none")).toEqual(["canvas.table@1"]);
    expect(await open("request-tasks", ["tasks"])).toEqual(["canvas.metrics@1", "canvas.table@1"]);
    // Allowing it once is not remembered.
    expect(await open("request-later")).toEqual(["canvas.table@1"]);
  });
});

describe("asking for a saved tool by command", () => {
  const ask = async (node: Node, request: Record<string, unknown>) =>
    (await node.call<{ decision: { kind: string; say?: string; readBack?: string; intent?: Record<string, unknown> } }>("POST", "/app-intents", { source: "chat", ...request })).body.decision;
  const audited = (node: Node) => allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM events WHERE kind = 'app.intent' ORDER BY source_sequence")
    .map(({ document }) => JSON.parse(document) as { kind: string; savedToolId?: string; savedToolChoiceIds?: string[]; source: string });

  it("opens the list, the form or one tool for a command, a sentence, a press and Clark alike, and saves nothing by itself", async () => {
    const tool = await saveSurvey(first);
    const named = { kind: "tools.open", savedToolId: tool.toolId, savedToolName: tool.name };
    expect((await ask(first, { text: "/tools" })).intent).toEqual({ kind: "tools.open" });
    expect((await ask(first, { text: "/tools save" })).intent).toEqual({ kind: "tools.save" });
    for (const request of [
      { text: "/tools khao sat hien truong" },
      { text: "mở công cụ đã lưu Khảo sát hiện trường", source: "voice" },
      { kind: "tools.open", savedToolId: tool.toolId, source: "click" },
    ]) {
      expect(await ask(first, request), JSON.stringify(request)).toMatchObject({ kind: "intent", intent: named, readBack: "Tôi mở công cụ đã lưu “Khảo sát hiện trường” nhé." });
    }
    // Sent as a message, the command is answered by the host: no reply is written by a model, which this node refuses to run.
    const typed = await first.call<{ appIntent?: { intent: unknown } }>("POST", "/conversations/conv_first/messages", { text: "/tools" });
    expect(typed.body.appIntent?.intent).toEqual({ kind: "tools.open" });

    const sent: unknown[] = [];
    const { runtime } = first.services;
    const clark = (params: Record<string, unknown>) => decideControlApp({
      db: runtime.db, nodeId: runtime.identity.nodeId, now: () => AT as never, newId: (prefix: string) => `${prefix}_${String(sent.length)}_${String(Math.random()).slice(2)}`,
      principalId: owner(first), conversationId: "conv_first" as never, onEvent: () => (event) => void sent.push(event), channel: () => "chat",
    }, params);
    expect(clark({ kind: "tools.open", savedTool: "khảo sát" }).status).toBe("delivered");
    expect(sent[0]).toMatchObject({ type: "host-control", decision: { intent: named } });
    expect(clark({ kind: "tools.save" }).status).toBe("delivered");
    expect(clark({ kind: "tools.open", savedTool: "invoices" })).toMatchObject({ status: "refused", say: expect.stringContaining("invoices") as unknown as string });

    expect(audited(first).map(({ kind, savedToolId, source: from }) => [kind, savedToolId, from])).toEqual([
      ["tools.open", undefined, "chat"], ["tools.save", undefined, "chat"], ["tools.open", tool.toolId, "chat"], ["tools.open", tool.toolId, "voice"],
      ["tools.open", tool.toolId, "click"], ["tools.open", undefined, "chat"], ["tools.open", tool.toolId, "agent"], ["tools.save", undefined, "agent"],
    ]);
    expect((await first.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toHaveLength(1);
  });

  it("asks which one when two tools fit the same words, however they were said, and opens neither", async () => {
    const tool = await saveSurvey(first);
    const other = (await first.call<SavedToolSummary>("POST", `/saved-tools/${tool.toolId}/clone`, { name: "Khảo sát kho" })).body;
    const asked = { kind: "tools.open", savedToolChoice: { asked: "khảo sát", tools: expect.arrayContaining([{ savedToolId: tool.toolId, name: tool.name }, { savedToolId: other.toolId, name: other.name }]) as unknown } };
    for (const request of [{ text: "/tools khảo sát" }, { text: "mở công cụ khảo sát" }, { text: "mở công cụ đã lưu khảo sát", source: "voice" }]) {
      const decision = await ask(first, request);
      expect(decision, JSON.stringify(request)).toMatchObject({ kind: "intent", intent: asked });
      expect(decision.intent).not.toHaveProperty("savedToolId");
      expect(decision.readBack).toMatch(/^Có 2 công cụ đã lưu hợp với “khảo sát”: .+ Bạn muốn mở cái nào\?$/u);
    }
    expect(audited(first).map((event) => [event.savedToolId, event.savedToolChoiceIds?.length])).toEqual([[undefined, 2], [undefined, 2], [undefined, 2]]);
    // A plain request that no saved tool fits is Clark's to answer.
    expect((await ask(first, { text: "mở công cụ gộp tệp PDF" })).kind).toBe("none");
  });

  it("takes the press under a mini-app as the same request to save, about that mini-app", async () => {
    const instanceId = compose(first, surveyMiniApp);
    const pressed = await ask(first, { kind: "tools.save", savedToolSource: instanceId, source: "click" });
    expect(pressed).toMatchObject({ kind: "intent", intent: { kind: "tools.save", savedToolSource: instanceId } });
    expect(audited(first)).toEqual([expect.objectContaining({ kind: "tools.save", savedToolSource: instanceId, source: "click" })]);
    expect((await first.call("POST", "/app-intents", { kind: "tools.open", savedToolSource: "inst_1", source: "click" })).status).toBe(400);
    expect((await first.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toEqual([]);
  });

  it("means the mini-app that is open by “this”, however it is said, and says when that one is gone", async () => {
    const opened = compose(first, surveyMiniApp);
    compose(first, surveyMiniApp);
    const meant = { kind: "intent", intent: { kind: "tools.save", savedToolSource: opened }, readBack: "Tôi mở phần lưu widget này thành công cụ nhé. Chưa có gì được lưu cho đến khi bạn bấm Lưu." };
    for (const request of [{ text: "lưu cái này thành công cụ" }, { text: "save this as a tool", source: "voice" }, { text: "/tools save" }, { kind: "tools.save", source: "click" }]) {
      expect(await ask(first, { ...request, openMiniApp: opened }), JSON.stringify(request)).toMatchObject(meant);
    }
    for (const [route, text] of [["messages", "/tools save"], ["messages", "lưu cái này thành công cụ"]] as const) {
      const sent = await first.call<{ appIntent?: unknown }>("POST", `/conversations/conv_first/${route}`, { text, openMiniApp: opened });
      expect(sent.body.appIntent, text).toMatchObject(meant);
    }
    // Nothing open: the page takes the newest, and the words say so.
    expect(await ask(first, { text: "/tools save" })).toMatchObject({ intent: { kind: "tools.save" }, readBack: expect.stringContaining("mới nhất") as string });
    // What is open says nothing about any other request.
    expect((await ask(first, { text: "/tools", openMiniApp: opened })).intent).toEqual({ kind: "tools.open" });

    // An id nobody here holds is refused, never swapped for the newest.
    for (const request of [{ text: "/tools save", openMiniApp: "inst_gone" }, { kind: "tools.save", savedToolSource: "inst_gone", source: "click" }]) {
      expect(await ask(first, request)).toMatchObject({ kind: "refused", say: expect.stringContaining("không còn ở đây") as string });
    }
    first.services.runtime.db.prepare("UPDATE widget_instances SET owner_principal_id = 'principal_other', document = json_set(document, '$.ownerPrincipalId', 'principal_other') WHERE instance_id = ?").run(opened);
    first.services.runtime.db.prepare("UPDATE surface_compositions SET owner_principal_id = 'principal_other' WHERE instance_id = ?").run(opened);
    expect(await ask(first, { text: "/tools save", openMiniApp: opened })).toMatchObject({ kind: "refused" });
    expect((await first.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toEqual([]);
  });

  it("does not name a tool that was deleted, and says so instead of opening something else", async () => {
    const tool = await saveSurvey(first);
    await first.call("DELETE", `/saved-tools/${tool.toolId}`);
    expect(await ask(first, { kind: "tools.open", savedToolId: tool.toolId, source: "click" })).toEqual({
      kind: "refused", say: "Công cụ đã lưu đó không còn ở đây, nên tôi chưa mở gì cả. Gõ /tools để xem các công cụ đang có.",
    });
    expect((await ask(first, { text: "/tools Khảo sát hiện trường" })).kind).toBe("refused");
    expect(audited(first)).toEqual([]);
  });
});

describe("versions of a tool", () => {
  it("keeps every version, restores and undoes as new ones after a restart, and touches nothing but the tool", async () => {
    const tool = await saveSurvey(first);
    const at = `/saved-tools/${tool.toolId}`;
    const word = (await first.call<SavedToolDetail>("GET", at)).body.words.find((candidate) => candidate.text === "Chi phí theo ngày");
    expect((await first.call<SavedToolSummary>("POST", `${at}/versions`, { expectedVersion: 1, name: "Khảo sát 2", words: [{ path: word?.path, text: "Theo ngày" }] })).body.version).toBe(2);
    expect((await first.call("POST", `${at}/versions`, { expectedVersion: 1, name: "Muộn" })).body).toMatchObject({ code: "SAVED_TOOL_CHANGED", currentVersion: 2 });
    expect((await first.call<{ changes: unknown[] }>("GET", `${at}/diff?from=1&to=2`)).body.changes).toEqual([
      { kind: "name", before: "Khảo sát hiện trường", after: "Khảo sát 2" },
      expect.objectContaining({ kind: "word", before: "Chi phí theo ngày", after: "Theo ngày" }),
    ]);

    stop(first);
    first = boot(first.dir);
    const before = footprint(first);
    const undone = (await first.call<SavedToolSummary>("POST", `${at}/undo`, { expectedVersion: 2 })).body;
    expect(undone).toMatchObject({ version: 3, name: "Khảo sát hiện trường" });
    // An undo is a change too, so undoing it brings the edit back.
    expect((await first.call<SavedToolSummary>("POST", `${at}/undo`, { expectedVersion: 3 })).body).toMatchObject({ version: 4, name: "Khảo sát 2" });
    expect((await first.call<SavedToolSummary>("POST", `${at}/restore`, { expectedVersion: 4, version: 1 })).body).toMatchObject({ version: 5, name: "Khảo sát hiện trường" });
    expect((await first.call<{ changes: unknown[] }>("GET", `${at}/diff?from=1&to=5`)).body.changes).toEqual([]);
    const { versions } = (await first.call<SavedToolDetail>("GET", at)).body;
    expect(versions.map(({ version, origin, fromVersion }) => [version, origin, fromVersion]).sort()).toEqual([
      [1, "saved", undefined], [2, "edited", undefined], [3, "undone", 1], [4, "undone", 2], [5, "restored", 1],
    ]);
    await first.call("DELETE", at);
    expect((await first.call("GET", at)).status).toBe(404);
    expect((await first.call("POST", `${at}/undelete`)).body).toEqual({ deleted: false });
    expect((await first.call("GET", at)).status).toBe(200);
    const copy = await first.call<SavedToolSummary>("POST", `${at}/clone`, { name: "Bản sao" });
    expect(copy.status).toBe(201);
    // No message, task, effect, grant or dataset came or went with any of it.
    expect(footprint(first)).toEqual(before);
  });
});

describe("a tool this node cannot open as it was made", () => {
  /** The node with a part gone, or in another release, as after a package was removed, turned off or updated. */
  function changeCatalog(change: (id: string) => "keep" | "remove" | "alter"): void {
    const registry = new CatalogRegistry();
    for (const entry of first.services.compose.registry.entries()) {
      const what = change(entry.definition.id);
      if (what === "remove") continue;
      registry.register(what === "keep" ? entry : { ...entry, definition: { ...entry.definition, version: "9.0.0", semanticDescription: `${entry.definition.semanticDescription} changed` } });
    }
    first.services.compose = { ...first.services.compose, registry };
  }

  it("shows it as words and opens it only after the person picks a part that can stand in", async () => {
    const tool = await saveSurvey(first);
    const at = `/saved-tools/${tool.toolId}`;
    changeCatalog((id) => (id === "canvas.bar@1" ? "remove" : "keep"));
    expect((await first.call<{ tools: SavedToolSummary[] }>("GET", "/saved-tools")).body.tools[0]?.state).toBe("needs-replacement");
    const detail = (await first.call<SavedToolDetail>("GET", at)).body;
    expect(detail.textFallback).toContain("Chi phí theo ngày");
    if (detail.compatibility.status !== "needs-replacement") throw new Error("the missing part was not noticed");
    const [part] = detail.compatibility.parts;
    expect(part).toMatchObject({ sectionId: "trend-1", title: "Chi phí theo ngày", reason: "missing" });
    expect(part?.candidates.map((candidate) => candidate.id)).toContain("canvas.line@1");
    expect(part?.candidates.map((candidate) => candidate.id)).not.toContain("canvas.map@1");
    const open = { conversationId: "conv_first", requestId: "request-part", sources: [source], bindings: [siteName, keepEuros] };
    expect((await first.call<{ code: string }>("POST", `${at}/open`, open)).body.code).toBe("SAVED_TOOL_NEEDS_REPLACEMENT");

    const pick = (id: string) => first.call<SavedToolSummary>("POST", `${at}/versions`, { expectedVersion: 1, replace: [{ sectionId: "trend-1", id, version: "1.0.0" }] });
    expect((await pick("canvas.map@1")).status).toBe(409);
    expect((await pick("canvas.line@1")).body).toMatchObject({ version: 2, state: "ready" });
    expect((await first.call("POST", `${at}/open`, open)).status).toBe(201);
    expect((await first.call<{ changes: { kind: string }[] }>("GET", `${at}/diff?from=1&to=2`)).body.changes.map((change) => change.kind)).toEqual(["part-replaced"]);
  });

  it("goes on without the missing part when told to, keeps what still works, and gives the part back on undo", async () => {
    const tool = await saveSurvey(first);
    const at = `/saved-tools/${tool.toolId}`;
    changeCatalog((id) => (id === "canvas.map@1" ? "remove" : "keep"));
    const without = (leaveOut: string[]) => first.call<SavedToolSummary & { code?: string }>("POST", `${at}/versions`, { expectedVersion: 1, leaveOut });
    const all = (await first.call<SavedToolDetail>("GET", at)).body.recipe?.composition.sections.map((section) => section.sectionId) ?? [];
    expect((await without(all)).body.code).toBe("SAVED_TOOL_NO_PART_LEFT");
    expect((await without(["nowhere"])).body.code).toBe("SAVED_TOOL_PART_UNKNOWN");
    expect((await first.call<SavedToolDetail>("GET", at)).body.version).toBe(1);

    expect((await without(["map-1"])).body).toMatchObject({ version: 2, state: "ready" });
    const { recipe } = (await first.call<SavedToolDetail>("GET", at)).body;
    expect(recipe?.composition.sections.map((section) => section.sectionId)).toEqual(all.filter((id) => id !== "map-1"));
    // The data only the map read is not asked for any more, and no trace of the part is left for another node to miss.
    expect(recipe?.inputs.map((input) => input.inputId)).toEqual(["data-2"]);
    expect(JSON.stringify([recipe?.components, recipe?.composition])).not.toContain("canvas.map@1");
    expect((await first.call("POST", `${at}/open`, { conversationId: "conv_first", requestId: "request-left", sources: [source], bindings: [keepEuros] })).status).toBe(201);
    expect((await first.call<{ changes: { kind: string }[] }>("GET", `${at}/diff?from=1&to=2`)).body.changes.map((change) => change.kind)).toContain("part-removed");
    await first.call("POST", `${at}/undo`, { expectedVersion: 2 });
    expect((await first.call<SavedToolDetail>("GET", at)).body.compatibility.status).toBe("needs-replacement");
  });

  it("does not take a part that kept its name and changed for the same part", async () => {
    const tool = await saveSurvey(first);
    changeCatalog((id) => (id === "canvas.map@1" ? "alter" : "keep"));
    const { compatibility } = (await first.call<SavedToolDetail>("GET", `/saved-tools/${tool.toolId}`)).body;
    expect(compatibility).toMatchObject({ status: "needs-replacement", parts: [{ sectionId: "map-1", reason: "changed", candidates: [{ id: "canvas.map@1", version: "9.0.0" }] }] });
  });

  it("shows a version written by a later node as its name and words, and changes nothing in it", async () => {
    const tool = await saveSurvey(first);
    const { db } = first.services.runtime;
    const at = `/saved-tools/${tool.toolId}`;
    db.prepare("INSERT INTO saved_tool_versions SELECT tool_id, 2, origin, from_version, 'Sau này', 7, json_object('schemaVersion', 7, 'name', 'Sau này', 'textFallback', 'Một công cụ mới hơn.', 'future', json_object('x', 1)), created_at FROM saved_tool_versions WHERE tool_id = ?").run(tool.toolId);
    db.prepare("UPDATE saved_tools SET current_version = 2 WHERE tool_id = ?").run(tool.toolId);
    const detail = (await first.call<SavedToolDetail>("GET", at)).body;
    expect(detail.compatibility).toEqual({ status: "read-only", reason: "newer-version", schemaVersion: 7 });
    expect([detail.textFallback, detail.recipe, detail.words]).toEqual(["Một công cụ mới hơn.", undefined, []]);
    for (const [path, body] of [["open", { conversationId: "conv_first", requestId: "request-late", sources: [] }], ["versions", { expectedVersion: 2, name: "x" }], ["clone", { name: "x" }]] as const) {
      expect((await first.call<{ code: string }>("POST", `${at}/${path}`, body)).body.code).toBe("SAVED_TOOL_READ_ONLY");
    }
    expect((await first.call("GET", `${at}/export`)).status).toBe(409);
    // The version this node can read is still there to go back to.
    expect((await first.call<SavedToolSummary>("POST", `${at}/restore`, { expectedVersion: 2, version: 1 })).body).toMatchObject({ version: 3, state: "ready" });
  });
});

describe("files nobody vouches for", () => {
  it("keeps nothing from a file that was changed, is too large or deep, is newer, or has fields it should not", async () => {
    const tool = await saveSurvey(first);
    const { file } = (await first.call<{ file: SavedToolFile }>("GET", `/saved-tools/${tool.toolId}/export`)).body;
    const answerTo = async (text: string): Promise<SavedToolImportAnswer> => {
      const before = stored(first, "saved_tools");
      const refused = await first.call<{ code: string }>("POST", "/saved-tools/import", { text });
      expect([refused.status, stored(first, "saved_tools")]).toEqual([refused.body.code === "INVALID_SCHEMA" ? 400 : 409, before]);
      return (await first.call<SavedToolImportAnswer>("POST", "/saved-tools/import/check", { text })).body;
    };
    const signed = (toolOf: Record<string, unknown>, rest: Record<string, unknown> = {}) => JSON.stringify({ ...file, tool: toolOf, digest: toolDigest(toolOf), ...rest });
    expect(await answerTo(JSON.stringify({ ...file, tool: { ...file.tool, title: "Khác" } }))).toEqual({ status: "refused", code: "changed" });
    expect(await answerTo(`${"[".repeat(40)}${"]".repeat(40)}`)).toEqual({ status: "refused", code: "too-deep" });
    expect(await answerTo("not a tool")).toEqual({ status: "refused", code: "not-json" });
    expect(await answerTo(signed({ ...file.tool, run: "npm install" }))).toEqual({ status: "refused", code: "unknown-fields", fields: ["tool.run"] });
    expect(await answerTo(signed({ ...file.tool, title: "<img src=x onerror=alert(1)>" }))).toEqual({ status: "unsafe", blockers: [{ kind: "code", where: "title" }] });
    expect(await answerTo(signed({ ...file.tool, schemaVersion: 9, extra: true }, { schemaVersion: 9 }))).toMatchObject({ status: "newer-version", schemaVersion: 9, name: "Khảo sát hiện trường" });
    // A file past the ceiling is refused by its size, before anything reads it.
    expect((await first.call<{ code: string }>("POST", "/saved-tools/import", { text: "x".repeat(400_000) })).status).toBeGreaterThanOrEqual(400);
    expect(bodyLimitForPath("/saved-tools/import")).toBe(SAVED_TOOL_BODY_LIMIT);
  });

  it.each([
    ["path", "Ghi vào /home/someone/projects/survey.csv"],
    ["token", "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["code", "<script>fetch(1)</script>"],
    ["link", "https://example.invalid/track"],
  ])("refuses to export a tool whose words hold a %s, and says where without repeating it", async (kind, text) => {
    const tool = await saveSurvey(first);
    const at = `/saved-tools/${tool.toolId}`;
    const word = (await first.call<SavedToolDetail>("GET", at)).body.words.find((candidate) => candidate.text === "Chi phí theo ngày");
    expect((await first.call("POST", `${at}/versions`, { expectedVersion: 1, words: [{ path: word?.path, text }] })).status).toBe(200);
    const refused = await first.call<{ blockers: { kind: string; where: string }[] }>("GET", `${at}/export`);
    expect(refused.status).toBe(409);
    expect(refused.body.blockers.map((blocker) => blocker.kind)).toContain(kind);
    expect(JSON.stringify(refused.body)).not.toContain(text);
  });
});

describe("saving a mini-app with a chart that names its fields", () => {
  const app = {
    title: "Sales",
    data: { sales: { rows: [{ month: "Jan", revenue: 10, cost: 4 }, { month: "Feb", revenue: 14, cost: 6 }] } },
    layout: { kind: "widget", widget: "canvas.area@1", props: { datasetRef: "sales", x: "month", y: ["revenue", "cost"] } },
  };

  it("keeps its fields and draws the chart from another file", async () => {
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId: compose(first, app), name: "Sales chart" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const recipe = (await first.call<SavedToolDetail>("GET", `/saved-tools/${saved.body.toolId}`)).body.recipe;
    const opened = await first.call<SavedToolOpened>("POST", `/saved-tools/${saved.body.toolId}/open`, {
      conversationId: "conv_first",
      requestId: "request-area",
      sources: [{ sourceId: "file", name: "next.csv", text: "month,revenue,cost\nMar,21,9\nApr,25,11" }],
      bindings: [{ inputId: recipe?.inputs[0]?.inputId, sourceId: "file" }],
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const view = findCompositionByInstance(first.services.runtime.db, opened.body.instanceId, owner(first) as never);
    expect(view?.sections[0]).toMatchObject({ slot: "area", props: { x: "month", y: ["revenue", "cost"] } });
    expect(view?.sections[0]?.textAlternative).toContain("revenue");
    const dataset = getDatasetForPrincipal(first.services.runtime.db, String(view?.sections[0]?.props.datasetRef), owner(first), "owned");
    expect(JSON.stringify(dataset?.document)).toContain("Apr");
  });
});

describe("saving a view with parts that carry their own content", () => {
  const app = {
    title: "Release",
    data: { builds: { rows: [{ build: "a1", minutes: 4 }, { build: "a2", minutes: 6 }] } },
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.table@1", props: { datasetRef: "builds" } },
      { kind: "widget", widget: "canvas.code@1", props: { title: "Setup", language: "sh", code: "pnpm install --kept-code" } },
      { kind: "widget", widget: "canvas.diff@1", props: { title: "Change", files: [{ path: "notes.txt", hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "add", text: "kept-diff line" }] }] }] } },
      { kind: "widget", widget: "canvas.tree@1", props: { title: "Parts", nodes: [{ id: "root", label: "kept-tree root" }] } },
      { kind: "widget", widget: "canvas.diagram@1", props: { title: "Flow", layout: "tree", nodes: [{ id: "a", label: "kept-diagram start" }, { id: "b", label: "End" }], edges: [{ from: "a", to: "b" }] } },
      { kind: "widget", widget: "canvas.document@1", props: { title: "Notes", attachmentId: "att_notes" } },
    ] },
  };
  const parts = ["canvas.table@1", "canvas.code@1", "canvas.diff@1", "canvas.tree@1", "canvas.diagram@1", "canvas.document@1"];
  const contentTraces = ["kept-code", "kept-diff", "kept-tree", "kept-diagram", "kept-document"];
  const tracesOfContent = (text: string): string[] => contentTraces.filter((trace) => text.includes(trace));

  function composeRelease(node: Node): string {
    const bytes = new TextEncoder().encode("The kept-document text.\n");
    const blob = writeBlob({ dataDir: node.dir, bytes, extension: "txt" });
    insertAttachment(node.services.runtime.db, {
      attachmentId: "att_notes", principalId: owner(node), conversationId: "conv_first", filename: "notes.txt",
      mime: "text/plain", kind: "text", sizeBytes: bytes.byteLength, sha256: blob.digest, blobPath: blob.blobPath, createdAt: AT,
    } as never);
    return compose(node, app);
  }

  const recipeOf = async (toolId: string) => {
    const recipe = (await first.call<SavedToolDetail>("GET", `/saved-tools/${toolId}`)).body.recipe;
    if (recipe === undefined) throw new Error("the tool cannot be read");
    return recipe;
  };
  const open = (toolId: string) => first.call<SavedToolOpened>("POST", `/saved-tools/${toolId}/open`, {
    conversationId: "conv_first", requestId: "request-release",
    sources: [{ sourceId: "file", name: "next.csv", text: "build,minutes\nb1,9" }],
    bindings: [{ inputId: "data-1", sourceId: "file" }],
  });
  const openedParts = (instanceId: string) => findCompositionByInstance(first.services.runtime.db, instanceId, owner(first) as never)?.sections ?? [];

  async function saveRelease(keep: boolean): Promise<SavedToolSummary> {
    const instanceId = composeRelease(first);
    const draft = (await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId })).body;
    expect(draft.contents.map((part) => part.label)).toEqual(["Setup", "Change", "Parts", "Flow", "Notes"]);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", {
      instanceId, name: "Release", ...(keep ? { keepContent: draft.contents.map((part) => part.sectionId) } : {}),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return saved.body;
  }

  it("leaves them out unless the person asks to keep what they show", async () => {
    const tool = await saveRelease(false);
    expect((await recipeOf(tool.toolId)).composition.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.table@1"]);
    expect(tracesOfContent(stored(first, "saved_tools") + stored(first, "saved_tool_versions"))).toEqual([]);
  });

  it("checks the title and layout label selected in the draft even after an earlier part is left out", async () => {
    const instanceId = compose(first, {
      title: "Reports",
      data: { builds: { rows: [{ build: "First client", minutes: 4 }, { build: "Second client", minutes: 6 }] } },
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", props: { title: "Builds", datasetRef: "builds" } },
        { kind: "widget", widget: "canvas.code@1", label: "First client", props: { title: "First client", language: "sh", code: "echo start" } },
        { kind: "widget", widget: "canvas.bar@1", label: "Second client", props: { title: "Second client", datasetRef: "builds", series: ["minutes"] } },
      ] },
    });
    const draft = (await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId })).body;
    const paths = (text: string) => draft.words.filter((word) => word.trace !== undefined && word.text === text).map((word) => word.path);
    const omitted = paths("First client");
    const chart = paths("Second client");
    expect(omitted).toHaveLength(2);
    expect(chart).toHaveLength(2);
    const refused = await first.call<{ code: string; words: SavedToolDraft["words"] }>("POST", "/saved-tools", { instanceId, name: "Builds", keepWords: omitted });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("SAVED_TOOL_WORDS_REPEAT_DATA");
    expect(refused.body.words.map((word) => word.path)).toEqual(chart);
    expect((await first.call<{ tools: unknown[] }>("GET", "/saved-tools")).body.tools).toEqual([]);

    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Builds", keepWords: chart });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect((await recipeOf(saved.body.toolId)).composition.sections[1]?.props.title).toBe("Second client");
    const exported = await first.call<{ file: SavedToolFile }>("GET", `/saved-tools/${saved.body.toolId}/export`);
    expect(exported.status).toBe(200);
    expect(JSON.stringify(exported.body.file)).not.toContain("First client");
    expect(JSON.stringify(exported.body.file)).toContain("Second client");
    const opened = await open(saved.body.toolId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect(openedParts(opened.body.instanceId)[1]?.props.title).toBe("Second client");
  });

  it("keeps them on this node when asked, and draws them again beside the new data", async () => {
    const tool = await saveRelease(true);
    const recipe = await recipeOf(tool.toolId);
    expect(recipe.composition.sections.map((section) => section.definitionRef.id)).toEqual(parts);
    // The settings stay with the layout; what was shown is kept apart, where a file and a copy leave it behind.
    expect(recipe.composition.sections.slice(1).map((section) => section.props)).toEqual([
      { title: "Setup" }, { title: "Change" }, { title: "Parts" }, { title: "Flow", layout: "tree" }, { title: "Notes" },
    ]);
    expect(tracesOfContent(JSON.stringify(recipe.composition))).toEqual([]);

    const opened = await open(tool.toolId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const sections = openedParts(opened.body.instanceId);
    expect(sections.map((section) => section.definitionRef.id)).toEqual(parts);
    expect(tracesOfContent(JSON.stringify(sections.map((section) => section.props)))).toEqual(contentTraces);
    expect(sections.at(-1)?.textAlternative).toContain("kept-document");
    // Each kept part goes on saying when it was first shown, not when the tool was opened.
    expect(sections.map((section) => section.statedAt)).toEqual([undefined, ...recipe.kept!.map((part) => part.statedAt)]);
  });

  it("puts none of it in an exported file or a copy made for other data", async () => {
    const tool = await saveRelease(true);
    const exported = await first.call<{ file: SavedToolFile }>("GET", `/saved-tools/${tool.toolId}/export`);
    expect(exported.status, JSON.stringify(exported.body)).toBe(200);
    expect(tracesOfContent(JSON.stringify(exported.body))).toEqual([]);
    expect(exported.body.file.tool.composition.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.table@1"]);
    const imported = await first.call("POST", "/saved-tools/import", { text: JSON.stringify(exported.body.file) });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);

    const variant = await first.call<SavedToolSummary>("POST", `/saved-tools/${tool.toolId}/variant`, { name: "Release, other data", sources: [] });
    expect(variant.status, JSON.stringify(variant.body)).toBe(201);
    expect((await recipeOf(variant.body.toolId)).composition.sections.map((section) => section.definitionRef.id)).toEqual(["canvas.table@1"]);
    expect((await recipeOf(variant.body.toolId)).kept).toBeUndefined();
  });

  it("forgets what a part showed when that part is taken out of the tool", async () => {
    const tool = await saveRelease(true);
    const recipe = await recipeOf(tool.toolId);
    const code = recipe.composition.sections[1]?.sectionId ?? "";
    const edited = await first.call("POST", `/saved-tools/${tool.toolId}/versions`, { expectedVersion: 1, leaveOut: [code] });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await recipeOf(tool.toolId)).kept?.map((part) => part.sectionId)).not.toContain(code);
    expect(JSON.stringify((await recipeOf(tool.toolId)).kept)).not.toContain("kept-code");
  });
});
