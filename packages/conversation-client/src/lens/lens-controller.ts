import { sayNumbers, type AppIntent, type AppIntentKind, type TurnLens } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { sameThing, type LensScreen, type LensThing } from "./lens-numbering.ts";

export type LensIntentKind = Extract<AppIntentKind, `lens.${string}`>;
export type LensIntent = AppIntent & { kind: LensIntentKind };

export interface LensEntry extends LensThing {
  number: number;
  /** In sight, and what it was when it got its number. */
  stands: boolean;
}
export interface LensView {
  lensId: string;
  entries: readonly LensEntry[];
  chosen: readonly number[];
  undoable: boolean;
}
export interface LensState {
  view: LensView | undefined;
  /** What happened, for whoever cannot see it. Said once. */
  said: string;
}

export interface LensDeps {
  /** What is on the screen now, or `undefined` while there is nothing to look at. */
  read: () => LensScreen | undefined;
  t: () => (key: MessageKey) => string;
  locale: () => LocaleChoice;
  newId?: () => string;
}

const FOLLOW_MS = 150;
/** Numbers nobody uses are in the way. */
const UNUSED_MS = 120_000;
const UNDO_MAX = 50;
/** A scroll takes numbers away one after another. They are told together, once nothing has gone or come back for this long. */
const AT_REST_MS = 600;

/**
 * The numbers on the screen, whichever way they are used: a spoken or typed sentence, a key, or a press on one.
 *
 * Numbers are given once, when they are put up. From then on each is only ever the thing it was given to: while that is
 * out of sight or says something else the number is not shown and cannot be chosen, and no other thing takes it over.
 * They live in this page alone and are gone when it is.
 */
export function createLens(deps: LensDeps) {
  const newId = deps.newId ?? (() => `lens_${crypto.randomUUID()}`);
  const heard = new Set<() => void>();
  let state: LensState = { view: undefined, said: "" };
  let past: (readonly number[])[] = [];
  let following: ReturnType<typeof setInterval> | undefined;
  let used = 0;
  /** Numbers that went and were already said to have gone. */
  let told = new Set<number>();
  let restless = 0;

  const say = (key: MessageKey, values: Record<string, string | number> = {}): string => fillMessage(deps.t()(key), values);
  const spoken = (numbers: Iterable<number>): string => sayNumbers(numbers, deps.locale());
  const set = (next: LensState): void => {
    state = next;
    for (const changed of heard) changed();
  };
  const standing = (view: LensView): number[] => view.entries.filter((entry) => entry.stands).map((entry) => entry.number);

  function close(said = say("lens.said.closed")): string {
    clearInterval(following);
    following = undefined;
    past = [];
    if (state.view !== undefined) set({ view: undefined, said });
    return said;
  }

  /** Looks again at what the numbers are on. The numbers themselves are never given out anew here. */
  function look(): void {
    const { view } = state;
    if (view === undefined) return;
    const now = new Map((deps.read()?.things ?? []).map((thing) => [thing.ref, thing]));
    let changed = false;
    let retired = false;
    const entries = view.entries.map((entry): LensEntry => {
      const thing = now.get(entry.ref);
      const stands = thing !== undefined && sameThing(entry, thing);
      const { x, y, width, height } = stands ? thing.rect : entry.rect;
      const { rect } = entry;
      if (stands === entry.stands && Math.abs(x - rect.x) < 0.5 && Math.abs(y - rect.y) < 0.5 && Math.abs(width - rect.width) < 0.5 && Math.abs(height - rect.height) < 0.5) return entry;
      changed = true;
      retired ||= stands !== entry.stands;
      return { ...entry, stands, rect: { x, y, width, height } };
    });
    if (!changed) return;
    if (retired) restless = Date.now();
    if (!entries.some((entry) => entry.stands)) return void close(say("lens.said.gone"));
    set({ ...state, view: { ...view, entries } });
  }

  /** For whoever cannot see a number go. Each is told once, however often its thing comes and goes afterwards. */
  function tellGone(): void {
    const { view } = state;
    if (view === undefined || Date.now() - restless < AT_REST_MS) return;
    const gone = view.entries.filter((entry) => !entry.stands && !told.has(entry.number)).map((entry) => entry.number);
    if (gone.length === 0) return;
    for (const number of gone) told.add(number);
    set({ ...state, said: say("lens.said.retired", { numbers: spoken(gone) }) });
  }

  function open(): string {
    const screen = deps.read();
    if (screen === undefined || screen.things.length === 0) throw new Error(say(screen !== undefined && screen.plain > 0 ? "lens.problem.plain" : "lens.problem.empty"));
    clearInterval(following);
    past = [];
    told = new Set();
    used = Date.now();
    const entries = screen.things.map((thing, index): LensEntry => ({ ...thing, number: index + 1, stands: true }));
    const said = [
      say("lens.said.opened", { count: entries.length }),
      ...(screen.cropped ? [say("lens.said.cropped")] : []),
      ...(screen.plain > 0 ? [say("lens.said.plain", { count: screen.plain })] : []),
    ].join(" ");
    set({ view: { lensId: newId(), entries, chosen: [], undoable: false }, said });
    following = setInterval(() => {
      if (Date.now() - used > UNUSED_MS) close();
      else {
        look();
        tellGone();
      }
    }, FOLLOW_MS);
    return said;
  }

  function show(view: LensView, chosen: readonly number[]): string {
    used = Date.now();
    const said = chosen.length === 0 ? say("lens.said.none") : say("lens.said.chosen", { count: chosen.length, numbers: spoken(chosen) });
    set({ view: { ...view, chosen: [...chosen], undoable: past.length > 0 }, said });
    return said;
  }

  function choose(lensId: string | undefined, numbers: readonly number[]): string {
    look();
    const { view } = state;
    if (view === undefined || view.lensId !== lensId) throw new Error(say("lens.problem.old"));
    const there = new Set(standing(view));
    const gone = numbers.filter((number) => !there.has(number));
    for (const number of gone) told.add(number);
    if (gone.length > 0) throw new Error(say("lens.problem.gone", { numbers: spoken(gone), there: spoken(there) }));
    const chosen = [...new Set(numbers)].sort((a, b) => a - b);
    if (chosen.join() !== view.chosen.join()) past = [...past, view.chosen].slice(-UNDO_MAX);
    return show(view, chosen);
  }

  function undo(): string {
    look();
    const { view } = state;
    const before = past.pop();
    if (view === undefined || before === undefined) throw new Error(say("lens.problem.noUndo"));
    // What was chosen then and has gone since is not chosen again.
    const there = new Set(standing(view));
    return show(view, before.filter((number) => there.has(number)));
  }

  return {
    subscribe(changed: () => void): () => void {
      heard.add(changed);
      return () => void heard.delete(changed);
    },
    getState: (): LensState => state,
    look,
    close,
    /** Somebody is going through the numbers, so they stay up. */
    touch: (): void => void (used = Date.now()),
    /** The one way in for speech, typing, the keyboard and a press. Throws the reason when it cannot be done. */
    run(intent: LensIntent): string {
      switch (intent.kind) {
        case "lens.open":
          return open();
        case "lens.choose":
          return choose(intent.lensId, intent.lensNumbers ?? []);
        case "lens.undo":
          return undo();
        case "lens.close":
          return close();
      }
    },
    /** What a sentence begun now would be said to. */
    forTurn(): { lens: TurnLens; chosen: string[] } | undefined {
      look();
      const { view } = state;
      if (view === undefined) return undefined;
      const { lensId, entries, chosen, undoable } = view;
      const there = new Set(standing(view));
      return {
        lens: { lensId, undoable, chosen: chosen.filter((number) => there.has(number)), entries: entries.map(({ number, ref, stands }) => ({ number, ref, stands })) } as TurnLens,
        chosen: entries.filter((entry) => entry.stands && chosen.includes(entry.number)).map((entry) => entry.ref),
      };
    },
  };
}
export type Lens = ReturnType<typeof createLens>;
