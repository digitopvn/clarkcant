/**
 * The drafts this page keeps on the node: what was typed into a note or a form and not yet saved or sent.
 *
 * One store per node client, so the same widget drawn twice, in the conversation and on the canvas, shares its words.
 * A change is written after a pause, one write at a time per widget, and at once when the page goes away. The node
 * counts the changes to a draft, so words written from another window are never written over: the person is asked which
 * to keep. A write the node will refuse every time is not tried again on a timer, and the widget says so. What the node
 * may not have had as the page left is set down in the browser and taken up again (`left-drafts.ts`).
 */

import { type WidgetDraftRead, type WidgetDraftWriteRequest, randomUuid } from "@clarkcant/contracts";

import { GatewayError } from "./api.ts";
import { type LeftDraft, type LeftDraftStorage, deviceStorage, dropLeftDraft, keepLeftDraft, leftDraftsEra, readLeftDraft } from "./left-drafts.ts";

export interface DraftNode {
  read(conversationId: string, instanceId: string): Promise<WidgetDraftRead>;
  write(conversationId: string, instanceId: string, request: WidgetDraftWriteRequest, options: { keepalive?: true }): Promise<{ version: number }>;
}

export interface HeldDraft {
  /** `loading` until the node's draft has been read; the widget waits for it, so typing is never replaced by it. */
  status: "loading" | "ready";
  draft: Record<string, unknown> | undefined;
  /** The revision of what was saved that this draft was typed over. */
  baseRevision: number | undefined;
  /** Moves when the draft was replaced by one from elsewhere, so the widget is drawn afresh from it. */
  generation: number;
  /**
   * `failed` is tried again; `refused` (the node does not take these words) and `gone` (the widget is no longer in a
   * conversation) would be answered the same way again, so they are not.
   */
  save: "idle" | "saving" | "kept" | "failed" | "refused" | "gone";
  /** Another window's draft, waiting for the person to choose between it and theirs. */
  conflict: WidgetDraftRead | undefined;
  /** A form's values were sent from another window: `done` once nothing is left to send, `waiting` while on an approval. */
  sentElsewhere?: "done" | "waiting" | undefined;
}

export interface DraftStore {
  subscribe(listener: () => void): () => void;
  snapshot(conversationId: string, instanceId: string): HeldDraft;
  load(conversationId: string, instanceId: string): void;
  change(conversationId: string, instanceId: string, draft: Record<string, unknown> | undefined, baseRevision?: number): void;
  /**
   * What was saved or sent: its draft is dropped, unless the person typed more since. `baseRevision` is what those
   * newer words are now typed over.
   */
  settle(conversationId: string, instanceId: string, sent: Record<string, unknown> | undefined, baseRevision?: number): void;
  /** What was sent to wait on an approval: the node drops it once that has run, unless the person changes it first. */
  awaitApproval(conversationId: string, instanceId: string, sent: Record<string, unknown> | undefined, approvalId: string): void;
  /** Drops a sent draft whose approval has run, and draws the widget again so the sent words are not offered twice. */
  approvalsRan(conversationId: string, instanceId: string, ran: ReadonlySet<string>): void;
  /**
   * Reads the node's draft again, when the page is returned to or a save was refused: another window may have changed or
   * ended it. `saved` is what is saved now: a draft the node dropped that says the same is dropped here too, and one that
   * says something else is written back, so its words are not lost.
   */
  recheck(conversationId: string, instanceId: string, saved?: Record<string, unknown>): void;
  /**
   * Reads a form's draft again, when the page is returned to and before the form is sent: another window may have sent
   * the same values. True when what was drawn no longer stands, so it is not to be sent as it was.
   */
  recheckForm(conversationId: string, instanceId: string): Promise<boolean>;
  keepMine(conversationId: string, instanceId: string): void;
  takeTheirs(conversationId: string, instanceId: string): void;
  flushAll(options?: { keepalive?: true }): void;
  retryFailed(): void;
}

/** The pause after the last change before it is written. */
const WRITE_DELAY_MS = 400;
/** How long after a failed write it is tried again, when nothing else asks sooner. */
const RETRY_DELAY_MS = 5_000;
/** The 4xx answers that can differ next time: signing in again, a timeout, a race or a limit. */
const PASSING_STATUS: ReadonlySet<number> = new Set([401, 408, 409, 425, 429]);

/** Why a write would be refused the same way every time, or undefined when trying again can help. */
function refusedForGood(cause: unknown): "gone" | "refused" | undefined {
  if (!(cause instanceof GatewayError) || cause.status < 400 || cause.status >= 500 || PASSING_STATUS.has(cause.status)) return undefined;
  return cause.status === 404 ? "gone" : "refused";
}

/**
 * A browser refuses to send a `keepalive` body that would put more than 64 KiB in flight, so a draft near that size
 * cannot be left for the write a page makes as it goes. The margin is for the page's other leaving requests.
 */
const LEAVING_BODY_MAX = 60 * 1024;
const fitsLeaving = (request: unknown): boolean => new TextEncoder().encode(JSON.stringify(request)).byteLength <= LEAVING_BODY_MAX;

const sameDraft = (one: Record<string, unknown>, other: Record<string, unknown>): boolean => JSON.stringify(one) === JSON.stringify(other);
const sameKept = (one: Record<string, unknown> | undefined, other: Record<string, unknown> | undefined): boolean =>
  one === undefined || other === undefined ? one === other : sameDraft(one, other);

/** Whether the node holds these very words, sent from elsewhere to wait on an approval. */
const sentToWait = (held: Record<string, unknown> | undefined, words: Record<string, unknown> | undefined): boolean => {
  if (held?.awaitingApproval === undefined || words === undefined) return false;
  const { awaitingApproval: _mark, ...values } = held;
  return sameDraft(values, words);
};

const LOADING: HeldDraft = { status: "loading", draft: undefined, baseRevision: undefined, generation: 0, save: "idle", conflict: undefined };

interface Entry {
  conversationId: string;
  instanceId: string;
  held: HeldDraft;
  version: number;
  dirty: boolean;
  writing: boolean;
  /** Writes not yet answered: a page that was leaving may have sent a second one. */
  unanswered: number;
  /** What the first of them carried. */
  sent: LeftDraft["sent"];
  /** The page whose copy of this draft was taken up here, until the node has it. */
  taken: string | undefined;
  /** A copy taken up before the node could be read: nothing is written until it has been compared. */
  unread: LeftDraft | undefined;
  reading: Promise<boolean> | undefined;
  /** When these words were typed, as far as being let in goes (`leftDraftsEra`). */
  era: number;
  cancel: (() => void) | undefined;
  /** A re-read that could not be made or used yet, made again once nothing is being written. */
  due: (() => void) | undefined;
}

export function createDraftStore(
  node: DraftNode,
  options: { schedule?: (run: () => void, ms: number) => () => void; left?: LeftDraftStorage | undefined } = {},
): DraftStore {
  const { left } = options;
  const page = randomUuid();
  const schedule =
    options.schedule ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const keyOf = (conversationId: string, instanceId: string): string => `${conversationId}\n${instanceId}`;

  const hold = (entry: Entry, patch: Partial<HeldDraft>): void => {
    entry.held = { ...entry.held, ...patch };
    for (const listener of [...listeners]) listener();
  };

  /** The copy taken up here is replaced by what this page holds, or by the node's own. */
  const forgetTaken = (entry: Entry): void => {
    if (left === undefined || entry.taken === undefined) return;
    dropLeftDraft(left, entry.conversationId, entry.instanceId, entry.taken);
    entry.taken = undefined;
  };

  /** Nothing here is waiting on the node any more, so what was set down for it is not needed. */
  const settled = (entry: Entry): void => {
    if (left === undefined || entry.dirty || entry.unanswered > 0) return;
    dropLeftDraft(left, entry.conversationId, entry.instanceId, page);
    forgetTaken(entry);
  };

  const wait = (entry: Entry, ms: number): void => {
    entry.cancel?.();
    entry.cancel = schedule(() => {
      entry.cancel = undefined;
      write(entry, {});
    }, ms);
  };

  const runDue = (entry: Entry): void => {
    const { due } = entry;
    if (due === undefined || entry.dirty || entry.writing || entry.held.conflict !== undefined) return;
    entry.due = undefined;
    due();
  };

  const write = (entry: Entry, how: { keepalive?: true }): void => {
    if (entry.unread !== undefined) {
      if (how.keepalive !== true) void readAgain(entry);
      return;
    }
    // A page going away cannot wait for the write before it: it is sent at the version that one will leave behind.
    if (!entry.dirty || entry.held.conflict !== undefined || (entry.writing && how.keepalive !== true)) return;
    entry.cancel?.();
    entry.cancel = undefined;
    const expectedVersion = entry.writing ? entry.version + 1 : entry.version;
    const sending = entry.held.draft;
    const { baseRevision } = entry.held;
    entry.dirty = false;
    if (!entry.writing) entry.sent = sending === undefined ? {} : { draft: sending };
    entry.writing = true;
    entry.unanswered += 1;
    hold(entry, { save: "saving" });
    const request = { expectedVersion, draft: sending ?? null, ...(sending === undefined || baseRevision === undefined ? {} : { baseRevision }) };
    // Sent as an ordinary request when too large to outlive the page: it may still arrive, and `keepalive` cannot.
    void node
      .write(entry.conversationId, entry.instanceId, request, how.keepalive === true && !fitsLeaving(request) ? {} : how)
      .then(({ version }) => {
        entry.writing = false;
        entry.unanswered -= 1;
        entry.version = version;
        hold(entry, { save: sending === undefined ? "idle" : "kept" });
        settled(entry);
        if (entry.dirty && entry.cancel === undefined) write(entry, {});
        else runDue(entry);
      })
      .catch((cause: unknown) => {
        entry.writing = false;
        entry.unanswered -= 1;
        entry.dirty = true;
        if (cause instanceof GatewayError && cause.code === "DRAFT_CHANGED") {
          // SAFETY: the node's refusal carries the draft it holds in the shape a read answers with.
          const theirs = cause.details as unknown as WidgetDraftRead;
          entry.version = theirs.version;
          // Nothing is kept there, so writing over it loses nobody's words.
          if (theirs.draft === undefined) {
            hold(entry, { save: "idle" });
            write(entry, {});
          } else hold(entry, { conflict: theirs, save: "idle" });
          return;
        }
        const forGood = refusedForGood(cause);
        // Still unwritten, so the next change tries again with what is on screen then.
        hold(entry, { save: forGood ?? "failed" });
        if (forGood === undefined) wait(entry, RETRY_DELAY_MS);
      });
  };

  /**
   * Reads a draft again, and hands it on when it changed and nothing here is still to be written. `again` is kept when
   * it cannot be done now: what a write in flight carried may have been dropped by a save elsewhere since.
   */
  const reread = (
    conversationId: string,
    instanceId: string,
    apply: (entry: Entry, read: WidgetDraftRead) => boolean,
    again?: () => void,
  ): Promise<boolean> => {
    const entry = entries.get(keyOf(conversationId, instanceId));
    const busy = (held: Entry): boolean => held.dirty || held.writing || held.held.conflict !== undefined;
    if (entry === undefined || entry.held.status !== "ready") return Promise.resolve(false);
    if (busy(entry)) {
      entry.due = again;
      return Promise.resolve(false);
    }
    return node.read(conversationId, instanceId).then(
      (read) => {
        if (busy(entry)) {
          entry.due = again;
          // The write may already have been answered, with nothing left to make it again.
          runDue(entry);
          return false;
        }
        if (read.version === entry.version) return false;
        entry.version = read.version;
        return apply(entry, read);
      },
      (cause: unknown) => {
        if (again !== undefined && refusedForGood(cause) === undefined) {
          entry.due = again;
          schedule(() => runDue(entry), RETRY_DELAY_MS);
        }
        return false;
      },
    );
  };

  /**
   * Takes up what a page set down as it left, against what the node holds now. False when the node's draft is to be
   * drawn instead: it has those words already, or they were saved, sent or discarded since. `typed` is true when the
   * person typed here over that copy, which makes their words newer than it.
   */
  const takeUp = (entry: Entry, kept: LeftDraft, read: WidgetDraftRead, typed: boolean): boolean => {
    const mine = typed ? entry.held.draft : kept.draft;
    if (sameKept(read.draft, mine) || (!typed && sentToWait(read.draft, mine))) return false;
    // Only that page's own write can have happened since, so these are the newest words there are.
    const ownOnly =
      kept.asked !== true &&
      (read.version === kept.version || (kept.sent !== undefined && read.version === kept.version + 1 && sameKept(read.draft, kept.sent.draft)));
    if (!ownOnly && !typed) {
      // A discard or a send that another window has typed over since is left alone.
      if (mine === undefined) return false;
      // The node drops a form's draft only once its values were sent, so those are not offered again. A note's is
      // dropped when saved or discarded too, and words typed after that may be only here: the person is asked.
      if (read.draft === undefined && "values" in mine) return false;
    }
    entry.version = read.version;
    entry.dirty = true;
    const conflict = ownOnly ? undefined : read;
    hold(entry, { status: "ready", draft: mine, baseRevision: typed ? entry.held.baseRevision : kept.baseRevision, conflict, save: "idle" });
    write(entry, {});
    return true;
  };

  /** Draws the node's draft, when there is nothing of this page's own to set against it. */
  const takeNode = (entry: Entry, read: WidgetDraftRead, generation = entry.held.generation): void => {
    entry.version = read.version;
    entry.dirty = false;
    hold(entry, { status: "ready", draft: read.draft, baseRevision: read.baseRevision, save: "idle", generation });
    settled(entry);
  };

  /** Reads what could not be read when a copy was taken up. True when what was drawn is not to be sent as it was. */
  const readAgain = (entry: Entry): Promise<boolean> => {
    entry.cancel?.();
    entry.cancel = undefined;
    entry.reading ??= node
      .read(entry.conversationId, entry.instanceId)
      .then(
        (read) => {
          const kept = entry.unread;
          if (kept === undefined) return false;
          entry.unread = undefined;
          const shown = entry.held.draft;
          if (takeUp(entry, kept, read, shown !== kept.draft)) return entry.held.conflict !== undefined;
          const changed = !sameKept(read.draft, shown);
          // The same words stay the same object: a send pressed just before this knows its draft by it.
          takeNode(entry, changed || shown === undefined ? read : { ...read, draft: shown }, entry.held.generation + (changed ? 1 : 0));
          // Values the person was looking at are not taken from a form without saying where they went.
          if (changed && shown !== undefined && "values" in shown) {
            if (read.draft === undefined) hold(entry, { sentElsewhere: "done" });
            else if (sentToWait(read.draft, shown)) hold(entry, { sentElsewhere: "waiting" });
          }
          return changed;
        },
        (cause: unknown) => {
          const forGood = refusedForGood(cause);
          hold(entry, { save: forGood ?? "failed" });
          if (forGood === undefined) wait(entry, RETRY_DELAY_MS);
          // Not compared, so what is drawn is not to be sent.
          return true;
        },
      )
      .finally(() => {
        entry.reading = undefined;
      });
    return entry.reading;
  };

  /** Another window's draft differs from what is here: the person chooses. One that only this page lacks is taken. */
  const takeOrAsk = (entry: Entry, read: WidgetDraftRead & { draft: Record<string, unknown> }): boolean => {
    const mine = entry.held.draft;
    if (mine !== undefined && !sameDraft(mine, read.draft)) {
      hold(entry, { conflict: read, save: "idle" });
      return true;
    }
    const generation = entry.held.generation + (mine === undefined ? 1 : 0);
    hold(entry, { draft: read.draft, baseRevision: read.baseRevision, save: "kept", generation });
    return mine === undefined;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot(conversationId, instanceId) {
      return entries.get(keyOf(conversationId, instanceId))?.held ?? LOADING;
    },
    load(conversationId, instanceId) {
      const key = keyOf(conversationId, instanceId);
      if (entries.has(key)) return;
      const entry: Entry = {
        conversationId,
        instanceId,
        held: LOADING,
        version: 0,
        dirty: false,
        writing: false,
        unanswered: 0,
        sent: undefined,
        taken: undefined,
        unread: undefined,
        reading: undefined,
        era: leftDraftsEra(),
        cancel: undefined,
        due: undefined,
      };
      entries.set(key, entry);
      const kept = left === undefined ? undefined : readLeftDraft(left, conversationId, instanceId);
      entry.taken = kept?.page;
      void node.read(conversationId, instanceId).then(
        (read) => {
          if (kept === undefined || !takeUp(entry, kept.left, read, false)) takeNode(entry, read);
        },
        // A node that cannot be read now still gets the widget drawn; a kept draft is asked about at the first write.
        () => {
          if (kept === undefined) return hold(entry, { status: "ready" });
          // The words are shown, and written only once the node can be read to see what happened to them meanwhile.
          entry.unread = kept.left;
          entry.dirty = true;
          hold(entry, { status: "ready", draft: kept.left.draft, baseRevision: kept.left.baseRevision, save: "failed" });
          wait(entry, RETRY_DELAY_MS);
        },
      );
    },
    change(conversationId, instanceId, draft, baseRevision) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry === undefined) return;
      entry.dirty = true;
      entry.era = leftDraftsEra();
      hold(entry, { draft, baseRevision: draft === undefined ? undefined : baseRevision, sentElsewhere: undefined });
      if (draft === undefined || entry.held.save === "failed" || fitsLeaving({ draft })) {
        wait(entry, WRITE_DELAY_MS);
        return;
      }
      // Too large for the leaving write, so it is not left waiting for a pause: it goes now, or as soon as the write in
      // flight is answered.
      entry.cancel?.();
      entry.cancel = undefined;
      write(entry, {});
    },
    settle(conversationId, instanceId, sent, baseRevision) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry === undefined) return;
      entry.dirty = true;
      entry.era = leftDraftsEra();
      if (entry.held.draft === sent) hold(entry, { draft: undefined, baseRevision: undefined, conflict: undefined });
      else if (baseRevision !== undefined) hold(entry, { baseRevision });
      write(entry, {});
    },
    awaitApproval(conversationId, instanceId, sent, approvalId) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      // Changed since it was sent: these are new words, waiting on nothing.
      if (entry === undefined || sent === undefined || approvalId === "" || entry.held.draft !== sent) return;
      entry.dirty = true;
      hold(entry, { draft: { ...sent, awaitingApproval: approvalId } });
      write(entry, {});
    },
    approvalsRan(conversationId, instanceId, ran) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      const waiting = entry?.held.draft?.awaitingApproval;
      if (entry === undefined || typeof waiting !== "string" || !ran.has(waiting)) return;
      entry.dirty = true;
      hold(entry, { draft: undefined, baseRevision: undefined, conflict: undefined, generation: entry.held.generation + 1 });
      write(entry, {});
    },
    recheck(conversationId, instanceId, saved) {
      const apply = (entry: Entry, read: WidgetDraftRead): boolean => {
        if (read.draft !== undefined) return takeOrAsk(entry, { ...read, draft: read.draft });
        const mine = entry.held.draft;
        if (mine === undefined) return false;
        if (saved !== undefined && sameDraft(mine, saved)) {
          hold(entry, { draft: undefined, baseRevision: undefined, save: "idle" });
          return true;
        }
        entry.dirty = true;
        write(entry, {});
        return false;
      };
      const again = (): void => void reread(conversationId, instanceId, apply, again);
      again();
    },
    recheckForm(conversationId, instanceId) {
      // Words taken up and never compared with the node's are compared before they can be sent.
      const held = entries.get(keyOf(conversationId, instanceId));
      if (held?.unread !== undefined) return readAgain(held);
      const redrawn = (): number | undefined => entries.get(keyOf(conversationId, instanceId))?.held.generation;
      const drawn = redrawn();
      // Another read, begun as the page was returned to, may be the one that found out, and have redrawn the form.
      return reread(conversationId, instanceId, (entry, read) => {
        const mine = entry.held.draft;
        // The node drops a form's draft only once its values were sent.
        if (read.draft === undefined) {
          if (mine === undefined) return false;
          const generation = entry.held.generation + 1;
          hold(entry, { draft: undefined, baseRevision: undefined, save: "idle", sentElsewhere: "done", generation });
          return true;
        }
        const { awaitingApproval, ...theirs } = read.draft;
        if (typeof awaitingApproval === "string" && mine !== undefined && sameDraft(mine, theirs)) {
          hold(entry, { draft: read.draft, save: "kept", sentElsewhere: "waiting" });
          return true;
        }
        return takeOrAsk(entry, { ...read, draft: read.draft });
      }).then((changed) => changed || redrawn() !== drawn);
    },
    keepMine(conversationId, instanceId) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry?.held.conflict === undefined) return;
      entry.dirty = true;
      entry.era = leftDraftsEra();
      hold(entry, { conflict: undefined });
      write(entry, {});
    },
    takeTheirs(conversationId, instanceId) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      const theirs = entry?.held.conflict;
      if (entry === undefined || theirs === undefined) return;
      entry.cancel?.();
      entry.cancel = undefined;
      entry.dirty = false;
      entry.version = theirs.version;
      hold(entry, {
        draft: theirs.draft,
        baseRevision: theirs.baseRevision,
        conflict: undefined,
        generation: entry.held.generation + 1,
        save: "kept",
      });
      settled(entry);
      runDue(entry);
    },
    flushAll(how = {}) {
      for (const entry of entries.values()) {
        // Set down before the write is made: nothing tells a page that has gone whether it arrived.
        if (how.keepalive === true && left !== undefined && (entry.dirty || entry.unanswered > 0) && entry.era === leftDraftsEra()) {
          const { unread } = entry;
          const kept = keepLeftDraft(left, entry.conversationId, entry.instanceId, page, {
            draft: entry.held.draft,
            baseRevision: entry.held.baseRevision,
            version: unread?.version ?? entry.version,
            sent: unread === undefined ? (entry.writing ? entry.sent : undefined) : unread.sent,
            asked: entry.held.conflict !== undefined || unread?.asked === true ? true : undefined,
          });
          if (kept) forgetTaken(entry);
        }
        write(entry, how);
      }
    },
    retryFailed() {
      for (const entry of entries.values()) {
        if (entry.held.save === "failed") write(entry, {});
        else runDue(entry);
      }
    },
  };
}

/** What the store needs of a node client. */
export interface DraftClient {
  readWidgetDraft(conversationId: string, instanceId: string): Promise<WidgetDraftRead>;
  writeWidgetDraft(conversationId: string, instanceId: string, request: WidgetDraftWriteRequest, options: { keepalive?: true }): Promise<{ version: number }>;
  onReconnect(listener: () => void): () => void;
}

const stores = new WeakMap<DraftClient, DraftStore>();

/** The page's one store for a client: what is waiting is written when the page goes away, and again when the node is back. */
export function draftStoreFor(client: DraftClient): DraftStore {
  const existing = stores.get(client);
  if (existing !== undefined) return existing;
  const left = deviceStorage();
  const store = createDraftStore(
    {
      read: (conversationId, instanceId) => client.readWidgetDraft(conversationId, instanceId),
      write: (conversationId, instanceId, request, how) => client.writeWidgetDraft(conversationId, instanceId, request, how),
    },
    { left },
  );
  stores.set(client, store);
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => store.flushAll({ keepalive: true }));
  client.onReconnect(() => store.retryFailed());
  return store;
}
