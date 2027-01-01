import { execFile } from "node:child_process";

import { findExecutable } from "./coding-agents/discovery.ts";

/**
 * Whether the pull request a core-improvement run was asked to open is really there, asked of GitHub by the host. What
 * the worker says it did is not what this reports.
 */

/** Runs `gh` with these arguments and answers what it printed; rejects when `gh` cannot be run or refuses. */
export type RunGh = (args: readonly string[], env: Record<string, string>) => Promise<string>;

export type PullRequestCheck =
  | {
      kind: "found"; url: string; draft: boolean; state: string; body: "complete" | "incomplete";
      checks: { passed: number; failed: number; pending: number };
      /** What reviewers decided, and how many reviews were submitted. Their words are not read. */
      review: { decision: string; count: number };
    }
  | { kind: "none" }
  | { kind: "unchecked" };

const EVIDENCE_SECTION = /^[ \t]*(?:#{1,4}[ \t]*)?Evidence\b/imu;
/** A `Verification` heading with something under it, or on its own line after a colon. */
const VERIFICATION_SECTION = /^[ \t]*(?:#{1,4}[ \t]*)?Verification\b[ \t]*(?::[ \t]*\S|:?[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?!#)\S)/imu;

/** What a pull request body for this work lacks, or nothing. */
export function pullRequestBodyProblem(body: string, hypothesisId: string): string | undefined {
  if (!EVIDENCE_SECTION.test(body) || !body.includes(hypothesisId)) return "the Evidence section with the hypothesis line";
  if (!VERIFICATION_SECTION.test(body)) return "a Verification section saying what was run and what it reported";
  return undefined;
}

/**
 * The program and arguments `gh` is started with. Never through a shell: arguments hold spaces and paths that a shell
 * would split or read as syntax.
 */
export function ghCommand(args: readonly string[], env: Record<string, string>, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } | undefined {
  const program = findExecutable("gh", env["PATH"] ?? env["Path"], platform);
  return program === undefined || program === "shim" ? undefined : { file: program.path, args: [...(program.args ?? []), ...args] };
}

export const runGh: RunGh = (args, env) =>
  new Promise((resolve, reject) => {
    const command = ghCommand(args, env);
    if (command === undefined) {
      reject(new Error("gh is not installed."));
      return;
    }
    execFile(command.file, command.args, { env, timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
  });

const FAILED = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

export async function checkPullRequest(input: {
  repository: string;
  branch: string;
  hypothesisId: string;
  env: Record<string, string>;
  run?: RunGh;
}): Promise<PullRequestCheck> {
  let listed: unknown;
  try {
    listed = JSON.parse(await (input.run ?? runGh)(
      ["pr", "list", "--repo", input.repository, "--head", input.branch, "--state", "all", "--limit", "1", "--json", "url,isDraft,state,body,statusCheckRollup,reviewDecision,reviews"],
      input.env,
    ));
  } catch {
    return { kind: "unchecked" };
  }
  if (!Array.isArray(listed)) return { kind: "unchecked" };
  if (listed.length === 0) return { kind: "none" };
  const found = (listed[0] ?? {}) as Record<string, unknown>;
  const { url, isDraft, state, body, statusCheckRollup, reviewDecision, reviews } = found;
  if (typeof url !== "string" || !url.startsWith(`https://github.com/${input.repository}/pull/`)) return { kind: "unchecked" };
  const checks = { passed: 0, failed: 0, pending: 0 };
  for (const entry of Array.isArray(statusCheckRollup) ? statusCheckRollup : []) {
    const { conclusion, state: status } = (entry ?? {}) as Record<string, unknown>;
    const said = String(conclusion || status || "").toUpperCase();
    checks[FAILED.has(said) ? "failed" : PASSED.has(said) ? "passed" : "pending"] += 1;
  }
  return {
    kind: "found",
    url: url.slice(0, 300),
    draft: isDraft === true,
    state: typeof state === "string" ? state : "",
    body: pullRequestBodyProblem(typeof body === "string" ? body : "", input.hypothesisId) === undefined ? "complete" : "incomplete",
    checks,
    review: {
      decision: typeof reviewDecision === "string" ? reviewDecision : "",
      count: Array.isArray(reviews) ? reviews.filter((entry) => (entry as { state?: unknown } | null)?.state !== "PENDING").length : 0,
    },
  };
}

/**
 * What is worth telling the owner about a pull request after the run: its checks finished, someone reviewed it, or it
 * was merged or closed. `signature` changes only when one of those does.
 */
export function pullRequestNews(check: PullRequestCheck, locale: "vi" | "en"): { signature: string; title: string; body: string; failed: boolean } | undefined {
  if (check.kind !== "found") return undefined;
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  const { passed, failed, pending } = check.checks;
  const settled = pending === 0 && passed + failed > 0;
  const { decision, count } = check.review;
  const closed = check.state === "MERGED" || check.state === "CLOSED";
  if (!closed && !settled && count === 0) return undefined;
  const parts = [
    ...(check.state === "MERGED" ? [say("Đã được merge.", "It was merged.")] : []),
    ...(check.state === "CLOSED" ? [say("Đã bị đóng mà không merge.", "It was closed without merging.")] : []),
    ...(!closed && settled
      ? [failed === 0
          ? say(`Kiểm tra tự động đã đạt (${String(passed)}).`, `Automatic checks passed (${String(passed)}).`)
          : say(`${String(failed)} kiểm tra tự động bị lỗi.`, `${String(failed)} automatic check(s) failed.`)]
      : []),
    ...(!closed && count > 0
      ? [decision === "CHANGES_REQUESTED"
          ? say("Người review yêu cầu sửa.", "A reviewer asked for changes.")
          : decision === "APPROVED"
            ? say("Đã được review chấp thuận.", "It was approved in review.")
            : say(`Có ${String(count)} review.`, `It has ${String(count)} review(s).`)]
      : []),
  ];
  return {
    signature: closed ? check.state : `${settled ? `${String(passed)}/${String(failed)}` : "running"}:${decision}:${String(count)}`,
    title: say("Pull request cải tiến ClarkCant có tin mới", "News on the ClarkCant improvement pull request"),
    body: `${parts.join(" ")} ${check.url}`,
    failed: !closed && (failed > 0 || decision === "CHANGES_REQUESTED"),
  };
}

/** The host's own line under the report, in the owner's language. */
export function pullRequestText(check: PullRequestCheck, branch: string, locale: "vi" | "en"): string {
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  if (check.kind === "unchecked") {
    return say("Chưa kiểm tra được trên GitHub, nên chưa biết pull request có tồn tại không.", "GitHub could not be asked, so it is not known whether a pull request exists.");
  }
  if (check.kind === "none") {
    return say(`Đã kiểm tra trên GitHub: chưa có pull request nào cho nhánh ${branch}.`, `Checked on GitHub: there is no pull request for the branch ${branch}.`);
  }
  const { passed, failed, pending } = check.checks;
  const kind = check.draft ? say("pull request nháp", "a draft pull request") : say("pull request (không ở dạng nháp)", "a pull request that is not a draft");
  const checks = passed + failed + pending === 0
    ? say("Chưa có kiểm tra tự động nào.", "No automatic checks are reported yet.")
    : say(
        `Kiểm tra tự động: ${String(passed)} đạt, ${String(failed)} lỗi, ${String(pending)} đang chờ.`,
        `Automatic checks: ${String(passed)} passed, ${String(failed)} failed, ${String(pending)} pending.`,
      );
  const lacking = check.body === "complete"
    ? ""
    : say(" Mô tả của nó thiếu phần bằng chứng hoặc phần kiểm chứng.", " Its description lacks the evidence or the verification section.");
  return `${say("Đã kiểm tra trên GitHub", "Checked on GitHub")}: ${kind} ${check.url}. ${checks}${lacking}`;
}
