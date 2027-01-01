import type { SceneItem, SceneItemContents, WebSessionEnd } from "@clarkcant/contracts";

import { itemTitle, lookOf } from "../canvas/item-names.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { stopKeepingLeftDrafts } from "../left-drafts.ts";
import type { TextStorage } from "./scene-drafts.ts";

/**
 * What this browser keeps of the workspace for when the node cannot be reached, and how all of it is let go.
 *
 * The copy is words to read: what was going on, how it stood, and the notes on the canvas. It holds no command line, no
 * output of one, no file or widget, no question's text, and nothing that would let anybody in. Whatever can be done with
 * the workspace needs the node, so the copy offers nothing to do either.
 */
export interface KeptCopy {
  /** 1 could name a thing by the start of what it says, so a copy of that time is let go. */
  v: 2;
  /** When the node last answered, on this browser's clock. */
  savedAt: string;
  /** How many decisions were waiting. What they ask is not kept. */
  waiting: number;
  tasks: readonly { title: string; state: string; at?: string }[];
  things: readonly { title: string; look: string; note?: string }[];
}

export const KEPT_COPY_KEY = "clarkcant.kept.v1";
/** Longer than a weekend away from the machine, and no longer: what is older says little about how things stand. */
const KEEP_MS = 3 * 24 * 60 * 60_000;
const MOST = { tasks: 30, things: 60, title: 200, note: 2_000 } as const;

/**
 * What is on the canvas, as the copy names it. On screen a thing without a name is called by the start of what it says;
 * here that would be the contents of a widget, so it is called by what kind of thing it is. A note is kept whole anyway.
 */
export function thingsKept(items: readonly SceneItem[], contents: ReadonlyMap<string, SceneItemContents>, t: (key: MessageKey) => string): KeptCopy["things"] {
  return items.map((item) => {
    const described = contents.get(item.itemId);
    return {
      title: itemTitle(item, described && { ...described, summary: null }, t),
      look: lookOf(item, described),
      ...(item.target.kind === "note" && item.note !== null ? { note: item.note } : {}),
    };
  });
}

export function keepCopy(storage: TextStorage, copy: Omit<KeptCopy, "v">): void {
  const { savedAt, waiting } = copy;
  const kept: KeptCopy = {
    v: 2,
    savedAt,
    waiting,
    // Written out field by field: a copy of the object would take along whatever else it grows.
    tasks: copy.tasks.slice(0, MOST.tasks).map(({ title, state, at }) => ({ title: title.slice(0, MOST.title), state, ...(at === undefined ? {} : { at }) })),
    things: copy.things.slice(0, MOST.things).map(({ title, look, note }) => ({ title: title.slice(0, MOST.title), look, ...(note === undefined ? {} : { note: note.slice(0, MOST.note) }) })),
  };
  try {
    storage.setItem(KEPT_COPY_KEY, JSON.stringify(kept));
  } catch {
    // Full or blocked: there is no copy, and the page says so when the node is away.
  }
}

const words = (value: unknown): value is string => typeof value === "string";
const entries = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === "object" && entry !== null) : []);

/** The copy, or `undefined` when there is none this page can read or it is too old to go by. Such a one is removed. */
export function readKeptCopy(storage: TextStorage, now: Date = new Date()): KeptCopy | undefined {
  try {
    const raw = JSON.parse(storage.getItem(KEPT_COPY_KEY) ?? "null") as Record<string, unknown> | null;
    if (raw === null) return undefined;
    const { v, savedAt } = raw;
    if (v !== 2 || !words(savedAt) || !(now.getTime() - Date.parse(savedAt) < KEEP_MS)) {
      storage.removeItem(KEPT_COPY_KEY);
      return undefined;
    }
    return {
      v: 2,
      savedAt,
      waiting: typeof raw.waiting === "number" ? raw.waiting : 0,
      tasks: entries(raw.tasks).flatMap(({ title, state, at }) => (words(title) && words(state) ? [{ title, state, ...(words(at) ? { at } : {}) }] : [])),
      things: entries(raw.things).flatMap(({ title, look, note }) => (words(title) && words(look) ? [{ title, look, ...(words(note) ? { note } : {}) }] : [])),
    };
  } catch {
    return undefined;
  }
}

export function forgetCopy(storage: TextStorage): void {
  try {
    storage.removeItem(KEPT_COPY_KEY);
  } catch {
    // Blocked, so nothing was kept either.
  }
}

/** What stays when a browser is shut out: how its owner likes the app to look and sound, none of which came from the node. */
const PREFERENCES = new Set(["cc_onboarded", "cc_quiet_replies", "cc.theme", "cc.appearance", "cc.locale", "cc.locale.untold"]);
const OURS = /^(?:cc[._]|clarkcant\.)/u;

/**
 * Remove everything this app wrote that came from the node or was meant for it: the copy, messages and notes half
 * written, changes that were never sent, and where the person was.
 *
 * It goes by what may stay rather than by what must go, so a thing kept by a later change is forgotten too until
 * somebody says it is a preference.
 */
export function forgetEverythingKept(...storages: readonly Storage[]): void {
  for (const storage of storages) {
    try {
      const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key) => key !== null);
      for (const key of keys) if (OURS.test(key) && !PREFERENCES.has(key)) storage.removeItem(key);
    } catch {
      // Blocked, so nothing was kept either.
    }
  }
}

/** How long a workspace that has just left the screen is given to write down what it had not sent. */
const SETTLES_MS = 250;

function pageStorage(which: "localStorage" | "sessionStorage"): Storage[] {
  try {
    return [window[which]];
  } catch {
    return [];
  }
}

/**
 * Let go of what this browser holds once it is no longer let in. Returns how to call off the part that comes later.
 *
 * The copy goes whatever ended the session: it is for somebody who is let in. Work half written stays for a person whose
 * session only ran out, and goes when somebody shut this browser out or its owner left. It goes twice, because the
 * workspace that was on screen writes down what it had not sent a moment after it leaves.
 */
export function letGoOfKept(ended: WebSessionEnd): () => void {
  for (const storage of pageStorage("localStorage")) forgetCopy(storage);
  if (ended !== "revoked" && ended !== "signed-out") return () => undefined;
  // A page still holding typed words must not set them down again as it goes.
  stopKeepingLeftDrafts();
  const forget = (): void => forgetEverythingKept(...pageStorage("localStorage"), ...pageStorage("sessionStorage"));
  forget();
  const settled = setTimeout(forget, SETTLES_MS);
  return () => clearTimeout(settled);
}
