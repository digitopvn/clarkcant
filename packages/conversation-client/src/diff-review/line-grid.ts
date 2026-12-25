/**
 * The lines of one file of a patch as they are drawn, and how the keyboard moves among those that can be pointed at.
 */
import { patchLineId, type PatchFile, type PatchLine } from "@clarkcant/contracts";

export type DiffView = "split" | "unified";

export interface LineCell {
  id: string;
  line: PatchLine;
  /** An unchanged line drawn a second time, on the side before: it is shown there and pointed at on the other side. */
  mirror?: true;
}

export type DiffRow = { header: string } | { cells: readonly (LineCell | undefined)[] };

/** Side by side, a removed line stands beside the line that replaced it; unified keeps the order of the patch. */
export function diffRows(file: PatchFile, digest: string, view: DiffView): DiffRow[] {
  const cell = (line: PatchLine): LineCell => ({ id: patchLineId(digest, file.path, line), line });
  const rows: DiffRow[] = [];
  for (const hunk of file.hunks) {
    rows.push({ header: hunk.header });
    if (view === "unified") {
      for (const line of hunk.lines) rows.push({ cells: [cell(line)] });
      continue;
    }
    let removed: PatchLine[] = [];
    let added: PatchLine[] = [];
    const flush = (): void => {
      for (let at = 0; at < Math.max(removed.length, added.length); at += 1) {
        const before = removed[at];
        const after = added[at];
        rows.push({ cells: [before && cell(before), after && cell(after)] });
      }
      removed = [];
      added = [];
    };
    for (const line of hunk.lines) {
      if (line.kind === "remove") removed.push(line);
      else if (line.kind === "add") added.push(line);
      else {
        flush();
        rows.push({ cells: [{ ...cell(line), mirror: true }, cell(line)] });
      }
    }
    flush();
  }
  return rows;
}

/** Each drawn row of lines, with the id that can be pointed at in each column. */
export function targetGrid(rows: readonly DiffRow[]): (string | undefined)[][] {
  return rows.flatMap((row) => ("cells" in row ? [row.cells.map((cell) => (cell?.mirror ? undefined : cell?.id))] : []));
}

export interface GridPlace {
  row: number;
  column: number;
}

export function placeOf(grid: readonly (string | undefined)[][], id: string): GridPlace | undefined {
  for (let row = 0; row < grid.length; row += 1) {
    const column = grid[row]?.indexOf(id) ?? -1;
    if (column !== -1) return { row, column };
  }
  return undefined;
}

export const GRID_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"] as const;
export type GridKey = (typeof GRID_KEYS)[number];

/** Where a key takes the keyboard: up and down stay on their side, left and right go to the nearest line of the other. */
export function moveInGrid(grid: readonly (string | undefined)[][], from: GridPlace, key: GridKey): GridPlace {
  const has = (row: number, column: number): boolean => grid[row]?.[column] !== undefined;
  const scan = (start: number, step: 1 | -1, column: number): GridPlace | undefined => {
    for (let row = start; row >= 0 && row < grid.length; row += step) if (has(row, column)) return { row, column };
    return undefined;
  };
  if (key === "ArrowUp") return scan(from.row - 1, -1, from.column) ?? from;
  if (key === "ArrowDown") return scan(from.row + 1, 1, from.column) ?? from;
  if (key === "Home") return scan(0, 1, from.column) ?? from;
  if (key === "End") return scan(grid.length - 1, -1, from.column) ?? from;
  const column = from.column + (key === "ArrowLeft" ? -1 : 1);
  for (let away = 0; away < grid.length; away += 1) {
    if (has(from.row - away, column)) return { row: from.row - away, column };
    if (has(from.row + away, column)) return { row: from.row + away, column };
  }
  return from;
}
