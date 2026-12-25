/*
 * A row filter that only changes what is on screen: it hides the rows that do not match and changes no cell. The header
 * row always shows. Pure functions; the grid draws the rows these answer and moves the cursor among them.
 */

/** Text as it is compared: case and accents set aside, so “da lat” finds “Đà Lạt”. */
const fold = (text) =>
  String(text)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/giu, "d")
    .toLowerCase();

/** The rows to show of the first `count`, in order, or `null` when nothing is being looked for. */
export function matchingRows(count, textAt, query) {
  const needle = fold(query).trim();
  if (needle === "") return null;
  const rows = [0];
  for (let row = 1; row < count; row += 1) if (fold(textAt(row)).includes(needle)) rows.push(row);
  return rows;
}

/** Where `row` is drawn among the shown rows: its own place, or that of the next shown row when it is hidden. */
export function positionOf(rows, row) {
  if (rows === null) return row;
  const at = rows.findIndex((shown) => shown >= row);
  return at === -1 ? rows.length - 1 : at;
}

/** The row `step` shown rows away from `row`. */
export function rowAfter(rows, row, step) {
  if (rows === null) return row + step;
  let at = positionOf(rows, row);
  // From a hidden row, the next shown one is already one step down.
  if (rows[at] !== row && step > 0) at -= 1;
  return rows[Math.max(0, Math.min(rows.length - 1, at + step))];
}
