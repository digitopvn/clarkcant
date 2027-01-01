import { type ReactElement, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  type CompositionDataSpec,
  type CompositionDocument,
  type CompositionEdit,
  type PartRows,
  applyCompositionEdit,
  currentDataSpec,
  deriveTables,
  projectPart,
  startCompositionDocument,
} from "@clarkcant/contracts";

import { FILM, FILM_ROWS, editContext } from "../../contracts/test/composition-data-fixtures.ts";
import { CompositionBar } from "../src/composition/composition-bar.tsx";
import { describeSummary } from "../src/composition/describe-summary.ts";
import { PartFooter } from "../src/composition/part-footer.tsx";
import { type PartHost, PartHostProvider } from "../src/composition/part-host.tsx";
import { PicksView, placeBefore } from "../src/composition/picks-view.tsx";
import { RowFields } from "../src/composition/row-fields.tsx";
import { MAX_UNKEPT, type UnkeptEdit, afterLater, readUnkept, rememberUnkept, reviseUnkept, stillUnkept, unkeptValues, withUnkept, withoutGesture } from "../src/composition/unkept-edits.ts";
import type { CompositionHandle } from "../src/composition/use-composition.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";

const t = (key: MessageKey) => CATALOGS.vi[key];
const draw = (element: ReactElement) => renderToStaticMarkup(createElement(LocaleProvider, { value: { locale: "vi", setLocale: () => undefined, t }, children: element }));
const WORDS = { none: "trống", note: "Ghi chú", example: "Ví dụ", step: "Việc cần làm" };

function start(rows = FILM_ROWS): CompositionDocument {
  const opened = startCompositionDocument(FILM, rows);
  if (!opened.ok) throw new Error(opened.problems.join("; "));
  return opened.document;
}
function changed(document: CompositionDocument, edit: CompositionEdit, gesture?: string): CompositionDocument {
  const outcome = applyCompositionEdit(document, edit, editContext(FILM, gesture === undefined ? {} : { gesture }));
  if (!outcome.ok) throw new Error(outcome.problem);
  return outcome.document;
}
const LONGER: CompositionEdit = { kind: "set", table: "scenes", row: "s2", cells: { title: "Chợ nổi", length: 7 } };
const unkept = (base: CompositionDocument, extra: Partial<UnkeptEdit> = {}): UnkeptEdit => ({ operation: "data.edit", edit: LONGER, gesture: "g1", answer: "outdated", base, ...extra });

describe("a change the node did not keep", () => {
  it("is still the person's after the newest rows are read, and is gone once those rows say the same", () => {
    const base = start();
    const entries = [unkept(base)];
    // Nothing is said before the node has been read again: the newer rows are not known yet.
    expect(stillUnkept(entries, base, editContext(FILM))).toEqual([]);
    const elsewhere = changed(start(), { kind: "set", table: "scenes", row: "s2", cells: { length: 12 } });
    expect(stillUnkept(entries, elsewhere, editContext(FILM))).toEqual(entries);
    expect(stillUnkept(entries, changed(elsewhere, LONGER), editContext(FILM))).toEqual([]);
  });

  it("is not offered again when the answer was lost but the node had kept it", () => {
    const entries = [unkept(start(), { answer: "unknown" })];
    const kept = changed(start(), LONGER, "g1");
    // Somebody undid part of it since: the change was still made once.
    const since = changed(kept, { kind: "set", table: "scenes", row: "s2", cells: { length: 9 } });
    expect(stillUnkept(entries, since, editContext(FILM))).toEqual([]);
    expect(stillUnkept(entries, start(), editContext(FILM))).toHaveLength(1);
  });

  it("is offered when only an earlier move of the same burst arrived", () => {
    const move = (duration: number): CompositionEdit => ({ kind: "move", table: "scenes", row: "s2", duration });
    const lost = [unkept(start(), { answer: "unknown", edit: move(9) })];
    const earlier = changed(start(), move(7), "g1");
    expect(stillUnkept(lost, earlier, editContext(FILM))).toEqual(lost);
    // The same when somebody else changed another row after it.
    const later = changed(earlier, { kind: "set", table: "scenes", row: "s1", cells: { title: "Bình minh" } });
    expect(stillUnkept(lost, later, editContext(FILM))).toEqual(lost);
    expect(stillUnkept(lost, changed(earlier, move(9), "g1"), editContext(FILM))).toEqual([]);
  });

  it("is not made twice when a new row or a transformation was kept and only its answer was lost", () => {
    const add: CompositionEdit = { kind: "add", table: "scenes", cells: { title: "Cảnh mới", length: 3 } };
    const shorter: CompositionEdit = { kind: "transform", transform: { name: "Ngắn hơn", table: "scenes", set: [{ field: "length", to: { op: "multiply", args: [{ field: "length" }, 0.9] } }] } };
    for (const edit of [add, shorter]) expect(stillUnkept([unkept(start(), { answer: "unknown", edit })], changed(start(), edit, "g1"), editContext(FILM))).toEqual([]);
  });

  it("stays when its row is gone, so the words can still be read", () => {
    const base = start();
    const without = changed(start(), { kind: "remove", table: "scenes", row: "s2" });
    expect(stillUnkept([unkept(base)], without, editContext(FILM))).toHaveLength(1);
    const values = unkeptValues(LONGER, FILM, deriveTables(FILM, without.tables), "vi", WORDS);
    expect(values).toEqual([{ label: "Tên cảnh", mine: "Chợ nổi" }, { label: "Dài", mine: "7 s" }]);
  });

  it("keeps one entry for one gesture and only so many of them", () => {
    const base = start();
    const held = withUnkept([unkept(base)], unkept(base, { edit: { ...LONGER, cells: { length: 8 } } }));
    expect(held).toHaveLength(1);
    expect(held[0]?.edit).toMatchObject({ cells: { length: 8 } });
    const many = Array.from({ length: MAX_UNKEPT + 5 }).reduce<UnkeptEdit[]>((entries, _, index) => withUnkept(entries, unkept(base, { gesture: `g${String(index)}` })), []);
    expect(many).toHaveLength(MAX_UNKEPT);
    expect(withoutGesture(held, "g1")).toEqual([]);
    expect(withoutGesture(held, "g2")).toBe(held);
  });

  it("reads the values of a drag, a drawing's words and a step the person wrote", () => {
    const now = deriveTables(FILM, start().tables);
    expect(unkeptValues({ kind: "move", table: "scenes", row: "s2", duration: 7 }, FILM, now, "vi", WORDS)).toEqual([{ label: "Dài", now: "10 s", mine: "7 s" }]);
    expect(unkeptValues({ kind: "sketch", section: "sketch-1", sketch: { strokes: [], note: "gần bến" } }, FILM, now, "vi", WORDS)).toEqual([{ label: "Ghi chú", mine: "gần bến" }]);
    expect(unkeptValues({ kind: "gap", gap: "stems", choice: "manual", step: "Tách tiếng bằng tay" }, FILM, now, "vi", WORDS)).toEqual([{ label: "Việc cần làm", mine: "Tách tiếng bằng tay" }]);
  });

  it("is shown beside the newest values with one press to make it again, also on a screen that may only read", () => {
    const document = changed(start(), { kind: "set", table: "scenes", row: "s2", cells: { length: 12 } });
    const spec = currentDataSpec(FILM, document);
    const applied = applyCompositionEdit(start(), LONGER, editContext(FILM));
    const entry = unkept(start(), applied.ok && applied.summary !== undefined ? { summary: applied.summary } : {});
    const nothing = () => undefined;
    const handle = {
      spec, derived: deriveTables(spec, document.tables), sections: [], availability: {}, projected: new Map(), document, kept: document,
      editable: true, waiting: false, unkept: [entry], settleUnkept: nothing, edit: () => true, draft: nothing, propose: () => ({ ok: true }), step: nothing,
    } as unknown as CompositionHandle;
    const host = { sectionId: "", locale: "vi", editable: true, spec, tables: handle.derived, shown: [], edit: () => true, draft: nothing } as PartHost;
    const markup = draw(createElement(CompositionBar, { handle, host, history: false }));
    expect(markup).toContain('data-composition-unkept="1"');
    expect(markup).toContain("Dài: đang là “12 s”, bạn sửa thành “7 s”");
    expect(markup).toContain("Tên cảnh: đang là “Chợ sớm”, bạn sửa thành “Chợ nổi”");
    expect(markup).toContain('data-unkept-again="true"');
    const reading = draw(createElement(CompositionBar, { handle: { ...handle, editable: false }, host: { ...host, editable: false }, history: false }));
    expect(reading).toContain("bạn sửa thành “7 s”");
    expect(reading).not.toContain("data-unkept-again");
    expect(entry.summary === undefined ? "" : describeSummary(t, entry.summary, spec)).not.toBe("");
  });

  it("is said at once when the node cannot be reached, with nothing to compare it with and nothing to press yet", () => {
    const document = changed(start(), LONGER);
    const nothing = () => undefined;
    const handle = {
      spec: FILM, derived: deriveTables(FILM, document.tables), sections: [], availability: {}, projected: new Map(), document, kept: document,
      editable: true, waiting: false, unkept: [unkept(start(), { answer: "unreachable" })], unreached: true, settleUnkept: nothing, edit: () => true, draft: nothing, propose: () => ({ ok: true }), step: nothing,
    } as unknown as CompositionHandle;
    const host = { sectionId: "", locale: "vi", editable: true, spec: FILM, tables: handle.derived, shown: [], edit: () => true, draft: nothing } as PartHost;
    const markup = draw(createElement(CompositionBar, { handle, host, history: false }));
    expect(markup).toContain(CATALOGS.vi["composition.unkept.unreachable"]);
    expect(markup).toContain("Dài: “7 s”");
    expect(markup).not.toContain("đang là");
    expect(markup).not.toContain("data-unkept-again");
    expect(markup).not.toContain("data-unkept-drop");
  });
});

describe("a change not yet saved when the page is reloaded", () => {
  const tab = () => {
    const kept = new Map<string, string>();
    return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  };
  const words: Omit<UnkeptEdit, "base"> = { operation: "data.edit", edit: LONGER, gesture: "g1", answer: "unreachable", summary: { kind: "set", table: "scenes", row: "s2", name: "Chợ nổi", fields: ["title", "length"] } };

  it("comes back with the surface, and is judged against the first rows read", () => {
    const storage = tab();
    rememberUnkept("instance-1", "g1", { ...words, base: start() }, storage);
    // Signing this browser out removes everything under this prefix.
    expect([...storage.kept.keys()]).toEqual(["cc_unkept:instance-1"]);
    const back = readUnkept("instance-1", storage);
    expect(back).toEqual([words]);
    expect(stillUnkept(back, start(), editContext(FILM))).toEqual(back);
    // The node had it after all: the answer was what got lost.
    expect(stillUnkept(back, changed(start(), LONGER, "g1"), editContext(FILM))).toEqual([]);
    expect(readUnkept("instance-2", storage)).toEqual([]);
  });

  it("keeps nothing once the node has it, and reads nothing it cannot trust", () => {
    const storage = tab();
    rememberUnkept("instance-1", "g1", words, storage);
    rememberUnkept("instance-1", "g1", undefined, storage);
    expect(storage.kept.size).toBe(0);
    for (const bad of ["not json", "{}", JSON.stringify([{ ...words, edit: { kind: "drop-everything" } }]), JSON.stringify([{ ...words, answer: "fine" }]), JSON.stringify([null])]) {
      storage.kept.set("cc_unkept:instance-1", bad);
      expect(readUnkept("instance-1", storage)).toEqual([]);
    }
  });
});

describe("a change not yet saved that the person has since written over", () => {
  const held = (edit: CompositionEdit, extra: Partial<UnkeptEdit> = {}) => unkept(start(), { edit, ...extra });
  const after = (entry: UnkeptEdit, later: CompositionEdit) => afterLater(entry, later, "g2", FILM);
  const set = (cells: Record<string, string | number>, row = "s2"): CompositionEdit => ({ kind: "set", table: "scenes", row, cells });

  it("is gone when all of it was written over, so the value written last is the only one left to offer", () => {
    // Changed to seven while the node could not be reached, then back to what it was.
    expect(after(held(set({ length: 7 })), set({ length: 10 }))).toBeUndefined();
    expect(after(held({ kind: "move", table: "scenes", row: "s2", duration: 7 }), set({ length: 9 }))).toBeUndefined();
    expect(after(held(set({ length: 7 })), { kind: "move", table: "scenes", row: "s2", duration: 9 })).toBeUndefined();
    expect(after(held(set({ title: "Chợ nổi" })), { kind: "remove", table: "scenes", row: "s2" })).toBeUndefined();
    expect(after(held({ kind: "gap", gap: "stems", choice: "manual", step: "Cũ" }), { kind: "gap", gap: "stems", choice: "manual", step: "Mới" })).toBeUndefined();
  });

  it("keeps what the later change did not write", () => {
    expect(after(held(LONGER), set({ length: 10 }))?.edit).toEqual(set({ title: "Chợ nổi" }));
    for (const later of [set({ length: 9 }, "s1"), set({ rate: 1 }), { kind: "rank", table: "audio", rank: { by: { field: "start" }, order: "asc", label: "Sớm trước" } } as CompositionEdit]) {
      const entry = held(set({ length: 7 }));
      expect(after(entry, later), JSON.stringify(later)).toBe(entry);
    }
  });

  it("puts a later value on a row that was added and not yet saved", () => {
    const added = held({ kind: "add", table: "scenes", cells: { title: "Cảnh mới", length: 3 } }, { summary: { kind: "add", table: "scenes", row: "r1", name: "Cảnh mới", fields: ["title", "length"] } });
    expect(after(added, set({ length: 5 }, "r1"))?.edit).toEqual({ kind: "add", table: "scenes", cells: { title: "Cảnh mới", length: 5 } });
    expect(after(added, { kind: "remove", table: "scenes", row: "r1" })).toBeUndefined();
  });

  it("is left alone by the next move of its own drag, and by a proposal that writes nothing yet", () => {
    const moving = held({ kind: "move", table: "scenes", row: "s2", duration: 7 });
    expect(afterLater(moving, set({ length: 8 }), "g1", FILM)).toBe(moving);
    const proposed = held(set({ length: 7 }), { operation: "data.propose" });
    expect(after(proposed, set({ length: 8 }))).toBe(proposed);
  });

  it("is written over in what is kept through a reload too, in the same order", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
    const words = (gesture: string, edit: CompositionEdit) => ({ operation: "data.edit" as const, edit, gesture, answer: "unreachable" as const });
    rememberUnkept("instance-1", "g1", words("g1", LONGER), storage);
    rememberUnkept("instance-1", "g3", words("g3", set({ length: 9 }, "s1")), storage);
    reviseUnkept("instance-1", (entry) => afterLater(entry, set({ length: 10 }), "g2", FILM), storage);
    expect(readUnkept("instance-1", storage).map((entry) => entry.edit)).toEqual([set({ title: "Chợ nổi" }), set({ length: 9 }, "s1")]);
    reviseUnkept("instance-1", () => undefined, storage);
    expect(kept.size).toBe(0);
  });
});

describe("a part drawn from values nobody gave", () => {
  const footer = (spec: CompositionDataSpec, definitionId: string, rows: PartRows, source = FILM_ROWS) => {
    const opened = startCompositionDocument(spec, source);
    if (!opened.ok) throw new Error(opened.problems.join("; "));
    const tables = deriveTables(spec, opened.document.tables);
    const shown = tables.filter((table) => rows.tables.includes(table.key));
    const part = projectPart({ sectionId: "part-1", definitionId, props: {}, rows }, tables, undefined, {}, "vi");
    return draw(createElement(PartFooter, { part, definitionId, host: { sectionId: "part-1", locale: "vi", editable: false, spec, tables, shown, edit: () => true, draft: () => undefined } }));
  };

  it("names them under a chart or a total, and says nothing where only given values are drawn", () => {
    expect(footer(FILM, "canvas.bar@1", { tables: ["scenes"], value: "cost" })).toContain("Clark giả định: Mở đầu (Đơn giá), Chợ sớm (Đơn giá), Kết (Đơn giá).");
    expect(footer(FILM, "canvas.details@1", { tables: ["scenes"] })).toContain('data-part-assumed="3"');
    expect(footer(FILM, "canvas.bar@1", { tables: ["scenes"], value: "length" })).toBe("");
  });

  it("leaves it to the cells of a table, unless the table does not show the assumed column", () => {
    expect(footer(FILM, "canvas.table@1", { tables: ["scenes"] })).toBe("");
    expect(footer(FILM, "canvas.table@1", { tables: ["scenes"], fields: ["title", "cost"] })).toContain('data-part-assumed="3"');
  });

  it("offers to say an assumed value is right, where the values of one row are fields and only while they can be changed", () => {
    const tables = deriveTables(FILM, start().tables);
    const [table] = tables;
    const [row] = table?.rows ?? [];
    if (table === undefined || row === undefined) throw new Error("no row");
    const fields = (editable: boolean) => draw(createElement(RowFields, { host: { sectionId: "part-1", locale: "vi", editable, spec: FILM, tables, shown: [table], edit: () => true, draft: () => undefined }, table, row }));
    expect(fields(true).match(/data-origin-confirm="[^"]*"/gu)).toEqual(['data-origin-confirm="scenes.rate"']);
    expect(fields(true)).toContain('aria-label="Đúng rồi: Đơn giá của Mở đầu là 1.000 đ/s"');
    expect(fields(false)).not.toContain("data-origin-confirm");
  });

  it("calls the whole part an example when nothing under it was given", () => {
    const [scenes] = FILM.tables;
    if (scenes === undefined) throw new Error("no table");
    const spec = { tables: [{ ...scenes, origin: "assumed" as const }] };
    for (const widget of ["canvas.bar@1", "canvas.table@1", "canvas.track@1"]) {
      expect(footer(spec, widget, { tables: ["scenes"] }, { scenes: FILM_ROWS.scenes ?? [] })).toContain("chưa phải số thật");
    }
  });
});

describe("candidates put in order by hand", () => {
  const spec: CompositionDataSpec = {
    tables: [{ key: "wines", label: "Rượu", origin: "user", rowId: "id", columns: [{ key: "name", label: "Tên", type: "text" }, { key: "score", label: "Điểm", type: "number" }, { key: "use", label: "Chọn", type: "boolean" }], roles: { label: "name", choose: { field: "use", mode: "one" } } }],
  };
  const rows = { wines: [{ id: "a", name: "A", score: 7, use: null }, { id: "b", name: "B", score: 9, use: null }, { id: "c", name: "C", score: 8, use: null }] };
  const cards = (given: CompositionDataSpec) => {
    const opened = startCompositionDocument(given, rows);
    if (!opened.ok) throw new Error(opened.problems.join("; "));
    const tables = deriveTables(given, opened.document.tables);
    const part = projectPart({ sectionId: "picks-1", definitionId: "canvas.picks@1", props: {}, rows: { tables: ["wines"] } }, tables, undefined, {}, "vi");
    const host: PartHost = { sectionId: "picks-1", locale: "vi", editable: true, spec: given, tables, shown: tables, edit: () => true, draft: () => undefined };
    return draw(createElement(PartHostProvider, { value: host, children: createElement(PicksView, { definitionId: "canvas.picks@1", props: part.props } as never) }));
  };

  it("offers no move while a rule decides the order, and names the rule instead", () => {
    expect(cards(spec).match(/data-pick-move/gu)).toHaveLength(6);
    const [table] = spec.tables;
    if (table === undefined) throw new Error("no table");
    const ruled = cards({ tables: [{ ...table, rank: { by: { field: "score" }, order: "desc", label: "Điểm cao nhất" } }] });
    expect(ruled).not.toContain("data-pick-move");
    expect(ruled).toContain("Đang xếp theo: Điểm cao nhất");
  });

  it("moves past the card shown next to it, not past a row that is not shown", () => {
    const all = ["a", "x", "b", "y", "c"];
    const shown = ["a", "b", "c"];
    expect([placeBefore(all, shown, "b", -1), placeBefore(all, shown, "a", 1), placeBefore(all, shown, "b", 1)]).toEqual(["a", "y", null]);
    expect([placeBefore(all, shown, "a", -1), placeBefore(all, shown, "c", 1), placeBefore(all, shown, "gone", 1)]).toEqual([undefined, undefined, undefined]);
  });
});
