import {
  sceneCommandSchema,
  workspaceClientIdSchema,
  type SceneCommand,
  type SceneEdit,
  type SceneState,
  type WorkspaceClientId,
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
  /** The page that made it: this one, or an earlier one that left it waiting. The node knows a command by both ids. */
  clientId: WorkspaceClientId;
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
  drafts: readonly Omit<SceneDraft, "seenFrom">[];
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
  /** The commands this page has read or written here. What becomes of them is its to say; the rest are another page's. */
  const handled = new Set<unknown>();
  const read = () => {
    const raw = JSON.parse(storage.getItem(key) ?? "{}") as { drafts?: unknown; refused?: unknown };
    return { drafts: entries(raw.drafts), refused: entries(raw.refused) };
  };
  const draftId = ({ command }: Record<string, unknown>) => entries([command])[0]?.commandId;
  /** What other pages have put here, exactly as they wrote it. */
  const ofOthers = () => {
    try {
      const { drafts, refused } = read();
      return { drafts: drafts.filter((entry) => !handled.has(draftId(entry))), refused: refused.filter((entry) => !handled.has(entry.commandId)) };
    } catch {
      return { drafts: [], refused: [] };
    }
  };
  return {
    load() {
      try {
        const raw = read();
        for (const entry of raw.drafts) handled.add(draftId(entry));
        for (const entry of raw.refused) handled.add(entry.commandId);
        const drafts = raw.drafts.flatMap(({ command, clientId, sent }) => {
          const made = sceneCommandSchema.safeParse(command);
          const by = workspaceClientIdSchema.safeParse(clientId);
          return made.success && by.success ? [{ command: made.data, clientId: by.data, sent: sent === true }] : [];
        });
        const refused = raw.refused.flatMap(({ commandId, edit, code, message }) => {
          const made = sceneCommandSchema.safeParse({ ...(edit as object), v: 1, commandId, baseRevision: 0 });
          if (!made.success) return [];
          return [{ commandId: made.data.commandId, edit: editOf(made.data), code: String(code), message: String(message) }];
        });
        return { drafts, refused };
      } catch {
        return undefined;
      }
    },
    save(stored) {
      for (const { command } of stored.drafts) handled.add(command.commandId);
      for (const { commandId } of stored.refused) handled.add(commandId);
      const others = ofOthers();
      const drafts = [...others.drafts, ...stored.drafts];
      const refused = [...others.refused, ...stored.refused];
      try {
        if (drafts.length === 0 && refused.length === 0) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify({ drafts, refused }));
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
 * The revisions this page made, and what the person had seen when they did.
 *
 * The node judges a later edit against the revision this page's own earlier edit made, which the person knew about
 * without having been shown its number. This is how the store says so: a part last changed by this page, from
 * something the person had seen, has not been changed by anybody else since.
 *
 * What earlier pages left waiting is shown here from the start, so this page's edits follow it. Those pages' edits
 * follow only their own: two that were open side by side never saw each other's.
 */
export class OwnRevisions {
  readonly #page: WorkspaceClientId;
  readonly #made = new Map<number, Pick<SceneDraft, "clientId" | "seenFrom">>();

  constructor(page: WorkspaceClientId) {
    this.#page = page;
  }

  record(revision: number, { clientId, seenFrom }: Pick<SceneDraft, "clientId" | "seenFrom">): void {
    this.#made.set(revision, { clientId, seenFrom });
    const oldest = this.#made.keys().next().value;
    if (this.#made.size > REMEMBERED && oldest !== undefined) this.#made.delete(oldest);
  }

  /** The base an unsent draft leaves with. It moves past its own page's revisions only; anything else stays stale. */
  baseFor(state: SceneState, draft: Omit<SceneDraft, "sent">): number {
    const { command, clientId, seenFrom } = draft;
    // Never sent, so it cannot have happened already: an addition is as new as the moment it leaves.
    if (command.type === "item.add") return Math.max(seenFrom, state.revision);
    // A removal's base also says which waiting drafts the person had seen, so it may not move past one that came later.
    const waiting = command.type === "item.remove" ? [...state.conflicts.values()].filter(({ subject }) => subject.id === command.itemId) : [];
    if (waiting.some((conflict) => conflict.revision > seenFrom)) return seenFrom;
    const touched = touchedRevisions(state, command);
    const onlyOwn = touched.every((revision) => {
      if (revision <= seenFrom) return true;
      const made = this.#made.get(revision);
      return made !== undefined && made.seenFrom <= seenFrom && (clientId === this.#page || clientId === made.clientId);
    });
    return onlyOwn ? Math.max(seenFrom, ...touched) : seenFrom;
  }
}
