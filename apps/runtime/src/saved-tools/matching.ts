import type { SavedToolField, SavedToolMatchReason } from "@clarkcant/contracts";

import { type ColumnProfile, sameUnit, unitOfWord } from "./values.ts";

/**
 * Which column of new data most likely fills which field of a tool.
 *
 * A proposal and nothing more: the person sees it beside example values and changes what is wrong. It is made from names,
 * types and units only, on this node, without asking a model, so the rows of a new project are read by nobody to make it.
 *
 * The word list is small on purpose. It carries the headings people use for the same thing in Vietnamese and English; a
 * heading it does not know is proposed by its type or left for the person, which is a correct answer too.
 */

const MEANINGS: readonly (readonly string[])[] = [
  ["name", "title", "item", "subject", "product", "ten", "ten goi", "tieu de", "hang muc", "khoan", "noi dung", "san pham"],
  ["place", "location", "site", "address", "city", "area", "region", "stop", "dia diem", "vi tri", "noi", "dia chi", "thanh pho", "khu vuc", "diem"],
  ["cost", "price", "amount", "expense", "fee", "total", "spend", "budget", "chi phi", "gia", "so tien", "tien", "phi", "thanh tien", "tong tien", "don gia", "kinh phi"],
  ["date", "day", "when", "at", "ngay", "thoi gian", "thoi diem"],
  ["category", "type", "kind", "group", "loai", "nhom", "danh muc", "phan loai"],
  ["status", "state", "trang thai", "tinh trang"],
  ["quantity", "qty", "count", "so luong", "sl"],
  ["person", "owner", "assignee", "actor", "nguoi", "phu trach", "nguoi phu trach"],
  ["customer", "client", "khach hang", "khach"],
  ["latitude", "lat", "vi do"],
  ["longitude", "lng", "lon", "long", "kinh do"],
  ["note", "notes", "comment", "remark", "description", "detail", "details", "ghi chu", "mo ta", "chi tiet"],
  ["distance", "khoang cach", "quang duong"],
  ["code", "key", "id", "ma", "ma so"],
  ["value", "gia tri", "so lieu"],
];

/** A heading as plain words: no accents, case, punctuation or unit. */
export function plainWords(heading: string): string {
  return heading
    .replace(/[([][^)\]]*[)\]]/gu, " ")
    .replace(/([a-z\d])([A-Z])/gu, "$1 $2")
    .split(/[\s_\-./,:;]+/u)
    .filter((word) => word !== "" && !(word.length >= 2 && unitOfWord(word)?.kind === "currency"))
    .join(" ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d")
    .replace(/[^\p{L}\d ]/gu, "")
    .trim();
}

/** The meanings whose phrases appear in the heading as whole words. "Site code" has two, and is a little of both. */
function meaningsOf(words: string): number[] {
  const padded = ` ${words} `;
  return MEANINGS.flatMap((phrases, index) => (phrases.some((phrase) => padded.includes(` ${phrase} `)) ? [index] : []));
}

/** Whether a column's values can fill a field at all. A column that cannot is still shown when its name matches, with why. */
export function typeFits(field: Pick<SavedToolField, "type">, column: Pick<ColumnProfile, "type">): boolean {
  if (field.type === "text") return true;
  if (field.type === column.type) return true;
  return field.type === "datetime" && column.type === "date";
}

export interface MatchableColumn {
  name: string;
  profile: ColumnProfile;
}

export interface Match {
  column: string | null;
  why: SavedToolMatchReason;
  /** With `several`: the columns that fit equally well, for the person to pick from. */
  between?: string[];
}

function score(field: SavedToolField, column: MatchableColumn): { value: number; why: SavedToolMatchReason } | undefined {
  const words = plainWords(column.name);
  const own = [field.key, field.label].map(plainWords);
  const fits = typeFits(field, column.profile);
  if (column.profile.type === "empty") return undefined;
  const unitBonus = field.unit !== undefined && column.profile.units.some((unit) => sameUnit(unit, field.unit)) ? 5 : 0;
  if (words !== "" && own.includes(words)) return { value: 100 + unitBonus - (fits ? 0 : 45), why: "same-name" };
  if ((field.knownAs ?? []).some((name) => plainWords(name) === words && words !== "")) {
    return { value: 90 + unitBonus - (fits ? 0 : 45), why: "known-name" };
  }
  // "Expense item" holds the field's own name, which says more than "Site name" having a word of the same kind in it.
  if (own.some((name) => name !== "" && ` ${words} `.includes(` ${name} `))) return { value: 70 + unitBonus - (fits ? 0 : 45), why: "similar-meaning" };
  const meanings = meaningsOf(words);
  const shared = own.flatMap(meaningsOf).filter((meaning) => meanings.includes(meaning));
  if (shared.length > 0) return { value: (meanings.length === 1 ? 60 : 50) + unitBonus - (fits ? 0 : 45), why: "similar-meaning" };
  return undefined;
}

/**
 * One column for each field, the surest first, and no column twice.
 *
 * What names cannot settle, types may: a field that needs a number takes the only number nobody else took. With two that
 * would do, by name or by type, neither is proposed, because picking one would be a guess dressed as an answer.
 */
export function proposeColumns(fields: readonly SavedToolField[], columns: readonly MatchableColumn[]): Map<string, Match> {
  const matches = new Map<string, Match>();
  const taken = new Set<string>();
  const ranked = fields
    .flatMap((field) => columns.flatMap((column) => {
      const found = score(field, column);
      return found === undefined ? [] : [{ field, column, ...found }];
    }))
    .sort((a, b) => b.value - a.value);
  for (const value of new Set(ranked.map((pair) => pair.value))) {
    const level = ranked.filter((pair) => pair.value === value);
    const open = (key: string): typeof level => (matches.has(key) ? [] : level.filter((pair) => pair.field.key === key && !taken.has(pair.column.name)));
    // A field with one column left goes first: what it takes may settle a field that had two.
    for (let sure = level.find((pair) => open(pair.field.key).length === 1); sure !== undefined; sure = level.find((pair) => open(pair.field.key).length === 1)) {
      const [only] = open(sure.field.key);
      if (only === undefined) break;
      matches.set(only.field.key, { column: only.column.name, why: only.why });
      taken.add(only.column.name);
    }
    for (const { key } of fields) {
      const between = open(key).map((pair) => pair.column.name);
      if (between.length > 1) matches.set(key, { column: null, why: "several", between });
    }
  }

  const settle = (fits: (field: SavedToolField, column: MatchableColumn) => boolean): void => {
    for (const field of fields) {
      if (matches.has(field.key) || !field.required) continue;
      const free = columns.filter((column) => !taken.has(column.name) && column.profile.type !== "empty" && fits(field, column));
      const rivals = fields.filter((other) => other !== field && !matches.has(other.key) && other.required && free[0] !== undefined && fits(other, free[0]));
      const only = free[0];
      if (free.length !== 1 || only === undefined || rivals.length > 0) continue;
      matches.set(field.key, { column: only.name, why: "only-one-that-fits" });
      taken.add(only.name);
    }
  };
  // An amount of money looks for a column of money before it looks for any number.
  settle((field, { profile }) => field.unit !== undefined && profile.type === "number" && profile.units.some((unit) => unit.kind === field.unit?.kind));
  settle((field, { profile }) => field.type !== "text" && typeFits(field, profile));
  settle((field, { profile }) => field.type === "text" && profile.type === "text");
  for (const field of fields) if (!matches.has(field.key)) matches.set(field.key, { column: null, why: "none" });
  return matches;
}

/**
 * Which of several tables an input reads until the person says: the one that has the most of its fields by name. Two that
 * have as many, or none that has any, propose nothing, so the person is asked instead of being shown the first one.
 */
export function proposeTable<T extends { columns: readonly MatchableColumn[] }>(fields: readonly SavedToolField[], tables: readonly T[]): T | undefined {
  const named = tables.map((table) => ({
    table, count: [...proposeColumns(fields, table.columns).values()].filter(({ why }) => why !== "none" && why !== "only-one-that-fits").length,
  })).sort((a, b) => b.count - a.count);
  const [best, next] = named;
  return best === undefined || best.count === 0 || best.count === next?.count ? undefined : best.table;
}
