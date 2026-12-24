/**
 * Publish the planned beta from `dev`: the annotated tag, then the GitHub prerelease that carries its notes.
 *
 * Usage: `node tools/release/publish.mjs --plan <plan.json> [--repo <checkout>]`, in the `publish-beta` job of
 * `.github/workflows/release.yml`, after the quality gate passed on the same commit. Needs `git`, `gh` and `GH_TOKEN`
 * with `contents: write`; git reads the token through gh's credential helper for the length of one command, so no file
 * keeps it. Commit messages and notes travel as data (standard input), never through a shell.
 *
 * It publishes a beta and nothing else: a stable plan, another branch or another kind of run is refused. A beta is
 * source only, so the release says so and lists no packaged app, checksum or feed.
 *
 * The tag is created through GitHub's API and not pushed. A job token can never have the `workflows` permission, and
 * GitHub has refused tags pushed with one when the commit's workflow files differ from the current ones
 * (https://github.com/orgs/community/discussions/26164); there the API worked with `contents: write` alone.
 *
 * What it does depends on what the repository already holds, read again right before acting:
 * - no tag: tag exactly the planned commit, then create the prerelease;
 * - the tag on the planned commit: create the prerelease if it is missing, otherwise change nothing;
 * - the tag on another commit, or a release that already contains this commit or has a higher version: refuse, so a
 *   late rerun can neither take a used version nor publish an older commit over a newer one;
 * - `dev` moved on and nothing newer is published: publish, and say so. A later run releases the later commits.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { compareReleaseVersions, releaseHistorySchema } from "../../packages/contracts/src/release-notes.ts";
import { annotateFailure, writeSummary } from "./actions.mjs";
import { readClarkVersion } from "./clark-version.mjs";
import { CANONICAL_REPOSITORY } from "./notes-data.mjs";
import { BETA_PRERELEASE, tagOf } from "./release-config.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The one branch betas are published from. */
const BETA_REF = "refs/heads/dev";
const BETA_VERSION = new RegExp(`^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)-${BETA_PRERELEASE}\\.[1-9]\\d*$`);
const RELEASE_TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** Where origin's `dev` and release tags are mirrored, apart from the checkout's own refs, which can be out of date. */
const MIRROR = "refs/clark-publish";

/** Replaces any configured helper with gh's, which answers from `GH_TOKEN`. */
const GH_CREDENTIALS = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

/** The tagger GitHub shows as its Actions bot. */
const TAGGER = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };

function run(command, args, options = {}) {
  const done = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    ...options,
  });
  if (done.error !== undefined) throw new Error(`${command} could not run: ${done.error.message}`);
  return done;
}

function git(repoRoot, args) {
  const done = run("git", args, { cwd: repoRoot });
  if (done.status !== 0) throw new Error(`git ${args.find((arg) => /^[a-z]+(?:-[a-z]+)*$/.test(arg)) ?? ""} failed: ${done.stderr.trim()}`);
  return done.stdout.trim();
}

/** Call GitHub's REST API through `gh api`; `input` is sent as the JSON body. */
function ghApi(args, input) {
  const done = run("gh", ["api", ...args], input === undefined ? {} : { input: JSON.stringify(input) });
  if (done.status !== 0) throw new Error(`GitHub refused the request: ${done.stderr.trim()}`);
  return JSON.parse(done.stdout);
}

/**
 * Hold `plan.json` to its contract and to the commit this run checked out. Returns the release record to publish.
 *
 * The record and history are checked with the schema the plan was written with. The other fields repeat what the record
 * says, so each must agree with it: a plan that disagrees with itself was not written by `plan.mjs` for this run.
 */
export function betaRecord(plan, { commit }) {
  if (plan?.release !== true) throw new Error("the plan releases nothing, so there is nothing to publish");
  if (typeof plan.version !== "string" || !BETA_VERSION.test(plan.version) || plan.channel !== "beta" || plan.prerelease !== true) {
    throw new Error(
      `the plan is for ${JSON.stringify(plan.version)} on the ${JSON.stringify(plan.channel)} channel; only a -${BETA_PRERELEASE}.N prerelease is published`,
    );
  }
  const parsed = releaseHistorySchema.safeParse(plan.history);
  if (!parsed.success) throw new Error(`the plan's release history does not match its contract: ${parsed.error.message}`);
  const { build, releases } = parsed.data;
  const [record] = releases;
  const agrees =
    plan.tag === tagOf(plan.version) &&
    build.version === plan.version &&
    build.channel === "beta" &&
    record?.kind === "release" &&
    record.version === plan.version &&
    record.channel === "beta" &&
    record.previousVersion === plan.previousVersion &&
    isDeepStrictEqual(record.commitRange, plan.commitRange) &&
    isDeepStrictEqual(record, plan.record);
  if (!agrees) throw new Error(`the plan for ${plan.version} disagrees with the release record it carries`);
  if (!COMMIT.test(record.commitRange.to) || record.commitRange.to !== commit) {
    throw new Error(`the plan was made for commit ${record.commitRange.to}, and this run is on ${commit}`);
  }
  return record;
}

/** The commits `dev` and every release tag are at on origin now. */
function readOrigin(repoRoot) {
  git(repoRoot, [
    ...GH_CREDENTIALS,
    "fetch",
    "--quiet",
    "--no-tags",
    "--prune",
    "origin",
    `+${BETA_REF}:${MIRROR}/dev`,
    `+refs/tags/v*:${MIRROR}/tags/v*`,
  ]);
  const tags = new Map();
  for (const line of git(repoRoot, ["for-each-ref", "--format=%(refname:lstrip=3) %(objectname) %(*objectname)", `${MIRROR}/tags`]).split("\n")) {
    const [name = "", object, peeled] = line.split(" ");
    if (RELEASE_TAG.test(name)) tags.set(name, peeled || object);
  }
  return { dev: git(repoRoot, ["rev-parse", `${MIRROR}/dev`]), tags };
}

function isAncestor(repoRoot, ancestor, commit) {
  const { status, stderr } = run("git", ["merge-base", "--is-ancestor", ancestor, commit], { cwd: repoRoot });
  if (status === 0 || status === 1) return status === 0;
  throw new Error(`git merge-base failed: ${stderr.trim()}`);
}

/** Whether the tag still has to be created. Throws, saying why, when this commit must not be published. */
function needsTag(repoRoot, { dev, tags }, { version, commit }) {
  const tag = tagOf(version);
  const taken = tags.get(tag);
  if (taken === commit) return false;
  if (taken !== undefined) {
    throw new Error(
      `${tag} is already published from commit ${taken}, and this run planned it for ${commit}. A published tag is never moved. ` +
        "Run the workflow again on dev: it plans the next version for what is not released yet",
    );
  }
  if (!isAncestor(repoRoot, commit, dev)) throw new Error(`commit ${commit} is not on dev, which is at ${dev}`);
  for (const [other, otherCommit] of tags) {
    if (isAncestor(repoRoot, commit, otherCommit)) throw new Error(`${other} already contains commit ${commit}, so ${tag} would publish an older commit over it`);
    if (compareReleaseVersions(other.slice(1), version) > 0) throw new Error(`${other} is already published and is newer than ${tag}`);
  }
  return true;
}

/** Create the annotated tag on the planned commit. GitHub refuses the second call when the tag exists by then. */
function createTag(gh, { repository, version, commit }) {
  const tag = tagOf(version);
  try {
    const annotation = gh(["--method", "POST", `repos/${repository}/git/tags`, "--input", "-"], {
      tag,
      message: `ClarkCant ${version} (source beta)\n`,
      object: commit,
      type: "commit",
      tagger: { ...TAGGER, date: `${new Date().toISOString().slice(0, 19)}Z` },
    });
    gh(["--method", "POST", `repos/${repository}/git/refs`, "--input", "-"], { ref: `refs/tags/${tag}`, sha: annotation.sha });
  } catch (error) {
    throw new Error(
      `${tag} could not be created on commit ${commit}, so nothing was published: ${error instanceof Error ? error.message : String(error)}. ` +
        "Re-run the failed job; it also continues from an annotated tag a maintainer pushed on that commit",
      { cause: error },
    );
  }
}

/** The release text: what a source beta is and how to run it, then the generated notes. */
export function releaseBody(record, { sourceVersion }) {
  const tag = tagOf(record.version);
  const installation = `${CANONICAL_REPOSITORY}/blob/${tag}/docs/installation.md`;
  return [
    "**This is a source beta.** There is no packaged app to download, and it does not update itself. You run it from a git " +
      `checkout, as described in [Installation](${installation}).`,
    "",
    "With no checkout yet:",
    "",
    "```sh",
    `git clone --filter=blob:none --branch ${tag} ${CANONICAL_REPOSITORY}`,
    "cd clarkcant",
    "node tools/setup.mjs",
    "```",
    "",
    "**Keep your data apart.** The beta moves the database it starts on forward. An older Clark may refuse a newer database, " +
      "and one from before database version 57 opens it unaware and can misread it. So the commands below give the beta a " +
      "data folder of its own. To try it on your own data, or with Docker, leave out `--data-dir` and run the " +
      `[backup](${installation}#backing-up-and-restoring) command that setup prints before you start the beta. To go back, stop ` +
      `the beta, restore that backup while the beta is still checked out, and start your earlier version ([details](${installation}#trying-a-beta)).`,
    "",
    "In an existing checkout:",
    "",
    "```sh",
    "git fetch --tags origin",
    `git checkout ${tag}`,
    "node tools/setup.mjs --data-dir ../clarkcant-beta-data",
    "```",
    "",
    "If git refuses because of `packages/widget-cli/src/cli.ts` and you did not change that file, run " +
      `\`chmod a-x packages/widget-cli/src/cli.ts\` and try again ([why](${installation}#updating)).`,
    "",
    "`git pull` stops in a checkout of a tag. To update, run these last commands with the tag of a newer beta. To go back to an " +
      "older version, you may need the backup.",
    "",
    `Clark then still calls itself ${sourceVersion} (source), because a checkout keeps the version of its source tree. ` +
      `After onboarding outside Docker, its changelog lists ${record.version}. The source archives GitHub adds below hold ` +
      "no git history, so use a checkout.",
    "",
    record.notes,
  ].join("\n");
}

/** Create the prerelease when it is missing; returns its address and whether this run created it. */
function ensurePrerelease(gh, { repository, record, sourceVersion }) {
  const tag = tagOf(record.version);
  // The tag is public by now. A reader told only that GitHub refused could delete it, and free its version for another commit.
  const ask = (args, input) => {
    try {
      return gh(args, input);
    } catch (error) {
      throw new Error(
        `${tag} is on commit ${record.commitRange.to}, but its prerelease could not be confirmed or created: ` +
          `${error instanceof Error ? error.message : String(error)}. Keep the tag and re-run the failed job`,
        { cause: error },
      );
    }
  };
  const existing = ask(["--paginate", "--slurp", `repos/${repository}/releases?per_page=100`])
    .flat()
    .find((release) => release.tag_name === tag);
  if (existing !== undefined) {
    if (existing.draft) throw new Error(`a draft release for ${tag} exists; publish it as a prerelease or delete it, then run this job again`);
    if (!existing.prerelease) throw new Error(`the release for ${tag} is not marked as a prerelease; someone changed it, so it is left as it is`);
    return { url: existing.html_url, created: false };
  }
  const created = ask(["--method", "POST", `repos/${repository}/releases`, "--input", "-"], {
    // No `target_commitish`: the tag exists, and naming a commit that changed workflow files asks for a permission a
    // job token cannot have.
    tag_name: tag,
    name: `ClarkCant ${record.version} (source beta)`,
    body: releaseBody(record, { sourceVersion }),
    draft: false,
    prerelease: true,
    make_latest: "false",
  });
  return { url: created.html_url, created: true };
}

/**
 * Publish `plan` from the checkout at `repoRoot`.
 *
 * @param {{ repoRoot?: string, plan: any, env?: Record<string, string | undefined>, gh?: (args: string[], input?: unknown) => any }} input
 */
export function publishBeta({ repoRoot = REPO_ROOT, plan, env = process.env, gh = ghApi }) {
  if (env.GITHUB_REF !== BETA_REF || !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME ?? "")) {
    throw new Error(
      `betas are published only by a push to dev or a manual run on it; this is ${JSON.stringify(env.GITHUB_EVENT_NAME)} on ${JSON.stringify(env.GITHUB_REF)}`,
    );
  }
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY does not name a repository");
  const commit = git(repoRoot, ["rev-parse", "HEAD"]);
  if (env.GITHUB_SHA !== commit) throw new Error(`this run is for commit ${env.GITHUB_SHA}, and the checkout is at ${commit}`);
  const record = betaRecord(plan, { commit });
  const { version } = record;

  let origin = readOrigin(repoRoot);
  let tagged = false;
  if (needsTag(repoRoot, origin, { version, commit })) {
    try {
      createTag(gh, { repository, version, commit });
      tagged = true;
    } catch (error) {
      // Origin may have got the tag in the meantime. On the same commit it is as good as our own; another is refused.
      origin = readOrigin(repoRoot);
      if (needsTag(repoRoot, origin, { version, commit })) throw error;
    }
  }
  const release = ensurePrerelease(gh, { repository, record, sourceVersion: readClarkVersion(repoRoot) });
  return { tag: tagOf(version), commit, tagged, released: release.created, url: release.url, devMovedTo: origin.dev === commit ? undefined : origin.dev };
}

/** One sentence per thing a reader of the run needs to know. */
export function describe({ tag, commit, tagged, released, url, devMovedTo }) {
  const what =
    tagged && released
      ? `Published ${tag} from commit ${commit}`
      : released
        ? `${tag} was already on commit ${commit}; created its missing prerelease`
        : `${tag} was already published from commit ${commit}; nothing changed`;
  const moved = devMovedTo === undefined ? "" : ` dev has moved on to ${devMovedTo}; what came after ${tag} belongs to a later release.`;
  return `${what}: ${url}.${moved}`;
}

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const path = argument("--plan");
    if (path === undefined) throw new Error("usage: node tools/release/publish.mjs --plan <plan.json> [--repo <checkout>]");
    const plan = JSON.parse(readFileSync(resolve(path), "utf8"));
    const summary = describe(publishBeta({ repoRoot: resolve(argument("--repo", REPO_ROOT)), plan }));
    process.stdout.write(`${summary}\n`);
    writeSummary(`### Beta release\n\n${summary}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`beta not published: ${message}\n`);
    annotateFailure("Beta not published", message);
    process.exitCode = 1;
  }
}
