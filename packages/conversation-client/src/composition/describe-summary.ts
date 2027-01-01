/* Apart from the drawing code, so that what has no page of its own (the canvas controller) can say a step too. */

import { type CompositionDataSpec, type CompositionEdit, type EditSummary, type PartLocale, unnamedRowName, writeDay } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";

type Say = (key: MessageKey) => string;

const STEP_KEYS: Readonly<Record<CompositionEdit["kind"], MessageKey>> = {
  set: "composition.step.set",
  move: "composition.step.move",
  place: "composition.step.place",
  add: "composition.step.add",
  remove: "composition.step.remove",
  choose: "composition.step.choose",
  transform: "composition.step.transform",
  "save-transform": "composition.step.save-transform",
  "drop-transform": "composition.step.drop-transform",
  rank: "composition.step.rank",
  part: "composition.step.part",
  sync: "composition.step.sync",
  sketch: "composition.step.sketch",
  gap: "composition.step.gap",
};

/** One step in the person's words: what was changed, by the names they know it by. */
export function describeSummary(t: Say, summary: EditSummary, spec: CompositionDataSpec, locale?: PartLocale): string {
  const table = spec.tables.find((entry) => entry.key === summary.table);
  const fields = (summary.fields ?? []).map((field) => table?.columns.find((column) => column.key === field)?.label ?? field).join(", ");
  const key = summary.kind === "rank" && summary.name === undefined ? "composition.step.unrank" : STEP_KEYS[summary.kind];
  // A step keeps a row with no name of its own under its id.
  const written = (name: string, language: PartLocale) => (name === summary.row ? unnamedRowName(name, language) : writeDay(name, language));
  return fillMessage(t(key), { name: summary.name === undefined ? table?.label ?? "" : locale === undefined ? summary.name : written(summary.name, locale), table: table?.label ?? "", fields, rows: summary.rows ?? 0 });
}
