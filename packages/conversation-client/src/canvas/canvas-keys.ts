import type { Direction } from "./geometry.ts";

/** What a key press asks the canvas to do. */
export type CanvasKeyAction =
  | { do: "step"; to: Direction | "first" | "last" }
  | { do: "nudge"; dx: number; dy: number }
  | { do: "grow"; dx: number; dy: number }
  | { do: "swap"; by: -1 | 1 }
  | { do: "zoom"; in: boolean }
  | {
      do:
        | "open"
        | "toggle"
        | "range"
        | "all"
        | "remove"
        | "rename"
        | "group"
        | "ungroup"
        | "undo"
        | "redo"
        | "search"
        | "overview"
        | "arrange"
        | "leave";
    };

export interface CanvasKeyPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Where the key was pressed. `item`: an item itself has focus. `content`: something inside a widget has it, so every key
 * but Escape is the widget's. `stage`: anywhere else on the canvas that is not a text field.
 */
export type CanvasKeyPlace = "item" | "content" | "stage";

/** How far an arrow moves or grows an item, in the canvas's own units. */
export const KEY_STEP = 24;

const ARROWS: Readonly<Record<string, Direction>> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
const OFFSETS: Readonly<Record<Direction, readonly [number, number]>> = {
  left: [-KEY_STEP, 0],
  right: [KEY_STEP, 0],
  up: [0, -KEY_STEP],
  down: [0, KEY_STEP],
};

/**
 * What the canvas's own shortcut asks for, from anywhere in the app: Ctrl or Command with `\` opens and closes it, and
 * with Shift as well moves it beside the chat or back over it. Read by the key's place too: on many layouts the sign
 * needs AltGr.
 */
export function canvasShortcut(press: CanvasKeyPress & { code?: string }): "toggle" | "beside" | undefined {
  if (!(press.ctrlKey || press.metaKey) || press.altKey || !(press.key === "\\" || press.key === "|" || press.code === "Backslash")) return undefined;
  return press.shiftKey ? "beside" : "toggle";
}

export function canvasKey(press: CanvasKeyPress, place: CanvasKeyPlace, space: "map" | "list"): CanvasKeyAction | undefined {
  const { key, shiftKey, altKey } = press;
  const command = press.ctrlKey || press.metaKey;
  if (key === "Escape") return { do: "leave" };
  if (place === "content" || altKey) return undefined;
  if (command) {
    if (key.toLowerCase() === "z") return { do: shiftKey ? "redo" : "undo" };
    // Command with Y is the browser's own history on a Mac.
    if (key.toLowerCase() === "y" && press.ctrlKey && !shiftKey) return { do: "redo" };
    if (key.toLowerCase() === "a" && !shiftKey) return { do: "all" };
    const direction = ARROWS[key];
    if (place === "item" && shiftKey && direction !== undefined && space === "map") {
      const [dx, dy] = OFFSETS[direction];
      return { do: "grow", dx, dy };
    }
    return undefined;
  }
  switch (key) {
    case "/":
      return { do: "search" };
    case "0":
      return { do: "overview" };
    case "+":
    case "=":
      return { do: "zoom", in: true };
    case "-":
      return { do: "zoom", in: false };
    case "t":
    case "T":
      return { do: "arrange" };
  }
  if (place !== "item") return undefined;
  const direction = ARROWS[key];
  if (direction !== undefined) {
    if (!shiftKey) return { do: "step", to: direction };
    if (space === "list") return direction === "up" ? { do: "swap", by: -1 } : direction === "down" ? { do: "swap", by: 1 } : undefined;
    const [dx, dy] = OFFSETS[direction];
    return { do: "nudge", dx, dy };
  }
  switch (key) {
    case "Home":
      return { do: "step", to: "first" };
    case "End":
      return { do: "step", to: "last" };
    case "Enter":
      return { do: "open" };
    case " ":
      return { do: shiftKey ? "range" : "toggle" };
    case "Delete":
    case "Backspace":
      return { do: "remove" };
    case "F2":
      return { do: "rename" };
    case "g":
      return { do: "group" };
    case "G":
      return { do: shiftKey ? "ungroup" : "group" };
    default:
      return undefined;
  }
}
