# Releases

> English (default) · [Tiếng Việt](releases.vi.md)

How ClarkCant versions, plans, publishes and describes a release. This page covers the release contract (#508, step 0),
the release workflow, source betas, and the changelog capability. **Only `dev` publishes, and only
[source betas](#source-betas): a tag and its notes, with no packaged app.** Stable releases, packaging, signing and the
self-updater are later steps, listed under [Not built yet](#not-built-yet).

The machine-owned sources are authoritative where this page summarises them:

- rules: [`tools/release/release-config.mjs`](../tools/release/release-config.mjs)
- plan: [`tools/release/plan.mjs`](../tools/release/plan.mjs)
- beta publishing: [`tools/release/publish.mjs`](../tools/release/publish.mjs)
- version stamping: [`tools/release/clark-version.mjs`](../tools/release/clark-version.mjs)
- workflow: [`.github/workflows/release.yml`](../.github/workflows/release.yml)
- release-note data contract: [`packages/contracts/src/release-notes.ts`](../packages/contracts/src/release-notes.ts)

## One Clark version

The root `package.json` version is the Clark version. Every application under `apps/` (runtime, desktop, web, CLI,
worker) carries the same version, and so does the release record the runtime embeds
(`apps/runtime/release-notes.json`). The `clark-version-single-source` invariant (`pnpm invariants`) fails when any of
them disagree.

Libraries under `packages/` and packs under `packs/` are not on this list. They are workspace sources resolved by path.
The widget tooling has its own release line (`release-widget-tooling.yml`).

A release build stamps the planned version into every one of these files (`tools/release/stamp.mjs`). It never
commits the stamp back: the tag is the record of a published version. The committed tree keeps the version of its last
baseline and the channel `source`.

## Versions from Conventional Commits

semantic-release decides the version from the commits since the last release on the branch. Nothing computes a
version by hand.

| Commit | Release |
|---|---|
| `BREAKING CHANGE:` footer, or `!` after the type/scope | major |
| `feat` | minor |
| `fix`, `perf` | patch |
| `build`: a change to what ships (bundler, Electron, packaging, runtime dependencies) | patch |
| `refactor`: shipped code changes, so an installed Clark always runs bytes a version names | patch |
| `revert` of an already released commit of a releasing type (`feat`, `fix`, `perf`, `build`, `refactor`, `revert`, or any type with scope `dist`) | patch (reverting a breaking change is itself breaking and needs `!`) |
| `revert` of a commit that did not release (`docs`, `test`, `chore`, `ci`, `style`), or whose header is not a Conventional Commit | nothing |
| `revert` of a commit in the same unreleased range | nothing: the pair cancels |
| `docs`, `test`, `chore`, `ci`, `style` | none |
| any type with scope `dist`, e.g. `chore(dist): …` | patch: how a non-releasing type is marked release-affecting; its notes list it under Distribution |

There is no exception while the version is still `0.x`: one breaking commit on `dev` makes the next beta `1.0.0-beta.1`,
and a published version cannot be taken back. Mark a change as breaking only when `1.0.0` is meant to come next.

When a range holds several releasing commits, the highest level wins. A range with no releasing commit plans nothing,
and the workflow succeeds without a release.

## Channels

| Branch | Channel | Versions | Tag |
|---|---|---|---|
| `main` | stable | `1.4.0` | `v1.4.0` |
| `dev` | beta | `1.5.0-beta.1`, `1.5.0-beta.2`, … | `v1.5.0-beta.1` |

A beta never reaches the stable channel. Merging `dev` into `main` plans the stable version. Today that plan is checked
and not published: only the `dev` row produces a release.

## Release-note data

Each release has one record (`releaseNotesSchema`). It holds:

- the version, channel and date;
- the previous version;
- the commit range (`from` is exclusive, `to` inclusive);
- the generated markdown notes;
- the entries, one per releasing commit, grouped as breaking, feature, fix and other;
- the count of entries left out;
- the artifact summary.

The artifact summary stays empty until signed build stages exist: a record never lists a file that was not
published. Records are bounded: up to 100 entries per release, 40,000 characters of notes, and 20 releases per build.

A build embeds the history it belongs to (`releaseHistorySchema`): its own version and channel, then its releases
newest first. The history ends at the **baseline**: `0.2.1`, the source history before the first published release. A
history longer than the bound keeps the newest 20 records and no longer reaches the baseline. The baseline is labelled as
history, never as a published release. The committed record was generated from real git history with
`node tools/release/history.mjs --seed <commit>`.

## The changelog in Clark

The runtime has one changelog capability (`apps/runtime/src/application/changelog.ts`). It reads the embedded record,
so it works offline. Every way of asking reaches it:

- **Conversation:** "Clark có gì mới?", "what changed since 1.4?". The model calls `show_changelog`, and the host
  records the `changelog-card`. The model may summarise the entries in the person's language. It cannot invent one:
  the card is host-owned, and the model reads the entries as data.
- **Slash command:** `/changelog`, or `/changelog 1.4` for what came after 1.4.
- **Settings:** Experience → Version & what's new.
- **Open interface:** `GET /changelog?since=1.4` ([open interfaces](open-interfaces.md)).

The view shows the installed version and channel and the canonical notes. It has no Update action, no update status
and no channel selector, because there is no update service yet.

**A build run from source.** The embedded record is written when a release is planned, and the stamp is never
committed back, so the committed record stays at the baseline. A checkout catches up from its own git instead:
`node tools/release/history.mjs --source` rebuilds the records of every published release whose `v<version>` tag is
reachable from `HEAD`, with the same parser, analyzer and notes generator a release build uses, and writes them to
`apps/runtime/release-notes.local.json` (git-ignored, so `git pull` never conflicts with it). Onboarding
(`node tools/setup.mjs`) runs it after installing dependencies, so `git pull` followed by onboarding brings the notes of
the releases the pull fetched; restart the node to read them.

- The runtime reads the rebuilt record only on the `source` channel, only when it matches its contract, and only when it
  names the same build version as the committed record. It adds releases; it never changes the installed version. It
  is also read only while the checkout still holds the newest release it lists (that release's commit is `HEAD` or an
  ancestor of it, by `git merge-base --is-ancestor`), so a checkout moved back past a release without onboarding again
  shows the committed record. In every other case the committed record is used.
- The rebuilt record is git-ignored, so `git status` never shows it; onboarding rebuilds it from the checkout's own
  tags, and deleting it returns Clark to the committed record.
- Commits after the newest reachable tag are not a release and are not listed. The history follows the beta channel
  when the newest reachable release is a prerelease.
- Nothing is rebuilt, and the committed record is used, when the release tooling cannot install, the tree is not a git
  checkout, the release-notes contract cannot be loaded, or the checkout is shallow (`git clone --depth`) or lacks the
  baseline tag. The command says which and how to fix it (`git fetch --unshallow --tags`, `git fetch --tags`), and
  removes an earlier rebuilt record. The installers clone with `--filter=blob:none`, which keeps the history and tags
  while downloading file contents only for the checked-out tree.
- A Docker image carries the rebuilt record only if it was written before the image was built: the image has no git
  history, and Docker onboarding does not install the release tooling on the host.

For the `source` channel, the card, `/changelog` and the model all name the commit and date the notes reach
(`notesCover` in the view: the newest listed release's last commit), and say that the checkout may include later
changes that are not listed. While the newest record is the baseline, the link reads "Full change history" and opens
the commit history up to that commit, because no release has been published yet.

## The release workflow

`.github/workflows/release.yml` runs on pushes to `main` and `dev`, and by hand. It does not run on pull requests, so
the merge gate (`.github/required-checks.json`) is unchanged.

- **plan** checks out the full history with tags and runs the release-tooling tests. It then runs semantic-release in
  dry-run mode with only the commit analyzer and the notes generator loaded. It writes:
  - the outputs `release`, `version`, `tag`, `channel`, `prerelease`, `previous-version`, `range-from` and `range-to`;
  - the job summary;
  - the `release-plan` artifact (`plan.json`, `notes.md`).
- **quality gate** runs only when the plan releases something. It stamps the planned version and history into its
  checkout, checks the [Chromium process sandbox](../tools/ci-chromium-sandbox.sh) on the hosted Linux runner, then runs
  `pnpm run verify`. The browser journeys and the macOS and Windows checks belong to [CI](../.github/workflows/ci.yml),
  which runs beside it on the same commit and which the release does not wait for. Look at that run before telling people
  about a beta.
- **publish beta** runs only on `dev`, only after both jobs passed, and only for a planned `-beta.N` prerelease. See
  [source betas](#source-betas).

`publish beta` is the only job with write permission, for the repository's contents. It hands its token to the publishing
step only, and no checkout keeps one. No job has an environment or a secret. A run on `main` creates no tag and no
release.

The release tooling is an isolated pnpm project in `tools/release/`, with its own exact-pinned lockfile. To run it
locally:

```sh
corepack pnpm --dir tools/release install --frozen-lockfile
corepack pnpm --dir tools/release test
node tools/release/plan.mjs --out release-plan   # needs the baseline tag
```

## Source betas

A source beta is an annotated tag `v<version>-beta.N` and a GitHub prerelease with the generated notes. It has no
packaged app, checksum or update feed, and its text says so. It is never marked as the latest release.

`publish.mjs` tags exactly the commit that was planned and checked, then creates the prerelease. Before it acts, it holds
`plan.json` to its contract and reads the tags and `dev` from GitHub again:

- **The tag is already on this commit:** it creates the prerelease if that is missing, and otherwise changes nothing. So
  when a run stops halfway, re-run its failed jobs. If GitHub refuses the tag to the job, a maintainer can push the same
  annotated tag on the same commit and re-run it.
- **The version is taken by another commit, or a published release already contains this commit or is newer:** the job
  fails and says which. A late re-run cannot move a tag or publish an older commit over a newer one. The newest commit of
  `dev` gets its own version from its own run.
- **`dev` moved on while the gate ran:** the checked commit is published and the run says where `dev` is now. Runs on
  `dev` wait for each other, and GitHub keeps only the newest waiting one, so several quick pushes can share one beta.

The tag is the only record the next plan reads, so `-beta.2` follows `-beta.1`. Never delete or move a published beta
tag: the next plan would use its version again.

**Run a beta** from a git checkout (all options: [installation](installation.md)):

```sh
git clone --filter=blob:none --branch v0.3.0-beta.1 https://github.com/digitopvn/clarkcant
cd clarkcant
node tools/setup.mjs
```

In an existing checkout, give the beta [a data folder of its own or back up](installation.md#trying-a-beta) first: an
older Clark may refuse or misread a database the beta has moved forward. Then `git fetch --tags origin`,
`git checkout <tag>` and `node tools/setup.mjs`. Replace the tag with one from the
[releases page](https://github.com/digitopvn/clarkcant/releases). `git pull` stops in a checkout of a tag, so the same
three commands with a newer tag are also how to update. If git refuses the checkout, see
[updating](installation.md#updating). The checkout keeps the version of its source tree and
the `source` channel; its changelog lists the beta ([the changelog in Clark](#the-changelog-in-clark)).

## Before the first release

A maintainer does these once, after the release contract merges:

1. Tag the baseline on the commit the embedded record was built to:
   `git tag -a v0.2.1 806c39686b2b531a4671f519e7d8072041b2a494 -m "baseline: history before the first release"`,
   then `git push origin v0.2.1`. Without it, the plan job fails with that instruction instead of planning `1.0.0`.
2. Create `dev` from `main` and give it a ruleset, as `main` has: pull requests only, no force push, no deletion.
3. Configure the signing environments when credentials exist ([release signing](release-signing.md)). Source betas need
   none.

## Not built yet

| Step | What | Blocked by |
|---|---|---|
| 1 | Packaging spike: Windows MSIX vs Squirrel, macOS bundle, Linux/Omarchy | Decision: [ADR-004](research/adr-004-desktop-packaging.md) (proposal), #193 for Omarchy |
| 2 | Build, sign, verify and publish matrix; checksums; installers on the GitHub release; stable releases from `main`; channel feed | Step 1; signing credentials ([release signing](release-signing.md)) |
| 3 | UpdateService and staging | Step 1 |
| 4 | Supervisor, activation planner, clean next launch | Step 3 |
| 5 | Migration, health check, rollback | Step 4 |
| 6 | Durable continuity across activation | #402 |
| 7 | Update status, Update action, channel selector in the changelog view and Settings | Step 3 |
| 8 | Signed installed-platform smoke and fault injection | Steps 2–5; real Windows/macOS/Omarchy environments |
