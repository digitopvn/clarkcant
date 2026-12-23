import { SCENE_ORIGIN, revisionOfCursor, type SceneCursor } from "@clarkcant/contracts";

/** A scene the node has had, and how much of what it holds now had been seen there. */
export interface ScenePlace {
  cursor: SceneCursor;
  /** Below zero: a scene of an earlier history, or one that may be. Nothing the node holds now is known to be seen there. */
  revision: number;
}

/** A scene by the number a host knows it under. */
export interface ShownScene {
  number: number;
  cursor: SceneCursor;
}

/** How many scenes a page remembers. An edit made on a forgotten one can only ask, never overwrite. */
const REMEMBERED = 2_000;
/** How many of them outlive the page. */
const KEPT = 200;

/**
 * The scenes this browser has shown, each under one number.
 *
 * A host keeps the number of the scene an editor was opened on, across a reload too, and hands it back with the edit. It
 * is the node's own revision, except where a node that went back to a backup gives a revision out a second time: then it
 * is the next number not used yet, so that no number ever stands for two scenes.
 */
export class ShownScenes {
  /** Lowest number first. */
  readonly #places: Map<number, ScenePlace>;

  constructor(kept: Iterable<ShownScene> = []) {
    const inOrder = [...kept].sort((a, b) => a.number - b.number);
    this.#places = new Map(inOrder.map(({ number, cursor }) => [number, { cursor, revision: revisionOfCursor(cursor) }]));
  }

  numberOf(cursor: SceneCursor): number {
    let last = -1;
    const revision = revisionOfCursor(cursor);
    for (const [number, place] of this.#places) {
      if (place.cursor === cursor) {
        // One an earlier page wrote down may be where the node still is.
        if (place.revision !== revision) this.#places.set(number, { cursor, revision });
        return number;
      }
      last = number;
    }
    const number = Math.max(revision, last + 1);
    this.#places.set(number, { cursor, revision });
    const oldest = this.#places.keys().next().value;
    if (this.#places.size > REMEMBERED && oldest !== undefined) this.#places.delete(oldest);
    return number;
  }

  /** What was on screen under a number. For one that was never given out, the last scene before it. */
  at(number: number): ScenePlace {
    let found: ScenePlace = { cursor: SCENE_ORIGIN, revision: 0 };
    for (const [known, place] of this.#places) if (known <= number) found = place;
    return found;
  }

  /**
   * Every scene so far is of an earlier history, or may be. Answers what moves a revision of it below zero, keeping their
   * order: which of two edits was made knowing more still matters.
   */
  startOver(): (revision: number) => number {
    const past = Math.max(0, ...[...this.#places.values()].map((place) => place.revision)) + 1;
    const moved = (revision: number) => Math.min(revision, past - 1) - past;
    for (const [number, place] of this.#places) this.#places.set(number, { ...place, revision: moved(place.revision) });
    return moved;
  }

  kept(): ShownScene[] {
    return [...this.#places].slice(-KEPT).map(([number, { cursor }]) => ({ number, cursor }));
  }
}

/**
 * What two pages that share a storage have shown. A number they gave to different scenes stands for neither: an edit made
 * under it then asks about everything it touches.
 */
export function mergeShownScenes(...lists: readonly (readonly ShownScene[])[]): ShownScene[] {
  const merged = new Map<number, SceneCursor>();
  for (const { number, cursor } of lists.flat()) {
    const other = merged.get(number);
    merged.set(number, other === undefined || other === cursor ? cursor : SCENE_ORIGIN);
  }
  return [...merged].map(([number, cursor]) => ({ number, cursor })).sort((a, b) => a.number - b.number).slice(-KEPT);
}
