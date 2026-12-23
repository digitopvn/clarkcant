import type { CompositionDataSpec, CompositionTable, SavedToolRow, SavedToolWord } from "@clarkcant/contracts";

/**
 * What a column is called in code, read as words.
 *
 * A model that names a column `gia_an_phu` and labels it "Đơn giá" has put a client on the tool where the label does not
 * show it. The host cannot know which words are a client, so it shows the person every such name that says more than its
 * label and is not made of words any table uses.
 */

/** Words columns are commonly named with, in English and in Vietnamese without its marks. Anything else is shown. */
const ORDINARY = new Set((
  "id key code sku no num number index row rank order name title label text type kind group category status state note notes comment description detail details " +
  "price cost fee fare rate amount total sum subtotal tax vat discount budget value unit units currency qty quantity count percent pct ratio share weight score rating " +
  "date day days week month quarter year time start end from to due duration length hours minutes seconds created updated " +
  "place city country region address lat lng lon latitude longitude picture image photo url link file " +
  "item items product service job task stage step phase scene room seat line part client customer supplier vendor partner person people guest member team owner " +
  "width height depth size area distance color min max avg average average per of in on at by and is has use used done active net gross " +
  // Left out where the same letters are also somebody's name: "nam", "thanh", "anh", "chi", "thu", "han".
  "ma so stt ten loai nhom hang muc trang thai ghi chu gia don tien phi thue tong cong luong ty le ngay thang gio phut bat dau ket thuc dia pho cot"
).split(" "));

/** The words of a name however it joins them: `gia_an_phu`, `giaAnPhu` and "Giá An Phú" are the same three. */
export function nameWords(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/gu, (letter) => (letter === "đ" ? "d" : "D"))
    .replace(/(?<=[\p{Ll}\d])(?=\p{Lu})/gu, " ").toLowerCase().split(/[^\p{L}]+/u).filter((word) => word !== "");
}

/** Whether a label already says everything the name in code says, so there is nothing more to show. */
export function labelSays(label: string, key: string): boolean {
  const said = nameWords(label);
  const words = nameWords(key);
  return words.join("") === said.join("") || words.every((word) => said.includes(word));
}

/** Whether a name in code says something a person should see: more than its label does, and more than any table would. */
export const saysMore = (key: string, label: string): boolean => !labelSays(label, key) && !nameWords(key).every((word) => ORDINARY.has(word));

/** The text values of the first rows, as the words a name in code could have been made from. */
export class NamedInRows {
  readonly #values = new Set<string>();

  add(rows: readonly SavedToolRow[]): void {
    for (const row of rows) {
      for (const cell of Object.values(row)) {
        const joined = typeof cell === "string" && cell.length <= 80 ? nameWords(cell).join("") : "";
        if (joined.length >= 4) this.#values.add(joined);
      }
    }
  }

  trace(key: string): SavedToolWord["trace"] {
    const words = nameWords(key);
    if (this.#values.has(words.join(""))) return "same";
    const runs = words.flatMap((_, from) => words.slice(from).map((_word, more) => words.slice(from, from + more + 1).join("")));
    return runs.some((run) => this.#values.has(run)) ? "contains" : undefined;
  }
}

/** Where a formula, a total or a relation names a column. A text it compares with is not one, whatever it spells. */
const NAMES_COLUMN = new Set(["field", "fields", "by", "of", "theirs", "mine"]);
const NOT_A_COLUMN = new Set(["arrange", "mode", "tables"]);

function renamed<T>(value: T, from: string, to: string, names: (key: string) => boolean, here = false): T {
  if (typeof value === "string") return (here && value === from ? to : value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => renamed(item, from, to, names, here && typeof item === "string")) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renamed(item, from, to, names, names(key))])) as T;
}

/** Column names said directly, as a part or a role does: every setting there is one but the few that say how to lay out. */
export const renameNamed = <T>(value: T, from: string, to: string): T => renamed(value, from, to, (key) => !NOT_A_COLUMN.has(key));
const inFormulas = <T>(value: T, from: string, to: string): T => renamed(value, from, to, (key) => NAMES_COLUMN.has(key));

/** A column under another name in every table that has one called that, and in every formula, order and change that reads it. */
export function renameColumn(data: CompositionDataSpec, from: string, to: string): CompositionDataSpec {
  const name = (key: string): string => (key === from ? to : key);
  const table = (was: CompositionTable): CompositionTable => ({
    ...inFormulas(was, from, to),
    columns: was.columns.map((column) => ({ ...inFormulas(column, from, to), key: name(column.key) })),
    ...(was.rowId === undefined ? {} : { rowId: name(was.rowId) }),
    ...(was.roles === undefined ? {} : { roles: renameNamed(was.roles, from, to) }),
  });
  return { ...data, tables: data.tables.map(table), ...(data.transforms === undefined ? {} : { transforms: inFormulas(data.transforms, from, to) }) };
}
