import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { RELEASE_NOTES_BOUNDS, releaseHistorySchema } from "../../packages/contracts/src/release-notes.ts";
import { RELEASE_NOTES_PATH, clarkVersionDrift, clarkVersionManifests, readClarkVersion, stampVersion } from "../release/clark-version.mjs";
import { BASELINE_VERSION, BOUNDS, historySource, releaseEntries, releaseHistory, releaseRecord } from "../release/notes-data.mjs";
import { stampPlan } from "../release/stamp.mjs";
import { parseYamlSubset } from "../yaml-subset-parser.mjs";

/**
 * The release contract that does not need git or semantic-release: one Clark version everywhere a build carries it, the
 * release-note record and its bounds, the record the runtime embeds, and a release workflow that can publish only a beta.
 * Planning and publishing themselves, against real repositories, are tested by `tools/release/test/` (`pnpm --dir tools/release test`).
 */

const root = fileURLToPath(new URL("../../", import.meta.url));
const RANGE = { from: "806c39686b2b531a4671f519e7d8072041b2a494", to: "a448d3e4a448d3e4a448d3e4a448d3e4a448d3e4" };

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A checkout with a root manifest, two applications and the embedded record, all at one version. */
function checkout(version = "0.2.1"): string {
  const dir = mkdtempSync(join(tmpdir(), "clark-version-"));
  roots.push(dir);
  writeJson(join(dir, "package.json"), { name: "clarkcant", version, private: true });
  for (const app of ["desktop", "runtime"]) {
    mkdirSync(join(dir, "apps", app), { recursive: true });
    writeJson(join(dir, "apps", app, "package.json"), { name: `@clarkcant/${app}`, version, private: true, type: "module" });
  }
  mkdirSync(join(dir, "apps", "notes-only"), { recursive: true });
  writeJson(join(dir, RELEASE_NOTES_PATH), releaseHistory({ version, channel: "source", releases: [] }));
  return dir;
}

function commit(hash: string, type: string, subject: string, extra: Record<string, unknown> = {}) {
  return { hash: hash.padEnd(40, "0"), type, scope: null, subject, header: `${type}: ${subject}`, breaking: false, ...extra };
}

describe("one Clark version", () => {
  it("is carried by the root manifest and every application, and by the embedded record", () => {
    const dir = checkout();
    expect(clarkVersionManifests(dir)).toEqual(["package.json", "apps/desktop/package.json", "apps/runtime/package.json"]);
    expect(clarkVersionDrift(dir)).toEqual([]);
  });

  it("names each place that drifts", () => {
    const dir = checkout();
    writeJson(join(dir, "apps", "desktop", "package.json"), { name: "@clarkcant/desktop", version: "0.2.0" });
    writeJson(join(dir, RELEASE_NOTES_PATH), releaseHistory({ version: "0.1.0", channel: "source", releases: [] }));
    const drift = clarkVersionDrift(dir);
    expect(drift).toHaveLength(2);
    expect(drift[0]).toContain("apps/desktop/package.json");
    expect(drift[1]).toContain(RELEASE_NOTES_PATH);
  });

  it("holds in this repository", () => {
    expect(clarkVersionDrift(root)).toEqual([]);
    expect(readClarkVersion(root)).toBe(JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8")).version);
  });

  it("is stamped everywhere at once, keeping each manifest's other fields", () => {
    const dir = checkout();
    stampVersion(dir, { version: "0.3.0-beta.1", channel: "beta" });
    expect(clarkVersionDrift(dir)).toEqual([]);
    const desktop = JSON.parse(readFileSync(join(dir, "apps", "desktop", "package.json"), "utf8"));
    expect(desktop).toEqual({ name: "@clarkcant/desktop", version: "0.3.0-beta.1", private: true, type: "module" });
    expect(JSON.parse(readFileSync(join(dir, RELEASE_NOTES_PATH), "utf8")).build).toEqual({ version: "0.3.0-beta.1", channel: "beta" });
    expect(() => stampVersion(dir, { version: "next", channel: "beta" })).toThrow(/not a version/);
  });

  it("is stamped from a plan only when the plan releases something", () => {
    const dir = checkout();
    // As in this repository before the first release: the embedded record holds only the baseline.
    const baseline = releaseRecord({
      version: BASELINE_VERSION,
      baseline: true,
      date: "2026-10-06",
      previousVersion: null,
      commitRange: { from: null, to: RANGE.from },
      notes: "history",
      commits: [],
    });
    writeJson(join(dir, RELEASE_NOTES_PATH), releaseHistory({ version: BASELINE_VERSION, channel: "source", releases: [baseline] }));
    const record = releaseRecord({
      version: "0.2.2",
      date: "2026-10-06T08:00:00Z",
      previousVersion: "0.2.1",
      commitRange: RANGE,
      notes: "## 0.2.2",
      commits: [commit("a1", "fix", "keep the queued message")],
    });
    const history = releaseHistory({ version: "0.2.2", channel: "stable", releases: [record] });
    expect(stampPlan(dir, { release: true, version: "0.2.2", history })).toBe("0.2.2");
    const stamped = JSON.parse(readFileSync(join(dir, RELEASE_NOTES_PATH), "utf8"));
    expect(stamped.releases[0].version).toBe("0.2.2");
    // The source follows the stamped releases: once one is published it is the releases page, not the baseline's commits.
    expect(stamped.source).toBe(historySource(stamped.releases));
    expect(() => stampPlan(dir, { release: false })).toThrow(/releases nothing/);
    expect(() => stampPlan(dir, { release: true, version: "0.2.3", history })).toThrow(/matching release history/);
  });
});

describe("release-note records", () => {
  it("group commits by kind and keep their order", () => {
    const { entries, omittedEntries } = releaseEntries([
      commit("a1", "feat", "drop the v1 route", { breaking: true, scope: "runtime" }),
      commit("a2", "feat", "a changelog card"),
      commit("a3", "perf", "faster timeline"),
      commit("a4", "refactor", "split the gateway"),
    ]);
    expect(entries.map((entry: { kind: string }) => entry.kind)).toEqual(["breaking", "feature", "fix", "other"]);
    expect(entries[0]).toEqual({ kind: "breaking", summary: "drop the v1 route", scope: "runtime", commit: "a10000000000" });
    expect(omittedEntries).toBe(0);
  });

  it("use the contract's bounds, so the builder never writes a record the schema refuses", () => {
    const { artifacts: _artifacts, ...contractBounds } = RELEASE_NOTES_BOUNDS;
    expect(BOUNDS).toEqual(contractBounds);
  });

  it("stay within the contract's bounds, counting what they leave out", () => {
    const many = Array.from({ length: BOUNDS.entries + 5 }, (_, index) => commit(`b${String(index)}`, "fix", `fix ${String(index)}`));
    const record = releaseRecord({
      version: "0.3.0-beta.1",
      date: "2026-10-06",
      previousVersion: "0.2.1",
      commitRange: RANGE,
      notes: "x\n".repeat(BOUNDS.notes),
      commits: many,
    });
    expect(record.entries).toHaveLength(BOUNDS.entries);
    expect(record.omittedEntries).toBe(5);
    expect(record.channel).toBe("beta");
    expect(record.notes.length).toBeLessThanOrEqual(BOUNDS.notes);
    expect(releaseHistorySchema.safeParse(releaseHistory({ version: "0.3.0-beta.1", channel: "beta", releases: [record] })).success).toBe(true);
  });

  it("mark the baseline as history, with no channel and no artifacts", () => {
    const baseline = releaseRecord({
      version: BASELINE_VERSION,
      baseline: true,
      date: "2026-10-06",
      previousVersion: null,
      commitRange: { from: null, to: RANGE.from },
      notes: "history",
      commits: [],
    });
    expect(baseline).toMatchObject({ kind: "baseline", artifacts: [] });
    expect(baseline).not.toHaveProperty("channel");
  });

  it("point at the baseline's commits until a release is published, then at the releases", () => {
    const baseline = releaseRecord({
      version: BASELINE_VERSION,
      baseline: true,
      date: "2026-10-06",
      previousVersion: null,
      commitRange: { from: null, to: RANGE.from },
      notes: "history",
      commits: [],
    });
    const release = releaseRecord({
      version: "0.3.0",
      date: "2026-10-07",
      previousVersion: BASELINE_VERSION,
      commitRange: { from: RANGE.from, to: RANGE.to },
      notes: "## 0.3.0",
      commits: [commit("a1", "feat", "a changelog card")],
    });
    expect(releaseHistory({ version: BASELINE_VERSION, channel: "source", releases: [baseline] }).source).toBe(
      `https://github.com/digitopvn/clarkcant/commits/${RANGE.from}`,
    );
    expect(releaseHistory({ version: "0.3.0", channel: "stable", releases: [release, baseline] }).source).toBe(
      "https://github.com/digitopvn/clarkcant/releases",
    );
  });
});

describe("the record the runtime embeds", () => {
  it("matches its contract, carries the Clark version, and ends at the baseline or at the bound, built from real history", () => {
    const embedded = releaseHistorySchema.parse(JSON.parse(readFileSync(join(root, RELEASE_NOTES_PATH), "utf8")));
    expect(embedded.build.version).toBe(readClarkVersion(root));
    const oldest = embedded.releases.at(-1);
    // The release workflow runs this on a stamped build too, whose record may be full and so no longer reach the baseline.
    if (embedded.releases.length < BOUNDS.releases) {
      expect(oldest?.kind).toBe("baseline");
      expect(oldest?.version).toBe(BASELINE_VERSION);
    }
    expect(oldest?.commitRange.to).toMatch(/^[0-9a-f]{40}$/);
    expect(oldest?.entries.length).toBeGreaterThan(0);
    expect(embedded.source).toBe(historySource(embedded.releases));
  });
});

describe("the release workflow", () => {
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  const active = workflow
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  interface Step {
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, string>;
  }
  interface Job {
    if?: string;
    needs?: string | string[];
    permissions?: Record<string, string>;
    steps: Step[];
  }
  const { permissions, jobs } = parseYamlSubset(workflow) as { permissions: Record<string, string>; jobs: Record<string, Job> };
  const publisher = jobs["publish-beta"] as Job;

  it("plans on pushes to the release branches and never runs on pull requests", () => {
    expect(active).toMatch(/branches: \[main, dev\]/);
    expect(active).not.toMatch(/pull_request/);
  });

  it("gives write permission to the beta job alone, and only for repository contents", () => {
    expect(permissions).toEqual({ contents: "read" });
    expect(Object.keys(jobs)).toEqual(["plan", "quality-gate", "publish-beta"]);
    expect(jobs["plan"]).not.toHaveProperty("permissions");
    expect(jobs["quality-gate"]).not.toHaveProperty("permissions");
    expect(publisher.permissions).toEqual({ contents: "write" });
    expect(active).not.toMatch(/id-token|packages: write|write-all|secrets\.|environment:/);
  });

  it("publishes only a beta planned on dev, after the quality gate", () => {
    expect(publisher.needs).toEqual(["plan", "quality-gate"]);
    // No status function, so GitHub adds success(): a failed, cancelled or skipped gate skips the job.
    expect(publisher.if?.split("&&").map((condition) => condition.trim())).toEqual([
      "github.ref == 'refs/heads/dev'",
      "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
      "needs.plan.outputs.release == 'true'",
      "needs.plan.outputs.prerelease == 'true'",
      "needs.plan.outputs.channel == 'beta'",
    ]);
  });

  it("hands the token to the publishing step only and keeps no credential in a checkout", () => {
    expect(active.match(/github\.token|GITHUB_TOKEN|GH_TOKEN/g)).toEqual(["GH_TOKEN", "github.token"]);
    expect(publisher.steps.at(-1)).toMatchObject({
      env: { GH_TOKEN: "${{ github.token }}" },
      run: "node tools/release/publish.mjs --plan release-plan/plan.json",
    });
    const checkouts = Object.values(jobs).flatMap((job) => job.steps.filter((step) => step.uses?.startsWith("actions/checkout@")));
    expect(checkouts).toHaveLength(3);
    for (const step of checkouts) expect(step.with?.["persist-credentials"]).toBe(false);
  });

  it("puts no workflow value into the beta job's shell, and runs no install script or shared cache there", () => {
    for (const step of publisher.steps) {
      expect(step.run ?? "").not.toContain("${{");
      expect(step.with ?? {}).not.toHaveProperty("cache");
      if (step.run?.includes("install") === true) expect(step.run).toContain("--ignore-scripts");
    }
  });

  it("tags and publishes through the release scripts only", () => {
    expect(active).not.toMatch(/git (tag|push)|gh release|npm publish|semantic-release(?! in)/);
    // The plan is the only semantic-release call, and it is the dry-run script.
    expect(active).toContain("node tools/release/plan.mjs --out release-plan");
  });

  it("pins every action to a commit", () => {
    const uses = [...active.matchAll(/uses: (\S+)/g)].map((match) => match[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action, action).toMatch(/@[0-9a-f]{40}$/);
  });
});
