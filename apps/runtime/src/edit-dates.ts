import { type AppIntentLocale, type CompositionDataSpec, dateOrderOf, isIsoDay, readWrittenDay, writeDay } from "@clarkcant/contracts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An edit with the dates in its cells as the surface keeps them, from however the person wrote them.
 *
 * Clark passes on what it was told, and `3/4/2026` is one day in one language and two in another. A day only the person
 * can settle is asked about instead of kept.
 */
export function readEditDates(spec: CompositionDataSpec, edit: unknown, locale: AppIntentLocale): { ok: true; edit: unknown } | { ok: false; problem: string } {
  if (!isRecord(edit) || !isRecord(edit.cells)) return { ok: true, edit };
  const dates = new Map(spec.tables.find((table) => table.key === edit.table)?.columns.filter((column) => column.type === "date").map((column) => [column.key, column.label]));
  const cells: Record<string, unknown> = { ...edit.cells };
  for (const [field, value] of Object.entries(cells)) {
    const label = dates.get(field);
    if (label === undefined || typeof value !== "string" || value === "" || isIsoDay(value)) continue;
    const read = readWrittenDay(value, dateOrderOf(locale));
    if (read.kind === "either") {
      const [first, second] = read.days;
      return { ok: false, problem: `"${String(value).slice(0, 40)}" in "${label}" could be ${writeDay(first, locale)} (${first}) or ${writeDay(second, locale)} (${second}); ask the person which they mean, then write it as YYYY-MM-DD` };
    }
    if (read.kind === "day") cells[field] = read.day;
  }
  return { ok: true, edit: { ...edit, cells } };
}
