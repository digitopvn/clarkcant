import {
  SCENE_ORIGIN,
  revisionOfCursor,
  sceneCommandSchema,
  sceneCursorSchema,
  sequenceSchema,
  workspaceClientIdSchema,
  type ConfirmedScene,
  type SceneCommand,
  type SceneCursor,
  type SceneEdit,
  type SceneItem,
  type SceneItemField,
  type SceneState,
  type WorkspaceClientId,
} from "@clarkcant/contracts";

import { mergeShownScenes, type ScenePlace, type ShownScene } from "./shown-scenes.ts";

/**
 * Edits a screen has made and the node has not answered yet.
 *
 * A draft that has been sent is never altered: its reply may have been lost, and only the same command under the same
 * id is answered with what became of it. One that has not been sent can still give way to a newer one, so a drag is one
 * move rather than a hundred, and its base is worked out when it leaves.
 */
export interface SceneDraft {
  command: SceneCommand;
  /** The page that made it: this one, or an earlier one that left it waiting. The node knows a command by both ids. */
  clientId: WorkspaceClientId;
  /** When, in milliseconds. Pages that share a queue send it in this order: a later edit is made knowing the earlier. */
  madeAt: number;
  /** The revision the person was looking at when they made it, counted as in `ScenePlace`. */
  seenFrom: number;
  sent: boolean;
}

/** An edit the node refused, kept with what the person wrote until they let it go or try again. */
export interface RefusedEdit {
  commandId: string;
  edit: SceneEdit;
  code: string;
  message: string;
}

export interface StoredSceneDrafts {
  drafts: readonly Omit<SceneDraft, "seenFrom">[];
  refused: readonly RefusedEdit[];
  /** What this browser has shown, so that an editor that outlives the page still says what it was opened on. */
  seen?: readonly ShownScene[];
}

/** The part of the browser's `Storage` used here, so a client that is not a page can bring its own. */
export interface TextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where unsent work outlives the page. A store without one keeps it only while it is open. */
export interface SceneDraftStorage {
  load(): StoredSceneDrafts | undefined;
  save(stored: StoredSceneDrafts): void;
}

export function editOf(command: SceneCommand): SceneEdit {
  const { v: _v, commandId: _commandId, base: _base, ...edit } = command;
  return edit as SceneEdit;
}

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "object" && entry !== null) : [];
}

/**
 * Drafts in `localStorage` or anything shaped like it, under one key for each scene. Make one of these for each store.
 *
 * Pages that are open together can share the key: each leaves alone what another has put there, and the next page to
 * open sends whatever is still waiting, so closing a tab strands nothing. A draft that can no longer be read is
 * dropped, and a storage that is full or blocked is not an error: the drafts are still in the open page.
 */
export function webSceneDraftStorage(
  storage: TextStorage,
  key: string,
): SceneDraftStorage {
  /**
   * The commands this page has read or written in each list here. What becomes of them there is its to say; the rest are
   * another page's. The lists are apart: another page may have been refused what this one only had waiting.
   */
  const handled = { drafts: new Set<unknown>(), refused: new Set<unknown>() };
  const read = () => {
    const raw = JSON.parse(storage.getItem(key) ?? "{}") as { drafts?: unknown; refused?: unknown; seen?: unknown };
    const seen = entries(raw.seen).flatMap(({ number, cursor }): ShownScene[] => {
      const known = sequenceSchema.safeParse(number);
      const place = sceneCursorSchema.safeParse(cursor);
      return known.success && place.success ? [{ number: known.data, cursor: place.data }] : [];
    });
    return { drafts: entries(raw.drafts), refused: entries(raw.refused), seen };
  };
  const draftId = ({ command }: Record<string, unknown>) => entries([command])[0]?.commandId;
  const madeAtOf = ({ madeAt }: { madeAt?: unknown }): number => (typeof madeAt === "number" && Number.isFinite(madeAt) ? madeAt : 0);
  /** What other pages have put here, exactly as they wrote it. */
  const ofOthers = () => {
    try {
      const { drafts, refused, seen } = read();
      return {
        drafts: drafts.filter((entry) => !handled.drafts.has(draftId(entry))),
        refused: refused.filter((entry) => !handled.refused.has(entry.commandId)),
        seen,
      };
    } catch {
      return { drafts: [], refused: [], seen: [] };
    }
  };
  return {
    load() {
      try {
        const raw = read();
        for (const entry of raw.drafts) handled.drafts.add(draftId(entry));
        for (const entry of raw.refused) handled.refused.add(entry.commandId);
        const drafts = raw.drafts.flatMap(({ command, clientId, sent, ...rest }) => {
          const made = sceneCommandSchema.safeParse(command);
          const by = workspaceClientIdSchema.safeParse(clientId);
          return made.success && by.success ? [{ command: made.data, clientId: by.data, madeAt: madeAtOf(rest), sent: sent === true }] : [];
        });
        const refused = raw.refused.flatMap(({ commandId, edit, code, message }) => {
          const made = sceneCommandSchema.safeParse({ ...(edit as object), v: 1, commandId, base: SCENE_ORIGIN });
          if (!made.success) return [];
          return [{ commandId: made.data.commandId, edit: editOf(made.data), code: String(code), message: String(message) }];
        });
        return { drafts, refused, seen: raw.seen };
      } catch {
        return undefined;
      }
    },
    save(stored) {
      for (const { command } of stored.drafts) handled.drafts.add(command.commandId);
      for (const { commandId } of stored.refused) handled.refused.add(commandId);
      const others = ofOthers();
      const drafts = [...others.drafts, ...stored.drafts].sort((a, b) => madeAtOf(a) - madeAtOf(b));
      const refused = [...others.refused, ...stored.refused];
      const seen = mergeShownScenes(others.seen, stored.seen ?? []);
      try {
        if (drafts.length === 0 && refused.length === 0 && seen.length === 0) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify({ drafts, refused, seen }));
      } catch {
        // Nothing to do: see above.
      }
    },
  };
}

/* ------------------------------------------------------------------ *
 * One draft for one part
 * ------------------------------------------------------------------ */

/** The one part an edit sets outright, so that setting it again leaves nothing of the first. `undefined` for the rest. */
function partOf(edit: SceneEdit): string | undefined {
  switch (edit.type) {
    case "item.move":
    case "item.resize":
    case "item.pin":
    case "item.rename":
    case "note.edit":
      return `${edit.type} ${edit.itemId}`;
    case "group.rename":
      return `${edit.type} ${edit.groupId}`;
    default:
      return undefined;
  }
}

/**
 * The unsent draft a new one replaces, or `-1`. Only one with nothing after it but edits to other parts: past a layout
 * or a removal, the earlier edit is one the later command was made knowing.
 */
export function replaceableDraft(drafts: readonly SceneDraft[], edit: SceneEdit): number {
  const part = partOf(edit);
  if (part === undefined) return -1;
  for (let index = drafts.length - 1; index >= 0; index -= 1) {
    const draft = drafts[index];
    if (draft === undefined || draft.sent) return -1;
    const other = partOf(draft.command);
    if (other === part) return index;
    if (other === undefined) return -1;
  }
  return -1;
}

/* ------------------------------------------------------------------ *
 * The base a draft leaves with
 * ------------------------------------------------------------------ */

/** One part a command would change, as the node last reported it, or `undefined` where there is no such item or group. */
type TouchedPart = { revision: number; value: unknown } | undefined;

const VALUE_OF: Record<SceneItemField, (item: SceneItem) => unknown> = {
  title: (item) => item.title,
  note: (item) => item.note,
  position: (item) => item.position,
  size: (item) => item.size,
  order: (item) => item.z,
  group: (item) => item.groupId,
  pinned: (item) => item.pinned,
};

/** Every part a command would change. */
function touchedParts(state: SceneState, command: SceneCommand): TouchedPart[] {
  const parts = (itemId: string, ...fields: SceneItemField[]): TouchedPart[] => {
    const item = state.items.get(itemId);
    return fields.map((field) => (item === undefined ? undefined : { revision: item.fieldRevisions[field], value: VALUE_OF[field](item) }));
  };
  switch (command.type) {
    case "item.move":
      return parts(command.itemId, "position");
    case "item.resize":
      return parts(command.itemId, "size");
    case "item.reorder":
      return parts(command.itemId, "order");
    case "item.pin":
      return parts(command.itemId, "pinned");
    case "item.rename":
      return parts(command.itemId, "title");
    case "note.edit":
      return parts(command.itemId, "note");
    case "item.remove":
      return parts(command.itemId, "title", "note", "pinned");
    case "item.group":
    case "item.ungroup":
      return command.itemIds.flatMap((itemId) => parts(itemId, "group"));
    case "group.rename": {
      const group = state.groups.get(command.groupId);
      return [group === undefined ? undefined : { revision: group.titleRevision, value: group.title }];
    }
    case "layout.apply":
      return command.placements.flatMap(({ itemId, position, size }) => [
        ...(position === undefined ? [] : parts(itemId, "position")),
        ...(size === undefined ? [] : parts(itemId, "size")),
      ]);
    case "item.add":
    case "layout.undo":
      return [];
  }
}

/** The base a draft has already. On a scene of an earlier history nothing was seen of what the node holds now. */
export const ownBase = ({ command, seenFrom }: Pick<SceneDraft, "command" | "seenFrom">): ScenePlace => ({
  cursor: command.base,
  revision: seenFrom < 0 ? 0 : revisionOfCursor(command.base),
});

/**
 * Whether what a command would write over in `now`, a scene read afresh, is what the person was looking at in `before`.
 *
 * Judged by what is there: the node may have gone back to a backup between the two, and then their revisions say nothing
 * about each other. `seen` is the revision of `before` the command was made knowing. `untouched` asks for more: that
 * nobody has set it again either, not even to the same.
 */
export function stillAsSeen(
  command: SceneCommand,
  { seen, before, now, untouched }: { seen: number; before: SceneState; now: SceneState; untouched: boolean },
): boolean {
  // A removal also lets go of what waits in a conflict about the item, and nobody can say whether that had been seen.
  if (command.type === "item.remove" && [...now.conflicts.values()].some(({ subject }) => subject.id === command.itemId)) return false;
  const parts = touchedParts(before, command);
  const compared = (touched: readonly TouchedPart[]) =>
    JSON.stringify(touched.map((part) => (part === undefined ? [] : [part.value, untouched ? part.revision : 0])));
  return parts.every((part) => part === undefined || part.revision <= seen) && compared(parts) === compared(touchedParts(now, command));
}

/** How many of its own revisions a screen remembers. Forgetting one can only make an edit ask, never overwrite. */
const REMEMBERED = 2_000;

/** The scene an edit made, and what the person had seen when they made it. */
export interface OwnRevision extends Pick<SceneDraft, "clientId" | "seenFrom"> {
  cursor: SceneCursor;
}

/**
 * The revisions this page made, and what the person had seen when they did.
 *
 * The node judges a later edit against the revision this page's own earlier edit made, which the person knew about
 * without having been shown it. This is how the store says so: a part last changed by this page, from something the
 * person had seen, has not been changed by anybody else since.
 *
 * What earlier pages left waiting is shown here from the start, so this page's edits follow it. Those pages' edits
 * follow only their own: two that were open side by side never saw each other's.
 */
export class OwnRevisions {
  readonly #page: WorkspaceClientId;
  readonly #made = new Map<number, OwnRevision>();

  constructor(page: WorkspaceClientId) {
    this.#page = page;
  }

  record(made: OwnRevision): void {
    this.#made.set(revisionOfCursor(made.cursor), made);
    const oldest = this.#made.keys().next().value;
    if (this.#made.size > REMEMBERED && oldest !== undefined) this.#made.delete(oldest);
  }

  /** The base an unsent draft leaves with. It moves past its own page's revisions only; anything else stays stale. */
  baseFor(state: ConfirmedScene, draft: Omit<SceneDraft, "sent">): ScenePlace {
    const { command, clientId, seenFrom } = draft;
    // Never sent, so it cannot have happened already: an addition is as new as the moment it leaves.
    if (command.type === "item.add") return { cursor: state.cursor, revision: state.revision };
    const base = ownBase(draft);
    // A removal's base also says which waiting drafts the person had seen, so it may not move past one that came later.
    const waiting = command.type === "item.remove" ? [...state.conflicts.values()].filter(({ subject }) => subject.id === command.itemId) : [];
    if (waiting.some((conflict) => conflict.revision > seenFrom)) return base;
    let newest = base;
    for (const part of touchedParts(state, command)) {
      if (part === undefined || part.revision <= seenFrom) continue;
      const made = this.#made.get(part.revision);
      if (made === undefined || made.seenFrom > seenFrom || (clientId !== this.#page && clientId !== made.clientId)) return base;
      if (part.revision > newest.revision) newest = { cursor: made.cursor, revision: part.revision };
    }
    return newest;
  }
}
