import {
  TURN_SCENE_LIMITS,
  TURN_SCENE_VERSION,
  mayAskCanvas,
  mayMeanScreen,
  readCaptureWords,
  readTurnRequests,
  readTurnWords,
  turnSceneFromPageSchema,
  turnSceneOfferSchema,
  type TurnCaptureRefusal,
  type TurnCaptureWords,
  type TurnPress,
  type TurnSnapshot,
  type TurnTargets,
} from "@clarkcant/contracts";
import type { VoiceActivity } from "@clarkcant/voice-adapters";

import { mayNameNumbers } from "../lens-turn.ts";
import { PressTimeline, SAMPLES_PER_MS } from "../press-timeline.ts";
import { targetAsked } from "./questions.ts";
import type { TurnEvidence } from "./resolve.ts";

/**
 * What was on the screen as each spoken sentence began, and what was pressed while it was said.
 *
 * The moment comes from the audio: when the recognizer hears speech start, the page is asked what it was showing at that
 * sample, and the answer is kept for the one sentence that begins there. It is all in memory. It is given out once, and
 * dropped when the microphone is muted, the session ends or a minute passes, so nothing said again can use it again.
 */

/** The page answers from memory, so this only has to outlast a slow connection. */
const ANSWER_MS = 1_200;
/** Reading and uploading pictures takes longer than looking something up. */
const CAPTURES_MS = 20_000;
const KEPT_MS = 60_000;
const MAX_MOMENTS = 8;
/** A finger often lands as the last word ends. */
const GRACE = 600 * SAMPLES_PER_MS;
/** A start older than this was counted from another beginning: the recognizer's stream was opened again. */
const OLDEST_START = 8_000 * SAMPLES_PER_MS;
/** Noise that never became words is not part of a sentence begun this long after it. */
const STALE_NOISE = 5_000 * SAMPLES_PER_MS;

export interface SpokenMoment {
  turn: number;
  /** Where in the audio speech began and ended, as far as is known. */
  start: number | null;
  end: number | null;
  at: number;
  claimed: boolean;
  /** Its last words are in, so whatever starts now is another sentence. */
  closed: boolean;
  /** Speech stopped and began again before this sentence's words were final. Which of the two a later press is for is not known. */
  continued: boolean;
  snapshot: TurnSnapshot | null | undefined;
  /** Other possible starts before the first words arrived. Their snapshots can still be on the way. */
  earlier?: readonly SpokenMoment[];
  /** An unclaimed start fell out of the buffer before the first words arrived. */
  missingStart?: true;
}
interface Pressed {
  ref: string;
  label: string;
  since: number;
  through: number;
}
interface Waiting {
  settle: (value: unknown) => void;
}

export class VoiceTurnScene {
  readonly #clientId: string;
  readonly #send: (frame: Record<string, unknown>) => boolean;
  readonly #timeline = new PressTimeline();
  readonly #waiting = new Map<string, Waiting>();
  #moments: SpokenMoment[] = [];
  #pressed: Pressed[] = [];
  /** Where in the audio a press went missing, came out of order or could not be placed. */
  #lost: Pick<Pressed, "since" | "through">[] = [];
  #turn = 0;
  #marked = false;

  private constructor(clientId: string, send: (frame: Record<string, unknown>) => boolean) {
    this.#clientId = clientId;
    this.#send = send;
  }

  /** `undefined` for a page that did not offer this, so nothing is ever asked of an older one. */
  static open(offer: unknown, send: (frame: Record<string, unknown>) => boolean): VoiceTurnScene | undefined {
    const parsed = turnSceneOfferSchema.safeParse(offer);
    return parsed.success ? new VoiceTurnScene(parsed.data.clientId, send) : undefined;
  }

  audio(bytes: number): void {
    this.#timeline.audio(bytes);
  }

  activity(event: VoiceActivity): void {
    if (event.kind === "invalid") return;
    const { through } = this.#timeline;
    const sample = Number.isSafeInteger(event.sample) && event.sample >= 0 && event.sample <= through && through - event.sample <= OLDEST_START ? event.sample : null;
    if (event.kind === "end") {
      const open = this.#moments.findLast((moment) => moment.end === null);
      if (open !== undefined) open.end = sample ?? through;
      return;
    }
    const claimed = this.#moments.findLast((moment) => moment.claimed && !moment.closed);
    // The first words can be written down before the recognizer says that speech began. It is the same sentence.
    if (claimed?.start === null && claimed.end === null && !claimed.continued) {
      if (sample === null) return;
      // The reply to the untimed request may still arrive. It cannot answer the timed request.
      claimed.turn = ++this.#turn;
      claimed.start = sample;
      claimed.snapshot = undefined;
      this.#ask(claimed);
      return;
    }
    if (claimed !== undefined) claimed.continued = true;
    this.#moments = this.#moments.filter((moment) => moment.claimed || moment.end === null || sample === null || sample - moment.end <= STALE_NOISE);
    this.#ask(this.#begin(sample));
  }

  #begin(start: number | null): SpokenMoment {
    const now = performance.now();
    this.#moments = this.#moments.filter((moment) => now - moment.at <= KEPT_MS);
    this.#turn += 1;
    const moment: SpokenMoment = { turn: this.#turn, start, end: null, at: now, claimed: false, closed: false, continued: false, snapshot: undefined };
    this.#moments.push(moment);
    if (this.#moments.length > MAX_MOMENTS && this.#moments.shift()?.claimed === false) moment.missingStart = true;
    return moment;
  }

  #ask(moment: SpokenMoment): void {
    this.#send({ type: "turn-scene-ask", version: TURN_SCENE_VERSION, turn: moment.turn, sample: moment.start });
  }

  /** The first words of a sentence were heard: the moment it began is this sentence's and no other's. */
  claim(): SpokenMoment {
    for (const moment of this.#moments) if (moment.claimed) this.close(moment);
    const free = this.#moments.filter((moment) => !moment.claimed);
    const last = free.at(-1);
    if (last === undefined) {
      const moment = this.#begin(null);
      moment.claimed = true;
      this.#ask(moment);
      return moment;
    }
    // Keep every start paired with its own screen. A pause and background noise can sound alike.
    if (free.length > 1) last.earlier = free.slice(0, -1);
    this.#moments = this.#moments.filter((moment) => moment === last || moment.claimed);
    last.claimed = true;
    return last;
  }

  /** The sentence is final. A press from here on is for the next one, even when nobody reported that speech ended. */
  close(moment: SpokenMoment): void {
    if (moment.closed) return;
    moment.closed = true;
    moment.end ??= this.#timeline.through;
  }

  /** The sentence points at nothing, so what was on the screen is forgotten. */
  release(moment: SpokenMoment): void {
    this.#moments = this.#moments.filter((entry) => entry !== moment);
  }

  /** A frame from the page. `true` when it was one of these, whatever became of it. */
  frame(control: Record<string, unknown> | undefined): boolean {
    const type = control?.["type"];
    if (typeof type !== "string" || !["turn-scene", "turn-press", "turn-presses-sent", "turn-captures"].includes(type)) return false;
    const parsed = turnSceneFromPageSchema.safeParse(control);
    if (!parsed.success) {
      // A press that cannot be read still happened.
      if (type === "turn-press") this.#lose(this.#timeline.through);
      return true;
    }
    const message = parsed.data;
    if (message.type === "turn-press") this.#press(message);
    else if (message.type === "turn-scene") {
      const moment = this.#moments.flatMap((entry) => [...(entry.earlier ?? []), entry]).find((entry) => entry.turn === message.turn);
      // Another window's screen is not what this person was looking at.
      if (moment !== undefined && moment.snapshot === undefined) moment.snapshot = message.snapshot?.clientId === this.#clientId ? message.snapshot : null;
      this.#answer(`scene:${String(message.turn)}`, true);
    } else if (message.type === "turn-presses-sent") this.#answer(`presses:${String(message.turn)}`, message.sequence);
    else this.#answer(`captures:${String(message.turn)}`, message);
    return true;
  }

  #press(press: TurnPress): void {
    if (press.clientId !== this.#clientId) return;
    const { sequence, since, through, ref, label } = press;
    const now = this.#timeline.through;
    if (since === null || through === null || !this.#timeline.follows({ sequence, since, through })) {
      const from = Math.min(since ?? now, now);
      this.#lose(from, through !== null && through >= from && through <= now ? through : now);
      if (sequence > this.#timeline.sequence) this.#timeline.take({ sequence, since: from });
      return;
    }
    this.#timeline.take({ sequence, since });
    this.#pressed.push({ ref, label, since, through });
    if (this.#pressed.length > TURN_SCENE_LIMITS.presses) {
      const dropped = this.#pressed.shift();
      if (dropped !== undefined) this.#lose(dropped.since, dropped.through);
    }
  }

  #lose(since: number, through = since): void {
    this.#lost.push({ since, through });
    if (this.#lost.length <= TURN_SCENE_LIMITS.presses) return;
    // Keep the uncertainty even if too many presses were lost to keep every interval.
    const dropped = this.#lost.shift();
    const first = this.#lost[0];
    if (dropped !== undefined && first !== undefined) {
      first.since = Math.min(first.since, dropped.since);
      first.through = Math.max(first.through, dropped.through);
    }
  }

  #answer(key: string, value: unknown): void {
    this.#waiting.get(key)?.settle(value);
  }

  #wait<T>(key: string, ms: number): Promise<T | undefined> {
    return new Promise((resolve) => {
      const done = (value: unknown): void => {
        clearTimeout(timer);
        this.#waiting.delete(key);
        // SAFETY: each key is settled only by the frame it is named after, whose schema has been checked.
        resolve(value as T | undefined);
      };
      const timer = setTimeout(done, ms, undefined);
      this.#waiting.set(key, { settle: done });
    });
  }

  /**
   * What there is to go by once a sentence is final. Given once: asked again for the same sentence, there is nothing.
   * A press the page has sent is always here first, because it says how many it sent on the same connection.
   */
  async settle(moment: SpokenMoment, text: string): Promise<TurnEvidence | undefined> {
    if (!this.#moments.includes(moment)) return undefined;
    const pointed = (readTurnWords(text) ?? readTurnRequests(text)[0])?.references.filter((reference) => reference.by === "this") ?? [];
    const asked = pointed.reduce((sum, reference) => sum + (reference.count ?? 1), 0);
    const starts = [...(moment.earlier ?? []), moment];
    await Promise.all(starts.filter((entry) => entry.snapshot === undefined).map((entry) => this.#wait(`scene:${String(entry.turn)}`, ANSWER_MS)));
    if (!this.#moments.includes(moment)) return undefined;
    const sent = this.#send({ type: "turn-presses-ask", version: TURN_SCENE_VERSION, turn: moment.turn }) ? await this.#wait<number>(`presses:${String(moment.turn)}`, ANSWER_MS) : undefined;
    // Muted, ended or already answered while waiting.
    if (!this.#moments.includes(moment)) return undefined;
    this.release(moment);
    const first = starts.find((entry) => entry.snapshot != null);
    if (first?.snapshot == null) return undefined;
    const sinceStart = (entry: SpokenMoment): number => entry.start ?? Math.max(0, this.#timeline.through - OLDEST_START);
    const from = Math.min(...starts.map(sinceStart));
    this.close(moment);
    const to = (moment.end ?? 0) + GRACE;
    const since = this.#pressed.filter((press) => press.through >= from);
    let joined = since.filter((press) => press.since <= to);
    const later = since.filter((press) => press.since > to);
    let lost = sent !== this.#timeline.sequence || this.#lost.some((press) => press.through >= from && press.since <= to);
    if (moment.continued && later.length > 0 && asked > joined.length) {
      // They paused and went on, or finished and began something else. Only a count that comes out exactly says which.
      if (joined.length > 0 && joined.length + later.length === asked) joined = since;
      else lost = true;
    }
    const used = new Set(joined);
    this.#pressed = this.#pressed.filter((press) => press.through >= from && !used.has(press));
    this.#lost = this.#lost.filter((press) => press.through > to);
    const pressesFor = (entry: SpokenMoment) => joined.filter((press) => press.through >= sinceStart(entry)).map(({ ref, label }) => ({ ref, label }));
    const evidence: TurnEvidence = { snapshot: first.snapshot, pressed: pressesFor(first), lost };
    const alternatives = starts.filter((entry) => entry !== first).map((entry) => entry.snapshot == null ? undefined : { snapshot: entry.snapshot, pressed: pressesFor(entry), lost });
    if (starts.some((entry) => entry.missingStart)) alternatives.push(undefined);
    if (alternatives.length > 0) evidence.alternatives = alternatives;
    return evidence;
  }

  /** The newest pictures in the folder the person allowed, by the page that can reach it. */
  async captures(turn: number, { count, about }: TurnCaptureWords): Promise<{ attachmentIds: string[]; refused: TurnCaptureRefusal | null }> {
    const asked = this.#send({ type: "turn-captures-ask", version: TURN_SCENE_VERSION, turn, count, ...(about !== undefined && { about }) });
    const answer = asked ? await this.#wait<{ attachmentIds: string[]; refused: TurnCaptureRefusal | null }>(`captures:${String(turn)}`, CAPTURES_MS) : undefined;
    if (answer === undefined) return { attachmentIds: [], refused: "failed" };
    return answer.refused === null && answer.attachmentIds.length === 0 ? { attachmentIds: [], refused: "none" } : answer;
  }

  /** What was understood, for the screen to show. The marks go when a sentence points at nothing. */
  show(turn: number, marks: Pick<TurnTargets, "state" | "targets">): void {
    if (marks.state === "none" && !this.#marked) return;
    this.#marked = marks.state !== "none";
    this.#send({ type: "turn-targets", version: TURN_SCENE_VERSION, turn, state: marks.state, targets: marks.targets.slice(0, TURN_SCENE_LIMITS.targets) });
  }

  /** Muted, cancelled or ended: nothing that was seen or pressed is used after this. */
  drop(): void {
    this.#moments = [];
    this.#pressed = [];
    this.#lost = [];
    for (const { settle } of [...this.#waiting.values()]) settle(undefined);
  }
}

/** One spoken sentence and what is known about what it points at. */
export interface SpokenTurn {
  moment: SpokenMoment;
  evidence?: TurnEvidence | undefined;
  /** Why "the pictures I just took" could not be read. */
  captures?: TurnCaptureRefusal | null;
  /** Files that may be those pictures, to be asked about and not used before that. */
  candidates?: string[];
}

/**
 * Asks the page what a finished sentence needs and nothing for one that points at nothing. Comes back with the pictures
 * it was about, when it was about pictures just taken and `files` says it may bring some.
 */
export async function settleSpokenTurn(scene: VoiceTurnScene, spoken: SpokenTurn, about: { text: string; conversationId: string; files: boolean }): Promise<string[] | undefined> {
  const { moment } = spoken;
  const { text, conversationId } = about;
  const numbered = [moment, ...(moment.earlier ?? [])].some((entry) => entry.snapshot === undefined ? mayNameNumbers(text) : entry.snapshot?.lens !== undefined);
  if (numbered || mayMeanScreen(text) || mayAskCanvas(text) || targetAsked(conversationId, Date.now())) spoken.evidence = await scene.settle(moment, text);
  else scene.release(moment);
  const pictures = about.files ? readCaptureWords(text) : undefined;
  if (pictures === undefined) return undefined;
  const { attachmentIds, refused } = await scene.captures(moment.turn, pictures);
  spoken.captures = refused;
  if (refused === "unsure") spoken.candidates = attachmentIds;
  return refused === null ? attachmentIds : undefined;
}
