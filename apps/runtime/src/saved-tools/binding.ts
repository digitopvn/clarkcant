import type {
  DateOrder,
  SavedToolBinding,
  SavedToolCell,
  SavedToolField,
  SavedToolFieldChoice,
  SavedToolFieldPreview,
  SavedToolInput,
  SavedToolInputPreview,
  SavedToolIssue,
  SavedToolRow,
  SavedToolUnit,
} from "@clarkcant/contracts";
import { formatCell } from "@clarkcant/contracts";

import { type Match, proposeColumns, typeFits } from "./matching.ts";
import type { SourceTable } from "./sources.ts";
import {
  type ColumnProfile,
  type DecimalMark,
  hasTooManyDigits,
  isBlank,
  measureRate,
  profileColumn,
  readBoolean,
  readDate,
  readNumber,
  roundFor,
  sameUnit,
  unitLabel,
  unitNamed,
  writeQuantity,
} from "./values.ts";

/**
 * New data led to the fields of a tool.
 *
 * Nothing is turned into something else without being said. A column in another currency has no default answer: the
 * person gives the rate, or the numbers stay as they are under their own currency. A column whose numbers or dates can be
 * read two ways, that names no unit where the tool has one, or that has blanks where a value is needed, is a question. A
 * column of words where a number belongs is a refusal.
 */

export interface ProfiledTable {
  table: SourceTable;
  profiles: ReadonlyMap<string, ColumnProfile>;
}

export function profileTable(table: SourceTable): ProfiledTable {
  return {
    table,
    profiles: new Map(table.columns.map((name) => [name, profileColumn(name, table.rows.map((row) => row[name]))])),
  };
}

/** One input with its rows ready to draw, under the tool's own field names. */
export interface FilledInput {
  inputId: string;
  rows: SavedToolRow[];
  /** The fields that have a column, with the name the source gives it. */
  columns: ReadonlyMap<string, string>;
  /** The unit each field is shown in; absent for a field that never had one. */
  units: ReadonlyMap<string, SavedToolUnit>;
  /** What the data is called, for a table that says where its rows came from. */
  sourceName?: string;
  /** The tool's own example rows, which nobody gave for this opening. */
  example?: boolean;
}

export interface BoundInput {
  preview: SavedToolInputPreview;
  /** Present when nothing is left to settle. */
  filled?: FilledInput;
}

interface FieldReading {
  /** The cell the tool gets, or undefined when the source's value cannot become one. */
  read: (cell: SavedToolCell | undefined) => SavedToolCell | undefined;
  issues: SavedToolIssue[];
  columnUnit?: SavedToolUnit;
  shownUnit?: SavedToolUnit;
}

const EXAMPLES = 3;

function firstFailing(cells: readonly (SavedToolCell | undefined)[], works: (cell: SavedToolCell | undefined) => boolean): { count: number; example?: string } {
  const failing = cells.filter((cell) => !isBlank(cell) && !works(cell));
  return { count: failing.length, ...(failing[0] === undefined ? {} : { example: String(failing[0]).slice(0, 60) }) };
}

/** What is said of a column whose values are not all numbers, or nothing when they are. */
function notNumbers(cells: readonly (SavedToolCell | undefined)[], total: number, decimal: DecimalMark): SavedToolIssue[] {
  const { count, example } = firstFailing(cells, (cell) => readNumber(cell, decimal) !== undefined);
  if (count === 0) return [];
  const long = cells.filter((cell) => hasTooManyDigits(cell, decimal)).length;
  return [{ code: long === count ? "digits" : "type", choice: false, detail: { count, total, expected: "number", ...(example === undefined ? {} : { example }) } }];
}

function readField(
  field: SavedToolField,
  profile: ColumnProfile,
  cells: readonly (SavedToolCell | undefined)[],
  choice: SavedToolFieldChoice,
  locale: string,
  limit: number | undefined,
): FieldReading {
  if (field.type === "text") {
    return { issues: [], read: (cell) => (isBlank(cell) ? null : typeof cell === "string" ? cell.trim() : String(cell)) };
  }
  if (field.type === "boolean") {
    const { count, example } = firstFailing(cells, (cell) => readBoolean(cell) !== undefined);
    return {
      issues: count === 0 ? [] : [{ code: "type", choice: false, detail: { count, total: profile.filled, expected: field.type, ...(example === undefined ? {} : { example }) } }],
      read: (cell) => (isBlank(cell) ? null : readBoolean(cell)),
    };
  }
  if (field.type === "date" || field.type === "datetime") {
    const order = choice.dateOrder ?? profile.dateOrder;
    const { count, example } = firstFailing(cells, (cell) => readDate(cell, order) !== undefined);
    const issues: SavedToolIssue[] = [];
    if (count > 0) issues.push({ code: "type", choice: false, detail: { count, total: profile.filled, expected: field.type, ...(example === undefined ? {} : { example }) } });
    else if (profile.unclear === "date-order" && choice.dateOrder === undefined) {
      const written = cells.find((cell) => readDate(cell, "day-first") !== readDate(cell, "month-first"));
      issues.push({ code: "date-order", choice: true, detail: { example: String(written) } });
    }
    return { issues, read: (cell) => (isBlank(cell) ? null : readDate(cell, order)) };
  }

  /* A number, and what it counts. */
  // "41.149" is a latitude read one way and nowhere on Earth read the other, so a position answers the question itself.
  const possible = limit === undefined || profile.unclear !== "decimal" ? [] : (["dot", "comma"] as const).filter((mark) =>
    cells.every((cell) => isBlank(cell) || Math.abs(readNumber(cell, mark) ?? Number.POSITIVE_INFINITY) <= limit));
  const settled = choice.decimal ?? (possible.length === 1 ? possible[0] : undefined);
  const decimal = settled ?? profile.decimal;
  const issues = notNumbers(cells, profile.filled, decimal);
  if (issues.length === 0 && profile.unclear === "decimal" && settled === undefined) {
    const written = cells.find((cell) => !isBlank(cell) && readNumber(cell, "dot") !== readNumber(cell, "comma"));
    issues.push({ code: "decimal", choice: true, detail: { example: String(written) } });
  }
  // Two units in one column cannot be added, compared or converted by one rate, whatever the person says they are.
  if (profile.units.length > 1) {
    issues.push({ code: "unit-mixed", choice: false, detail: { found: profile.units.map(unitLabel).join(", ") } });
    return { issues, read: () => undefined };
  }
  // "đồng" typed by the person is the currency, not a new measure of that name.
  const said = choice.unit?.kind === "measure" ? unitNamed(choice.unit.symbol) : choice.unit;
  const columnUnit = said ?? profile.units[0];
  let rate = 1;
  let shownUnit = columnUnit;
  if (field.unit !== undefined) {
    if (columnUnit === undefined) {
      issues.push({ code: "unit-unknown", choice: true, detail: { expected: unitLabel(field.unit) } });
    } else if (!sameUnit(columnUnit, field.unit)) {
      if (choice.convert === undefined) {
        const suggestedRate = measureRate(columnUnit, field.unit);
        issues.push({
          code: "unit-conflict",
          choice: true,
          detail: { expected: unitLabel(field.unit), found: unitLabel(columnUnit), ...(suggestedRate === undefined ? {} : { suggestedRate }) },
        });
      } else if (choice.convert.how === "rate") {
        rate = choice.convert.rate;
        shownUnit = field.unit;
      }
    }
  }
  const converted = rate !== 1 || (choice.convert?.how === "rate" && !sameUnit(columnUnit, field.unit));
  const saysUnit = (cell: string): boolean => !/^[\d\s.,+\-−'\u00a0\u202f]+$/u.test(cell);
  return {
    issues,
    ...(columnUnit === undefined ? {} : { columnUnit }),
    ...(shownUnit === undefined ? {} : { shownUnit }),
    read: (cell) => {
      if (isBlank(cell)) return null;
      const value = readNumber(cell, decimal);
      if (value === undefined) return undefined;
      const result = converted ? roundFor(value * rate, field.unit) : value;
      if (field.cell === "number") return result;
      // Text the source already wrote with its unit says it best. Anything else is written out with the unit it is in.
      if (!converted && typeof cell === "string" && (saysUnit(cell) || shownUnit === undefined)) return cell.trim();
      return writeQuantity(result, shownUnit, locale);
    },
  };
}

/**
 * A column that is mostly of another kind than the field. Only the values that do not read as the field's kind are
 * counted and one of those is quoted: a "để sau" among "có" is what is wrong, not every value.
 */
function readOtherKind(
  field: SavedToolField,
  profile: ColumnProfile,
  cells: readonly (SavedToolCell | undefined)[],
  choice: SavedToolFieldChoice,
  locale: string,
  limit: number | undefined,
): FieldReading {
  // A time of day where only a day is wanted: every value says more than the field holds.
  if (field.type === "date" && profile.type === "datetime") {
    const example = String(cells.find((cell) => !isBlank(cell)) ?? "").slice(0, 60);
    return { read: () => undefined, issues: [{ code: "type", choice: false, detail: { count: profile.filled, total: profile.filled, expected: field.type, example } }] };
  }
  // With no answer from the person, a mark or an order is the one that reads more of the column.
  const more = <T,>(first: T, second: T, reads: (cell: SavedToolCell | undefined, how: T) => boolean): T => {
    const count = (how: T) => cells.filter((cell) => !isBlank(cell) && reads(cell, how)).length;
    return count(second) > count(first) ? second : first;
  };
  if (field.type === "number") {
    const decimal = choice.decimal ?? more<DecimalMark>(profile.decimal, "comma", (cell, mark) => readNumber(cell, mark) !== undefined);
    const issues = notNumbers(cells, profile.filled, decimal);
    if (issues.length === 0) return readField(field, { ...profile, decimal }, cells, { ...choice, decimal }, locale, limit);
    return { issues, read: (cell) => (isBlank(cell) ? null : readNumber(cell, decimal)) };
  }
  const dateOrder = choice.dateOrder ?? more<DateOrder>(profile.dateOrder, "month-first", (cell, order) => readDate(cell, order) !== undefined);
  return readField(field, { ...profile, dateOrder }, cells, choice, locale, limit);
}

/** The column the person chose, or the proposed one. A choice of a column the source does not have is no choice. */
function chosen(field: SavedToolField, match: Match, choice: SavedToolFieldChoice | undefined, columns: readonly string[]): Match {
  if (choice === undefined) return match;
  if (choice.column === null) return { column: null, why: "chosen" };
  if (choice.column === match.column) return match;
  return columns.includes(choice.column) ? { column: choice.column, why: "chosen" } : { column: null, why: "none" };
}

const PLACE_RANGE: Readonly<Record<string, number>> = { longitude: 180, latitude: 90 };

export interface BindInput {
  input: SavedToolInput;
  /** Titles of the parts that read it, and which of its fields a map reads as a position. */
  parts: string[];
  positions: ReadonlyMap<string, "longitude" | "latitude">;
  binding: SavedToolBinding | undefined;
  /** What the data is called. */
  sourceName?: string | undefined;
  /** Its rows go in a table the person can change, where a blank is filled in later and never a reason to drop a row. */
  editable?: boolean;
  /** The data chosen for it. Absent when none is chosen yet, when it could not be read, or when the parts are left out. */
  source: ProfiledTable | undefined;
  locale: string;
}

/** Check one input against its data and, when nothing is open, fill it. */
export function bindInput(request: BindInput): BoundInput {
  const { input, source, binding } = request;
  // Left out on purpose is a settled answer. Nothing chosen, and data that could not be read, are not.
  const leftOut = binding?.sourceId === null;
  const described = {
    inputId: input.inputId,
    label: input.label,
    ...(input.description === undefined ? {} : { description: input.description }),
    parts: request.parts,
    sourceId: binding?.sourceId ?? null,
    leftOut,
  };
  if (source === undefined) {
    return {
      preview: {
        ...described,
        fields: input.fields.map((field) => fieldPreview(field, { column: null, why: "none" }, { column: null }, [], [])),
        rowCount: 0,
        blankRows: 0,
        skipBlank: false,
        overLimit: 0,
        ready: leftOut,
      },
    };
  }

  const { table, profiles } = source;
  const proposal = proposeColumns(input.fields, table.columns.map((name) => ({ name, profile: profiles.get(name) as ColumnProfile })));
  const skipBlank = binding?.skipBlank === true;
  const readers = new Map<string, { column: string; read: FieldReading["read"] }>();
  const units = new Map<string, SavedToolUnit>();
  const fields = input.fields.map((field): SavedToolFieldPreview => {
    const own = binding?.fields !== undefined && Object.hasOwn(binding.fields, field.key) ? binding.fields[field.key] : undefined;
    const match = chosen(field, proposal.get(field.key) as Match, own, table.columns);
    const choice: SavedToolFieldChoice = { ...own, column: match.column };
    if (match.column === null) {
      // Asked about an optional field too: leaving it empty without a word would drop a column the data has.
      const issues: SavedToolIssue[] = match.between !== undefined
        ? [{ code: "several", choice: true, detail: { found: match.between.join(", ").slice(0, 200) } }]
        : field.required ? [{ code: "missing", choice: false, detail: {} }] : [];
      return fieldPreview(field, match, choice, issues, []);
    }
    const profile = profiles.get(match.column) as ColumnProfile;
    const cells = table.rows.map((row) => row[match.column as string]);
    const limit = PLACE_RANGE[request.positions.get(field.key) ?? ""];
    const reading = typeFits(field, profile) || profile.type === "mixed" || profile.type === "empty"
      ? readField(field, profile, cells, choice, request.locale, limit)
      : readOtherKind(field, profile, cells, choice, request.locale, limit);
    if (limit !== undefined && reading.issues.length === 0) {
      const outside = cells.filter((cell) => {
        const value = reading.read(cell);
        return typeof value === "number" && Math.abs(value) > limit;
      });
      if (outside.length > 0) reading.issues.push({ code: "place", choice: false, detail: { count: outside.length, example: String(outside[0]).slice(0, 60) } });
    }
    readers.set(field.key, { column: match.column, read: reading.read });
    if (reading.shownUnit !== undefined) units.set(field.key, reading.shownUnit);
    // A yes or no is shown as the tool will show it, in the reader's words, never as "true".
    const yesNo = (value: boolean): string => formatCell(value, { type: "boolean" }, request.locale === "vi" ? "vi" : "en");
    const examples = cells.filter((cell) => !isBlank(cell)).slice(0, EXAMPLES).map((cell) => {
      const to = reading.read(cell);
      const shown = to === undefined || to === null ? ""
        : typeof to === "boolean" ? yesNo(to)
        : field.cell === "number" && typeof to === "number" ? writeQuantity(to, reading.shownUnit, request.locale) : String(to).slice(0, 80);
      return { from: typeof cell === "boolean" ? yesNo(cell) : String(cell).slice(0, 80), to: shown };
    });
    return {
      ...fieldPreview(field, match, choice, reading.issues, examples),
      ...(reading.columnUnit === undefined ? {} : { columnUnit: reading.columnUnit }),
      ...(reading.shownUnit === undefined ? {} : { shownUnit: reading.shownUnit }),
    };
  });

  const needed = request.editable === true ? [] : input.fields.filter((field) => field.required && readers.has(field.key)).map((field) => readers.get(field.key) as { column: string });
  const isIncomplete = (row: SavedToolRow): boolean => needed.some(({ column }) => isBlank(row[column]));
  const blankRows = table.rows.filter(isIncomplete).length;
  if (blankRows > 0 && !skipBlank) {
    for (const field of fields) {
      if (!field.required || field.column === null) continue;
      const count = table.rows.filter((row) => isBlank(row[field.column as string])).length;
      if (count > 0) field.issues.push({ code: "blank", choice: true, detail: { count, total: table.rows.length } });
    }
  }
  const kept = blankRows > 0 && skipBlank ? table.rows.filter((row) => !isIncomplete(row)) : table.rows;
  const overLimit = Math.max(0, kept.length - input.maxRows);
  const ready = fields.every((field) => field.issues.length === 0) && overLimit === 0 && kept.length > 0;
  const preview: SavedToolInputPreview = {
    ...described, fields, rowCount: table.rows.length, blankRows, skipBlank, overLimit, ready,
  };
  if (!ready) return { preview };
  const rows = kept.map((row) => {
    const filled: SavedToolRow = {};
    for (const [key, { column, read }] of readers) filled[key] = read(row[column]) ?? null;
    return filled;
  });
  return {
    preview,
    filled: { inputId: input.inputId, rows, columns: new Map([...readers].map(([key, { column }]) => [key, column])), units, ...(request.sourceName === undefined ? {} : { sourceName: request.sourceName }) },
  };
}

function fieldPreview(
  field: SavedToolField,
  match: Match,
  choice: SavedToolFieldChoice,
  issues: SavedToolIssue[],
  examples: SavedToolFieldPreview["examples"],
): SavedToolFieldPreview {
  return {
    key: field.key,
    label: field.label,
    ...(field.description === undefined ? {} : { description: field.description }),
    type: field.type,
    ...(field.unit === undefined ? {} : { unit: field.unit }),
    required: field.required,
    column: match.column,
    why: match.why,
    choice,
    issues,
    examples,
  };
}
