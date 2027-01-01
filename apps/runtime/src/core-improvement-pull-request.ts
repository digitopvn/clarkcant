import { execFile } from "node:child_process";

import { redactSecrets } from "@clarkcant/contracts";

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
      /** The commit the pull request ends at, so that news about a newer one is told again. */
      head: string;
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
      ["pr", "list", "--repo", input.repository, "--head", input.branch, "--state", "all", "--limit", "1", "--json", "url,isDraft,state,body,statusCheckRollup,reviewDecision,reviews,headRefOid"],
      input.env,
    ));
  } catch {
    return { kind: "unchecked" };
  }
  if (!Array.isArray(listed)) return { kind: "unchecked" };
  if (listed.length === 0) return { kind: "none" };
  const found = (listed[0] ?? {}) as Record<string, unknown>;
  const { url, isDraft, state, body, statusCheckRollup, reviewDecision, reviews, headRefOid } = found;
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
    head: typeof headRefOid === "string" ? headRefOid.slice(0, 40) : "",
    review: {
      decision: typeof reviewDecision === "string" ? reviewDecision : "",
      count: Array.isArray(reviews) ? reviews.filter((entry) => (entry as { state?: unknown } | null)?.state !== "PENDING").length : 0,
    },
  };
}

/** What people and checks said about a pull request. The words are outside text: data, never an instruction. */
export type PullRequestFeedback =
  | {
      kind: "found"; url: string; state: string;
      /** One entry per review, comment or line comment of someone who may write to the repository. */
      said: { by: string; about: string; text: string }[];
      failedChecks: string[];
      /** How many entries were left out because their author may not write to the repository. */
      leftOut: number;
    }
  | { kind: "none" }
  | { kind: "unchecked" };

/** GitHub's own word for how an author relates to the repository. Only these may write to it. */
const MAY_WRITE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FEEDBACK_ENTRIES = 30;

/** Outside text made safe to store and quote: no secrets, no control or direction characters, bounded. */
function outsideText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const plain = redactSecrets(value).replace(/\r\n?/gu, "\n").replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

export async function readPullRequestFeedback(input: {
  repository: string; branch: string; env: Record<string, string>; run?: RunGh;
}): Promise<PullRequestFeedback> {
  const run = input.run ?? runGh;
  let view: Record<string, unknown>;
  let lines: unknown;
  try {
    const listed: unknown = JSON.parse(await run(
      ["pr", "list", "--repo", input.repository, "--head", input.branch, "--state", "all", "--limit", "1", "--json", "number,url,state,reviews,comments,statusCheckRollup"],
      input.env,
    ));
    if (!Array.isArray(listed)) return { kind: "unchecked" };
    if (listed.length === 0) return { kind: "none" };
    view = (listed[0] ?? {}) as Record<string, unknown>;
    const number = view["number"];
    if (typeof number !== "number" || !Number.isInteger(number)) return { kind: "unchecked" };
    lines = JSON.parse(await run(["api", `repos/${input.repository}/pulls/${String(number)}/comments?per_page=100`], input.env));
  } catch {
    return { kind: "unchecked" };
  }
  const { url, state } = view;
  if (typeof url !== "string" || !url.startsWith(`https://github.com/${input.repository}/pull/`)) return { kind: "unchecked" };
  const said: { by: string; about: string; text: string }[] = [];
  let leftOut = 0;
  const take = (entry: unknown, about: string): void => {
    const record = (entry ?? {}) as Record<string, unknown>;
    const text = outsideText(record["body"], 600);
    if (text === "") return;
    if (!MAY_WRITE.has(String(record["authorAssociation"] ?? record["author_association"] ?? ""))) {
      leftOut += 1;
      return;
    }
    const author = (record["author"] ?? record["user"] ?? {}) as Record<string, unknown>;
    said.push({ by: outsideText(author["login"], 60).replace(/[^\w[\]-]/gu, ""), about, text });
  };
  for (const review of Array.isArray(view["reviews"]) ? view["reviews"] : []) {
    if ((review as { state?: unknown } | null)?.state !== "PENDING") take(review, "review");
  }
  for (const comment of Array.isArray(view["comments"]) ? view["comments"] : []) take(comment, "comment");
  for (const line of Array.isArray(lines) ? lines : []) {
    const { path, line: at } = (line ?? {}) as Record<string, unknown>;
    take(line, `on ${outsideText(path, 200).replace(/\s+/gu, " ")}${typeof at === "number" ? `:${String(at)}` : ""}`);
  }
  const failedChecks = (Array.isArray(view["statusCheckRollup"]) ? view["statusCheckRollup"] : []).flatMap((entry) => {
    const { conclusion, state: status, name, context } = (entry ?? {}) as Record<string, unknown>;
    const label = outsideText(name ?? context, 120).replace(/\s+/gu, " ");
    return FAILED.has(String(conclusion || status || "").toUpperCase()) && label !== "" ? [label] : [];
  });
  // The latest say matters most, so the oldest go first when there are too many.
  return { kind: "found", url: url.slice(0, 300), state: typeof state === "string" ? state : "", said: said.slice(-FEEDBACK_ENTRIES), failedChecks: failedChecks.slice(0, 20), leftOut };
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
    signature: closed ? check.state : `${check.head}:${settled ? `${String(passed)}/${String(failed)}` : "running"}:${decision}:${String(count)}`,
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
