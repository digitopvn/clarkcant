import { randomUuid, readRegionRef, regionRef, sayNumbers, type AppIntent, type AppIntentKind, type TurnLens } from "@clarkcant/contracts";

import type { SemanticBounds } from "../canvas/semantic-bounds.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { drawnAt, sameArea } from "./lens-areas.ts";
import { fits, regionInView, squareNow, squaresOf, type LensGrid } from "./lens-grid.ts";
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
  /** Set while the numbers are on the squares of one thing instead of on the things. */
  grid?: LensGrid | undefined;
}
export interface LensState {
  view: LensView | undefined;
  /** What happened, for whoever cannot see it. Said once. */
  said: string;
}

export interface LensDeps {
  /** What is on the screen now, or `undefined` while there is nothing to look at. */
  read: () => LensScreen | undefined;
  /** Ends a movement that is still being drawn. Numbers are given to what is in view where that comes to rest, not on the way. */
  settle?: () => void;
  t: () => (key: MessageKey) => string;
  locale: () => LocaleChoice;
  newId?: () => string;
  /** The least a square of a grid measures, so that its number can be read and pressed. */
  squarePx?: () => number;
}

const FOLLOW_MS = 150;
/** Numbers nobody uses are in the way. */
const UNUSED_MS = 120_000;
const UNDO_MAX = 50;
/** A scroll takes numbers away one after another. They are told together, once nothing has gone or come back for this long. */
const AT_REST_MS = 600;

const asBounds = ({ ref, kind, label, itemId, revision, rect }: LensThing): SemanticBounds => ({ ref, kind, id: ref, itemId, revision, label, space: "viewport", rect, clipped: false });

/**
 * The numbers on the screen, whichever way they are used: a spoken or typed sentence, a key, or a press on one.
 *
 * Numbers are given once, when they are put up. From then on each is only ever the thing it was given to: while that is
 * out of sight or says something else the number is not shown and cannot be chosen, and no other thing takes it over.
 * They live in this page alone and are gone when it is.
 */
export function createLens(deps: LensDeps) {
  const newId = deps.newId ?? (() => `lens_${randomUuid()}`);
  const squarePx = deps.squarePx ?? (() => 28);
  const heard = new Set<() => void>();
  let state: LensState = { view: undefined, said: "" };
  /** What there was before each choice. Going back to it is going back to the same numbers, not to new ones. */
  let past: LensView[] = [];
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
    const { grid } = view;
    const now = new Map((deps.read()?.things ?? []).map((thing) => [thing.ref, thing]));
    let changed = false;
    let retired = false;
    const entries = view.entries.map((entry): LensEntry => {
      const thing = now.get(entry.ref);
      const place = grid !== undefined ? squareNow(grid, entry, now.get(grid.on.ref)) : thing !== undefined && sameThing(entry, thing) ? thing.rect : undefined;
      const stands = place !== undefined;
      const { x, y, width, height } = place ?? entry.rect;
      const { rect } = entry;
      const area = stands && grid === undefined ? thing?.area : entry.area;
      const still = stands === entry.stands && Math.abs(x - rect.x) < 0.5 && Math.abs(y - rect.y) < 0.5 && Math.abs(width - rect.width) < 0.5 && Math.abs(height - rect.height) < 0.5;
      // A picture that has only now been read makes its thing one that a grid can go over, and one can scroll within its thing.
      if (still && sameArea(area, entry.area)) return entry;
      changed = true;
      retired ||= stands !== entry.stands;
      return { ...entry, stands, rect: { x, y, width, height }, area };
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
    deps.settle?.();
    const screen = deps.read();
    if (screen === undefined || screen.things.length === 0) {
      throw new Error(say(screen?.work === true ? "lens.problem.work" : screen !== undefined && screen.plain > 0 ? "lens.problem.plain" : "lens.problem.empty"));
    }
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

  const nameOf = ({ label }: LensThing): string => (label === "" ? deps.t()("turn.unnamed") : label);
  /** The same for what a grid is over, with which of the pictures in it that is. */
  const areaName = ({ area, ...thing }: LensGrid["on"]): string => (area.name === "" || thing.label.includes(area.name) ? nameOf(thing) : `${area.name}, ${nameOf(thing)}`);
  /** The one thing that is chosen, when a grid can go over it. */
  const divisible = (view: LensView | undefined): LensEntry | undefined => {
    if (view === undefined || view.grid !== undefined || view.chosen.length !== 1) return undefined;
    const entry = view.entries.find((one) => one.number === view.chosen[0]);
    return entry?.stands === true && entry.area !== undefined && fits(entry.area, regionInView(entry.area), squarePx()) ? entry : undefined;
  };

  function show(view: LensView, chosen: readonly number[]): string {
    used = Date.now();
    const next: LensView = { ...view, chosen: [...chosen], undoable: past.length > 0 };
    const [only] = view.entries.filter((entry) => chosen.length === 1 && entry.number === chosen[0]);
    const said =
      chosen.length === 0
        ? say("lens.said.none")
        : view.grid !== undefined && only !== undefined
          ? say("lens.said.square", { number: only.number, name: only.label })
          : [say("lens.said.chosen", { count: chosen.length, numbers: spoken(chosen) }), ...(divisible(next) === undefined ? [] : [say("lens.said.divisible")])].join(" ");
    set({ view: next, said });
    return said;
  }

  /** Puts a grid up in place of the numbers there are. Those are kept, to go back to. */
  function putGrid(from: LensView, grid: LensGrid, said: string): string {
    past = [...past, from].slice(-UNDO_MAX);
    told = new Set();
    used = Date.now();
    const name = grid.within === undefined ? areaName(grid.on) : say("lens.square.within", { number: grid.within, name: areaName(grid.on) });
    const entries = squaresOf(grid, (place) => say("lens.square.name", { place: say(place), name })).map((square, index): LensEntry => ({ ...square, number: index + 1, stands: true }));
    set({ view: { lensId: newId(), entries, chosen: [], undoable: true, grid }, said });
    return said;
  }

  /** The numbers go from the things to the squares of one of them. */
  function divide({ lensId, lensNumbers }: LensIntent): string {
    look();
    const { view } = state;
    if (view === undefined || (lensId !== undefined && view.lensId !== lensId)) throw new Error(say("lens.problem.old"));
    if (view.grid !== undefined) throw new Error(say("lens.problem.finest"));
    const there = standing(view);
    const [number, ...more] = lensNumbers ?? view.chosen.filter((one) => there.includes(one));
    if (number === undefined || more.length > 0) throw new Error(say("lens.problem.divideOne"));
    const entry = view.entries.find((one) => one.number === number);
    if (entry?.stands !== true) throw new Error(say("lens.problem.gone", { numbers: spoken([number]), there: spoken(there) }));
    const { area } = entry;
    if (area === undefined) throw new Error(say("lens.problem.noArea", { number }));
    const region = regionInView(area);
    if (!fits(area, region, squarePx())) throw new Error(say("lens.problem.small", { number }));
    return putGrid({ ...view, chosen: [number] }, { on: { ...entry, area }, region, within: undefined }, say("lens.said.grid", { name: areaName({ ...entry, area }) }));
  }

  /** A square of the first grid is divided once more, where that leaves room for the numbers. */
  function closer(view: LensView, number: number): string | undefined {
    const { grid } = view;
    const square = view.entries.find((entry) => entry.number === number);
    const region = square === undefined ? undefined : readRegionRef(square.ref)?.region;
    if (grid === undefined || grid.within !== undefined || square === undefined || region === undefined) return undefined;
    const area = deps.read()?.things.find((thing) => thing.ref === grid.on.ref)?.area;
    if (area === undefined || !fits(area, region, squarePx())) return undefined;
    return putGrid(view, { on: { ...grid.on, area }, region, within: number }, say("lens.said.closer", { number, name: square.label }));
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
    const [only] = chosen;
    const nearer = chosen.length === 1 && only !== undefined ? closer(view, only) : undefined;
    if (nearer !== undefined) return nearer;
    if (chosen.join() !== view.chosen.join()) past = [...past, view].slice(-UNDO_MAX);
    return show(view, chosen);
  }

  function undo(): string {
    look();
    const before = state.view === undefined ? undefined : past.pop();
    if (before === undefined) throw new Error(say("lens.problem.noUndo"));
    set({ ...state, view: { ...before, undoable: past.length > 0 } });
    look();
    const { view } = state;
    // Everything the earlier numbers were on has gone, and that has been said.
    if (view === undefined) return state.said;
    // What was chosen then and has gone since is not chosen again.
    const there = new Set(standing(view));
    return show(view, before.chosen.filter((number) => there.has(number)));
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
        case "lens.divide":
          return divide(intent);
        case "lens.undo":
          return undo();
        case "lens.close":
          return close();
      }
    },
    /** Whether the one thing that is chosen can be divided. */
    canDivide: (): boolean => divisible(state.view) !== undefined,
    /** What a sentence begun now would be said to. `parts` are the squares, which are on no page for anybody to find. */
    forTurn(): { lens: TurnLens; chosen: string[]; parts: SemanticBounds[] } | undefined {
      look();
      const { view } = state;
      if (view === undefined) return undefined;
      const { lensId, entries, chosen, undoable, grid } = view;
      const there = new Set(standing(view));
      const taken = entries.filter((entry) => entry.stands && chosen.includes(entry.number)).map((entry) => entry.ref);
      const parts = grid === undefined ? [] : entries.filter((entry) => entry.stands).map(asBounds);
      // With no square chosen yet, "this" is what the grid is over: the thing, or the square that was chosen before.
      if (grid !== undefined && taken.length === 0) {
        const { on, region, within } = grid;
        const over = within === undefined ? on.ref : regionRef(on.ref, { region, of: on.area.of });
        const name = within === undefined ? "" : say("lens.square.within", { number: within, name: areaName(on) });
        if (within !== undefined) parts.push(asBounds({ ...on, ref: over, kind: "region", label: name, rect: drawnAt(on.area, region) }));
        taken.push(over);
      }
      return {
        parts,
        lens: { lensId, undoable, chosen: chosen.filter((number) => there.has(number)), entries: entries.map(({ number, ref, stands }) => ({ number, ref, stands })) } as TurnLens,
        chosen: taken,
      };
    },
  };
}
export type Lens = ReturnType<typeof createLens>;
