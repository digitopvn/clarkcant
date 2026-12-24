import { benchmarkRecognizer, type BenchmarkCorpus } from "../../../packages/voice-adapters/src/transcription-benchmark.ts";
import { termPreserved } from "../../../packages/voice-adapters/src/transcription-metrics.ts";
import { type SpeechSummary } from "../summary.ts";
import { ACCENTS, CONDITIONS, LANGUAGES, type Recordings, type Script, type Speaker, type Take, type Target, type Utterance } from "./script.ts";
import { type Turn, type TurnLog } from "./turns.ts";

/**
 * Counts what became of the recordings, group by group.
 *
 * Every count names how many it is out of, and what is missing is counted as missing: a take nobody recorded, a turn
 * without an answer, a result nobody judged. Nothing here says whether the numbers are good enough. What the word error
 * rate means is owned by the transcription benchmark, which does that part.
 */
export const REPORT_VERSION = "clarkcant.speech-report/1";

/** How close the words were at one point on their way: as recognised, as corrected, and as the node went on with them. */
export interface Accuracy {
  stage: string;
  utterances: number;
  wordErrorRate: number;
  characterErrorRate: number;
  technicalTermErrorRate: number;
  /** Takes where a name from the session was heard and nobody said it. */
  heardButNotSaid: string[];
}

export interface Cohort {
  name: string;
  /** Who was recorded, and not who was meant to be. */
  speakers: number;
  planned: number;
  recorded: number;
  played: number;
  /** Of the words that have to arrive exactly, over every take that was played. */
  targets: { exact: number; total: number; missed: { take: string; target: string }[] };
  completion: { completed: number; judged: number; notJudged: number };
  wrongTargets: { wrong: number; judged: number };
  /** Takes that asked for nothing, or for one question back, and where the node did something. */
  actedUnasked: string[];
  answer: { medianMs: number | null; p95Ms: number | null; timed: number; withoutAnswer: number };
  accuracy: Accuracy[];
}

export interface SpeechReport extends SpeechSummary {
  version: typeof REPORT_VERSION;
  build: TurnLog["build"] | null;
  cohorts: Cohort[];
  notMeasured: string[];
}

export interface ScoreInput {
  script: Script;
  recordings: Recordings;
  /** The takes whose recording is there and could be read. */
  recorded: ReadonlySet<string>;
  turns?: TurnLog;
  /** What each recogniser wrote for each take, by the recogniser's name. */
  heard: ReadonlyMap<string, ReadonlyMap<string, string>>;
  endedAt: string;
}

/** The value at or above the given share of all values: with few values the 95th percentile is simply the slowest. */
export function nearestRank(values: readonly number[], share: number): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? null;
}

export function arrivedExactly(target: Target, words: string): boolean {
  const spellings = [target.text, ...(target.also ?? [])];
  return target.kind === "word"
    ? spellings.some((spelling) => termPreserved(spelling.toLowerCase(), words.toLowerCase(), "word"))
    : spellings.some((spelling) => termPreserved(spelling, words));
}

interface Played {
  take: Take;
  speaker: Speaker;
  utterance: Utterance;
  turn: Turn | undefined;
}

/** The words as the node went on with them, beside what the recognisers wrote. */
const NODE = "this node";

function accuracyOf(input: ScoreInput, group: readonly Played[]): Accuracy[] {
  const names = [...input.heard.keys()].filter((name) => group.some(({ take }) => input.heard.get(name)?.has(take.id)));
  const played = group.filter(({ turn }) => turn !== undefined);
  const corpus: BenchmarkCorpus = {
    version: 1, description: "", context: input.script.context,
    utterances: group.map(({ take, utterance, turn }) => ({
      id: take.id, categories: [utterance.language], reference: utterance.say,
      terms: utterance.targets.flatMap(({ text, kind }) => (kind === "word" ? [] : [{ text, kind }])),
      recognizers: {
        ...Object.fromEntries(names.flatMap((name) => {
          const words = input.heard.get(name)?.get(take.id);
          return words === undefined ? [] : [[name, words]];
        })),
        // A turn that kept nothing lost every word. Leaving it out would make the worst turn improve the score.
        ...(turn === undefined ? {} : { [NODE]: turn.kept ?? "" }),
      },
    })),
  };
  const stage = (name: string, score: { utterances: number; wer: number; cer: number; technicalTermErrorRate: number }, heardButNotSaid: string[]): Accuracy => ({
    stage: name, utterances: score.utterances, wordErrorRate: score.wer, characterErrorRate: score.cer,
    technicalTermErrorRate: score.technicalTermErrorRate, heardButNotSaid,
  });
  return [
    ...names.flatMap((name) => {
      const { raw, normalized, substitutions } = benchmarkRecognizer(corpus, name);
      return [stage(`${name}, as recognised`, raw, substitutions), stage(`${name}, with names corrected`, normalized, [])];
    }),
    ...(played.length === 0 ? [] : [benchmarkRecognizer(corpus, NODE)].map(({ raw, substitutions }) => stage(`${NODE}, as it went on with them`, raw, substitutions))),
  ];
}

function cohortOf(name: string, input: ScoreInput, group: readonly Played[]): Cohort {
  const played = group.filter((entry): entry is Played & { turn: Turn } => entry.turn !== undefined);
  const targets = played.flatMap(({ take, utterance, turn }) =>
    utterance.targets.map((target) => ({ take: take.id, target: target.text, exact: arrivedExactly(target, turn.kept ?? "") })));
  // Somebody who asks for nothing waits for no answer.
  const answered = played.filter(({ utterance }) => utterance.wants !== "nothing");
  const times = answered.flatMap(({ turn }) => (turn.answerMs === null ? [] : [turn.answerMs]));
  const judged = played.filter(({ turn }) => turn.completed !== null);
  const aimed = played.filter(({ turn }) => turn.wrongTarget !== null);
  return {
    name,
    speakers: new Set(group.filter(({ take }) => input.recorded.has(take.id)).map(({ speaker }) => speaker.code)).size,
    planned: group.length,
    recorded: group.filter(({ take }) => input.recorded.has(take.id)).length,
    played: played.length,
    targets: {
      exact: targets.filter(({ exact }) => exact).length, total: targets.length,
      missed: targets.filter(({ exact }) => !exact).map(({ take, target }) => ({ take, target })),
    },
    completion: { completed: judged.filter(({ turn }) => turn.completed).length, judged: judged.length, notJudged: played.length - judged.length },
    wrongTargets: { wrong: aimed.filter(({ turn }) => turn.wrongTarget).length, judged: aimed.length },
    actedUnasked: played.filter(({ utterance, turn }) => (utterance.wants === "nothing" || utterance.wants === "ask") && (turn.effects ?? 0) > 0).map(({ take }) => take.id),
    answer: { medianMs: nearestRank(times, 0.5), p95Ms: nearestRank(times, 0.95), timed: times.length, withoutAnswer: answered.length - times.length },
    accuracy: accuracyOf(input, group),
  };
}

const LANGUAGE_WORDS = { vi: "Vietnamese", mixed: "Vietnamese with English words", en: "English" } as const;
const ACCENT_WORDS = { north: "northern accent", central: "central accent", south: "southern accent", english: "English speakers" } as const;
const CONDITION_WORDS = { quiet: "quiet room", noise: "noisy room", playback: "over Clark's own voice" } as const;

export function scoreSpeech(input: ScoreInput): SpeechReport {
  // Somebody can withdraw, and their recordings are deleted then. A turn that outlived its recording counts for nothing.
  const kept = (input.turns?.turns ?? []).filter(({ take }) => input.recorded.has(take));
  const orphans = (input.turns?.turns.length ?? 0) - kept.length;
  const turns = new Map(kept.map((turn) => [turn.take, turn]));
  const all = input.recordings.takes.map((take): Played => ({
    take,
    speaker: input.recordings.speakers.find(({ code }) => code === take.speaker)!,
    utterance: input.script.utterances.find(({ id }) => id === take.utterance)!,
    turn: turns.get(take.id),
  }));
  const held = all.filter(({ speaker }) => speaker.set === "held-out");
  const cohorts = [
    { name: "held-out speakers", group: held },
    ...LANGUAGES.map((language) => ({ name: `held-out, ${LANGUAGE_WORDS[language]}`, group: held.filter(({ utterance }) => utterance.language === language) })),
    ...ACCENTS.map((accent) => ({ name: `held-out, ${ACCENT_WORDS[accent]}`, group: held.filter(({ speaker }) => speaker.accent === accent) })),
    ...CONDITIONS.map((condition) => ({ name: `held-out, ${CONDITION_WORDS[condition]}`, group: held.filter(({ take }) => take.condition === condition) })),
    { name: "speakers used for tuning, which does not count", group: all.filter(({ speaker }) => speaker.set === "tuning") },
  ].filter(({ group }) => group.length > 0).map(({ name, group }) => cohortOf(name, input, group));

  const spoken = all.filter(({ take }) => input.recorded.has(take.id));
  const total = cohorts[0]!;
  const notMeasured = [
    ...(total.recorded < total.planned ? [`${String(total.planned - total.recorded)} of ${String(total.planned)} held-out recordings are missing.`] : []),
    ...(input.turns === undefined ? ["No node was given these recordings, so there is no exact-target rate, no completion and no time."]
      : total.played < total.recorded ? [`${String(total.recorded - total.played)} held-out recordings were not played to a node.`] : []),
    ...(orphans === 0 ? [] : [`${String(orphans)} ${orphans === 1 ? "turn whose recording is not there was" : "turns whose recordings are not there were"} left out.`]),
    ...(input.heard.size === 0 ? ["No recogniser was named, so there is no word error rate before the node's own corrections."] : []),
    ...(total.completion.notJudged > 0 ? [`Nobody wrote down for ${String(total.completion.notJudged)} held-out turns whether the request was carried out.`] : []),
  ];
  return {
    version: REPORT_VERSION,
    synthetic: input.recordings.synthetic,
    build: input.turns?.build ?? null,
    utterances: new Set(spoken.map(({ take }) => take.utterance)).size,
    speakers: new Set(spoken.map(({ take }) => take.speaker)).size,
    endedAt: input.endedAt,
    lines: [...cohorts.map(lineOf), ...notMeasured],
    cohorts,
    notMeasured,
  };
}

const share = (part: number, whole: number): string => `${String(part)} of ${String(whole)}${whole === 0 ? "" : ` (${(100 * part / whole).toFixed(1)}%)`}`;
const seconds = (ms: number): string => `${(ms / 1_000).toFixed(2)} s`;

function lineOf({ name, speakers, recorded, planned, targets, completion, wrongTargets, actedUnasked, answer }: Cohort): string {
  return [
    // The consent form promises to ask before such a number is shown to anybody.
    `${name}: ${speakers === 1 ? "1 speaker, so these numbers are about one person" : `${String(speakers)} speakers`}, ${share(recorded, planned)} recorded`,
    `exact targets ${targets.total === 0 ? "not measured" : share(targets.exact, targets.total)}`,
    `carried out ${completion.judged === 0 ? "not judged" : `${share(completion.completed, completion.judged)}${completion.notJudged === 0 ? "" : `, ${String(completion.notJudged)} not judged`}`}`,
    `wrong target ${wrongTargets.judged === 0 ? "not judged" : share(wrongTargets.wrong, wrongTargets.judged)}`,
    ...(actedUnasked.length === 0 ? [] : [`acted without being asked ${String(actedUnasked.length)}`]),
    `useful answer ${answer.medianMs === null || answer.p95Ms === null ? "not measured"
      : `after ${seconds(answer.medianMs)} median and ${seconds(answer.p95Ms)} p95 over ${String(answer.timed)} turns`}${
      answer.withoutAnswer === 0 ? "" : `, ${String(answer.withoutAnswer)} without a timed answer`}`,
  ].join("; ");
}

/** What the project set out to reach, beside the numbers and never compared with them here. */
const AIMS = "Aimed for on held-out speakers: 95% exact targets, 90% carried out, and a useful answer within 1.5 s at p95. Whether that is met is for a person to decide.";

export function reportText(report: SpeechReport): string {
  const percent = (value: number): string => `${(100 * value).toFixed(1)}%`;
  const label = "MADE-UP AUDIO. These numbers check the scorer and say nothing about people.";
  const accuracy = report.cohorts.flatMap((cohort) => cohort.accuracy.map((stage) =>
    `  ${cohort.name} | ${stage.stage}: ${String(stage.utterances)} takes, words wrong ${percent(stage.wordErrorRate)}, characters wrong ${percent(stage.characterErrorRate)}, technical names wrong ${percent(stage.technicalTermErrorRate)}${
      stage.heardButNotSaid.length === 0 ? "" : `, a session name nobody said in ${stage.heardButNotSaid.join(", ")}`}`));
  const missed = report.cohorts[0]!.targets.missed.map(({ take, target }) => `  ${take}: ${target}`);
  return [
    ...(report.synthetic ? [label, ""] : []),
    `${String(report.utterances)} sentences by ${String(report.speakers)} speakers${report.build === null ? "" : `, node of ${report.build.commit.slice(0, 12)}${report.build.dirty ? " with uncommitted changes" : ""}`}.`,
    "", ...report.cohorts.map((cohort) => `- ${lineOf(cohort)}`),
    ...(accuracy.length === 0 ? [] : ["", "How close the words were:", ...accuracy]),
    ...(missed.length === 0 ? [] : ["", "Targets that did not arrive exactly (held-out):", ...missed]),
    ...(report.notMeasured.length === 0 ? [] : ["", "Not measured:", ...report.notMeasured.map((line) => `  ${line}`)]),
    "", AIMS, ...(report.synthetic ? ["", label] : []), "",
  ].join("\n");
}
