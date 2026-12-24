import { readRecallQuery, recallSceneItems, type RecallCandidate, type TurnReference, type TurnSnapshot, type TurnTargetReason, type TurnThing } from "@clarkcant/contracts";

/**
 * Which things a sentence points at, out of what was on the screen when it began.
 *
 * In this order: a name that fits one thing, what was pressed while speaking, what is pinned to the message, what was
 * selected, what was open, and what was in front of the person before. The first that answers decides, and it is kept as
 * the reason, so the screen can say why. Two that answer equally well are never chosen between here.
 */

export interface TurnEvidence {
  snapshot: TurnSnapshot;
  /** What was pressed from when they began to speak until they finished, in that order. */
  pressed: readonly { ref: string; label: string }[];
  /** A press was lost, came out of order or could not be timed, so `pressed` may not be all of it. */
  lost: boolean;
}

export interface TurnTarget {
  ref: string;
  label: string;
  itemId: string | null;
  why: TurnTargetReason;
  /** The number it had on the screen when it was chosen by one. */
  number?: number;
}

export type ReferenceOutcome =
  | { found: TurnTarget[] }
  /** Several answer equally well, or none does and these are what there is. */
  | { options: TurnTarget[] }
  /** It named something that is not on the screen: "dòng này" with no row there. The words are about something else. */
  | { unknown: true };

/** How a thing on the screen can be spoken of: with the node's own words for it when it is on the canvas. */
export type Describe = (thing: Pick<TurnThing, "ref" | "label" | "kind" | "itemId">) => RecallCandidate;

export const OPTIONS_MAX = 6;
/** The things a place is said of: what a person sees as one thing, not the rows within it. */
const isWhole = (thing: TurnThing): boolean => thing.kind === "item" || (thing.itemId === null && (thing.kind === "widget" || thing.kind === "artifact"));

/** `row` for `widget:…/row:…`, and nothing for a whole thing. */
const kindOf = (ref: string): string | undefined => ref.split("/")[1]?.split(":")[0];

export function resolveReferences(references: readonly TurnReference[], evidence: TurnEvidence, describe: Describe): ReferenceOutcome[] {
  const { snapshot, lost } = evidence;
  const things = new Map(snapshot.things.map((thing) => [thing.ref as string, thing]));
  const candidates = new Map<string, RecallCandidate>();
  const spokenOf = (ref: string): RecallCandidate => {
    const thing = things.get(ref);
    const known = candidates.get(ref) ?? describe(thing ?? { ref, kind: ref.slice(0, ref.indexOf(":")), label: evidence.pressed.find((press) => press.ref === ref)?.label ?? "", itemId: ref.startsWith("item:") ? (ref.slice(5) as never) : null });
    candidates.set(ref, known);
    return known;
  };
  const target = (ref: string, why: TurnTargetReason): TurnTarget => {
    const described = spokenOf(ref);
    const label = described.title ?? described.name ?? described.summary ?? things.get(ref)?.label ?? "";
    return { ref, label: label.replace(/\s+/g, " ").trim().slice(0, 60), itemId: things.get(ref)?.itemId ?? (ref.startsWith("item:") ? ref.slice(5) : null), why };
  };
  const targets = (refs: readonly string[], why: TurnTargetReason): TurnTarget[] => refs.map((ref) => target(ref, why));

  const whole = snapshot.things.filter(isWhole);
  /** What the words between fit: "ảnh biển" in "cái ảnh biển này". `undefined` when there were none. */
  const fitting = (named: string, among: readonly string[]): string[] | undefined => {
    if (named === "") return undefined;
    const matches = recallSceneItems(named, [...new Set(among)].map((ref) => ({ ...spokenOf(ref), itemId: ref })));
    const best = Math.max(0, ...matches.map((match) => match.coverage));
    return matches.filter((match) => match.coverage === best).map((match) => match.itemId);
  };

  const presses = [...new Set(evidence.pressed.map((press) => press.ref))];
  const pointing = references.filter((reference) => reference.by === "this");
  const asked = pointing.some((reference) => reference.count === null) ? Infinity : pointing.reduce((sum, reference) => sum + (reference.count ?? 0), 0);
  /** More was pressed than was spoken of, or a press may be missing: which one was meant is the person's to say. */
  const unclear = presses.length > 0 && (lost || presses.length > asked);
  const used = new Set<string>();
  const strength: readonly (readonly [TurnTargetReason, readonly string[]])[] = [
    ["pinned", snapshot.pinned],
    ["selected", snapshot.selection],
    ["open", snapshot.focus === null ? [] : [snapshot.focus]],
  ];

  function pointedAt({ count, named, part }: TurnReference): ReferenceOutcome {
    if (part !== null) {
      // "Dòng này" is the row that was pressed or is chosen, or else it is not about the screen.
      const [why, refs] = ([["pressed", presses], ...strength] as const).map(([reason, held]) => [reason, held.filter((ref) => !used.has(ref) && kindOf(ref) === part)] as const).find(([, held]) => held.length > 0) ?? (["pressed", []] as const);
      if (refs.length === 0) return { unknown: true };
      return !unclear && (count === null || refs.length === count) ? { found: targets(refs, why) } : { options: targets(refs, why) };
    }
    // A file on the message is not on the screen, so what it is called is not known here. "Ảnh này" beside one is that file.
    const files = snapshot.pinned.filter((ref) => !things.has(ref));
    if (files.length > 0 && presses.length === 0 && !lost && (count === null || count === 1 || count === files.length) && readRecallQuery(named).terms.every((term) => term.looks.length > 0)) {
      return { found: targets(files, "pinned") };
    }
    const among = [...presses, ...snapshot.pinned, ...snapshot.selection, ...(snapshot.focus === null ? [] : [snapshot.focus]), ...whole.map((thing) => thing.ref)];
    const fits = fitting(named, among);
    if (fits !== undefined) {
      if (fits.length === 0) return { unknown: true };
      if (fits.length === 1 && count !== null && count <= 1) return { found: targets(fits, "named") };
    }
    const free = (refs: readonly string[]): string[] => refs.filter((ref) => !used.has(ref) && (fits === undefined || fits.includes(ref)));
    const pressed = free(presses);
    if (pressed.length > 0) {
      if (unclear && !(fits !== undefined && pressed.length === count)) return { options: targets(pressed, "pressed") };
      if (count === null) return { found: targets(pressed, "pressed") };
      if (pressed.length >= count) return { found: targets(pressed.slice(0, count), "pressed") };
    }
    if (lost && pressed.length === 0 && presses.length === 0) return { options: [] };
    for (const [why, refs] of strength) {
      const held = free(refs);
      if (held.length === 0) continue;
      if (count === null || held.length === count) return { found: targets(held, why) };
      if (held.length > count) return { options: targets(held.slice(0, OPTIONS_MAX), why) };
    }
    return { options: targets((fits ?? []).slice(0, OPTIONS_MAX), "named") };
  }

  function placed({ place, count, named, part }: TurnReference): ReferenceOutcome {
    const among = part === null ? whole : snapshot.things.filter((thing) => thing.kind === part);
    const fits = fitting(named, among.map((thing) => thing.ref));
    if (fits?.length === 0 || (part !== null && among.length === 0)) return { unknown: true };
    const pool = among.filter((thing) => fits === undefined || fits.includes(thing.ref));
    if (pool.length === 0) return { options: [] };
    const there = place === "middle" ? inTheMiddle(pool) : atTheEdge(pool, place ?? "left", count);
    const refs = there.map((thing) => thing.ref as string);
    if (count === null || refs.length === count) return { found: targets(refs, "place") };
    if (refs.length > count) {
      // Two stand on the left. What was pressed, chosen or open says which, when it says exactly as many as were asked for.
      for (const [why, held] of [["pressed", lost ? [] : presses] as const, ...strength]) {
        const both = refs.filter((ref) => held.includes(ref));
        if (both.length === count) return { found: targets(both, why) };
      }
      return { options: targets(refs.slice(0, OPTIONS_MAX), "place") };
    }
    return { options: targets(pool.slice(0, OPTIONS_MAX).map((thing) => thing.ref), "place") };
  }

  function earlier({ count, named }: TurnReference): ReferenceOutcome {
    const past = snapshot.recent.filter((ref) => ref !== snapshot.focus && !used.has(ref));
    const fits = fitting(named, past);
    if (fits?.length === 0) return { unknown: true };
    const pool = past.filter((ref) => fits === undefined || fits.includes(ref));
    if (pool.length === 0) return { options: [] };
    return count !== null && pool.length < count ? { options: targets(pool, "before") } : { found: targets(count === null ? pool.slice(0, 2) : pool.slice(0, count), "before") };
  }

  return references.map((reference) => {
    const outcome = reference.by === "this" ? pointedAt(reference) : reference.by === "place" ? placed(reference) : earlier(reference);
    if ("found" in outcome) for (const { ref } of outcome.found) used.add(ref);
    return outcome;
  });
}

type Span = readonly [start: number, end: number];
/** How much of the narrower one the two share. */
const shared = (a: Span, b: Span): number => (Math.min(a[1], b[1]) - Math.max(a[0], b[0])) / Math.max(1, Math.min(a[1] - a[0], b[1] - b[0]));

/** The one furthest that way, with whatever stands in the same column or row as it. */
function atTheEdge(pool: readonly TurnThing[], place: Exclude<TurnReference["place"], "middle" | null>, count: number | null): TurnThing[] {
  const across = place === "left" || place === "right";
  const sign = place === "left" || place === "top" ? 1 : -1;
  const span = ({ rect }: TurnThing): Span => (across ? [rect.x, rect.x + rect.width] : [rect.y, rect.y + rect.height]);
  const middle = (thing: TurnThing): number => (span(thing)[0] + span(thing)[1]) / 2;
  const sorted = [...pool].sort((a, b) => sign * (middle(a) - middle(b)));
  const [first] = sorted;
  if (first === undefined) return [];
  if (count === null) {
    // "Mấy cái bên trái": every one on that half of what is there.
    const [low, high] = [Math.min(...pool.map((thing) => span(thing)[0])), Math.max(...pool.map((thing) => span(thing)[1]))];
    const half = sorted.filter((thing) => sign * (middle(thing) - (low + high) / 2) < 0);
    return half.length > 0 ? half : [first];
  }
  const beside = sorted.filter((thing) => shared(span(thing), span(first)) > 0.5);
  // The thing itself is one; two of them are the two nearest that edge, unless a third stands level with the second.
  if (count === 1 || beside.length >= count) return beside;
  const last = sorted[count - 1];
  return last === undefined ? sorted : sorted.filter((thing, index) => index < count || shared(span(thing), span(last)) > 0.5);
}

function inTheMiddle(pool: readonly TurnThing[]): TurnThing[] {
  const [left, top] = [Math.min(...pool.map(({ rect }) => rect.x)), Math.min(...pool.map(({ rect }) => rect.y))];
  const [right, bottom] = [Math.max(...pool.map(({ rect }) => rect.x + rect.width)), Math.max(...pool.map(({ rect }) => rect.y + rect.height))];
  const away = ({ rect }: TurnThing): number => Math.hypot(rect.x + rect.width / 2 - (left + right) / 2, rect.y + rect.height / 2 - (top + bottom) / 2);
  const sorted = [...pool].sort((a, b) => away(a) - away(b));
  const [first] = sorted;
  if (first === undefined) return [];
  const near = away(first) + 0.25 * Math.min(first.rect.width, first.rect.height);
  return sorted.filter((thing) => away(thing) <= near);
}
