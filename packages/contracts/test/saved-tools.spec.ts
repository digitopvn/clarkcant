import { describe, expect, it } from "vitest";

import {
  MAX_SAVED_TOOL_FILE_BYTES,
  type SavedToolRecipe,
  isPersonOnlyRoute,
  nestsDeeperThan,
  readSavedToolFile,
  readUnknownSavedTool,
  savedToolBlockers,
  savedToolBindingSchema,
  savedToolOpenRequestSchema,
  savedToolProblems,
  savedToolRecipeSchema,
} from "../src/index.ts";

const digest = `sha256:${"a".repeat(64)}`;
const table = { id: "canvas.table@1", version: "1.0.0", digest };

function drafted(change: (draft: Record<string, never>) => void = () => undefined): unknown {
  const draft = {
    schemaVersion: 1,
    name: "Expenses",
    title: "Expenses by day",
    inputs: [{ inputId: "data-1", label: "Expenses", rows: "many", maxRows: 500, fields: [
      { key: "item", label: "Item", type: "text", cell: "text", required: true },
      { key: "cost", label: "Cost", type: "number", cell: "number", unit: { kind: "currency", code: "USD" }, required: true, knownAs: ["Amount"] },
    ] }],
    composition: {
      schemaVersion: 2, compositionId: "saved-tool", instanceId: "saved-tool", templateId: "layout", templateVersion: "1", catalogDigest: "saved-tool",
      sections: [{
        sectionId: "table-1", slot: "table", definitionRef: table, dataRefs: ["input:data-1"], textAlternative: "Expenses",
        props: { title: "Expenses", datasetRef: "input:data-1", columns: [{ key: "item", label: "Item" }, { key: "cost", label: "Cost" }] },
      }],
      initialState: { period: "week", timezone: "UTC" },
      actions: [],
      provenance: { createdAt: "2026-12-01T09:00:00.000Z", selector: { mode: "explicit", policyVersion: "1" }, sourceRevisions: [], templateId: "layout", templateVersion: "1" },
      layout: { kind: "stack", children: [{ kind: "widget", sectionId: "table-1" }] },
    },
    fills: [], options: [], components: [table], actions: [], needs: [],
    provenance: { createdAt: "2026-12-01T09:00:00.000Z", from: "mini-app", templateId: "layout", templateVersion: "1" },
    textFallback: "Expenses by day.",
  };
  change(draft as never);
  return draft;
}
const recipe = (change?: Parameters<typeof drafted>[0]): SavedToolRecipe => savedToolRecipeSchema.parse(drafted(change));

const fileOf = (tool: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: "clarkcant.saved-tool", schemaVersion: 1, exportedAt: "2026-12-01T09:00:00.000Z", tool, digest, ...extra });
const read = (text: string) => readSavedToolFile(text, () => digest);
const set = (path: string, value: unknown) => (draft: Record<string, never>): void => {
  const parts = path.split(".");
  let at: Record<string, unknown> = draft;
  for (const part of parts.slice(0, -1)) at = at[part] as Record<string, unknown>;
  at[parts.at(-1) as string] = value;
};

describe("a saved tool's own shape", () => {
  it("is whole when every reference leads to something in it", () => {
    expect(savedToolProblems(recipe())).toEqual([]);
    expect(savedToolBlockers(recipe())).toEqual([]);
  });

  it.each([
    ["a dataset of the node it was made on", "composition.sections.0.dataRefs", ["stated_4k2j9x8a7b6c5d"]],
    ["an input it does not declare", "composition.sections.0.dataRefs", ["input:data-9"]],
    ["parts it does not list", "components", []],
    ["a source it was made from", "composition.provenance.sourceRevisions", [{ ref: "x", revision: "1", freshness: "cached" }]],
  ])("is refused with %s", (_what, path, value) => {
    const parsed = savedToolRecipeSchema.safeParse(drafted(set(path, value)));
    expect(parsed.success && savedToolProblems(parsed.data).length === 0).toBe(false);
  });

  it("does not take a field it has no meaning for", () => {
    expect(() => recipe(set("run", "x"))).toThrow();
    expect(() => recipe(set("inputs.0.fields.0.default", "x"))).toThrow();
  });
});

describe("what may not be in a file", () => {
  it.each([
    ["path", "/home/someone/reports/q4.csv"],
    ["path", "Saved in C:\\Users\\someone\\q4.csv"],
    ["path", "\\\\server\\share\\q4"],
    ["path", "~/reports/q4.csv"],
    ["path", "file:///srv/data/q4.csv"],
    ["token", `ghp_${"A".repeat(36)}`],
    ["personal", "Ask someone@example.com"],
    ["code", "<img src=x onerror=alert(1)>"],
    ["code", "＜script＞alert(1)＜/script＞"],
    ["code", "javascript:alert(1)"],
    ["code", "rows => { fetch(1) }"],
    ["code", "function (rows) { return rows }"],
    ["code", "$(curl example.invalid)"],
    ["link", "https://example.invalid/pixel.png"],
    ["link", "//example.invalid/pixel.png"],
    ["reference", "stated_mxzx760g9b1977n"],
  ])("a %s in a title: %s", (kind, text) => {
    const blockers = savedToolBlockers(recipe(set("composition.sections.0.props.title", text)));
    expect(blockers.map((blocker) => blocker.kind)).toContain(kind);
    // The place is named by the part's id, because its name is the problem.
    expect(blockers.every((blocker) => blocker.where.startsWith("table-1"))).toBe(true);
    expect(JSON.stringify(blockers)).not.toContain(text);
  });

  it.each(["Cost (USD) > 100", "24/12", "Input / output", "Chi phí < 5 triệu", "on time = yes", "A => B", "Total: $1,200", "Eval (final)"])("ordinary words stay ordinary: %s", (text) => {
    expect(savedToolBlockers(recipe(set("composition.sections.0.props.title", text)))).toEqual([]);
  });

  it("an example row, a handler and a hidden setting, wherever they are", () => {
    const sample = { inputs: [{ inputId: "data-1", rows: [{ item: "Taxi", cost: 3 }] }] };
    expect(savedToolBlockers(recipe(set("sample", sample))).map((blocker) => blocker.kind)).toEqual(["sample"]);
    expect(savedToolBlockers(recipe(set("composition.sections.0.props.onClick", "go"))).map((blocker) => blocker.kind)).toEqual(["code"]);
    expect(savedToolBlockers(recipe(set("composition.sections.0.props.imageRef", "picture"))).map((blocker) => blocker.kind)).toEqual(["reference"]);
    expect(savedToolBlockers(recipe(set("inputs.0.fields.0.knownAs", ["/Users/someone/a/b.csv"]))).map((blocker) => blocker.kind)).toEqual(["path"]);
  });
});

describe("reading a file nobody vouches for", () => {
  it("answers with the tool only when every check passes", () => {
    const answer = read(fileOf(recipe()));
    expect(answer).toEqual({ ok: true, recipe: recipe(), digest: (JSON.parse(fileOf(recipe())) as { digest: string }).digest });
  });

  it.each([
    ["too-large", `"${"x".repeat(MAX_SAVED_TOOL_FILE_BYTES)}"`],
    ["too-deep", `{"format":"clarkcant.saved-tool","tool":${"[".repeat(60)}${"]".repeat(60)}}`],
    ["not-json", "{"],
    ["not-a-tool", "[]"],
    ["not-a-tool", '{"format":"something-else","schemaVersion":1}'],
    ["not-a-tool", '{"format":"clarkcant.saved-tool","schemaVersion":"1"}'],
    ["invalid", fileOf({ ...recipe(), title: 5 })],
    ["changed", fileOf(recipe(), { digest: `sha256:${"b".repeat(64)}` })],
  ])("refuses it as %s", (code, text) => {
    expect(read(text)).toMatchObject({ ok: false, answer: { status: "refused", code } });
  });

  it("names the fields it does not know instead of dropping them", () => {
    expect(read(fileOf({ ...recipe(), autorun: true }))).toEqual({ ok: false, answer: { status: "refused", code: "unknown-fields", fields: ["tool.autorun"] } });
    expect(read(fileOf({ ...recipe(), sample: { inputs: [] } }))).toEqual({ ok: false, answer: { status: "refused", code: "unknown-fields", fields: ["tool.sample"] } });
  });

  it("shows a later version only by its name and its plain words", () => {
    const later = fileOf({ name: "Later", textFallback: "Shows expenses.\nSee https://example.invalid/x", sections: "?" }, { schemaVersion: 2 });
    expect(read(later)).toEqual({ ok: false, answer: { status: "newer-version", schemaVersion: 2, name: "Later", textFallback: "Shows expenses." } });
    expect(readUnknownSavedTool({ name: "<script>x</script>", textFallback: 4 })).toEqual({});
  });

  it("counts nesting without being misled by brackets in text", () => {
    expect(nestsDeeperThan('{"a":"[[[[\\"[[[["}', 1)).toBe(false);
    expect(nestsDeeperThan("[[[]]]", 2)).toBe(true);
  });
});

describe("requests about a tool", () => {
  it("have no default answer for another currency and allow nothing unless it is named", () => {
    expect(savedToolBindingSchema.safeParse({ inputId: "data-1", sourceId: "file", fields: { cost: { column: "x", convert: { how: "rate" } } } }).success).toBe(false);
    expect(savedToolOpenRequestSchema.parse({ conversationId: "c", requestId: "request-1", sources: [] }).allow).toBeUndefined();
  });

  it("change or export a tool only from the person's own screen", () => {
    for (const [method, path] of [["POST", "/saved-tools"], ["POST", "//saved-tools/x/open"], ["DELETE", "/saved-tools/x"], ["GET", "/saved-tools/x/export?withoutSample=1"], ["POST", "/saved-tools/import"]] as const) {
      expect(isPersonOnlyRoute(method, path)).toBe(true);
    }
    expect([isPersonOnlyRoute("GET", "/saved-tools"), isPersonOnlyRoute("GET", "/saved-tools/x")]).toEqual([false, false]);
  });
});
