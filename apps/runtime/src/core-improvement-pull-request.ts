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
      /** What the description says under `Verification`, line by line, and what GitHub ran to set it against. */
      claims: string[];
      ran: { name: string; outcome: Outcome; jobId?: string }[];
    }
  | { kind: "none" }
  | { kind: "unchecked" };

/** How one check or step came out. A skipped one did not run, so it bears nothing out. */
export type Outcome = "passed" | "failed" | "pending" | "skipped";

const EVIDENCE_SECTION = /^[ \t]*(?:#{1,4}[ \t]*)?Evidence\b/imu;
/** A `Verification` heading with something under it, or on its own line after a colon. */
const VERIFICATION_SECTION = /^[ \t]*(?:#{1,4}[ \t]*)?Verification\b[ \t]*(?::[ \t]*\S|:?[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?!#)\S)/imu;

const outcomeOf = (conclusion: unknown, status: unknown): Outcome => {
  const said = String(conclusion || status || "").toUpperCase();
  return FAILED.has(said) ? "failed" : said === "SKIPPED" || said === "NEUTRAL" ? "skipped" : said === "SUCCESS" ? "passed" : "pending";
};

/** The lines under the `Verification` heading, without quote and list marks and without the host's own sentence. */
function claimLines(body: string): string[] {
  const start = /^[ \t]*(?:#{1,4}[ \t]*)?Verification\b[ \t]*:?/imu.exec(body);
  if (start === null) return [];
  const rest = body.slice(start.index + start[0].length);
  const end = /^[ \t]*(?:#{1,4}[ \t]+\S|Evidence\b)/imu.exec(rest);
  return rest.slice(0, end?.index).split("\n")
    .map((line) => line.replace(/^[ \t]*(?:>[ \t]*)*(?:[-*+][ \t]+|\d+\.[ \t]+)?/u, "").trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line) && !line.startsWith("The node ran no check of its own") && line !== "It reported nothing.")
    .slice(0, 60);
}

/** Words to match by: lower case, without what stands in brackets (a matrix), a plural taken as its singular. */
const wordsOf = (text: string): string[] =>
  text.replace(/\([^)]*\)/gu, " ").toLowerCase().split(/[^a-z0-9]+/u).filter((word) => word !== "")
    .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));

/** Steps every job has, which say nothing about the change. */
const HOUSEKEEPING = /^(?:set up\b|post |complete job|check ?out\b|run actions\/)/iu;
const RANK: Record<Outcome, number> = { failed: 3, pending: 2, passed: 1, skipped: 0 };

/**
 * The description's verification lines set against what GitHub ran: a check or step is named by a line when the line
 * has all the words of its name. That shows only that something of that name ran and how it ended, never that the line
 * is true, and a line naming nothing GitHub ran cannot be checked at all.
 */
export function verificationClaims(claims: readonly string[], ran: readonly { name: string; outcome: Outcome }[]): {
  named: Record<Outcome, string[]>; unmatched: number;
} {
  const byName = new Map<string, { label: string; words: string[]; outcome: Outcome }>();
  for (const { name, outcome } of ran) {
    const words = wordsOf(name);
    if (HOUSEKEEPING.test(name) || words.length === 0 || words.join(" ") === "check") continue;
    const key = words.join(" ");
    const known = byName.get(key);
    if (known === undefined) byName.set(key, { label: name.replace(/\s*\([^)]*\)/gu, "").trim().slice(0, 60), words, outcome });
    else if (RANK[outcome] > RANK[known.outcome]) known.outcome = outcome;
  }
  const named: Record<Outcome, string[]> = { passed: [], failed: [], pending: [], skipped: [] };
  const mentioned = new Set<string>();
  let unmatched = 0;
  for (const line of claims) {
    const said = new Set(wordsOf(line));
    let matched = false;
    for (const [key, { words }] of byName) {
      if (!words.every((word) => said.has(word))) continue;
      matched = true;
      mentioned.add(key);
    }
    if (!matched) unmatched += 1;
  }
  for (const key of mentioned) {
    const { label, outcome } = byName.get(key) ?? { label: key, outcome: "pending" as const };
    named[outcome].push(label);
  }
  return { named, unmatched };
}

/** The host's line about the description's verification claims, or nothing when it has none. */
export function claimsText(claims: readonly string[], ran: readonly { name: string; outcome: Outcome }[], locale: "vi" | "en"): string {
  if (claims.length === 0) return "";
  const say = (vi: string, en: string): string => (locale === "vi" ? vi : en);
  const { named, unmatched } = verificationClaims(claims, ran);
  const parts = ([
    ["passed", say("đạt", "passed")], ["failed", say("lỗi", "failed")], ["pending", say("chưa xong", "not finished")],
    ["skipped", say("bị bỏ qua, không chạy", "skipped, so it did not run")],
  ] as const).flatMap(([outcome, word]) => (named[outcome].length === 0 ? [] : [`${word}: ${named[outcome].slice(0, 8).join(", ")}`]));
  const matched = parts.length === 0
    ? say("không dòng nào nhắc tới kiểm tra hay bước nào GitHub đã chạy", "no line names a check or step GitHub ran")
    : parts.join("; ");
  const rest = unmatched === 0 ? "" : say(
    ` ${String(unmatched)} dòng không đối chiếu được.`,
    ` ${String(unmatched)} line(s) could not be checked.`,
  );
  return say(
    `Phần Verification đối chiếu theo tên với GitHub: ${matched}.${rest} Khớp tên không chứng minh điều dòng đó nói.`,
    `The Verification section set against GitHub by name: ${matched}.${rest} A matching name does not prove what the line says.`,
  );
}

/** The steps of the jobs behind the checks, which is where a lint or a test run has its own name and result. */
export async function checkedSteps(input: {
  repository: string; jobIds: readonly string[]; env: Record<string, string>; run?: RunGh;
}): Promise<{ name: string; outcome: Outcome }[]> {
  const jobs = await Promise.all(input.jobIds.slice(0, 16).map(async (jobId) => {
    try {
      const job: unknown = JSON.parse(await (input.run ?? runGh)(["api", `repos/${input.repository}/actions/jobs/${jobId}`], input.env));
      const steps = (job as { steps?: unknown } | null)?.steps;
      return (Array.isArray(steps) ? steps : []).flatMap((step) => {
        const { name, conclusion, status } = (step ?? {}) as Record<string, unknown>;
        return typeof name === "string" ? [{ name: name.slice(0, 120), outcome: outcomeOf(conclusion, status) }] : [];
      });
    } catch {
      // A job that cannot be read leaves its steps unknown, and the claims about them unchecked.
      return [];
    }
  }));
  return jobs.flat();
}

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

/**
 * The node's own pull request for a branch, or null. `gh pr list --head` matches the branch name alone, so a fork's
 * pull request from a branch of the same name is listed too, and that name is public once the real one is. Only a pull
 * request from this repository into its default branch is ours. Anyone can open the others, so they are never read.
 */
async function ownPullRequest(
  run: RunGh, repository: string, branch: string, env: Record<string, string>, fields: string,
): Promise<Record<string, unknown> | null> {
  const repo: unknown = JSON.parse(await run(["api", `repos/${repository}`], env));
  const base = (repo as { default_branch?: unknown } | null)?.default_branch;
  if (typeof base !== "string" || base === "") throw new Error("The default branch is not known.");
  const listed: unknown = JSON.parse(await run(
    ["pr", "list", "--repo", repository, "--head", branch, "--base", base, "--state", "all", "--limit", "100",
      "--json", `${fields},isCrossRepository,baseRefName`],
    env,
  ));
  if (!Array.isArray(listed)) throw new Error("GitHub did not answer with a list.");
  const own = (listed as (Record<string, unknown> | null)[]).find((entry) => entry?.["isCrossRepository"] === false && entry["baseRefName"] === base);
  return own ?? null;
}

export async function checkPullRequest(input: {
  repository: string;
  branch: string;
  hypothesisId: string;
  env: Record<string, string>;
  run?: RunGh;
}): Promise<PullRequestCheck> {
  let found: Record<string, unknown> | null;
  try {
    found = await ownPullRequest(input.run ?? runGh, input.repository, input.branch, input.env, "url,isDraft,state,body,statusCheckRollup,reviewDecision,reviews,headRefOid");
  } catch {
    return { kind: "unchecked" };
  }
  if (found === null) return { kind: "none" };
  const { url, isDraft, state, body, statusCheckRollup, reviewDecision, reviews, headRefOid } = found;
  if (typeof url !== "string" || !url.startsWith(`https://github.com/${input.repository}/pull/`)) return { kind: "unchecked" };
  const checks = { passed: 0, failed: 0, pending: 0 };
  const ran: { name: string; outcome: Outcome; jobId?: string }[] = [];
  for (const entry of Array.isArray(statusCheckRollup) ? statusCheckRollup : []) {
    const { conclusion, state: status, name, context, detailsUrl } = (entry ?? {}) as Record<string, unknown>;
    const said = String(conclusion || status || "").toUpperCase();
    checks[FAILED.has(said) ? "failed" : PASSED.has(said) ? "passed" : "pending"] += 1;
    const label = name ?? context;
    const jobId = typeof detailsUrl === "string" ? /\/actions\/runs\/\d+\/job\/(\d+)/u.exec(detailsUrl)?.[1] : undefined;
    if (typeof label === "string") ran.push({ name: label.slice(0, 120), outcome: outcomeOf(conclusion, status), ...(jobId === undefined ? {} : { jobId }) });
  }
  return {
    kind: "found",
    url: url.slice(0, 300),
    draft: isDraft === true,
    state: typeof state === "string" ? state : "",
    body: pullRequestBodyProblem(typeof body === "string" ? body : "", input.hypothesisId) === undefined ? "complete" : "incomplete",
    checks,
    head: typeof headRefOid === "string" ? headRefOid.slice(0, 40) : "",
    claims: claimLines(typeof body === "string" ? body : ""),
    ran,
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
      /** How many entries were left out because their author's write access was not confirmed. */
      leftOut: number;
    }
  | { kind: "none" }
  | { kind: "unchecked" };

/**
 * GitHub's own word for how an author relates to the repository. It is not a grant: a member of the organisation or a
 * read or triage collaborator cannot write, so each of these authors' permission is asked for as well.
 */
const MAY_BE_ABLE_TO_WRITE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
/** What the permission endpoint calls write access; it reports maintain as `write` and triage as `read`. */
const WRITES = new Set(["admin", "maintain", "write"]);
/** How many different authors are asked about; anyone past this is left out. */
const AUTHORS_ASKED = 20;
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
    const own = await ownPullRequest(run, input.repository, input.branch, input.env, "number,url,state,reviews,comments,statusCheckRollup");
    if (own === null) return { kind: "none" };
    view = own;
    const number = view["number"];
    if (typeof number !== "number" || !Number.isInteger(number)) return { kind: "unchecked" };
    // Newest first, so that a long review drops its oldest line comments and not the ones just written.
    lines = JSON.parse(await run(["api", `repos/${input.repository}/pulls/${String(number)}/comments?per_page=100&sort=created&direction=desc`], input.env));
  } catch {
    return { kind: "unchecked" };
  }
  const { url, state } = view;
  if (typeof url !== "string" || !url.startsWith(`https://github.com/${input.repository}/pull/`)) return { kind: "unchecked" };
  const entries: { login: string; about: string; text: string; at: string }[] = [];
  let leftOut = 0;
  const take = (entry: unknown, about: string): void => {
    const record = (entry ?? {}) as Record<string, unknown>;
    const text = outsideText(record["body"], 600);
    if (text === "") return;
    const author = (record["author"] ?? record["user"] ?? {}) as Record<string, unknown>;
    const login = typeof author["login"] === "string" ? author["login"] : "";
    // A login goes into the path of the permission question, so only GitHub's own shape of one is taken.
    if (!MAY_BE_ABLE_TO_WRITE.has(String(record["authorAssociation"] ?? record["author_association"] ?? "")) || !/^[a-z\d][a-z\d-]{0,38}$/iu.test(login)) {
      leftOut += 1;
      return;
    }
    const at = record["submittedAt"] ?? record["createdAt"] ?? record["created_at"];
    entries.push({ login, about, text, at: typeof at === "string" ? at : "" });
  };
  for (const review of Array.isArray(view["reviews"]) ? view["reviews"] : []) {
    if ((review as { state?: unknown } | null)?.state !== "PENDING") take(review, "review");
  }
  for (const comment of Array.isArray(view["comments"]) ? view["comments"] : []) take(comment, "comment");
  for (const line of Array.isArray(lines) ? lines : []) {
    const { path, line: at } = (line ?? {}) as Record<string, unknown>;
    take(line, `on ${outsideText(path, 200).replace(/\s+/gu, " ")}${typeof at === "number" ? `:${String(at)}` : ""}`);
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  // The newest authors are asked first, so that a crowd of older ones cannot use up the questions.
  const writes = new Map<string, boolean>();
  for (const { login } of entries.toReversed()) {
    if (writes.has(login) || writes.size >= AUTHORS_ASKED) continue;
    try {
      const answer: unknown = JSON.parse(await run(["api", `repos/${input.repository}/collaborators/${login}/permission`], input.env));
      writes.set(login, WRITES.has(String((answer as { permission?: unknown } | null)?.permission)));
    } catch {
      // Access that cannot be confirmed is not access.
      writes.set(login, false);
    }
  }
  const said = entries.flatMap(({ login, about, text }) => (writes.get(login) === true ? [{ by: login, about, text }] : []));
  leftOut += entries.length - said.length;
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
