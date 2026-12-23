import type { ReactElement } from "react";

import { type DerivedTable, type ProjectedPart, TRACK_ID, isEditable, rowLabel } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { type PartHost, findRow } from "./part-host.tsx";
import { RowFields } from "./row-fields.tsx";

const REASON_KEYS: Readonly<Record<ProjectedPart["unplaced"][number]["reason"], MessageKey>> = {
  "no-place": "composition.unplaced.noPlace",
  "bad-place": "composition.unplaced.badPlace",
  "no-picture": "composition.unplaced.noPicture",
  "no-time": "composition.unplaced.noTime",
  "no-value": "composition.unplaced.noValue",
};
const SHOWN = 20;
const NAMED = 3;

/**
 * The values of these tables that nobody gave: Clark assumed them.
 *
 * A chart, a map or a track draws a number the same way wherever it came from, so the part has to say it in words.
 * `all` when nothing under it is anybody's own, which makes the whole drawing an example.
 */
export function assumedValues(tables: readonly DerivedTable[]): { all: boolean; count: number; names: string[] } {
  const given = tables.flatMap((table) => table.rows.flatMap((row) => table.spec.columns.flatMap((column) => {
    const origin = row.origins[column.key];
    return origin === undefined || origin === "calculated" || (row.cells[column.key] ?? null) === null
      ? [] : [{ assumed: origin === "assumed", name: `${rowLabel(table.spec, row)} (${column.label})` }];
  })));
  const assumed = given.filter((entry) => entry.assumed);
  return { all: assumed.length > 0 && assumed.length === given.length, count: assumed.length, names: assumed.slice(0, NAMED).map((entry) => entry.name) };
}

/**
 * What a part was given and could not draw, beside the drawing.
 *
 * A row with no coordinates is listed as having none and gets no pin, and the values that would place it can be typed
 * here. Rows left out only because there are too many are counted, so a part never looks complete when it is not.
 */
export function PartFooter({ part, host, definitionId }: { part: ProjectedPart; host: PartHost; definitionId: string }): ReactElement | null {
  const t = useT();
  const adds = definitionId === "canvas.table@1" ? host.shown[0] : undefined;
  const can = host.editable && adds !== undefined && adds.spec.columns.some((column) => isEditable(adds.spec, column));
  const assumed = assumedValues(host.shown);
  // A table marks each assumed value in its own cell.
  const says = assumed.count > 0 && (assumed.all || definitionId !== "canvas.table@1");
  if (part.unplaced.length === 0 && part.hidden === 0 && !can && !says) return null;
  const fieldsFor = (table: PartHost["shown"][number], reason: ProjectedPart["unplaced"][number]["reason"]): string[] => {
    const roles = table.spec.roles;
    const wanted = reason === "no-place" || reason === "bad-place" ? [roles?.place?.longitude, roles?.place?.latitude]
      : reason === "no-time" ? [definitionId === TRACK_ID && roles?.interval?.arrange === "packed" ? undefined : roles?.interval?.start, roles?.interval?.duration] : [];
    return wanted.filter((field): field is string => field !== undefined);
  };
  return (
    <div className="cc-part-foot">
      {says && (
        <p className="cc-origin" data-origin="assumed" data-part-assumed={assumed.all ? "all" : assumed.count}>
          {assumed.all ? t("composition.assumed.all") : fillMessage(t(assumed.count > NAMED ? "composition.assumed.many" : "composition.assumed.some"), { count: assumed.count, names: assumed.names.join(", ") })}
        </p>
      )}
      {part.unplaced.length > 0 && (
        <details open className="cc-unplaced" data-unplaced={part.unplaced.length}>
          <summary>{fillMessage(t(part.unplaced.some((row) => row.reason === "no-place" || row.reason === "bad-place") ? "composition.unplaced.map" : "composition.unplaced.title"), { count: part.unplaced.length })}</summary>
          <ul>
            {part.unplaced.slice(0, SHOWN).map((entry) => {
              const found = host.shown.flatMap((table) => { const at = findRow(host, table.key, entry.id); return at === undefined ? [] : [at]; })[0];
              const fields = found === undefined ? [] : fieldsFor(found.table, entry.reason);
              return (
                <li key={entry.id} data-unplaced-row={entry.id} data-unplaced-reason={entry.reason}>
                  <strong>{entry.name}</strong> <span>{t(REASON_KEYS[entry.reason])}</span>
                  {host.editable && found !== undefined && fields.length > 0 && (
                    <details><summary>{fillMessage(t("composition.unplaced.give"), { name: entry.name })}</summary><RowFields host={host} table={found.table} row={found.row} only={fields} /></details>
                  )}
                </li>
              );
            })}
          </ul>
          {part.unplaced.length > SHOWN && <p className="cc-field-help">{fillMessage(t("composition.more"), { count: part.unplaced.length - SHOWN })}</p>}
        </details>
      )}
      {part.hidden > 0 && <p className="cc-field-help" data-part-hidden={part.hidden}>{fillMessage(t("composition.hidden"), { count: part.hidden, shown: part.shown })}</p>}
      {can && (
        <button type="button" className="cc-action" data-row-add={adds.key} onClick={() => host.edit({ kind: "add", table: adds.key, cells: {} })}>
          {fillMessage(t("composition.row.addTo"), { table: adds.spec.label })}
        </button>
      )}
    </div>
  );
}
