import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { GeminiTranscribeLiveAdapter, buildTranscribeSetupMessage, transcribeVocabulary } from "../src/gemini-transcribe.ts";
import { AUDIO_RECOGNIZERS, RecordingTranscript } from "../src/transcription-benchmark-audio.ts";
import { checkRecordings, parseBenchArgs, pcmFromWav, runAudioRecognizers } from "../src/transcription-benchmark-cli.ts";
import { normalizeTranscript } from "../src/transcript-normalizer.ts";
import {
  benchmarkRecognizer,
  corpusContext,
  formatBenchmarkReport,
  formatTranscripts,
  parseCorpus,
  recognizersIn,
  unstableReferences,
} from "../src/transcription-benchmark.ts";
import { audioExact, characterErrorRate, editDistance, scoreTranscripts, termPreserved, wordErrorRate } from "../src/transcription-metrics.ts";

/**
 * The benchmark: its metrics, its corpus, and the result the normaliser has to keep earning.
 *
 * The corpus is text - what was said, and what a recognizer produced for it - so this runs anywhere. Audio runs use the
 * same scorer through the CLI and need a provider key; that is an external gate, not something asserted here.
 */

const CORPUS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../bench/vi-en-coding-corpus.json");
const corpus = parseCorpus(JSON.parse(readFileSync(CORPUS_PATH, "utf8")));

describe("the metrics", () => {
  it("measures word and character error rates by edit distance", () => {
    expect(editDistance(["a", "b", "c"], ["a", "x", "c", "d"])).toBe(2);
    expect(wordErrorRate("chạy pnpm test", "chạy pnpm test")).toBe(0);
    expect(wordErrorRate("chạy pnpm test", "chạy p n p m test")).toBeCloseTo(4 / 3);
    expect(characterErrorRate("useEffect", "use effect")).toBeGreaterThan(0);
    expect(wordErrorRate("", "")).toBe(0);
  });

  it("counts a term as preserved only in its exact spelling, as a whole word", () => {
    expect(termPreserved("useEffect", "sửa useEffect nhé")).toBe(true);
    expect(termPreserved("useEffect", "sửa use effect nhé")).toBe(false);
    expect(termPreserved("useEffect", "sửa useeffect nhé")).toBe(false);
    expect(termPreserved("pnpm", "pnpmx")).toBe(false);
    expect(termPreserved("voice-session.ts", "mở voice-session.ts.")).toBe(true);
    expect(termPreserved("main", "main-old, rồi main.")).toBe(true);
    expect(termPreserved("tên", "te\u0302n!")).toBe(true);
    expect(termPreserved("", "")).toBe(false);
  });

  it.each([
    ["main", "main-old"], ["v1.2", "v1.2.3"], ["voice-session.ts", "voice-session.ts.bak"],
    ["@scope/pkg", "@scope/pkg-legacy"], ["getUser", "getUser-v2"], ["git stash", "git stash-pop"],
    ["claude-opus-4", "claude-opus-4.1"], ["main", "origin/main"], ["main", "main_"],
    ["file.ts", "src\\file.ts"], ["main", "main𐐀"], ["file.ts", "/file.ts"], ["pkg", "@pkg"],
    ["value", "$value"], ["vector", "std::vector"], ["value", "object?.value"], ["v1", "v1+build"],
  ])("does not credit %s inside %s", (expected, heard) => {
    expect(termPreserved(expected, heard)).toBe(false);
  });

  it("scores a technical term error rate and preservation per kind", () => {
    const score = scoreTranscripts([
      { reference: "chạy pnpm test", hypothesis: "chạy p n p m test", terms: [{ text: "pnpm", kind: "command" }] },
      { reference: "sửa useEffect", hypothesis: "sửa useEffect", terms: [{ text: "useEffect", kind: "symbol" }] },
    ]);
    expect(score.technicalTermErrorRate).toBe(0.5);
    expect(score.preservation["command"]).toMatchObject({ preserved: 0, total: 1 });
    expect(score.preservation["symbol"]).toMatchObject({ preserved: 1, total: 1 });
    expect(score.exactUtteranceRate).toBe(0.5);
  });

  it("forgives case anywhere and trailing punctuation on the audio-tolerant measure, but not punctuation inside or other words", () => {
    expect(audioExact("chạy pnpm test", "Chạy pnpm test.")).toBe(true);
    expect(audioExact("sửa useEffect nhé", "Sửa useEffect nhé?!")).toBe(true);
    expect(audioExact("mở voice-session.ts", "Mở voice-session.ts.")).toBe(true);
    expect(audioExact("git stash", "git stash;:,")).toBe(true);
    expect(audioExact("chạy pnpm test", "chạy pnpm, test")).toBe(false);
    expect(audioExact("chạy pnpm test", "chạy npm test")).toBe(false);

    const score = scoreTranscripts([
      { reference: "chạy pnpm test", hypothesis: "Chạy pnpm test.", terms: [] },
      { reference: "sửa useEffect", hypothesis: "sửa useEffect", terms: [] },
      { reference: "git stash", hypothesis: "Git stash, nhé.", terms: [] },
    ]);
    expect(score.exactUtteranceRate).toBeCloseTo(1 / 3);
    expect(score.audioExactUtteranceRate).toBeCloseTo(2 / 3);
  });

  it("forgives identifier casing on the audio-tolerant measure, while the term error rate still counts it", () => {
    expect(audioExact("dùng useEffect", "Dùng useeffect.")).toBe(true);
    const score = scoreTranscripts([{ reference: "dùng useEffect", hypothesis: "Dùng useeffect.", terms: [{ text: "useEffect", kind: "symbol" }] }]);
    expect(score.audioExactUtteranceRate).toBe(1);
    expect(score.exactUtteranceRate).toBe(0);
    expect(score.technicalTermErrorRate).toBe(1);
    expect(score.preservation["symbol"]).toMatchObject({ preserved: 0, total: 1 });
  });
});

describe("the benchmark command line", () => {
  it("accepts the -- that pnpm forwards before the flags", () => {
    expect(parseBenchArgs(["--", "--corpus", "x.json"])).toEqual({ corpus: "x.json", recognizers: ["gemini-transcribe-live"], transcripts: false });
    expect(parseBenchArgs(["--corpus", "x.json"])).toEqual(parseBenchArgs(["--", "--corpus", "x.json"]));
  });

  it("takes several recognizers for one audio run, in order and once each", () => {
    expect(parseBenchArgs(["--audio", "m.json", "--recognizer", "gemini-live", "--recognizer", "gemini-transcribe-live", "--recognizer", "gemini-live"]).recognizers).toEqual([
      "gemini-live",
      "gemini-transcribe-live",
    ]);
    expect(parseBenchArgs(["--audio", "m.json"]).recognizers).toEqual(["gemini-transcribe-live"]);
  });

  it("prints transcripts only when asked", () => {
    expect(parseBenchArgs([]).transcripts).toBe(false);
    expect(parseBenchArgs(["--transcripts"]).transcripts).toBe(true);
  });

  it("refuses an unknown flag, and a recognizer without audio to run it on", () => {
    expect(() => parseBenchArgs(["--recogniser", "gemini-live"])).toThrow();
    expect(() => parseBenchArgs(["--recognizer", "gemini-live"])).toThrow("--audio");
  });

  it("scores the recognizers that completed when a later one fails, and reports the failed one without a score", async () => {
    const small = parseCorpus({
      version: 1,
      context: {},
      utterances: [
        { id: "a", reference: "chạy pnpm test", terms: [], recognizers: {} },
        { id: "b", reference: "git stash", terms: [], recognizers: {} },
      ],
    });
    const recordings = small.utterances.map((utterance, index) => ({ utterance, pcm: Uint8Array.of(index) }));
    const lines: string[] = [];
    const failed = await runAudioRecognizers(
      ["good", "broken"],
      recordings,
      async (id, pcm) => {
        if (id === "broken" && pcm[0] === 1) throw new Error("socket closed");
        return { text: small.utterances[pcm[0]!]!.reference, finalizeMs: 10 };
      },
      (line) => lines.push(line),
    );

    expect(failed).toEqual([{ id: "broken", error: "socket closed" }]);
    expect(recognizersIn(small)).toEqual(["good-audio"]);
    expect(benchmarkRecognizer(small, "good-audio").raw.exactUtteranceRate).toBe(1);
    expect(lines.join("")).toContain("good: finalization after end of audio");
    expect(lines.join("")).toContain("broken: failed after 1 of 2 recordings, not scored: socket closed");
  });
});

describe("recognizing complete recordings", () => {
  it("uses the reported model for each dedicated adapter and keeps the existing default", () => {
    const [defaultId] = parseBenchArgs(["--audio", "recordings.json"]).recognizers;
    for (const [id, model] of [[defaultId!, "gemini-3.5-transcribe-live"], ["gemini-transcribe-live-1", "gemini-transcribe-live-1"]] as const) {
      const entry = AUDIO_RECOGNIZERS[id]!;
      const adapter = entry.create(new RecordingTranscript());
      expect(entry.model).toBe(model);
      expect(adapter).toBeInstanceOf(GeminiTranscribeLiveAdapter);
      expect(adapter).toMatchObject({ model });
      expect(buildTranscribeSetupMessage({ model: entry.model, vocabulary: [] })).toMatchObject({ setup: { model: `models/${model}` } });
    }
  });

  it("waits beyond the quiet interval for a provider final and the last correction", () => {
    const turn = new RecordingTranscript();
    expect(turn.result(1000, 1000, 3000)).toBeUndefined();
    turn.utterance({ text: "main", isFinal: true, settledBy: "provider" }, 3100);
    turn.utterance({ text: "à không", isFinal: false }, 3400);
    expect(turn.result(1000, 1000, 5000)).toBeUndefined();
    turn.utterance({ text: "à không, dev", isFinal: true, settledBy: "provider" }, 5200);
    expect(turn.result(1000, 1000, 6699)).toBeUndefined();
    expect(turn.result(1000, 1000, 6700)).toEqual({ text: "main à không, dev", finalizeMs: 4200 });
  });

  it("does not score an earlier final while the next stretch of speech has no text", () => {
    const turn = new RecordingTranscript();
    turn.activity({ kind: "start", sample: 0 });
    turn.utterance({ text: "main", isFinal: true, settledBy: "provider" }, 500);
    turn.activity({ kind: "end", sample: 8000 });
    turn.activity({ kind: "start", sample: 9600 });
    turn.activity({ kind: "end", sample: 15600 });
    expect(turn.result(1000, 1000, 2800)).toBeUndefined();
    expect(() => turn.result(1000, 1000, 16000)).toThrow("timed out");
  });

  it("does not let a delayed final cover two separate speech starts", () => {
    const turn = new RecordingTranscript();
    turn.activity({ kind: "start", sample: 0 });
    turn.utterance({ text: "main", isFinal: false }, 300);
    turn.activity({ kind: "end", sample: 6000 });
    turn.activity({ kind: "start", sample: 7500 });
    turn.activity({ kind: "end", sample: 14000 });
    turn.utterance({ text: "main", isFinal: true, settledBy: "provider" }, 1100);
    expect(turn.result(1000, 1000, 2700)).toBeUndefined();
    turn.utterance({ text: "no, dev", isFinal: true, settledBy: "provider" }, 2800);
    expect(turn.result(1000, 1000, 4300)).toEqual({ text: "main no, dev", finalizeMs: 1800 });
  });

  it("waits for the late user correction without reopening a final on trailing activity end", () => {
    const turn = new RecordingTranscript();
    turn.fragment({ role: "user", text: "main", isFinal: true }, 450);
    turn.activity({ kind: "start", sample: 8000 });
    turn.fragment({ role: "assistant", text: "OK", isFinal: true }, 900);
    expect(turn.result(1000, 2000, 3900)).toBeUndefined();
    turn.fragment({ role: "user", text: "no, dev", isFinal: true }, 4000);
    turn.activity({ kind: "end", sample: 16000 });
    expect(turn.result(1000, 2000, 5500)).toEqual({ text: "main no, dev", finalizeMs: 3000 });
  });

  it("only reports zero after a real final during the recording", () => {
    const turn = new RecordingTranscript();
    turn.utterance({ text: "dev", isFinal: true, settledBy: "provider" }, 900);
    expect(turn.result(1000, 1000, 2499)).toBeUndefined();
    expect(turn.result(1000, 1000, 2500)).toEqual({ text: "dev", finalizeMs: 0 });
  });

  it("counts Live user deltas once, accepts an empty closing marker and excludes trailing silence from the audio length", () => {
    const turn = new RecordingTranscript();
    turn.fragment({ role: "user", text: "get", isFinal: false }, 400);
    turn.fragment({ role: "user", text: "UserID", isFinal: false }, 700);
    turn.fragment({ role: "assistant", text: "OK", isFinal: true }, 920);
    expect(turn.result(1000, 2000, 4000)).toBeUndefined();
    turn.fragment({ role: "user", text: "", isFinal: true }, 4100);
    expect(turn.result(1000, 2000, 5600)).toEqual({ text: "getUserID", finalizeMs: 3100 });
    turn.fragment({ role: "user", text: "wait", isFinal: false }, 5800);
    expect(() => turn.result(1000, 2000, 17000)).toThrow("timed out");
  });

  it("refuses silence, unfinished interims, empty finals and session-end carries", () => {
    const turn = new RecordingTranscript();
    expect(() => turn.result(1000, 1000, 16000)).toThrow("timed out");
    turn.utterance({ text: "unfinished", isFinal: false }, 1500);
    expect(() => turn.result(1000, 1000, 16000)).toThrow("timed out");
    for (const value of [{ text: " ", settledBy: "provider" }, { text: "unfinished", settledBy: "session-end" }] as const) {
      const incomplete = new RecordingTranscript();
      incomplete.utterance({ ...value, isFinal: true }, 2000);
      expect(() => incomplete.result(1000, 1000, 4000)).toThrow("provider final");
    }
  });

  it("does not accept an interrupted session or a final that could not settle within the deadline", () => {
    for (const state of ["failed", "reconnecting", "ended"] as const) {
      const turn = new RecordingTranscript();
      turn.utterance({ text: "dev", isFinal: true, settledBy: "provider" }, 2000);
      turn.state(state);
      turn.state("listening");
      expect(() => turn.result(1000, 1000, 4000)).toThrow("interrupted");
    }
    const late = new RecordingTranscript();
    late.utterance({ text: "dev", isFinal: true, settledBy: "provider" }, 15999);
    expect(() => late.result(1000, 1000, 18000)).toThrow("timed out");
  });

  it("rejects empty and duplicate recordings and stale score rows before using provider quota", () => {
    const recording = { utterance: corpus.utterances[0]!, pcm: new Uint8Array(2) };
    expect(() => checkRecordings(["live"], [], corpus)).toThrow("needs a recording");
    expect(() => checkRecordings(["live"], [recording, recording], corpus)).toThrow("duplicate recording");
    expect(() => checkRecordings(["live"], [{ ...recording, pcm: new Uint8Array() }], corpus)).toThrow("PCM");
    const previous = { ...corpus.utterances[1]!, recognizers: { "live-audio": "previous" } };
    expect(() => checkRecordings(["live"], [recording], { ...corpus, utterances: [recording.utterance, previous] })).toThrow("already contains");
  });
});

describe("the corpus", () => {
  it("holds at least sixty Vietnamese-English coding utterances, each with its terms and a recognizer output", () => {
    expect(corpus.utterances.length).toBeGreaterThanOrEqual(60);
    for (const utterance of corpus.utterances) {
      expect(Object.keys(utterance.recognizers).length).toBeGreaterThan(0);
      for (const term of utterance.terms) expect(utterance.reference).toContain(term.text);
    }
    const codeSwitched = corpus.utterances.filter((utterance) => /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/iu.test(utterance.reference));
    expect(codeSwitched.length).toBeGreaterThanOrEqual(45);
  });

  it("refuses a malformed corpus by naming what is wrong", () => {
    expect(() => parseCorpus({ version: 2 })).toThrow("version");
    expect(() => parseCorpus({ version: 1, context: {}, utterances: [{ id: "a", reference: "x", terms: [{ text: "x", kind: "nonsense" }], recognizers: {} }] })).toThrow(
      "unknown term kind",
    );
    expect(() => parseCorpus({ version: 1, context: { symbols: "useEffect" }, utterances: [] })).toThrow("context.symbols");
    expect(() => parseCorpus({ version: 1, context: { secrets: [] }, utterances: [] })).toThrow("context.secrets");
    expect(() =>
      parseCorpus({
        version: 1,
        context: {},
        utterances: [
          { id: "a", reference: "x", terms: [], recognizers: {} },
          { id: "a", reference: "y", terms: [], recognizers: {} },
        ],
      }),
    ).toThrow("duplicate");
  });
});

describe("the normaliser on the corpus", () => {
  const result = benchmarkRecognizer(corpus, "simulated-live-baseline");

  it("lowers the technical term error rate and the word error rate, without a single regression", () => {
    expect(result.regressions).toEqual([]);
    expect(result.normalized.technicalTermErrorRate).toBeLessThan(result.raw.technicalTermErrorRate / 2);
    expect(result.normalized.wer).toBeLessThan(result.raw.wer);
    expect(result.normalized.cer).toBeLessThan(result.raw.cer);
  });

  it("leaves every canonical reference exactly as it is", () => {
    expect(unstableReferences(corpus)).toEqual([]);
  });

  it("carries negative entries - near neighbours, embedded names, a person's name, other versions - and leaves each one alone", () => {
    const negatives = corpus.utterances.filter((utterance) => utterance.categories.includes("negative"));
    expect(negatives.length).toBeGreaterThanOrEqual(7);
    expect(negatives.filter((utterance) => utterance.categories.includes("version")).length).toBeGreaterThanOrEqual(2);
    const context = corpusContext(corpus);
    for (const utterance of negatives) {
      expect(utterance.recognizers["simulated-live-baseline"]).toBe(utterance.reference);
      expect(normalizeTranscript(utterance.reference, context).changes).toEqual([]);
    }
  });

  it("does not assemble a command out of a respelled word", () => {
    const guarded = corpus.utterances.find((utterance) => utterance.categories.includes("command-guard"));
    expect(guarded).toBeDefined();
    const heard = guarded!.recognizers["simulated-live-baseline"]!;
    expect(normalizeTranscript(heard, corpusContext(corpus)).text).toBe(heard);
  });

  it("keeps every command and version it was given, and abstains rather than guessing", () => {
    for (const kind of ["command", "version"] as const) {
      expect(result.normalized.preservation[kind]?.preserved).toBeGreaterThanOrEqual(result.raw.preservation[kind]?.preserved ?? 0);
    }
    expect(result.abstained).toBeGreaterThanOrEqual(1);
  });

  it("formats a report with one row per recognizer and stage", () => {
    const report = formatBenchmarkReport(corpus, recognizersIn(corpus).map((recognizer) => benchmarkRecognizer(corpus, recognizer)));
    expect(report).toContain("| simulated-live-baseline | raw |");
    expect(report).toContain("| simulated-live-baseline | normalized |");
    expect(report).toContain(`Corpus: ${corpus.utterances.length} utterances`);
    expect(report).toContain("Canonical references the normaliser would change: 0.");
    expect(report).toContain("| Exact (strict) | Exact (audio-tolerant) |");
  });

  it("lists each utterance's transcripts per recognizer beside the reference, with which exact measure each meets", () => {
    const small = parseCorpus({
      version: 1,
      context: {},
      utterances: [
        { id: "a", reference: "chạy pnpm test", terms: [], recognizers: { live: "Chạy pnpm test.", other: "chạy pnpm test" } },
        { id: "b", reference: "x | y", terms: [], recognizers: { other: "x | z" } },
      ],
    });
    const table = formatTranscripts(small, ["live"]);
    expect(table).toContain("| a | reference | chạy pnpm test | - |");
    expect(table).toContain("| a | live (raw) | Chạy pnpm test. | audio-tolerant |");
    expect(table).toContain("| a | live (normalized) |");
    expect(table).not.toContain("| b |");

    const both = formatTranscripts(small, ["live", "other"]);
    expect(both).toContain("| a | other (raw) | chạy pnpm test | strict |");
    expect(both).toContain("| b | other (raw) | x \\| z | no |");
  });
});

describe("vocabulary bias in an audio run", () => {
  it("reports a compact spelling of an ambiguous spoken symbol separately from branch accuracy", () => {
    const path = resolve(dirname(CORPUS_PATH), "vi-en-corrections.json");
    const run = parseCorpus(JSON.parse(readFileSync(path, "utf8")));
    const correction = run.utterances.find((entry) => entry.id === "correction")!;
    correction.recognizers["as-heard"] = "Giao Claude sửa getUserId trên main a không nhánh dev.";
    const context = corpusContext(run);
    expect(transcribeVocabulary(context)).not.toContain("getUserId");
    expect(transcribeVocabulary(context)).not.toContain("getUserID");
    const result = benchmarkRecognizer(run, "as-heard", context);
    expect(result.substitutions).toEqual(["correction"]);
    expect(result.raw.preservation["branch"]).toEqual({ preserved: 2, total: 2, rate: 1 });
    expect(result.raw.preservation["symbol"]).toBeUndefined();
  });

  const biased = corpus.utterances.filter((utterance) => utterance.categories.includes("vocabulary-bias"));

  it("carries a person's name, another model version and a near-neighbour symbol for the audio run to check", () => {
    expect(biased.map((utterance) => utterance.id)).toEqual(["u069", "u072", "u075"]);
  });

  it("keeps the listed twin of each one out of what the recognizer is biased with", () => {
    const sent = transcribeVocabulary(corpusContext(corpus));
    for (const twin of ["Jev", "claude-opus-4", "getUser"]) expect(sent).not.toContain(twin);
  });

  it("reports a session term written over what was said, as the recognizer heard it on audio", () => {
    // What the dedicated recognizer returned for these recordings when it was biased with the full vocabulary.
    const run = structuredClone(corpus);
    const heard: Record<string, string> = {
      u069: "Sửa hàm getUser cho đúng type.",
      u072: "Hi anh Jev, bên design xem màu này ổn không?",
      u075: "Đổi sang claude-opus-4 thử xem.",
    };
    for (const utterance of run.utterances) {
      const text = heard[utterance.id];
      if (text !== undefined) utterance.recognizers["gemini-transcribe-live-audio"] = text;
    }
    const result = benchmarkRecognizer(run, "gemini-transcribe-live-audio");
    expect(result.substitutions).toEqual(["u069", "u072", "u075"]);
    expect(formatBenchmarkReport(run, [result])).toContain("- gemini-transcribe-live-audio: 3 (u069, u072, u075)");

    for (const utterance of run.utterances) {
      if (heard[utterance.id] !== undefined) utterance.recognizers["gemini-transcribe-live-audio"] = `${utterance.reference}.`;
    }
    expect(benchmarkRecognizer(run, "gemini-transcribe-live-audio").substitutions).toEqual([]);
  });

  it("reports a session term heard in another casing than its canonical spelling", () => {
    const run = structuredClone(corpus);
    const target = run.utterances.find((utterance) => utterance.id === "u072")!;
    target.recognizers["gemini-transcribe-live-audio"] = "Hi anh jev, bên design xem màu này ổn không?";
    expect(benchmarkRecognizer(run, "gemini-transcribe-live-audio").substitutions).toEqual(["u072"]);
  });

  it("counts a destructive command heard as a harmless one, and not a casing slip", () => {
    // `git stash` heard as `git status`; `zod`, `electron` and `react` heard in lower case are not substitutions.
    expect(benchmarkRecognizer(corpus, "simulated-live-baseline").substitutions).toEqual(["u003", "u050"]);
  });
});

describe("reading a recording for an audio run", () => {
  function wav(options: { channels?: number; rate?: number; bits?: number; data?: number[] } = {}): Uint8Array {
    const data = Uint8Array.from(options.data ?? [1, 0, 2, 0]);
    const out = new Uint8Array(44 + data.byteLength);
    const view = new DataView(out.buffer);
    const tag = (offset: number, text: string): void => {
      for (let index = 0; index < 4; index += 1) out[offset + index] = text.charCodeAt(index);
    };
    tag(0, "RIFF");
    view.setUint32(4, 36 + data.byteLength, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, options.channels ?? 1, true);
    view.setUint32(24, options.rate ?? 16_000, true);
    view.setUint32(28, (options.rate ?? 16_000) * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, options.bits ?? 16, true);
    tag(36, "data");
    view.setUint32(40, data.byteLength, true);
    out.set(data, 44);
    return out;
  }

  it("rejects a short recording even if the available prefix ends on a sample boundary", () => {
    expect(() => pcmFromWav(wav().subarray(0, 46))).toThrow("truncated");
    const prefix = wav();
    new DataView(prefix.buffer).setUint32(40, 80_000, true);
    expect(() => pcmFromWav(prefix)).toThrow("truncated");
  });

  it("checks the PCM format tag and chunk size before reading the fields", () => {
    const encoded = wav();
    new DataView(encoded.buffer).setUint16(20, 3, true);
    expect(() => pcmFromWav(encoded)).toThrow("PCM16");
    const short = wav();
    new DataView(short.buffer).setUint32(16, 12, true);
    expect(() => pcmFromWav(short)).toThrow("format chunk");
    expect(() => pcmFromWav(wav({ data: [1, 0, 2] }))).toThrow("sample");
  });

  it("accepts extensible PCM without accepting an unrelated subtype", () => {
    const base = wav();
    const file = new Uint8Array(base.length + 24);
    const view = new DataView(file.buffer);
    file.set(base.subarray(0, 36));
    view.setUint32(4, file.length - 8, true);
    view.setUint32(16, 40, true);
    view.setUint16(20, 0xfffe, true);
    view.setUint16(36, 22, true);
    view.setUint16(38, 16, true);
    view.setUint32(40, 4, true);
    file.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
    file.set(base.subarray(36), 60);
    expect([...pcmFromWav(file)]).toEqual([1, 0, 2, 0]);
    view.setUint16(36, 0xffff, true);
    expect(() => pcmFromWav(file)).toThrow("format chunk");
    view.setUint16(36, 22, true);
    file[44] = 3;
    expect(() => pcmFromWav(file)).toThrow("PCM16");
  });

  it("requires a complete extension length within the format chunk when present", () => {
    const base = wav();
    const file = new Uint8Array(base.length + 2);
    const view = new DataView(file.buffer);
    file.set(base.subarray(0, 36));
    file.set(base.subarray(36), 38);
    view.setUint32(4, file.length - 8, true);
    view.setUint32(16, 18, true);
    expect([...pcmFromWav(file)]).toEqual([1, 0, 2, 0]);
    view.setUint16(36, 1, true);
    expect(() => pcmFromWav(file)).toThrow("format chunk");
    view.setUint32(16, 17, true);
    expect(() => pcmFromWav(file)).toThrow("format chunk");
  });

  it("skips padded metadata without including it in the audio", () => {
    const file = wav();
    const extra = new Uint8Array(file.byteLength + 10);
    extra.set(file.subarray(0, 36));
    new DataView(extra.buffer).setUint32(4, extra.length - 8, true);
    extra.set([74, 85, 78, 75, 1, 0, 0, 0, 7, 0], 36);
    extra.set(file.subarray(36), 46);
    expect([...pcmFromWav(extra)]).toEqual([1, 0, 2, 0]);
  });

  it("takes PCM16 16 kHz mono, and refuses anything it would have to resample", () => {
    expect([...pcmFromWav(wav())]).toEqual([1, 0, 2, 0]);
    expect(() => pcmFromWav(wav({ rate: 44_100 }))).toThrow("16 kHz");
    expect(() => pcmFromWav(wav({ channels: 2 }))).toThrow("mono");
    expect(() => pcmFromWav(new Uint8Array(10))).toThrow("RIFF");
  });
});
