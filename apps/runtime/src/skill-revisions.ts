import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  type Instant,
  SKILL_CONTENT_CHARS_MAX,
  type SkillEvalRun,
  type SkillRevisionAnswer,
  type SkillRevisionRequest,
  type SkillStatus,
  nowInstant,
} from "@clarkcant/contracts";
import {
  type SkillEvolutionDeps,
  type SkillOutcome,
  activeSkillGeneration,
  cancelSkillCanary,
  latestSkillUse,
  promoteSkillRevision,
  proposeSkillRevision,
  recordSkillEvaluation,
  recordSkillOutcome,
  rollbackSkill,
  servingSkillRevisionId,
  skillBaselineRevisionId,
  skillCanary,
  skillCandidateReadiness,
  skillCandidates,
  skillRegressedRevisionId,
  skillRevision,
  startSkillCanary,
  trackSkill,
  trackedSkillNames,
} from "@clarkcant/core";
import { appendAuditEvent, recordNotification } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import type { NodeServices } from "./services.ts";

/**
 * The runtime side of skill revisions: which text a load of a skill gets, the evaluation the host runs, what use of a
 * skill is recorded and how the person hears that a revision was undone.
 *
 * The skill's own file is never written. A revision is served as a copy named by its content in the node's data folder.
 */

type Services = Pick<NodeServices, "runtime" | "conductor" | "skills" | "skillModel">;

function depsOf(services: Pick<Services, "runtime" | "conductor">): SkillEvolutionDeps {
  return {
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    ownerPrincipalId: services.runtime.identity.ownerPrincipalId,
    now: () => nowInstant(),
    newId: (prefix) => services.conductor.newId(prefix),
  };
}

const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The file a load of this skill reads: its own, unless the node serves another revision of it. A file the person changed
 * since the skill was tracked is their word, so it is served as it is.
 */
export function skillFileFor(services: Pick<Services, "runtime" | "conductor">, skillName: string, filePath: string): string {
  const deps = depsOf(services);
  const serving = servingSkillRevisionId(deps, skillName);
  if (serving === undefined) return filePath;
  const onDisk = readText(filePath);
  if (onDisk === undefined || digest(onDisk) !== skillBaselineRevisionId(deps, skillName) || digest(onDisk) === serving) {
    return filePath;
  }
  const revision = skillRevision(deps, skillName, serving);
  if (revision === undefined) return filePath;
  const folder = join(services.runtime.dataDir, "skill-revisions", digest(skillName));
  const copy = join(folder, `${serving}.md`);
  if (readText(copy) !== revision.content) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(copy, revision.content, { mode: 0o600 });
  }
  return copy;
}

async function isSetAside(services: Services, skillName: string): Promise<boolean> {
  const source = await services.skills?.source?.(skillName);
  return source === undefined || digest(source) !== skillBaselineRevisionId(depsOf(services), skillName);
}

export async function skillStatus(services: Services, skillName: string): Promise<SkillStatus | undefined> {
  const deps = depsOf(services);
  const active = activeSkillGeneration(deps, skillName);
  if (active === undefined) return undefined;
  const canary = skillCanary(deps, skillName);
  const regressed = skillRegressedRevisionId(deps, skillName);
  return {
    skillName,
    activeRevisionId: active.revisionId,
    activeReason: active.reason,
    setAside: await isSetAside(services, skillName),
    canRollback: active.reason === "promoted",
    ...(canary === undefined ? {} : { canary: { revisionId: canary.revisionId, state: canary.state, outcomes: canary.outcomes } }),
    ...(regressed === undefined ? {} : { regressedRevisionId: regressed }),
    candidates: skillCandidates(deps, skillName)
      .slice(0, 10)
      .map((revision) => {
        const readiness = skillCandidateReadiness(deps, skillName, revision.revisionId);
        return {
          revisionId: revision.revisionId,
          ready: readiness.ready,
          ...(readiness.code === undefined ? {} : { code: readiness.code }),
          addedReach: readiness.added,
        };
      }),
  };
}

export async function skillStatuses(services: Services): Promise<SkillStatus[]> {
  const listed: SkillStatus[] = [];
  for (const name of trackedSkillNames(depsOf(services))) {
    const status = await skillStatus(services, name);
    if (status !== undefined) listed.push(status);
  }
  return listed;
}

/** Tell the person what the node undid on its own. */
function announce(services: Pick<Services, "runtime" | "conductor">, skillName: string, revisionId: string, kind: "rolled-back" | "trial-ended"): void {
  const principalId = services.runtime.identity.ownerPrincipalId;
  const vi = preferredAppIntentLocale({ db: services.runtime.db, now: nowInstant }, principalId) === "vi";
  const rolledBack = kind === "rolled-back";
  recordNotification(services.runtime.db, {
    notificationId: services.conductor.newId("notice"),
    principalId,
    sourceKind: "system",
    category: "alert",
    severity: "warning",
    title: rolledBack
      ? vi ? `Đã quay lại bản trước của kỹ năng ${skillName}` : `Went back to the earlier version of ${skillName}`
      : vi ? `Đã dừng dùng thử kỹ năng ${skillName}` : `Stopped the trial of ${skillName}`,
    body: rolledBack
      ? vi ? "Bản mới bị báo lỗi nhiều lần, nên bản bạn đã duyệt trước đó được dùng lại. Xem bằng /skills." : "The new version was reported as failing more than once, so the one you approved before is in use again. See /skills."
      : vi ? "Bản dùng thử bị báo lỗi nhiều lần. Bản đang dùng không đổi. Xem bằng /skills." : "The version on trial was reported as failing more than once. The version in use is unchanged. See /skills.",
    dedupKey: `skill:${kind}:${skillName}:${revisionId}`,
    at: nowInstant(),
  });
}

function record(services: Pick<Services, "runtime" | "conductor">, skillName: string, revisionId: string, ref: string, failed: boolean): void {
  const result = recordSkillOutcome(depsOf(services), { skillName, revisionId, ref, failed });
  if (result.rolledBackTo !== undefined) announce(services, skillName, revisionId, "rolled-back");
  else if (result.watched === "canary" && result.state === "regressed") announce(services, skillName, revisionId, "trial-ended");
}

/**
 * Called before a prompt that carries these skills is sent; what it returns is called when the reply is finished. A
 * reply is a use that went through. It says nothing about whether the answer was good: only the person says that, with
 * "It went wrong". A run that failed says nothing either, since a provider outage is not the skill's doing.
 */
export function skillUse(services: Pick<Services, "runtime" | "conductor" | "skills">, skillNames: readonly string[], ref: string): () => void {
  const deps = depsOf(services);
  const served = skillNames.flatMap((name) => {
    const revisionId = servingSkillRevisionId(deps, name);
    return revisionId === undefined ? [] : [{ name, revisionId }];
  });
  return () => {
    for (const { name, revisionId } of served) {
      // A set-aside skill served the person's file, not the revision.
      void services.skills?.source?.(name).then((source) => {
        if (source !== undefined && digest(source) === skillBaselineRevisionId(deps, name)) record(services, name, revisionId, ref, false);
      }).catch(() => undefined);
    }
  };
}

export type SkillActionOutcome =
  | { ok: true; value: SkillRevisionAnswer }
  | { ok: false; code: string; message: string };

const EVALUATION_LIMIT_MS = 10 * 60_000;
const EVALUATION_TOKENS = 4_000;

/** Run every case on both texts with the node's own model, which has no tools, files or conversation here. */
async function evaluationRuns(
  services: Services,
  input: { control: string; candidate: string; cases: readonly { caseId: string; input: string }[] },
): Promise<SkillEvalRun[]> {
  const model = services.skillModel;
  if (model === undefined || !model.available()) throw new Error("no model is available to evaluate with");
  const signal = AbortSignal.timeout(EVALUATION_LIMIT_MS);
  const runs: Omit<SkillEvalRun, "runtimeId">[] = [];
  let runtimeId = "node-model";
  for (const entry of input.cases) {
    for (const arm of ["control", "candidate"] as const) {
      const body = input[arm].replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, "").trim();
      const prompt = `Follow these instructions for the task.\n<skill>\n${body}\n</skill>\n\nTask:\n${entry.input}`;
      const output = await model.read({
        prompt,
        texts: [body, entry.input],
        signal,
        maxTokens: EVALUATION_TOKENS,
        onCost: (cost) => {
          runtimeId = cost.model;
        },
      });
      runs.push({ arm, caseId: entry.caseId, output });
    }
  }
  return runs.map((run) => ({ ...run, runtimeId }));
}

/** One thing the person does with a tracked skill. Every surface comes through here. */
export async function actOnSkill(services: Services, request: SkillRevisionRequest, at: Instant = nowInstant()): Promise<SkillActionOutcome> {
  const deps = depsOf(services);
  const by = deps.ownerPrincipalId;
  const { skillName } = request;
  const failure = (code: string, message: string): SkillActionOutcome => ({ ok: false, code, message });
  let outcome: SkillOutcome<unknown>;
  let extra: Pick<SkillRevisionAnswer, "revisionId" | "verdict"> = {};

  switch (request.action) {
    case "track": {
      const source = await services.skills?.source?.(skillName);
      if (source === undefined) return failure("UNKNOWN_SKILL", `there is no skill named ${skillName} on this node`);
      if (source.length > SKILL_CONTENT_CHARS_MAX) return failure("TOO_LARGE", "this skill's file is larger than a revision may be");
      outcome = trackSkill(deps, { skillName, content: source, by });
      break;
    }
    case "propose": {
      const proposed = proposeSkillRevision(deps, {
        skillName,
        content: request.content,
        origin: request.hypothesisId === undefined ? { kind: "person" } : { kind: "hypothesis", hypothesisId: request.hypothesisId },
      });
      if (proposed.ok) extra = { revisionId: proposed.value.revisionId };
      outcome = proposed;
      break;
    }
    case "evaluate": {
      const active = activeSkillGeneration(deps, skillName);
      const control = active === undefined ? undefined : skillRevision(deps, skillName, active.revisionId);
      const candidate = skillRevision(deps, skillName, request.revisionId);
      if (control === undefined || candidate === undefined) return failure("UNKNOWN_REVISION", "there is no such candidate");
      let runs: SkillEvalRun[];
      try {
        runs = await evaluationRuns(services, { control: control.content, candidate: candidate.content, cases: request.suite.cases });
      } catch (cause) {
        return failure("EVALUATION_FAILED", cause instanceof Error ? cause.message : "the evaluation did not finish");
      }
      const evaluated = recordSkillEvaluation(deps, { skillName, revisionId: request.revisionId, suite: request.suite, runs });
      if (evaluated.ok) extra = { revisionId: request.revisionId, verdict: evaluated.value.verdict };
      outcome = evaluated;
      break;
    }
    case "try":
    case "promote": {
      const input = { skillName, revisionId: request.revisionId, by, ...(request.consentedReach === undefined ? {} : { consentedReach: request.consentedReach }) };
      outcome = request.action === "try" ? startSkillCanary(deps, input) : promoteSkillRevision(deps, input);
      extra = { revisionId: request.revisionId };
      break;
    }
    case "stop-trial":
      outcome = cancelSkillCanary(deps, { skillName, by });
      break;
    case "rollback":
      outcome = rollbackSkill(deps, { skillName, by });
      break;
    case "report-failure": {
      const ref = latestSkillUse(deps, skillName);
      const revisionId = servingSkillRevisionId(deps, skillName);
      if (ref === undefined || revisionId === undefined) return failure("NO_USE", "no use of the version served now has been recorded");
      record(services, skillName, revisionId, ref, true);
      outcome = { ok: true, value: true };
      break;
    }
  }

  if (!outcome.ok) return failure(outcome.code, outcome.message);
  appendAuditEvent(services.runtime.db, {
    auditId: services.conductor.newId("audit"),
    nodeId: services.runtime.identity.nodeId,
    principalId: by,
    at,
    kind: "interaction",
    summary: `skill ${request.action}: ${skillName}`,
    outcome: "done",
  });
  const skill = await skillStatus(services, skillName);
  return skill === undefined ? failure("NOT_TRACKED", `${skillName} has no revision in use`) : { ok: true, value: { skill, ...extra } };
}
