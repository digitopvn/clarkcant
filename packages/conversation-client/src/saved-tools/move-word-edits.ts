import type { SavedToolRecipe } from "@clarkcant/contracts";

import type { WordEdits } from "./ToolWords.tsx";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What an entry of a list is called wherever it stands: a part, an input, a column, or the button of a part. */
function nameOf(entry: unknown): string | undefined {
  if (!record(entry)) return undefined;
  const names = [entry.sectionId, entry.inputId, entry.key, "effectCategory" in entry ? entry.label : undefined];
  return names.some((name) => typeof name === "string") ? JSON.stringify(names) : undefined;
}

function movedPath(path: string, was: unknown, now: unknown): string | undefined {
  let [from, to] = [was, now];
  const moved: string[] = [];
  for (const part of path.split("/").slice(1)) {
    const name = Array.isArray(from) ? nameOf(from[Number(part)]) : undefined;
    const at = name === undefined ? part : String(Array.isArray(to) ? to.findIndex((entry) => nameOf(entry) === name) : -1);
    if (at === "-1") return undefined;
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    from = (from as Record<string, unknown> | undefined)?.[key];
    to = (to as Record<string, unknown> | undefined)?.[name === undefined ? key : at];
    moved.push(at);
  }
  return typeof to === "string" ? `/${moved.join("/")}` : undefined;
}

/**
 * What a person typed over the words of one version, on the same words of a newer one somebody else made meanwhile.
 *
 * A word is known by where it stands, and a part taken out moves every part after it. Without this, a title typed for one
 * part would be saved as another part's. What was typed on something that is gone is gone with it.
 */
export function moveWordEdits(edits: WordEdits, was: SavedToolRecipe, now: SavedToolRecipe): WordEdits {
  return Object.fromEntries(Object.entries(edits).flatMap(([path, text]) => {
    const moved = movedPath(path, was, now);
    return moved === undefined ? [] : [[moved, text] as const];
  }));
}
