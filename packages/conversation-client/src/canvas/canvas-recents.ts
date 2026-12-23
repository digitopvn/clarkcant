import type { TextStorage } from "../workspace/index.ts";

/**
 * What this screen had in front of the person lately, newest first.
 *
 * Kept on the screen and not in the workspace: "the photo from before" means the one *they* had open here, and a second
 * computer looking at the same canvas has its own before.
 */
export interface CanvasVisit {
  itemId: string;
  at: string;
}

const KEPT = 50;

export function readVisits(storage: TextStorage, key: string): CanvasVisit[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry: unknown) => {
      const { itemId, at } = (entry ?? {}) as { itemId?: unknown; at?: unknown };
      return typeof itemId === "string" && typeof at === "string" && !Number.isNaN(Date.parse(at)) ? [{ itemId, at }] : [];
    });
  } catch {
    return [];
  }
}

export function withVisit(visits: readonly CanvasVisit[], itemId: string, at: string): CanvasVisit[] {
  return [{ itemId, at }, ...visits.filter((visit) => visit.itemId !== itemId)].slice(0, KEPT);
}

export function writeVisits(storage: TextStorage, key: string, visits: readonly CanvasVisit[]): void {
  try {
    storage.setItem(key, JSON.stringify(visits));
  } catch {
    // Full or blocked: this session still has them.
  }
}
