import { execFile } from "node:child_process";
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

/** Hooks and the file watcher are off: both run programs that the work being published could have put there. */
export const runGit: RunGit = (args, cwd, env) =>
  new Promise((resolve, reject) => {
    execFile("git", ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", ...args], { cwd, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
  });

export type Publication =
  | { kind: "published" }
  /** The work stays on its branch in the task's copy. */
  | { kind: "held"; reason: "nothing-changed" | "workflows-changed" | "secret-in-changes" | "wrong-remote" | "push-failed" | "pull-request-failed" };

export interface PublishInput {
  path: string;
  /** The commit the work started from. */
  head: string;
  branch: string;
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

export async function publishImprovement(input: PublishInput): Promise<Publication> {
  const held = (reason: Extract<Publication, { kind: "held" }>["reason"]): Publication => ({ kind: "held", reason });
  const git = (...args: string[]): Promise<string> => (input.git ?? runGit)(args, input.path, input.env);
  const title = `fix: address a recurring weakness (${input.hypothesisId})`.slice(0, 120);
  try {
    if ((await git("status", "--porcelain")).trim() !== "") {
      await git("add", "-A");
      await git("commit", "-m", title);
    }
    const changed = (await git("diff", "--name-only", input.head, "HEAD")).split("\n").filter((line) => line.trim() !== "");
    if (changed.length === 0) return held("nothing-changed");
    // A pushed workflow runs with the repository's credentials before anyone has read it.
    if (changed.some((path) => path.startsWith(".github/"))) return held("workflows-changed");
    // Every commit is pushed, so every commit is read, not only what the last one left.
    const patches = await git("log", "-p", "--format=", "--no-ext-diff", "--no-textconv", `${input.head}..HEAD`);
    const added = patches.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++ ")).join("\n");
    const messages = await git("log", "--format=%B", `${input.head}..HEAD`);
    if ([added, messages].some((text) => redactSecrets(text) !== text)) return held("secret-in-changes");
    const remote = (await git("remote", "get-url", "--push", "--all", "origin")).trim().split("\n");
    if (!remote.every((url) => remoteMatchesRepository(url, input.repository, "github.com"))) return held("wrong-remote");
    await git("push", "origin", `HEAD:refs/heads/${input.branch}`);
  } catch {
    return held("push-failed");
  }
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), "clarkcant-pr-"));
    const body = join(folder, "body.md");
    await writeFile(body, pullRequestDescription(input), { mode: 0o600 });
    await input.gh(["pr", "create", "--repo", input.repository, "--head", input.branch, "--draft", "--title", title, "--body-file", body], input.env);
    return { kind: "published" };
  } catch {
    return held("pull-request-failed");
  } finally {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

const HELD: Record<Extract<Publication, { kind: "held" }>["reason"] | "policy", { vi: string; en: string }> = {
  "nothing-changed": { vi: "không có thay đổi nào", en: "nothing was changed" },
  "workflows-changed": { vi: "thay đổi có sửa .github/, nên bạn cần xem và tự đẩy", en: "the changes touch .github/, so you need to read and push them yourself" },
  "secret-in-changes": { vi: "thay đổi có thứ trông như bí mật", en: "the changes contain something that looks like a secret" },
  "wrong-remote": { vi: "remote origin không trỏ tới kho của ClarkCant", en: "the origin remote does not point at ClarkCant's repository" },
  "push-failed": { vi: "git không commit hoặc đẩy được", en: "git could not commit or push" },
  "pull-request-failed": { vi: "nhánh đã được đẩy nhưng gh không mở được pull request", en: "the branch was pushed but gh could not open a pull request" },
  policy: { vi: "chính sách thực thi hiện tại hoặc dừng khẩn cấp không cho phép đẩy", en: "the current execution policy or an emergency stop does not allow pushing" },
};

export function heldText(reason: keyof typeof HELD, branch: string, locale: "vi" | "en"): string {
  return locale === "vi"
    ? `Chưa mở pull request: ${HELD[reason].vi}. Công việc vẫn ở nhánh ${branch} trong bản sao của task.`
    : `No pull request was opened: ${HELD[reason].en}. The work stays on the branch ${branch} in the task's copy.`;
}
