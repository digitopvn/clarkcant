import { gateById } from "./gates.ts";
import { type Level } from "./levels.ts";
import { RECORD_VERSION, resultOf, type EvidenceRecord } from "./record.ts";
import { isJourney, runnerOf, type RunSpecs, type SpecOutcome } from "./run-specs.ts";
import { type Scenario } from "./scenarios.ts";

export interface RunDeps {
  /** Runs the named titles. Tests hand in one that runs nothing. */
  runSpecs: RunSpecs;
  build: () => EvidenceRecord["build"];
  device: (browser: string | null) => EvidenceRecord["device"];
  browser: () => string;
  now: () => Date;
  /** Whether the person running this has set a variable. */
  isSet: (name: string) => boolean;
  /** Whether the person said that the recording sent to a real service is a person's own voice. */
  personRecorded: boolean;
}

/** Levels a test run can produce. The others are looked at by a person, through a gate. */
export const RUNNABLE_LEVELS = ["fixture", "chromium", "provider"] as const satisfies readonly Level[];
export type RunnableLevel = (typeof RUNNABLE_LEVELS)[number];

/** Runs what is mapped for these scenarios at one level and answers with one record for each, run or not. */
export async function runScenarios(scenarios: readonly Scenario[], level: RunnableLevel, deps: RunDeps): Promise<EvidenceRecord[]> {
  // Read before anything runs: without the commit there is nothing to attach the outcome to.
  const build = deps.build();
  const startedAt = deps.now().toISOString();
  const plans = scenarios.map((scenario) => {
    const proofs = scenario.proofs.filter((proof) => proof.level === level);
    const unset = [...new Set(proofs.flatMap(({ optIn = [] }) => optIn))].filter((name) => !deps.isSet(name));
    const reason = proofs.length === 0 ? nothingMapped(scenario, level)
      : unset.length > 0 ? `It reaches a real service, so the person running it has to set ${unset.join(", ")}.`
      : undefined;
    return { scenario, proofs, reason };
  });
  const wanted = plans.filter(({ reason }) => reason === undefined).flatMap(({ proofs }) => proofs);
  const ran: SpecOutcome = wanted.length === 0 ? { checks: [], observations: [] } : await deps.runSpecs(wanted);
  const endedAt = deps.now().toISOString();

  return plans.map(({ scenario, proofs, reason }): EvidenceRecord => {
    const checks = reason !== undefined ? [] : ran.checks.filter(({ where, title }) =>
      proofs.some((proof) => runnerOf(proof.file) === where || (proof.file === where && proof.titles.includes(title))));
    const missed = checks.filter(({ outcome }) => outcome === "not-run").map(({ title }) => `“${title}” did not run here`);
    const result = resultOf(checks);
    return {
      version: RECORD_VERSION,
      about: scenario.id,
      level,
      gate: null,
      result,
      why: reason ?? (missed.length > 0 ? missed.join("; ") : null),
      build,
      device: deps.device(proofs.length > 0 && (level === "chromium" || proofs.some(({ file }) => isJourney(file))) ? deps.browser() : null),
      provider: level !== "provider" ? { kind: "scripted", name: null }
        : result === "not-run" ? { kind: "none", name: null }
        : { kind: "real", name: [...new Set(proofs.map(({ service }) => service ?? "not named"))].join(", ") },
      synthetic: !(level === "provider" && deps.personRecorded),
      by: "test-runner",
      startedAt,
      endedAt,
      checks,
      observations: ran.observations.filter(({ about }) => checks.some(({ title }) => title === about)),
    };
  });
}

function nothingMapped(scenario: Scenario, level: Level): string {
  const gates = scenario.openGates.map(gateById).filter((gate) => gate.level === level);
  if (gates.length > 0) return `No test can do this. Run ${gates.map(({ id }) => `pnpm evidence gate ${id}`).join(" or ")}.`;
  return `No test is mapped to it at this level yet. It belongs to #${String(scenario.issues[0])}.`;
}
