import {
  DEFAULT_SCENE_VIEW,
  WORKSPACE_LIMITS,
  applySceneCommand,
  applySceneDelta,
  itemsInOrder,
  revisionMadeBy,
  revisionOfCursor,
  sceneCommandSchema,
  sceneStateOf,
  sceneViewStateSchema,
  type CommandId,
  type ConfirmedScene,
  type Instant,
  type SceneCommand,
  type SceneCommandOutcome,
  type SceneConflict,
  type SceneConflictChoice,
  type SceneEdit,
  type SceneGroup,
  type SceneId,
  type SceneItem,
  type SceneLayout,
  type SceneResolutionCode,
  type SceneState,
  type SceneViewState,
  type Workspace,
  type WorkspaceClientId,
} from "@clarkcant/contracts";

import {
  OwnRevisions,
  editOf,
  ownBase,
  replaceableDraft,
  stillAsSeen,
  type RefusedEdit,
  type SceneDraft,
  type SceneDraftStorage,
} from "./scene-drafts.ts";
import { ShownScenes, type ScenePlace } from "./shown-scenes.ts";
import { WorkspaceAnswerError, type WorkspaceApi } from "./workspace-api.ts";
import { newSceneCommandId, pageClientId } from "./workspace-ids.ts";

/**
 * One scene as one screen holds it.
 *
 * What the node confirmed is kept apart from what this screen has done and not yet heard back about; what is shown is
 * the first with the second applied on top, by the same rules the node uses. So an edit shows at once, a conflict shows
 * before the node has answered, and an answer replaces a guess instead of being merged with it.
 *
 * Edits leave in the order they were made, one request at a time. When the node cannot be reached they wait, and after
 * any gap the scene is brought up to date before the next one leaves, so each is judged against what is there now and
 * the scene the person was looking at. The store starts nothing and stops nothing: it only arranges.
 *
 * A node can go back to a backup and count on from there. Its cursors tell the two histories apart: the store then reads
 * the scene afresh, and an edit still waiting goes on by itself only where what it would replace is what the person saw.
 *
 * The node does not push yet, so a host calls `refresh()` when the screen comes back into view, reconnects, or wants to
 * see what another screen did.
 */

/** What there is to draw. */
export interface VisibleScene {
  sceneId: SceneId;
  /**
   * The newest revision the node has confirmed. An editor that stays open keeps the one it was opened at and passes it
   * back with its edit, so that what arrived while the person was typing is not taken as seen. With `drafts` it can do so
   * after a reload too. It only grows: where a node that went back to a backup counts through revisions this browser has
   * shown already, the numbers here go on from the last one instead.
   */
  revision: number;
  /** Furthest first, with this screen's unsent edits in place. */
  items: readonly SceneItem[];
  groups: readonly SceneGroup[];
  conflicts: readonly SceneConflict[];
  /** The layout that `undoLayout` would undo. */
  lastLayout: SceneLayout | null;
}
/**
 * `offline`: the node cannot be reached; edits wait and are tried again. `refused`: it answered and said no, which
 * trying again would not change; `problem` says why, and edits wait for `refresh()`.
 */
export type SceneStoreStatus = "loading" | "live" | "offline" | "refused";

export interface SceneStoreProblem {
  code: string;
  message: string;
}

export interface SceneStoreState {
  status: SceneStoreStatus;
  problem: SceneStoreProblem | null;
  /** `null` for a store opened on a scene by its id. */
  workspace: Workspace | null;
  /** `null` until the node has answered once. */
  scene: VisibleScene | null;
  /** Edits the node has not answered yet. */
  unsent: number;
  /** Edits the node refused, with what the person wrote, until `retry` or `dismiss`. */
  refused: readonly RefusedEdit[];
  /** Items a newer node put on the scene that this app cannot show. */
  unreadableItemIds: readonly string[];
  /** Where this screen is looking. No other screen receives it. */
  view: SceneViewState;
}

export type SceneDispatch =
  | { ok: true; commandId: CommandId }
  | { ok: false; code: "NOT_READY" | "INVALID_EDIT" | "QUEUE_FULL"; message: string };

export type SceneResolutionResult = { ok: true } | { ok: false; code: SceneResolutionCode | "OFFLINE" | "REFUSED"; message: string };

export interface SceneStoreOptions {
  api: WorkspaceApi;
  /** This screen's id: its view is kept under it. What it writes is signed `${clientId}-` and an ending for each page. */
  clientId: WorkspaceClientId;
  /** Absent: the workspace's default scene. */
  sceneId?: string;
  /** Keeps unsent edits across a reload. One place for each scene. */
  drafts?: SceneDraftStorage;
  now?: () => Date;
  /** How long a moving camera settles before it is saved. */
  viewSaveDelayMs?: number;
}

export interface SceneStore {
  /** With `getState`, the pair React's `useSyncExternalStore` takes. */
  subscribe(listener: () => void): () => void;
  /** The same object until something changes. */
  getState(): SceneStoreState;
  /**
   * Make an edit. It shows at once and leaves as soon as it can. `baseRevision` is for an editor that was open for a
   * while: the `scene.revision` when it opened. Send a drag when it is let go, not on every move.
   */
  dispatch(edit: SceneEdit, options?: { baseRevision?: number }): SceneDispatch;
  /** Undo the last layout, whoever applied it. */
  undoLayout(): SceneDispatch;
  /** Settle a conflict as it was shown. Refused with `CONFLICT_CHANGED` when it is no longer that conflict. */
  resolve(shown: SceneConflict, choice: SceneConflictChoice): Promise<SceneResolutionResult>;
  /**
   * Read the scene, or what has changed on it since, then send what is waiting: the first thing to call, and whatever
   * an earlier visit left unsent goes with it. Never rejects; `getState().status` says how it went.
   */
  refresh(): Promise<void>;
  /** Wait until nothing is on its way, or the node cannot be reached. Never rejects. */
  flush(): Promise<void>;
  /** Make a refused edit again, as a new one against what is there now. */
  retry(commandId: string): SceneDispatch;
  dismiss(commandId: string): void;
  setView(patch: Partial<Omit<SceneViewState, "v">>): void;
  /** Stop. Unsent edits stay in `drafts`, and a view not yet saved is sent as the page goes. */
  close(): void;
}

const QUEUE_MAX = 1_000;
const RETRY_MS = { first: 2_000, longest: 30_000 } as const;
/** Leaves room for the request around its commands. */
const BATCH_BYTES = WORKSPACE_LIMITS.requestBytes - 4_096;

const encoder = new TextEncoder();
const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

function refusalIn(cause: unknown): { status: number; code: string; message: string } | undefined {
  if (!(cause instanceof Error)) return undefined;
  const { status, code } = cause as { status?: unknown; code?: unknown };
  return typeof status === "number" && typeof code === "string" ? { status, code, message: cause.message } : undefined;
}

/** Whether the node answered and meant it, rather than being away, busy or in trouble. */
function isRefusal(cause: unknown): boolean {
  const status = refusalIn(cause)?.status;
  if (status === undefined) return false;
  return cause instanceof WorkspaceAnswerError || (status >= 400 && status < 500 && status !== 408 && status !== 429);
}

export function createSceneStore(options: SceneStoreOptions): SceneStore {
  const { api, clientId } = options;
  const page = pageClientId(clientId);
  const now = options.now ?? (() => new Date());
  // SAFETY: `toISOString` is the form `Instant` names.
  const at = () => now().toISOString() as Instant;

  let status: SceneStoreStatus = "loading";
  let problem: SceneStoreProblem | null = null;
  let workspace: Workspace | null = null;
  let sceneId: SceneId | undefined;
  let confirmed: ConfirmedScene | undefined;
  const stored = options.drafts?.load();
  const shownScenes = new ShownScenes(stored?.seen);
  // The node may have gone back to a backup since an earlier page wrote these down. Until it has said otherwise, their
  // numbers are compared with none of its own.
  const earlier = shownScenes.startOver();
  let drafts: SceneDraft[] = (stored?.drafts ?? []).map((draft) => ({ ...draft, seenFrom: earlier(revisionOfCursor(draft.command.base)) }));
  let lastMadeAt = Math.max(0, ...drafts.map((draft) => draft.madeAt));
  let refused: RefusedEdit[] = [...(stored?.refused ?? [])];
  let unreadable = new Set<string>();
  let own = new OwnRevisions(page);
  /** How often this page has had to start over with a scene. */
  let history = 0;
  /** What each conflict asked when it was last shown. */
  const questions = new WeakMap<SceneConflict, string>();
  let view: SceneViewState = DEFAULT_SCENE_VIEW;
  let viewLoaded = false;
  let viewTouched = false;
  let viewTimer: ReturnType<typeof setTimeout> | undefined;

  let closed = false;
  /** Whether the scene may have moved on in a way this screen has not read. */
  let behind = true;
  /** Whether the loop that talks to the node will still look for more to do. */
  let active = false;
  let running: Promise<void> = Promise.resolve();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryMs: number = RETRY_MS.first;
  /** Drafts from a batch the node would not read, sent one at a time to find which it was. */
  let alone = new Set<string>();
  /** The command each unanswered resolution was sent as, so making the same choice again is the same command. */
  const resolutions = new Map<string, { asked: string; commandId: CommandId; expectedRevision: number }>();

  const listeners = new Set<() => void>();
  /** What was last published. What is read from the node in between is held back until there is no guess in it. */
  let state = drawn();

  /* ---------------------------------- what is shown ---------------------------------- */

  const baseOf = (from: ConfirmedScene, draft: SceneDraft): ScenePlace => (draft.sent ? ownBase(draft) : own.baseFor(from, draft));

  /** The confirmed scene with this screen's edits on top. */
  function predicted(from: ConfirmedScene): SceneState {
    let shown: SceneState = from;
    // This page's edits follow everything that was waiting, an earlier page's only what that page did itself.
    const followed = new Map(drafts.map((draft) => [draft.clientId, new Set<number>()]));
    for (const draft of drafts) {
      const { cursor, revision } = baseOf(from, draft);
      const result = applySceneCommand(shown, { ...draft.command, base: cursor }, {
        clientId: draft.clientId,
        at: at(),
        ownRevisions: followed.get(draft.clientId) ?? new Set(),
        base: revision,
      });
      shown = result.state;
      const made = revisionMadeBy(result.outcome);
      if (made !== undefined) for (const by of [draft.clientId, page]) followed.get(by)?.add(made);
    }
    return shown;
  }

  /** Without anything that has left the scene. */
  function shownView(scene: SceneState | undefined): SceneViewState {
    if (scene === undefined) return view;
    const selection = view.selection.filter((itemId) => scene.items.has(itemId));
    const collapsedGroupIds = view.collapsedGroupIds.filter((groupId) => scene.groups.has(groupId));
    const focusItemId = view.focusItemId !== null && scene.items.has(view.focusItemId) ? view.focusItemId : null;
    return { ...view, selection, collapsedGroupIds, focusItemId };
  }

  function drawn(): SceneStoreState {
    const shown = confirmed === undefined ? undefined : predicted(confirmed);
    const next: SceneStoreState = {
      status,
      problem,
      workspace,
      scene:
        shown === undefined || confirmed === undefined || sceneId === undefined
          ? null
          : {
              sceneId,
              revision: shownScenes.numberOf(confirmed.cursor),
              items: itemsInOrder(shown),
              groups: [...shown.groups.values()],
              conflicts: [...shown.conflicts.values()],
              lastLayout: shown.lastLayout,
            },
      unsent: drafts.length,
      refused: [...refused],
      unreadableItemIds: [...unreadable],
      view: shownView(shown),
    };
    if (shown !== undefined) for (const conflict of shown.conflicts.values()) questions.set(conflict, questionOf(conflict, shown));
    return next;
  }

  function publish(): void {
    state = drawn();
    for (const listener of [...listeners]) listener();
  }

  /* ---------------------------------- unsent edits ---------------------------------- */

  function keepDrafts(): void {
    options.drafts?.save({
      drafts: drafts.map((draft) => ({
        // The base is brought past this screen's own edits first: a page that reloads no longer knows which were its own.
        command: confirmed === undefined ? draft.command : { ...draft.command, base: baseOf(confirmed, draft).cursor },
        clientId: draft.clientId,
        madeAt: draft.madeAt,
        sent: draft.sent,
      })),
      refused,
      seen: shownScenes.kept(),
    });
  }

  function refuse(command: SceneCommand, code: string, message: string): void {
    refused.push({ commandId: command.commandId, edit: editOf(command), code, message });
  }

  function dispatch(edit: SceneEdit, { baseRevision }: { baseRevision?: number } = {}): SceneDispatch {
    if (confirmed === undefined || closed) {
      return { ok: false, code: "NOT_READY", message: "the scene has not been read from the node" };
    }
    // What was read from the node is not always on screen yet: while a lost reply is asked for again, it is held back.
    const seen = shownScenes.at(baseRevision ?? state.scene?.revision ?? 0);
    const same = replaceableDraft(drafts, edit);
    // The page that left a draft waiting may still be open and send it, so only this page's own gives way. The new edit
    // has an id of its own even then: another page may have taken the old one over and sent it as it was.
    const replaces = drafts[same]?.clientId === page ? same : -1;
    const commandId = newSceneCommandId();
    const parsed = sceneCommandSchema.safeParse({ ...edit, v: 1, commandId, base: seen.cursor });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, code: "INVALID_EDIT", message: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}` };
    }
    if (replaces === -1 && drafts.length >= QUEUE_MAX) {
      return { ok: false, code: "QUEUE_FULL", message: "too many edits are waiting for the node" };
    }
    // After everything made or found here before it, whatever the clock says.
    lastMadeAt = Math.max(now().getTime(), lastMadeAt + 1);
    const draft: SceneDraft = { command: parsed.data, clientId: page, madeAt: lastMadeAt, seenFrom: seen.revision, sent: false };
    drafts = [...drafts.filter((_, index) => index !== replaces), draft];
    keepDrafts();
    publish();
    // While the node is away the retry timer sends it. Asking again on every edit would only slow the screen down.
    if (status !== "offline" && status !== "refused") void sync();
    return { ok: true, commandId };
  }

  /* ---------------------------------- talking to the node ---------------------------------- */

  function takeSnapshot(answer: Awaited<ReturnType<WorkspaceApi["snapshot"]>>): void {
    const next = sceneStateOf(answer.scene);
    if (confirmed !== undefined && confirmed.cursor !== next.cursor) startOver(confirmed, next, answer.scene.retainedFrom);
    sceneId = answer.scene.sceneId;
    confirmed = next;
    unreadable = new Set(answer.unreadableItemIds);
    shownScenes.numberOf(next.cursor);
    drafts = drafts.map((draft) => (draft.command.base === next.cursor ? { ...draft, seenFrom: next.revision } : draft));
  }

  /**
   * The scene was read afresh because nothing leads to it from the one shown so far: this page was away for longer than
   * changes are kept, or the node went back to a backup. No revision known here can be compared with one of the node's.
   *
   * What is waiting goes on from the new scene where it still finds what the person saw. Elsewhere it keeps its base. The
   * node may yet know that one, and if it does not, the edit is kept beside what is there now.
   */
  function startOver(before: ConfirmedScene, next: ConfirmedScene, retainedFrom: number): void {
    const seenHere = drafts.map((draft) => {
      // Sent so long ago that the node may have done it and forgotten, and somebody may have put things back since.
      const forgotten = draft.sent && revisionOfCursor(draft.command.base) < retainedFrom;
      // Whether an addition like that went through can only be told from the base it was sent with.
      if (forgotten && draft.command.type === "item.add") return false;
      return stillAsSeen(draft.command, { seen: baseOf(before, draft).revision, before, now: next, untouched: forgotten });
    });
    const past = shownScenes.startOver();
    drafts = drafts.map((draft, index) =>
      seenHere[index] === true
        ? { ...draft, command: { ...draft.command, base: next.cursor }, seenFrom: next.revision }
        : { ...draft, seenFrom: past(draft.seenFrom) },
    );
    own = new OwnRevisions(page);
    history += 1;
  }

  function takeDelta({ delta, unreadableItemIds }: Awaited<ReturnType<WorkspaceApi["changes"]>>): boolean {
    const next = confirmed === undefined ? undefined : applySceneDelta(confirmed, delta);
    if (next === undefined) return false;
    if (next === confirmed) return true;
    confirmed = next;
    shownScenes.numberOf(next.cursor);
    for (const itemId of [...delta.removedItemIds, ...delta.items.map((item) => item.itemId)]) unreadable.delete(itemId);
    for (const itemId of unreadableItemIds) unreadable.add(itemId);
    return true;
  }

  async function catchUp(): Promise<void> {
    if (sceneId === undefined) {
      if (options.sceneId === undefined) {
        const answer = await api.open();
        workspace = answer.workspace;
        takeSnapshot(answer);
      } else takeSnapshot(await api.snapshot(options.sceneId));
      return;
    }
    while (confirmed !== undefined) {
      const { cursor } = confirmed;
      try {
        if (takeDelta(await api.changes(sceneId, cursor))) return;
      } catch (cause) {
        // Away for longer than changes are kept, or the node went back to a backup. The scene itself is still there.
        if (refusalIn(cause)?.code !== "CURSOR_EXPIRED") throw cause;
        break;
      }
      // A choice about a conflict was answered meanwhile and brought the scene further. What came since is asked again.
      if (confirmed.cursor === cursor) break;
    }
    takeSnapshot(await api.snapshot(sceneId));
  }

  async function loadView(): Promise<void> {
    if (viewLoaded || sceneId === undefined) return;
    const kept = await api.view(sceneId, clientId);
    viewLoaded = true;
    if (!viewTouched) view = kept.view;
    else saveViewSoon();
  }

  /** The next edits to leave together, in the order they were made. A request carries the edits of one page. */
  function nextBatch(): SceneDraft[] {
    const batch: SceneDraft[] = [];
    let bytes = 0;
    for (const draft of drafts) {
      if (batch.length >= WORKSPACE_LIMITS.commandsPerRequest) break;
      if (batch[0] !== undefined && batch[0].clientId !== draft.clientId) break;
      if (batch.length > 0 && (alone.has(draft.command.commandId) || alone.has(batch[0]?.command.commandId ?? ""))) break;
      bytes += bytesOf(draft.command);
      if (batch.length > 0 && bytes > BATCH_BYTES) break;
      batch.push(draft);
    }
    return batch;
  }

  /** From here on the draft is what was sent, whatever becomes of the reply. */
  function seal(batch: readonly SceneDraft[], against: ConfirmedScene): SceneCommand[] {
    const sealed = new Map(
      batch.map((draft) => [draft, { ...draft, command: { ...draft.command, base: baseOf(against, draft).cursor }, sent: true }]),
    );
    drafts = drafts.map((draft) => sealed.get(draft) ?? draft);
    keepDrafts();
    return [...sealed.values()].map((draft) => draft.command);
  }

  function takeOutcomes(outcomes: readonly SceneCommandOutcome[]): void {
    const answered = new Map(outcomes.map((outcome) => [outcome.commandId, outcome]));
    drafts = drafts.filter((draft) => {
      const outcome = answered.get(draft.command.commandId);
      if (outcome === undefined) return true;
      if (revisionMadeBy(outcome) !== undefined) own.record({ cursor: outcome.cursor, clientId: draft.clientId, seenFrom: draft.seenFrom });
      if (outcome.status === "rejected") refuse(draft.command, outcome.code, outcome.message);
      alone.delete(outcome.commandId);
      return false;
    });
    keepDrafts();
  }

  async function submit(batch: readonly SceneDraft[], scene: SceneId, against: ConfirmedScene): Promise<void> {
    const commands = seal(batch, against);
    let answer: Awaited<ReturnType<WorkspaceApi["apply"]>>;
    try {
      answer = await api.apply(scene, { v: 1, clientId: batch[0]?.clientId ?? page, after: against.cursor, commands });
    } catch (cause) {
      const refusal = refusalIn(cause);
      if (refusal === undefined || (refusal.status !== 400 && refusal.status !== 413)) throw cause;
      // The node would not read the request, so it did none of it. One edit it does not know must not hold up the rest.
      const [only] = commands;
      if (commands.length > 1 || only === undefined) alone = new Set(commands.map((command) => command.commandId));
      else {
        refuse(only, refusal.code, refusal.message);
        drafts = drafts.filter((draft) => draft.command.commandId !== only.commandId);
        keepDrafts();
      }
      return;
    }
    if (closed) return;
    const answered = new Set(answer.outcomes.map((outcome) => outcome.commandId));
    if (!commands.every((command) => answered.has(command.commandId))) throw new WorkspaceAnswerError(answer.outcomes);
    // The scene first: an edit is not let go of until what it became can be shown in its place.
    if (answer.delta === null || !takeDelta({ delta: answer.delta, unreadableItemIds: answer.unreadableItemIds })) await catchUp();
    takeOutcomes(answer.outcomes);
  }

  async function step(): Promise<"more" | "idle"> {
    if (behind || confirmed === undefined || sceneId === undefined) {
      behind = false;
      const from = confirmed?.cursor;
      await catchUp();
      if (confirmed?.cursor !== from) keepDrafts();
      await loadView();
    } else {
      const batch = nextBatch();
      if (batch.length === 0) {
        // Said here and not once the loop has wound down: an edit made in between would join a loop that is over.
        active = false;
        return "idle";
      }
      await submit(batch, sceneId, confirmed);
    }
    if (closed) return "idle";
    status = "live";
    problem = null;
    retryMs = RETRY_MS.first;
    // What becomes of an edit is only a guess when its reply was lost, or when it was made on a scene that the node may
    // not know. It is asked about both next.
    if (!drafts.some((draft) => draft.sent || draft.seenFrom < 0)) publish();
    return "more";
  }

  async function run(): Promise<void> {
    // Edits made together leave together.
    await Promise.resolve();
    try {
      while (!closed && (await step()) === "more");
    } catch (cause) {
      active = false;
      stopped(cause);
    }
  }

  function stopped(cause: unknown): void {
    if (closed) return;
    behind = true;
    const said = refusalIn(cause);
    problem = { code: said?.code ?? "UNREACHABLE", message: cause instanceof Error ? cause.message : "the node did not answer" };
    clearTimeout(retryTimer);
    if (isRefusal(cause)) status = "refused";
    else {
      status = "offline";
      retryTimer = setTimeout(() => void sync(), retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MS.longest);
    }
    publish();
  }

  /** One request at a time: a call made while one is under way joins it, and what it wanted is picked up by the loop. */
  function sync(): Promise<void> {
    if (closed || active) return running;
    clearTimeout(retryTimer);
    active = true;
    running = run();
    return running;
  }

  function refresh(): Promise<void> {
    behind = true;
    return sync();
  }

  /* ---------------------------------- conflicts ---------------------------------- */

  async function resolve(shown: SceneConflict, choice: SceneConflictChoice): Promise<SceneResolutionResult> {
    const question = questions.get(shown) ?? questionOf(shown);
    // A conflict can be on screen before the node knows of it: the edit that made it goes first.
    await sync();
    if (status !== "live" || confirmed === undefined || sceneId === undefined) {
      return { ok: false, code: status === "refused" ? "REFUSED" : "OFFLINE", message: problem?.message ?? "the node did not answer" };
    }
    const { conflictId } = shown;
    const asked = JSON.stringify([question, choice]);
    const held = confirmed.conflicts.get(conflictId);
    let request = resolutions.get(conflictId);
    if (held !== undefined) {
      if (questionOf(held, confirmed) !== question) {
        return { ok: false, code: "CONFLICT_CHANGED", message: "this conflict changed since it was shown; look at it again" };
      }
      request = { asked, commandId: newSceneCommandId(), expectedRevision: held.revision };
    } else if (request?.asked !== asked) {
      return { ok: false, code: "CONFLICT_ALREADY_RESOLVED", message: "this conflict is no longer open" };
    }
    // Otherwise the reply to this very choice was lost. The node is asked again whether it was this one that settled it.
    resolutions.set(conflictId, request);
    const { commandId, expectedRevision } = request;
    const from = confirmed;
    const made = history;
    try {
      const answer = await api.resolve(sceneId, conflictId, {
        v: 1, clientId: page, commandId, after: from.cursor, expectedRevision, choice,
      });
      resolutions.delete(conflictId);
      if (made === history) own.record({ cursor: answer.resolvedCursor, clientId: page, seenFrom: from.revision });
      if (answer.delta !== null && takeDelta({ delta: answer.delta, unreadableItemIds: answer.unreadableItemIds })) {
        keepDrafts();
        publish();
      } else await refresh();
      return { ok: true };
    } catch (cause) {
      const said = refusalIn(cause);
      if (said === undefined || !isRefusal(cause)) {
        stopped(cause);
        return { ok: false, code: "OFFLINE", message: "the node did not answer" };
      }
      resolutions.delete(conflictId);
      await refresh();
      return { ok: false, code: isResolutionCode(said.code) ? said.code : "REFUSED", message: said.message };
    }
  }

  /* ---------------------------------- this screen's view ---------------------------------- */

  function saveView(init?: { keepalive: true }): void {
    clearTimeout(viewTimer);
    viewTimer = undefined;
    if (sceneId === undefined) return;
    // The last write wins and the next one repeats it all, so a lost one is not worth telling anybody about.
    api.saveView(sceneId, clientId, view, init).catch(() => undefined);
  }

  function saveViewSoon(): void {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => saveView(), options.viewSaveDelayMs ?? 400);
  }

  function setView(patch: Partial<Omit<SceneViewState, "v">>): void {
    const next = sceneViewStateSchema.safeParse({ ...view, ...patch });
    // A camera past the edge of the scene stays where it was.
    if (!next.success || closed) return;
    view = next.data;
    viewTouched = true;
    if (viewLoaded) saveViewSoon();
    publish();
  }

  function dismiss(commandId: string): void {
    refused = refused.filter((edit) => edit.commandId !== commandId);
    keepDrafts();
    publish();
  }

  function retry(commandId: string): SceneDispatch {
    const found = refused.find((edit) => edit.commandId === commandId);
    if (found === undefined) return { ok: false, code: "INVALID_EDIT", message: "there is no refused edit by that id" };
    const again = dispatch(found.edit);
    if (again.ok) dismiss(commandId);
    return again;
  }

  function undoLayout(): SceneDispatch {
    const layout = state.scene?.lastLayout ?? null;
    if (layout === null) return { ok: false, code: "INVALID_EDIT", message: "there is no layout to undo" };
    return dispatch({ type: "layout.undo", layoutCommandId: layout.commandId });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    dispatch,
    undoLayout,
    resolve,
    refresh,
    flush: sync,
    retry,
    dismiss,
    setView,
    close() {
      if (closed) return;
      if (viewTimer !== undefined) saveView({ keepalive: true });
      closed = true;
      clearTimeout(retryTimer);
      listeners.clear();
    },
  };
}

type HeldDraft = SceneConflict["drafts"][number];

/**
 * What a person decides on when they settle a conflict. Not its revision, which a prediction cannot know and a node that
 * went back to a backup gives out again. A removal takes away what is on the item, so that is part of the question.
 */
function questionOf({ field, subject, current, drafts }: SceneConflict, scene?: SceneState): string {
  const item = field === "removed" ? scene?.items.get(subject.id) : undefined;
  return JSON.stringify([
    field, subject.kind, subject.id, subject.removed, current,
    item === undefined ? null : [item.title, item.note, item.pinned],
    (drafts as readonly HeldDraft[]).map((draft) => [draft.commandId, draft.value]),
  ]);
}

const RESOLUTION_CODES: Record<SceneResolutionCode, true> = {
  IDEMPOTENCY_KEY_REUSED: true,
  CONFLICT_UNKNOWN: true,
  CONFLICT_ALREADY_RESOLVED: true,
  CONFLICT_CHANGED: true,
  CHOICE_NOT_POSSIBLE: true,
  SCENE_FULL: true,
};
const isResolutionCode = (code: string): code is SceneResolutionCode => Object.hasOwn(RESOLUTION_CODES, code);
