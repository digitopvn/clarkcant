import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { patchLineId, readPatch } from "@clarkcant/contracts";
import { DiffLines, type DiffLinesProps } from "../src/diff-review/diff-lines.tsx";
import { diffRows, moveInGrid, placeOf, targetGrid } from "../src/diff-review/line-grid.ts";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";
import { findAll } from "./block-helpers.ts";

/**
 * Pointing at a line of a change: which lines can be pointed at, and that a press and the keyboard reach the same one.
 */
const DIGEST = `sha256:${"a".repeat(64)}`;
const file = readPatch([
  "diff --git a/limit.ts b/limit.ts",
  "--- a/limit.ts",
  "+++ b/limit.ts",
  "@@ -1,3 +1,4 @@",
  " export function limit(value?: number) {",
  "-  return value ?? 100;",
  "+  const asked = value ?? 50;",
  "+  return Math.min(asked, 100);",
  " }",
  "",
].join("\n"))[0];
if (!file) throw new Error("The patch was not read.");
const lines = file.hunks[0]?.lines ?? [];
const id = (at: number): string => patchLineId(DIGEST, file.path, lines[at] as NonNullable<(typeof lines)[number]>);
const [opening, removed, added, addedToo, closing] = [id(0), id(1), id(2), id(3), id(4)];

describe("the lines of a change side by side", () => {
  it("sets a removed line beside what replaced it, and points at an unchanged line only on the side after", () => {
    expect(targetGrid(diffRows(file, DIGEST, "split"))).toEqual([
      [undefined, opening], [removed, added], [undefined, addedToo], [undefined, closing],
    ]);
    expect(targetGrid(diffRows(file, DIGEST, "unified"))).toEqual([[opening], [removed], [added], [addedToo], [closing]]);
  });

  it("moves with the keys without leaving a side, and across to the nearest line of the other", () => {
    const grid = targetGrid(diffRows(file, DIGEST, "split"));
    const at = (line: string) => {
      const place = placeOf(grid, line);
      if (!place) throw new Error(`${line} is not in the grid`);
      return place;
    };
    const go = (line: string, key: Parameters<typeof moveInGrid>[2]) => {
      const to = moveInGrid(grid, at(line), key);
      return grid[to.row]?.[to.column];
    };
    expect(go(opening, "ArrowDown")).toBe(added);
    expect(go(added, "ArrowDown")).toBe(addedToo);
    expect(go(added, "ArrowLeft")).toBe(removed);
    expect(go(closing, "ArrowLeft")).toBe(removed);
    expect(go(removed, "ArrowRight")).toBe(added);
    expect(go(removed, "ArrowUp")).toBe(removed);
    expect(go(added, "End")).toBe(closing);
    expect(go(addedToo, "Home")).toBe(opening);
  });
});

describe("pointing at a line", () => {
  const draw = (over: Partial<DiffLinesProps> = {}) => {
    const onPoint = vi.fn();
    const focusLine = vi.fn();
    const props: DiffLinesProps = {
      rows: diffRows(file, DIGEST, "split"), view: "split", pointed: added, tabStop: added, stale: false,
      t: (key: MessageKey) => CATALOGS.en[key], register: () => {}, onFocusLine: () => {}, focusLine, onPoint, ...over,
    };
    const tree = DiffLines(props) as ReactElement;
    const button = (line: string) => {
      const found = findAll(tree, "data-line-id").find((element) => element.props["data-line-id"] === line);
      if (!found) throw new Error(`no button for ${line}`);
      return found.props as { onClick: () => void; onKeyDown: (event: unknown) => void; tabIndex: number; "aria-pressed": boolean; "aria-label": string };
    };
    return { tree, button, onPoint, focusLine, html: renderToStaticMarkup(createElement(DiffLines, props)) };
  };

  it("names each line, marks the pointed one and keeps one line in the tab order", () => {
    const { button, html } = draw();
    expect([opening, removed, added, addedToo, closing].map((line) => button(line).tabIndex)).toEqual([-1, -1, 0, -1, -1]);
    expect(button(added)["aria-pressed"]).toBe(true);
    expect(button(removed)["aria-pressed"]).toBe(false);
    expect(button(removed)["aria-label"]).toBe("Old line 2, removed:   return value ?? 100;");
    expect(button(added)["aria-label"]).toBe("New line 2, added:   const asked = value ?? 50;");
    expect(html.match(/data-line-id=/gu)).toHaveLength(5);
  });

  it("reaches the same line by a press and by the arrow keys and Enter", () => {
    const { button, onPoint, focusLine } = draw();
    button(addedToo).onClick();
    const preventDefault = vi.fn();
    button(added).onKeyDown({ key: "ArrowDown", preventDefault });
    expect(focusLine).toHaveBeenCalledWith(addedToo);
    // Enter and Space on a focused button press it: the same handler as the pointer's.
    button(addedToo).onClick();
    expect(onPoint.mock.calls).toEqual([[addedToo], [addedToo]]);
    expect(preventDefault).toHaveBeenCalledOnce();
    button(added).onKeyDown({ key: "a", preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("points at nothing once the change is an older one", () => {
    const { button, onPoint } = draw({ stale: true, pointed: undefined });
    button(added).onClick();
    expect(onPoint).not.toHaveBeenCalled();
  });
});
