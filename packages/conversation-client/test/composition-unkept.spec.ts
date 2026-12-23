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
import { describeSummary } from "../src/composition/composition-view.ts";
import { PartFooter } from "../src/composition/part-footer.tsx";
import type { PartHost } from "../src/composition/part-host.tsx";
import { MAX_UNKEPT, type UnkeptEdit, stillUnkept, unkeptValues, withUnkept, withoutGesture } from "../src/composition/unkept-edits.ts";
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

  it("calls the whole part an example when nothing under it was given", () => {
    const [scenes] = FILM.tables;
    if (scenes === undefined) throw new Error("no table");
    const spec = { tables: [{ ...scenes, origin: "assumed" as const }] };
    for (const widget of ["canvas.bar@1", "canvas.table@1", "canvas.track@1"]) {
      expect(footer(spec, widget, { tables: ["scenes"] }, { scenes: FILM_ROWS.scenes ?? [] })).toContain("chưa phải số thật");
    }
  });
});
