import {
  type AppIntentLocale, type CellValue, type ColumnType, type CompositionDataSpec, type CompositionRow, readCompositionDocument,
} from "@clarkcant/contracts";
import { readWidgetStateRow } from "@clarkcant/core";
import { type Database, findCompositionByInstance, latestMessages, listConversationInstanceIds } from "@clarkcant/storage";

import { attachmentRefsOf, readAttachmentText } from "./attachments.ts";
import { type EvidenceDeps, isOwnerSpeaking } from "./memory-evidence.ts";
import { ownText } from "./memory-forgetting.ts";
import { delimitedCells } from "./saved-tools/sources.ts";
import { type WrittenText, writtenText } from "./written-values.ts";

/**
 * Keeping "given by you" true.
 *
 * Clark says where a value came from, and it can be wrong about that: a price it guessed looks the same as one it was
 * told. So the mark is not Clark's to give. It stays only on a value that stands in one of the person's own messages in
 * this conversation, in a file they sent with one, or that they put into a view here themselves. Any other is shown as
 * assumed, which the person can settle with one press.
 */
export interface GivenDeps extends EvidenceDeps {
  dataDir: string;
}

/** How far back the person's own words are looked for, the same reach a note's evidence has. */
const RECENT_MESSAGES = 40;
const RECENT_VIEWS = 10;
/** The most text of the person's files read for one check, newest files first. */
const FILE_TEXT_BUDGET = 1_000_000;

/** Whether the person gave this value. Everything is read once, and only when something claims to be theirs. */
export type Given = (value: CellValue, type: ColumnType) => boolean;

export function givenIn(deps: GivenDeps, conversationId: string, locale: AppIntentLocale): Given {
  let written: WrittenText[] | undefined;
  let entered: Set<CellValue> | undefined;
  return (value, type) => {
    if (value === null || value === "") return true;
    // A picture is only ever one of the person's own imports: anything else was refused before this is asked.
    if (type === "picture") return true;
    // Nobody writes "true": what a yes or a no was made of is Clark's reading.
    if (typeof value === "boolean") return false;
    written ??= textsOf(deps, conversationId, locale);
    if (written.some((text) => text.holds(value, type))) return true;
    entered ??= enteredValues(deps.db, conversationId, deps.principalId);
    return entered.has(value);
  };
}

function textsOf(deps: GivenDeps, conversationId: string, locale: AppIntentLocale): WrittenText[] {
  const own = latestMessages(deps.db, conversationId, RECENT_MESSAGES).filter((message) => isOwnerSpeaking(message, deps.nodeId, deps.principalId)).reverse();
  const files = new Map(own.flatMap((message) => attachmentRefsOf(message).map((ref) => [ref.attachmentId, { ref, at: message.createdAt }] as const)));
  let left = FILE_TEXT_BUDGET;
  const read = [...files.values()].flatMap(({ ref, at }) => {
    if (left <= 0) return [];
    const text = readAttachmentText(deps.dataDir, ref)?.slice(0, left);
    if (text === undefined) return [];
    left -= text.length;
    return [{ text: ref.mime === "text/csv" ? delimitedCells(text) : text, at }];
  });
  return [...own.map((message) => ({ text: ownText(message), at: message.createdAt })), ...read]
    .filter(({ text }) => text.trim() !== "").map(({ text, at }) => writtenText(text, locale, at));
}

/** What the person typed or confirmed in the views of this conversation. */
function enteredValues(db: Database, conversationId: string, principalId: string): Set<CellValue> {
  const views = listConversationInstanceIds(db, conversationId, RECENT_VIEWS).filter((instanceId) => findCompositionByInstance(db, instanceId, principalId)?.data !== undefined);
  const rows = views.flatMap((instanceId) => Object.values(readCompositionDocument(readWidgetStateRow(db, instanceId)?.body.data)?.tables ?? {}).flat());
  return new Set(rows.flatMap((row) => Object.entries(row.origins ?? {}).flatMap(([field, origin]) => (origin === "user" ? [row.cells[field] ?? null] : []))));
}

/**
 * The tables of a new view with the mark left only where it is true: a column nobody gave anything in is assumed, and in
 * one the person gave part of, the other cells are.
 */
export function withGivenValues(spec: CompositionDataSpec, rows: Readonly<Record<string, readonly CompositionRow[]>>, given: Given): CompositionDataSpec {
  const tables = spec.tables.map((table) => {
    const assumed: Record<string, string[]> = {};
    let claimed = 0;
    let kept = 0;
    const columns = table.columns.map((column) => {
      if (column.calculate !== undefined || (column.origin ?? table.origin) !== "user") return column;
      // The name rows are known by is Clark's own numbering, and no value of anybody's, unless it is also what they are called.
      if (column.key === table.rowId && column.key !== table.roles?.label) return column;
      const held = (rows[table.key] ?? []).filter((row) => (row.cells[column.key] ?? null) !== null);
      const not = held.filter((row) => !given(row.cells[column.key] ?? null, column.type)).map((row) => row.id);
      claimed += held.length;
      kept += held.length - not.length;
      if (not.length === 0) return column;
      if (not.length === held.length) return { ...column, origin: "assumed" as const };
      assumed[column.key] = not;
      return column;
    });
    return {
      ...table,
      columns,
      ...(table.origin === "user" && claimed > 0 && kept === 0 ? { origin: "assumed" as const } : {}),
      ...(Object.keys(assumed).length === 0 ? {} : { assumed }),
    };
  });
  return { ...spec, tables };
}

/** The same for an edit to a view that is already there, by whichever way a model or a program sends it. */
export function givenEditOf(deps: GivenDeps, target: { conversationId: string; instanceId: string }, edit: unknown, locale: AppIntentLocale): { edit: unknown; assumed: string[] } {
  const spec = findCompositionByInstance(deps.db, target.instanceId, deps.principalId)?.data;
  return spec === undefined ? { edit, assumed: [] } : withGivenEdit(spec, edit, givenIn(deps, target.conversationId, locale));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What Clark writes into a view, with the fields nobody gave named in `assumed` whatever it says about them. */
export function withGivenEdit(spec: CompositionDataSpec, edit: unknown, given: Given): { edit: unknown; assumed: string[] } {
  if (!isRecord(edit) || edit.origin !== "user") return { edit, assumed: [] };
  const table = spec.tables.find((entry) => entry.key === edit.table);
  const interval = table?.roles?.interval;
  const cells: Record<string, unknown> =
    edit.kind === "move" ? Object.fromEntries([[interval?.start, edit.start], [interval?.duration, edit.duration]].filter(([field, value]) => field !== undefined && value !== undefined))
      : (edit.kind === "set" || edit.kind === "add") && isRecord(edit.cells) ? edit.cells : {};
  const not = Object.entries(cells).flatMap(([field, value]) => {
    const column = table?.columns.find((entry) => entry.key === field);
    if (column === undefined || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return [];
    return given(value, column.type) ? [] : [column];
  });
  return not.length === 0 ? { edit, assumed: [] } : { edit: { ...edit, assumed: not.map((column) => column.key) }, assumed: not.map((column) => column.label) };
}
