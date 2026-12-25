import {
  compositionEditSchema,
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
  stepCompositionHistory,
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
  /**
   * `outdated`: the surface had changed meanwhile. `refused`: the node decided against it. `unknown`: no answer came.
   * `unreachable`: the node could not be asked, so this is said at once rather than after the next read.
   */
  answer: (typeof ANSWERS)[number];
  /**
   * The document on screen when it was sent. Nothing is said until the node has been read again. Absent for one kept
   * through a reload: whatever is read after it is newer.
   */
  base?: CompositionDocument | undefined;
}

const ANSWERS = ["outdated", "refused", "unknown", "unreachable"] as const;

export const MAX_UNKEPT = 20;

/** Add one, in the place of an earlier one of the same gesture: a held key only ever means where it ended. */
export function withUnkept(entries: readonly UnkeptEdit[], entry: UnkeptEdit): UnkeptEdit[] {
  return [...entries.filter((held) => held.gesture !== entry.gesture), entry].slice(-MAX_UNKEPT);
}

/**
 * What is left of an earlier change once the person has written over it: their last value is the one that counts.
 *
 * Only what the later edit writes is taken out, so the rest of an earlier one is still theirs to put back. A row added
 * earlier takes the later values, since the row it would be written on does not exist until it is added again.
 */
export function overwritten(earlier: UnkeptEdit["edit"], later: CompositionEdit, spec: CompositionDataSpec, added?: string): CompositionEdit | undefined {
  if (later.kind === "rank") return earlier.kind === "rank" && earlier.table === later.table ? undefined : earlier;
  if (later.kind === "sketch") return earlier.kind === "sketch" && earlier.section === later.section ? undefined : earlier;
  if (later.kind === "part") return earlier.kind === "part" && earlier.section === later.section ? undefined : earlier;
  if (later.kind === "gap") return earlier.kind === "gap" && earlier.gap === later.gap ? undefined : earlier;
  if (!("row" in later) || !("table" in later)) return earlier;
  if (earlier.kind === "add") {
    if (earlier.table !== later.table || added !== later.row) return earlier;
    if (later.kind === "remove") return undefined;
    return later.kind === "set" ? { ...earlier, cells: { ...earlier.cells, ...later.cells } } : earlier;
  }
  if (!("row" in earlier) || !("table" in earlier) || earlier.table !== later.table || earlier.row !== later.row) return earlier;
  if (later.kind === "remove") return undefined;
  if (later.kind === "place") return earlier.kind === "place" ? undefined : earlier;
  const table = spec.tables.find((entry) => entry.key === later.table);
  const interval = table?.roles?.interval;
  const written: readonly (string | undefined)[] =
    later.kind === "set" ? Object.keys(later.cells)
    : later.kind === "move" ? [later.start === undefined ? undefined : interval?.start, later.duration === undefined ? undefined : interval?.duration]
    : later.kind === "choose" ? [table?.roles?.choose?.field]
    : [];
  if (earlier.kind === "choose") return written.includes(table?.roles?.choose?.field) ? undefined : earlier;
  if (earlier.kind === "set") {
    const left = Object.entries(earlier.cells).filter(([field]) => !written.includes(field));
    return left.length === Object.keys(earlier.cells).length ? earlier : left.length === 0 ? undefined : { ...earlier, cells: Object.fromEntries(left) };
  }
  if (earlier.kind === "move" && interval !== undefined) {
    const { start, duration, ...move } = earlier;
    const keptStart = written.includes(interval.start) ? undefined : start;
    const keptDuration = written.includes(interval.duration) ? undefined : duration;
    if (keptStart === start && keptDuration === duration) return earlier;
    if (keptStart === undefined && keptDuration === undefined) return undefined;
    return { ...move, ...(keptStart === undefined ? {} : { start: keptStart }), ...(keptDuration === undefined ? {} : { duration: keptDuration }) };
  }
  return earlier;
}

/** One change not yet kept, as it stands after the person's later one; nothing when all of it was written over. */
export function afterLater<T extends Omit<UnkeptEdit, "answer" | "base">>(held: T, later: CompositionEdit, gesture: string, spec: CompositionDataSpec): T | undefined {
  // The moves of one gesture replace each other by name, and a proposal writes nothing yet.
  if (held.gesture === gesture || held.operation !== "data.edit") return held;
  const left = overwritten(held.edit, later, spec, held.summary?.row);
  return left === undefined ? undefined : left === held.edit ? held : { ...held, edit: left };
}

/** Forget what a later change of the same gesture has replaced, now that the node kept that one. */
export function withoutGesture(entries: readonly UnkeptEdit[], gesture: string): readonly UnkeptEdit[] {
  return entries.some((entry) => entry.gesture === gesture) ? entries.filter((entry) => entry.gesture !== gesture) : entries;
}

/** The document as it was right after the last step of a gesture, or nothing when the node holds no step of it. */
function afterGesture(document: CompositionDocument, gesture: string): CompositionDocument | undefined {
  if (!document.past.some((step) => step.gesture === gesture)) return undefined;
  let at = document;
  while (at.past[at.past.length - 1]?.gesture !== gesture) {
    const back = stepCompositionHistory(at, "undo");
    if (!back.ok) return undefined;
    at = back.document;
  }
  return at;
}

/**
 * The ones still missing from what the node holds now.
 *
 * A change whose answer was lost may have been kept all the same, and somebody else may have made the same one. Neither
 * is offered again. A burst of moves is one step under one name, so finding the name only says that the burst began:
 * the last move of it is looked for by where it put the row.
 */
export function stillUnkept(entries: readonly UnkeptEdit[], document: CompositionDocument, context: CompositionEditContext): UnkeptEdit[] {
  return entries.filter((entry) => {
    if (entry.base === document) return false;
    const kept = entry.answer === "unknown" || entry.answer === "unreachable" ? afterGesture(document, entry.gesture) : undefined;
    if (kept !== undefined) {
      if (entry.edit.kind !== "move" && entry.edit.kind !== "place") return false;
      const last = applyCompositionEdit(kept, entry.edit, context);
      return last.ok && last.changed;
    }
    if (entry.operation === "data.propose") return JSON.stringify(document.pending?.edit) !== JSON.stringify(entry.edit);
    const outcome = applyCompositionEdit(document, entry.edit, context);
    return !outcome.ok || outcome.changed;
  });
}

type UnkeptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** One entry for each surface. The prefix is what signing this browser out removes (`forgetEverythingKept`). */
const storageKey = (instanceId: string): string => `cc_unkept:${instanceId}`;

/** The tab's storage, as for a message half written (`saved-draft.ts`): kept through a reload and nowhere else. */
function tabStorage(): UnkeptStorage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** What this tab had not managed to save on a surface when it was last here. */
export function readUnkept(instanceId: string, storage = tabStorage()): UnkeptEdit[] {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(storageKey(instanceId)) ?? "[]");
    if (!Array.isArray(kept)) return [];
    return kept.slice(-MAX_UNKEPT).flatMap((value: unknown): UnkeptEdit[] => {
      const { operation, edit, gesture, answer, summary } = (value ?? {}) as Record<string, unknown>;
      const read = compositionEditSchema.safeParse(edit);
      if (!read.success || typeof gesture !== "string" || (operation !== "data.edit" && operation !== "data.propose")) return [];
      const said = ANSWERS.find((known) => known === answer);
      if (said === undefined) return [];
      const described = typeof summary === "object" && summary !== null && (summary as { kind?: unknown }).kind === read.data.kind;
      return [{ operation, edit: read.data, gesture, answer: said, ...(described ? { summary: summary as EditSummary } : {}) }];
    });
  } catch {
    return [];
  }
}

/** Put every change kept through a reload past `change`, in the order they were made. */
export function reviseUnkept(instanceId: string, change: (entry: UnkeptEdit) => UnkeptEdit | undefined, storage = tabStorage()): void {
  try {
    const kept = readUnkept(instanceId, storage);
    const next = kept.flatMap((entry) => change(entry) ?? []);
    if (next.length === kept.length && next.every((entry, index) => entry === kept[index])) return;
    if (next.length === 0) storage?.removeItem(storageKey(instanceId));
    else storage?.setItem(storageKey(instanceId), JSON.stringify(next));
  } catch {
    // As for `rememberUnkept`.
  }
}

/** Keep one change through a reload, or forget it when there is no entry: the node has it, or the person let it go. */
export function rememberUnkept(instanceId: string, gesture: string, entry?: UnkeptEdit, storage = tabStorage()): void {
  try {
    const others = readUnkept(instanceId, storage).filter((held) => held.gesture !== gesture);
    const entries = entry === undefined ? others : withUnkept(others, entry);
    if (entries.length === 0) storage?.removeItem(storageKey(instanceId));
    else storage?.setItem(storageKey(instanceId), JSON.stringify(entries.map(({ base: _base, ...entry }) => entry)));
  } catch {
    // Storage that is full or denied costs the copy, never the change on screen.
  }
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
