/**
 * The lines of one file, each a button. A press points at the line, by mouse, touch or Enter and Space; the arrow keys,
 * Home and End move among them, with one line in the tab order. No hooks: what is pointed at is given from outside.
 */
import type { KeyboardEvent, ReactElement, ReactNode } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { GRID_KEYS, moveInGrid, placeOf, targetGrid, type DiffRow, type DiffView, type GridKey, type LineCell } from "./line-grid.ts";

export interface DiffLinesProps {
  rows: readonly DiffRow[];
  view: DiffView;
  /** The line the node holds as pointed at. */
  pointed: string | undefined;
  /** The line the Tab key reaches. */
  tabStop: string | undefined;
  /** The change is an older one now: nothing can be pointed at. */
  stale: boolean;
  t: (key: MessageKey) => string;
  register: (id: string, element: HTMLButtonElement | null) => void;
  onFocusLine: (id: string) => void;
  focusLine: (id: string) => void;
  onPoint: (id: string) => void;
  /** Drawn under the row that holds this line. */
  note?: { lineId: string; content: ReactNode } | undefined;
}

export function DiffLines({ rows, view, pointed, tabStop, stale, t, register, onFocusLine, focusLine, onPoint, note }: DiffLinesProps): ReactElement {
  const grid = targetGrid(rows);

  function move(event: KeyboardEvent<HTMLButtonElement>, id: string): void {
    if (!(GRID_KEYS as readonly string[]).includes(event.key)) return;
    event.preventDefault();
    const from = placeOf(grid, id);
    if (!from) return;
    const to = moveInGrid(grid, from, event.key as GridKey);
    const next = grid[to.row]?.[to.column];
    if (next !== undefined) focusLine(next);
  }

  function drawLine({ id, line, mirror }: LineCell, column: number): ReactElement {
    const number = view === "split" && column === 0 ? (line.oldLine ?? line.newLine) : (line.newLine ?? line.oldLine);
    const content = (
      <>
        <span aria-hidden="true" className="cc-diff-number">{number}</span>
        <span aria-hidden="true">{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : ""}</span>
        <span aria-hidden="true" className="cc-diff-text">{line.text === "" ? " " : line.text}</span>
      </>
    );
    if (mirror) {
      return <div className="cc-diff-line" data-kind={line.kind} data-pointed={id === pointed} aria-hidden="true">{content}</div>;
    }
    return (
      <button
        type="button"
        className="cc-diff-line"
        data-kind={line.kind}
        data-line-id={id}
        data-pointed={id === pointed}
        aria-pressed={id === pointed}
        aria-disabled={stale || undefined}
        aria-label={fillMessage(t(`diffReview.line.${line.kind}`), { line: number ?? "", text: line.text })}
        tabIndex={id === tabStop ? 0 : -1}
        ref={(element) => register(id, element)}
        onFocus={() => onFocusLine(id)}
        onKeyDown={(event) => move(event, id)}
        onClick={() => {
          if (!stale) onPoint(id);
        }}
      >
        {content}
      </button>
    );
  }

  return (
    <>
      {rows.map((row, at) => "header" in row ? (
        <div key={`hunk ${row.header} ${at}`} className="cc-diff-review-hunk" aria-hidden="true">{row.header}</div>
      ) : (
        <div key={row.cells.map((cell) => cell?.id).join(" ")}>
          <div className="cc-diff-review-row">
            {row.cells.map((cell, column) => (
              // A side with no line keeps its column, so the two sides stay level.
              <div key={column}>{cell && drawLine(cell, column)}</div>
            ))}
          </div>
          {note && row.cells.some((cell) => cell?.id === note.lineId && !cell.mirror) && note.content}
        </div>
      ))}
    </>
  );
}
