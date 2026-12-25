import { createContext, useContext } from "react";

import { type CellValue, type CompositionColumn, type CompositionDataSpec, type CompositionEdit, type CompositionTable, type DerivedRow, type DerivedTable, type PartLocale, dateOrderOf, readAmount, readWrittenDay, typedDay, writeAmount } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";

/**
 * What a part of a composed surface may do with the rows it shows.
 *
 * Only a composed surface with tables provides one. A widget drawn anywhere else, in the library or on its own, finds
 * none and shows what its props say without offering a change that would go nowhere.
 */
export interface PartHost {
  sectionId: string;
  locale: PartLocale;
  editable: boolean;
  spec: CompositionDataSpec;
  /** Every table of the surface, so a row can be named by the row it follows. */
  tables: readonly DerivedTable[];
  /** The tables this part shows. */
  shown: readonly DerivedTable[];
  edit: (edit: CompositionEdit, gesture?: string) => boolean;
  draft: (edit: CompositionEdit | undefined) => void;
}

const PartHostContext = createContext<PartHost | undefined>(undefined);
export const PartHostProvider = PartHostContext.Provider;
export const usePartHost = (): PartHost | undefined => useContext(PartHostContext);

export function findRow(host: Pick<PartHost, "tables">, table: string, row: string): { table: DerivedTable; row: DerivedRow } | undefined {
  const found = host.tables.find((entry) => entry.key === table);
  const at = found?.rows.find((entry) => entry.id === row);
  return found === undefined || at === undefined ? undefined : { table: found, row: at };
}

/** The table whose rows a column names, when the column is how one row follows another. */
export function followedTable(table: CompositionTable, column: CompositionColumn): string | undefined {
  return table.follows?.find((follows) => follows.by === column.key)?.table;
}

/** What a value typed for this column has to be, in the person's language. */
export function wantedText(t: (key: MessageKey) => string, column: CompositionColumn, format: (value: number) => string, typed?: CellValue): string {
  if (column.type === "date") return t("composition.value.date");
  if (column.type !== "number") return t("composition.value.notAccepted");
  if (typeof typed === "number" && Math.abs(typed) > Number.MAX_SAFE_INTEGER) return fillMessage(t("composition.value.tooLarge"), { max: format(Number.MAX_SAFE_INTEGER) });
  if (column.min !== undefined && column.max !== undefined) return fillMessage(t("composition.value.between"), { min: format(column.min), max: format(column.max) });
  if (column.min !== undefined) return fillMessage(t("composition.value.atLeast"), { min: format(column.min) });
  if (column.max !== undefined) return fillMessage(t("composition.value.atMost"), { max: format(column.max) });
  return t("composition.value.number");
}

/** The columns that say where a row is on a map. */
export function placeColumns(table: Pick<CompositionTable, "roles">): readonly string[] {
  const place = table.roles?.place;
  return place === undefined ? [] : [place.longitude, place.latitude];
}

/** Read what a person typed for a column. Nothing typed is no value; what cannot be read is undefined. */
export function typedValue(column: Pick<CompositionColumn, "type">, text: string, locale: PartLocale, place = false): CellValue | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (column.type === "date") {
    const read = readWrittenDay(trimmed, dateOrderOf(locale));
    return read.kind === "day" ? read.day : undefined;
  }
  return column.type === "number" ? readAmount(trimmed, locale, !place) : trimmed;
}

/** The two days a typed date could be, when only the person can say which one they mean. */
export function daysItCouldBe(column: Pick<CompositionColumn, "type">, text: string, locale: PartLocale): readonly string[] {
  const read = column.type === "date" ? readWrittenDay(text, dateOrderOf(locale)) : undefined;
  return read?.kind === "either" ? read.days : [];
}

/** A value as it stands in a field, which `typedValue` reads back unchanged. */
export const typedText = (value: CellValue | undefined, locale: PartLocale, type?: CompositionColumn["type"]): string =>
  value === null || value === undefined ? "" : typeof value === "number" ? writeAmount(value, locale) : type === "date" ? typedDay(String(value), locale) : String(value);

/** Move the focus to the surface's Undo after the thing that held it is gone, since undoing is the likeliest next press. */
export function focusUndo(from: Element): void {
  const surface = from.closest(".cc-surface");
  requestAnimationFrame(() => surface?.querySelector<HTMLElement>("[data-composition-undo]")?.focus());
}

/** Puts focus in the row that now holds a cell, unless the person has already moved it somewhere that still exists. */
export function focusRow(surface: Element | null, cell: string): void {
  requestAnimationFrame(() => {
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const found = [...surface?.querySelectorAll<HTMLElement>("[data-cell]") ?? []].find((element) => element.dataset.cell === cell);
    (found?.closest("tr") ?? found)?.querySelector<HTMLElement>("button, input, select")?.focus();
  });
}
