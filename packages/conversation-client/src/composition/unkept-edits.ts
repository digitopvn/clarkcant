import {
  type CellValue,
  type CompositionColumn,
  type CompositionDataSpec,
  type CompositionDocument,
  type CompositionEdit,
  type CompositionEditContext,
  type DerivedTable,
  type EditSummary,
  type PartLocale,
  applyCompositionEdit,
  formatCell,
} from "@clarkcant/contracts";

/**
 * Changes a person made that the node did not keep.
 *
 * Somebody else can change the same surface first: Clark in the conversation, or another window. The node then refuses
 * the later change, because it was made on rows that are no longer there, and the page shows the newer rows. What the
 * person had typed must not go with the older ones. It is kept here, said next to the newest values, and put back only
 * when they ask.
 */
export interface UnkeptEdit {
  operation: "data.edit" | "data.propose";
  edit: CompositionEdit;
  gesture: string;
  summary?: EditSummary;
  /** `outdated`: the surface had changed meanwhile. `refused`: the node decided against it. `unknown`: no answer came. */
  answer: "outdated" | "refused" | "unknown";
  /** The document on screen when it was sent. Nothing is said until the node has been read again. */
  base: CompositionDocument;
}

export const MAX_UNKEPT = 20;

/** Add one, in the place of an earlier one of the same gesture: a held key only ever means where it ended. */
export function withUnkept(entries: readonly UnkeptEdit[], entry: UnkeptEdit): UnkeptEdit[] {
  return [...entries.filter((held) => held.gesture !== entry.gesture), entry].slice(-MAX_UNKEPT);
}

/** Forget what a later change of the same gesture has replaced, now that the node kept that one. */
export function withoutGesture(entries: readonly UnkeptEdit[], gesture: string): readonly UnkeptEdit[] {
  return entries.some((entry) => entry.gesture === gesture) ? entries.filter((entry) => entry.gesture !== gesture) : entries;
}

/**
 * The ones still missing from what the node holds now.
 *
 * A change whose answer was lost may have been kept all the same, and somebody else may have made the same one. Neither
 * is offered again.
 */
export function stillUnkept(entries: readonly UnkeptEdit[], document: CompositionDocument, context: CompositionEditContext): UnkeptEdit[] {
  return entries.filter((entry) => {
    if (entry.base === document) return false;
    if (entry.answer === "unknown" && document.past.some((step) => step.gesture === entry.gesture)) return false;
    if (entry.operation === "data.propose") return JSON.stringify(document.pending?.edit) !== JSON.stringify(entry.edit);
    const outcome = applyCompositionEdit(document, entry.edit, context);
    return !outcome.ok || outcome.changed;
  });
}

export interface UnkeptValue {
  label: string;
  /** What the surface holds now; absent where there is nothing to compare with. */
  now?: string;
  mine: string;
}

/** What the person had written, value by value, beside what is there now. */
export function unkeptValues(edit: CompositionEdit, spec: CompositionDataSpec, derived: readonly DerivedTable[], locale: PartLocale, words: { none: string; note: string; example: string; step: string }): UnkeptValue[] {
  const table = "table" in edit ? spec.tables.find((entry) => entry.key === edit.table) : undefined;
  const row = "row" in edit ? derived.find((entry) => entry.key === table?.key)?.rows.find((entry) => entry.id === edit.row) : undefined;
  const say = (value: CellValue | undefined, column: CompositionColumn | undefined) => (column === undefined ? String(value ?? "") : formatCell(value, column, locale)) || words.none;
  const cells = (values: Readonly<Record<string, CellValue>>) => Object.entries(values).map(([field, value]): UnkeptValue => {
    const column = table?.columns.find((entry) => entry.key === field);
    return { label: column?.label ?? field, ...(row === undefined ? {} : { now: say(row.cells[field], column) }), mine: say(value, column) };
  });
  switch (edit.kind) {
    case "set":
    case "add":
      return cells(edit.cells);
    case "move": {
      const interval = table?.roles?.interval;
      if (interval === undefined) return [];
      return cells({ ...(edit.start === undefined ? {} : { [interval.start]: edit.start }), ...(edit.duration === undefined ? {} : { [interval.duration]: edit.duration }) });
    }
    case "sketch":
      return [
        ...(edit.sketch?.example === undefined ? [] : [{ label: words.example, mine: edit.sketch.example }]),
        ...(edit.sketch?.note === undefined || edit.sketch.note === "" ? [] : [{ label: words.note, mine: edit.sketch.note }]),
      ];
    case "gap":
      return edit.step === undefined ? [] : [{ label: words.step, mine: edit.step }];
    default:
      return [];
  }
}
