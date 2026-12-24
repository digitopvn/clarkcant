/**
 * Publishing a beta, on throwaway repositories: real git with a bare repository as origin, the real plan
 * (`node plan.mjs`), and a stand-in for GitHub that takes the same `gh api` arguments, creates tags in that repository
 * and answers like it.
 *
 * Every run starts from a fresh clone, as a runner does, so what one run leaves behind is only what origin holds.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { describe as sentence, publishBeta, releaseBody } from "../publish.mjs";

const PLAN = fileURLToPath(new URL("../plan.mjs", import.meta.url));
const HISTORY = fileURLToPath(new URL("../history.mjs", import.meta.url));
const PUBLISH = fileURLToPath(new URL("../publish.mjs", import.meta.url));
const REPOSITORY = "digitopvn/clarkcant";
const BETA_1 = "v0.3.0-beta.1";
const BETA_2 = "v0.3.0-beta.2";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function temporary() {
  const root = mkdtempSync(join(tmpdir(), "clark-release-publish-"));
  roots.push(root);
  return root;
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Origin with the baseline on `main`, and a person's clone on `dev` to push from. */
function project() {
  const origin = join(temporary(), "origin.git");
  mkdirSync(origin);
  git(origin, "init", "--quiet", "--bare", "--initial-branch=main");
  const person = join(temporary(), "person");
  mkdirSync(join(person, "apps", "runtime"), { recursive: true });
  git(person, "init", "--quiet", "--initial-branch=main");
  git(person, "config", "user.email", "release-test@example.invalid");
  git(person, "config", "user.name", "Release Test");
  git(person, "config", "commit.gpgsign", "false");
  git(person, "config", "tag.gpgsign", "false");
  git(person, "remote", "add", "origin", origin);
  writeFileSync(join(person, "apps", "runtime", ".gitkeep"), "");
  writeFileSync(join(person, ".gitignore"), "release-plan/\napps/runtime/release-notes.local.json\n");
  writeFileSync(join(person, "package.json"), `${JSON.stringify({ name: "clarkcant", version: "0.2.1", private: true }, null, 2)}\n`);
  git(person, "add", ".");
  git(person, "commit", "--quiet", "-m", "feat: the first conversation");
  git(person, "tag", "-a", "v0.2.1", "-m", "baseline: history before the first release");
  git(person, "push", "--quiet", "origin", "main", "v0.2.1");
  git(person, "checkout", "--quiet", "-b", "dev");
  return { origin, person };
}

/** Commit on the person's current branch and push it; returns the commit. */
function push({ person }, message) {
  writeFileSync(join(person, "change.txt"), `${message}\n${Math.random()}\n`);
  git(person, "add", ".");
  git(person, "commit", "--quiet", "-m", message);
  git(person, "push", "--quiet", "origin", "HEAD");
  return git(person, "rev-parse", "HEAD");
}

/** A runner's checkout of a commit of `branch`: a fresh clone with every tag. */
function checkout({ origin }, commit, branch = "dev") {
  const root = join(temporary(), "checkout");
  git(origin, "clone", "--quiet", origin, root);
  git(root, "checkout", "--quiet", "-B", branch, commit);
  return root;
}

/** The real plan of a checkout, read back from the file it wrote. */
function planOf(root) {
  // Without the Actions variables: a test plan must not write outputs, summaries or annotations into the job running it.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !["GITHUB_ACTIONS", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY"].includes(name)),
  );
  const out = join(root, "release-plan");
  const run = spawnSync(process.execPath, [PLAN, "--repo", root, "--out", out], { encoding: "utf8", env });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(readFileSync(join(out, "plan.json"), "utf8"));
}

/** A copy as it is after travelling as JSON, which is how a plan and GitHub's answers arrive. */
function copyOf(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * GitHub for the repository: the `gh api` calls publishing makes, with tags created in the real origin. `writes` lists
 * what was asked of it, `down` names the endpoint that fails, and `before` runs ahead of a call to an endpoint.
 */
function github({ origin }) {
  const hub = { releases: [], writes: [], down: undefined, before: {} };
  const endpoints = {
    "git/tags": ({ tag, message, object, type, tagger }) => {
      const seconds = Date.parse(tagger.date) / 1000;
      const text = `object ${object}\ntype ${type}\ntag ${tag}\ntagger ${tagger.name} <${tagger.email}> ${seconds} +0000\n\n${message}`;
      return { sha: execFileSync("git", ["mktag"], { cwd: origin, input: text, encoding: "utf8" }).trim() };
    },
    "git/refs": ({ ref, sha }) => {
      if (tagsOf({ origin }).includes(ref.slice("refs/tags/".length))) throw new Error("GitHub refused the request: Reference already exists (HTTP 422)");
      git(origin, "update-ref", ref, sha);
      return { ref };
    },
    releases: (input) => {
      // The tag comes first: a release for a missing tag would make GitHub create a tag of its own.
      git(origin, "rev-parse", "--verify", `refs/tags/${input.tag_name}`);
      const release = { ...input, html_url: `https://github.com/${REPOSITORY}/releases/tag/${input.tag_name}` };
      hub.releases.push(release);
      return copyOf(release);
    },
  };
  hub.gh = (args, input) => {
    if (input === undefined) {
      assert.deepEqual(args, ["--paginate", "--slurp", `repos/${REPOSITORY}/releases?per_page=100`]);
      return [copyOf(hub.releases)];
    }
    const [, , path, ...rest] = args;
    assert.deepEqual([args[0], args[1], ...rest], ["--method", "POST", "--input", "-"]);
    const endpoint = path.slice(`repos/${REPOSITORY}/`.length);
    assert.equal(path, `repos/${REPOSITORY}/${endpoint}`);
    hub.writes.push(endpoint);
    if (hub.down === endpoint) throw new Error("GitHub refused the request: HTTP 502");
    hub.before[endpoint]?.();
    return endpoints[endpoint](copyOf(input));
  };
  return hub;
}

function environment(commit, extra = {}) {
  return { GITHUB_REF: "refs/heads/dev", GITHUB_EVENT_NAME: "push", GITHUB_SHA: commit, GITHUB_REPOSITORY: REPOSITORY, ...extra };
}

/** The publish job of the run for `commit`, on a checkout of its own. */
function publish(repo, hub, plan, commit, env = {}) {
  return publishBeta({ repoRoot: checkout(repo, commit), plan, env: environment(commit, env), gh: hub.gh });
}

function tagsOf({ origin }) {
  return git(origin, "tag", "--list").split("\n");
}

function commitOf({ origin }, tag) {
  return git(origin, "rev-parse", `${tag}^{commit}`);
}

test("a planned beta becomes an annotated tag on the planned commit, then a prerelease with its notes", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, 'feat(web): a changelog card with $(id) and "quotes"');
  const plan = planOf(checkout(repo, commit));

  const result = publish(repo, hub, plan, commit);

  assert.deepEqual(result, {
    tag: BETA_1,
    commit,
    tagged: true,
    released: true,
    url: `https://github.com/${REPOSITORY}/releases/tag/${BETA_1}`,
    devMovedTo: undefined,
  });
  assert.equal(git(repo.origin, "cat-file", "-t", BETA_1), "tag");
  assert.equal(commitOf(repo, BETA_1), commit);
  assert.equal(
    git(repo.origin, "tag", "--list", "--format=%(contents:subject) by %(taggername)", BETA_1),
    "ClarkCant 0.3.0-beta.1 (source beta) by github-actions[bot]",
  );
  assert.deepEqual(hub.writes, ["git/tags", "git/refs", "releases"]);
  const [release] = hub.releases;
  assert.equal(release.prerelease, true);
  assert.equal(release.draft, false);
  assert.equal(release.make_latest, "false");
  // Naming a commit that changed workflow files would need a permission a job token cannot have.
  assert.equal("target_commitish" in release, false);
  assert.ok(release.body.endsWith(plan.record.notes));
  // Text from a commit message arrives as written: no shell read it on the way.
  assert.ok(release.body.includes('a changelog card with $(id) and "quotes"'));
  assert.deepEqual(tagsOf(repo), ["v0.2.1", BETA_1]);
});

test("the release says it is a source beta, how to run it, and which version a checkout reports", () => {
  const body = releaseBody({ version: "0.3.0-beta.1", notes: "## notes" }, { sourceVersion: "0.2.1" });
  assert.match(body, /^\*\*This is a source beta\.\*\* There is no packaged app to download, and it does not update itself/);
  // The installation page it links to has a one-command installer, which clones the source.
  assert.doesNotMatch(body, /no installer/);
  // `git pull` stops in a checkout of a tag, and that is the update command the installation page gives.
  assert.match(body, /`git pull` stops in a checkout of a tag/);
  assert.match(
    body,
    /git clone --filter=blob:none --branch v0\.3\.0-beta\.1 https:\/\/github\.com\/digitopvn\/clarkcant\ncd clarkcant\nnode tools\/setup\.mjs/,
  );
  assert.match(body, /git fetch --tags origin\ngit checkout v0\.3\.0-beta\.1\nnode tools\/setup\.mjs/);
  // A checkout set up by an older version holds a file git counts as changed, so the command above can be refused.
  assert.match(body, /`chmod a-x packages\/widget-cli\/src\/cli\.ts`/);
  assert.match(body, /v0\.3\.0-beta\.1\/docs\/installation\.md#updating/);
  assert.match(body, /still calls itself 0\.2\.1 \(source\)/);
  // A tester has to know this before the first start: an older Clark does not read what the beta has written.
  assert.match(body, /An older Clark may refuse a newer database/);
  assert.match(body, /git checkout v0\.3\.0-beta\.1\nnode tools\/setup\.mjs --data-dir \.\.\/clarkcant-beta-data\n/);
  assert.match(body, /To go back, /);
  assert.match(body, /v0\.3\.0-beta\.1\/docs\/installation\.md#trying-a-beta/);
  assert.ok(body.endsWith("## notes"));
  // GitHub refuses a body over 125,000 characters; the contract bounds a record's notes at 40,000.
  assert.ok(releaseBody({ version: "0.3.0-beta.1", notes: "x".repeat(40_000) }, { sourceVersion: "0.2.1" }).length < 125_000);
});

test("the next plan follows the published beta, and a source checkout lists it", () => {
  const repo = project();
  const hub = github(repo);
  const first = push(repo, "feat(web): a changelog card");
  publish(repo, hub, planOf(checkout(repo, first)), first);

  // Nothing after the beta: nothing to release, so a rerun of the whole workflow stops at the plan.
  assert.deepEqual(planOf(checkout(repo, first)), { release: false });

  const second = push(repo, "fix(runtime): keep the queued message");
  const plan = planOf(checkout(repo, second));
  assert.equal(plan.tag, BETA_2);
  assert.equal(plan.previousVersion, "0.3.0-beta.1");
  assert.deepEqual(plan.commitRange, { from: first, to: second });
  assert.deepEqual(
    plan.record.entries.map(({ summary }) => summary),
    ["keep the queued message"],
  );
  assert.deepEqual(
    plan.history.releases.map(({ version }) => version),
    ["0.3.0-beta.2", "0.3.0-beta.1", "0.2.1"],
  );
  publish(repo, hub, plan, second);
  assert.deepEqual(
    hub.releases.map((release) => release.tag_name),
    [BETA_1, BETA_2],
  );

  // Another feature stays in the same minor; a breaking change starts the next major's betas.
  assert.equal(planOf(checkout(repo, push(repo, "feat(voice): a spoken answer"))).version, "0.3.0-beta.3");
  assert.equal(planOf(checkout(repo, push(repo, "feat(runtime)!: drop the v1 timeline route"))).version, "1.0.0-beta.1");

  // What someone reads after checking the tag out and onboarding.
  const source = checkout(repo, commitOf(repo, BETA_2));
  const run = spawnSync(process.execPath, [HISTORY, "--source", "--repo", source], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const record = JSON.parse(readFileSync(join(source, "apps", "runtime", "release-notes.local.json"), "utf8"));
  assert.deepEqual(record.build, { version: "0.2.1", channel: "source" });
  assert.deepEqual(record.releases[0], plan.record);
  assert.deepEqual(
    record.releases.map(({ version, channel, commitRange }) => ({ version, channel, to: commitRange.to })),
    [
      { version: "0.3.0-beta.2", channel: "beta", to: second },
      { version: "0.3.0-beta.1", channel: "beta", to: first },
      { version: "0.2.1", channel: undefined, to: commitOf(repo, "v0.2.1") },
    ],
  );
});

test("the job fails with the reason on its page when nothing may be published", () => {
  const repo = project();
  const commit = push(repo, "feat(web): a changelog card");
  const root = checkout(repo, commit);
  planOf(root);
  const summary = join(temporary(), "summary.md");

  const run = spawnSync(process.execPath, [PUBLISH, "--repo", root, "--plan", join(root, "release-plan", "plan.json")], {
    encoding: "utf8",
    env: { ...process.env, ...environment(commit, { GITHUB_REF: "refs/heads/main", GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary }) },
  });

  assert.equal(run.status, 1);
  assert.match(run.stderr, /^beta not published: betas are published only by a push to dev/);
  assert.match(run.stdout, /^::error title=Beta not published::betas are published only/);
  assert.match(readFileSync(summary, "utf8"), /### Beta not published/);
  assert.deepEqual(tagsOf(repo), ["v0.2.1"]);
});

test("merging a published beta into main still plans the stable version, from the last stable one", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  publish(repo, hub, planOf(checkout(repo, commit)), commit);
  git(repo.person, "checkout", "--quiet", "main");
  git(repo.person, "merge", "--quiet", "--ff-only", "dev");
  git(repo.person, "push", "--quiet", "origin", "main");

  const plan = planOf(checkout(repo, commit, "main"));

  assert.deepEqual([plan.version, plan.channel, plan.previousVersion], ["0.3.0", "stable", "0.2.1"]);
  assert.deepEqual(
    plan.history.releases.map(({ version }) => version),
    ["0.3.0", "0.2.1"],
  );
});

test("publishing the same commit again changes nothing", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  publish(repo, hub, plan, commit);
  const tag = git(repo.origin, "rev-parse", BETA_1);
  hub.releases[0].body = "a person improved this text";

  const again = publish(repo, hub, plan, commit, { GITHUB_EVENT_NAME: "workflow_dispatch" });

  assert.equal(again.tagged, false);
  assert.equal(again.released, false);
  assert.equal(git(repo.origin, "rev-parse", BETA_1), tag);
  assert.equal(hub.releases.length, 1);
  assert.equal(hub.releases[0].body, "a person improved this text");
  assert.match(sentence(again), /already published from commit [0-9a-f]{40}; nothing changed/);
});

test("a run that stopped after the tag is completed by the next one", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  hub.down = "releases";
  // The tag is public by then, so the reason says that and what to do, not only that GitHub refused.
  assert.throws(
    () => publish(repo, hub, plan, commit),
    new RegExp(`v0\\.3\\.0-beta\\.1 is on commit ${commit}, but its prerelease could not be confirmed or created: .*HTTP 502.*Keep the tag and re-run the failed job`),
  );
  assert.equal(commitOf(repo, BETA_1), commit);

  hub.down = undefined;
  const completed = publish(repo, hub, plan, commit);

  assert.deepEqual([completed.tagged, completed.released], [false, true]);
  assert.equal(hub.releases[0].tag_name, BETA_1);
  assert.match(sentence(completed), /created its missing prerelease/);
});

test("a tag GitHub refuses is reported with nothing published, and the job continues from a tag a maintainer made", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  hub.down = "git/refs";

  assert.throws(() => publish(repo, hub, plan, commit), /v0\.3\.0-beta\.1 could not be created on commit [0-9a-f]{40}, so nothing was published: .*HTTP 502/);
  assert.deepEqual(tagsOf(repo), ["v0.2.1"]);
  assert.equal(hub.releases.length, 0);

  git(repo.person, "tag", "-a", BETA_1, commit, "-m", "ClarkCant 0.3.0-beta.1 (source beta)");
  git(repo.person, "push", "--quiet", "origin", BETA_1);
  const completed = publish(repo, hub, plan, commit);
  assert.deepEqual([completed.tagged, completed.released], [false, true]);
});

test("a version taken by another commit is refused and its tag is never moved", () => {
  const repo = project();
  const hub = github(repo);
  const older = push(repo, "feat(web): a changelog card");
  const stale = planOf(checkout(repo, older));
  const newer = push(repo, "fix(runtime): keep the queued message");
  publish(repo, hub, planOf(checkout(repo, newer)), newer);

  // The older run's failed gate is run again after the newer commit was published under the same version.
  assert.throws(() => publish(repo, hub, stale, older), new RegExp(`v0\\.3\\.0-beta\\.1 is already published from commit ${newer}`));

  assert.equal(commitOf(repo, BETA_1), newer);
  assert.equal(hub.releases.length, 1);
});

test("a tag that appears between the check and its creation is not replaced", () => {
  const repo = project();
  const hub = github(repo);
  const other = push(repo, "docs: explain the orb");
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  hub.before["git/refs"] = () => git(repo.origin, "update-ref", `refs/tags/${BETA_1}`, other);

  assert.throws(() => publish(repo, hub, plan, commit), new RegExp(`already published from commit ${other}`));

  assert.equal(commitOf(repo, BETA_1), other);
  assert.equal(hub.releases.length, 0);
});

test("an older commit is not published over a newer release, even under a version that is still free", () => {
  const repo = project();
  const hub = github(repo);
  const breaking = push(repo, "feat(runtime)!: drop the v1 timeline route");
  const stale = planOf(checkout(repo, breaking));
  assert.equal(stale.version, "1.0.0-beta.1");
  git(repo.person, "revert", "--no-edit", breaking);
  const newer = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, newer));
  assert.equal(plan.version, "0.3.0-beta.1");
  publish(repo, hub, plan, newer);

  assert.throws(() => publish(repo, hub, stale, breaking), /v0\.3\.0-beta\.1 already contains commit/);
  assert.deepEqual(tagsOf(repo), ["v0.2.1", BETA_1]);
});

test("a beta behind a version that is already out is refused", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  // A stable release made on `main`, which `dev` has not merged back.
  git(repo.person, "checkout", "--quiet", "main");
  push(repo, "fix(runtime): keep the queued message");
  git(repo.person, "tag", "-a", "v0.3.0", "-m", "ClarkCant 0.3.0");
  git(repo.person, "push", "--quiet", "origin", "v0.3.0");

  assert.throws(() => publish(repo, hub, plan, commit), /v0\.3\.0 is already published and is newer than v0\.3\.0-beta\.1/);
  assert.deepEqual(hub.writes, []);
});

test("when dev moves on during the gate, the checked commit is published and the run says so", () => {
  const repo = project();
  const hub = github(repo);
  const checked = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, checked));
  const later = push(repo, "fix(runtime): keep the queued message");

  const result = publish(repo, hub, plan, checked);

  assert.equal(commitOf(repo, BETA_1), checked);
  assert.equal(result.devMovedTo, later);
  assert.match(sentence(result), new RegExp(`dev has moved on to ${later}`));
  // The later push still gets its own beta.
  assert.equal(planOf(checkout(repo, later)).tag, BETA_2);
});

test("a commit dev no longer holds is refused", () => {
  const repo = project();
  const hub = github(repo);
  const dropped = push(repo, "feat(web): a changelog card");
  const root = checkout(repo, dropped);
  const plan = planOf(root);
  git(repo.person, "reset", "--quiet", "--hard", "HEAD~1");
  git(repo.person, "push", "--quiet", "--force", "origin", "dev");

  assert.throws(() => publishBeta({ repoRoot: root, plan, env: environment(dropped), gh: hub.gh }), /is not on dev/);
  assert.deepEqual(tagsOf(repo), ["v0.2.1"]);
});

test("only a push to dev or a manual run on it publishes, and only a beta", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  const refused = (env, expected) => assert.throws(() => publish(repo, hub, plan, commit, env), expected);
  refused({ GITHUB_REF: "refs/heads/main" }, /only by a push to dev/);
  refused({ GITHUB_REF: "refs/tags/dev" }, /only by a push to dev/);
  refused({ GITHUB_EVENT_NAME: "pull_request" }, /only by a push to dev/);
  refused({ GITHUB_REPOSITORY: "" }, /does not name a repository/);
  refused({ GITHUB_SHA: "0".repeat(40) }, /the checkout is at/);

  // The stable plan `main` makes from the same commit, handed to a run on `dev`.
  git(repo.person, "checkout", "--quiet", "main");
  git(repo.person, "merge", "--quiet", "--ff-only", "dev");
  git(repo.person, "push", "--quiet", "origin", "main");
  const stable = planOf(checkout(repo, commit, "main"));
  assert.equal(stable.tag, "v0.3.0");
  assert.throws(() => publish(repo, hub, stable, commit), /only a -beta\.N prerelease is published/);
  assert.throws(() => publish(repo, hub, { release: false }, commit), /releases nothing/);

  assert.deepEqual(tagsOf(repo), ["v0.2.1"]);
  assert.deepEqual(hub.writes, []);
});

test("a plan that is not the one made for this commit is refused", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  const next = push(repo, "fix(runtime): keep the queued message");
  const refused = (change, expected, at = commit) => {
    const altered = copyOf(plan);
    change(altered);
    assert.throws(() => publish(repo, hub, altered, at), expected);
  };
  refused(() => {}, /the plan was made for commit/, next);
  refused((copy) => (copy.tag = "v0.2.1"), /disagrees with the release record/);
  refused((copy) => (copy.version = "0.3.0-beta.1; id"), /only a -beta\.N prerelease/);
  refused((copy) => (copy.prerelease = false), /only a -beta\.N prerelease/);
  refused((copy) => (copy.version = "0.4.0-beta.1"), /disagrees with the release record/);
  refused((copy) => (copy.record.notes = "other notes"), /disagrees with the release record/);
  refused((copy) => (copy.history.releases[0].notes = "x".repeat(40_001)), /does not match its contract/);
  refused((copy) => delete copy.history, /does not match its contract/);
  assert.deepEqual(tagsOf(repo), ["v0.2.1"]);
  assert.deepEqual(hub.writes, []);
});

test("a release a person made or changed for the tag is left alone", () => {
  const repo = project();
  const hub = github(repo);
  const commit = push(repo, "feat(web): a changelog card");
  const plan = planOf(checkout(repo, commit));
  hub.releases.push({ tag_name: BETA_1, draft: true, prerelease: true });
  assert.throws(() => publish(repo, hub, plan, commit), /a draft release for v0\.3\.0-beta\.1 exists/);
  hub.releases[0] = { tag_name: BETA_1, draft: false, prerelease: false };
  assert.throws(() => publish(repo, hub, plan, commit), /not marked as a prerelease/);
  assert.equal(hub.releases.length, 1);
});
