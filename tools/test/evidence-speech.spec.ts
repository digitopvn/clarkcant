import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startOwnNode } from "../../apps/web/e2e/own-node.ts";
import { readNode } from "../evidence/ledger-audit.ts";
import { SCENARIOS } from "../evidence/scenarios.ts";
import { readSpeechReports, speechPlay, speechScore, speechScript, type SpeechOptions } from "../evidence/speech/commands.ts";
import { playTakes } from "../evidence/speech/play.ts";
import { arrivedExactly, nearestRank, reportText, scoreSpeech, type ScoreInput } from "../evidence/speech/score.ts";
import {
  LANGUAGES, RECORDINGS_VERSION, TWELVE, parseRecordings, parseScript, parseSpeakers, planRecordings, readScript,
  type Recordings, type Script, type Take, type Utterance,
} from "../evidence/speech/script.ts";
import { TURNS_VERSION, parseTurns, type Turn } from "../evidence/speech/turns.ts";
import { REPO_ROOT } from "../evidence/store.ts";
import { removeTestDirectory } from "../test-cleanup.ts";

const BUILD = { commit: "a".repeat(40), dirty: false, app: "0.0.0" };
const script = readScript();

/** A tone with quiet after it: a sound to send, and nobody's voice. */
function tone(seconds = 0.8): Buffer {
  const samples = Math.round(16_000 * (seconds + 0.2));
  const pcm = Buffer.alloc(samples * 2);
  for (let at = 0; at < 16_000 * seconds; at += 1) pcm.writeInt16LE(Math.round(8_000 * Math.sin(at / 6)), at * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24);
  head.writeUInt32LE(32_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "clarkcant-speech-test-"));
});
afterEach(async () => {
  await removeTestDirectory(folder);
});

const options = (more: Partial<SpeechOptions> = {}, printed: string[] = []): SpeechOptions => ({
  recordings: join(folder, "recordings"), speakers: undefined, set: undefined, url: undefined, dataDir: undefined, turns: undefined,
  recognizers: [], out: join(folder, "out"), say: (text) => void printed.push(text), ...more,
});

describe("the sentences", () => {
  it("are at least two hundred, in Vietnamese, English and both at once, from every scenario", () => {
    expect(script.utterances.length).toBeGreaterThanOrEqual(200);
    for (const language of LANGUAGES) expect(script.utterances.filter((utterance) => utterance.language === language).length, language).toBeGreaterThanOrEqual(50);
    for (const { id } of SCENARIOS) expect(new Set(script.utterances.filter(({ scenario }) => scenario === id).map(({ language }) => language)).size, id).toBe(3);
    expect(new Set(script.utterances.map(({ say }) => say)).size).toBe(script.utterances.length);
    // Requests that need a question back, and words that are not for Clark at all, are in it on purpose.
    for (const wants of ["ask", "nothing"] as const) expect(script.utterances.filter((utterance) => utterance.wants === wants).length, wants).toBeGreaterThanOrEqual(5);
  });

  it("are refused when a target is not in its sentence or the scenario does not exist", () => {
    const [first] = script.utterances;
    const broken = (change: Partial<Utterance>): unknown => ({ context: script.context, utterances: [{ ...first!, ...change }] });
    expect(() => parseScript(broken({ targets: [{ text: "absent", kind: "word" }] }))).toThrow(/not in the sentence/u);
    expect(() => parseScript(broken({ scenario: "UX-77" }))).toThrow(/no scenario/u);
    expect(() => parseScript({ context: script.context, utterances: [first, first] })).toThrow(/there twice/u);
  });
});

describe("the speakers", () => {
  it("are split so that every sentence is also said by somebody nobody tuned on", () => {
    const plan = planRecordings(script);
    expect(plan.speakers).toHaveLength(12);
    const readBy = (set: string): Set<string> =>
      new Set(plan.takes.filter((take) => plan.speakers.find(({ code }) => code === take.speaker)?.set === set).map(({ utterance }) => utterance));
    for (const { id } of script.utterances) {
      expect(readBy("held-out").has(id), id).toBe(true);
      expect(readBy("tuning").has(id), id).toBe(true);
    }
    for (const condition of ["quiet", "noise", "playback"]) expect(plan.takes.some((take) => take.condition === condition), condition).toBe(true);
    expect(parseRecordings(JSON.parse(JSON.stringify(plan)), script)).toEqual(plan);
  });

  it("are codes, never a name, and never all used for tuning", () => {
    const [first, ...rest] = TWELVE;
    expect(() => parseSpeakers([{ ...first!, code: "Example Person" }, ...rest])).toThrow(/A speaker is a code/u);
    expect(() => parseSpeakers([{ ...first!, name: "Example Person" }, ...rest])).toThrow(/only a code/u);
    expect(() => parseSpeakers(TWELVE.map((speaker) => ({ ...speaker, set: "tuning" })))).toThrow(/No held-out speaker/u);
  });

  it("get a sheet each in a folder outside the repository, and nothing is written into it", () => {
    expect(() => speechScript(options({ recordings: join(REPO_ROOT, ".data", "recordings") }))).toThrow(/outside this repository/u);
    expect(speechScript(options())).toBe(0);
    const files = readdirSync(join(folder, "recordings")).filter((name) => name.endsWith(".txt"));
    expect(files).toHaveLength(12);
    const sheet = readFileSync(join(folder, "recordings", "S03.txt"), "utf8");
    expect(sheet).toContain("S03/ux01-vi-1.wav");
    expect(sheet).toContain("loudspeaker");
    expect(() => speechScript(options())).toThrow(/already in that folder/u);
  });
});

describe("the count", () => {
  const utterance = (id: string, more: Partial<Utterance> = {}): Utterance =>
    ({ id, scenario: "UX-03", language: "mixed", wants: "done", say: "mở nhánh dev, số ba", targets: [{ text: "dev", kind: "branch" }, { text: "số ba", kind: "word", also: ["số 3"] }], ...more });
  const small: Script = { context: script.context, utterances: [utterance("one"), utterance("two"), utterance("quiet", { wants: "nothing", say: "không phải nói với bạn", targets: [] })] };
  const take = (speaker: string, of: string): Take => ({ id: `${speaker}-${of}`, speaker, utterance: of, condition: "quiet", wav: `${speaker}/${of}.wav` });
  const recordings: Recordings = {
    version: RECORDINGS_VERSION, synthetic: true, speakers: [...TWELVE],
    takes: [take("S03", "one"), take("S03", "two"), take("S06", "one"), take("S06", "two"), take("S06", "quiet"), take("S01", "one")],
  };
  const turn = (id: string, more: Partial<Turn> = {}): Turn =>
    ({ take: id, kept: "Mở nhánh dev, số 3.", answerMs: 1_000, receiptMs: null, effects: 0, completed: null, wrongTarget: null, ...more });
  const input = (turns: Turn[], more: Partial<ScoreInput> = {}): ScoreInput => ({
    script: small, recordings, recorded: new Set(recordings.takes.map(({ id }) => id)), heard: new Map(),
    turns: { version: TURNS_VERSION, build: BUILD, turns }, endedAt: "2026-01-02T03:04:05.000Z", ...more,
  });

  it("takes a target only when it arrived exactly, in one of its spellings", () => {
    const branch = { text: "dev", kind: "branch" } as const;
    expect(arrivedExactly(branch, "mở nhánh dev.")).toBe(true);
    for (const near of ["mở nhánh develop", "mở nhánh Dev", "mở nhánh feat/dev", ""]) expect(arrivedExactly(branch, near), near).toBe(false);
    const third = { text: "số ba", kind: "word", also: ["số 3"] } as const;
    expect(arrivedExactly(third, "Số ba nhé")).toBe(true);
    expect(arrivedExactly(third, "mở số 3")).toBe(true);
    expect(arrivedExactly(third, "mở số 30")).toBe(false);
  });

  it("counts what is missing as missing, for each group, and leaves the tuning speakers out of the result", () => {
    const report = scoreSpeech(input([
      turn("S03-one", { completed: true, wrongTarget: false }),
      turn("S03-two", { kept: "mở nhánh develop, số ba", answerMs: 3_000, completed: false, wrongTarget: true }),
      turn("S06-one", { kept: null, answerMs: null }),
      turn("S06-quiet", { kept: "không phải nói với bạn", answerMs: null, effects: 1 }),
      turn("S01-one", { answerMs: 9_000, completed: true }),
    ]));
    const [all] = report.cohorts;
    expect(all).toMatchObject({
      name: "held-out speakers", speakers: 2, planned: 5, recorded: 5, played: 4,
      // Two targets each in three turns; the one that kept nothing lost both.
      targets: { exact: 3, total: 6 },
      completion: { completed: 1, judged: 2, notJudged: 2 },
      wrongTargets: { wrong: 1, judged: 2 },
      actedUnasked: ["S06-quiet"],
      answer: { medianMs: 1_000, p95Ms: 3_000, timed: 2, withoutAnswer: 1 },
    });
    expect(all!.targets.missed).toEqual([{ take: "S03-two", target: "dev" }, { take: "S06-one", target: "dev" }, { take: "S06-one", target: "số ba" }]);
    expect(report.cohorts.map(({ name, planned }) => [name, planned])).toEqual([
      ["held-out speakers", 5], ["held-out, Vietnamese with English words", 5], ["held-out, northern accent", 2], ["held-out, central accent", 3],
      ["held-out, quiet room", 5], ["speakers used for tuning, which does not count", 1],
    ]);
    expect(report.notMeasured.join(" ")).toMatch(/1 held-out recordings were not played.*No recogniser was named.*Nobody wrote down for 2/u);
  });

  it("leaves out the turns of somebody whose recordings were taken away, and says how many", () => {
    // S06 withdrew: the recordings are deleted, and the list of turns still holds what was understood from them.
    const stays = new Set(["S03-one", "S03-two", "S01-one"]);
    const report = scoreSpeech(input([
      turn("S03-one", { completed: true, wrongTarget: false }),
      turn("S06-one", { kept: "mở nhánh develop", answerMs: 9_000, completed: false, wrongTarget: true }),
    ], { recorded: stays }));
    expect(report.cohorts[0]).toMatchObject({
      speakers: 1, recorded: 2, played: 1, targets: { exact: 2, total: 2 }, completion: { completed: 1, judged: 1 },
      wrongTargets: { wrong: 0, judged: 1 }, answer: { p95Ms: 1_000, timed: 1 },
    });
    expect(reportText(report)).not.toContain("S06-one");
    expect(report.notMeasured.join(" ")).toContain("1 turn whose recording is not there was left out");
  });

  it("says when the numbers of a group are about one person", () => {
    const { lines } = scoreSpeech(input([turn("S03-one"), turn("S06-one")]));
    const about = (name: string): string => lines.find((line) => line.startsWith(`${name}:`)) ?? "";
    expect(about("held-out, northern accent")).toContain("1 speaker, so these numbers are about one person");
    expect(about("held-out speakers")).not.toContain("about one person");
  });

  it("keeps the words as recognised, as corrected and as the node went on with them apart", () => {
    const heard = new Map([["example", new Map([["S03-one", "mở nhánh div, số ba"], ["S03-two", "mở nhánh dev, số ba"]])]]);
    const stages = scoreSpeech(input([turn("S03-one", { kept: "mở nhánh dev, số ba" })], { heard })).cohorts[0]!.accuracy;
    expect(stages.map(({ stage, utterances }) => [stage, utterances])).toEqual([
      ["example, as recognised", 2], ["example, with names corrected", 2], ["this node, as it went on with them", 1],
    ]);
    expect(stages[0]!.wordErrorRate).toBeCloseTo(0.1);
    expect(stages[2]!.wordErrorRate).toBe(0);
  });

  it("says over and under the numbers that the audio was made up, and never that they are good enough", () => {
    const made = reportText(scoreSpeech(input([turn("S03-one")])));
    expect(made.match(/MADE-UP AUDIO/gu)).toHaveLength(2);
    expect(made).toContain("for a person to decide");
    expect(made).not.toMatch(/\bpass(?:ed)?\b/iu);
    // Four speakers are held out; one was recorded.
    const early = reportText(scoreSpeech({ script: small, recordings, recorded: new Set(["S03-one"]), heard: new Map(), endedAt: "2026-01-02T03:04:05.000Z" }));
    expect(early).toContain("held-out speakers: 1 speaker, so these numbers are about one person, 1 of 5 (20.0%) recorded; exact targets not measured; carried out not judged; wrong target not judged; useful answer not measured\n");
    const real = reportText(scoreSpeech(input([turn("S03-one")], { recordings: { ...recordings, synthetic: false } })));
    expect(real).not.toContain("MADE-UP");
  });

  it("gives the slowest answer as the 95th percentile of a few, and nothing for none", () => {
    expect(nearestRank([], 0.95)).toBeNull();
    expect(nearestRank([5, 1, 3], 0.95)).toBe(5);
    expect(nearestRank(Array.from({ length: 100 }, (_, index) => index + 1), 0.95)).toBe(95);
    expect(nearestRank([1, 2, 3, 4], 0.5)).toBe(2);
  });

  it("refuses turns that name no build, a take that is not there, or one take twice", () => {
    const log = { version: TURNS_VERSION, build: BUILD, turns: [turn("S03-one")] };
    expect(parseTurns(log, recordings).turns).toHaveLength(1);
    expect(() => parseTurns({ ...log, build: { commit: "main" } }, recordings)).toThrow(/do not name the commit/u);
    expect(() => parseTurns({ ...log, turns: [turn("S09-one")] }, recordings)).toThrow(/no take/u);
    expect(() => parseTurns({ ...log, turns: [turn("S03-one"), turn("S03-one")] }, recordings)).toThrow(/played twice/u);
    expect(() => parseTurns({ ...log, turns: [{ ...turn("S03-one"), completed: "yes" }] }, recordings)).toThrow(/true, false or null/u);
  });
});

describe("what the node did for a recording", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is counted for that recording, also when it starts after the answer or while the next one plays", async () => {
    // A node that keeps the words, says nothing, and starts what it was asked for a moment after the session ended.
    const starts: Record<string, number> = { one: 1, two: 2 };
    const done: string[] = [];
    vi.stubGlobal("fetch", async (_: URL, { body }: { body: string }) => Response.json({ conversationId: (JSON.parse(body) as { title: string }).title }));
    vi.stubGlobal("WebSocket", class extends EventTarget {
      static readonly OPEN = 1;
      readyState = 1;
      #conversationId = "";
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      #say(frame: object): void {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
      }
      send(payload: string | Buffer): void {
        const { type, conversationId } = typeof payload === "string" ? (JSON.parse(payload) as { type: string; conversationId?: string }) : { type: "audio" };
        if (type === "auth") {
          this.#conversationId = conversationId ?? "";
          this.#say({ type: "ready" });
        } else if (type === "audio") this.#say({ type: "transcript", role: "user", final: true, text: "sửa giúp mình" });
        else {
          setTimeout(() => done.push(...Array.from({ length: starts[this.#conversationId] ?? 0 }, () => this.#conversationId)), 40);
          this.close();
        }
      }
      close(): void {
        this.readyState = 3;
        this.dispatchEvent(new Event("close"));
      }
    });
    const take = (id: string): { take: Take; pcm: Uint8Array } => ({ take: { id, speaker: "S03", utterance: id, condition: "quiet", wav: `S03/${id}.wav` }, pcm: tone(0.1).subarray(44) });
    const { turns } = await playTakes([take("one"), take("two"), take("three")], {
      url: "http://127.0.0.1:1", token: "none", build: BUILD, waitMs: 50, settleMs: 200, effects: (conversationId) => done.filter((id) => id === conversationId).length,
    });
    expect(turns.map(({ take: id, effects }) => [id, effects])).toEqual([["one", 1], ["two", 2], ["three", 0]]);
  });
});

describe("made-up audio through a real node", () => {
  it("is played, timed from the end of the sound, and scored as made up", async () => {
    const plan = planRecordings(script);
    const wanted = ["S03-ux03-mixed-1", "S12-ux01-en-1"].map((id) => plan.takes.find((take) => take.id === id) ?? plan.takes.find(({ speaker }) => speaker === id.slice(0, 3))!);
    const recordings = join(folder, "recordings");
    mkdirSync(recordings, { recursive: true });
    writeFileSync(join(recordings, "recordings.json"), JSON.stringify({ ...plan, synthetic: true }));
    for (const { wav } of wanted) {
      mkdirSync(dirname(join(recordings, wav)), { recursive: true });
      writeFileSync(join(recordings, wav), tone());
    }

    const node = await startOwnNode("speech");
    try {
      const said = script.utterances.find(({ id }) => id === wanted[0]!.utterance)!.say;
      const scripted = await fetch(`${node.origin}/voice-fixture/words`, {
        method: "POST", headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" }, body: JSON.stringify({ words: said }),
      });
      expect(scripted.ok).toBe(true);
      const alone = await playTakes([{ take: wanted[0]!, pcm: tone().subarray(44) }], {
        url: node.origin, token: node.localToken, build: BUILD, waitMs: 20_000,
      });
      expect(alone.turns[0]).toMatchObject({ take: wanted[0]!.id, kept: said, effects: null, completed: null, wrongTarget: null });
      expect(alone.turns[0]).not.toHaveProperty("note");
      expect(readNode(node.dataDir).messages.some((message) => message.byPerson && message.text === said)).toBe(true);

      // The scripted voice answers after one second of sound: this sentence is still going on by then.
      const long = await playTakes([{ take: wanted[0]!, pcm: tone(1.6).subarray(44) }], { url: node.origin, token: node.localToken, build: BUILD, waitMs: 20_000 });
      expect(long.turns[0]).toMatchObject({ answerMs: null, note: expect.stringMatching(/still being said|more than one request/u) });

      const printed: string[] = [];
      expect(await speechPlay(options({ url: node.origin, dataDir: node.dataDir, set: "held-out" }, printed))).toBe(0);
      expect(printed.join("\n")).not.toContain(node.localToken);
      expect(await speechScore(options({ turns: join(recordings, "turns.json") }, printed))).toBe(0);
    } finally {
      await node.stop();
    }
    const [report] = readSpeechReports(join(folder, "out"));
    expect(report).toMatchObject({ synthetic: true, utterances: 2, speakers: 2 });
    // The report goes on the summary page, so it holds counts and the script's own words, and nothing anybody said.
    expect(JSON.stringify(report)).not.toContain("audio giả lập");
    const turns = JSON.parse(readFileSync(join(recordings, "turns.json"), "utf8")) as { turns: Turn[] };
    expect(turns.turns.map(({ take }) => take)).toEqual(wanted.map(({ id }) => id));
    for (const played of turns.turns) {
      expect(played, JSON.stringify(played)).toMatchObject({ effects: 0, completed: null, wrongTarget: null });
      // The scripted voice needs one second of sound, and the tone ends before that.
      expect(played.answerMs, JSON.stringify(played)).toBeGreaterThan(100);
      expect(played.receiptMs, JSON.stringify(played)).toBeLessThanOrEqual(played.answerMs!);
    }
  }, 90_000);
});
