import {
  sceneCommandSchema,
  type SceneCommand,
  type SceneEdit,
  type SceneState,
} from "@clarkcant/contracts";

/**
 * Edits a screen has made and the node has not answered yet.
 *
 * A draft that has been sent is never altered: its reply may have been lost, and only the same command under the same
 * id is answered with what became of it. One that has not been sent can still change, so a drag is one move rather
 * than a hundred, and its base revision is worked out when it leaves.
 */
export interface SceneDraft {
  command: SceneCommand;
  /** The revision the person was looking at when they made it. */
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
  drafts: readonly { command: SceneCommand; sent: boolean }[];
  refused: readonly RefusedEdit[];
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
  const { v: _v, commandId: _commandId, baseRevision: _baseRevision, ...edit } = command;
  return edit as SceneEdit;
}

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "object" && entry !== null) : [];
}

/**
 * Drafts in `localStorage` or anything shaped like it, under one key for each scene and screen. A draft that can no longer be read is dropped, and a storage that
 * is full or blocked is not an error: the drafts are still in the open page.
 */
export function webSceneDraftStorage(
  storage: TextStorage,
  key: string,
): SceneDraftStorage {
  return {
    load() {
      try {
        const raw = JSON.parse(storage.getItem(key) ?? "{}") as { drafts?: unknown; refused?: unknown };
        const drafts = entries(raw.drafts).flatMap(({ command, sent }) => {
          const read = sceneCommandSchema.safeParse(command);
          return read.success ? [{ command: read.data, sent: sent === true }] : [];
        });
        const refused = entries(raw.refused).flatMap(({ commandId, edit, code, message }) => {
          const read = sceneCommandSchema.safeParse({ ...(edit as object), v: 1, commandId, baseRevision: 0 });
          if (!read.success) return [];
          return [{ commandId: read.data.commandId, edit: editOf(read.data), code: String(code), message: String(message) }];
        });
        return { drafts, refused };
      } catch {
        return undefined;
      }
    },
    save(stored) {
      try {
        if (stored.drafts.length === 0 && stored.refused.length === 0) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify(stored));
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
 * The base revision a draft leaves with
 * ------------------------------------------------------------------ */

/** The revision of every part a command would change, as the node last reported them. */
function touchedRevisions(state: SceneState, command: SceneCommand): number[] {
  const known = (...revisions: (number | undefined)[]): number[] => revisions.filter((revision) => revision !== undefined);
  const item = (itemId: string) => state.items.get(itemId)?.fieldRevisions;
  switch (command.type) {
    case "item.move":
      return known(item(command.itemId)?.position);
    case "item.resize":
      return known(item(command.itemId)?.size);
    case "item.reorder":
      return known(item(command.itemId)?.order);
    case "item.pin":
      return known(item(command.itemId)?.pinned);
    case "item.rename":
      return known(item(command.itemId)?.title);
    case "note.edit":
      return known(item(command.itemId)?.note);
    case "item.remove":
      return known(item(command.itemId)?.title, item(command.itemId)?.note, item(command.itemId)?.pinned);
    case "item.group":
    case "item.ungroup":
      return command.itemIds.flatMap((itemId) => known(item(itemId)?.group));
    case "group.rename":
      return known(state.groups.get(command.groupId)?.titleRevision);
    case "layout.apply":
      return command.placements.flatMap((placement) => {
        const revisions = item(placement.itemId);
        return known(
          placement.position === undefined ? undefined : revisions?.position,
          placement.size === undefined ? undefined : revisions?.size,
        );
      });
    case "item.add":
    case "layout.undo":
      return [];
  }
}

/** How many of its own revisions a screen remembers. Forgetting one can only make an edit ask, never overwrite. */
const REMEMBERED = 2_000;

/**
 * The revisions this screen made, and what the person had seen when they did.
 *
 * The node judges a later edit against the revision this screen's own earlier edit made, which the person knew about
 * without having been shown its number. This is how the store says so: a part last changed by this screen, from
 * something the person had seen, has not been changed by anybody else since.
 */
export class OwnRevisions {
  readonly #seenFrom = new Map<number, number>();

  record(revision: number, seenFrom: number): void {
    this.#seenFrom.set(revision, seenFrom);
    const oldest = this.#seenFrom.keys().next().value;
    if (this.#seenFrom.size > REMEMBERED && oldest !== undefined) this.#seenFrom.delete(oldest);
  }

  /** The base an unsent draft leaves with. It moves past this screen's own revisions only; anything else stays stale. */
  baseFor(state: SceneState, draft: Pick<SceneDraft, "command" | "seenFrom">): number {
    const { command, seenFrom } = draft;
    // Never sent, so it cannot have happened already: an addition is as new as the moment it leaves.
    if (command.type === "item.add") return Math.max(seenFrom, state.revision);
    // A removal's base also says which waiting drafts the person had seen, so it may not move past one that came later.
    const waiting = command.type === "item.remove" ? [...state.conflicts.values()].filter(({ subject }) => subject.id === command.itemId) : [];
    if (waiting.some((conflict) => conflict.revision > seenFrom)) return seenFrom;
    const touched = touchedRevisions(state, command);
    const onlyOwn = touched.every((revision) => {
      const from = this.#seenFrom.get(revision);
      return revision <= seenFrom || (from !== undefined && from <= seenFrom);
    });
    return onlyOwn ? Math.max(seenFrom, ...touched) : seenFrom;
  }
}
