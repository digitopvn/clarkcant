import { createHash } from "node:crypto";

import {
  SKILL_EVOLUTION_VERSION,
  skillEvalRunSchema,
  skillEvalSuiteSchema,
  skillEvaluationSchema,
  skillRevisionSchema,
  type Instant,
  type SkillEvalRun,
  type SkillEvalSuite,
  type SkillEvaluation,
  type SkillGeneration,
  type SkillReach,
  type SkillRevision,
  type SkillRevisionOrigin,
} from "@clarkcant/contracts";
import { allRows, oneRow, parseJson, toJson, transaction, type Database } from "@clarkcant/storage";

import {
  addedSkillReach,
  scoreSkillEvaluation,
  skillReachItems,
  skillReachOf,
  skillTrialState,
  type SkillTrialState,
} from "./skill-evidence.ts";

/**
 * The revisions of a skill and which one is in use, kept as package generations are: nothing is edited or deleted, one
 * generation per skill and node is active, and a rollback goes back to what the active one replaced.
 *
 * Proposing and evaluating change nothing that is in use. Starting a canary and promoting are the owner's alone. The one
 * thing done without asking is undoing: a canary that fails ends, and a promoted revision that fails goes back to the
 * revision the owner had already activated.
 *
 * Nothing here writes a skill file or runs a model; the runtime serves the revision this names.
 */

export interface SkillEvolutionDeps {
  db: Database;
  nodeId: string;
  ownerPrincipalId: string;
  now: () => Instant;
  newId: (prefix: string) => string;
}

export type SkillEvolutionRefusal =
  | "NOT_THE_OWNER"
  | "NOT_TRACKED"
  | "UNKNOWN_REVISION"
  | "UNCHANGED"
  | "STALE_BASE"
  | "BAD_EVALUATION"
  | "NOT_PROVEN"
  | "REACH_NOT_CONSENTED"
  | "CANARY_OPEN"
  | "NO_CANARY"
  | "CANARY_NOT_HEALTHY"
  | "PREVIOUSLY_REGRESSED"
  | "ROLLED_BACK"
  | "NO_PREVIOUS_REVISION";

export type SkillOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: SkillEvolutionRefusal; message: string; /** For `REACH_NOT_CONSENTED`. */ added?: SkillReach };

interface GenerationRow {
  generation_id: string;
  skill_name: string;
  revision_id: string;
  replaced_generation_id: string | null;
  reason: SkillGeneration["reason"];
  activated_by: string;
  activated_at: string;
}

interface CanaryRow {
  canary_id: string;
  revision_id: string;
}

export interface SkillCanaryView {
  canaryId: string;
  revisionId: string;
  state: SkillTrialState;
  outcomes: number;
}

const refuse = <T>(code: SkillEvolutionRefusal, message: string): SkillOutcome<T> => ({ ok: false, code, message });

function revisionIdOf(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function skillRevision(deps: SkillEvolutionDeps, skillName: string, revisionId: string): SkillRevision | undefined {
  const row = oneRow<{ document: string }>(
    deps.db,
    "SELECT document FROM skill_revisions WHERE node_id = ? AND skill_name = ? AND revision_id = ?",
    deps.nodeId,
    skillName,
    revisionId,
  );
  return row === undefined ? undefined : parseJson<SkillRevision>(row.document, "skill_revisions.document");
}

export function skillEvaluations(deps: SkillEvolutionDeps, skillName: string, revisionId: string): SkillEvaluation[] {
  return allRows<{ document: string }>(
    deps.db,
    "SELECT document FROM skill_evaluations WHERE node_id = ? AND skill_name = ? AND candidate_revision_id = ? ORDER BY rowid",
    deps.nodeId,
    skillName,
    revisionId,
  ).map((row) => parseJson<SkillEvaluation>(row.document, "skill_evaluations.document"));
}

function activeRow(deps: SkillEvolutionDeps, skillName: string): GenerationRow | undefined {
  return oneRow<GenerationRow>(
    deps.db,
    "SELECT * FROM skill_generations WHERE node_id = ? AND skill_name = ? AND superseded_at IS NULL",
    deps.nodeId,
    skillName,
  );
}

function generationView(row: GenerationRow): SkillGeneration {
  return {
    generationId: row.generation_id,
    skillName: row.skill_name,
    revisionId: row.revision_id,
    reason: row.reason,
    activatedBy: row.activated_by as SkillGeneration["activatedBy"],
    activatedAt: row.activated_at as Instant,
  };
}

export function activeSkillGeneration(deps: SkillEvolutionDeps, skillName: string): SkillGeneration | undefined {
  const row = activeRow(deps, skillName);
  return row === undefined ? undefined : generationView(row);
}

function outcomesOf(deps: SkillEvolutionDeps, subjectId: string): boolean[] {
  return allRows<{ failed: number }>(deps.db, "SELECT failed FROM skill_outcomes WHERE subject_id = ? ORDER BY rowid", subjectId).map(
    (row) => row.failed === 1,
  );
}

function openCanary(deps: SkillEvolutionDeps, skillName: string): CanaryRow | undefined {
  return oneRow<CanaryRow>(
    deps.db,
    "SELECT canary_id, revision_id FROM skill_canaries WHERE node_id = ? AND skill_name = ? AND ended_at IS NULL",
    deps.nodeId,
    skillName,
  );
}

export function skillCanary(deps: SkillEvolutionDeps, skillName: string): SkillCanaryView | undefined {
  const canary = openCanary(deps, skillName);
  if (canary === undefined) return undefined;
  const failed = outcomesOf(deps, canary.canary_id);
  return { canaryId: canary.canary_id, revisionId: canary.revision_id, state: skillTrialState(failed), outcomes: failed.length };
}

function endCanary(deps: SkillEvolutionDeps, canaryId: string, ending: "promoted" | "cancelled" | "regressed"): void {
  deps.db.prepare("UPDATE skill_canaries SET ended_at = ?, ending = ? WHERE canary_id = ?").run(deps.now(), ending, canaryId);
}

function insertRevision(deps: SkillEvolutionDeps, revision: SkillRevision): void {
  deps.db
    .prepare("INSERT INTO skill_revisions (node_id, skill_name, revision_id, document, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(deps.nodeId, revision.skillName, revision.revisionId, toJson(revision), revision.createdAt);
}

/** Retire the active generation and make this one active. Runs inside the caller's transaction. */
function activate(
  deps: SkillEvolutionDeps,
  input: {
    skillName: string;
    revisionId: string;
    reason: SkillGeneration["reason"];
    by: string;
    replaced: string | null;
  },
): SkillGeneration {
  const at = deps.now();
  deps.db
    .prepare("UPDATE skill_generations SET superseded_at = ? WHERE node_id = ? AND skill_name = ? AND superseded_at IS NULL")
    .run(at, deps.nodeId, input.skillName);
  const row: GenerationRow = {
    generation_id: deps.newId("skillgen"),
    skill_name: input.skillName,
    revision_id: input.revisionId,
    replaced_generation_id: input.replaced,
    reason: input.reason,
    activated_by: input.by,
    activated_at: at,
  };
  deps.db
    .prepare(
      `INSERT INTO skill_generations
         (generation_id, node_id, skill_name, revision_id, replaced_generation_id, reason, activated_by, activated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.generation_id, deps.nodeId, row.skill_name, row.revision_id, row.replaced_generation_id, row.reason, row.activated_by, at);
  return generationView(row);
}

/**
 * Bring a skill under revisions by recording the text already in use. The owner does it, since what is recorded here is
 * what every later rollback ends at.
 */
export function trackSkill(
  deps: SkillEvolutionDeps,
  input: { skillName: string; content: string; by: string },
): SkillOutcome<SkillGeneration> {
  if (input.by !== deps.ownerPrincipalId) return refuse("NOT_THE_OWNER", "only the owner of this node can do this");
  return transaction(deps.db, () => {
    const current = activeRow(deps, input.skillName);
    // The same file again is nothing new. A file the person changed since is their new starting point.
    if (current !== undefined && skillBaselineRevisionId(deps, input.skillName) === revisionIdOf(input.content)) {
      return { ok: true as const, value: generationView(current) };
    }
    const canary = openCanary(deps, input.skillName);
    if (canary !== undefined) endCanary(deps, canary.canary_id, "cancelled");
    const revision = skillRevisionSchema.parse({
      version: SKILL_EVOLUTION_VERSION,
      skillName: input.skillName,
      revisionId: revisionIdOf(input.content),
      content: input.content,
      reach: skillReachOf(input.content),
      origin: { kind: "baseline" },
      createdAt: deps.now(),
    });
    if (skillRevision(deps, input.skillName, revision.revisionId) === undefined) insertRevision(deps, revision);
    const value = activate(deps, {
      skillName: input.skillName,
      revisionId: revision.revisionId,
      reason: "baseline",
      by: input.by,
      replaced: null,
    });
    return { ok: true as const, value };
  });
}

/** The text of the skill's own file that the revisions were built on; another text on disk sets them aside. */
export function skillBaselineRevisionId(deps: SkillEvolutionDeps, skillName: string): string | undefined {
  return oneRow<{ revision_id: string }>(
    deps.db,
    "SELECT revision_id FROM skill_generations WHERE node_id = ? AND skill_name = ? AND reason = 'baseline' ORDER BY rowid DESC LIMIT 1",
    deps.nodeId,
    skillName,
  )?.revision_id;
}

export function trackedSkillNames(deps: SkillEvolutionDeps): string[] {
  return allRows<{ skill_name: string }>(
    deps.db,
    "SELECT DISTINCT skill_name FROM skill_generations WHERE node_id = ? ORDER BY skill_name",
    deps.nodeId,
  ).map((row) => row.skill_name);
}

export function skillCandidates(deps: SkillEvolutionDeps, skillName: string): SkillRevision[] {
  const active = activeRow(deps, skillName);
  return allRows<{ document: string }>(
    deps.db,
    "SELECT document FROM skill_revisions WHERE node_id = ? AND skill_name = ? ORDER BY rowid DESC",
    deps.nodeId,
    skillName,
  )
    .map((row) => parseJson<SkillRevision>(row.document, "skill_revisions.document"))
    .filter((revision) => revision.baseRevisionId !== undefined && revision.baseRevisionId === active?.revision_id);
}

/** Whether the candidate could be tried now, and what it reaches that the revision in use does not. */
export function skillCandidateReadiness(
  deps: SkillEvolutionDeps,
  skillName: string,
  revisionId: string,
): { ready: boolean; added: SkillReach; code?: SkillEvolutionRefusal } {
  const empty: SkillReach = { tools: [], networkHosts: [], paths: [] };
  const active = activeRow(deps, skillName);
  const control = active === undefined ? undefined : skillRevision(deps, skillName, active.revision_id);
  const candidate = skillRevision(deps, skillName, revisionId);
  const added = control === undefined || candidate === undefined ? empty : addedSkillReach(control.reach, candidate.reach);
  const allowed = eligible(deps, { skillName, revisionId, by: deps.ownerPrincipalId, consentedReach: added });
  return allowed.ok ? { ready: true, added } : { ready: false, added, code: allowed.code };
}

/** Whether the latest rollback or trial ending of this skill was one the node did on its own. */
export function skillRegressedRevisionId(deps: SkillEvolutionDeps, skillName: string): string | undefined {
  return oneRow<{ revision_id: string }>(
    deps.db,
    `SELECT revision_id FROM (
       SELECT revision_id, ended_at AS at FROM skill_canaries WHERE node_id = ?1 AND skill_name = ?2 AND ending = 'regressed'
       UNION ALL
       SELECT revision_id, regressed_at AS at FROM skill_generations WHERE node_id = ?1 AND skill_name = ?2 AND regressed_at IS NOT NULL
     ) ORDER BY at DESC LIMIT 1`,
    deps.nodeId,
    skillName,
  )?.revision_id;
}

/** Store a candidate. The same text is the same revision, and the first record of it stands. */
export function proposeSkillRevision(
  deps: SkillEvolutionDeps,
  input: { skillName: string; content: string; origin: Exclude<SkillRevisionOrigin, { kind: "baseline" }>; authorRuntimeId?: string },
): SkillOutcome<SkillRevision> {
  return transaction(deps.db, () => {
    const current = activeRow(deps, input.skillName);
    if (current === undefined) return refuse<SkillRevision>("NOT_TRACKED", `${input.skillName} has no revision in use`);
    const revisionId = revisionIdOf(input.content);
    if (revisionId === current.revision_id) return refuse<SkillRevision>("UNCHANGED", "this is the text already in use");
    const known = skillRevision(deps, input.skillName, revisionId);
    if (known !== undefined) return { ok: true as const, value: known };
    const revision = skillRevisionSchema.parse({
      version: SKILL_EVOLUTION_VERSION,
      skillName: input.skillName,
      revisionId,
      baseRevisionId: current.revision_id,
      content: input.content,
      reach: skillReachOf(input.content),
      origin: input.origin,
      ...(input.authorRuntimeId === undefined ? {} : { authorRuntimeId: input.authorRuntimeId }),
      createdAt: deps.now(),
    });
    insertRevision(deps, revision);
    return { ok: true as const, value: revision };
  });
}

/** Keep an evaluation of a candidate against the revision in use. The host scores it; the caller only brings outputs. */
export function recordSkillEvaluation(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; suite: SkillEvalSuite; runs: readonly SkillEvalRun[] },
): SkillOutcome<SkillEvaluation> {
  const suite = skillEvalSuiteSchema.safeParse(input.suite);
  const runs = skillEvalRunSchema.array().safeParse(input.runs);
  if (!suite.success || !runs.success) return refuse("BAD_EVALUATION", "the suite or its runs are not in the expected form");
  const score = scoreSkillEvaluation(suite.data, runs.data);
  if (!score.ok) return refuse("BAD_EVALUATION", score.message);
  return transaction(deps.db, () => {
    const current = activeRow(deps, input.skillName);
    const candidate = skillRevision(deps, input.skillName, input.revisionId);
    if (current === undefined || candidate === undefined) {
      return refuse<SkillEvaluation>("UNKNOWN_REVISION", "there is no such candidate");
    }
    if (current.revision_id === input.revisionId) return refuse<SkillEvaluation>("UNCHANGED", "this revision is the one in use");
    const parsed = skillEvaluationSchema.safeParse({
      version: SKILL_EVOLUTION_VERSION,
      evaluationId: deps.newId("skilleval"),
      skillName: input.skillName,
      candidateRevisionId: input.revisionId,
      controlRevisionId: current.revision_id,
      suite: suite.data,
      runs: runs.data,
      results: score.results,
      verdict: score.verdict,
      evaluatedAt: deps.now(),
    });
    if (!parsed.success) return refuse<SkillEvaluation>("BAD_EVALUATION", "the evaluation is larger than this node keeps");
    const value = parsed.data;
    deps.db
      .prepare(
        `INSERT INTO skill_evaluations
           (evaluation_id, node_id, skill_name, candidate_revision_id, control_revision_id, document, evaluated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(value.evaluationId, deps.nodeId, value.skillName, value.candidateRevisionId, value.controlRevisionId, toJson(value), value.evaluatedAt);
    return { ok: true as const, value };
  });
}

/**
 * Everything a candidate needs before the owner may activate it in any way: it was proposed against what is in use now,
 * it has not failed a trial, its evaluations against that revision show an improvement and none shows a regression, and
 * the owner named every tool, host and path it adds.
 */
function eligible(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; by: string; consentedReach?: SkillReach | undefined },
): Extract<SkillOutcome<never>, { ok: false }> | { ok: true; current: GenerationRow } {
  if (input.by !== deps.ownerPrincipalId) return { ok: false, code: "NOT_THE_OWNER", message: "only the owner of this node can do this" };
  const current = activeRow(deps, input.skillName);
  const candidate = skillRevision(deps, input.skillName, input.revisionId);
  const control = current === undefined ? undefined : skillRevision(deps, input.skillName, current.revision_id);
  if (current === undefined || candidate === undefined || control === undefined) {
    return { ok: false, code: "UNKNOWN_REVISION", message: "there is no such candidate" };
  }
  if (candidate.baseRevisionId !== current.revision_id) {
    return { ok: false, code: "STALE_BASE", message: "the revision in use changed since this candidate was proposed" };
  }
  const failed = oneRow<{ n: number }>(
    deps.db,
    `SELECT (SELECT COUNT(*) FROM skill_canaries
              WHERE node_id = ?1 AND skill_name = ?2 AND revision_id = ?3 AND ending = 'regressed')
          + (SELECT COUNT(*) FROM skill_generations
              WHERE node_id = ?1 AND skill_name = ?2 AND revision_id = ?3 AND regressed_at IS NOT NULL) AS n`,
    deps.nodeId,
    input.skillName,
    input.revisionId,
  );
  if ((failed?.n ?? 0) > 0) {
    return { ok: false, code: "PREVIOUSLY_REGRESSED", message: "this revision already failed; propose a new one" };
  }
  const rejected = oneRow<{ n: number }>(
    deps.db,
    "SELECT COUNT(*) AS n FROM skill_generations WHERE node_id = ? AND skill_name = ? AND revision_id = ? AND rejected_at IS NOT NULL",
    deps.nodeId,
    input.skillName,
    input.revisionId,
  );
  if ((rejected?.n ?? 0) > 0) {
    return { ok: false, code: "ROLLED_BACK", message: "you went back from this revision; propose a new one" };
  }
  const verdicts = skillEvaluations(deps, input.skillName, input.revisionId)
    .filter((evaluation) => evaluation.controlRevisionId === current.revision_id)
    .map((evaluation) => evaluation.verdict);
  if (!verdicts.includes("improved") || verdicts.includes("regressed")) {
    return { ok: false, code: "NOT_PROVEN", message: "no evaluation shows this is better than the revision in use without being worse" };
  }
  const added = addedSkillReach(control.reach, candidate.reach);
  const consented = new Set(input.consentedReach === undefined ? [] : skillReachItems(input.consentedReach));
  if (skillReachItems(added).some((item) => !consented.has(item))) {
    return { ok: false, code: "REACH_NOT_CONSENTED", message: "this candidate reaches further than the revision in use", added };
  }
  return { ok: true, current };
}

export function startSkillCanary(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; by: string; consentedReach?: SkillReach },
): SkillOutcome<SkillCanaryView> {
  return transaction(deps.db, () => {
    const allowed = eligible(deps, input);
    if (!allowed.ok) return allowed;
    if (openCanary(deps, input.skillName) !== undefined) {
      return refuse<SkillCanaryView>("CANARY_OPEN", "another candidate of this skill is being tried");
    }
    const canaryId = deps.newId("skillcanary");
    deps.db
      .prepare("INSERT INTO skill_canaries (canary_id, node_id, skill_name, revision_id, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(canaryId, deps.nodeId, input.skillName, input.revisionId, input.by, deps.now());
    return { ok: true as const, value: { canaryId, revisionId: input.revisionId, state: "collecting" as const, outcomes: 0 } };
  });
}

export function cancelSkillCanary(deps: SkillEvolutionDeps, input: { skillName: string; by: string }): SkillOutcome<true> {
  if (input.by !== deps.ownerPrincipalId) return refuse("NOT_THE_OWNER", "only the owner of this node can do this");
  return transaction(deps.db, () => {
    const canary = openCanary(deps, input.skillName);
    if (canary === undefined) return refuse<true>("NO_CANARY", "no candidate of this skill is being tried");
    endCanary(deps, canary.canary_id, "cancelled");
    return { ok: true as const, value: true as const };
  });
}

/** Activate the candidate whose canary is healthy. `revisionId` is the one the owner was shown. */
export function promoteSkillRevision(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; by: string; consentedReach?: SkillReach },
): SkillOutcome<SkillGeneration> {
  return transaction(deps.db, () => {
    const canary = skillCanary(deps, input.skillName);
    if (canary?.revisionId !== input.revisionId) return refuse<SkillGeneration>("NO_CANARY", "this revision is not being tried");
    const allowed = eligible(deps, input);
    if (!allowed.ok) return allowed;
    if (canary.state !== "healthy") {
      return refuse<SkillGeneration>("CANARY_NOT_HEALTHY", "the canary has not yet shown enough successful outcomes");
    }
    endCanary(deps, canary.canaryId, "promoted");
    const value = activate(deps, {
      skillName: input.skillName,
      revisionId: input.revisionId,
      reason: "promoted",
      by: input.by,
      replaced: allowed.current.generation_id,
    });
    return { ok: true as const, value };
  });
}

/** Go back to what the active generation replaced. Runs inside the caller's transaction. */
function goBack(deps: SkillEvolutionDeps, current: GenerationRow): SkillGeneration | undefined {
  if (current.replaced_generation_id === null) return undefined;
  const target = oneRow<GenerationRow>(deps.db, "SELECT * FROM skill_generations WHERE generation_id = ?", current.replaced_generation_id);
  if (target === undefined) return undefined;
  // A candidate being tried was compared with the revision that is going away.
  const canary = openCanary(deps, current.skill_name);
  if (canary !== undefined) endCanary(deps, canary.canary_id, "cancelled");
  return activate(deps, {
    skillName: current.skill_name,
    revisionId: target.revision_id,
    reason: "rolled-back",
    by: target.activated_by,
    replaced: target.replaced_generation_id,
  });
}

export function rollbackSkill(deps: SkillEvolutionDeps, input: { skillName: string; by: string }): SkillOutcome<SkillGeneration> {
  if (input.by !== deps.ownerPrincipalId) return refuse("NOT_THE_OWNER", "only the owner of this node can do this");
  return transaction(deps.db, () => {
    const current = activeRow(deps, input.skillName);
    const value = current === undefined ? undefined : goBack(deps, current);
    // The person turned this one down, so it is not offered again.
    if (value !== undefined && current !== undefined) {
      deps.db.prepare("UPDATE skill_generations SET rejected_at = ? WHERE generation_id = ?").run(deps.now(), current.generation_id);
    }
    return value === undefined
      ? refuse<SkillGeneration>("NO_PREVIOUS_REVISION", "there is no earlier revision to go back to")
      : { ok: true as const, value };
  });
}

/**
 * Record how one piece of work that used a revision went, once per `ref`. A canary that regresses ends; a promoted
 * revision that regresses is rolled back. A revision that is neither is not being watched, and nothing is kept.
 */
export function recordSkillOutcome(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; ref: string; failed: boolean },
): { watched: "canary" | "active" | "none"; state: SkillTrialState; rolledBackTo?: SkillGeneration } {
  return transaction(deps.db, () => {
    const canary = openCanary(deps, input.skillName);
    const current = activeRow(deps, input.skillName);
    const watched = canary?.revision_id === input.revisionId ? "canary" : current?.revision_id === input.revisionId ? "active" : "none";
    const subject = watched === "canary" ? canary?.canary_id : watched === "active" ? current?.generation_id : undefined;
    if (subject === undefined) return { watched, state: "collecting" as const };
    // Once per use: a failure reported later replaces a success, and nothing replaces a failure.
    deps.db
      .prepare(
        `INSERT INTO skill_outcomes (subject_id, ref, failed, recorded_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (subject_id, ref) DO UPDATE SET failed = MAX(failed, excluded.failed)`,
      )
      .run(subject, input.ref, input.failed ? 1 : 0, deps.now());
    const state = skillTrialState(outcomesOf(deps, subject));
    if (state !== "regressed") return { watched, state };
    if (watched === "canary") {
      endCanary(deps, subject, "regressed");
      return { watched, state };
    }
    // Only what was promoted is rolled back on its own: a baseline or an already restored revision has a person's choice
    // behind it and nothing newer to blame.
    if (current?.reason !== "promoted") return { watched, state };
    deps.db.prepare("UPDATE skill_generations SET regressed_at = ? WHERE generation_id = ?").run(deps.now(), subject);
    const rolledBackTo = goBack(deps, current);
    return rolledBackTo === undefined ? { watched, state } : { watched, state, rolledBackTo };
  });
}

/** The revision a load of this skill gets now: the one being tried, or else the active one. */
export function servingSkillRevisionId(deps: SkillEvolutionDeps, skillName: string): string | undefined {
  return openCanary(deps, skillName)?.revision_id ?? activeRow(deps, skillName)?.revision_id;
}

/** The last recorded use of what is served now, which is what a person means by "that went wrong". */
export function latestSkillUse(deps: SkillEvolutionDeps, skillName: string): string | undefined {
  const subject = openCanary(deps, skillName)?.canary_id ?? activeRow(deps, skillName)?.generation_id;
  if (subject === undefined) return undefined;
  return oneRow<{ ref: string }>(deps.db, "SELECT ref FROM skill_outcomes WHERE subject_id = ? ORDER BY rowid DESC LIMIT 1", subject)?.ref;
}

/** What one model call of an evaluation cost, kept whether or not the evaluation finished. */
export function recordSkillEvaluationCost(
  deps: SkillEvolutionDeps,
  input: { skillName: string; revisionId: string; model: string; tokens: number; costUsd?: number | undefined },
): void {
  deps.db
    .prepare(
      `INSERT INTO skill_evaluation_costs (cost_id, node_id, skill_name, revision_id, model, tokens, cost_usd, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(deps.newId("skillcost"), deps.nodeId, input.skillName, input.revisionId, input.model, input.tokens, input.costUsd ?? null, deps.now());
}

export function skillEvaluationSpend(deps: SkillEvolutionDeps, skillName: string): { tokens: number; costUsd: number } {
  const row = oneRow<{ tokens: number; cost: number }>(
    deps.db,
    "SELECT COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost_usd), 0) AS cost FROM skill_evaluation_costs WHERE node_id = ? AND skill_name = ?",
    deps.nodeId,
    skillName,
  );
  return { tokens: Number(row?.tokens ?? 0), costUsd: Number(row?.cost ?? 0) };
}
