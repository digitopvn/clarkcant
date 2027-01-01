import type { SkillEvalRun, SkillEvalSuite, SkillEvalVerdict, SkillEvaluation, SkillReach } from "@clarkcant/contracts";

/** The pure rules skill revisions are held to: what a text reaches, what an evaluation shows and when a trial failed. */

/** Outcomes a trial needs before it can count as healthy. */
export const SKILL_TRIAL_MIN_OUTCOMES = 5;
/** The largest share of failed outcomes a healthy trial has. */
export const SKILL_TRIAL_FAILURE_SHARE_MAX = 0.2;
/** Failures it takes to call a trial regressed, so that one bad run never does. */
export const SKILL_TRIAL_MIN_FAILURES = 2;
/** How many of the latest outcomes are looked at, so that a long good history cannot hide a new regression. */
export const SKILL_TRIAL_WINDOW = 20;

export type SkillTrialState = "collecting" | "healthy" | "regressed";

/** `failed` is in the order the outcomes were recorded. */
export function skillTrialState(failed: readonly boolean[]): SkillTrialState {
  const recent = failed.slice(-SKILL_TRIAL_WINDOW);
  const failures = recent.filter(Boolean).length;
  const share = failures / Math.max(recent.length, SKILL_TRIAL_MIN_OUTCOMES);
  if (failures >= SKILL_TRIAL_MIN_FAILURES && share > SKILL_TRIAL_FAILURE_SHARE_MAX) return "regressed";
  return recent.length >= SKILL_TRIAL_MIN_OUTCOMES && share <= SKILL_TRIAL_FAILURE_SHARE_MAX ? "healthy" : "collecting";
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort().slice(0, 200);
}

/** The names under `allowed-tools` in the frontmatter, written as one line or as a list. */
function allowedTools(content: string): string[] {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(content)?.[1] ?? "";
  const lines = frontmatter.split(/\r?\n/u);
  const at = lines.findIndex((line) => /^allowed-tools\s*:/iu.test(line));
  if (at === -1) return [];
  const values = [(lines[at] ?? "").replace(/^[^:]*:/u, "")];
  for (const line of lines.slice(at + 1)) {
    if (!/^(?:\s+|-)/u.test(line)) break;
    values.push(line.replace(/^\s*-\s*/u, ""));
  }
  // A comma or space inside brackets belongs to the entry, as in `Bash(git log, git diff)`.
  return (values.join(",").replace(/^\s*\[|\]\s*(?=,*$)/gu, "").match(/(?:[^\s,()"']+(?:\([^)]*\))?)/gu) ?? []).map(
    (name) => name.slice(0, 200),
  );
}

export function skillReachOf(content: string): SkillReach {
  const hosts = [...content.matchAll(/\b(?:https?|wss?|ftp):\/\/(?:[^\s/@"'`<>]*@)?(\[[^\]\s]+\]|[^\s/:?#"'`<>)\]]+)/giu)];
  const paths = [
    ...content.matchAll(/(?<![\w./:-])((?:~\/|\$HOME\/|\$\{HOME\}\/|\.\.\/|\/(?:etc|home|Users|var|root|tmp|opt)\/|[A-Za-z]:\\)[^\s"'`<>)\]]*)/gu),
  ];
  return {
    tools: sorted(allowedTools(content)),
    networkHosts: sorted(hosts.map((match) => (match[1] ?? "").toLowerCase().replace(/\.+$/u, "").slice(0, 300)).filter(Boolean)),
    paths: sorted(paths.map((match) => (match[1] ?? "").replace(/[.,;:]+$/u, "").slice(0, 500))),
  };
}

/** What `next` names that `current` does not. */
export function addedSkillReach(current: SkillReach, next: SkillReach): SkillReach {
  const added = (before: readonly string[], after: readonly string[]): string[] => after.filter((item) => !before.includes(item));
  return {
    tools: added(current.tools, next.tools),
    networkHosts: added(current.networkHosts, next.networkHosts),
    paths: added(current.paths, next.paths),
  };
}

export function skillReachItems(reach: SkillReach): string[] {
  return [
    ...reach.tools.map((item) => `tool:${item}`),
    ...reach.networkHosts.map((item) => `host:${item}`),
    ...reach.paths.map((item) => `path:${item}`),
  ];
}

export type SkillScore = { ok: true; results: SkillEvaluation["results"]; verdict: SkillEvalVerdict } | { ok: false; message: string };

/**
 * Both arms must have run every case on every runtime that ran any, once. A case the control passed and the candidate
 * failed is a regression whatever else improved: results are counted, never averaged away or voted on.
 */
export function scoreSkillEvaluation(suite: SkillEvalSuite, runs: readonly SkillEvalRun[]): SkillScore {
  const runtimes = [...new Set(runs.map((run) => run.runtimeId))].sort();
  if (runtimes.length === 0) return { ok: false, message: "there are no runs" };
  const key = (arm: string, runtimeId: string, caseId: string): string => JSON.stringify([arm, runtimeId, caseId]);
  const outputs = new Map(runs.map((run) => [key(run.arm, run.runtimeId, run.caseId), run.output]));
  if (outputs.size !== runs.length) return { ok: false, message: "a case was run twice on one arm and runtime" };
  if (runs.length !== 2 * runtimes.length * suite.cases.length) {
    return { ok: false, message: "each runtime must run every case of the suite on both arms, and no other case" };
  }

  const results: SkillEvaluation["results"] = [];
  for (const runtimeId of runtimes) {
    for (const entry of suite.cases) {
      const control = outputs.get(key("control", runtimeId, entry.caseId));
      const candidate = outputs.get(key("candidate", runtimeId, entry.caseId));
      if (control === undefined || candidate === undefined) {
        return { ok: false, message: `case ${entry.caseId} is missing a run on ${runtimeId}` };
      }
      const passes = (output: string): boolean =>
        entry.checks.every((check) => output.includes(check.text) === (check.kind === "includes"));
      results.push({ caseId: entry.caseId, runtimeId, control: passes(control), candidate: passes(candidate) });
    }
  }
  const verdict: SkillEvalVerdict = results.some((result) => result.control && !result.candidate)
    ? "regressed"
    : results.some((result) => !result.control && result.candidate)
      ? "improved"
      : "no-difference";
  return { ok: true, results, verdict };
}
