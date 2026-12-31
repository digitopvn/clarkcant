import { z } from "zod";

import { instantSchema, principalIdSchema } from "./primitives.ts";

/**
 * A skill changes only by a new revision that is never edited, evaluated against the one in use, tried as a canary and
 * then promoted by the person. A revision names the bytes it is made of, so what was evaluated is what is promoted.
 */

export const SKILL_EVOLUTION_VERSION = 1;

export const SKILL_CONTENT_CHARS_MAX = 65_536;
export const SKILL_EVAL_CASES_MIN = 3;
export const SKILL_EVAL_CASES_MAX = 50;
export const SKILL_EVAL_OUTPUT_CHARS_MAX = 20_000;
export const SKILL_EVAL_RUNTIMES_MAX = 4;

const skillNameSchema = z.string().min(1).max(200);
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * What a skill's text names: the tools it pre-approves, the hosts it points at and the files outside its own folder it
 * mentions. It is read from the text by the host, never taken from the author. It is not a sandbox: a skill can ask for
 * something without naming it, which is why every promotion needs the person.
 */
export const skillReachSchema = z.strictObject({
  tools: z.array(z.string().min(1).max(200)).max(200),
  networkHosts: z.array(z.string().min(1).max(300)).max(200),
  paths: z.array(z.string().min(1).max(500)).max(200),
});
export type SkillReach = z.infer<typeof skillReachSchema>;

export const skillRevisionOriginSchema = z.discriminatedUnion("kind", [
  /** What was already in use when the skill was first brought under revisions. */
  z.strictObject({ kind: z.literal("baseline") }),
  z.strictObject({ kind: z.literal("hypothesis"), hypothesisId: z.string().min(1).max(400) }),
  z.strictObject({ kind: z.literal("person") }),
]);
export type SkillRevisionOrigin = z.infer<typeof skillRevisionOriginSchema>;

export const skillRevisionSchema = z.strictObject({
  version: z.literal(SKILL_EVOLUTION_VERSION),
  skillName: skillNameSchema,
  /** SHA-256 of `content`. */
  revisionId: digestSchema,
  /** The revision that was in use when this one was proposed; the control it is compared with. Absent for a baseline. */
  baseRevisionId: digestSchema.optional(),
  content: z.string().min(1).max(SKILL_CONTENT_CHARS_MAX),
  reach: skillReachSchema,
  origin: skillRevisionOriginSchema,
  /** The runtime that wrote it, when one did. */
  authorRuntimeId: z.string().min(1).max(200).optional(),
  createdAt: instantSchema,
});
export type SkillRevision = z.infer<typeof skillRevisionSchema>;

/** A check the host runs itself on an output. There is no check that asks a model. */
export const skillEvalCheckSchema = z.strictObject({
  kind: z.enum(["includes", "excludes"]),
  text: z.string().min(1).max(500),
});

export const skillEvalSuiteSchema = z
  .strictObject({
    suiteId: z.string().min(1).max(200),
    cases: z
      .array(
        z.strictObject({
          caseId: z.string().min(1).max(200),
          input: z.string().min(1).max(4_000),
          checks: z.array(skillEvalCheckSchema).min(1).max(20),
        }),
      )
      .min(SKILL_EVAL_CASES_MIN)
      .max(SKILL_EVAL_CASES_MAX),
  })
  .refine((suite) => new Set(suite.cases.map((entry) => entry.caseId)).size === suite.cases.length, "case ids must differ");
export type SkillEvalSuite = z.infer<typeof skillEvalSuiteSchema>;

/** One output of one case. It carries no score or opinion: what a runtime or model thinks of it is not evidence. */
export const skillEvalRunSchema = z.strictObject({
  arm: z.enum(["control", "candidate"]),
  runtimeId: z.string().min(1).max(200),
  caseId: z.string().min(1).max(200),
  output: z.string().max(SKILL_EVAL_OUTPUT_CHARS_MAX),
});
export type SkillEvalRun = z.infer<typeof skillEvalRunSchema>;

export const skillEvalVerdictSchema = z.enum(["improved", "no-difference", "regressed"]);
export type SkillEvalVerdict = z.infer<typeof skillEvalVerdictSchema>;

export const skillEvaluationSchema = z.strictObject({
  version: z.literal(SKILL_EVOLUTION_VERSION),
  evaluationId: z.string().min(1).max(200),
  skillName: skillNameSchema,
  candidateRevisionId: digestSchema,
  controlRevisionId: digestSchema,
  suite: skillEvalSuiteSchema,
  runs: z.array(skillEvalRunSchema).max(2 * SKILL_EVAL_CASES_MAX * SKILL_EVAL_RUNTIMES_MAX),
  /** Whether each arm passed each case on each runtime, as the host worked it out from `runs`. */
  results: z.array(
    z.strictObject({ caseId: z.string(), runtimeId: z.string(), control: z.boolean(), candidate: z.boolean() }),
  ),
  verdict: skillEvalVerdictSchema,
  evaluatedAt: instantSchema,
});
export type SkillEvaluation = z.infer<typeof skillEvaluationSchema>;

export const skillGenerationSchema = z.strictObject({
  generationId: z.string().min(1).max(200),
  skillName: skillNameSchema,
  revisionId: digestSchema,
  reason: z.enum(["baseline", "promoted", "rolled-back"]),
  /** The person who activated it; for an automatic rollback, the person who had activated what it goes back to. */
  activatedBy: principalIdSchema,
  activatedAt: instantSchema,
});
export type SkillGeneration = z.infer<typeof skillGenerationSchema>;
