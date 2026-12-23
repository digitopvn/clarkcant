import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Instant } from "@clarkcant/contracts";
import { deleteLocalImage, findBundleForMessage, findCompositionByMessage, insertLocalImage, type Database } from "@clarkcant/storage";

import { type ComposeDeps, rowsBySlotOf } from "../src/compose-mini-app.ts";
import { compileLayout, composeLayout } from "../src/compose-layout.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { publishMiniAppData } from "../src/mini-app-data.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { buildViewCatalog } from "../src/view-catalog.ts";

/**
 * A composed surface whose widgets affect one another through declared state.
 *
 * What matters is that the node, not the page, decides what the state is: a rule the host cannot check is refused
 * before anything is stored, an event is applied again by the node under the surface's revision, and what the node
 * keeps is what the rules say, even when a page claims otherwise.
 */

const AT = "2026-09-29T05:00:00.000Z" as Instant;
const CONVERSATION = "conv_graph";

let dir: string;
let services: NodeServices;
let compose: ComposeDeps;
let owner: never;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-graph-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  compose = services.compose;
  owner = services.runtime.identity.ownerPrincipalId as never;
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

const leaf = (widget: string, props: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "widget",
  widget,
  props,
  ...extra,
});

const CHOICE_PROPS = {
  label: "Chỉ số trên biểu đồ",
  kind: "radio",
  options: [
    { value: "completed", label: "Việc xong" },
    { value: "created", label: "Việc tạo" },
  ],
};

const STATE = {
  metric: { type: "string", initial: "completed" },
  query: { type: "string", initial: "" },
};

/** The fixture's linked surface: a choice drives a chart's series, a search box drives a table's query. */
const LINKED = {
  kind: "stack",
  children: [
    {
      kind: "row",
      children: [
        leaf("canvas.choice@1", CHOICE_PROPS, { on: [{ event: "choice.change", steps: [{ op: "select-field", key: "metric", field: "value" }] }] }),
        leaf("canvas.search@1", { label: "Tìm trong bảng" }, { on: [{ event: "query.change", steps: [{ op: "select-field", key: "query", field: "query" }] }] }),
      ],
    },
    leaf("canvas.line@1", { title: "Xu hướng" }, { feed: [{ op: "filter-equals", field: "series", key: "metric" }] }),
    leaf("canvas.table@1", { title: "Số việc theo ngày" }, { feed: [{ op: "query", key: "query" }] }),
  ],
};

function compile(proposal: unknown, state?: unknown) {
  const published = publishMiniAppData(
    { db: db(), nodeId: services.runtime.identity.nodeId, dataDir: dir, now: () => AT, newId: compose.newId },
    { principalId: owner, period: "week", timezone: "UTC" },
  );
  return compileLayout({
    proposal,
    registry: compose.registry,
    rowsBySlot: rowsBySlotOf(published),
    initialState: { period: "week", timezone: "UTC" },
    ...(state === undefined ? {} : { state }),
  });
}

function problemsOf(proposal: unknown, state?: unknown): string {
  const result = compile(proposal, state);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.problems.join(" | ");
}

describe("compiling a layout with a state graph", () => {
  it("names each rule and feed by the section it was written on", () => {
    const result = compile(LINKED, STATE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.sections.map((section) => section.sectionId);
    expect(ids).toHaveLength(4);
    const [choice, search, line, table] = ids;
    expect(result.graph?.state).toEqual(STATE);
    expect(result.graph?.on.map((rule) => [rule.sectionId, rule.event])).toEqual([
      [choice, "choice.change"],
      [search, "query.change"],
    ]);
    expect(result.graph?.feed.map((feed) => [feed.sectionId, feed.op])).toEqual([
      [line, "filter-equals"],
      [table, "query"],
    ]);
  });

  it("refuses a choice or an input that writes no state, and a search box left out of a declared graph", () => {
    expect(problemsOf(leaf("canvas.choice@1", CHOICE_PROPS))).toContain('give it an "on" rule');
    expect(problemsOf(leaf("canvas.input@1", { label: "Ghi chú", kind: "text" }))).toContain('give it an "on" rule');
    const unwired = {
      kind: "stack",
      children: [
        leaf("canvas.choice@1", CHOICE_PROPS, { on: [{ event: "choice.change", steps: [{ op: "select-field", key: "metric", field: "value" }] }] }),
        leaf("canvas.search@1", { label: "Tìm" }),
        leaf("canvas.table@1"),
      ],
    };
    expect(problemsOf(unwired, STATE)).toContain("is a search box that writes no state");
  });

  it("refuses a rule that writes a key no one declared, with the reason, before anything is stored", () => {
    const wrong = leaf("canvas.choice@1", CHOICE_PROPS, { on: [{ event: "choice.change", steps: [{ op: "select-field", key: "chart", field: "value" }] }] });
    expect(problemsOf(wrong, STATE)).toContain('names state "chart", which the graph does not declare');
    const fed = { kind: "stack", children: [leaf("canvas.metrics@1", {}, { feed: [{ op: "query", key: "metric" }] })] };
    expect(problemsOf(fed, STATE)).toContain("canvas.metrics@1 reads nothing from a graph");
    expect(problemsOf(leaf("canvas.table@1", {}, { on: [] }), STATE)).toContain("on");
  });

  it("stores no graph for a search box placed without one, so it narrows its tables on the page only, as it always has", () => {
    const result = compile({ kind: "stack", children: [leaf("canvas.search@1", { label: "Tìm" }), leaf("canvas.table@1")] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.graph).toBeUndefined();
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_plain_search",
      principalId: owner,
      intent: "",
      layout: { kind: "stack", children: [leaf("canvas.search@1", { label: "Tìm" }), leaf("canvas.table@1")] },
    });
    expect(outcome.ok).toBe(true);
    const spec = findCompositionByMessage(db(), "msg_plain_search", owner);
    expect(spec?.graph).toBeUndefined();
    expect(spec?.actions.some((action) => action.operation === "state.event")).toBe(false);
  });
});

describe("a person changing a linked surface", () => {
  const deps = (): GatewayDeps => ({ services, now: () => AT });
  const call = (method: string, path: string, body?: unknown): Promise<GatewayResponse> =>
    handleRequest(deps(), {
      method,
      path,
      query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });

  interface Live {
    revision: number;
    state: { graph?: Record<string, unknown> };
    semanticState: { values: Record<string, unknown>; summary: string } | null;
    spec: { graph?: { on: { sectionId: string }[] }; actions: { actionBindingId: string; sectionId: string; operation?: string }[] };
    bindings: { actionBindingId: string; bindingDigest: string }[];
    availability: Record<string, string>;
  }

  async function seed(): Promise<{ instanceId: string; live: Live }> {
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_linked",
      principalId: owner,
      intent: "",
      layout: LINKED,
      state: STATE,
      title: "Bảng có liên kết",
    });
    expect(outcome.ok).toBe(true);
    const spec = findCompositionByMessage(db(), "msg_linked", owner);
    if (spec === undefined) throw new Error("no composition stored");
    const response = await call("GET", `/conversations/${CONVERSATION}/widgets/${spec.instanceId}/live`);
    expect(response.status).toBe(200);
    return { instanceId: spec.instanceId, live: response.body as Live };
  }

  function eventBinding(live: Live, sectionId: string) {
    const action = live.spec.actions.find((entry) => entry.sectionId === sectionId && entry.operation === "state.event");
    const binding = live.bindings.find((entry) => entry.actionBindingId === action?.actionBindingId);
    if (action === undefined || binding === undefined) throw new Error(`no state.event binding for ${sectionId}`);
    return binding;
  }

  it("binds one state.event action per wired leaf, and shows every section as live", async () => {
    const { live } = await seed();
    const wired = live.spec.graph?.on.map((rule) => rule.sectionId) ?? [];
    expect(wired).toHaveLength(2);
    for (const sectionId of wired) expect(() => eventBinding(live, sectionId)).not.toThrow();
    // A choice and a search box hold no rows, and that is not the same as their data being missing.
    for (const sectionId of wired) expect(live.availability[sectionId]).toBe("live");
    expect(live.semanticState?.values).toEqual({ metric: "completed", query: "" });
  });

  it("stores only validated adjustments and the actual prior value, rejecting stale undo and forged facts", async () => {
    const source = leaf("canvas.input@1", { label: "Seconds", kind: "slider", min: 2, max: 20, step: 2 }, {
      on: [{ event: "input.change", steps: [{ op: "adjust", key: "duration", previous: "prior" }] }],
    });
    const details = leaf("canvas.details@1", { items: [{ label: "Rate", value: "9 USD/s" }] }, {
      feed: [
        { op: "scale", key: "duration", label: "Cost", factor: 9, unit: "USD" },
        { op: "compare", key: "duration", label: "Audio", expected: 6, equal: "In sync", different: "Check audio" },
      ],
    });
    const layout = { kind: "stack", children: [source, details] };
    const state = { duration: { type: "number", initial: 6 }, prior: { type: "number", initial: 6 } };
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION, messageId: "msg_adjust", principalId: owner, intent: "", layout, state,
    });
    expect(outcome).toMatchObject({ ok: true });
    const spec = findCompositionByMessage(db(), "msg_adjust", owner);
    if (!spec) throw new Error("no composition stored");
    const { instanceId } = spec;
    const path = `/conversations/${CONVERSATION}/widgets/${instanceId}`;
    const read = async () => (await call("GET", path + "/live")).body as Live;
    const adjust = (live: Live, invocationId: string, payload: unknown) => {
      const binding = eventBinding(live, "input-1");
      return call("POST", path + "/actions", {
        instanceId, invocationId, actionBindingId: binding.actionBindingId, expectedRevision: live.revision,
        expectedBindingDigest: binding.bindingDigest, input: { event: "input.change", payload },
      });
    };
    const initial = await read();
    expect((await adjust(initial, "inv_off_grid", { value: 5 })).status).toBe(400);
    expect((await adjust(initial, "inv_negative", { value: -2 })).status).toBe(400);
    expect((await adjust(initial, "inv_extra", { value: 8, cost: 1, prior: 20 })).status).toBe(400);
    expect((await read()).revision).toBe(initial.revision);
    expect((await adjust(initial, "inv_longer", { value: 8 })).status).toBe(200);
    const longer = await read();
    expect(longer.semanticState?.values).toEqual({ duration: 8, prior: 6 });
    expect((await adjust(initial, "inv_stale_undo", { value: 6 })).status).toBe(409);
    expect((await adjust(longer, "inv_undo", { value: 6 })).status).toBe(200);
    expect((await read()).semanticState?.values).toEqual({ duration: 6, prior: 8 });
    expect(findBundleForMessage(db(), "msg_adjust", owner)?.composition.graph?.state).toEqual(state);
  });

  it("applies an event again on the node and keeps it across a reload, under the surface's revision", async () => {
    const { instanceId, live } = await seed();
    const choice = live.spec.graph?.on[0]?.sectionId ?? "";
    const binding = eventBinding(live, choice);
    const response = await call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
      instanceId,
      actionBindingId: binding.actionBindingId,
      expectedRevision: live.revision,
      expectedBindingDigest: binding.bindingDigest,
      input: { event: "choice.change", payload: { value: "created" } },
      invocationId: "inv_choice_created",
    });
    expect(response.status).toBe(200);
    const acted = response.body as { revision: number; state: { graph?: Record<string, unknown> } };
    expect(acted.state.graph).toEqual({ metric: "created", query: "" });

    const reloaded = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(reloaded.state.graph).toEqual({ metric: "created", query: "" });
    expect(reloaded.semanticState?.summary).toContain('metric = "created"');

    // A second page that had not seen the change is told so, rather than overwriting it.
    const stale = await call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
      instanceId,
      actionBindingId: binding.actionBindingId,
      expectedRevision: live.revision,
      expectedBindingDigest: binding.bindingDigest,
      input: { event: "choice.change", payload: { value: "completed" } },
      invocationId: "inv_choice_stale",
    });
    expect(stale.status).toBe(409);
  });

  it("accepts only a feature from the bound map, restores it on reload and lets the person clear it", async () => {
    const map = (id: string, key: string) => leaf("canvas.map@1", {
      features: [{ id, label: id, geometry: { type: "Point", coordinates: [105.85, 21.03] } }],
    }, { on: [{ event: "map.select", steps: [{ op: "select-field", key, field: "selectedId" }] }] });
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION, messageId: "msg_places", principalId: owner, intent: "",
      layout: { kind: "stack", children: [map("station", "first"), map("museum", "second")] },
      state: { first: { type: "string", initial: "" }, second: { type: "string", initial: "" } },
    });
    expect(outcome.ok).toBe(true);
    const spec = findCompositionByMessage(db(), "msg_places", owner);
    if (!spec) throw new Error("no map composition stored");
    const { instanceId } = spec;
    const path = `/conversations/${CONVERSATION}/widgets/${instanceId}`;
    const read = async () => (await call("GET", path + "/live")).body as Live;
    const select = (live: Live, invocationId: string, payload: unknown) => {
      const binding = eventBinding(live, "map-1");
      return call("POST", path + "/actions", {
        instanceId, invocationId, actionBindingId: binding.actionBindingId, expectedRevision: live.revision,
        expectedBindingDigest: binding.bindingDigest, input: { event: "map.select", payload },
      });
    };
    const initial = await read();
    expect((await select(initial, "inv_foreign", { selectedId: "museum" })).status).toBe(400);
    expect((await select(initial, "inv_extra_camera", { selectedId: "station", zoom: 10 })).status).toBe(400);
    expect((await read()).revision).toBe(initial.revision);
    expect((await select(initial, "inv_select", { selectedId: "station" })).status).toBe(200);
    const reloaded = await read();
    expect(reloaded.state.graph).toEqual({ first: "station", second: "" });
    expect((await select(initial, "inv_stale_clear", { selectedId: "" })).status).toBe(409);
    expect((await select(reloaded, "inv_clear", { selectedId: "" })).status).toBe(200);
    expect((await read()).state.graph).toEqual({ first: "", second: "" });
  });

  it("keeps the picture a composed gallery picked, gives it to the carousel beside it, and says it to the model", async () => {
    for (const [index, altText] of ["Bến cảng", "Cánh đồng", "Ngọn hải đăng"].entries()) {
      insertLocalImage(db(), {
        imageId: `image_graph_${String(index)}`,
        ownerPrincipalId: owner,
        nodeId: services.runtime.identity.nodeId,
        artifactId: `art_graph_${String(index)}`,
        mimeType: "image/png",
        byteSize: 68,
        width: 1,
        height: 1,
        digest: `sha256:graph-${String(index)}`,
        altText,
        blobPath: `unused-graph-${String(index)}`,
        createdAt: new Date(Date.parse(AT) + index * 1000).toISOString() as Instant,
      });
    }
    const pick = [{ event: "media.select", steps: [{ op: "select-field", key: "picture", field: "selectedIndex" }] }];
    const outcome = composeLayout(compose, {
      conversationId: CONVERSATION,
      messageId: "msg_pictures",
      principalId: owner,
      intent: "",
      layout: { kind: "stack", children: [leaf("canvas.gallery@1", {}, { on: pick }), leaf("canvas.carousel@1", {}, { on: pick })] },
      state: { picture: { type: "number", initial: 0 } },
      title: "Ảnh đã nhập",
    });
    expect(outcome.ok).toBe(true);
    const spec = findCompositionByMessage(db(), "msg_pictures", owner);
    if (spec === undefined) throw new Error("no composition stored");
    const instanceId = spec.instanceId;
    const live = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(live.availability).toEqual({ "pictures-1": "live", "pictures-2": "live" });
    expect(live.semanticState?.values).toMatchObject({ picture: 0 });

    const binding = eventBinding(live, "pictures-1");
    const response = await call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
      instanceId,
      actionBindingId: binding.actionBindingId,
      expectedRevision: live.revision,
      expectedBindingDigest: binding.bindingDigest,
      input: { event: "media.select", payload: { selectedIndex: 2 } },
      invocationId: "inv_picture_two",
    });
    expect(response.status).toBe(200);
    expect((response.body as { state: { graph?: Record<string, unknown> } }).state.graph).toEqual({ picture: 2 });
    const reloaded = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(reloaded.semanticState?.values).toMatchObject({ picture: 2 });

    for (const [index, selectedIndex] of ["two", "1", -1, 0.5, 3].entries()) {
      const wrong = await call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
        instanceId,
        actionBindingId: binding.actionBindingId,
        expectedRevision: reloaded.revision,
        expectedBindingDigest: binding.bindingDigest,
        input: { event: "media.select", payload: { selectedIndex } },
        invocationId: `inv_picture_invalid_${String(index)}`,
      });
      expect(wrong.status, String(selectedIndex)).toBe(400);
    }
    const unchanged = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(unchanged.revision).toBe(reloaded.revision);
    expect(unchanged.semanticState?.values).toMatchObject({ picture: 2 });

    // A deletion changes the available rows, never the positions the graph uses. A stale click cannot select the hole.
    deleteLocalImage(db(), "image_graph_1", owner, AT);
    const partial = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    const pictures = {
      props: { imageRefs: ["image_graph_2", "image_graph_1", "image_graph_0"], alts: ["Ngọn hải đăng", "Cánh đồng", "Bến cảng"] },
      rows: [{ imageId: "image_graph_2", altText: "Ngọn hải đăng" }, { imageId: "image_graph_0", altText: "Bến cảng" }],
    };
    expect(partial).toMatchObject({ revision: reloaded.revision, availability: live.availability, sections: [pictures, pictures] });
    const removed = await call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
      instanceId,
      actionBindingId: binding.actionBindingId,
      expectedRevision: partial.revision,
      expectedBindingDigest: binding.bindingDigest,
      input: { event: "media.select", payload: { selectedIndex: 1 } },
      invocationId: "inv_picture_removed",
    });
    expect(removed.status).toBe(400);
    expect(removed.body).toMatchObject({ code: "INVALID_INPUT" });

    for (const index of [0, 2]) deleteLocalImage(db(), `image_graph_${String(index)}`, owner, AT);
    const emptied = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(emptied.availability).toEqual({ "pictures-1": "missing", "pictures-2": "missing" });
    expect(emptied.revision).toBe(reloaded.revision);
    expect(emptied.semanticState?.values).toMatchObject({ picture: 2 });
  });

  it("refuses an event its rules do not allow, and keeps nothing of it", async () => {
    const { instanceId, live } = await seed();
    const choice = live.spec.graph?.on[0]?.sectionId ?? "";
    const binding = eventBinding(live, choice);
    const attempt = (input: unknown, invocationId: string) =>
      call("POST", `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`, {
        instanceId,
        actionBindingId: binding.actionBindingId,
        expectedRevision: live.revision,
        expectedBindingDigest: binding.bindingDigest,
        input,
        invocationId,
      });

    // The search box's event sent through the choice's binding: the node reads the section from the binding, not the page.
    const wrongEvent = await attempt({ event: "query.change", payload: { query: "acme" } }, "inv_wrong_event");
    expect(wrongEvent.status).toBe(400);
    expect((wrongEvent.body as { code: string }).code).toBe("INVALID_INPUT");
    // A list into a text key, a field the event does not carry, and a value the page claims directly.
    expect((await attempt({ event: "choice.change", payload: { value: ["a", "b"] } }, "inv_list")).status).toBe(400);
    expect((await attempt({ event: "choice.change", payload: { value: "x", extra: 1 } }, "inv_extra")).status).toBe(400);
    expect((await attempt({ event: "choice.change", payload: { value: "x" }, graph: { metric: "forged" } }, "inv_forged")).status).toBe(400);

    const after = (await call("GET", `/conversations/${CONVERSATION}/widgets/${instanceId}/live`)).body as Live;
    expect(after.state.graph ?? {}).not.toHaveProperty("metric", "forged");
    expect(after.semanticState?.values).toEqual({ metric: "completed", query: "" });
  });

  it("draws history with the graph as it was captured", async () => {
    await seed();
    const bundle = findBundleForMessage(db(), "msg_linked", owner);
    expect(bundle?.composition.graph?.state).toEqual(STATE);
  });

  it("tells a model how to wire state, through the composed view's notes", () => {
    const overview = buildViewCatalog(services.conductor, compose).find((view) => view.id === "canvas.overview@1");
    expect(overview?.notes).toContain("props.state");
    expect(overview?.notes).toContain("choice.change");
    expect(overview?.notes).toContain("filter-equals");
    expect(overview?.notes).toContain('"op":"adjust"');
    expect(overview?.notes).toContain('"op":"scale"');
    expect(overview?.notes).toContain('"op":"compare"');
  });
});
