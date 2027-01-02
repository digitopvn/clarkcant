import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rm, mkdtemp, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";

import { redactSecrets } from "@clarkcant/contracts";
import { remoteMatchesRepository } from "@clarkcant/signal-sources";

import type { RunGh } from "./core-improvement-pull-request.ts";

/**
 * The host's own publication of work an installed coding agent did on ClarkCant: the agent only changes files in its
 * working copy; the branch is pushed and the draft pull request opened from here, so that what leaves the node does not
 * depend on what an agent chose to run. Nothing is merged or released.
 */

export type RunGit = (args: readonly string[], cwd: string, env: Record<string, string>) => Promise<string>;

/**
 * Hooks, the file watcher and replace refs are off: the first two run programs that the work being published could have
 * put there, and the last would let it change what an ancestry check sees.
 */
export const runGit: RunGit = (args, cwd, env) =>
  new Promise((resolve, reject) => {
    execFile("git", ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", "-c", "core.useReplaceRefs=false", ...args], { cwd, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
  });

/**
 * `fetch` and `push` alone get the person's SSH agent, which no other command of the host and no coding agent is given.
 * Not when the repository's own config names the SSH command: the agent's work could have put a program there, and it
 * would run with the agent's socket.
 */
export function withSshAgent(git: RunGit, source: NodeJS.ProcessEnv = process.env): RunGit {
  return async (args, cwd, env) => {
    const socket = source["SSH_AUTH_SOCK"];
    if (socket === undefined || (args[0] !== "fetch" && args[0] !== "push")) return git(args, cwd, env);
    // Unset makes git exit non-zero, which is the ordinary case.
    const scope = await git(["config", "--show-scope", "--get", "core.sshCommand"], cwd, env).catch(() => "");
    return git(args, cwd, /^(?:local|worktree)\s/u.test(scope) ? env : { ...env, SSH_AUTH_SOCK: socket });
  };
}

/** What the card says. File names are the agent's, so none may add a line or turn the text around. */
export function publicationDescription(
  locale: "vi" | "en", input: { commit: string; branch: string; repository: string; files: readonly string[]; followUp?: boolean },
): string {
  const { commit, branch, repository, files, followUp } = input;
  const listed = files.slice(0, 12).map((name) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")).join(", ") + (files.length > 12 ? ", …" : "");
  const then = followUp
    ? { vi: "thêm vào pull request đang mở của nhánh này", en: "adding to that branch's open pull request" }
    : { vi: "và mở pull request nháp", en: "and open a draft pull request" };
  return locale === "vi"
    ? `Đẩy commit ${commit.slice(0, 12)} lên nhánh ${branch} của ${repository} ${then.vi}. Tệp thay đổi (${String(files.length)}): ${listed}`
    : `Push commit ${commit.slice(0, 12)} to the branch ${branch} of ${repository} ${then.en}. Changed files (${String(files.length)}): ${listed}`;
}

/** Where the default branch fetched from `origin` is kept. It is fetched again before every use, never trusted as found. */
const BASE_REF = "refs/clarkcant/base";
/** The open pull request's branch as `origin` has it now, for work added to it. */
const ONTO_REF = "refs/clarkcant/onto";

export async function fetchBranch(git: (...args: string[]) => Promise<string>, branch: string): Promise<string> {
  await git("fetch", "--no-tags", "origin", `+refs/heads/${branch}:${ONTO_REF}`);
  return (await git("rev-parse", "--verify", `${ONTO_REF}^{commit}`)).trim();
}

/** The default branch of `origin` as it is now: what work is based on, and what is already public. */
export async function fetchPublicBase(git: (...args: string[]) => Promise<string>): Promise<string> {
  await git("fetch", "--no-tags", "origin", `+HEAD:${BASE_REF}`);
  return (await git("rev-parse", "--verify", `${BASE_REF}^{commit}`)).trim();
}

export type HeldReason =
  | "nothing-changed" | "workflows-changed" | "secret-in-changes" | "wrong-remote" | "unpushed-base" | "local-commits"
  | "changed-since-asked" | "stopped" | "push-failed" | "pull-request-failed" | "pull-request-closed";

export type Publication =
  | { kind: "published" }
  /** The work stays on its branch in the task's copy. */
  | { kind: "held"; reason: HeldReason };

/** The one commit that passed every check, which is the only thing that may be pushed. */
export type Review = { kind: "ready"; commit: string; files: readonly string[] } | { kind: "held"; reason: HeldReason };

export interface PublishInput {
  path: string;
  /** The commit the work started from. */
  head: string;
  /** When the task was made, in milliseconds: nothing committed before it is the agent's work. */
  since: number;
  branch: string;
  /** The work adds to `branch`, which is already on `origin` with an open pull request, and starts from its commit. */
  followUp?: boolean;
  repository: string;
  hypothesisId: string;
  /** The evidence lines the host gave the agent, copied into the description. */
  evidence: string;
  agent: string;
  /** What the agent said at the end. It is quoted as its word, never as a check. */
  said: string;
  env: Record<string, string>;
  git?: RunGit;
  gh: RunGh;
  /** Whether an emergency stop holds now. Asked again before each thing that leaves the node. */
  stopped?: () => boolean;
  /** The commit the person approved. With it nothing is committed: the copy must be exactly what they were shown. */
  approved?: string;
}

export function pullRequestDescription(input: Pick<PublishInput, "evidence" | "agent" | "said">): string {
  const said = redactSecrets(input.said).trim().slice(0, 4000);
  return [
    "## Evidence",
    input.evidence,
    "",
    "## Verification",
    `The node ran no check of its own; the checks on this pull request are what has been verified. This is ${input.agent}'s own account, unchecked:`,
    "",
    ...(said === "" ? ["> It reported nothing."] : said.split("\n").map((line) => `> ${line}`)),
  ].join("\n");
}

const titleOf = (hypothesisId: string): string => `fix: address a recurring weakness (${hypothesisId})`.slice(0, 120);

/** Commit what the agent left, then check everything a push would make public. Nothing leaves the node here. */
export async function reviewImprovement(input: Omit<PublishInput, "gh" | "evidence" | "agent" | "said">): Promise<Review> {
  const held = (reason: HeldReason): Review => ({ kind: "held", reason });
  const run = withSshAgent(input.git ?? runGit);
  const git = (...args: string[]): Promise<string> => run(args, input.path, input.env);
  const lines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  try {
    const dirty = (await git("status", "--porcelain")).trim() !== "";
    if (input.approved !== undefined) {
      if (dirty || (await git("rev-parse", "--verify", "HEAD^{commit}")).trim() !== input.approved) return held("changed-since-asked");
    } else if (dirty) {
      await git("add", "-A");
      await git("commit", "-m", titleOf(input.hypothesisId));
    }
    const remotes = [
      ...lines(await git("remote", "get-url", "--all", "origin")),
      ...lines(await git("remote", "get-url", "--push", "--all", "origin")),
    ];
    if (remotes.length === 0 || !remotes.every((url) => remoteMatchesRepository(url, input.repository, "github.com"))) return held("wrong-remote");
    await fetchPublicBase(git);
    // A push carries every ancestor, so the work may only stand on what is already public.
    if (input.followUp) await fetchBranch(git, input.branch);
    const publicRef = input.followUp ? ONTO_REF : BASE_REF;
    if (!(await git("merge-base", "--is-ancestor", input.head, publicRef).then(() => true, () => false))) return held("unpushed-base");
    const range = `${BASE_REF}..HEAD`;
    if (input.followUp && (await git("rev-parse", "--verify", "HEAD^{commit}")).trim() === input.head) return held("nothing-changed");
    // Commits older than the task are the person's own, brought in by a merge, not what the agent did.
    const made = lines(await git("log", "--format=%ct", input.followUp ? `${input.head}..HEAD` : range));
    if (made.some((seconds) => Number(seconds) < Math.floor(input.since / 1000))) return held("local-commits");
    // NUL-separated so that no name is quoted, and without rename detection so that both ends of a move are listed.
    const files = (await git("diff", "--name-only", "-z", "--no-renames", `${BASE_REF}...HEAD`)).split("\0").filter((name) => name !== "");
    // A fix is added to a pull request already read, so the card names what this fix changes, not the whole of it.
    const changed = input.followUp
      ? (await git("diff", "--name-only", "-z", "--no-renames", input.head, "HEAD")).split("\0").filter((name) => name !== "")
      : files;
    if (files.length === 0 || changed.length === 0) return held("nothing-changed");
    // A pushed workflow runs with the repository's credentials before anyone has read it.
    if (files.some((name) => name.toLowerCase().startsWith(".github/"))) return held("workflows-changed");
    // Every commit is pushed, so every commit is read, a merge's own resolution included.
    const patches = await git("log", "-p", "--diff-merges=first-parent", "--format=", "--no-ext-diff", "--no-textconv", range);
    const added = patches.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++ ")).join("\n");
    const messages = await git("log", "--format=%B", range);
    if ([added, messages, files.join("\n")].some((text) => redactSecrets(text) !== text)) return held("secret-in-changes");
    return { kind: "ready", commit: (await git("rev-parse", "--verify", "HEAD^{commit}")).trim(), files: changed };
  } catch {
    return held("push-failed");
  }
}

/** Push exactly the reviewed commit and open the draft pull request. */
export async function sendImprovement(input: PublishInput, commit: string): Promise<Publication> {
  const held = (reason: HeldReason): Publication => ({ kind: "held", reason });
  if (input.stopped?.()) return held("stopped");
  try {
    await withSshAgent(input.git ?? runGit)(["push", "origin", `${commit}:refs/heads/${input.branch}`], input.path, input.env);
  } catch {
    return held("push-failed");
  }
  // The pull request is already there; the push was the whole of it.
  if (input.followUp) return { kind: "published" };
  if (input.stopped?.()) return held("stopped");
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), "clarkcant-pr-"));
    const body = join(folder, "body.md");
    await writeFile(body, pullRequestDescription(input), { mode: 0o600 });
    await input.gh(["pr", "create", "--repo", input.repository, "--head", input.branch, "--draft", "--title", titleOf(input.hypothesisId), "--body-file", body], input.env);
    return { kind: "published" };
  } catch {
    return held("pull-request-failed");
  } finally {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/**
 * What the approval card binds: the commit, where it goes and what is said about it. The host writes it and hashes it,
 * and only a person's decision on that card runs it.
 */
export interface PublishPayload {
  kind: "core-publish";
  version: 1;
  taskId: string;
  /** The commit the work started from, and the one reviewed and shown. */
  head: string;
  commit: string;
  path: string;
  branch: string;
  repository: string;
  agent: string;
  said: string;
  /** What the card names as the operation. */
  target: string;
}

export function publishPayload(input: Omit<PublishPayload, "kind" | "version" | "target">): string {
  let said = redactSecrets(input.said).trim().slice(0, 1500);
  for (;;) {
    const payload = JSON.stringify({
      kind: "core-publish", version: 1, ...input, said, target: `${input.repository} ${input.branch} @ ${input.commit.slice(0, 12)}`,
    } satisfies PublishPayload);
    // The card's payload is bounded, and what the agent said is the only part that can be cut.
    if (payload.length <= 4000 || said === "") return payload;
    said = said.slice(0, Math.floor(said.length / 2));
  }
}

export const publishDigest = (payload: string): string => `sha256:${createHash("sha256").update(payload).digest("hex")}`;

export function parsePublishPayload(payload: string): PublishPayload | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  if (record["kind"] !== "core-publish" || record["version"] !== 1) return undefined;
  const fields = ["taskId", "head", "commit", "path", "branch", "repository", "agent", "said", "target"] as const;
  return fields.every((field) => typeof record[field] === "string") ? (record as unknown as PublishPayload) : undefined;
}

const HELD: Record<HeldReason | "policy" | "refused" | "interrupted", { vi: string; en: string }> = {
  "nothing-changed": { vi: "không có thay đổi nào", en: "nothing was changed" },
  "workflows-changed": { vi: "thay đổi có sửa .github/, nên bạn cần xem và tự đẩy", en: "the changes touch .github/, so you need to read and push them yourself" },
  "secret-in-changes": { vi: "thay đổi có thứ trông như bí mật", en: "the changes contain something that looks like a secret" },
  "wrong-remote": { vi: "remote origin không trỏ tới kho của ClarkCant", en: "the origin remote does not point at ClarkCant's repository" },
  "unpushed-base": { vi: "công việc dựa trên commit chưa có trên nhánh mặc định của origin", en: "the work stands on commits that are not on origin's default branch" },
  "local-commits": { vi: "nhánh mang theo commit có trước task này", en: "the branch carries commits made before this task" },
  "changed-since-asked": { vi: "nhánh đã đổi sau khi bạn được hỏi", en: "the branch changed after you were asked" },
  stopped: { vi: "dừng khẩn cấp đang giữ mọi thứ lại", en: "an emergency stop is holding everything back" },
  refused: { vi: "bạn đã từ chối", en: "you refused it" },
  interrupted: { vi: "node dừng trước khi đẩy", en: "the node stopped before publishing" },
  "push-failed": { vi: "git không commit, tải hoặc đẩy được", en: "git could not commit, fetch or push" },
  "pull-request-failed": { vi: "nhánh đã được đẩy nhưng gh không mở được pull request", en: "the branch was pushed but gh could not open a pull request" },
  "pull-request-closed": { vi: "pull request không còn mở, hoặc không hỏi được GitHub", en: "the pull request is no longer open, or GitHub could not be asked" },
  policy: { vi: "chính sách thực thi hiện tại hoặc dừng khẩn cấp không cho phép đẩy", en: "the current execution policy or an emergency stop does not allow pushing" },
};

export function heldText(reason: keyof typeof HELD, branch: string, locale: "vi" | "en"): string {
  return locale === "vi"
    ? `Chưa mở pull request: ${HELD[reason].vi}. Công việc vẫn ở nhánh ${branch} trong bản sao của task.`
    : `No pull request was opened: ${HELD[reason].en}. The work stays on the branch ${branch} in the task's copy.`;
}
