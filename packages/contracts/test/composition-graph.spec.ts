import { describe, expect, it } from "vitest";

import {
  type CompositionGraph,
  type GraphValues,
  MAX_GRAPH_KEYS,
  MAX_GRAPH_LIST,
  MAX_GRAPH_STRING,
  applyGraphEvent,
  checkCompositionGraph,
  graphCalculationValue,
  graphFeedState,
  graphFeedsReading,
  graphFilterLabels,
  graphKeepsRow,
  graphSemanticState,
  graphValues,
  implicitSearchGraph,
} from "../src/index.ts";

/**
 * The state and event graph of a composed surface.
 *
 * What matters is that the graph is closed: a rule can only name an event its leaf emits, a step can only write a value
 * its key can hold, and an event that breaks either is refused whole, so the node never keeps half of one.
 */

const SECTIONS = [
  { sectionId: "search-1", definitionId: "canvas.search@1" },
  { sectionId: "choice-1", definitionId: "canvas.choice@1" },
  { sectionId: "list-1", definitionId: "canvas.list@1" },
  { sectionId: "table-1", definitionId: "canvas.table@1" },
  { sectionId: "line-1", definitionId: "canvas.line@1" },
  { sectionId: "metrics-1", definitionId: "canvas.metrics@1" },
  { sectionId: "calendar-1", definitionId: "canvas.calendar@1" },
  { sectionId: "tree-1", definitionId: "canvas.tree@1" },
  { sectionId: "gallery-1", definitionId: "canvas.gallery@1" },
  { sectionId: "diagram-1", definitionId: "canvas.diagram@1" },
];

const GRAPH: CompositionGraph = {
  state: {
    query: { type: "string", initial: "" },
    metric: { type: "string", initial: "completed" },
    picked: { type: "string-list", initial: [] },
    firstTwo: { type: "string-list", initial: [] },
    selectedCount: { type: "number", initial: 0 },
    tone: { type: "string", initial: "neutral" },
    open: { type: "boolean", initial: false },
    day: { type: "string", initial: "" },
    selectedNode: { type: "string", initial: "" },
    toggledNode: { type: "string", initial: "" },
    branchOpen: { type: "boolean", initial: false },
    galleryIndex: { type: "number", initial: 0 },
    diagramNode: { type: "string", initial: "" },
  },
  on: [
    { sectionId: "search-1", event: "query.change", steps: [{ op: "select-field", key: "query", field: "query" }] },
    {
      sectionId: "choice-1",
      event: "choice.change",
      steps: [
        { op: "select-field", key: "metric", field: "value" },
        { op: "map-field", key: "tone", field: "value", map: { completed: "good" }, fallback: "neutral" },
        { op: "toggle", key: "open" },
      ],
    },
    {
      sectionId: "table-1",
      event: "row.select",
      steps: [
        { op: "select-field", key: "picked", field: "rowIds" },
        { op: "take", key: "firstTwo", field: "rowIds", count: 2 },
        { op: "count", key: "selectedCount", field: "rowIds" },
      ],
    },
    {
      sectionId: "calendar-1",
      event: "date.select",
      steps: [
        { op: "set", key: "day", value: "picked" },
        { op: "copy", key: "day", from: "metric" },
        { op: "append", key: "picked", field: "date" },
      ],
    },
    { sectionId: "tree-1", event: "tree.select", steps: [{ op: "select-field", key: "selectedNode", field: "selectedId" }] },
    {
      sectionId: "tree-1",
      event: "tree.toggle",
      steps: [
        { op: "select-field", key: "toggledNode", field: "nodeId" },
        { op: "select-field", key: "branchOpen", field: "expanded" },
      ],
    },
    { sectionId: "gallery-1", event: "media.select", steps: [{ op: "select-field", key: "galleryIndex", field: "selectedIndex" }] },
    { sectionId: "diagram-1", event: "diagram.select", steps: [{ op: "select-field", key: "diagramNode", field: "selectedId" }] },
  ],
  feed: [
    { sectionId: "table-1", op: "query", key: "query" },
    { sectionId: "line-1", op: "filter-equals", field: "series", key: "metric" },
    { sectionId: "list-1", op: "filter-equals", field: "title", key: "day" },
  ],
};

const run = (sectionId: string, event: string, payload: unknown, current = graphValues(GRAPH)) => {
  const definitionId = SECTIONS.find((section) => section.sectionId === sectionId)?.definitionId ?? "";
  return applyGraphEvent(GRAPH, current, { sectionId, definitionId, event, payload });
};

describe("reversible numeric adjustments and named results", () => {
  const source = { sectionId: "input-1", definitionId: "canvas.input@1", props: { kind: "slider", label: "Quantity", min: 1, max: 12 } };
  const details = { sectionId: "details-1", definitionId: "canvas.details@1" };
  const sections = [source, details];
  const scale = { sectionId: details.sectionId, op: "scale", key: "units", label: "Volume", factor: 0.25, unit: "L" } as const;
  const compare = { sectionId: details.sectionId, op: "compare", key: "units", label: "Packing", expected: 4, equal: "Fits", different: "Repack" } as const;
  const adjust = { op: "adjust", key: "units", previous: "before" } as const;
  const graph: CompositionGraph = {
    state: { units: { type: "number", initial: 4 }, before: { type: "number", initial: 4 }, notes: { type: "string", initial: "" } },
    on: [{ sectionId: source.sectionId, event: "input.change", steps: [adjust] }],
    feed: [scale, compare],
  };
  const change = (value: unknown, current = graphValues(graph)) =>
    applyGraphEvent(graph, current, { ...source, event: "input.change", payload: { value } });

  it("recomputes both results from one value and restores only this input, including after a reload", () => {
    expect(checkCompositionGraph(graph, sections)).toEqual([]);
    const current = { ...graphValues(graph), notes: "Fragile" };
    const applied = change(6, current);
    expect(applied).toEqual({ ok: true, values: { units: 6, before: 4, notes: "Fragile" }, changed: ["units"] });
    if (!applied.ok) return;
    const reloaded = graphValues(graph, applied.values);
    expect(graphFeedState(graph, reloaded, source)).toEqual({ value: 6 });
    expect(graphCalculationValue(scale, Number(reloaded.units))).toBe(1.5);
    expect(graphCalculationValue(compare, Number(reloaded.units))).toBe("Repack");
    expect(change(6, reloaded)).toEqual({ ok: true, values: reloaded, changed: [] });
    expect(change(reloaded.before, reloaded)).toEqual({ ok: true, values: { ...current, before: 6 }, changed: ["units", "before"] });
    expect(graphCalculationValue(compare, 4)).toBe("Fits");
  });

  it("refuses an invalid or fabricated value, two writers, unsafe names and graph operations outside the catalog", () => {
    for (const invalid of ["2", null, undefined, 1.5, 0, 13, Infinity, NaN]) expect(change(invalid).ok).toBe(false);
    const problems = (patch: Record<string, unknown>) => checkCompositionGraph({ ...graph, ...patch }, sections).join(" ");
    const rule = graph.on[0];
    expect(problems({ on: [{ ...rule, steps: [{ ...adjust, previous: "units" }] }] })).toContain("distinct numeric");
    expect(problems({ on: [rule, { ...rule, steps: [{ op: "set", key: "before", value: 3 }] }] })).toContain("only writer");
    expect(problems({ feed: [{ ...scale, sectionId: source.sectionId }] })).toContain("reads nothing");
    expect(problems({ feed: [{ ...scale, label: "Cost\u202e" }] })).not.toBe("");
    expect(problems({ feed: [scale, { ...compare, label: " Volume " }] })).toContain("distinct label");
    expect(problems({ feed: [{ ...scale, factor: Number.MAX_VALUE }] })).toContain("finite");
    expect(problems({ feed: [{ ...scale, run: "invoke" }] })).not.toBe("");
    expect(problems({ feed: [{ ...compare, expected: "4" }] })).not.toBe("");
    expect(problems({ feed: [{ ...scale, key: "notes" }] })).toContain("adjust step");
    expect(problems({ feed: [{ ...scale, op: "script" }] })).not.toBe("");
  });
});

describe("checking a graph", () => {
  it("accepts a graph whose every rule, step and feed fits its leaf and its key", () => {
    expect(checkCompositionGraph(GRAPH, SECTIONS)).toEqual([]);
  });

  it("wires a media selection into durable composition state", () => {
    expect(applyGraphEvent(GRAPH, graphValues(GRAPH), {
      sectionId: "gallery-1",
      definitionId: "canvas.gallery@1",
      event: "media.select",
      payload: { selectedIndex: 2 },
    })).toEqual({ ok: true, values: { ...graphValues(GRAPH), galleryIndex: 2 }, changed: ["galleryIndex"] });
    // The field is the one the gallery stores, so a payload that names another is refused rather than guessed at.
    expect(run("gallery-1", "media.select", { index: 2 }).ok).toBe(false);
  });

  it("requires each picture to have a mapping or a fallback and keys to name actual pictures", () => {
    const gallery = { sectionId: "gallery-1", definitionId: "canvas.gallery@1", props: { imageRefs: ["a", "b"] } };
    const problems = (map: Record<string, string>, fallback?: string) => checkCompositionGraph({
      state: { place: { type: "string", initial: "" } },
      on: [{
        sectionId: gallery.sectionId, event: "media.select",
        steps: [{ op: "map-field", key: "place", field: "selectedIndex", map, fallback }],
      }],
      feed: [],
    }, [gallery]);
    expect(problems({ 0: "pier", 1: "quay" })).toEqual([]);
    expect(problems({ 0: "pier" }, "")).toEqual([]);
    expect(problems({ 0: "pier" }).join()).toContain("every picture");
    for (const key of ["", "-1", "01", "1.5", "2", "1e0"]) {
      expect(problems({ [key]: "pier" }, "").join()).toContain("picture index");
    }
  });

  it("refuses an event a leaf does not emit, and says what it does emit", () => {
    const problems = checkCompositionGraph(
      { state: { q: { type: "string", initial: "" } }, on: [{ sectionId: "search-1", event: "click", steps: [{ op: "set", key: "q", value: "x" }] }], feed: [] },
      SECTIONS,
    );
    expect(problems.join(" | ")).toContain('canvas.search@1 does not emit "click"; it emits query.change');
    const silent = checkCompositionGraph(
      { state: { q: { type: "string", initial: "" } }, on: [{ sectionId: "metrics-1", event: "click", steps: [{ op: "set", key: "q", value: "x" }] }], feed: [] },
      SECTIONS,
    );
    expect(silent.join(" | ")).toContain("it emits nothing a graph can wire");
  });

  it("refuses a state key no one declared, a section the surface lacks, and a rule wired twice", () => {
    const problems = checkCompositionGraph(
      {
        state: { q: { type: "string", initial: "" } },
        on: [
          { sectionId: "search-1", event: "query.change", steps: [{ op: "select-field", key: "missing", field: "query" }] },
          { sectionId: "search-1", event: "query.change", steps: [{ op: "select-field", key: "q", field: "query" }] },
          { sectionId: "search-9", event: "query.change", steps: [{ op: "select-field", key: "q", field: "query" }] },
        ],
        feed: [{ sectionId: "table-9", op: "query", key: "q" }],
      },
      SECTIONS,
    ).join(" | ");
    expect(problems).toContain('names state "missing", which the graph does not declare');
    expect(problems).toContain("is wired twice");
    expect(problems).toContain("on[2] (search-9 query.change) names a section the surface does not have");
    expect(problems).toContain("feed[0] (table-9 query) names a section the surface does not have");
  });

  it("refuses a step that would write what its key cannot hold", () => {
    const problems = checkCompositionGraph(
      {
        state: { n: { type: "number", initial: 0 }, s: { type: "string", initial: "" }, b: { type: "boolean", initial: false } },
        on: [
          {
            sectionId: "table-1",
            event: "row.select",
            steps: [
              { op: "select-field", key: "s", field: "rowIds" },
              { op: "take", key: "n", field: "rowIds", count: 1 },
              { op: "count", key: "s", field: "rowIds" },
              { op: "toggle", key: "s" },
              { op: "copy", key: "n", from: "s" },
              { op: "set", key: "b", value: "yes" },
              { op: "append", key: "n", field: "missing" },
            ],
          },
        ],
        feed: [],
      },
      SECTIONS,
    ).join(" | ");
    expect(problems).toContain('writes a string-list into string "s"');
    expect(problems).toContain('needs "n" to be a string-list; it is number');
    expect(problems).toContain('needs "s" to be a number; it is string');
    expect(problems).toContain('flips "s", which is string, not boolean');
    expect(problems).toContain('copies string "s" into number "n"');
    expect(problems).toContain('writes a value "b" cannot hold: expected boolean, got string');
    expect(problems).toContain('reads "missing", which "row.select" does not carry; it carries rowIds');
  });

  it("refuses a feed a leaf cannot read", () => {
    const problems = checkCompositionGraph(
      {
        state: { q: { type: "string", initial: "" }, n: { type: "number", initial: 0 }, l: { type: "string-list", initial: [] } },
        on: [],
        feed: [
          { sectionId: "line-1", op: "query", key: "q" },
          { sectionId: "line-1", op: "filter-equals", field: "label", key: "q" },
          { sectionId: "table-1", op: "query", key: "n" },
          { sectionId: "table-1", op: "filter-equals", field: "status", key: "l" },
          { sectionId: "metrics-1", op: "query", key: "q" },
        ],
      },
      SECTIONS,
    ).join(" | ");
    expect(problems).toContain("canvas.line@1 has no query to read");
    expect(problems).toContain('canvas.line@1 filters only on series, not "label"');
    expect(problems).toContain('reads number "n" as a query; a query is text');
    expect(problems).toContain("filters on a list; an exact-match filter compares one value");
    expect(problems).toContain("canvas.metrics@1 reads nothing from a graph");
  });

  it("refuses unknown operations, fields a graph does not have, and a graph past its bounds", () => {
    expect(
      checkCompositionGraph({ state: {}, on: [{ sectionId: "search-1", event: "query.change", steps: [{ op: "eval", key: "q", code: "1" }] }], feed: [] }, SECTIONS)
        .length,
    ).toBeGreaterThan(0);
    expect(checkCompositionGraph({ state: {}, on: [], feed: [], script: "run()" }, SECTIONS).join(" | ")).toContain("script");
    const keys = Object.fromEntries(Array.from({ length: MAX_GRAPH_KEYS + 1 }, (_, index) => [`k${String(index)}`, { type: "string", initial: "" }]));
    expect(checkCompositionGraph({ state: keys, on: [], feed: [] }, SECTIONS).join(" | ")).toContain(`at most ${String(MAX_GRAPH_KEYS)}`);
    expect(
      checkCompositionGraph({ state: { q: { type: "string", initial: "x".repeat(MAX_GRAPH_STRING + 1) } }, on: [], feed: [] }, SECTIONS).length,
    ).toBeGreaterThan(0);
  });
});

describe("applying an event", () => {
  it("runs every step of a rule in order and says which keys changed", () => {
    const outcome = run("choice-1", "choice.change", { value: "created" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.values.metric).toBe("created");
    expect(outcome.values.tone).toBe("neutral");
    expect(outcome.values.open).toBe(true);
    expect(outcome.changed.sort()).toEqual(["metric", "open"]);

    const mapped = run("choice-1", "choice.change", { value: "completed" }, outcome.values);
    expect(mapped.ok && mapped.values.tone).toBe("good");
    expect(mapped.ok && mapped.values.open).toBe(false);
  });

  it("selects, takes and counts a list an event carries", () => {
    const outcome = run("table-1", "row.select", { rowIds: ["a", "b", "c"] });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.values.picked).toEqual(["a", "b", "c"]);
    expect(outcome.values.firstTwo).toEqual(["a", "b"]);
    expect(outcome.values.selectedCount).toBe(3);
  });

  it("sets, copies and appends", () => {
    const outcome = run("calendar-1", "date.select", { date: "2026-09-29" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // `set` then `copy` into the same key: the later step wins, so the order of steps is the order they run.
    expect(outcome.values.day).toBe("completed");
    expect(outcome.values.picked).toEqual(["2026-09-29"]);
    const again = run("calendar-1", "date.select", { date: "2026-09-29" }, outcome.values);
    expect(again.ok && again.values.picked).toEqual(["2026-09-29"]);
  });

  it("refuses an event that is not wired, carries a field it should not, or lacks one it needs", () => {
    expect(run("list-1", "selection.change", { selected: [] })).toMatchObject({ ok: false, problem: expect.stringContaining("is not wired") });
    expect(run("search-1", "query.change", { query: "a", extra: 1 })).toMatchObject({ ok: false, problem: expect.stringContaining("does not carry extra") });
    expect(run("search-1", "query.change", {})).toMatchObject({ ok: false, problem: expect.stringContaining('is missing "query"') });
    expect(run("search-1", "query.change", { query: 5 })).toMatchObject({ ok: false, problem: expect.stringContaining("should be text") });
    expect(run("search-1", "query.change", "acme")).toMatchObject({ ok: false, problem: "the event carries no fields" });
    // A section that exists but is a different definition from the one it claims to be is not wired either.
    expect(applyGraphEvent(GRAPH, graphValues(GRAPH), { sectionId: "search-1", definitionId: "canvas.table@1", event: "query.change", payload: { query: "a" } }).ok).toBe(false);
  });

  it("refuses the whole event when one step would write what its key cannot hold", () => {
    // `value` from a choice can be text or a list, so only the event itself shows which: a list into a string key is refused,
    // and nothing the earlier steps wrote is kept.
    const before = graphValues(GRAPH);
    const outcome = run("choice-1", "choice.change", { value: ["created", "completed"] }, before);
    expect(outcome.ok).toBe(false);
    expect(before.metric).toBe("completed");
    const long = run("search-1", "query.change", { query: "x".repeat(MAX_GRAPH_STRING + 1) });
    expect(long.ok).toBe(false);
    const many = run("table-1", "row.select", { rowIds: Array.from({ length: MAX_GRAPH_LIST + 1 }, (_, index) => `r${String(index)}`) });
    // The table may carry many rows, but "picked" holds at most MAX_GRAPH_LIST of them.
    expect(many.ok).toBe(false);
  });

  it("accepts tree selection and expansion events and carries their checked values", () => {
    expect(checkCompositionGraph(GRAPH, SECTIONS)).toEqual([]);
    const selected = run("tree-1", "tree.select", { selectedId: "node-1" });
    expect(selected).toMatchObject({ ok: true, values: { selectedNode: "node-1" } });
    const toggled = run("tree-1", "tree.toggle", { nodeId: "node-1", expanded: true }, selected.ok ? selected.values : undefined);
    expect(toggled).toMatchObject({ ok: true, values: { toggledNode: "node-1", branchOpen: true } });
  });

  it("echoes a selected map feature and clears the linked list filter with it", () => {
    const map = { sectionId: "map-1", definitionId: "canvas.map@1" };
    const list = { sectionId: "list-1", definitionId: "canvas.list@1" };
    const graph: CompositionGraph = {
      ...GRAPH,
      on: [{ sectionId: map.sectionId, event: "map.select", steps: [{ op: "select-field", key: "query", field: "selectedId" }] }],
      feed: [{ sectionId: list.sectionId, op: "filter-equals", key: "query", field: "meta" }],
    };
    for (const selectedId of ["station", ""]) {
      const result = applyGraphEvent(graph, graphValues(graph), { ...map, event: "map.select", payload: { selectedId } });
      if (!result.ok) throw new Error(result.problem);
      expect(graphFeedState(graph, result.values, map)).toEqual({ selectedId });
      expect(graphFeedState(graph, result.values, list)).toEqual({ filters: selectedId ? { meta: selectedId } : {} });
    }
  });

  it("restores a map point from a unique label without guessing from a shared label or a fallback", () => {
    const map = { sectionId: "map-1", definitionId: "canvas.map@1" };
    const graph: CompositionGraph = {
      ...GRAPH,
      on: [{
        sectionId: map.sectionId,
        event: "map.select",
        steps: [{
          op: "map-field", key: "query", field: "selectedId", fallback: "Other",
          map: { "ha-noi": "Hà Nội", quay: "Đà Nẵng", bridge: "Đà Nẵng", airport: "Other", cleared: "" },
        }],
      }],
    };
    const result = applyGraphEvent(graph, graphValues(graph), { ...map, event: "map.select", payload: { selectedId: "ha-noi" } });
    if (!result.ok) throw new Error(result.problem);
    expect(result.values.query).toBe("Hà Nội");
    expect(graphFeedState(graph, result.values, map)).toEqual({ selectedId: "ha-noi" });
    for (const query of ["Đà Nẵng", "Other", "", "unknown", ["Hà Nội"]]) {
      expect(graphFeedState(graph, { query }, map)).toEqual({ selectedId: "" });
    }
    expect(graphFeedState(graph, {}, map)).toEqual({ selectedId: "" });
    const picked = { ...map, selectedId: "bridge" };
    expect(graphFeedState(graph, { query: "Đà Nẵng" }, picked)).toEqual({ selectedId: "bridge" });
    expect(graphFeedState(graph, { query: "" }, picked)).toEqual({ selectedId: "" });
    expect(graphFeedState(graph, { query: "Hà Nội" }, picked)).toEqual({ selectedId: "ha-noi" });
  });

  it.each(["canvas.gallery@1", "canvas.carousel@1"])("checks and restores a linked picture in %s", (definitionId) => {
    const pictures = { sectionId: "pictures", definitionId, props: { imageRefs: ["a", "b", "c", "d"] } };
    const graph: CompositionGraph = {
      state: { place: { type: "string", initial: "" } },
      on: [{
        sectionId: pictures.sectionId, event: "media.select",
        steps: [{
          op: "map-field", key: "place", field: "selectedIndex", fallback: "other",
          map: { 0: "quay", 1: "depot", 2: "quay", 3: "other" },
        }],
      }],
      feed: [],
    };
    const pick = (selectedIndex: unknown) => applyGraphEvent(graph, graphValues(graph), {
      ...pictures, event: "media.select", payload: { selectedIndex },
    });
    const result = pick(1);
    if (!result.ok) throw new Error(result.problem);
    expect(result.values).toEqual({ place: "depot" });
    expect(graphFeedState(graph, result.values, pictures)).toEqual({ selectedIndex: 1 });
    for (const place of ["quay", "other", "", "unknown", ["depot"]]) {
      expect(graphFeedState(graph, { place }, pictures)).toEqual({ selectedIndex: null });
    }
    const picked = { ...pictures, selectedIndex: 2 };
    expect(graphFeedState(graph, { place: "quay" }, picked)).toEqual({ selectedIndex: 2 });
    expect(graphFeedState(graph, { place: "" }, picked)).toEqual({ selectedIndex: null });
    expect(graphFeedState(graph, { place: "depot" }, picked)).toEqual({ selectedIndex: 1 });
    const shortened = { ...pictures, props: { imageRefs: ["a"] } };
    expect(graphFeedState(graph, result.values, shortened)).toEqual({ selectedIndex: null });
    for (const index of ["1", false, 0.5, -1, 4, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      expect(pick(index)).toMatchObject({ ok: false, problem: expect.stringContaining("selectedIndex") });
    }
  });

  it("keeps an explicit carousel position through an empty fallback without inferring it on reload", () => {
    const pictures = { sectionId: "pictures", definitionId: "canvas.carousel@1", props: { imageRefs: ["a", "b", "c"] } };
    const graph: CompositionGraph = {
      state: { place: { type: "string", initial: "" } },
      on: [{
        sectionId: pictures.sectionId, event: "media.select",
        steps: [{ op: "map-field", key: "place", field: "selectedIndex", map: { 1: "depot" }, fallback: "" }],
      }],
      feed: [],
    };
    for (const selectedIndex of [0, 2]) {
      const outcome = applyGraphEvent(graph, graphValues(graph), { ...pictures, event: "media.select", payload: { selectedIndex } });
      if (!outcome.ok) throw new Error(outcome.problem);
      expect(outcome.values).toEqual({ place: "" });
      expect(graphFeedState(graph, outcome.values, { ...pictures, selectedIndex })).toEqual({ selectedIndex });
      expect(graphFeedState(graph, outcome.values, pictures)).toEqual({ selectedIndex: null });
      expect(graphFeedState(graph, { place: "depot" }, { ...pictures, selectedIndex })).toEqual({ selectedIndex: 1 });
    }
  });

  it("requires a mapped selection to handle every point and clearing the map", () => {
    const point = { id: "pier", label: "Pier", geometry: { type: "Point", coordinates: [101, 20] } };
    const section = { sectionId: "map-1", definitionId: "canvas.map@1", props: { features: [point] } };
    const problems = (map: Record<string, string>, fallback?: string) => checkCompositionGraph({
      state: { place: { type: "string", initial: "" } },
      on: [{
        sectionId: section.sectionId, event: "map.select",
        steps: [{ op: "map-field", key: "place", field: "selectedId", map, fallback }],
      }],
      feed: [],
    }, [section]);
    expect(problems({ pier: "Pier" }).join()).toContain("clear");
    expect(problems({ "": "" }).join()).toContain("feature");
    expect(problems({ pier: "Pier", "": "" })).toEqual([]);
    expect(problems({ pier: "Pier" }, "")).toEqual([]);
  });

  it("accepts a diagram's selected node and refuses a field the event does not carry", () => {
    expect(run("diagram-1", "diagram.select", { selectedId: "build" })).toMatchObject({ ok: true, values: { diagramNode: "build" } });
    expect(run("diagram-1", "diagram.select", { selectedId: 3 }).ok).toBe(false);
    const wrongField = checkCompositionGraph(
      { ...GRAPH, on: [{ sectionId: "diagram-1", event: "diagram.select", steps: [{ op: "select-field", key: "diagramNode", field: "nodeId" }] }] },
      SECTIONS,
    );
    expect(wrongField.length).toBeGreaterThan(0);
  });
});

describe("feeding leaves and reading values", () => {
  it("gives each leaf only what the graph feeds it, and a source leaf its own value back", () => {
    const values = { ...graphValues(GRAPH), query: "acme", metric: "created" };
    expect(graphFeedState(GRAPH, values, SECTIONS[3] as never)).toEqual({ query: "acme" });
    expect(graphFeedState(GRAPH, values, SECTIONS[4] as never)).toEqual({ filters: { series: "created" } });
    // An empty value filters nothing, so a cleared control shows everything again.
    expect(graphFeedState(GRAPH, values, SECTIONS[2] as never)).toEqual({ filters: {} });
    expect(graphFeedState(GRAPH, values, SECTIONS[0] as never)).toEqual({ query: "acme" });
    expect(graphFeedState(GRAPH, values, SECTIONS[1] as never)).toEqual({ value: "created" });
    expect(graphFeedState(undefined, values, SECTIONS[3] as never)).toEqual({});
    // A gallery whose choice the surface holds gets that choice back as the index it draws.
    expect(graphFeedState(GRAPH, { ...values, galleryIndex: 3 }, SECTIONS[8] as never)).toEqual({ selectedIndex: 3 });
    expect(graphFeedsReading(GRAPH, ["metric"]).map((feed) => feed.sectionId)).toEqual(["line-1"]);
  });

  it("names a filter by the option a choice set it with, and by its value otherwise", () => {
    const withOptions = SECTIONS.map((entry) =>
      entry.sectionId === "choice-1" ? { ...entry, props: { options: [{ value: "created", label: "Việc tạo" }] } } : entry,
    );
    const values = { ...graphValues(GRAPH), metric: "created", day: "2026-09-29" };
    expect(graphFilterLabels(GRAPH, values, withOptions, { sectionId: "line-1" })).toEqual({ series: "Việc tạo" });
    // The list filters on a key a calendar wrote, not a choice, so it keeps the value itself.
    expect(graphFilterLabels(GRAPH, values, withOptions, { sectionId: "list-1" })).toEqual({});
    expect(graphFilterLabels(GRAPH, { ...values, metric: "unknown" }, withOptions, { sectionId: "line-1" })).toEqual({});
  });

  it("uses a stored value only while it still fits its key", () => {
    expect(graphValues(GRAPH, { query: "kept", metric: 7, extra: "ignored" })).toMatchObject({ query: "kept", metric: "completed" });
    expect(graphValues(GRAPH, "not a record").query).toBe("");
    expect(Object.keys(graphValues(GRAPH, { extra: "ignored" }))).not.toContain("extra");
  });

  it("describes the values for an agent turn, and nothing when there is no state", () => {
    const semantic = graphSemanticState(GRAPH, { query: "acme" });
    expect(semantic?.values.query).toBe("acme");
    expect(semantic?.summary).toContain('query = "acme"');
    expect(graphSemanticState(undefined)).toBeUndefined();
    expect(graphSemanticState({ state: {}, on: [], feed: [] })).toBeUndefined();
  });

  it("gives a search box placed without a graph the graph it always had: it narrows every table", () => {
    const graph = implicitSearchGraph([
      { sectionId: "search-1", definitionId: "canvas.search@1", props: { query: "start" } },
      { sectionId: "table-1", definitionId: "canvas.table@1" },
      { sectionId: "table-2", definitionId: "canvas.table@1" },
    ]);
    expect(graph?.state.query?.initial).toBe("start");
    expect(graph?.feed.map((feed) => feed.sectionId)).toEqual(["table-1", "table-2"]);
    expect(checkCompositionGraph(graph, [
      { sectionId: "search-1", definitionId: "canvas.search@1" },
      { sectionId: "table-1", definitionId: "canvas.table@1" },
      { sectionId: "table-2", definitionId: "canvas.table@1" },
    ])).toEqual([]);
    expect(implicitSearchGraph([{ sectionId: "search-1", definitionId: "canvas.search@1" }])).toBeUndefined();
  });
});

describe("narrowing the rows of a surface's own tables", () => {
  const ROWS = [
    { id: "a", cells: { genre: "Novel", stars: 5, packed: true, day: "2026-12-01" } },
    { id: "b", cells: { genre: "Essay", stars: 3, packed: false, day: "2026-12-02" } },
    { id: "c", cells: { genre: "Essay", stars: null, packed: null, day: null } },
  ];
  const fields = { genre: "text", stars: "number", packed: "boolean", day: "text" };
  const sections = [
    { sectionId: "choice-1", definitionId: "canvas.choice@1" },
    { sectionId: "input-1", definitionId: "canvas.input@1" },
    { sectionId: "table-1", definitionId: "canvas.table@1", fields },
    { sectionId: "table-2", definitionId: "canvas.table@1", fields },
  ];
  const wired = (state: CompositionGraph["state"], steps: CompositionGraph["on"][number]["steps"], feed: CompositionGraph["feed"]): CompositionGraph =>
    ({ state, on: [{ sectionId: "choice-1", event: "choice.change", steps }], feed });
  const kept = (graph: CompositionGraph, values: GraphValues) => ROWS.filter((row) => graphKeepsRow(graph, values, "table-1", row)).map((row) => row.id);

  it("keeps the rows that hold any of a list's values, and every row while the list is empty", () => {
    const graph = wired({ picked: { type: "string-list", initial: [] } }, [{ op: "select-field", key: "picked", field: "value" }],
      [{ sectionId: "table-1", op: "filter-equals", field: "genre", key: "picked" }]);
    expect(checkCompositionGraph(graph, sections)).toEqual([]);
    expect(kept(graph, { picked: [] })).toEqual(["a", "b", "c"]);
    expect(kept(graph, { picked: ["Essay"] })).toEqual(["b", "c"]);
    expect(kept(graph, { picked: ["Essay", "Novel"] })).toEqual(["a", "b", "c"]);
    expect(kept(graph, { picked: ["Poem"] })).toEqual([]);
  });

  it("follows the rows selected in another table by their ids", () => {
    const graph: CompositionGraph = {
      state: { picked: { type: "string-list", initial: [] } },
      on: [{ sectionId: "table-2", event: "row.select", steps: [{ op: "select-field", key: "picked", field: "rowIds" }] }],
      feed: [{ sectionId: "table-1", op: "filter-equals", field: "id", key: "picked" }],
    };
    expect(checkCompositionGraph(graph, sections)).toEqual([]);
    expect(kept(graph, { picked: ["a", "c"] })).toEqual(["a", "c"]);
  });

  it("compares what a choice says with the number or the yes and no a row holds", () => {
    const by = (field: string) => wired({ said: { type: "string", initial: "" } }, [{ op: "select-field", key: "said", field: "value" }],
      [{ sectionId: "table-1", op: "filter-equals", field, key: "said" }]);
    expect(checkCompositionGraph(by("stars"), sections)).toEqual([]);
    expect(kept(by("stars"), { said: "5" })).toEqual(["a"]);
    expect(kept(by("packed"), { said: "false" })).toEqual(["b"]);
    expect(kept(by("packed"), { said: "" })).toEqual(["a", "b", "c"]);
  });

  it("refuses a range over a list or over text for a number, and says how to hold a number instead", () => {
    const range = (type: "string" | "string-list", initial: string | string[]) => checkCompositionGraph(
      wired({ least: { type, initial } }, [{ op: "select-field", key: "least", field: "value" }], [{ sectionId: "table-1", op: "filter-range", field: "stars", key: "least", side: "from" }]), sections).join("; ");
    expect(range("string-list", [])).toContain("a range compares one value");
    expect(range("string", "")).toMatch(/hold it in a number key.*map-field/u);
  });

  it("shows everything again once a control is emptied, whatever its key holds", () => {
    const empty = (state: CompositionGraph["state"], steps: CompositionGraph["on"][number]["steps"], current: GraphValues) => {
      const outcome = applyGraphEvent(wired(state, steps, []), current, { sectionId: "choice-1", definitionId: "canvas.choice@1", event: "choice.change", payload: { value: "" } });
      return outcome.ok ? outcome.values : outcome.problem;
    };
    expect(empty({ genre: { type: "string", initial: "Novel" } }, [{ op: "select-field", key: "genre", field: "value" }], { genre: "Essay" })).toEqual({ genre: "" });
    expect(empty({ genre: { type: "string", initial: "" } }, [{ op: "map-field", key: "genre", field: "value", map: { e: "Essay" } }], { genre: "Essay" })).toEqual({ genre: "" });
    // What a rule says about an empty value still wins.
    expect(empty({ genre: { type: "string", initial: "" } }, [{ op: "map-field", key: "genre", field: "value", map: { e: "Essay" }, fallback: "Novel" }], { genre: "Essay" })).toEqual({ genre: "Novel" });
    expect(empty({ least: { type: "number", initial: 1 } }, [{ op: "select-field", key: "least", field: "value" }], { least: 4 })).toEqual({ least: 1 });
    expect(empty({ picked: { type: "string-list", initial: ["a"] } }, [{ op: "select-field", key: "picked", field: "value" }], { picked: ["b"] })).toEqual({ picked: [] });
    expect(empty({ picked: { type: "string-list", initial: [] } }, [{ op: "append", key: "picked", field: "value" }], { picked: ["b"] })).toEqual({ picked: ["b"] });
  });

  it("gives a choice back the option its rule turned into the value the surface holds", () => {
    const choice = (props: Record<string, unknown>) => ({ sectionId: "choice-1", definitionId: "canvas.choice@1", props });
    const graph = wired({ genre: { type: "string", initial: "" } },
      [{ op: "map-field", key: "genre", field: "value", map: { All: "", Essays: "Essay", Novels: "Novel", Stories: "Novel" } }], []);
    expect(graphFeedState(graph, { genre: "Essay" }, choice({ kind: "select" }))).toEqual({ value: "Essays" });
    expect(graphFeedState(graph, { genre: "" }, choice({ kind: "select" }))).toEqual({ value: "All" });
    // Two options stand for it, so neither is claimed to be the one chosen.
    expect(graphFeedState(graph, { genre: "Novel" }, choice({ kind: "select" }))).toEqual({});
    const toggled = wired({ packed: { type: "string", initial: "" } }, [{ op: "map-field", key: "packed", field: "value", map: { true: "false", false: "" } }], []);
    expect(graphFeedState(toggled, { packed: "false" }, choice({ kind: "toggle" }))).toEqual({ value: true });
    expect(graphFeedState(toggled, { packed: "" }, choice({ kind: "toggle" }))).toEqual({ value: false });
  });
});
