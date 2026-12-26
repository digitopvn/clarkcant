import { foldRecallText, readRecallQuery, recallSceneItems, type RecallCandidate, type TurnReference, type TurnSnapshot, type TurnTargetReason, type TurnThing } from "@clarkcant/contracts";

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
  /** Other possible speech starts. A missing answer cannot establish the same target. */
  alternatives?: readonly (TurnEvidence | undefined)[];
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
  | { options: TurnTarget[]; uncertain?: true }
  /** It named something that is not on the screen: "dòng này" with no row there. The words are about something else. */
  | { unknown: true };

/** How a thing on the screen can be spoken of: with the node's own words for it when it is on the canvas. */
export type Describe = (thing: Pick<TurnThing, "ref" | "label" | "kind" | "itemId">) => RecallCandidate;

export const OPTIONS_MAX = 6;
/** The things a place is said of: what a person sees as one thing, not the rows within it. */
const isWhole = (thing: TurnThing): boolean => thing.kind === "item" || (thing.itemId === null && (thing.kind === "widget" || thing.kind === "artifact"));

/** `row` for `widget:…/row:…`, and nothing for a whole thing. */
const kindOf = (ref: string): string | undefined => ref.split("/")[1]?.split(":")[0];

/** What a thing looks like says nothing here, because nobody has looked: "cái màu đỏ" is known to be on the screen and not which it is. */
const COLOURED = /(?:^| )(?:mau \S+|do|xanh|xanh la|xanh duong|vang|tim|hong|cam|den|trang|xam|nau|red|green|blue|yellow|purple|pink|orange|black|white|gray|grey|brown)(?: |$)/;

/** These say nothing about which thing is meant. Any other word around a name does: "xóa trong bảng giá" is not the table. */
const AROUND_A_NAME = new Set("cai chiec tam buc con cuon nhung cac mot muc cua toi minh tui the a an my our of item items one ones".split(" "));
/** Between a kind of thing and what it is called: "ghi chú về khách mời", "the note about the trip". */
const ABOUT = new Set(["ve", "about"]);
const wordsIn = (text: string | null): string[] => foldRecallText(text ?? "").split(" ").filter(Boolean);
/**
 * Whether this is how somebody would call it: its kind with some of its name, its name from the start, or most of it.
 * "Xóa tháng 12" is more likely about a month in it than about "Doanh thu tháng 12".
 */
export function callsIt(named: string, { title, name }: RecallCandidate): boolean {
  const { terms } = readRecallQuery(named);
  const answered = new Set(terms.flatMap((term) => term.words));
  const own = [title, name].map(wordsIn);
  const ofAKind = terms.some((term) => term.looks.length > 0);
  if (!wordsIn(named).every((word) => answered.has(word) || own.some((words) => words.includes(word)) || AROUND_A_NAME.has(word) || (ofAKind && ABOUT.has(word)))) return false;
  const [first] = terms;
  return ofAKind || own.some((words) => words.length > 0 && (words[0] === first?.words[0] || answered.size >= (2 / 3) * words.length));
}

/** A row can keep its own id while the widget or canvas item it belongs to changes. */
export function sameTarget(a: TurnSnapshot, b: TurnSnapshot, target: TurnTarget, other: TurnTarget | undefined): boolean {
  if (other === undefined || a.clientId !== b.clientId || a.surface !== b.surface || a.sceneId !== b.sceneId || target.ref !== other.ref || target.itemId !== other.itemId) return false;
  if (!b.settled && (other.why === "place" || other.why === "before")) return false;
  const refs = new Set([target.ref, target.ref.split("/")[0] ?? target.ref]);
  if (target.itemId !== null) refs.add(`item:${target.itemId}`);
  const revision = (snapshot: TurnSnapshot, ref: string) => snapshot.things.find((thing) => thing.ref === ref)?.revision;
  return [...refs].every((ref) => revision(a, ref) === revision(b, ref));
}

/** Decide each reference only when every possible start resolves it to the same things, in the same order. */
export function resolveReferences(references: readonly TurnReference[], evidence: TurnEvidence, describe: Describe, beyond: readonly string[] = []): ReferenceOutcome[] {
  const primary = resolveAt(references, evidence, describe, beyond);
  if (evidence.alternatives === undefined) return primary;
  const others = evidence.alternatives.map((start) => start === undefined ? undefined : { snapshot: start.snapshot, outcomes: resolveAt(references, start, describe, beyond) });
  return primary.map((outcome, index) => {
    const readings = [outcome, ...others.map((other) => other?.outcomes[index])];
    if (!readings.some((reading) => reading !== undefined && "found" in reading)) return outcome;
    if ("found" in outcome && others.every((other) => {
      const result = other?.outcomes[index];
      return other !== undefined && result !== undefined && "found" in result && result.found.length === outcome.found.length
        && outcome.found.every((target, at) => sameTarget(evidence.snapshot, other.snapshot, target, result.found[at]));
    })) return outcome;
    const possible = readings.flatMap((reading) => reading === undefined || "unknown" in reading ? [] : "found" in reading ? reading.found : reading.options);
    const options = [...new Map(possible.map((target) => [target.ref, target])).values()];
    return { uncertain: true, options: options.length > OPTIONS_MAX ? [] : options };
  });
}

/** `beyond` are the things of the canvas that are out of sight. They are found by name, and by nothing else. */
function resolveAt(references: readonly TurnReference[], evidence: TurnEvidence, describe: Describe, beyond: readonly string[]): ReferenceOutcome[] {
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
  const fitted = (named: string, among: readonly string[]): { best: number; refs: string[] } => {
    const matches = recallSceneItems(named, [...new Set(among)].map((ref) => ({ ...spokenOf(ref), itemId: ref })));
    const best = Math.max(0, ...matches.map((match) => match.coverage));
    return { best, refs: matches.filter((match) => match.coverage === best).map((match) => match.itemId) };
  };
  /** What the words between fit: "ảnh biển" in "cái ảnh biển này". `undefined` when there were none. */
  const fitting = (named: string, among: readonly string[]): string[] | undefined => (named === "" ? undefined : fitted(named, among).refs);

  const presses = [...new Set(evidence.pressed.map((press) => press.ref))];
  const pointing = references.filter((reference) => reference.by === "this");
  const asked = pointing.some((reference) => reference.count === null) ? Infinity : pointing.reduce((sum, reference) => sum + (reference.count ?? 0), 0);
  /** More was pressed than was spoken of: which one was meant is the person's to say. */
  const unclear = presses.length > asked;
  const used = new Set<string>();
  const strength: readonly (readonly [TurnTargetReason, readonly string[]])[] = [
    ["pinned", snapshot.pinned],
    ["selected", snapshot.selection],
    ["open", snapshot.focus === null ? [] : [snapshot.focus]],
  ];

  function pointedAt({ count, named, part }: TurnReference): ReferenceOutcome {
    if (part !== null) {
      if (lost) {
        const visible = snapshot.things.filter((thing) => thing.kind === part && !used.has(thing.ref)).map((thing) => thing.ref);
        return { uncertain: true, options: visible.length > OPTIONS_MAX ? [] : targets(visible, "place") };
      }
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
      // "Bảng lương này" is not the budget because both are tables: by its name alone, all of the name has to fit.
      if (fits.length === 1 && count !== null && count <= 1 && fitted(named, among).best === 1) return { found: targets(fits, "named") };
    }
    const free = (refs: readonly string[]): string[] => refs.filter((ref) => !used.has(ref) && (fits === undefined || fits.includes(ref)));
    const pressed = free(presses);
    if (lost) return { uncertain: true, options: targets(pressed.slice(0, OPTIONS_MAX), "pressed") };
    if (pressed.length > 0) {
      if (unclear && !(fits !== undefined && pressed.length === count)) return { options: targets(pressed, "pressed") };
      if (count === null) return { found: targets(pressed, "pressed") };
      if (pressed.length >= count) return { found: targets(pressed.slice(0, count), "pressed") };
    }
    for (const [why, refs] of strength) {
      const held = free(refs);
      if (held.length === 0) continue;
      if (count === null || held.length === count) return { found: targets(held, why) };
      // "Cái này với cái kia" with exactly two chosen are those two.
      if (pointing.length > 1 && held.length + used.size === asked) return { found: targets(held.slice(0, count), why) };
      if (held.length > count) return { options: targets(held.slice(0, OPTIONS_MAX), why) };
    }
    return { options: targets((fits ?? []).slice(0, OPTIONS_MAX), "named") };
  }

  /** "Cái kia", "the other one", "mấy cái còn lại": beside what is in hand, so never that. */
  function elsewhere(reference: TurnReference): ReferenceOutcome {
    const { count, named, away } = reference;
    if (presses.length > 0 || lost) return pointedAt(reference);
    const inHand = new Set((strength.find(([, refs]) => refs.length > 0)?.[1] ?? []).flatMap((ref) => [ref, `item:${things.get(ref)?.itemId ?? ""}`]));
    if (inHand.size === 0) return { options: [] };
    const others = whole.map((thing) => thing.ref as string).filter((ref) => !inHand.has(ref) && !used.has(ref));
    const fits = fitting(named, others);
    if (fits?.length === 0) return { unknown: true };
    const pool = others.filter((ref) => fits === undefined || fits.includes(ref));
    if (pool.length > 0 && (count === null ? away === "rest" : pool.length === count)) return { found: targets(pool, "place") };
    return { options: pool.length > OPTIONS_MAX ? [] : targets(pool, "place") };
  }

  /** What stands on that side of another thing, level with it, or next to it on any side. */
  function besideIt({ place, count, named }: TurnReference, near: TurnReference): ReferenceOutcome {
    const anchor = one(near);
    const [from] = "found" in anchor ? anchor.found : [];
    const seen = from === undefined ? undefined : (things.get(from.ref) ?? things.get(`item:${from.itemId ?? ""}`));
    // Where it is seen from is not settled, so nothing is said to stand there.
    if (seen === undefined) return "unknown" in anchor ? anchor : { options: [] };
    const others = whole.filter((thing) => thing.ref !== seen.ref && (thing.itemId === null || thing.itemId !== seen.itemId));
    const fits = fitting(named, others.map((thing) => thing.ref));
    if (fits?.length === 0) return { unknown: true };
    const pool = others.filter((thing) => fits === undefined || fits.includes(thing.ref));
    const sides = place === null || place === "middle" ? (["left", "right", "top", "bottom"] as const) : [place];
    const nearest = sides.flatMap((side) => nextTo(pool, seen, side));
    const refs = [...new Set(nearest.map((thing) => thing.ref as string))];
    if (count === null ? refs.length > 0 : refs.length === count) return { found: targets(refs, "place") };
    return { options: targets(refs.slice(0, OPTIONS_MAX), "place") };
  }

  /** The things in the order they stand in, when they stand in one row or one column. Otherwise nobody can say which is second. */
  function inOrder({ nth = 1, size, named }: TurnReference): ReferenceOutcome {
    const fits = fitting(named, whole.map((thing) => thing.ref));
    if (fits?.length === 0) return { unknown: true };
    const pool = whole.filter((thing) => fits === undefined || fits.includes(thing.ref));
    const options = { options: pool.length > OPTIONS_MAX ? [] : targets(pool.map((thing) => thing.ref), "place") };
    if (size !== undefined) {
      const area = ({ rect }: TurnThing): number => rect.width * rect.height * (size === "largest" ? 1 : -1);
      const [first, second] = [...pool].sort((a, b) => area(b) - area(a));
      if (first === undefined) return options;
      // Two that look the same size are not told apart by which is the larger.
      const clear = second === undefined || Math.max(Math.abs(area(first)), Math.abs(area(second))) > 1.2 * Math.min(Math.abs(area(first)), Math.abs(area(second)));
      return clear ? { found: targets([first.ref], "place") } : options;
    }
    const line = ([rowSpan, columnSpan] as const).find((span) => pool.every((a) => pool.every((b) => shared(span(a), span(b)) > 0.5)));
    if (line === undefined && pool.length > 1) return options;
    const along = line === rowSpan ? columnSpan : rowSpan;
    const there = [...pool].sort((a, b) => along(a)[0] - along(b)[0]).at(nth > 0 ? nth - 1 : nth);
    return there === undefined ? options : { found: targets([there.ref], "place") };
  }

  /** What is called this. Every word has to be answered: a word left over may be the one that says it is about something else. */
  function called({ named, count }: TurnReference): ReferenceOutcome {
    const among = [...new Set([...whole.map((thing) => thing.ref as string), ...beyond])].filter((ref) => !used.has(ref));
    // By what it is called and what kind of thing it is. What it says inside is not its name.
    const nameOf = (ref: string): RecallCandidate => {
      const { look, title, name, summary, usedAt } = spokenOf(ref);
      return { itemId: ref, look, title, name: name ?? (title === null ? summary : null), groupTitle: null, summary: null, conversationTitle: null, usedAt };
    };
    const matches = recallSceneItems(named, among.map(nameOf)).filter((match) => match.coverage === 1 && callsIt(named, nameOf(match.itemId)));
    if (matches.length === 0) return COLOURED.test(foldRecallText(named)) ? { options: [] } : { unknown: true };
    const exactly = matches.filter(({ itemId }) => [spokenOf(itemId).title, spokenOf(itemId).name].some((own) => own !== null && foldRecallText(own) === foldRecallText(named)));
    // Only a kind of thing, "bảng": each of that kind is one, whatever they are called.
    const onlyKind = readRecallQuery(named).terms.every((term) => term.looks.length > 0);
    const best = Math.max(...matches.map((match) => match.score));
    const fits = new Set((exactly.length > 0 ? exactly : onlyKind ? matches : matches.filter((match) => match.score === best)).map((match) => match.itemId));
    const refs = among.filter((ref) => fits.has(ref));
    if (count === null || refs.length === count) return { found: targets(refs, "named") };
    return { options: refs.length > OPTIONS_MAX ? [] : targets(refs, "named") };
  }

  function placed(reference: TurnReference): ReferenceOutcome {
    const { place, count, named, part, corner, near } = reference;
    if (near !== undefined) return besideIt(reference, near);
    if (reference.nth !== undefined || reference.size !== undefined) return inOrder(reference);
    const among = part === null ? whole : snapshot.things.filter((thing) => thing.kind === part);
    const fits = fitting(named, among.map((thing) => thing.ref));
    if (fits?.length === 0 || (part !== null && among.length === 0)) return { unknown: true };
    const pool = among.filter((thing) => fits === undefined || fits.includes(thing.ref));
    if (pool.length === 0) return { options: [] };
    const there = place === "middle" ? inTheMiddle(pool) : corner !== undefined ? inTheCorner(pool, place ?? "top", corner) : atTheEdge(pool, place ?? "left", count);
    const refs = there.map((thing) => thing.ref as string);
    if (count === null || refs.length === count) return { found: targets(refs, "place") };
    if (refs.length > count) {
      // Two stand on the left. What was pressed, chosen or open says which, when it says exactly as many as were asked for.
      if (lost) return { uncertain: true, options: targets(refs.slice(0, OPTIONS_MAX), "place") };
      for (const [why, held] of [["pressed", presses] as const, ...strength]) {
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

  function one(reference: TurnReference): ReferenceOutcome {
    if (reference.by === "this") return reference.away === undefined ? pointedAt(reference) : elsewhere(reference);
    return reference.by === "place" ? placed(reference) : reference.by === "name" ? called(reference) : earlier(reference);
  }

  return references.map((reference) => {
    const outcome = one(reference);
    if ("found" in outcome) for (const { ref } of outcome.found) used.add(ref);
    return outcome;
  });
}

type Span = readonly [start: number, end: number];
/** How much of the narrower one the two share. */
const shared = (a: Span, b: Span): number => (Math.min(a[1], b[1]) - Math.max(a[0], b[0])) / Math.max(1, Math.min(a[1] - a[0], b[1] - b[0]));

const columnSpan = ({ rect }: TurnThing): Span => [rect.x, rect.x + rect.width];
const rowSpan = ({ rect }: TurnThing): Span => [rect.y, rect.y + rect.height];

/** The nearest one on that side of `seen` that stands level with it, with any other that is as near. */
function nextTo(pool: readonly TurnThing[], seen: TurnThing, side: "left" | "right" | "top" | "bottom"): TurnThing[] {
  const [along, level] = side === "left" || side === "right" ? [columnSpan, rowSpan] : [rowSpan, columnSpan];
  const away = (thing: TurnThing): number => (side === "right" || side === "bottom" ? along(thing)[0] - along(seen)[1] : along(seen)[0] - along(thing)[1]);
  // Two that touch or overlap a little still stand beside each other.
  const slack = -0.5 * Math.min(along(seen)[1] - along(seen)[0], ...pool.map((thing) => along(thing)[1] - along(thing)[0]));
  const there = pool.filter((thing) => shared(level(thing), level(seen)) > 0.2 && away(thing) > slack).sort((a, b) => away(a) - away(b));
  const [first] = there;
  if (first === undefined) return [];
  return there.filter((thing) => away(thing) - away(first) <= 0.25 * (along(first)[1] - along(first)[0]));
}

/** The one in that corner: furthest along both edges. Where the two disagree about which that is, both are it. */
function inTheCorner(pool: readonly TurnThing[], place: TurnReference["place"], corner: "left" | "right"): TurnThing[] {
  const down = place === "bottom" ? "bottom" : "top";
  return [...new Set([...atTheEdge(atTheEdge(pool, down, 1), corner, 1), ...atTheEdge(atTheEdge(pool, corner, 1), down, 1)])];
}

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
