import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { AUDIO_RECOGNIZERS, recognizeRecording } from "../../../packages/voice-adapters/src/transcription-benchmark-audio.ts";
import { type BenchmarkCorpus } from "../../../packages/voice-adapters/src/transcription-benchmark.ts";
import { checkRecordings, pcmFromWav, runAudioRecognizers } from "../../../packages/voice-adapters/src/transcription-benchmark-cli.ts";
import { RecordError } from "../record.ts";
import { REPO_ROOT, buildIdentity } from "../store.ts";
import { type SpeechSummary } from "../summary.ts";
import { playTakes } from "./play.ts";
import { REPORT_VERSION, reportText, scoreSpeech, type SpeechReport } from "./score.ts";
import { SETS, TWELVE, parseRecordings, parseSpeakers, planRecordings, readScript, sheetOf, type Recordings, type Script, type Take } from "./script.ts";
import { parseTurns } from "./turns.ts";

export interface SpeechOptions {
  recordings: string | undefined;
  speakers: string | undefined;
  set: string | undefined;
  url: string | undefined;
  dataDir: string | undefined;
  turns: string | undefined;
  recognizers: readonly string[];
  /** Where reports are kept, with the records. */
  out: string;
  say: (text: string) => void;
}

const LIST = "recordings.json";
const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const keep = (file: string, value: unknown): void => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** What people said does not go into the repository, not even into a folder Git ignores. */
function privateFolder(given: string | undefined): string {
  if (given === undefined) throw new RecordError("Say where the recordings are: --recordings <folder>");
  const folder = resolve(given);
  const inside = relative(REPO_ROOT, folder);
  if (!inside.startsWith("..") && !isAbsolute(inside)) throw new RecordError("Keep the recordings in a private folder outside this repository.");
  return folder;
}

/** Prints who reads what. With a folder it also writes a sheet for each speaker and the list of recordings to fill. */
export function speechScript({ recordings, speakers, say }: SpeechOptions): number {
  const script = readScript();
  const plan = planRecordings(script, speakers === undefined ? TWELVE : parseSpeakers(json(resolve(speakers))));
  const many = (language: string): string => String(script.utterances.filter((utterance) => utterance.language === language).length);
  say(`${String(script.utterances.length)} sentences: ${many("vi")} Vietnamese, ${many("mixed")} Vietnamese with English words, ${many("en")} English.`);
  say(`${String(plan.takes.length)} recordings by ${String(plan.speakers.length)} speakers:`);
  for (const set of SETS) {
    say(`  ${set}: ${plan.speakers.filter((speaker) => speaker.set === set).map(({ code, accent }) =>
      `${code} (${accent}, ${String(plan.takes.filter((take) => take.speaker === code).length)})`).join(", ")}`);
  }
  say("Do not listen to a held-out speaker while anything is still being tuned.");
  if (recordings === undefined) {
    say("\nWrite the reading sheets with: pnpm evidence speech script --recordings <private folder>");
    return 0;
  }
  const folder = privateFolder(recordings);
  if (existsSync(join(folder, LIST))) throw new RecordError(`${LIST} is already in that folder; nothing was changed.`);
  mkdirSync(folder, { recursive: true });
  for (const speaker of plan.speakers) {
    mkdirSync(join(folder, speaker.code), { recursive: true });
    writeFileSync(join(folder, `${speaker.code}.txt`), sheetOf(speaker, plan, script));
  }
  keep(join(folder, LIST), plan);
  say(`\nThe sheets and ${LIST} are in ${folder}. Every speaker signs the consent form first: tools/evidence/speech/consent.en.md or consent.vi.md`);
  return 0;
}

interface Heard { take: Take; pcm: Uint8Array }

/** Every recording that is there, read and checked before anything is sent anywhere. */
function readRecordings(folder: string, script: Script): { recordings: Recordings; there: Heard[] } {
  const recordings = parseRecordings(json(join(folder, LIST)), script);
  const there = recordings.takes.flatMap((take): Heard[] => {
    const file = join(folder, take.wav);
    if (!existsSync(file)) return [];
    try {
      return [{ take, pcm: pcmFromWav(readFileSync(file)) }];
    } catch (cause) {
      throw new RecordError(`${take.wav}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  });
  if (there.length === 0) throw new RecordError("None of the recordings is in that folder yet.");
  return { recordings, there };
}

/** Plays the recordings to a running node, through whichever voice provider that node uses. */
export async function speechPlay(options: SpeechOptions): Promise<number> {
  const { url, dataDir, say } = options;
  const build = buildIdentity();
  const folder = privateFolder(options.recordings);
  const file = resolve(options.turns ?? join(folder, "turns.json"));
  privateFolder(dirname(file));
  if (existsSync(file)) throw new RecordError(`${file} is already there. Name another one with --turns.`);
  if (url === undefined || dataDir === undefined) throw new RecordError("Say which node to play to: --url <address> --data-dir <its folder>");
  if (options.set !== undefined && !SETS.some((set) => set === options.set)) throw new RecordError(`--set is ${SETS.join(" or ")}`);
  const { recordings, there } = readRecordings(folder, readScript());
  const wanted = options.set === undefined ? there
    : there.filter(({ take }) => recordings.speakers.find(({ code }) => code === take.speaker)?.set === options.set);
  if (wanted.length === 0) throw new RecordError(`None of the recordings of the ${String(options.set)} speakers is there yet.`);
  // SAFETY: the node writes this file; a missing token only means that the node refuses the session.
  const { localToken } = json(join(resolve(dataDir), "identity.json")) as { localToken: string };
  // Opens the node's database, which no other command here needs.
  const { readNode } = await import("../ledger-audit.ts");
  // A turn has a task of its own, which is how the node keeps it and not something it did.
  const effectsOf = (folderOfNode: string, conversationId: string): number =>
    readNode(folderOfNode).done.filter((done) => done.kind !== "other" && done.conversationId === conversationId).length;
  const log = await playTakes(wanted, {
    url, token: localToken, build, effects: (conversationId) => effectsOf(resolve(dataDir), conversationId),
    played: ({ take, answerMs, note }, index) =>
      say(`${String(index)}/${String(wanted.length)} ${take}: ${answerMs === null ? "no time" : `answered after ${String(answerMs)} ms`}${note === undefined ? "" : ` (${note})`}`),
  });
  keep(file, log);
  say(`\n${file}\nIt holds what people said, and so does the folder of the node that heard them: keep both private, and delete both with the recordings. Write true or false under "completed" and "wrongTarget" for each turn you watched, then score it.`);
  return 0;
}

export async function speechScore(options: SpeechOptions): Promise<number> {
  const { say, recognizers } = options;
  const folder = privateFolder(options.recordings);
  const script = readScript();
  const { recordings, there } = readRecordings(folder, script);
  const turns = options.turns === undefined ? undefined : parseTurns(json(resolve(options.turns)), recordings);

  const heard = new Map<string, Map<string, string>>();
  let failed = 0;
  if (recognizers.length > 0) {
    const unknown = recognizers.filter((id) => !Object.hasOwn(AUDIO_RECOGNIZERS, id));
    if (unknown.length > 0) throw new RecordError(`There is no recogniser ${unknown.join(", ")}. Known: ${Object.keys(AUDIO_RECOGNIZERS).join(", ")}`);
    const key = (process.env.GEMINI_API_KEY ?? "").trim();
    if (key === "") throw new RecordError("--recognizer sends the recordings to the provider, which needs GEMINI_API_KEY. Leave it out to score only what the node did.");
    const corpus: BenchmarkCorpus = {
      version: 1, description: "", context: script.context,
      utterances: there.map(({ take }) => ({ id: take.id, categories: [], reference: script.utterances.find(({ id }) => id === take.utterance)!.say, terms: [], recognizers: {} })),
    };
    const spoken = there.map(({ pcm }, index) => ({ utterance: corpus.utterances[index]!, pcm }));
    checkRecordings(recognizers, spoken, corpus);
    const failures = await runAudioRecognizers(recognizers, spoken, (id, pcm) => recognizeRecording(id, pcm, key, corpus), (line) => say(line.trimEnd()));
    failed = failures.length;
    for (const id of recognizers.filter((name) => !failures.some((failure) => failure.id === name))) {
      heard.set(id, new Map(corpus.utterances.map((utterance) => [utterance.id, utterance.recognizers[`${id}-audio`] ?? ""])));
    }
  }

  const report = scoreSpeech({
    script, recordings, recorded: new Set(there.map(({ take }) => take.id)), heard, endedAt: new Date().toISOString(),
    ...(turns === undefined ? {} : { turns }),
  });
  const reports = join(options.out, "speech");
  mkdirSync(reports, { recursive: true });
  const file = join(reports, `${report.endedAt.replace(/[^0-9TZ]/gu, "").toLowerCase()}${report.synthetic ? "-synthetic" : ""}.json`);
  keep(file, report);
  say(`${reportText(report)}\n${file}`);
  return failed === 0 ? 0 : 1;
}

/** The scored sets for the summary page, newest first. */
export function readSpeechReports(out: string): SpeechSummary[] {
  const folder = join(out, "speech");
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => {
    // SAFETY: only the version is trusted before it is checked, and only reports this tool wrote carry it.
    const report = json(join(folder, name)) as SpeechReport;
    if (report.version !== REPORT_VERSION) throw new RecordError(`${name} is not a report of recordings.`);
    return report;
  }).sort((a, b) => b.endedAt.localeCompare(a.endedAt));
}
