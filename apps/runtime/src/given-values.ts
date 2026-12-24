import {
  type AppIntentLocale, type CellValue, type ColumnType, type CompositionDataSpec, type CompositionRow, foldRecallText, readCompositionDocument, unitOfWord,
} from "@clarkcant/contracts";
import { readWidgetStateRow } from "@clarkcant/core";
import { type Database, findCompositionByInstance, latestMessages, listConversationInstanceIds } from "@clarkcant/storage";

import { attachmentRefsOf, readAttachmentText } from "./attachments.ts";
import { type EvidenceDeps, isOwnerSpeaking } from "./memory-evidence.ts";
import { ownText } from "./memory-forgetting.ts";
import { delimitedCells } from "./saved-tools/sources.ts";
import { type CountedIn, type WrittenText, writtenText } from "./written-values.ts";

/**
 * Keeping "given by you" and "from a file" true.
 *
 * Clark says where a value came from, and it can be wrong about that: a price it guessed looks the same as one it was
 * told. So the mark is not Clark's to give. It stays only on a value that stands in one of the person's own messages in
 * this conversation, in a file they sent with one, or that they put into a view here themselves. Any other is shown as
 * assumed, which the person can settle with one press.
 *
 * "From a file" is held to the text of that file when it is here. When it is not, as for a scan, a spreadsheet or a file
 * nobody sent here, nothing can be found or missed in it, and the value is shown as what Clark says is in it.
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
export interface Given {
  (value: CellValue, type: ColumnType, counted?: CountedIn): boolean;
  /** Whether it stands in the file Clark says it is from, or `undefined` when that file cannot be looked in. */
  inFile: (value: CellValue, type: ColumnType, source: string | undefined) => boolean | undefined;
}

export function givenIn(deps: GivenDeps, conversationId: string, locale: AppIntentLocale): Given {
  let written: Written | undefined;
  let entered: Set<CellValue> | undefined;
  const given = (value: CellValue, type: ColumnType, counted?: CountedIn): boolean => {
    if (value === null || value === "") return true;
    // A picture is only ever one of the person's own imports: anything else was refused before this is asked.
    if (type === "picture") return true;
    // Nobody writes "true": what a yes or a no was made of is Clark's reading.
    if (typeof value === "boolean") return false;
    written ??= writtenIn(deps, conversationId, locale);
    if (written.messages.some((text) => text.holds(value, type, counted)) || written.files.some((file) => file.text?.holds(value, type))) return true;
    entered ??= enteredValues(deps.db, conversationId, deps.principalId);
    return entered.has(value);
  };
  const inFile = (value: CellValue, type: ColumnType, source: string | undefined): boolean | undefined => {
    if (value === null || value === "" || type === "picture") return true;
    if (typeof value === "boolean") return undefined;
    written ??= writtenIn(deps, conversationId, locale);
    const files = filesMeant(written.files, source);
    if (files.some((file) => file.text?.holds(value, type))) return true;
    return files.length > 0 && files.every((file) => file.whole) ? false : undefined;
  };
  return Object.assign(given, { inFile });
}

interface WrittenFile {
  name: string;
  /** Absent when no text can be read out of it here. */
  text?: WrittenText;
  /** All of it was read as it was written, so what is not found in it is not there. */
  whole: boolean;
}
interface Written {
  messages: WrittenText[];
  files: WrittenFile[];
}

const FILE_NAMED = /\.(?:csv|tsv|xlsx?|xlsm|ods|numbers|pdf|docx?|txt|md|json|xml|html?|rtf|pptx?|png|jpe?g|webp|heic)\b/iu;

/** The files a source names, all there are when it names none, and none when it names one that was not sent here. */
function filesMeant(files: readonly WrittenFile[], source: string | undefined): readonly WrittenFile[] {
  if (source === undefined) return files;
  const said = ` ${foldRecallText(source)} `;
  const named = files.filter((file) => said.includes(` ${foldRecallText(file.name.replace(/\.[^.]+$/u, ""))} `));
  return named.length > 0 ? named : FILE_NAMED.test(source) ? [] : files;
}

function writtenIn(deps: GivenDeps, conversationId: string, locale: AppIntentLocale): Written {
  const own = latestMessages(deps.db, conversationId, RECENT_MESSAGES).filter((message) => isOwnerSpeaking(message, deps.nodeId, deps.principalId)).reverse();
  const refs = new Map(own.flatMap((message) => attachmentRefsOf(message).map((ref) => [ref.attachmentId, { ref, at: message.createdAt }] as const)));
  let left = FILE_TEXT_BUDGET;
  const files = [...refs.values()].map(({ ref, at }): WrittenFile => {
    const text = left <= 0 ? undefined : readAttachmentText(deps.dataDir, ref);
    if (text === undefined || text.trim() === "") return { name: ref.filename, whole: false };
    const read = text.slice(0, left);
    left -= read.length;
    return {
      name: ref.filename, text: writtenText(ref.mime === "text/csv" ? delimitedCells(read) : read, locale, at),
      // The text of a PDF is what could be recovered of it, and bytes that are no text were not read at all.
      whole: read.length === text.length && ref.kind !== "pdf" && !/[\0\ufffd]/u.test(read),
    };
  });
  return { messages: own.map((message) => ({ text: ownText(message), at: message.createdAt })).filter(({ text }) => text.trim() !== "").map(({ text, at }) => writtenText(text, locale, at)), files };
}

/** What the person typed or confirmed in the views of this conversation. */
function enteredValues(db: Database, conversationId: string, principalId: string): Set<CellValue> {
  const views = listConversationInstanceIds(db, conversationId, RECENT_VIEWS).filter((instanceId) => findCompositionByInstance(db, instanceId, principalId)?.data !== undefined);
  const rows = views.flatMap((instanceId) => Object.values(readCompositionDocument(readWidgetStateRow(db, instanceId)?.body.data)?.tables ?? {}).flat());
  return new Set(rows.flatMap((row) => Object.entries(row.origins ?? {}).flatMap(([field, origin]) => (origin === "user" ? [row.cells[field] ?? null] : []))));
}

type Table = CompositionDataSpec["tables"][number];

/** What a number column is called, and what the other counts beside it are. An amount in money or a measure counts nothing. */
function countedIn(table: Table, column: Table["columns"][number]): CountedIn | undefined {
  if (column.type !== "number") return undefined;
  const wordsOf = (label: string): string[] => foldRecallText(label).split(" ").filter(Boolean);
  const others = table.columns.filter((other) => other.key !== column.key && other.type === "number" && unitOfWord(other.unit ?? "") === undefined);
  return { own: new Set(wordsOf(column.label)), others: new Set(others.flatMap((other) => wordsOf(other.label))) };
}

/**
 * The tables of a new view with each mark left only where it is true: a column nobody gave anything in is assumed, and in
 * one the person or the file gave part of, the other cells are. One said to be from a file that cannot be looked in is stated.
 */
export function withGivenValues(spec: CompositionDataSpec, rows: Readonly<Record<string, readonly CompositionRow[]>>, given: Given): CompositionDataSpec {
  const tables = spec.tables.map((table) => {
    const assumed: Record<string, string[]> = {};
    const claims = { user: { held: 0, kept: 0 }, file: { held: 0, kept: 0 } };
    let stated = false;
    const columns = table.columns.map((column) => {
      const origin = column.origin ?? table.origin;
      const claim = origin === "user" ? "user" : origin === "file" || origin === "stated" ? "file" : undefined;
      if (column.calculate !== undefined || claim === undefined) return column;
      // The name rows are known by is Clark's own numbering, and no value of anybody's, unless it is also what they are called.
      if (column.key === table.rowId && column.key !== table.roles?.label) return column;
      const held = (rows[table.key] ?? []).filter((row) => (row.cells[column.key] ?? null) !== null);
      const counted = countedIn(table, column);
      const found = held.map((row) => (claim === "user" ? given(row.cells[column.key] ?? null, column.type, counted) : given.inFile(row.cells[column.key] ?? null, column.type, table.source)));
      if (found.includes(undefined)) {
        stated = true;
        return { ...column, origin: "stated" as const };
      }
      const not = held.filter((_, index) => found[index] !== true).map((row) => row.id);
      claims[claim].held += held.length;
      claims[claim].kept += held.length - not.length;
      if (not.length === held.length && held.length > 0) return { ...column, origin: "assumed" as const };
      if (not.length > 0) assumed[column.key] = not;
      return claim === "file" ? { ...column, origin: "file" as const } : column;
    });
    const own = table.origin === "stated" ? "file" : table.origin;
    const none = (claim: "user" | "file"): boolean => claims[claim].held > 0 && claims[claim].kept === 0;
    return {
      ...table,
      columns,
      ...(own === "file" && stated ? { origin: "stated" as const } : (own === "user" || own === "file") && none(own) ? { origin: "assumed" as const } : { origin: own }),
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
  if (!isRecord(edit) || (edit.origin !== "user" && edit.origin !== "file" && edit.origin !== "stated")) return { edit, assumed: [] };
  const { origin } = edit;
  const table = spec.tables.find((entry) => entry.key === edit.table);
  const interval = table?.roles?.interval;
  const cells: Record<string, unknown> =
    edit.kind === "move" ? Object.fromEntries([[interval?.start, edit.start], [interval?.duration, edit.duration]].filter(([field, value]) => field !== undefined && value !== undefined))
      : (edit.kind === "set" || edit.kind === "add") && isRecord(edit.cells) ? edit.cells : {};
  const checked = Object.entries(cells).flatMap(([field, value]) => {
    const column = table?.columns.find((entry) => entry.key === field);
    if (table === undefined || column === undefined || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return [];
    if (origin === "user") return [{ column, found: given(value, column.type, countedIn(table, column)) }];
    // The table says which file it is from. A value that stands only in another one they sent is not from there, and it is
    // not made up either: it stays what Clark says.
    const there = given.inFile(value, column.type, table.source);
    return [{ column, found: there === false && given.inFile(value, column.type, undefined) === true ? undefined : there }];
  });
  const said = origin === "user" ? edit : { ...edit, origin: checked.some(({ found }) => found === undefined) ? "stated" : "file" };
  const not = checked.flatMap(({ column, found }) => (found === false ? [column] : []));
  return not.length === 0 ? { edit: said, assumed: [] } : { edit: { ...said, assumed: not.map((column) => column.key) }, assumed: not.map((column) => column.label) };
}
