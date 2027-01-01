import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type CompositionDocument,
  type CompositionEdit,
  type SavedToolBinding,
  type SavedToolDraft,
  type SavedToolFile,
  type SavedToolOpened,
  type SavedToolPreview,
  type SavedToolSource,
  type SavedToolSummary,
  type SurfaceCompositionSpec,
  currentDataSpec,
  deriveTables,
  projectPart,
} from "@clarkcant/contracts";
import { allRows, createConversation } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { invokeWidgetAction } from "../src/application/widget-actions.ts";
import { composeLayout } from "../src/compose-layout.ts";
import { handleRequest } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { readStatedData } from "../src/stated-data.ts";
import { TABLE_EXAMPLE } from "../src/view-catalog.ts";
import { FIRST_QUOTE_TRACES, SECOND_QUOTE_CSV, SECOND_ZONES_CSV, quoteMiniApp } from "../src/test-support/quote-mini-app.ts";

/**
 * A mini-app over tables a person can change, kept as a tool after they changed it and opened on another client's rows.
 * Two nodes stand for two devices; the only thing that passes between them is the exported file.
 */

const AT = "2026-12-01T09:00:00.000Z";
const dirs: string[] = [];
const running: NodeServices[] = [];

function boot(conversationId: string) {
  const dir = mkdtempSync(join(tmpdir(), "clarkcant-tool-tables-"));
  dirs.push(dir);
  const services = bootNodeServices({ dataDir: dir, label: "tool tables", respondWithModel: () => Promise.reject(new Error("no turn may start from a tool")) });
  running.push(services);
  const { db, identity } = services.runtime;
  createConversation(db, { conversationId, homeNodeId: identity.nodeId, title: "Project", at: AT as never });
  const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const [pathname = "", search = ""] = path.split("?");
    const answer = await handleRequest({ services, now: () => AT as never }, {
      method, path: pathname, query: Object.fromEntries(new URLSearchParams(search)),
      headers: { authorization: `Bearer ${identity.localToken}` }, body: body === undefined ? "" : JSON.stringify(body),
    });
    return { status: answer.status, body: answer.body as T };
  };
  const live = async (instanceId: string) => {
    const { status, body } = await call<{ revision: number; spec: SurfaceCompositionSpec; bindings: { actionBindingId: string; bindingDigest: string; label: string }[]; data?: { document?: CompositionDocument } }>("GET", `/conversations/${conversationId}/widgets/${instanceId}/live`);
    expect(status).toBe(200);
    const document = body.data?.document;
    if (document === undefined || body.spec.data === undefined) throw new Error("the surface has no tables");
    return { ...body, document, tables: deriveTables(currentDataSpec(body.spec.data, document), document.tables) };
  };
  let pressed = 0;
  /** Press one of the surface's own bindings, the way the page does. */
  const press = async (instanceId: string, label: string, input: Record<string, unknown> = {}) => {
    const shown = await live(instanceId);
    const binding = shown.bindings.find((entry) => entry.label === label);
    if (binding === undefined) throw new Error(`no binding called ${label}: ${shown.bindings.map((entry) => entry.label).join(", ")}`);
    pressed += 1;
    const answer = await invokeWidgetAction(services, {
      conversationId, principalId: identity.ownerPrincipalId as never, instanceId, actionBindingId: binding.actionBindingId, expectedRevision: shown.revision,
      expectedBindingDigest: binding.bindingDigest, input, invocationId: `inv_tool_tables_${String(pressed)}`,
    });
    expect(answer, label).toMatchObject({ status: 200 });
  };
  const edit = (instanceId: string, change: CompositionEdit) => press(instanceId, "Ghi một chỉnh sửa vào các dòng của bề mặt", { edit: change });
  const undo = (instanceId: string) => press(instanceId, "Hoàn tác chỉnh sửa");
  const compose = (app: { title: string; data: unknown; layout: unknown; tables: unknown; state?: unknown; transforms?: unknown; gaps?: unknown }): string => {
    const { data, ...rest } = app;
    const read = readStatedData(data);
    if (!read.ok) throw new Error(read.problem);
    const made = composeLayout(services.compose, { conversationId, messageId: `msg_${String(Math.random()).slice(2)}`, principalId: identity.ownerPrincipalId, statedDatasets: read.datasets, ...rest } as never);
    if (!made.ok) throw new Error(JSON.stringify(made));
    return made.instanceId;
  };
  const surfaces = () => allRows(db, "SELECT composition_id FROM surface_compositions").length;
  const everything = () => allRows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'").map(({ name }) => JSON.stringify(allRows(db, `SELECT * FROM "${name}"`))).join("\n");
  return { call, live, edit, undo, compose, surfaces, everything, conversationId };
}
type Node = ReturnType<typeof boot>;

let first: Node;
beforeEach(() => { first = boot("conv_first"); });
afterEach(async () => {
  for (const services of running.splice(0)) services.runtime.close();
  for (const dir of dirs.splice(0)) await removeTestDirectory(dir);
});

const tracesIn = (text: string) => FIRST_QUOTE_TRACES.filter((trace) => text.toLowerCase().includes(trace.toLowerCase()));
const column = (spec: SurfaceCompositionSpec, table: string, key: string) => spec.data?.tables.find((entry) => entry.key === table)?.columns.find((entry) => entry.key === key);

/** The quote as the person left it: a row reworded, one added and taken out again, the parts renamed and an order put on it. */
async function editedQuote(node: Node): Promise<string> {
  const instanceId = node.compose(quoteMiniApp);
  await node.edit(instanceId, { kind: "set", table: "items", row: "r1", cells: { item: "Tiệc nhà Trang", price: 777000 } });
  await node.edit(instanceId, { kind: "set", table: "items", row: "r1", cells: { item: "Hoa tươi" } });
  await node.edit(instanceId, { kind: "rank", table: "items", rank: { by: { field: "cost" }, order: "desc", label: "Đắt nhất trước" } });
  await node.edit(instanceId, { kind: "save-transform", transform: { name: "Tăng số lượng gấp đôi", table: "items", set: [{ field: "quantity", to: { op: "multiply", args: [{ field: "quantity" }, 2] } }] } });
  return instanceId;
}

/** The options the rows use are the person's to give away, so they are asked about. */
async function save(node: Node, instanceId: string): Promise<SavedToolSummary> {
  const draft = await node.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
  expect(draft.status, JSON.stringify(draft.body)).toBe(200);
  const repeats = draft.body.words.filter((word) => word.trace !== undefined);
  expect(repeats.map((word) => word.text).sort()).toEqual(["Chờ duyệt", "Đã chốt"]);
  const refused = await node.call("POST", "/saved-tools", { instanceId, name: "Báo giá" });
  expect(refused).toMatchObject({ status: 409, body: { code: "SAVED_TOOL_WORDS_REPEAT_DATA" } });
  const saved = await node.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Báo giá", keepWords: repeats.map((word) => word.path) });
  expect(saved.status, JSON.stringify(saved.body)).toBe(201);
  return saved.body;
}

const ITEMS: SavedToolSource = { sourceId: "items", name: "bao-gia-moi.csv", text: SECOND_QUOTE_CSV };
const ZONES: SavedToolSource = { sourceId: "zones", name: "phi-giao.csv", text: SECOND_ZONES_CSV };
const both: SavedToolBinding[] = [{ inputId: "data-1", sourceId: "items" }, { inputId: "data-2", sourceId: "zones" }];
async function exported(node: Node, toolId: string): Promise<SavedToolFile> {
  const { status, body } = await node.call<{ file: SavedToolFile }>("GET", `/saved-tools/${toolId}/export`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.file;
}
const open = (node: Node, toolId: string, body: Record<string, unknown>, requestId = "request-0001") =>
  node.call<SavedToolOpened & { problems?: string[] }>("POST", `/saved-tools/${toolId}/open`, { conversationId: node.conversationId, requestId, ...body });

describe("a tool made from tables a person changed", () => {
  it("keeps the columns, units, formulas, order and transformations as the person left them, and none of the rows", async () => {
    const saved = await save(first, await editedQuote(first));
    expect(saved.state).toBe("ready");
    const file = await exported(first, saved.toolId);
    expect(tracesIn(JSON.stringify(file))).toEqual([]);
    const { composition, inputs } = file.tool;
    expect(composition.data?.tables.map(({ key, label, rank, totals }) => ({ key, label, rank: rank?.label, totals: totals?.map((total) => total.label) }))).toEqual([
      { key: "items", label: "Hạng mục", rank: "Đắt nhất trước", totals: ["Tổng cộng"] },
      { key: "zones", label: "Phí giao", rank: undefined, totals: undefined },
    ]);
    expect(column(composition, "items", "cost")?.calculate).toEqual(quoteMiniApp.tables[0].columns[5].calculate);
    expect(composition.data?.transforms?.map((transform) => transform.name)).toEqual(["Giảm giá 10%", "Tăng số lượng gấp đôi"]);
    expect(composition.sections.map((section) => section.rowsFrom)).toEqual([{ tables: ["items"] }, { tables: ["items"] }]);
    // Where a value came from is a fact about the old rows.
    expect(JSON.stringify(composition.data)).not.toMatch(/assumed|"source"/u);
    expect(inputs.map(({ label, fields }) => [label, fields.map((field) => `${field.key}${field.required ? "*" : ""}${field.unit === undefined ? "" : ` ${Object.values(field.unit).at(-1) ?? ""}`}`)])).toEqual([
      ["Hạng mục", ["item*", "quantity*", "price* VND", "zone*", "status*"]],
      ["Phí giao", ["id*", "name*", "fee* VND"]],
    ]);
  });

  it("opens on another client's rows with renamed columns, follows an edit in the total and takes it back", async () => {
    const saved = await save(first, await editedQuote(first));
    const file = await exported(first, saved.toolId);
    const second = boot("conv_second");
    const imported = await second.call<SavedToolSummary>("POST", "/saved-tools/import", { text: JSON.stringify(file) });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const preview = await second.call<SavedToolPreview>("POST", `/saved-tools/${imported.body.toolId}/preview`, { sources: [ITEMS, ZONES], bindings: both });
    expect(preview.body.inputs[0]?.fields.map(({ key, column: name }) => [key, name])).toEqual([["item", "Món hàng"], ["quantity", "SL"], ["price", "Đơn giá (VND)"], ["zone", "Mã kho"], ["status", "Trạng thái"]]);
    expect(preview.body.problems).toEqual([]);
    const opened = await open(second, imported.body.toolId, { sources: [ITEMS, ZONES], bindings: both });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { instanceId } = opened.body;
    const shown = await second.live(instanceId);
    const [items] = shown.tables;
    // 4 × 120,000 + 20,000 and 10 × 80,000 + 20,000; the cancelled line costs nothing.
    expect(items?.rows.map((row) => row.cells.cost)).toEqual([500000, 820000, 0]);
    expect(items?.ranked.map((row) => row.cells.item)).toEqual(["Ghế xếp", "Bàn tròn", "Máy chiếu"]);
    expect(items?.totals[0]?.value).toBe(1320000);
    expect(shown.spec.data?.tables.map(({ source, origin }) => [source, origin])).toEqual([["bao-gia-moi.csv", "file"], ["phi-giao.csv", "file"]]);
    // A word the new data uses is offered beside the tool's own.
    expect(column(shown.spec, "items", "status")?.options).toEqual(["Chờ duyệt", "Đã chốt", "Hủy", "Đang hỏi"]);

    await second.edit(instanceId, { kind: "set", table: "items", row: "r1", cells: { quantity: 5 } });
    expect((await second.live(instanceId)).tables[0]?.totals[0]?.value).toBe(1440000);
    // The table the formulas read is not on screen, and still belongs to the tool.
    await second.edit(instanceId, { kind: "set", table: "zones", row: "q1", cells: { fee: 0 } });
    expect((await second.live(instanceId)).tables[0]?.totals[0]?.value).toBe(1400000);
    await second.undo(instanceId);
    await second.undo(instanceId);
    expect((await second.live(instanceId)).tables[0]?.totals[0]?.value).toBe(1320000);
    expect(tracesIn(second.everything())).toEqual([]);
  });

  it("offers each table the file that has its columns, and asks where two files would do", async () => {
    const saved = await save(first, await editedQuote(first));
    const read = async (sources: SavedToolSource[]) => (await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.toolId}/preview`, { sources })).body;
    for (const sources of [[ITEMS, ZONES], [ZONES, ITEMS]]) {
      const preview = await read(sources);
      expect(preview.inputs.map((input) => [input.sourceId, input.fields.at(-1)?.column])).toEqual([["items", "Trạng thái"], ["zones", "Phí (VND)"]]);
      expect(preview.ready).toBe(true);
    }
    const unsure = await read([ITEMS, ZONES, { ...ZONES, sourceId: "older", name: "phi-giao-cu.csv" }]);
    expect(unsure.inputs.map((input) => [input.sourceId, input.leftOut, input.ready])).toEqual([["items", false, true], [null, false, false]]);
    expect(unsure.ready).toBe(false);
  });

  it("stores no view when the rows do not fit, and never answers a second press with a broken one", async () => {
    const saved = await save(first, await editedQuote(first));
    const before = first.surfaces();
    const twice = { ...ZONES, text: "Mã kho,Tên kho,Phí (VND)\nq1,Một,1000\nq1,Hai,2000" };
    const preview = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.toolId}/preview`, { sources: [ITEMS, twice], bindings: both });
    expect(preview.body).toMatchObject({ ready: false, problems: ["“Phí giao” có hai dòng cùng mã “q1”."], reasons: [{ kind: "same-name", value: "q1" }] });
    for (let press = 0; press < 2; press += 1) expect((await open(first, saved.toolId, { sources: [ITEMS, twice], bindings: both })).status).toBe(409);
    expect(first.surfaces()).toBe(before);
    expect((await open(first, saved.toolId, { sources: [ITEMS, ZONES], bindings: both })).status).toBe(201);
  });

  it("takes formulas and totals along when money stays in its own currency, and asks for a rate where the two would mix", async () => {
    const saved = await save(first, await editedQuote(first));
    const euros = { ...ITEMS, text: SECOND_QUOTE_CSV.replace("(VND)", "(EUR)") };
    const zones = { ...ZONES, text: SECOND_ZONES_CSV.replace("(VND)", "(EUR)") };
    const keep = (inputId: string, sourceId: string, key: string, name: string): SavedToolBinding => ({ inputId, sourceId, fields: { [key]: { column: name, convert: { how: "keep" } } } });
    const items = keep("data-1", "items", "price", "Đơn giá (EUR)");
    const mixed = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.toolId}/preview`, { sources: [euros, ZONES], bindings: [items, both[1]] });
    expect(mixed.body).toMatchObject({ ready: false, problems: expect.arrayContaining([expect.stringMatching(/“Thành tiền”.*EUR.*VND/u)]) });
    expect(mixed.body.reasons).toContainEqual({ kind: "mixed-units", what: "Thành tiền", units: ["EUR", "VND"] });
    const said = (mixed.body.reasons ?? []).map((reason) => JSON.stringify({ ...reason, ...("units" in reason ? { units: [...reason.units].sort() } : {}) }));
    expect(new Set(said).size).toBe(said.length);
    const opened = await open(first, saved.toolId, { sources: [euros, zones], bindings: [items, keep("data-2", "zones", "fee", "Phí (EUR)")] });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { spec } = await first.live(opened.body.instanceId);
    expect([column(spec, "items", "price")?.unit, column(spec, "items", "cost")?.unit, spec.data?.tables[0]?.totals?.[0]?.unit, column(spec, "zones", "fee")?.unit]).toEqual(["EUR", "EUR", "EUR", "EUR"]);
  });

  it("keeps a column of dates one of dates, reads another file's own way of writing them and asks where a day could be two", async () => {
    const instanceId = first.compose({
      title: "Đặt phòng", data: { stays: { rows: [{ room: "Sen", from: "2/10/2026", to: "5/10/2026" }] } },
      tables: [{ key: "stays", label: "Đặt phòng", origin: "user", rank: { by: { field: "from" }, order: "asc", label: "Sớm nhất trước" }, columns: [
        { key: "room", label: "Phòng", type: "text" }, { key: "from", label: "Nhận phòng", type: "date" }, { key: "to", label: "Trả phòng", type: "date" },
        { key: "nights", label: "Số đêm", type: "number", calculate: { op: "days-between", args: [{ field: "from" }, { field: "to" }] } },
      ] }],
      layout: { kind: "widget", widget: "canvas.table@1", rows: "stays" },
    });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Đặt phòng" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const file = await exported(first, saved.body.toolId);
    expect(column(file.tool.composition, "stays", "from")?.type).toBe("date");
    expect(JSON.stringify(file)).not.toContain("2026-10");
    const from = (text: string) => ({ sources: [{ sourceId: "file", name: "phong.csv", text }], bindings: [{ inputId: "data-1", sourceId: "file" }] });
    const unsure = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, from("Phòng,Nhận phòng,Trả phòng\nMai,3/4/2026,4/4/2026"));
    expect(unsure.body.ready, JSON.stringify(unsure.body)).toBe(false);
    const opened = await open(first, saved.body.toolId, from("Phòng,Nhận phòng,Trả phòng\nMai,28/11/2026,30/11/2026\nCúc,3/4/2026,10/4/2026"));
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const [stays] = (await first.live(opened.body.instanceId)).tables;
    expect(stays?.rows.map((row) => [row.cells.from, row.cells.nights])).toEqual([["2026-11-28", 2], ["2026-04-03", 7]]);
    expect(stays?.ranked.map((row) => row.cells.room)).toEqual(["Cúc", "Mai"]);
  });

  it("shows a column whose name in code says a client, and renames it in every table, formula, order and part that reads it", async () => {
    const instanceId = first.compose({
      title: "Báo giá", data: { jobs: { rows: [{ job: "Sơn", gia_an_phu: 100, days: 2 }, { job: "Điện", gia_an_phu: 300, days: 1 }] }, stages: { rows: [{ stage: "Thô", of_job: "j1" }] } },
      tables: [
        { key: "jobs", label: "Công việc", origin: "user", columns: [
          { key: "job", label: "Việc", type: "text" }, { key: "gia_an_phu", label: "Đơn giá", type: "number", unit: "VND", editable: true }, { key: "days", label: "Days", type: "number" },
          { key: "cost", label: "Cost", type: "number", unit: "VND", calculate: { op: "multiply", args: [{ field: "gia_an_phu" }, { field: "days" }] } },
        ], totals: [{ label: "Tổng đơn giá", total: "sum", of: "gia_an_phu" }], rank: { by: { field: "gia_an_phu" }, order: "desc", label: "Đắt nhất trước" } },
        { key: "stages", label: "Giai đoạn", origin: "user", columns: [
          { key: "stage", label: "Giai đoạn", type: "text" },
          { key: "most", label: "Most", type: "number", unit: "VND", calculate: { total: "max", of: "gia_an_phu", from: "jobs" } },
        ] },
      ],
      transforms: [{ name: "Tăng giá", table: "jobs", set: [{ field: "gia_an_phu", to: { op: "multiply", args: [{ field: "gia_an_phu" }, 2] } }] }],
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", rows: "jobs" }, { kind: "widget", widget: "canvas.table@1", rows: "stages" },
        { kind: "widget", widget: "canvas.bar@1", rows: { tables: ["jobs"], label: "job", value: "gia_an_phu" }, props: { title: "Đơn giá" } },
      ] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    const named = draft.body.words.filter((word) => word.path.endsWith("/key"));
    expect(named.map((word) => word.text)).toEqual(["gia_an_phu"]);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Báo giá", words: [{ path: named[0]?.path, text: "Giá" }] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const file = await exported(first, saved.body.toolId);
    expect(JSON.stringify(file)).not.toContain("an_phu");
    expect(column(file.tool.composition, "jobs", "gia")?.label).toBe("Đơn giá");
    const opened = await open(first, saved.body.toolId, {
      sources: [{ sourceId: "a", name: "viec.csv", text: "Việc,Đơn giá (VND),Days\nLát nền,50,1\nMái,70,2" }, { sourceId: "b", name: "giai-doan.csv", text: "Giai đoạn\nThô" }],
      bindings: [{ inputId: "data-1", sourceId: "a" }, { inputId: "data-2", sourceId: "b" }],
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const [jobs, stages] = (await first.live(opened.body.instanceId)).tables;
    expect([jobs?.ranked.map((row) => row.cells.cost), jobs?.totals[0]?.value, stages?.rows[0]?.cells.most]).toEqual([[140, 50], 120, 70]);
  });

  it("shows a column's name that holds a telephone number or hides a name in its label, and gives tables and state plain names", async () => {
    const instanceId = first.compose({
      title: "Báo giá", data: { jobs: { rows: [{ job: "Sơn", gia_0912345678: 100, phi_an_phu: 5 }, { job: "Điện", gia_0912345678: 300, phi_an_phu: 6 }] }, stages: { rows: [{ job: "Thô" }] } },
      state: { anPhuPick: { type: "string", initial: "" }, anPhuExtra: { type: "number", initial: 0 } },
      tables: [
        { key: "viec_an_phu", data: "jobs", label: "Công việc", origin: "user", columns: [
          { key: "job", label: "Việc", type: "text" }, { key: "gia_0912345678", label: "Đơn giá", type: "number", unit: "VND" }, { key: "phi_an_phu", label: "Phụ phí ăn uống", type: "number", unit: "VND" },
          { key: "cost", label: "Thành tiền", type: "number", unit: "VND", calculate: { op: "add", args: [{ field: "gia_0912345678" }, { field: "phi_an_phu" }] } },
          { key: "total", label: "Cộng thêm", type: "number", unit: "VND", calculate: { op: "add", args: [{ field: "cost" }, { input: "anPhuExtra" }] } },
        ], totals: [{ label: "Tổng", total: "sum", of: "cost" }] },
        { key: "stages", label: "Giai đoạn", origin: "user", columns: [
          { key: "job", label: "Việc", type: "text" },
          { key: "max", label: "Cao nhất", type: "number", unit: "VND", calculate: { total: "max", of: "cost", from: "viec_an_phu" } },
        ] },
      ],
      transforms: [{ name: "Tăng phí", table: "viec_an_phu", set: [{ field: "phi_an_phu", to: { op: "multiply", args: [{ field: "phi_an_phu" }, 2] } }] }],
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", rows: "viec_an_phu", feed: [{ op: "filter-equals", field: "job", key: "anPhuPick" }] }, { kind: "widget", widget: "canvas.table@1", rows: "stages" },
      ] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    const named = draft.body.words.filter((word) => word.path.endsWith("/key"));
    expect(named.map((word) => word.text)).toEqual(["gia_0912345678", "phi_an_phu"]);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Báo giá", words: named.map(({ path }, index) => ({ path, text: ["Giá", "Phí"][index] })) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const file = await exported(first, saved.body.toolId);
    expect(JSON.stringify(file)).not.toMatch(/an_?phu|0912345678/iu);
    expect(Object.keys(file.tool.composition.graph?.state ?? {})).toEqual(["state1", "state2"]);
    expect(column(file.tool.composition, "table-1", "total")?.calculate).toEqual({ op: "add", args: [{ field: "cost" }, { input: "state2" }] });
    const csv = "Việc,Giá (VND),Phí (VND)\nLát nền,50,1\nMái,70,2";
    const opened = await open(first, saved.body.toolId, {
      sources: [{ sourceId: "a", name: "viec.csv", text: csv }, { sourceId: "b", name: "giai-doan.csv", text: "Việc\nThô" }],
      bindings: file.tool.inputs.map(({ inputId, fields }) => ({ inputId, sourceId: fields.length > 1 ? "a" : "b" })),
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const [jobs, stages] = (await first.live(opened.body.instanceId)).tables;
    expect([jobs?.rows.map((row) => row.cells.cost), jobs?.totals[0]?.value, stages?.rows[0]?.cells.max]).toEqual([[51, 72], 123, 72]);
  });

  it("does not add an amount written into a formula to money in another currency", async () => {
    const instanceId = first.compose({
      title: "Vé xe", data: { trips: { rows: [{ seat: "A", fare: 100 }] } },
      tables: [{ key: "trips", label: "Trips", origin: "user", columns: [
        { key: "seat", label: "Seat", type: "text" }, { key: "fare", label: "Fare", type: "number", unit: "USD" },
        { key: "due", label: "Due", type: "number", unit: "USD", calculate: { op: "add", args: [{ field: "fare" }, 5] } },
      ], totals: [{ label: "All", total: "sum", of: "due" }] }],
      layout: { kind: "widget", widget: "canvas.table@1", rows: "trips" },
    });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Vé" });
    const sources = [{ sourceId: "file", name: "x.csv", text: "Seat,Fare (EUR)\nB,40" }];
    const fields = (convert: object) => [{ inputId: "data-1", sourceId: "file", fields: { fare: { column: "Fare (EUR)", convert } } }];
    const kept = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, { sources, bindings: fields({ how: "keep" }) });
    expect(kept.body).toMatchObject({ ready: false, problems: [expect.stringMatching(/“Due”.*USD.*tỷ giá.*EUR/u)], reasons: [{ kind: "own-amount", what: "Due", units: ["USD", "EUR"] }] });
    const opened = await open(first, saved.body.toolId, { sources, bindings: fields({ how: "rate", rate: 1.1 }) });
    expect((await first.live(opened.body.instanceId)).tables[0]?.totals[0]).toMatchObject({ value: 49 });
  });

  it("renames an option in the formulas that compare with it, and keeps the variant's units and tables", async () => {
    const instanceId = await editedQuote(first);
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const path = (text: string) => draft.body.words.find((word) => word.text === text)?.path ?? "";
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", {
      instanceId, name: "Báo giá", words: [{ path: path("Chờ duyệt"), text: "Mới" }, { path: path("Hủy"), text: "Bỏ" }], keepWords: [path("Đã chốt")],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const file = await exported(first, saved.body.toolId);
    expect(column(file.tool.composition, "items", "status")?.options).toEqual(["Mới", "Đã chốt", "Bỏ"]);
    expect(JSON.stringify(column(file.tool.composition, "items", "cost")?.calculate)).toContain('"Bỏ"');
    expect(JSON.stringify(file)).not.toContain("Hủy");
    const zonesEur = { ...ZONES, text: SECOND_ZONES_CSV.replace("(VND)", "(EUR)") };
    const euros = await first.call<SavedToolSummary>("POST", `/saved-tools/${saved.body.toolId}/variant`, {
      name: "Báo giá euro", sources: [{ ...ITEMS, text: SECOND_QUOTE_CSV.replace("(VND)", "(EUR)") }, zonesEur], bindings: [
        { ...both[0], fields: { price: { column: "Đơn giá (EUR)", convert: { how: "keep" } } } }, { ...both[1], fields: { fee: { column: "Phí (EUR)", convert: { how: "keep" } } } },
      ],
    });
    expect(euros.status, JSON.stringify(euros.body)).toBe(201);
    const inEuros = (await exported(first, euros.body.toolId)).tool;
    expect(inEuros.composition.data?.tables.flatMap((table) => table.columns.flatMap((entry) => entry.unit ?? []))).toEqual(["EUR", "EUR", "EUR"]);
    expect(JSON.stringify(inEuros)).not.toMatch(/Bàn tròn|Kho Quận/u);
    // A table the formulas need cannot be left out and leave the parts that use it standing.
    const variant = await first.call<SavedToolSummary>("POST", `/saved-tools/${saved.body.toolId}/variant`, { name: "Báo giá 2", sources: [ITEMS], bindings: [both[0], { inputId: "data-2", sourceId: null }] });
    expect(variant.status).toBe(409);
  });

  it("keeps a track, a relation between tables, a sketch and what no part can do, and names the pictures it leaves out", async () => {
    const [scenes, voice] = TABLE_EXAMPLE.props.tables;
    const instanceId = first.compose({
      title: TABLE_EXAMPLE.props.title, state: TABLE_EXAMPLE.props.state, transforms: TABLE_EXAMPLE.props.transforms, gaps: TABLE_EXAMPLE.props.gaps,
      data: { scenes: { rows: TABLE_EXAMPLE.data.scenes.rows.map((row) => ({ ...row, still: null, use: true })) }, voice: TABLE_EXAMPLE.data.voice },
      tables: [{ ...scenes, columns: [...scenes.columns, { key: "still", label: "Still", type: "picture" }, { key: "use", label: "Use", type: "boolean" }], roles: { ...scenes.roles, picture: "still", choose: { field: "use", mode: "many" } } }, voice],
      layout: { kind: "stack", children: [
        ...TABLE_EXAMPLE.props.layout.children,
        { kind: "widget", widget: "canvas.picks@1", rows: "scenes" },
        { kind: "widget", widget: "canvas.sketch@1", props: { title: "Draw it", prompt: "How should it move?", examples: ["Slow pan"] } },
      ] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    expect(draft.body.leftOut).toEqual([{ what: "Still", reason: "pictures" }]);
    expect(draft.body.words.map((word) => word.text)).toEqual(expect.arrayContaining(["Shorten every scene by 10%", "recorded for the scene as it was", "Export the shot plan and cut the film in your editor", "How should it move?", "Slow pan"]));
    // Example rows carry what the tool asks for, so the column it leaves out is not in them either.
    const sampled = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Shot plan with an example", sampleInputs: ["data-1"] });
    expect(sampled.status, JSON.stringify(sampled.body)).toBe(201);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Shot plan" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect(JSON.stringify(await exported(first, saved.body.toolId))).not.toMatch(/Opening|Welcome|"s1"|your message/u);
    const opened = await open(first, saved.body.toolId, {
      sources: [{ sourceId: "a", name: "scenes.csv", text: "id,scene,length (s),cost per second (USD)\na1,Night,3,10\na2,Dawn,5,20" }, { sourceId: "b", name: "voice.csv", text: "id,line,scene,start,duration\nx1,Hush,a2,3,4" }],
      bindings: [{ inputId: "data-1", sourceId: "a" }, { inputId: "data-2", sourceId: "b" }],
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { instanceId: next } = opened.body;
    const [plan, lines] = (await first.live(next)).tables;
    expect([plan?.totals[0]?.value, plan?.rows.map((row) => row.cells.start), lines?.rows[0]?.stale]).toEqual([130, [0, 3], []]);
    await first.edit(next, { kind: "set", table: "scenes", row: "a1", cells: { duration: 6 } });
    const moved = (await first.live(next)).tables;
    expect([moved[0]?.totals[0]?.value, moved[1]?.rows[0]?.stale[0]?.label]).toEqual([160, "recorded for the scene as it was"]);
  });
});

describe("a tool made from a list with controls over it", () => {
  const READING = {
    title: "Sách",
    data: { books: { rows: [
      { id: "b1", name: "Số đỏ", kind: "Tiểu thuyết", pages: 250, bought: "2026-03-01", price: 90000 },
      { id: "b2", name: "Dế Mèn", kind: "Thiếu nhi", pages: 180, bought: "2026-03-20", price: 60000 },
    ] } },
    state: { least: { type: "number", initial: 0 }, kind: { type: "string", initial: "" } },
    tables: [{ key: "books", label: "Sách", columns: [
      { key: "name", label: "Tên sách", type: "text" }, { key: "kind", label: "Thể loại", type: "text" }, { key: "pages", label: "Số trang", type: "number" },
      { key: "bought", label: "Ngày mua", type: "date" }, { key: "price", label: "Giá", type: "number", unit: "đ" },
    ], roles: { label: "name" }, totals: [{ label: "Tổng tiền", total: "sum", of: "price" }] }],
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.input@1", props: { kind: "slider", label: "Từ bao nhiêu trang", min: 0, max: 1000, step: 10 }, on: [{ event: "input.change", steps: [{ op: "select-field", key: "least", field: "value" }] }] },
      { kind: "widget", widget: "canvas.table@1", rows: { table: "books", fields: ["id", "name", "bought", "price"] }, feed: [{ op: "filter-range", field: "pages", key: "least", side: "from" }] },
      { kind: "widget", widget: "canvas.bar@1", rows: { table: "books", value: "price", group: "kind" }, props: { title: "Tiền theo thể loại" } },
    ] },
  };
  const keep = async (): Promise<string> => {
    const instanceId = first.compose(READING);
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Tủ sách", keepWords: draft.body.words.filter((word) => word.trace !== undefined).map((word) => word.path) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return saved.body.toolId;
  };
  const bind: SavedToolBinding[] = [{ inputId: "data-1", sourceId: "s" }];

  it("cannot do without the column a slider compares or a chart groups by", async () => {
    const toolId = await keep();
    const source = { sourceId: "s", name: "sach.csv", text: "Tên;Ngày mua;Giá\nTruyện Kiều;05/02/2026;1.234,56 đ\n" };
    const preview = await first.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, { sources: [source], bindings: bind });
    const required = preview.body.inputs[0]?.fields.filter((field) => field.required).map((field) => field.key);
    expect(required).toEqual(expect.arrayContaining(["name", "kind", "pages", "price"]));
    const opened = await open(first, toolId, { sources: [source], bindings: bind });
    expect(opened.status).not.toBe(201);
  });

  it("opens on renamed columns, days first and numbers with commas, and its slider and groups work on them", async () => {
    const toolId = await keep();
    const source = { sourceId: "s", name: "tu-sach.csv", text: "Tựa sách;Loại;Trang;Mua ngày;Giá tiền\nTruyện Kiều;Thơ;320;25/02/2026;1.234,56 đ\nChí Phèo;Truyện ngắn;120;05/02/2026;45.000 đ\nLão Hạc;Truyện ngắn;90;06/02/2026;35.000 đ\n" };
    const fields = { name: { column: "Tựa sách" }, kind: { column: "Loại" }, pages: { column: "Trang" }, bought: { column: "Mua ngày" }, price: { column: "Giá tiền" } };
    const opened = await open(first, toolId, { sources: [source], bindings: bind.map((binding) => ({ ...binding, fields })) });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const shown = await first.live(opened.body.instanceId);
    expect(Object.values(shown.document.tables)[0]?.map((row) => [row.cells.bought, row.cells.price])).toEqual([["2026-02-25", 1234.56], ["2026-02-05", 45000], ["2026-02-06", 35000]]);
    const section = (id: string) => shown.spec.sections.find((entry) => entry.definitionRef.id === id);
    const drawn = (id: string, values: Record<string, unknown>) => {
      const found = section(id);
      if (found?.rowsFrom === undefined) throw new Error(`no ${id}`);
      return projectPart({ sectionId: found.sectionId, definitionId: id, props: found.props, rows: found.rowsFrom }, shown.tables, shown.spec.graph, values as never, "vi").rows;
    };
    expect(drawn("canvas.bar@1", {})?.map((row) => [row.label, row["Giá"]])).toEqual([["Thơ", 1234.56], ["Truyện ngắn", 80000]]);
    // The names behind a tool's tables and controls are plain ones, so the slider's is read from the graph.
    const least = shown.spec.graph?.feed.find((feed) => feed.op === "filter-range")?.key ?? "";
    expect(drawn("canvas.table@1", { [least]: 100 })).toHaveLength(2);
    // The first rows had names of their own; these have none, and no column of invented ones is shown.
    expect(section("canvas.table@1")?.rowsFrom?.fields).toEqual(["name", "bought", "price"]);
  });

  it("asks for the names of rows only where other rows are found by them", async () => {
    const instanceId = first.compose({
      title: "Thói quen",
      data: {
        habits: { rows: [{ id: "doc", name: "Đọc sách" }, { id: "chay", name: "Chạy bộ" }] },
        log: { rows: [{ id: "l1", habit: "doc", minutes: 20 }, { id: "l2", habit: "chay", minutes: 30 }] },
        week: { rows: [{ name: "Tuần này" }] },
      },
      tables: [
        { key: "habits", label: "Thói quen", columns: [{ key: "name", label: "Tên" }, { key: "spent", label: "Số phút", type: "number", calculate: { total: "sum", of: "minutes", from: "log", matching: { theirs: "habit", mine: "id" } } }], roles: { label: "name" } },
        { key: "log", label: "Nhật ký", columns: [{ key: "habit", label: "Mã thói quen" }, { key: "minutes", label: "Phút", type: "number" }], roles: { label: "habit" } },
        { key: "week", label: "Cả tuần", columns: [{ key: "name", label: "Tuần" }, { key: "all", label: "Tổng phút", type: "number", calculate: { total: "sum", of: "minutes", from: "log" } }], roles: { label: "name" } },
      ],
      layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.table@1", rows: "habits" }, { kind: "widget", widget: "canvas.table@1", rows: "log" }, { kind: "widget", widget: "canvas.table@1", rows: "week" }] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Theo dõi", keepWords: draft.body.words.filter((word) => word.trace !== undefined).map((word) => word.path) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { body } = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, { sources: [], bindings: [] });
    const asked = Object.fromEntries(body.inputs.map((input) => [input.label, input.fields.filter((field) => field.required).map((field) => field.key)]));
    // The log says which habit it means by the habit's own name; nothing says which line of the log it means.
    expect(asked["Thói quen"]).toEqual(expect.arrayContaining(["id", "name"]));
    expect(asked["Nhật ký"]).toEqual(expect.arrayContaining(["habit", "minutes"]));
    expect(asked["Nhật ký"]).not.toContain("id");
  });

  it("asks for the names of rows a person picks to narrow another table", async () => {
    const instanceId = first.compose({
      title: "Phòng",
      data: {
        rooms: { rows: [{ id: "a", name: "Phòng khách" }, { id: "b", name: "Bếp" }] },
        things: { rows: [{ name: "Ghế", room: "a" }, { name: "Nồi", room: "b" }] },
      },
      tables: [
        { key: "rooms", label: "Phòng", columns: [{ key: "name", label: "Tên phòng" }], roles: { label: "name" } },
        { key: "things", label: "Đồ đạc", columns: [{ key: "name", label: "Món đồ" }, { key: "room", label: "Mã phòng" }], roles: { label: "name" } },
      ],
      state: { room: { type: "string-list", initial: [] } },
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.table@1", rows: "rooms", props: { selection: "single" }, on: [{ event: "row.select", steps: [{ op: "select-field", key: "room", field: "rowIds" }] }] },
        { kind: "widget", widget: "canvas.table@1", rows: "things", feed: [{ op: "filter-equals", field: "room", key: "room" }] },
      ] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Kiểm kê", keepWords: draft.body.words.filter((word) => word.trace !== undefined).map((word) => word.path) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { body } = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, { sources: [], bindings: [] });
    const asked = Object.fromEntries(body.inputs.map((input) => [input.label, input.fields.filter((field) => field.required).map((field) => field.key)]));
    expect(asked["Phòng"]).toContain("id");
    expect(asked["Đồ đạc"]).toEqual(expect.arrayContaining(["name", "room"]));
  });

  it("says how many rows it reads when a file holds more, and that a file has none", async () => {
    const toolId = await keep();
    const file = (rows: number) => `Tên,Giá,Đã mua\n${"Gạo,120000,không\n".repeat(rows)}`;
    const { body } = await first.call<SavedToolPreview>("POST", `/saved-tools/${toolId}/preview`, {
      sources: [{ sourceId: "s1", name: "nhiều.csv", text: file(5_000) }, { sourceId: "s2", name: "trống.csv", text: file(0) }], bindings: [],
    });
    expect(body.ready).toBe(false);
    expect(body.sources).toEqual([
      { sourceId: "s1", name: "nhiều.csv", rowCount: 0, columns: [], problem: "too-many-rows", limit: 500 },
      { sourceId: "s2", name: "trống.csv", rowCount: 0, columns: [], problem: "empty" },
    ]);
  });

  it("still opens one kept when a chart named words among its fields and ignored them", async () => {
    const toolId = await keep();
    const { db } = running[0]!.runtime;
    const document = JSON.parse(allRows<{ document: string }>(db, "SELECT document FROM saved_tool_versions")[0]!.document) as { composition: SurfaceCompositionSpec };
    const chart = document.composition.sections.find((entry) => entry.definitionRef.id === "canvas.bar@1")!;
    chart.rowsFrom = { tables: chart.rowsFrom!.tables, fields: ["name", "price"], value: "price" };
    db.prepare("INSERT INTO saved_tool_versions SELECT tool_id, 2, origin, from_version, name, schema_version, ?, created_at FROM saved_tool_versions WHERE tool_id = ?").run(JSON.stringify(document), toolId);
    db.prepare("UPDATE saved_tools SET current_version = 2 WHERE tool_id = ?").run(toolId);
    const source = { sourceId: "s", name: "sach.csv", text: "name;kind;pages;bought;price\nTruyện Kiều;Thơ;320;2026-02-25;50.000 đ\nChí Phèo;Truyện;120;2026-02-05;45.000 đ\n" };
    const opened = await open(first, toolId, { sources: [source], bindings: bind });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const shown = await first.live(opened.body.instanceId);
    const drawn = shown.spec.sections.find((entry) => entry.definitionRef.id === "canvas.bar@1")!;
    expect(projectPart({ sectionId: drawn.sectionId, definitionId: "canvas.bar@1", props: drawn.props, rows: drawn.rowsFrom! }, shown.tables, undefined, {}, "vi").rows)
      .toEqual([{ label: "Truyện Kiều", "Giá": 50000 }, { label: "Chí Phèo", "Giá": 45000 }]);
  });

  it("asks for a rate when a slider was set in another currency than the new rows", async () => {
    const [slider, table, chart] = READING.layout.children;
    const instanceId = first.compose({
      ...READING,
      state: { least: { type: "number", initial: 200 } },
      tables: [{ ...READING.tables[0]!, columns: READING.tables[0]!.columns.map((entry) => (entry.key === "price" ? { ...entry, unit: "USD" } : entry)) }],
      layout: { kind: "stack", children: [
        { ...slider, props: { kind: "slider", label: "Giá đến", min: 0, max: 200, step: 10 } }, { ...table, feed: [{ op: "filter-range", field: "price", key: "least", side: "to" }] }, chart,
      ] },
      data: { books: { rows: READING.data.books.rows.map((row) => ({ ...row, price: row.price / 1000 })) } },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Tủ sách", keepWords: draft.body.words.filter((word) => word.trace !== undefined).map((word) => word.path) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const sources = [{ sourceId: "s", name: "sach.csv", text: "name;kind;pages;bought;price\nTruyện Kiều;Thơ;320;2026-02-25;50.000 đ\nChí Phèo;Truyện;120;2026-02-05;1.250.000 đ\n" }];
    const priced = (convert: { how: "keep" } | { how: "rate"; rate: number }) => ({ sources, bindings: [{ inputId: "data-1", sourceId: "s", fields: { price: { column: "price", convert } } }] });
    // Kept in đồng, every row costs more than the 200 the slider ends at, and the table would open empty.
    const kept = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, priced({ how: "keep" }));
    expect([kept.body.ready, kept.body.problems]).toEqual([false, ['Bộ lọc khoảng của “Giá” tính bằng USD, nên cần tỷ giá cho số tiền bằng VND.']]);
    const rated = await first.call<SavedToolPreview>("POST", `/saved-tools/${saved.body.toolId}/preview`, priced({ how: "rate", rate: 0.00004 }));
    expect([rated.body.ready, rated.body.problems]).toEqual([true, []]);
  });

  it("keeps what a choice calls yes and no", async () => {
    const options = [{ value: "all", label: "Tất cả" }, { value: "true", label: "Đã trả tiền" }, { value: "false", label: "Còn nợ" }];
    const instanceId = first.compose({
      title: "Hóa đơn",
      data: { bills: { rows: [{ name: "Điện", paid: true }, { name: "Nước", paid: false }] } },
      state: { paid: { type: "string", initial: "" } },
      tables: [{ key: "bills", label: "Hóa đơn", columns: [{ key: "name", label: "Tên", type: "text" }, { key: "paid", label: "Đã trả", type: "boolean" }], roles: { label: "name" } }],
      layout: { kind: "stack", children: [
        { kind: "widget", widget: "canvas.choice@1", props: { kind: "radio", label: "Xem", options }, on: [{ event: "choice.change", steps: [{ op: "map-field", key: "paid", field: "value", map: { all: "", true: "true", false: "false" } }] }] },
        { kind: "widget", widget: "canvas.table@1", rows: "bills", feed: [{ op: "filter-equals", field: "paid", key: "paid" }] },
      ] },
    });
    const draft = await first.call<SavedToolDraft>("POST", "/saved-tools/draft", { instanceId });
    const saved = await first.call<SavedToolSummary>("POST", "/saved-tools", { instanceId, name: "Hóa đơn", keepWords: draft.body.words.filter((word) => word.trace !== undefined).map((word) => word.path) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const opened = await open(first, saved.body.toolId, { sources: [{ sourceId: "s", name: "m.csv", text: "name,paid\nGas,có\nNet,không\n" }], bindings: bind });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { spec } = await first.live(opened.body.instanceId);
    expect(spec.sections.find((entry) => entry.definitionRef.id === "canvas.choice@1")?.props.options).toEqual(options);
    expect(spec.graph?.on[0]?.steps[0]).toMatchObject({ op: "map-field", map: { all: "", true: "true", false: "false" } });
  });
});
