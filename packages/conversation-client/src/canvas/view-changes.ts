/**
 * Which change the person made last, read from this screen alone.
 *
 * What was done on the canvas and what was changed inside a view are numbered from one counter kept with the tab. So the
 * order never rests on comparing the node's clock with the browser's, and a view scrolled or panned out of sight counts
 * like any other. A change made by hand is numbered when it is made. One this screen did not make itself (Clark's,
 * another window's) is numbered when the node's history first shows it; the node's stamps are only compared with each
 * other, to tell a new step from one that was already there.
 */

import { type HistoryStep, readCompositionDocument } from "@clarkcant/contracts";

import type { TextStorage } from "../workspace/index.ts";

export interface ViewChange {
  /** Where it stands in what was done here. Zero is older than all of that: it was there when the view was first read. */
  order: number;
  conversationId: string;
  instanceId: string;
  /** The node's step (`stepName`). Unset while it is not known which step the node made of it. */
  step?: string;
  /** The node's stamp, for one that was read from its history. */
  at?: string;
  /** How many sends of it are not answered yet. */
  open?: number;
  /** No answer came, so the node may not have it. */
  unsure?: true;
  /** The node has said yes to it at least once. */
  held?: true;
}

/** A view as the node answered it, in a conversation's page or on its own. */
export interface ViewRead {
  instanceId: string;
  revision: number;
  compositionId?: string | undefined;
  state?: Record<string, unknown> | undefined;
}

export type ViewAnswer = "accepted" | "refused" | "outdated" | "unknown" | "unreachable";

interface Kept {
  v: 1;
  /** The last number given out, to a canvas step or to a change in a view. */
  last: number;
  changes: ViewChange[];
  /** What of each view has been read: its revision, and the stamp of its newest step. */
  seen: Record<string, { revision: number; at: string }>;
  /** The newest stamp of the node's that was read here. */
  newest: string;
}

const KEY = "cc_view_changes";
const CHANGES_MAX = 100;
const SEEN_MAX = 200;

/** A step is known by the gesture that made it, which a burst keeps, and otherwise by the node's stamp. */
export const stepName = (step: HistoryStep): string => step.gesture ?? step.at;

const later = (a: string, b: string): string => (b > a ? b : a);
/** Oldest first. Those numbered zero were not made here, so the node's stamps say which of them came after which. */
const oldestFirst = (a: ViewChange, b: ViewChange): number => a.order - b.order || (a.at ?? "").localeCompare(b.at ?? "");
const empty = (): Kept => ({ v: 1, last: 0, changes: [], seen: {}, newest: "" });

export function createViewChanges(storage: () => TextStorage | undefined) {
  /** Stands in where the tab's storage cannot be used: then the order lasts as long as the page. */
  let memory = empty();
  const sends = new Set<Promise<void>>();
  const watching = new Map<string, Set<() => void>>();

  function read(): Kept {
    try {
      const at = storage();
      if (at === undefined) return memory;
      const kept = JSON.parse(at.getItem(KEY) ?? "null") as Kept | null;
      return kept?.v === 1 && Array.isArray(kept.changes) ? kept : empty();
    } catch {
      return memory;
    }
  }
  function write(kept: Kept): void {
    // The oldest go by when they were made, not by when they were read.
    if (kept.changes.length > CHANGES_MAX) kept.changes = [...kept.changes].sort(oldestFirst).slice(-CHANGES_MAX);
    const seen = Object.entries(kept.seen);
    if (seen.length > SEEN_MAX) kept.seen = Object.fromEntries(seen.slice(-SEEN_MAX));
    memory = kept;
    try {
      storage()?.setItem(KEY, JSON.stringify(kept));
    } catch {
      // Full or blocked: the order still holds while the page is open.
    }
  }
  function update<T>(change: (kept: Kept) => T): T {
    const kept = read();
    const result = change(kept);
    write(kept);
    return result;
  }
  const next = (kept: Kept): number => (kept.last += 1);
  const same = (a: ViewChange, b: ViewChange): boolean => a.instanceId === b.instanceId && a.step === b.step && a.order === b.order;

  /* A page that was left while a change was on its way hears no answer for it. */
  update((kept) => {
    kept.changes = kept.changes.flatMap((change) => {
      if (change.open === undefined) return [change];
      const { open: _open, ...rest } = change;
      return rest.step === undefined ? [] : [{ ...rest, ...(rest.held === true ? {} : { unsure: true as const }) }];
    });
  });

  function observe(conversationId: string, instances: readonly ViewRead[], stampedAt = ""): void {
    update((kept) => {
      const horizon = kept.newest;
      const found: ViewChange[] = [];
      for (const instance of instances) {
        const { instanceId, revision } = instance;
        const data = instance.state?.data;
        const document = data === undefined ? undefined : readCompositionDocument(data);
        // Not a view with tables, or one this version cannot read.
        if (document === undefined && (data !== undefined || instance.compositionId === undefined)) continue;
        const seen = kept.seen[instanceId];
        // A read that was overtaken by a newer one says nothing about what is there now.
        if (seen !== undefined && revision < seen.revision) continue;
        const past = document?.past ?? [];
        /* Only a view that moved since it was last read can have lost a step, or made one of an apply. A read that was
         * already on its way when a change was sent shows neither. */
        const moved = seen === undefined || revision > seen.revision;
        // Taken back since: by a press in the view, by Clark or in another window.
        if (moved) kept.changes = kept.changes.filter((change) => change.instanceId !== instanceId || change.open !== undefined || change.unsure === true || change.step === undefined || past.some((step) => stepName(step) === change.step));
        const mine = kept.changes.filter((change) => change.instanceId === instanceId);
        for (const change of mine) {
          if (change.unsure === true && past.some((step) => stepName(step) === change.step)) delete change.unsure;
        }
        const unclaimed = past.filter((step) => !mine.some((change) => change.step === stepName(step)));
        // A change applied or done again by hand: the node names the step, which is the one on top now.
        for (const waiting of mine.filter((change) => moved && change.step === undefined && change.open === undefined)) {
          const top = past.at(-1);
          const at = top === undefined ? -1 : unclaimed.indexOf(top);
          if (top === undefined || at === -1) kept.changes = kept.changes.filter((change) => change !== waiting);
          else {
            waiting.step = stepName(top);
            unclaimed.splice(at, 1);
          }
        }
        for (const step of unclaimed) {
          const known = seen?.at ?? (horizon === "" ? undefined : horizon);
          const isNew = known !== undefined && step.at > known;
          // What was there already when the view was first read is older than anything done here.
          if (!isNew && seen !== undefined) continue;
          found.push({ order: isNew ? 1 : 0, conversationId, instanceId, step: stepName(step), at: step.at });
        }
        const newest = past.reduce((at, step) => later(at, step.at), seen?.at ?? "");
        delete kept.seen[instanceId];
        kept.seen[instanceId] = { revision, at: newest };
        kept.newest = later(kept.newest, newest);
      }
      found.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
      for (const change of found) kept.changes.push(change.order === 0 ? change : { ...change, order: next(kept) });
      kept.newest = later(kept.newest, stampedAt);
    });
  }

  /** A change the person is making by hand, numbered now. Returns what takes the node's answer. */
  function began(conversationId: string, instanceId: string, operation: string, input: Readonly<Record<string, unknown>>): (answer: ViewAnswer) => void {
    // A proposal moves nothing, a dropped one neither, and an Undo leaves what the node's history then says.
    if (operation !== "data.edit" && operation !== "data.apply" && operation !== "data.redo") return () => undefined;
    const step = operation === "data.edit" && typeof input.gesture === "string" ? input.gesture : undefined;
    const order = update((kept) => {
      const before = step === undefined ? undefined : kept.changes.find((change) => change.instanceId === instanceId && change.step === step);
      const change: ViewChange = before ?? { order: 0, conversationId, instanceId, ...(step === undefined ? {} : { step }) };
      change.order = next(kept);
      change.open = (change.open ?? 0) + 1;
      if (before === undefined) kept.changes.push(change);
      return change.order;
    });
    let answered!: () => void;
    const sent = new Promise<void>((resolve) => { answered = resolve; });
    sends.add(sent);
    return (answer) => {
      update((kept) => {
        const change = kept.changes.find((entry) => entry.instanceId === instanceId && (step === undefined ? entry.order === order : entry.step === step));
        if (change === undefined) return;
        if ((change.open ?? 0) > 1) change.open = (change.open ?? 0) - 1;
        else delete change.open;
        if (answer === "accepted") {
          change.held = true;
          delete change.unsure;
        } else if (change.held !== true && change.open === undefined) {
          // Refused: it never happened. Unanswered: kept under its name, so that it is not passed over in silence.
          if (answer === "refused" || answer === "outdated" || change.step === undefined) kept.changes = kept.changes.filter((entry) => entry !== change);
          else change.unsure = true;
        }
      });
      sends.delete(sent);
      answered();
    };
  }

  return {
    observe,
    began,
    /** The next number in the order of what was done here; the canvas numbers its own steps with it. */
    next: (): number => update(next),
    /**
     * The newest change made inside a view that `here` lets through: one the person can see the result of being taken
     * back. A view of another conversation that is on no screen is left as it is.
     */
    latest: (here: (change: ViewChange) => boolean = () => true): ViewChange | undefined =>
      read().changes.reduce<ViewChange | undefined>(
        (newest, change) => (!here(change) ? newest : newest === undefined || oldestFirst(newest, change) <= 0 ? change : newest),
        undefined,
      ),
    instancesOf: (conversationId: string): string[] => [...new Set(read().changes.filter((change) => change.conversationId === conversationId).map((change) => change.instanceId))],
    /** It was taken back, or there is nothing of it to take back. */
    forget(change: ViewChange): void {
      update((kept) => {
        kept.changes = kept.changes.filter((entry) => !same(entry, change));
      });
    },
    /** A step the person had taken back and asked for again: it is their newest change. */
    doneAgain(change: ViewChange): void {
      update((kept) => {
        const { conversationId, instanceId, step } = change;
        kept.changes.push({ order: next(kept), conversationId, instanceId, held: true, ...(step === undefined ? {} : { step }) });
      });
    },
    /** Waits for what was sent by hand to be answered, though not for longer than this. */
    async settled(atMostMs: number): Promise<void> {
      if (sends.size === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(sends), new Promise<void>((resolve) => { timer = setTimeout(resolve, atMostMs); })]);
      clearTimeout(timer);
    },
    /** A drawn view asks to be told when something else than itself changed what it shows. */
    watch(instanceId: string, again: () => void): () => void {
      const of = watching.get(instanceId) ?? new Set<() => void>();
      watching.set(instanceId, of.add(again));
      return () => {
        of.delete(again);
        if (of.size === 0) watching.delete(instanceId);
      };
    },
    changed(instanceId: string): void {
      for (const again of watching.get(instanceId) ?? []) again();
    },
    /** One view read on its own, as its open surface reads it. */
    observeLive(conversationId: string, live: { kind: string; spec?: { instanceId: string }; revision?: number; compositionId?: string; data?: unknown }): void {
      const data = live.data as { document?: unknown } | undefined;
      if (live.kind !== "composition" || live.spec === undefined || live.revision === undefined) return;
      observe(conversationId, [{ instanceId: live.spec.instanceId, revision: live.revision, compositionId: live.compositionId, state: data?.document === undefined ? {} : { data: data.document } }]);
    },
    /** What a surface's own send is to be answered through, so that the change is numbered and its answer heard. */
    noting(
      conversationId: string,
      instanceId: string,
      intent: { action: string; input: Readonly<Record<string, unknown>> },
      onSettled?: (answer?: ViewAnswer) => void,
    ): (answer?: ViewAnswer) => void {
      const answer = began(conversationId, instanceId, intent.action, intent.input);
      return (said) => {
        answer(said ?? "refused");
        onSettled?.(said);
      };
    },
  };
}

export type ViewChanges = ReturnType<typeof createViewChanges>;

/** This tab's, which the canvas and every view drawn in it share. */
export const viewChanges = createViewChanges(() => window.sessionStorage);
