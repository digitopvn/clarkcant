#!/usr/bin/env node
/**
 * `pnpm evidence`: runs what is mapped to a scenario, takes the owner through a gate, and writes the page that shows
 * where everything stands. Records stay on this machine, under `.data/evidence/`.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { LANGUAGES, SPEECH, askGate, type Language } from "./ask-gate.ts";
import { blankForm, gateText, recordOfForm, writtenForm, type GateForm } from "./gate-form.ts";
import { GATES, gateById, isGateId } from "./gates.ts";
import { inVietnamese } from "./gates.vi.ts";
import { LEVEL_WORDS } from "./levels.ts";
import { PLATFORM, platformComplete, platformRecord, runDesktopSmoke } from "./platform.ts";
import { buildPreviousClient } from "./previous-client.ts";
import { RecordError, RESULT_WORDS, resultOf, type EvidenceRecord } from "./record.ts";
import { RUNNABLE_LEVELS, runScenarios, type RunnableLevel } from "./run-scenarios.ts";
import { browserName, runSpecs, runUnitSpecs } from "./run-specs.ts";
import { ALL_SCENARIOS, releaseProofs, scenarioById, type Scenario } from "./scenarios.ts";
import { EVIDENCE_DIR, buildIdentity, readRecords, thisDevice, writeRecord } from "./store.ts";
import { readSpeechReports, speechPlay, speechScore, speechScript, type SpeechOptions } from "./speech/commands.ts";
import { renderSummary } from "./summary.ts";

const USAGE = `pnpm evidence <command>

  list                                 every scenario, its tests and what it waits for
  run <id>... --level <level>          run what is mapped to it, and write one record each
                                       levels: fixture, chromium (default), provider. "all" runs every scenario
  gate [<gate>]                        what only the owner can run: the list, or one gate's questions
  gate <gate> --form <file>            write the questions to a file, to answer on another machine
  gate <gate> --answers <file>         read the answers back and write the record
                                       --lang en asks in English instead of Vietnamese
  platform                             what a machine can check of this system by itself: that a command stays in its
                                       folder, the desktop adapters and the desktop app's own check
  speech script                        who reads which sentence, and which speakers are held out
                                       --recordings <folder> writes the sheets; --speakers <file> uses your own list
  speech play                          play the recordings to a running node and write turns.json beside them
                                       --recordings <folder> --url <address> --data-dir <folder> [--set held-out]
  speech score                         count what became of them, group by group
                                       --recordings <folder> [--turns <file>] [--recognizer <id>]...
  release                              run the release journeys; one that was skipped, or held only on a second try, fails
  previous-client [<git ref>]          build the page of the release before, to open it against this node (origin/main)
  summary                              write the page that shows where everything stands

  --out <folder>                       keep records somewhere else than .data/evidence
  --real-recording                     with --level provider: the recording is a person's own voice
`;

const say = (text: string): void => void process.stdout.write(`${text}\n`);

class UsageError extends Error {}

function options(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      level: { type: "string", default: "chromium" },
      out: { type: "string", default: EVIDENCE_DIR },
      form: { type: "string" },
      answers: { type: "string" },
      lang: { type: "string", default: "vi" },
      "real-recording": { type: "boolean", default: false },
      recordings: { type: "string" },
      speakers: { type: "string" },
      set: { type: "string" },
      url: { type: "string" },
      "data-dir": { type: "string" },
      turns: { type: "string" },
      recognizer: { type: "string", multiple: true, default: [] },
    },
  });
}

function list(): number {
  for (const { id, title, issues, proofs, openGates } of ALL_SCENARIOS) {
    say(`${id}  ${title}  (${issues.map((issue) => `#${String(issue)}`).join(" ")})`);
    if (proofs.length === 0) say("    not run: no test is mapped to it");
    for (const { level, file, titles } of proofs) say(`    ${level}: ${file} (${String(titles.length)})`);
    if (openGates.length > 0) say(`    waits for: ${openGates.join(", ")}`);
  }
  return 0;
}

async function run(ids: readonly string[], levelName: string, out: string, personRecorded: boolean): Promise<number> {
  const level = RUNNABLE_LEVELS.find((name) => name === levelName);
  if (level === undefined) {
    throw new UsageError(`--level is ${RUNNABLE_LEVELS.join(", ")}. A device or people are looked at by a person: pnpm evidence gate`);
  }
  if (ids.length === 0) throw new UsageError("Say which scenario to run, such as: pnpm evidence run UX-12 --level chromium");
  const scenarios = ids.length === 1 && ids[0] === "all" ? ALL_SCENARIOS : ids.map(named);
  const records = await runScenarios(scenarios, level satisfies RunnableLevel, {
    runSpecs,
    build: () => buildIdentity(),
    device: thisDevice,
    browser: browserName,
    now: () => new Date(),
    isSet: (name) => (process.env[name] ?? "").trim() !== "",
    personRecorded,
  });
  for (const record of records) report(record, writeRecord(record, out));
  return records.every(({ result }) => result === "held") ? 0 : 1;
}

function named(id: string): Scenario {
  const scenario = scenarioById(id);
  if (scenario === undefined) throw new UsageError(`There is no scenario called ${id}. See: pnpm evidence list`);
  return scenario;
}

async function release(): Promise<number> {
  const { checks } = await runSpecs(releaseProofs());
  for (const { title, outcome } of checks) say(`${{ held: "held", broke: "did not hold", "not-run": "not run" }[outcome]}: ${title}`);
  return resultOf(checks) === "held" ? 0 : 1;
}

function report(record: EvidenceRecord, file: string): void {
  say(`${record.about}, ${LEVEL_WORDS[record.level].name.toLowerCase()}: ${RESULT_WORDS[record.result]}${record.why === null ? "" : `. ${record.why}`}`);
  say(`  ${file}`);
}

async function gate(id: string | undefined, values: ReturnType<typeof options>["values"]): Promise<number> {
  const language: Language | undefined = LANGUAGES.find((name) => name === values.lang);
  if (language === undefined) throw new UsageError(`--lang is ${LANGUAGES.join(" or ")}`);
  const speech = SPEECH[language];
  const worded = language === "vi" ? GATES.map(inVietnamese) : GATES;
  if (id === undefined) {
    for (const { id: name, title, level } of worded) say(`${name.padEnd(18)} ${title} (${speech.levels[level]})`);
    say(`\n${speech.start}`);
    return 0;
  }
  if (!isGateId(id)) throw new UsageError(`There is no gate called ${id}. See: pnpm evidence gate`);
  const chosen = worded.find((entry) => entry.id === id) ?? gateById(id);
  const build = buildIdentity();
  const finish = (form: GateForm): number => {
    const used = form.commit === build.commit ? build : { commit: form.commit, dirty: false, app: build.app };
    const record = recordOfForm(form, used, thisDevice(), new Date().toISOString());
    const file = writeRecord(record, values.out);
    say(`\n${chosen.title}: ${speech.results[record.result]}`);
    record.checks.forEach(({ outcome }, index) => {
      if (outcome === "broke") say(`  ${speech.broke}: ${String(index + 1)}. ${chosen.checks[index]?.act ?? ""}`);
    });
    say(`  ${file}`);
    return record.result === "held" ? 0 : 1;
  };
  if (values.answers !== undefined) return finish(readForm(values.answers, id));

  say(gateText(chosen, language));
  const blank = blankForm(id, build.commit, new Date().toISOString());
  const file = resolve(values.form ?? join(values.out, "forms", `${id}.json`));
  mkdirSync(dirname(file), { recursive: true });
  if (values.form !== undefined || !process.stdin.isTTY) {
    if (existsSync(file)) throw new UsageError(`${file} is there already, and nothing was changed. Name another file with --form.`);
    writeFileSync(file, writtenForm(blank, chosen), { flag: "wx" });
    say(speech.formWritten(file, `pnpm evidence gate ${id} --answers ${file}`));
    return 0;
  }
  const before = existsSync(file) ? readForm(file, id) : undefined;
  const goesOn = before?.commit === build.commit;
  say(before === undefined ? speech.kept : goesOn ? `${speech.goingOn} ${speech.kept}` : `${speech.otherBuild(before.commit.slice(0, 8))} ${speech.kept}`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.once("SIGINT", () => process.exit(130));
  try {
    const form = await askGate({
      gate: chosen, form: goesOn ? before : blank, speech, say,
      ask: (question) => terminal.question(question),
      keep: (answered) => writeFileSync(file, writtenForm(answered, chosen)),
    });
    const status = finish(form);
    // What was left out can be done another day, so its answers wait for it.
    if (Object.values(form.answers).includes("")) say(`  ${speech.later}`);
    else rmSync(file, { force: true });
    return status;
  } finally {
    terminal.close();
  }
}

function readForm(file: string, id: string): GateForm {
  // SAFETY: every field is checked here or by the record it becomes, which refuses what it does not know.
  const form = JSON.parse(readFileSync(resolve(file), "utf8")) as Partial<GateForm>;
  if (form.gate !== id) throw new RecordError(`These are the answers of ${String(form.gate)}, not of ${id}.`);
  const words = (value: unknown): string => (typeof value === "string" ? value : "");
  return {
    gate: form.gate as GateForm["gate"],
    commit: words(form.commit),
    device: words(form.device),
    service: words(form.service),
    startedAt: words(form.startedAt),
    answers: Object.fromEntries(Object.entries(form.answers ?? {}).map(([name, value]) => [name, String(value ?? "")])),
  };
}

async function platform(out: string): Promise<number> {
  const build = buildIdentity();
  const startedAt = new Date().toISOString();
  const specs = await runUnitSpecs(PLATFORM.flatMap(({ files }) => files));
  const record = platformRecord({ specs, smoke: await runDesktopSmoke(), build, device: thisDevice(), startedAt, endedAt: new Date().toISOString() });
  report(record, writeRecord(record, out));
  return platformComplete(record) ? 0 : 1;
}

async function speech(step: string | undefined, values: ReturnType<typeof options>["values"]): Promise<number> {
  const { recordings, speakers, set, url, turns, recognizer: recognizers, out } = values;
  const chosen: SpeechOptions = { recordings, speakers, set, url, dataDir: values["data-dir"], turns, recognizers, out, say };
  switch (step) {
    case "script":
      return speechScript(chosen);
    case "play":
      return speechPlay(chosen);
    case "score":
      return speechScore(chosen);
    default:
      throw new UsageError("Say which: pnpm evidence speech script, play or score");
  }
}

function summary(out: string): number {
  const build = buildIdentity();
  const file = join(out, "index.html");
  mkdirSync(out, { recursive: true });
  writeFileSync(file, renderSummary({ stored: readRecords(out), speech: readSpeechReports(out), build, madeAt: new Date() }));
  say(`Open ${file}`);
  return 0;
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const { positionals, values } = options(rest);
  switch (command) {
    case "list":
      return list();
    case "run":
      return run(positionals, values.level, values.out, values["real-recording"]);
    case "gate":
      return gate(positionals[0], values);
    case "release":
      return release();
    case "previous-client": {
      const { commit, dist } = buildPreviousClient(positionals[0] ?? "origin/main");
      say(`The page of ${commit.slice(0, 12)} is in ${dist}`);
      return 0;
    }
    case "platform":
      return platform(values.out);
    case "speech":
      return speech(positionals[0], values);
    case "summary":
      return summary(values.out);
    default:
      say(USAGE);
      return command === undefined || command === "help" ? 0 : 2;
  }
}

// `pnpm evidence list | head` closes the pipe early; that is not a failure.
process.stdout.on("error", (cause: NodeJS.ErrnoException) => {
  if (cause.code !== "EPIPE") throw cause;
});

try {
  process.exitCode = await main();
} catch (cause) {
  if (!(cause instanceof UsageError || cause instanceof RecordError || (cause instanceof Error && "code" in cause))) throw cause;
  process.stderr.write(`${cause.message}\n`);
  process.exitCode = 2;
}
