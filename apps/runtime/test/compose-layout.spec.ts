import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type ConversationId,
  type Instant,
  type Principal,
  LAYOUT_COMPOSITION_SCHEMA_VERSION,
  MAP_ID,
  MAX_LAYOUT_DEPTH,
  MAX_MAP_VERTICES,
  SECTION_TEXT_LIMIT,
} from "@clarkcant/contracts";
import type { ModelTurnEvent } from "@clarkcant/core";
import { FakePiAdapter, type WorkerEvent } from "@clarkcant/pi-adapter";
import {
  type Database,
  appendMessage,
  findBundleForMessage,
  findCompositionByInstance,
  findCompositionByMessage,
  getPresentationBundle,
  insertAttachment,
  insertLocalImage,
  tombstonePresentationBundle,
} from "@clarkcant/storage";
import { definitionDigest } from "@clarkcant/widget-host";

import { writeBlob } from "../src/blobs.ts";
import { type ComposeDeps, rowsBySlotOf } from "../src/compose-mini-app.ts";
import { compileLayout, composeLayout } from "../src/compose-layout.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { publishMiniAppData, resolveLiveSections } from "../src/mini-app-data.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { bootNodeServices, buildTimeline, type NodeServices } from "../src/services.ts";
import { buildViewCatalog } from "../src/view-catalog.ts";

/**
 * A surface the model arranges as a tree.
 *
 * What matters is that the tree adds arrangement and nothing else: every leaf is checked the way a template's region
 * is, a tree the host cannot honour is refused with the reason before anything is written, and history draws the tree
 * from the bundle it was stored in.
 */

const AT = "2026-09-29T05:00:00.000Z" as Instant;
const CONVERSATION = "conv_layout";
const PRINCIPAL = "prin_owner" as never;

let dir: string;
let services: NodeServices;
let compose: ComposeDeps;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-layout-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  compose = services.compose;
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
    .run(CONVERSATION, services.runtime.identity.nodeId, AT, AT);
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

function db(): Database {
  return services.runtime.db;
}

const leaf = (widget: string, props: Record<string, unknown> = {}, label?: string): Record<string, unknown> => ({
  kind: "widget",
  widget,
  props,
  ...(label === undefined ? {} : { label }),
});

/**
 * A dashboard tree whose card holds the period selector beside a searchable table, so it also shows a region that binds
 * its own action keeping that binding inside a tree. The issue's exact tree, with the search box, is compiled in
 * `input-primitives.spec.ts`.
 */
const DASHBOARD = {
  kind: "grid",
  columns: 3,
  children: [
    leaf("canvas.metrics@1", { title: "Việc trong kỳ" }),
    leaf("canvas.metrics@1", { title: "Nhịp làm việc" }),
    { kind: "card", label: "Chi tiết theo ngày", children: [leaf("canvas.filter@1"), leaf("canvas.table@1", { searchable: true })] },
  ],
};

function compile(proposal: unknown, imageRef?: { imageId: string; altText: string }) {
  const published = publishMiniAppData(
    { db: db(), nodeId: services.runtime.identity.nodeId, dataDir: dir, now: () => AT, newId: compose.newId },
    { principalId: PRINCIPAL, period: "week", timezone: "UTC" },
  );
  return compileLayout({
    proposal,
    registry: compose.registry,
    rowsBySlot: rowsBySlotOf(published),
    initialState: { period: "week", timezone: "UTC" },
    pictureRefs: published.pictureRefs,
    ...(imageRef === undefined ? {} : { imageRef }),
  });
}

function problemsOf(proposal: unknown, imageRef?: { imageId: string; altText: string }): string {
  const result = compile(proposal, imageRef);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.problems.join(" | ");
}

describe("compiling a proposed layout", () => {
  it("compiles a grid of two metric tiles and a card holding a filter and a table, with no template for it", () => {
    const result = compile(DASHBOARD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.sections.map((section) => section.sectionId)).toEqual(["metrics-1", "metrics-2", "filter-1", "table-1"]);
    expect(result.layout).toEqual({
      kind: "grid",
      columns: 3,
      children: [
        { kind: "widget", sectionId: "metrics-1" },
        { kind: "widget", sectionId: "metrics-2" },
        { kind: "card", label: "Chi tiết theo ngày", children: [{ kind: "widget", sectionId: "filter-1" }, { kind: "widget", sectionId: "table-1" }] },
      ],
    });
    // Each leaf is pinned to the digest the catalog holds now, like a template's region.
    for (const section of result.sections) {
      const entry = compose.registry.get(section.definitionRef.id);
      expect(entry).toBeDefined();
      if (entry !== undefined) expect(section.definitionRef.digest).toBe(definitionDigest(entry.definition));
    }
    // The model's title is kept; the data a tile reads is the host's.
    expect(result.sections[0]?.props).toMatchObject({ title: "Việc trong kỳ", datasetRef: "inline:metrics:week" });
    expect(result.sections[3]?.props).toMatchObject({ searchable: true, datasetRef: "inline:table:week", title: "Bảng số liệu" });
    expect(result.textAlternative).toContain("Chi tiết theo ngày:");
  });

  it.each(["canvas.metrics@1", "canvas.calendar@1"])("refuses an explicit source on %s even without top-level data", (widget) => {
    expect(problemsOf(leaf(widget, { datasetRef: "inline:someone-else" }))).toContain("props.datasetRef");
  });

  it("refuses a tree past the bounds, before reading any of it", () => {
    let deep: Record<string, unknown> = leaf("canvas.metrics@1");
    for (let level = 0; level < MAX_LAYOUT_DEPTH; level += 1) deep = { kind: "stack", children: [deep] };
    expect(problemsOf(deep)).toContain(`more than ${String(MAX_LAYOUT_DEPTH)} levels deep`);

    const crowded = { kind: "stack", children: Array.from({ length: 4 }, () => ({ kind: "row", children: Array.from({ length: 12 }, () => ({ kind: "divider" })) })) };
    expect(problemsOf(crowded)).toContain("more than 40 nodes");

    const many = { kind: "stack", children: [{ kind: "row", children: Array.from({ length: 7 }, () => leaf("canvas.metrics@1")) }, { kind: "row", children: Array.from({ length: 6 }, () => leaf("canvas.metrics@1")) }] };
    expect(problemsOf(many)).toContain("places 13 widgets; at most 12");
  });

  it("refuses a widget this node does not hold, or one that cannot be a leaf, and says which", () => {
    expect(problemsOf({ kind: "grid", children: [leaf("canvas.metrics@1"), leaf("canvas.sparkle@1")] })).toContain(
      'layout.2 names "canvas.sparkle@1", which is not a widget this node\'s catalog holds',
    );
    expect(problemsOf(leaf("canvas.overview@1"))).toContain("names the container");
    expect(problemsOf(leaf("canvas.action@1"))).toContain("a button is placed with its own show_view");
    expect(problemsOf(leaf("canvas.video@1", { videoRef: "video_x", alt: "A clip" }))).toContain("placed with its own show_view");
  });

  it("refuses a field a node does not have, rather than dropping it", () => {
    expect(problemsOf({ kind: "card", label: "x", children: [leaf("canvas.metrics@1")], onClick: "run()" })).toContain(
      "fields a card does not have: onClick",
    );
    expect(problemsOf({ kind: "iframe", children: [] })).toContain('kind "iframe"');
    expect(problemsOf({ kind: "widget", widget: "canvas.metrics@1", url: "https://example.test" })).toContain("url");
  });

  it("holds containers to their rules and leaves to their schemas", () => {
    expect(problemsOf({ kind: "tabs", children: [leaf("canvas.metrics@1"), leaf("canvas.filter@1")] })).toContain("tab 1 needs a label");
    expect(problemsOf({ kind: "split", children: [leaf("canvas.metrics@1"), leaf("canvas.filter@1"), leaf("canvas.line@1")] })).toContain(
      "a split has two",
    );
    expect(problemsOf(leaf("canvas.table@1", { pageSize: 1000 }))).toContain("do not fit its schema");
    expect(problemsOf(leaf("canvas.image@1"))).toContain("no imported image on this node");
  });
});

describe("placing a map in a layout", () => {
  const point = { id: "hanoi", label: "Hà Nội", geometry: { type: "Point", coordinates: [105.8342, 21.0278] } };

  it("keeps the features and a bounded, readable alternative in history without adding actions", () => {
    const features = Array.from({ length: 50 }, (_, index) => ({ ...point, id: `place-${String(index)}` }));
    const props = { title: "Places", features };
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_map",
      principalId: PRINCIPAL,
      intent: "",
      layout: leaf(MAP_ID, props),
    });
    expect(outcome).toMatchObject({ ok: true });
    const bundle = findBundleForMessage(db(), "msg_map", PRINCIPAL);
    expect(bundle?.composition.actions).toEqual([]);
    const section = bundle?.sections[0];
    expect(section).toMatchObject({ sectionId: "map-1", slot: "map", definitionRef: { id: MAP_ID }, props, dataRefs: [] });
    expect(section?.textAlternative).toContain("Places:\n- Hà Nội (point) — lat 21.0278, lon 105.8342");
    expect(section?.textAlternative).toContain("… (shortened)");
    expect(section?.textAlternative.length).toBeLessThanOrEqual(SECTION_TEXT_LIMIT);
  });

  it("refuses invalid geometry, ambiguous feature ids and URLs even in otherwise valid text fields", () => {
    const invalid = { ...point, geometry: { type: "Point", coordinates: [181, 21] } };
    const line = { ...point, geometry: { type: "LineString", coordinates: Array.from({ length: MAX_MAP_VERTICES + 1 }, () => [105, 21]) } };
    expect(problemsOf(leaf(MAP_ID, { features: [invalid] }))).toContain("longitude");
    expect(problemsOf(leaf(MAP_ID, { features: [line] }))).toContain(`at most ${String(MAX_MAP_VERTICES)} positions`);
    expect(problemsOf(leaf(MAP_ID, { features: [point, point] }))).toContain("feature ids repeat");
    expect(problemsOf(leaf(MAP_ID, { features: [point], tileUrl: "https://tiles.example/" }))).toContain("tileUrl");
    expect(problemsOf(leaf(MAP_ID, { features: [{ ...point, description: "https://example.test/" }] }))).toContain("map props carry no URLs");
  });
});

describe("placing the person's pictures in a layout", () => {
  /** Imported pictures, oldest first, so the newest is the last one named here. */
  function importPictures(count: number, descriptions: string[] = [], ownerPrincipalId: string = PRINCIPAL): string[] {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const imageId = `image_layout_${ownerPrincipalId}_${String(index).padStart(2, "0")}`;
      insertLocalImage(db(), {
        imageId,
        ownerPrincipalId,
        nodeId: services.runtime.identity.nodeId,
        artifactId: `art_${imageId}`,
        mimeType: "image/png",
        byteSize: 68,
        width: 1,
        height: 1,
        digest: `sha256:${imageId}`,
        altText: descriptions[index] ?? `Picture ${String(index)}`,
        blobPath: `unused-${imageId}`,
        createdAt: new Date(Date.parse(AT) + index * 1000).toISOString() as Instant,
      });
      ids.push(imageId);
    }
    return ids;
  }

  it("lists a gallery and a carousel among the widgets a leaf may name, and still not a video", () => {
    const named = compose.registry.entries().map((entry) => entry.definition.id);
    expect(named).toContain("canvas.gallery@1");
    const result = compile(leaf("canvas.video@1", { videoRef: "video_x", alt: "A clip" }));
    expect(result.ok).toBe(false);
  });

  it("fills a gallery and a carousel with the node's own pictures, newest first, cut to what each holds", () => {
    const ids = importPictures(30);
    const newestFirst = [...ids].reverse();
    const result = compile({
      kind: "stack",
      children: [
        // A model names a title; which pictures, and what they say, is the node's.
        leaf("canvas.gallery@1", { title: "Ảnh của tôi", imageRefs: ["image_someone_else"], alts: ["Not mine"] }),
        leaf("canvas.carousel@1"),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [gallery, carousel] = result.sections;
    expect(gallery?.sectionId).toBe("pictures-1");
    expect(gallery?.slot).toBe("pictures");
    expect(gallery?.props).toMatchObject({ title: "Ảnh của tôi", imageRefs: newestFirst, alts: newestFirst.map((id) => `Picture ${String(Number(id.slice(-2)))}`) });
    expect(gallery?.props.imageRefs).not.toContain("image_someone_else");
    // A carousel holds at most 24; it shows the newest 24 rather than being refused.
    expect(carousel?.sectionId).toBe("pictures-2");
    expect(carousel?.props.imageRefs).toEqual(newestFirst.slice(0, 24));
    // What history and a screen reader are told names only the pictures the carousel holds.
    expect(carousel?.rows).toHaveLength(24);
    expect(carousel?.textAlternative).toContain("Picture 6");
    expect(carousel?.textAlternative).not.toContain("Picture 5");
    expect(gallery?.rows).toHaveLength(30);
    expect(gallery?.textAlternative).toContain("Hình ảnh đã nhập: Picture 29; Picture 28");
  });

  it("stores each leaf's chosen imports in order, including pictures older than the carousel's default set", async () => {
    const ids = importPictures(30, ["Cầu tàu", "Đồng lúa", "Hải đăng"]);
    const overview = buildViewCatalog(services.conductor, compose).find((view) => view.id === "canvas.overview@1");
    if (overview === undefined) throw new Error("no composed view");
    const pick = { op: "map-field", key: "place", field: "selectedIndex", map: { "0": "pier", "1": "lighthouse" } };
    const layout = {
      kind: "stack",
      children: [
        {
          ...leaf("canvas.carousel@1", { title: "Bờ biển", imageRefs: ["image_someone_else"], alts: ["Wrong"] }),
          pictureAlts: ["Cầu tàu", "Hải đăng"],
          on: [{ event: "media.select", steps: [pick] }],
        },
        { ...leaf("canvas.gallery@1"), pictureAlts: ["Đồng lúa"] },
      ],
    };
    await overview.build({
      props: { layout, state: { place: { type: "string", initial: "" } } },
      caption: "",
      at: AT,
      principal: { principalId: PRINCIPAL, kind: "user", nodeId: services.runtime.identity.nodeId as never },
      messageId: "msg_chosen_pictures",
      conversationId: CONVERSATION,
    });
    const bundle = findBundleForMessage(db(), "msg_chosen_pictures", PRINCIPAL);
    expect(bundle?.sections[0]?.props).toEqual({ title: "Bờ biển", imageRefs: [ids[0], ids[2]], alts: ["Cầu tàu", "Hải đăng"] });
    expect(bundle?.sections[0]?.rows).toEqual([{ imageId: ids[0], altText: "Cầu tàu" }, { imageId: ids[2], altText: "Hải đăng" }]);
    expect(bundle?.sections[0]?.textAlternative).toBe("Hình ảnh đã nhập: Cầu tàu; Hải đăng");
    expect(bundle?.sections[1]?.props).toEqual({ imageRefs: [ids[1]], alts: ["Đồng lúa"] });
    expect(bundle?.sections[1]?.rows).toEqual([{ imageId: ids[1], altText: "Đồng lúa" }]);
    expect(bundle?.sections[1]?.textAlternative).toBe("Hình ảnh đã nhập: Đồng lúa");
    expect(bundle?.composition.graph?.on).toEqual([{ sectionId: "pictures-1", event: "media.select", steps: [pick] }]);
    expect(JSON.stringify(bundle)).not.toContain("pictureAlts");
  });

  it("refuses invalid, missing or ambiguous choices without substituting recent pictures", () => {
    const ids = importPictures(49, ["Outside the published set", "Harbor", "Harbor"]);
    const gallery = (pictureAlts: unknown) => ({ ...leaf("canvas.gallery@1"), pictureAlts });
    for (const invalid of [null, "Picture 3", [], [" "], [3], [ids[3]], ["picture 3"], ["Picture 3", "Missing"], ["Outside the published set"]]) {
      expect(problemsOf(gallery(invalid))).toContain("pictureAlts");
    }
    expect(problemsOf(gallery(["Harbor"]))).toContain("ambiguous");
    expect(problemsOf(gallery(["Picture 3", "Picture 3"]))).toContain("repeat");
    expect(problemsOf({ ...leaf("canvas.metrics@1"), pictureAlts: ["Picture 3"] })).toContain("gallery or carousel");
    const many = Array.from({ length: 49 }, (_, index) => `Picture ${String(index)}`);
    expect(problemsOf(gallery(many))).toContain("48");
    expect(problemsOf({ ...leaf("canvas.carousel@1"), pictureAlts: many.slice(3, 28) })).toContain("24");
  });

  it("only matches the requesting person's descriptions and keeps no partial layout on a miss", () => {
    const [own] = importPictures(1, ["Station"]);
    importPictures(2, ["Station", "Beach"], "prin_other");
    const gallery = { ...leaf("canvas.gallery@1"), pictureAlts: ["Station"] };
    const result = compile(gallery);
    expect(result).toMatchObject({ ok: true, sections: [{ props: { imageRefs: [own] } }] });
    const outcome = composeLayout(compose, {
      principalId: PRINCIPAL,
      conversationId: CONVERSATION,
      messageId: "msg_other_picture",
      intent: "",
      layout: { kind: "stack", children: [gallery, { ...gallery, pictureAlts: ["Beach"] }] },
    });
    expect(outcome).toMatchObject({ ok: false, code: "COMPILE_FAILED", problems: [expect.stringContaining("layout.2 pictureAlts[0]")] });
    expect(findCompositionByMessage(db(), "msg_other_picture", PRINCIPAL)).toBeUndefined();
    expect(findBundleForMessage(db(), "msg_other_picture", PRINCIPAL)).toBeUndefined();
  });

  it("refuses a gallery or carousel when the node holds no picture to show", () => {
    expect(problemsOf(leaf("canvas.gallery@1"))).toContain("asks for pictures, and there is no imported image on this node to show");
    expect(problemsOf(leaf("canvas.carousel@1"))).toContain("asks for pictures");
  });
});

describe("placing what the model wrote and a file this conversation holds", () => {
  const CODE_LEAF = leaf("canvas.code@1", { path: "src/add.ts", language: "ts", code: "export const add = (a: number, b: number) => a + b;" });
  const DIFF_LEAF = leaf("canvas.diff@1", {
    files: [{ path: "src/add.ts", hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "remove", text: "old line" }, { kind: "add", text: "new line" }] }] }],
  });
  const TREE_LEAF = leaf("canvas.tree@1", { title: "Folders", nodes: [{ id: "src", label: "src", children: [{ id: "add", label: "add.ts" }] }] });
  const SALES = { name: "sales", columns: ["month", "revenue", "cost"], rows: [{ month: "Jan", revenue: 10, cost: 4 }, { month: "Feb", revenue: 14, cost: 6 }] };

  function store(layout: unknown, messageId: string, statedDatasets?: { name: string; columns: string[]; rows: Record<string, unknown>[] }[]) {
    return composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId,
      principalId: PRINCIPAL,
      intent: "",
      layout,
      ...(statedDatasets === undefined ? {} : { statedDatasets: statedDatasets as never }),
    });
  }

  function attach(attachmentId: string, text: string, conversationId = CONVERSATION): void {
    const bytes = new TextEncoder().encode(text);
    const blob = writeBlob({ dataDir: dir, bytes, extension: "txt" });
    insertAttachment(db(), {
      attachmentId,
      principalId: PRINCIPAL,
      conversationId,
      filename: "notes.txt",
      mime: "text/plain",
      kind: "text",
      sizeBytes: bytes.byteLength,
      sha256: blob.digest,
      blobPath: blob.blobPath,
      createdAt: AT,
    } as never);
  }

  it("places code, a diff, a tree and a diagram beside each other, each with its own words", () => {
    const diagram = leaf("canvas.diagram@1", { layout: "tree", mermaid: "flowchart TB\n  Start[Start here] --> Done[All done]" });
    const outcome = store({ kind: "grid", columns: 2, children: [CODE_LEAF, DIFF_LEAF, TREE_LEAF, diagram] }, "msg_content");
    expect(outcome).toMatchObject({ ok: true });
    const bundle = findBundleForMessage(db(), "msg_content", PRINCIPAL);
    expect(bundle?.sections.map((section) => [section.sectionId, section.slot])).toEqual([
      ["code-1", "code"],
      ["diff-1", "diff"],
      ["tree-1", "tree"],
      ["diagram-1", "diagram"],
    ]);
    const text = bundle?.sections.map((section) => section.textAlternative) ?? [];
    expect(text[0]).toContain("export const add");
    expect(text[1]).toContain("+new line");
    expect(text[2]).toContain("add.ts");
    expect(text[3]).toContain("Start here");
    // The mermaid the model wrote is read by the node; only the nodes and edges it found are stored.
    expect(bundle?.sections[3]?.props).not.toHaveProperty("mermaid");
    expect(bundle?.sections[3]?.props).toMatchObject({ layout: "tree", nodes: expect.arrayContaining([expect.objectContaining({ label: "Start here" })]) });
    // A content part acts through no binding of its own.
    expect(bundle?.composition.actions).toEqual([]);
  });

  it("lets a tree and a diagram selection write the surface's state", () => {
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_pick",
      principalId: PRINCIPAL,
      intent: "",
      state: { picked: { type: "string", initial: "" } },
      layout: { kind: "row", children: [{ ...TREE_LEAF, on: [{ event: "tree.select", steps: [{ op: "select-field", key: "picked", field: "selectedId" }] }] }] },
    });
    expect(outcome).toMatchObject({ ok: true });
    expect(findCompositionByMessage(db(), "msg_pick", PRINCIPAL)?.actions.map((action) => action.sectionId)).toEqual(["tree-1"]);
  });

  it("draws area and scatter charts from the rows this turn stated, and reads them back live", () => {
    const outcome = store(
      {
        kind: "stack",
        children: [
          leaf("canvas.area@1", { datasetRef: "sales", x: "month", y: ["revenue", "cost"] }),
          leaf("canvas.scatter@1", { datasetRef: "sales", x: "cost", y: ["revenue"] }),
        ],
      },
      "msg_xy",
      [SALES],
    );
    expect(outcome).toMatchObject({ ok: true });
    const composition = findCompositionByMessage(db(), "msg_xy", PRINCIPAL);
    if (composition === undefined) throw new Error("nothing stored");
    expect(composition.sections.map((section) => section.slot)).toEqual(["area", "scatter"]);
    expect(composition.sections[0]?.dataRefs[0]).toMatch(/^stated_/u);
    expect(composition.sections[0]?.textAlternative).toContain("revenue");
    const live = resolveLiveSections(compose, { principalId: PRINCIPAL, composition, state: {} });
    expect(live.sections.map((section) => section.rows)).toEqual([SALES.rows, SALES.rows]);
    expect(live.availability).toMatchObject({ "area-1": "cached", "scatter-1": "cached" });
  });

  it("refuses an area chart with no stated rows, or a field its rows do not have", () => {
    const missing = store(leaf("canvas.area@1", { datasetRef: "sales", x: "month", y: ["revenue"] }), "msg_no_rows");
    expect(missing).toMatchObject({ ok: false });
    expect(missing.ok ? "" : (missing.problems ?? []).join(" ")).toContain("naming a dataset in this call's top-level data");
    const wrong = store(leaf("canvas.area@1", { datasetRef: "sales", x: "month", y: ["profit"] }), "msg_wrong_field", [SALES]);
    expect(wrong.ok ? "" : (wrong.problems ?? []).join(" ")).toContain("profit");
  });

  it("pages a text file this conversation holds into a document part", () => {
    attach("att_notes", "Alpha line\nBravo line");
    const outcome = store(leaf("canvas.document@1", { attachmentId: "att_notes", title: "My notes" }), "msg_document");
    expect(outcome).toMatchObject({ ok: true });
    const section = findBundleForMessage(db(), "msg_document", PRINCIPAL)?.sections[0];
    expect(section).toMatchObject({ slot: "document", props: { title: "My notes", documentRef: "attachment:att_notes", name: "notes.txt", pages: ["Alpha line\nBravo line"] } });
    expect(section?.props).not.toHaveProperty("attachmentId");
    expect(section?.textAlternative).toContain("notes.txt");
    expect(section?.textAlternative).toContain("Alpha line");
  });

  it("refuses a document from another conversation, or pages the model wrote itself", () => {
    services.runtime.db
      .prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
      .run("conv_other", services.runtime.identity.nodeId, AT, AT);
    attach("att_elsewhere", "Not here", "conv_other");
    const elsewhere = store(leaf("canvas.document@1", { attachmentId: "att_elsewhere" }), "msg_elsewhere");
    expect(elsewhere.ok ? "" : (elsewhere.problems ?? []).join(" ")).toContain("there is no file with that attachmentId");
    const written = store(leaf("canvas.document@1", { pages: ["made up"], name: "fake.txt" }), "msg_written");
    expect(written.ok ? "" : (written.problems ?? []).join(" ")).toContain("not something a model sets");
  });

  it("still refuses a board, whose moves need a widget of its own", () => {
    const outcome = store(leaf("canvas.board@1", { columns: [] }), "msg_board");
    expect(outcome.ok ? "" : (outcome.problems ?? []).join(" ")).toContain("place it with its own show_view");
  });
});

describe("storing a proposed layout", () => {
  const COUNTS = {
    widget_instances: "SELECT COUNT(*) AS n FROM widget_instances",
    surface_compositions: "SELECT COUNT(*) AS n FROM surface_compositions",
    presentation_bundles: "SELECT COUNT(*) AS n FROM presentation_bundles",
  } as const;
  const count = (table: keyof typeof COUNTS): number => Number((db().prepare(COUNTS[table]).get() as { n: number }).n);

  it("stores a version 2 spec with the tree, in the bundle history reads", () => {
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_layout",
      principalId: PRINCIPAL,
      intent: "",
      layout: DASHBOARD,
      title: "Bảng điều khiển",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.templateId).toBe("layout");
    expect(outcome.selectorMode).toBe("explicit");

    const spec = findCompositionByMessage(db(), "msg_layout", PRINCIPAL);
    expect(spec?.schemaVersion).toBe(LAYOUT_COMPOSITION_SCHEMA_VERSION);
    expect(spec?.layout?.kind).toBe("grid");
    const bundle = findBundleForMessage(db(), "msg_layout", PRINCIPAL);
    expect(bundle?.composition.layout).toEqual(spec?.layout);
    expect(bundle?.sections.map((section) => section.sectionId)).toEqual(["metrics-1", "metrics-2", "filter-1", "table-1"]);
    // The filter still acts: its binding is its own, named by its section.
    expect(spec?.actions.map((action) => action.sectionId)).toEqual(["filter-1"]);

    const again = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_layout",
      principalId: PRINCIPAL,
      intent: "",
      layout: DASHBOARD,
    });
    expect(again.ok && again.compositionId).toBe(outcome.compositionId);
    expect(count("surface_compositions")).toBe(1);
  });

  it("recovers a layout without a tool receipt beside an older list, and respects removal of its bundle", async () => {
    const messageId = "msg_legacy";
    const list = buildViewCatalog(services.conductor).find((view) => view.id === "canvas.list@1");
    if (list === undefined) throw new Error("no list view");
    await list.build({
      conversationId: CONVERSATION,
      messageId,
      principal: { principalId: PRINCIPAL, kind: "user", nodeId: services.runtime.identity.nodeId } as Principal,
      props: { items: [{ id: "a", title: "A" }] },
      at: AT,
      caption: "",
    });
    const request = { conversationId: CONVERSATION, messageId, principalId: PRINCIPAL, intent: "", layout: DASHBOARD };
    const first = composeLayout(compose, request);
    if (!first.ok) throw new Error(first.message);
    expect(composeLayout(compose, request)).toEqual(first);
    expect(tombstonePresentationBundle(db(), first.bundleId, "source removed", AT)).toBe(true);
    expect(composeLayout(compose, request)).toMatchObject({ ok: false, code: "PERSIST_FAILED" });
    expect(count("surface_compositions")).toBe(1);
    expect(count("presentation_bundles")).toBe(1);
  });

  it("gives each filter in a tree its own binding", () => {
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_two_filters",
      principalId: PRINCIPAL,
      intent: "",
      layout: { kind: "split", children: [leaf("canvas.filter@1"), leaf("canvas.filter@1")] },
    });
    expect(outcome.ok).toBe(true);
    const spec = findCompositionByMessage(db(), "msg_two_filters", PRINCIPAL);
    expect(spec?.actions.map((action) => action.sectionId)).toEqual(["filter-1", "filter-2"]);
  });

  it("writes nothing for a tree it refuses", () => {
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_refused",
      principalId: PRINCIPAL,
      intent: "",
      layout: { kind: "grid", children: [leaf("canvas.sparkle@1")] },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("COMPILE_FAILED");
    expect(count("widget_instances")).toBe(0);
    expect(count("surface_compositions")).toBe(0);
    expect(count("presentation_bundles")).toBe(0);
  });

  it("writes nothing when the turn was cancelled", () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_cancelled",
      principalId: PRINCIPAL,
      intent: "",
      layout: DASHBOARD,
      signal: controller.signal,
    });
    expect(outcome.ok === false && outcome.code).toBe("CANCELLED");
    expect(count("surface_compositions")).toBe(0);
  });
});

describe("a model proposing a layout through show_view", () => {
  async function runViews(messageId: string, adapter: FakePiAdapter, events: ModelTurnEvent[] = []) {
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    const principal = { kind: "user", principalId: ownerPrincipalId, nodeId } as Principal;
    const turn = await createModelTurn({
      env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" },
      cwd: dir,
      adapter,
      fallbackModels: async () => [{ provider: "other-provider", id: "other-model" }],
      views: () => buildViewCatalog(services.conductor, compose),
    });
    if (turn === undefined) throw new Error("no model turn");
    try {
      const reply = await turn.answer({
        conversationId: CONVERSATION as ConversationId, messageId, principal, text: "Show the views",
        onEvent: (event) => events.push(event),
      });
      return reply.segments.flatMap((segment) => segment.kind === "block" ? [segment.block] : []);
    } finally {
      await turn.dispose();
    }
  }

  function showViews(messageId: string, calls: Record<string, unknown>[]) {
    return runViews(messageId, new FakePiAdapter({ script: [{ callTools: calls.map((params) => ({ name: "show_view", params })) }] }));
  }

  const table = leaf("canvas.table@1");
  const map = leaf(MAP_ID, {
    features: [{ id: "hanoi", label: "Hà Nội", geometry: { type: "Point", coordinates: [105.8342, 21.0278] } }],
  });
  const showLayout = (layout: Record<string, unknown>, toolCallId?: string) => ({
    name: "show_view", params: { view: "canvas.overview@1", props: { layout } },
    ...(toolCallId === undefined ? {} : { toolCallId }),
  });

  it.each([undefined, "call-1"])("isolates a fallback's map from a refused provider's table (SDK call ID %s)", async (sdkId) => {
    class RefuseAfterView extends FakePiAdapter {
      listener?: (event: WorkerEvent) => void;
      refused = false;

      override subscribe(sessionId: string, listener: (event: WorkerEvent) => void) {
        this.listener = listener;
        return super.subscribe(sessionId, listener);
      }

      override async prompt(sessionId: string, text: string) {
        if (this.refused) return super.prompt(sessionId, text);
        this.refused = true;
        await this.callToolResult(sessionId, "show_view", showLayout(table).params, sdkId);
        const message = "provider unavailable after displaying the table";
        this.listener?.({ type: "error", sessionId, message });
        throw new Error(message);
      }
    }
    const adapter = new RefuseAfterView({ script: [{ callTool: showLayout(map, sdkId) }] });
    const events: ModelTurnEvent[] = [];
    const blocks = await runViews("msg_fallback", adapter, events);
    const surface = blocks.find((block) => block.type === "surface");
    const { ownerPrincipalId } = services.runtime.identity;
    const spec = findCompositionByInstance(db(), surface!.snapshot.instanceId!, ownerPrincipalId);
    expect(spec?.sections[0]?.definitionRef.id).toBe(MAP_ID);
    const starts = events.filter((event) => event.type === "tool-start").map((event) => event.toolCallId);
    const ends = events.filter((event) => event.type === "tool-end");
    expect(new Set(starts).size).toBe(2);
    expect(ends[0]?.result).toContain("Shown: canvas.overview@1");
    expect(ends.map((event) => event.toolCallId)).toEqual(starts);
    expect(blocks.find((block) => block.type === "tool-activity")?.toolCallId).toBe(starts[1]);
  });

  it("keeps separate captures when a provider reuses its first call ID across responses", async () => {
    const calls = [showLayout(table, "toolcall-0"), showLayout(map, "toolcall-0"), showLayout(table, "toolcall-0")];
    const run = (callTools: typeof calls) => runViews("msg_reused", new FakePiAdapter({ script: [{ callTools }] }));
    const first = await run(calls);
    const surfaces = first.filter((block) => block.type === "surface");
    expect(new Set(surfaces.map((view) => view.snapshot.snapshotId)).size).toBe(3);
    expect(new Set(first.filter((b) => b.type === "tool-activity").map((b) => b.toolCallId)).size).toBe(3);
    const replay = await run(calls);
    expect(replay.filter((block) => block.type === "surface")).toEqual(surfaces);
    const mapOnly = await run([calls[1]!]);
    expect(mapOnly.filter((block) => block.type === "surface")).toEqual([surfaces[1]]);
  });

  it("replays SDK calls by identity even when they arrive in reverse order", async () => {
    const calls = [showLayout(table, "private".repeat(50) + "1"), showLayout(map, "private".repeat(50) + "2")];
    const run = (callTools: typeof calls) => runViews("msg_reordered", new FakePiAdapter({ script: [{ callTools }] }));
    const first = await run(calls);
    const replay = await run([...calls].reverse());
    const surfaces = first.filter((block) => block.type === "surface");
    expect(surfaces).toHaveLength(2);
    expect(replay.filter((block) => block.type === "surface")).toEqual([...surfaces].reverse());
    const ids = first.filter((block) => block.type === "tool-activity").map((block) => block.toolCallId);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).not.toContain("private");
      expect(id.length).toBeLessThanOrEqual(128);
    }
    expect(replay.filter((block) => block.type === "tool-activity").map((block) => block.toolCallId)).toEqual([...ids].reverse());
    expect(tombstonePresentationBundle(db(), surfaces[1]!.snapshot.bundleRef!, "source removed", AT)).toBe(true);
    const removed = await run([calls[1]!]);
    expect(removed.find((block) => block.type === "surface")).toBeUndefined();
    expect(removed.find((block) => block.type === "tool-activity")?.result).toContain("no longer available");
  });

  it("reuses each composition when a fresh session repeats a turn's calls in order", async () => {
    const calls = [
      { view: "canvas.overview@1", props: { templateId: "focused" } },
      { view: "canvas.overview@1", props: { layout: DASHBOARD } },
    ];
    const first = (await showViews("msg_repeat", calls)).filter((block) => block.type === "surface");
    const replay = (await showViews("msg_repeat", calls)).filter((block) => block.type === "surface");
    expect(first).toHaveLength(2);
    expect(first[0]!.snapshot.instanceId).not.toBe(first[1]!.snapshot.instanceId);
    expect(replay).toEqual(first);
  });

  it("keeps a list and two layouts distinct across a failed call, a restart and replay", async () => {
    const messageId = "msg_mixed";
    const { nodeId, ownerPrincipalId } = services.runtime.identity;
    const blocks = await showViews(messageId, [
      { view: "canvas.list@1", props: { items: [{ id: "a", title: "Hà Nội" }] } },
      { view: "canvas.overview@1", props: { layout: table } },
      { view: "canvas.overview@1", props: { layout: leaf("canvas.unknown@1") } },
      { view: "canvas.overview@1", props: { layout: map } },
    ]);
    const surfaces = blocks.filter((block) => block.type === "surface");
    const receipts = blocks.filter((block) => block.type === "tool-activity");
    expect(new Set(surfaces.map(({ snapshot }) => snapshot.snapshotId)).size).toBe(3);
    expect(surfaces).toHaveLength(3);
    expect(receipts.map((receipt) => receipt.result)).toEqual([
      expect.stringContaining("Shown: canvas.list@1"),
      expect.stringContaining("Shown: canvas.overview@1"),
      expect.stringContaining("could not be built"),
      expect.stringContaining("Shown: canvas.overview@1"),
    ]);
    appendMessage(db(), {
      conversationId: CONVERSATION, messageId, authorNodeId: nodeId, role: "assistant", delivery: "accepted", createdAt: AT, blocks,
    }, 1);
    services.runtime.close();
    services = bootNodeServices({ dataDir: dir, label: "test node" });
    compose = services.compose;
    const timeline = buildTimeline(services, { conversationId: CONVERSATION });
    expect(timeline.messages[0]).toMatchObject({ messageId, blocks });
    expect(timeline.instances).toHaveLength(3);
    expect(timeline.snapshots).toHaveLength(3);
    // The receipt identifies the call even if the replays arrive in a different order.
    for (const [layout, block, receipt] of [[map, surfaces[2]!, receipts[3]!], [table, surfaces[1]!, receipts[1]!]] as const) {
      const { snapshot } = block;
      const spec = findCompositionByInstance(db(), snapshot.instanceId!, ownerPrincipalId);
      expect(spec?.sections[0]?.definitionRef.id).toBe(layout.widget);
      const bundle = getPresentationBundle(db(), snapshot.bundleRef!, ownerPrincipalId);
      expect(bundle?.snapshotId).toBe(snapshot.snapshotId);
      expect(bundle?.composition).toEqual(spec);
      const replay = composeLayout(compose, {
        conversationId: CONVERSATION,
        messageId,
        principalId: ownerPrincipalId as Principal["principalId"],
        toolCallId: receipt.toolCallId,
        intent: "",
        layout,
      });
      expect(replay).toMatchObject({
        ok: true,
        block,
        instanceId: snapshot.instanceId,
        snapshotId: snapshot.snapshotId,
        bundleId: snapshot.bundleRef,
        compositionId: spec?.compositionId,
      });
    }
    expect(buildTimeline(services, { conversationId: CONVERSATION }).snapshots).toHaveLength(3);
  });

  it("is told the tree's grammar, its bounds and the widgets a leaf may name", () => {
    const overview = buildViewCatalog(services.conductor, compose).find((view) => view.id === "canvas.overview@1");
    expect(overview?.notes).toContain("props.layout");
    expect(overview?.notes).toContain("canvas.table@1");
    expect(overview?.notes).toMatch(/<one of [^>]*canvas\.map@1/u);
    expect(overview?.notes).toContain("canvas.map@1 map.select {selectedId}");
    expect(overview?.notes).toContain("pictureAlts");
    expect(overview?.notes).toContain("media.select {selectedIndex}");
    expect(overview?.notes).not.toContain("canvas.action@1");
    expect(overview?.notes).toContain(`At most ${String(MAX_LAYOUT_DEPTH)} levels`);
  });

  it("reads a refusal in the same turn, with the reason", async () => {
    const overview = buildViewCatalog(services.conductor, compose).find((view) => view.id === "canvas.overview@1");
    if (overview === undefined) throw new Error("no composed view");
    await expect(
      overview.build({
        props: { layout: { kind: "grid", children: [leaf("canvas.sparkle@1")] } },
        caption: "",
        at: AT,
        principal: { principalId: PRINCIPAL, kind: "user", nodeId: services.runtime.identity.nodeId as never },
        messageId: "msg_view_refused",
        conversationId: CONVERSATION,
      }),
    ).rejects.toThrow(/canvas\.sparkle@1/u);
  });

  it("draws history from the stored bundle, tree included", async () => {
    const overview = buildViewCatalog(services.conductor, compose).find((view) => view.id === "canvas.overview@1");
    if (overview === undefined) throw new Error("no composed view");
    // History is read as the node's owner, so the surface is composed as the owner too.
    const owner = services.runtime.identity.ownerPrincipalId as never;
    const block = await overview.build({
      props: { layout: DASHBOARD, title: "Bảng điều khiển" },
      caption: "",
      at: AT,
      principal: { principalId: owner, kind: "user", nodeId: services.runtime.identity.nodeId as never },
      messageId: "msg_history",
      conversationId: CONVERSATION,
    });
    if (block.type !== "surface") throw new Error("expected a surface");
    appendMessage(
      db(),
      {
        messageId: "msg_history",
        conversationId: CONVERSATION,
        role: "assistant",
        authorNodeId: services.runtime.identity.nodeId,
        delivery: "accepted",
        createdAt: AT,
        blocks: [block],
      } as never,
      1,
    );

    const deps: GatewayDeps = { services, now: () => AT };
    const get = (path: string) =>
      handleRequest(deps, {
        method: "GET",
        path,
        query: {},
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
        body: "",
      });

    const presented = await get(`/conversations/${CONVERSATION}/snapshots/${block.snapshot.snapshotId}/presentation`);
    expect(presented.status).toBe(200);
    const history = presented.body as { spec?: { layout?: unknown }; sections: { sectionId: string; rows?: unknown[] }[] };
    expect(history.spec?.layout).toEqual(findCompositionByMessage(db(), "msg_history", owner)?.layout);
    expect(history.sections.map((section) => section.sectionId)).toEqual(["metrics-1", "metrics-2", "filter-1", "table-1"]);

    const live = await get(`/conversations/${CONVERSATION}/widgets/${block.snapshot.instanceId ?? ""}/composition`);
    expect(live.status).toBe(200);
    expect((live.body as { spec: { layout?: { kind: string } } }).spec.layout?.kind).toBe("grid");
  });
});
