/**
 * The drafts this page keeps on the node: what was typed into a note or a form and not yet saved or sent.
 *
 * One store per node client, so the same widget drawn twice, in the conversation and on the canvas, shares its words.
 * A change is written after a pause, one write at a time per widget, and at once when the page goes away. The node
 * counts the changes to a draft, so words written from another window are never written over: the person is asked which
 * to keep.
 */

import type { WidgetDraftRead, WidgetDraftWriteRequest } from "@clarkcant/contracts";

import { GatewayError } from "./api.ts";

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
  save: "idle" | "saving" | "kept" | "failed";
  /** Another window's draft, waiting for the person to choose between it and theirs. */
  conflict: WidgetDraftRead | undefined;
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
  keepMine(conversationId: string, instanceId: string): void;
  takeTheirs(conversationId: string, instanceId: string): void;
  flushAll(options?: { keepalive?: true }): void;
  retryFailed(): void;
}

/** The pause after the last change before it is written. */
const WRITE_DELAY_MS = 400;
/** How long after a failed write it is tried again, when nothing else asks sooner. */
const RETRY_DELAY_MS = 5_000;

const LOADING: HeldDraft = { status: "loading", draft: undefined, baseRevision: undefined, generation: 0, save: "idle", conflict: undefined };

interface Entry {
  conversationId: string;
  instanceId: string;
  held: HeldDraft;
  version: number;
  dirty: boolean;
  writing: boolean;
  cancel: (() => void) | undefined;
}

export function createDraftStore(
  node: DraftNode,
  options: { schedule?: (run: () => void, ms: number) => () => void } = {},
): DraftStore {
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

  const wait = (entry: Entry, ms: number): void => {
    entry.cancel?.();
    entry.cancel = schedule(() => {
      entry.cancel = undefined;
      write(entry, {});
    }, ms);
  };

  const write = (entry: Entry, how: { keepalive?: true }): void => {
    // A page going away cannot wait for the write before it: it is sent at the version that one will leave behind.
    if (!entry.dirty || entry.held.conflict !== undefined || (entry.writing && how.keepalive !== true)) return;
    entry.cancel?.();
    entry.cancel = undefined;
    const expectedVersion = entry.writing ? entry.version + 1 : entry.version;
    const sending = entry.held.draft;
    const { baseRevision } = entry.held;
    entry.dirty = false;
    entry.writing = true;
    hold(entry, { save: "saving" });
    void node
      .write(
        entry.conversationId,
        entry.instanceId,
        { expectedVersion, draft: sending ?? null, ...(sending === undefined || baseRevision === undefined ? {} : { baseRevision }) },
        how,
      )
      .then(({ version }) => {
        entry.writing = false;
        entry.version = version;
        hold(entry, { save: sending === undefined ? "idle" : "kept" });
        if (entry.dirty && entry.cancel === undefined) write(entry, {});
      })
      .catch((cause: unknown) => {
        entry.writing = false;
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
        hold(entry, { save: "failed" });
        wait(entry, RETRY_DELAY_MS);
      });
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
      const entry: Entry = { conversationId, instanceId, held: LOADING, version: 0, dirty: false, writing: false, cancel: undefined };
      entries.set(key, entry);
      void node.read(conversationId, instanceId).then(
        (read) => {
          entry.version = read.version;
          hold(entry, { status: "ready", draft: read.draft, baseRevision: read.baseRevision });
        },
        // A node that cannot be read now still gets the widget drawn; a kept draft is asked about at the first write.
        () => hold(entry, { status: "ready" }),
      );
    },
    change(conversationId, instanceId, draft, baseRevision) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry === undefined) return;
      entry.dirty = true;
      hold(entry, { draft, baseRevision: draft === undefined ? undefined : baseRevision });
      wait(entry, WRITE_DELAY_MS);
    },
    settle(conversationId, instanceId, sent, baseRevision) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry === undefined) return;
      entry.dirty = true;
      if (entry.held.draft === sent) hold(entry, { draft: undefined, baseRevision: undefined, conflict: undefined });
      else if (baseRevision !== undefined) hold(entry, { baseRevision });
      write(entry, {});
    },
    keepMine(conversationId, instanceId) {
      const entry = entries.get(keyOf(conversationId, instanceId));
      if (entry?.held.conflict === undefined) return;
      entry.dirty = true;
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
    },
    flushAll(how = {}) {
      for (const entry of entries.values()) write(entry, how);
    },
    retryFailed() {
      for (const entry of entries.values()) if (entry.held.save === "failed") write(entry, {});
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
  const store = createDraftStore({
    read: (conversationId, instanceId) => client.readWidgetDraft(conversationId, instanceId),
    write: (conversationId, instanceId, request, how) => client.writeWidgetDraft(conversationId, instanceId, request, how),
  });
  stores.set(client, store);
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => store.flushAll({ keepalive: true }));
  client.onReconnect(() => store.retryFailed());
  return store;
}
