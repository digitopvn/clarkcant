import type {
  SavedToolBlocker,
  SavedToolChange,
  SavedToolField,
  SavedToolImportAnswer,
  SavedToolIssue,
  SavedToolMissingPart,
  SavedToolUnit,
  SavedToolVersionView,
} from "@clarkcant/contracts";
import { catalogEntry, catalogName } from "@clarkcant/widget-catalog";

import { GatewayError } from "../api.ts";
import { artifactReason, DesktopFileError } from "../artifact-messages.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import { MESSAGES_VI, type MessageKey } from "../i18n/messages.ts";

/**
 * What the saved-tool panels say, in the person's language, from the codes and values the node answers with.
 *
 * Every sentence is chosen by a code the node sent and filled with names and numbers from its answer. A code this page
 * does not know gets the general sentence, never the node's own words.
 */

export type Translate = (key: MessageKey) => string;

const known = (key: string): key is MessageKey => Object.hasOwn(MESSAGES_VI, key);

const TYPES: Readonly<Record<string, MessageKey>> = {
  text: "savedTools.type.text",
  number: "savedTools.type.number",
  date: "savedTools.type.date",
  datetime: "savedTools.type.datetime",
  boolean: "savedTools.type.boolean",
  mixed: "savedTools.type.mixed",
  empty: "savedTools.type.empty",
};

export function typeText(t: Translate, type: string): string {
  const key = TYPES[type];
  return key === undefined ? type : t(key);
}

export const unitText = (unit: SavedToolUnit): string => (unit.kind === "currency" ? unit.code : unit.symbol);

/** What a field holds and in what: "số, VND". */
export function fieldKind(t: Translate, field: Pick<SavedToolField, "type" | "unit">): string {
  return field.unit === undefined ? typeText(t, field.type) : `${typeText(t, field.type)}, ${unitText(field.unit)}`;
}

/** A unit as a person types it. Three letters are a currency only when there is one with that code. */
export function parseUnit(text: string): SavedToolUnit | undefined {
  const typed = text.trim();
  const code = typed.toUpperCase();
  if (/^[A-Z]{3}$/u.test(code) && Intl.supportedValuesOf("currency").includes(code)) return { kind: "currency", code };
  return typed === "" || typed.length > 16 || /[\d\n\r<>]/u.test(typed) ? undefined : { kind: "measure", symbol: typed };
}

export function issueText(t: Translate, issue: SavedToolIssue): string {
  const { detail } = issue;
  const key = `savedTools.issue.${issue.code}`;
  return fillMessage(t(known(key) ? key : "savedTools.issue.missing"), {
    count: detail.count ?? 0,
    total: detail.total ?? 0,
    example: detail.example ?? "",
    expected: issue.code === "type" ? typeText(t, detail.expected ?? "") : detail.expected ?? "",
    found: detail.found ?? "",
  });
}

export function changeText(t: Translate, change: SavedToolChange): string {
  const key = `savedTools.diff.${change.kind}`;
  const said = (value: string | undefined): string => {
    if (value === undefined || value === "") return t("savedTools.diff.nothing");
    if (change.kind === "field-type") return typeText(t, value);
    if (change.kind === "field-required") return t(value === "true" ? "savedTools.tool.required" : "savedTools.tool.optional");
    return value;
  };
  return fillMessage(t(known(key) ? key : "savedTools.diff.other"), {
    what: change.what ?? t("savedTools.diff.theTool"),
    before: said(change.before),
    after: said(change.after),
  });
}

export function originText(t: Translate, version: SavedToolVersionView): string {
  const key = `savedTools.history.origin.${version.origin}`;
  return fillMessage(t(known(key) ? key : "savedTools.history.origin.edited"), { from: version.fromVersion ?? "" });
}

export function blockerText(t: Translate, blocker: SavedToolBlocker): string {
  const key = `savedTools.blockers.${blocker.kind}`;
  return fillMessage(t(known(key) ? key : "savedTools.blockers.reference"), { where: blocker.where });
}

export function importRefusal(t: Translate, answer: Extract<SavedToolImportAnswer, { status: "refused" }>): string {
  const key = `savedTools.import.refused.${answer.code}`;
  return fillMessage(t(known(key) ? key : "savedTools.import.refused.invalid"), { fields: (answer.fields ?? []).join(", ") });
}

/** Why the node did not do what was asked, and that nothing was changed by asking. */
export function savedToolRefusal(t: Translate, cause: unknown): string {
  // The file was made and the desktop could not write it, which is a different thing from the node refusing to make it.
  if (cause instanceof DesktopFileError) return artifactReason(cause, t);
  // `fetch` rejects with a TypeError when the node was never reached, and a timeout with a DOMException.
  if (!(cause instanceof GatewayError)) return t("savedTools.error.offline");
  const key = `savedTools.error.${cause.code}`;
  const { where } = cause.details;
  const names = Array.isArray(where) ? where.filter((name): name is string => typeof name === "string") : [];
  return fillMessage(t(known(key) ? key : "savedTools.error.generic"), { where: names.join(", ") });
}

/** A part by the name the widget library gives it, or its own id when the library has none for it. */
export function partName(id: string, locale: LocaleChoice): string {
  const entry = catalogEntry(id);
  return entry === undefined ? id : catalogName(entry, locale);
}

/** A part offered in place of another. Its version is said only where two of the offered parts share a name. */
export function standInName(part: SavedToolMissingPart["candidates"][number], offered: SavedToolMissingPart["candidates"], locale: LocaleChoice): string {
  const name = partName(part.id, locale);
  return offered.filter((other) => partName(other.id, locale) === name).length > 1 ? `${name} ${part.version}` : name;
}
