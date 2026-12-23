import { readFileSync } from "node:fs";

import { BENCHMARK_TERM_KINDS, type BenchmarkTermKind } from "../../../packages/voice-adapters/src/transcription-metrics.ts";
import { parseCorpus, type BenchmarkCorpus } from "../../../packages/voice-adapters/src/transcription-benchmark.ts";
import { RecordError } from "../record.ts";
import { SCENARIOS } from "../scenarios.ts";

/**
 * What is read aloud, by whom, and where each recording goes.
 *
 * The sentences come from the twenty workspace scenarios. Speakers are codes: nobody's name is asked for, and a plan
 * that carries one is refused. One group of speakers is for tuning; the other is only listened to when the numbers are
 * taken, so that nothing was fitted to the voices it is judged on.
 */
export const LANGUAGES = ["vi", "mixed", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

/** What a good answer to the sentence is: something done, words, one question back, or nothing at all. */
export const WANTS = ["done", "answer", "ask", "nothing"] as const;
export type Wants = (typeof WANTS)[number];

export interface Target {
  /** The words that have to arrive exactly for the request to mean what was said. */
  text: string;
  /** `word` is an ordinary word or number, where the case does not matter. */
  kind: BenchmarkTermKind | "word";
  /** Other spellings of the same thing, such as a digit for a number. */
  also?: readonly string[];
}

export interface Utterance {
  id: string;
  scenario: string;
  language: Language;
  wants: Wants;
  say: string;
  targets: readonly Target[];
}

export interface Script {
  context: BenchmarkCorpus["context"];
  utterances: readonly Utterance[];
}

export const ACCENTS = ["north", "central", "south", "english"] as const;
export type Accent = (typeof ACCENTS)[number];
export const SETS = ["tuning", "held-out"] as const;
export type SpeakerSet = (typeof SETS)[number];

export interface Speaker {
  code: string;
  accent: Accent;
  set: SpeakerSet;
}

/** `playback`: recorded while Clark was talking through a loudspeaker. */
export const CONDITIONS = ["quiet", "noise", "playback"] as const;
export type Condition = (typeof CONDITIONS)[number];

export interface Take {
  id: string;
  speaker: string;
  utterance: string;
  condition: Condition;
  /** Below the folder of the recordings: PCM16, 16 kHz, mono. */
  wav: string;
}

export const RECORDINGS_VERSION = "clarkcant.speech-recordings/1";
export interface Recordings {
  version: typeof RECORDINGS_VERSION;
  /** True when the audio was made by a machine. Whatever is scored from it says so. */
  synthetic: boolean;
  speakers: Speaker[];
  takes: Take[];
}

const refuse = (message: string): never => {
  throw new RecordError(message);
};
type Fields = Record<string, unknown>;
// SAFETY: a non-null object that is not an array has string keys; every value is read as unknown.
const fields = (value: unknown, where: string): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(`${where} is not an object`);
const list = (value: unknown, where: string): unknown[] => (Array.isArray(value) ? value : refuse(`${where} is not a list`));
const text = (value: unknown, where: string): string => (typeof value === "string" && value !== "" ? value : refuse(`${where} is missing`));
const one = <const T extends string>(value: unknown, allowed: readonly T[], where: string): T =>
  allowed.find((entry) => entry === value) ?? refuse(`${where} is not one of ${allowed.join(", ")}`);
const unique = (ids: readonly string[], what: string): void => {
  const again = ids.find((id, index) => ids.indexOf(id) !== index);
  if (again !== undefined) refuse(`${what} ${again} is there twice`);
};

export function parseScript(value: unknown): Script {
  const from = fields(value, "the script");
  // The vocabulary is checked by the benchmark that uses it.
  const { context } = parseCorpus({ version: 1, context: from.context, utterances: [] });
  const utterances = list(from.utterances, "utterances").map((entry): Utterance => {
    const item = fields(entry, "an utterance");
    const id = text(item.id, "an utterance's id");
    const scenario = text(item.scenario, `${id}: scenario`);
    if (!SCENARIOS.some((known) => known.id === scenario)) refuse(`${id}: there is no scenario ${scenario}`);
    const say = text(item.say, `${id}: say`);
    return {
      id, scenario, say,
      language: one(item.language, LANGUAGES, `${id}: language`),
      wants: one(item.wants, WANTS, `${id}: wants`),
      targets: list(item.targets, `${id}: targets`).map((raw): Target => {
        const target = fields(raw, `${id}: a target`);
        const words = text(target.text, `${id}: a target's text`);
        if (!say.toLowerCase().includes(words.toLowerCase())) refuse(`${id}: “${words}” is not in the sentence`);
        const also = target.also === undefined ? [] : list(target.also, `${id}: also`).map((spelling) => text(spelling, `${id}: also`));
        return { text: words, kind: one(target.kind, [...BENCHMARK_TERM_KINDS, "word"], `${id}: a target's kind`), ...(also.length === 0 ? {} : { also }) };
      }),
    };
  });
  unique(utterances.map(({ id }) => id), "The utterance");
  return { context, utterances };
}

export const readScript = (): Script =>
  parseScript(JSON.parse(readFileSync(new URL("./utterances.json", import.meta.url), "utf8")));

/** Twelve speakers: three accents of Vietnamese and English, each with two voices to tune on and one held back. */
export const TWELVE: readonly Speaker[] = ACCENTS.flatMap((accent, group) =>
  (["tuning", "tuning", "held-out"] as const).map((set, index): Speaker =>
    ({ code: `S${String(group * 3 + index + 1).padStart(2, "0")}`, accent, set })));

export function parseSpeakers(value: unknown): Speaker[] {
  const speakers = list(value, "speakers").map((entry): Speaker => {
    const from = fields(entry, "a speaker");
    const code = typeof from.code === "string" && /^S\d{2,3}$/u.test(from.code) ? from.code
      : refuse("A speaker is a code such as S07. Keep the list of who that is on paper, away from the recordings.");
    // Anything else in the entry could say who it is.
    const more = Object.keys(from).filter((key) => !["code", "accent", "set"].includes(key));
    if (more.length > 0) refuse(`${code}: only a code, an accent and a set are kept, not ${more.join(", ")}`);
    return { code, accent: one(from.accent, ACCENTS, `${code}: accent`), set: one(from.set, SETS, `${code}: set`) };
  });
  unique(speakers.map(({ code }) => code), "The speaker");
  for (const accent of new Set(speakers.map((speaker) => speaker.accent))) {
    for (const set of SETS) {
      if (!speakers.some((speaker) => speaker.accent === accent && speaker.set === set)) refuse(`No ${set} speaker with the accent “${accent}”`);
    }
  }
  return speakers;
}

const reads = (speaker: Speaker, utterance: Utterance): boolean => (speaker.accent === "english") === (utterance.language === "en");
const conditionOf = (index: number): Condition => (index % 5 === 2 ? "playback" : index % 5 === 4 ? "noise" : "quiet");

/**
 * Who reads what. Within a set every sentence is dealt out so that each is read at least once by a tuning and once by
 * a held-out speaker, and nobody reads more than their share, except in English, where every speaker reads them all.
 */
export function planRecordings(script: Script, speakers: readonly Speaker[] = TWELVE): Recordings {
  const takes = speakers.flatMap((speaker) => {
    const group = speakers.filter(({ set, accent }) => set === speaker.set && (accent === "english") === (speaker.accent === "english"));
    const turn = group.indexOf(speaker);
    // Six tuning speakers share the sentences three ways, so each is heard in two accents.
    const shares = speaker.accent === "english" ? 1 : Math.min(group.length, 3);
    const mine = script.utterances.filter((utterance) => reads(speaker, utterance)).filter((_, index) => index % shares === turn % shares);
    return mine.map((utterance, index): Take => ({
      id: `${speaker.code}-${utterance.id}`, speaker: speaker.code, utterance: utterance.id,
      condition: conditionOf(index + turn), wav: `${speaker.code}/${utterance.id}.wav`,
    }));
  });
  return { version: RECORDINGS_VERSION, synthetic: false, speakers: [...speakers], takes };
}

export function parseRecordings(value: unknown, script: Script): Recordings {
  const from = fields(value, "the list of recordings");
  if (from.version !== RECORDINGS_VERSION) refuse(`the list of recordings is not ${RECORDINGS_VERSION}`);
  const synthetic = typeof from.synthetic === "boolean" ? from.synthetic : refuse("The list has to say whether the audio was made by a machine.");
  const speakers = parseSpeakers(from.speakers);
  const takes = list(from.takes, "takes").map((entry): Take => {
    const take = fields(entry, "a take");
    const id = text(take.id, "a take's id");
    const speaker = text(take.speaker, `${id}: speaker`);
    const utterance = text(take.utterance, `${id}: utterance`);
    const wav = text(take.wav, `${id}: wav`);
    if (!speakers.some(({ code }) => code === speaker)) refuse(`${id}: there is no speaker ${speaker}`);
    if (!script.utterances.some((known) => known.id === utterance)) refuse(`${id}: there is no utterance ${utterance}`);
    if (wav.startsWith("/") || /^[a-z]:/iu.test(wav) || wav.split(/[\\/]/u).includes("..")) refuse(`${id}: the recording is outside the folder`);
    return { id, speaker, utterance, wav, condition: one(take.condition, CONDITIONS, `${id}: condition`) };
  });
  unique(takes.map(({ id }) => id), "The take");
  return { version: RECORDINGS_VERSION, synthetic, speakers, takes };
}

const HOW: Record<Condition, string> = {
  quiet: "",
  noise: "  [with the noise of the room / để nguyên tiếng ồn xung quanh]",
  playback: "  [while Clark is talking through the loudspeaker / trong lúc loa đang phát tiếng Clark]",
};

/** What one speaker holds in their hands. The sentences they should not think about are not marked. */
export function sheetOf(speaker: Speaker, recordings: Recordings, script: Script): string {
  const lines = recordings.takes.filter((take) => take.speaker === speaker.code).map((take, index) => {
    const { say } = script.utterances.find(({ id }) => id === take.utterance)!;
    return `${String(index + 1)}. ${say}${HOW[take.condition]}\n   ${take.wav}`;
  });
  return [
    `Speaker ${speaker.code}`,
    "",
    "Say each line the way you would say it to somebody who works with you. Do not act it out, and do not slow down.",
    "Nói từng câu như đang nói với người làm chung. Không cần diễn, không cần nói chậm lại.",
    "If you stumble, say the whole line again and keep only the last one. / Nếu vấp, nói lại cả câu và chỉ giữ lần cuối.",
    "Each recording is one WAV file: PCM, 16 bit, 16 kHz, one channel, saved under the name below the line.",
    "",
    ...lines,
    "",
  ].join("\n");
}
