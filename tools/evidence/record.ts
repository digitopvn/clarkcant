import { isGateId, type GateId } from "./gates.ts";
import { isLevel, type Level } from "./levels.ts";

/**
 * One run of one scenario at one level, or one gate a person went through.
 *
 * A record says what was run and what was seen. It never says that a scenario passed: that is a person's decision,
 * made on the release commit after reading the records. A value nobody measured is null, and the summary prints it as
 * not measured.
 */
export const RECORD_VERSION = "clarkcant.evidence/1";

/** `held`: everything that was asked for ran, and every check in it held. */
export const RESULTS = ["held", "broke", "unfinished", "not-run"] as const;
export type Result = (typeof RESULTS)[number];

export const RESULT_WORDS: Record<Result, string> = {
  held: "ran, every check held",
  broke: "ran, a check did not hold",
  unfinished: "part of it did not run",
  "not-run": "not run",
};

export interface EffectCount {
  /** What a person asked for that has an effect outside the conversation. */
  requested: number;
  /** What the node's own effect ledger and task table hold. */
  recorded: number;
  /** Effects beyond the first for one request. */
  duplicates: number;
  /** Effects no request of a person explains. */
  unmatched: number;
  /** Effects on something other than what was asked for. */
  wrongTarget: number;
}

/** What one journey or one session saw. A field nobody measured is null. */
export interface Observation {
  /** The test or session this is about. */
  about: string;
  startingState: string | null;
  visibleOutcome: string | null;
  persistedState: string | null;
  effects: EffectCount | null;
  recoveryMs: number | null;
  repeatedInstructions: number | null;
  wrongTargets: number | null;
  workLost: number | null;
  /** Named times, such as from page load to the first real answer. */
  timings: { name: string; ms: number }[];
  /** Named costs, with whether they were read from a bill or worked out. */
  costs: { name: string; usd: number; estimated: boolean }[];
}

export interface CheckResult {
  /** The spec file for a test, or the gate for something a person looked at. */
  where: string;
  title: string;
  outcome: "held" | "broke" | "not-run";
  /** What was written down for a number or a few words. */
  value?: string;
}

export interface EvidenceRecord {
  version: typeof RECORD_VERSION;
  /** A scenario or release box, or the gate itself for a gate that covers several. */
  about: string;
  level: Level;
  gate: GateId | null;
  result: Result;
  /** Why nothing or only part of it ran. */
  why: string | null;
  build: { commit: string; dirty: boolean; app: string };
  device: { os: string; arch: string; node: string; browser: string | null };
  provider: { kind: "scripted" | "real" | "none"; name: string | null };
  /** True when any input, such as audio, was made up for the run. */
  synthetic: boolean;
  /** Who looked: the test runner, or a person answering the gate's questions. */
  by: "test-runner" | "person";
  startedAt: string;
  endedAt: string;
  checks: CheckResult[];
  observations: Observation[];
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export class RecordError extends Error {}

const fail = (message: string): never => {
  throw new RecordError(message);
};

type Fields = Record<string, unknown>;

function fields(value: unknown, where: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(`${where} is not an object`);
  // SAFETY: a non-null object that is not an array has string keys; every value is read as unknown below.
  return value as Fields;
}

function list(value: unknown, where: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${where} is not a list`);
}

function text(value: unknown, where: string): string {
  return typeof value === "string" && value !== "" ? value : fail(`${where} is missing`);
}

function textOrNull(value: unknown, where: string): string | null {
  return value === null || value === undefined ? null : text(value, where);
}

function amount(value: unknown, where: string): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fail(`${where} is not a number of zero or more`);
}

function amountOrNull(value: unknown, where: string): number | null {
  return value === null || value === undefined ? null : amount(value, where);
}

function flag(value: unknown, where: string): boolean {
  return typeof value === "boolean" ? value : fail(`${where} is neither true nor false`);
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[], where: string): T {
  return allowed.find((entry) => entry === value) ?? fail(`${where} is not one of ${allowed.join(", ")}`);
}

function time(value: unknown, where: string): string {
  const at = text(value, where);
  return Number.isNaN(Date.parse(at)) ? fail(`${where} is not a time`) : at;
}

/** Reads what a journey reported about itself. Only the fields it measured have to be there. */
export function parseObservation(value: unknown, about: string): Observation {
  const from = fields(value, "the observation");
  const effects = from.effects === null || from.effects === undefined ? null : fields(from.effects, "effects");
  return {
    about: typeof from.about === "string" && from.about !== "" ? from.about : about,
    startingState: textOrNull(from.startingState, "startingState"),
    visibleOutcome: textOrNull(from.visibleOutcome, "visibleOutcome"),
    persistedState: textOrNull(from.persistedState, "persistedState"),
    effects: effects === null ? null : {
      requested: amount(effects.requested, "effects.requested"),
      recorded: amount(effects.recorded, "effects.recorded"),
      duplicates: amount(effects.duplicates, "effects.duplicates"),
      unmatched: amount(effects.unmatched, "effects.unmatched"),
      wrongTarget: amount(effects.wrongTarget, "effects.wrongTarget"),
    },
    recoveryMs: amountOrNull(from.recoveryMs, "recoveryMs"),
    repeatedInstructions: amountOrNull(from.repeatedInstructions, "repeatedInstructions"),
    wrongTargets: amountOrNull(from.wrongTargets, "wrongTargets"),
    workLost: amountOrNull(from.workLost, "workLost"),
    timings: list(from.timings ?? [], "timings").map((entry) => {
      const timing = fields(entry, "a timing");
      return { name: text(timing.name, "a timing's name"), ms: amount(timing.ms, "a timing") };
    }),
    costs: list(from.costs ?? [], "costs").map((entry) => {
      const cost = fields(entry, "a cost");
      return { name: text(cost.name, "a cost's name"), usd: amount(cost.usd, "a cost"), estimated: flag(cost.estimated, "a cost's origin") };
    }),
  };
}

/** Reads a record, and refuses one that says more than it can know. */
export function parseRecord(value: unknown): EvidenceRecord {
  const from = fields(value, "the record");
  if (from.version !== RECORD_VERSION) fail(`the record's version is not ${RECORD_VERSION}`);
  const build = fields(from.build, "build");
  const commit = text(build.commit, "the build's commit");
  if (!COMMIT.test(commit)) fail("the build's commit is not a full commit id");
  const level = isLevel(from.level) ? from.level : fail("the level is unknown");
  const gate = from.gate === null || from.gate === undefined ? null : isGateId(from.gate) ? from.gate : fail("the gate is unknown");
  const device = fields(from.device, "device");
  const provider = fields(from.provider, "provider");
  const checks = list(from.checks, "checks").map((entry): CheckResult => {
    const check = fields(entry, "a check");
    const written = textOrNull(check.value, "a check's value");
    return {
      where: text(check.where, "where a check is"),
      title: text(check.title, "a check's title"),
      outcome: oneOf(check.outcome, ["held", "broke", "not-run"], "a check's outcome"),
      ...(written === null ? {} : { value: written }),
    };
  });
  const record: EvidenceRecord = {
    version: RECORD_VERSION,
    about: text(from.about, "what the record is about"),
    level,
    gate,
    result: oneOf(from.result, RESULTS, "the result"),
    why: textOrNull(from.why, "why"),
    build: { commit, dirty: flag(build.dirty, "whether the build had other changes"), app: text(build.app, "the app version") },
    device: {
      os: text(device.os, "the system"),
      arch: text(device.arch, "the processor"),
      node: text(device.node, "the Node version"),
      browser: textOrNull(device.browser, "the browser"),
    },
    provider: { kind: oneOf(provider.kind, ["scripted", "real", "none"], "the provider"), name: textOrNull(provider.name, "the provider's name") },
    synthetic: flag(from.synthetic, "whether the input was made up"),
    by: oneOf(from.by, ["test-runner", "person"], "who looked"),
    startedAt: time(from.startedAt, "the start"),
    endedAt: time(from.endedAt, "the end"),
    checks,
    observations: list(from.observations, "observations").map((entry) => parseObservation(entry, "the run")),
  };
  if (record.result !== resultOf(checks) && record.result !== "not-run") {
    fail(`the result says “${RESULT_WORDS[record.result]}”, and its checks say “${RESULT_WORDS[resultOf(checks)]}”`);
  }
  if (record.result === "not-run" && checks.some(({ outcome }) => outcome !== "not-run")) fail("the result says not run, and a check in it ran");
  if (record.result !== "held" && record.result !== "broke" && record.why === null) fail("a run that did not finish has to say why");
  // What a person saw is a person's to record, and a script does not become a real service by being called one.
  if (level === "people" && record.by !== "person" && record.result !== "not-run") fail("only a person records what people did");
  if ((level === "fixture" || level === "chromium") && provider.kind === "real") fail("a real service belongs to the real service level");
  if (level === "provider" && provider.kind !== "real" && record.result !== "not-run") fail("the real service level needs a real service");
  if (level === "provider" && record.provider.name === null && record.result !== "not-run") fail("the real service has to be named");
  return record;
}

/** What a set of checks amounts to. No checks at all is not a run. */
export function resultOf(checks: readonly CheckResult[]): Result {
  if (checks.some(({ outcome }) => outcome === "broke")) return "broke";
  const ran = checks.filter(({ outcome }) => outcome === "held").length;
  if (ran === 0) return "not-run";
  return ran === checks.length ? "held" : "unfinished";
}
