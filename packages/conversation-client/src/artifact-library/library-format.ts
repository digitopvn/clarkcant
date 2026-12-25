/** How the library writes a time, a size and the first rows of a table. Pure, so each is tested on its own. */

const STEPS: readonly { unit: Intl.RelativeTimeFormatUnit; seconds: number; below: number }[] = [
  { unit: "second", seconds: 1, below: 60 },
  { unit: "minute", seconds: 60, below: 60 * 60 },
  { unit: "hour", seconds: 60 * 60, below: 24 * 60 * 60 },
  { unit: "day", seconds: 24 * 60 * 60, below: 7 * 24 * 60 * 60 },
  { unit: "week", seconds: 7 * 24 * 60 * 60, below: 30 * 24 * 60 * 60 },
  { unit: "month", seconds: 30 * 24 * 60 * 60, below: 365 * 24 * 60 * 60 },
  { unit: "year", seconds: 365 * 24 * 60 * 60, below: Number.POSITIVE_INFINITY },
];

export function relativeTime(at: string, now: Date, locale: string): string {
  const elapsed = Math.max(0, (now.getTime() - new Date(at).getTime()) / 1000);
  if (!Number.isFinite(elapsed)) return "";
  const step = STEPS.find((candidate) => elapsed < candidate.below) ?? STEPS[STEPS.length - 1]!;
  // Under a minute reads as "now": a count of seconds would be stale before it was read.
  const count = step.unit === "second" ? 0 : Math.floor(elapsed / step.seconds);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(count === 0 ? 0 : -count, step.unit);
}

export function sizeLabel(bytes: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0 }).format(value)} ${units[unit]!}`;
}

/** The first rows and columns of delimited text, with quoted fields read as one. */
export function tableRows(text: string, delimiter: "," | "\t", maxRows: number, maxColumns: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endField = (): void => {
    if (row.length < maxColumns) row.push(field);
    field = "";
  };
  for (let index = 0; index < text.length && rows.length < maxRows; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) endField();
    else if (char === "\n") {
      endField();
      rows.push(row);
      row = [];
    } else if (char !== "\r") field += char;
  }
  if (rows.length < maxRows && (field !== "" || row.length > 0)) {
    endField();
    rows.push(row);
  }
  return rows;
}
