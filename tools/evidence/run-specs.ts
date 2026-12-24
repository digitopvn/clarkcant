import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { parseObservation, type CheckResult, type Observation } from "./record.ts";
import { type Proof } from "./scenarios.ts";
import { REPO_ROOT } from "./store.ts";

/** What became of each title that was asked for, and what the tests said about themselves. */
export interface SpecOutcome {
  checks: CheckResult[];
  observations: Observation[];
}

export type RunSpecs = (proofs: readonly Proof[]) => Promise<SpecOutcome>;

/** One executed test, as either runner reports it. */
export interface ReportedTest {
  file: string;
  title: string;
  outcome: CheckResult["outcome"];
  observations: Observation[];
}

/** The specs Playwright runs. Every other spec belongs to Vitest, the ones that start a browser themselves included. */
export const isJourney = (file: string): boolean => file.startsWith("apps/web/e2e/");

/** Which runner a spec belongs to, and the name its own trouble is written down under. */
export type Runner = "Vitest" | "Playwright";
export const runnerOf = (file: string): Runner => (isJourney(file) ? "Playwright" : "Vitest");

/**
 * What a runner reported, held against how it ended. One that ends with an error while every test it names holds failed
 * outside them, in a cleanup or in a promise nobody waited for, and that run did not hold.
 */
export function withEnding(runner: Runner, code: number | null, tests: readonly ReportedTest[]): ReportedTest[] {
  const silent = code !== 0 && tests.some(({ outcome }) => outcome === "held") && !tests.some(({ outcome }) => outcome === "broke");
  return silent ? [...tests, { file: runner, title: "ends without an error outside its tests", outcome: "broke", observations: [] }] : [...tests];
}

const slashes = (path: string): string => path.replaceAll("\\", "/");
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

/** One expression that matches any of the titles, however deep they sit in a file. */
export function titlePattern(proofs: readonly Proof[]): string {
  return [...new Set(proofs.flatMap(({ titles }) => titles))].map(escaped).join("|");
}

type Json = Record<string, unknown>;
// SAFETY: the reports are read field by field as unknown; an object of another shape only yields undefined fields.
const record = (value: unknown): Json => (typeof value === "object" && value !== null ? (value as Json) : {});
const items = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);

export function readVitestReport(report: unknown, root: string = REPO_ROOT): ReportedTest[] {
  return items(record(report).testResults).flatMap((file) =>
    items(file.assertionResults).map((test): ReportedTest => {
      const title = String(test.title);
      const said = record(test.meta).evidence;
      return {
        file: slashes(relative(root, String(file.name))),
        title,
        outcome: test.status === "passed" ? "held" : test.status === "failed" ? "broke" : "not-run",
        observations: said === undefined ? [] : [said].flat().map((entry) => parseObservation(entry, title)),
      };
    }));
}

export function readPlaywrightReport(report: unknown, testDir = "apps/web/e2e"): ReportedTest[] {
  const inSuite = (suite: Json): ReportedTest[] => [
    ...items(suite.specs).flatMap((spec) =>
      items(spec.tests).map((test): ReportedTest => {
        const title = String(spec.title);
        const annotations = [...items(test.annotations), ...items(test.results).flatMap((result) => items(result.annotations))];
        const said = new Set(annotations.filter(({ type }) => type === "evidence").map(({ description }) => String(description)));
        return {
          file: `${testDir}/${slashes(String(spec.file))}`,
          title,
          // A test that failed and then passed on a retry did not hold.
          outcome: test.status === "expected" ? "held" : test.status === "skipped" ? "not-run" : "broke",
          observations: [...said].map((entry) => parseObservation(JSON.parse(entry), title)),
        };
      })),
    ...items(suite.suites).flatMap(inSuite),
  ];
  return items(record(report).suites).flatMap(inSuite);
}

/** Holds what ran against what was asked for. A title nothing ran under is not a run, whatever else was green. */
export function outcomeOf(proofs: readonly Proof[], ran: readonly ReportedTest[]): SpecOutcome {
  const outcome: SpecOutcome = { checks: [], observations: [] };
  const asked = new Set<string>();
  for (const { file, titles } of proofs) {
    for (const title of titles) {
      // Two scenarios can rest on one test.
      if (asked.has(`${file}\n${title}`)) continue;
      asked.add(`${file}\n${title}`);
      const same = ran.filter((test) => test.file === file && test.title === title);
      const state: CheckResult["outcome"] = same.some((test) => test.outcome === "broke") ? "broke"
        : same.length > 0 && same.every((test) => test.outcome === "held") ? "held" : "not-run";
      outcome.checks.push({ where: file, title, outcome: state });
      outcome.observations.push(...same.flatMap((test) => test.observations));
    }
  }
  for (const { file, title, outcome: state } of ran) {
    if (file === "Vitest" || file === "Playwright") outcome.checks.push({ where: file, title, outcome: state });
  }
  return outcome;
}

const resolve = createRequire(import.meta.url).resolve;
const binary = (name: string, file: string): string => join(dirname(resolve(`${name}/package.json`)), file);

export function browserName(): string {
  const { version } = record(JSON.parse(readFileSync(resolve("@playwright/test/package.json"), "utf8")));
  return `Chromium of Playwright ${String(version)}`;
}

/** Answers with the exit code, or null when the runner was stopped. */
async function runTool(args: string[], extra: NodeJS.ProcessEnv = {}): Promise<number | null> {
  return await new Promise<number | null>((done, reject) => {
    // What the runner prints goes to the person watching; the outcome is read from its report.
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT, env: { ...process.env, ...extra }, stdio: ["ignore", process.stderr, process.stderr],
    });
    child.on("error", reject);
    child.on("close", (code) => done(code));
  });
}

// A runner that never got as far as a report ran nothing.
const reportIn = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};

async function inFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), "clarkcant-evidence-"));
  try {
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Runs unit specs, all of them or only the titles that match. */
export const runUnitSpecs = (files: readonly string[], pattern?: string): Promise<ReportedTest[]> =>
  inFolder(async (folder) => {
    const report = join(folder, "specs.json");
    const code = await runTool([binary("vitest", "vitest.mjs"), "run", ...files, "--maxWorkers=1", ...(pattern === undefined ? [] : ["-t", pattern]),
      "--reporter=default", "--reporter=json", `--outputFile.json=${report}`]);
    return withEnding("Vitest", code, readVitestReport(reportIn(report)));
  });

/**
 * Runs exactly the titles the proofs name, each runner once however many scenarios share a file. Nothing here sets a
 * variable that lets a test reach a paid service: the caller checks that the person did.
 */
export const runSpecs: RunSpecs = async (proofs) => {
  const journeys = proofs.filter(({ file }) => isJourney(file));
  const specs = proofs.filter(({ file }) => !isJourney(file));
  const files = (group: readonly Proof[]): string[] => [...new Set(group.map(({ file }) => file))];
  const ran: ReportedTest[] = [];
  if (specs.length > 0) ran.push(...(await runUnitSpecs(files(specs), titlePattern(specs))));
  if (journeys.length > 0) {
    ran.push(...(await inFolder(async (folder) => {
      const report = join(folder, "journeys.json");
      const code = await runTool([binary("@playwright/test", "cli.js"), "test", ...files(journeys).map(escaped), "--workers=1", "--retries=0",
        "--trace=off", `--grep=${titlePattern(journeys)}`, "--reporter=list,json"], { PLAYWRIGHT_JSON_OUTPUT_FILE: report });
      return withEnding("Playwright", code, readPlaywrightReport(reportIn(report)));
    })));
  }
  return outcomeOf(proofs, ran);
};
