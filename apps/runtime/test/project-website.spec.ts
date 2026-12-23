import { createHook } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nowInstant } from "@clarkcant/contracts";
import { managedRepositoryId } from "@clarkcant/project-work";
import { migrate, openDatabase } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import {
  captureProjectGuide, captureProjectHomepage, lookupPublicWebsite, publicHomepage, resolveProjectHomepage, stillCurrentWebsite, type WebsiteCaptureHost,
} from "../src/project-website.ts";

const { it, settled } = trackedTests(45_000);
const homepage = "https://Atlas.invalid/";
const remote = "git@github.com:maps/atlas.git";
const readme = "# Atlas\n\n[Website](https://other.invalid/)\n";
const readmeDigest = "sha256:" + createHash("sha256").update(readme).digest("hex");

it("accepts only an HTTPS homepage without a route, credentials, port or local address", () => {
  expect(publicHomepage(homepage)).toBe("https://atlas.invalid");
  for (const value of [
    "http://atlas.invalid", "https://atlas.invalid/dashboard", "https://atlas.invalid/?next=login",
    "https://atlas.invalid/#account", "https://reader@atlas.invalid", "https://atlas.invalid:8443",
    "https://localhost", "https://app.localhost", "https://127.0.0.1", "https://[::1]",
    "https://intranet", "https://bad..invalid", "https://atlas.invalid\\dashboard",
  ]) {
    expect(publicHomepage(value), value).toBeUndefined();
  }
});

it("refuses invalid GitHub identifiers and cancelled lookups without starting a process", async () => {
  const started: string[] = [];
  const hook = createHook({ init(_id, type) { if (type === "PROCESSWRAP") started.push(type); } }).enable();
  try {
    for (const name of [
      "github.com/maps/atlas", "evil.invalid/maps/atlas", "maps/atlas?next=other", "--help",
      "maps/atlas\n", "user@maps/atlas", "maps/..", "maps/atlas && echo", "maps/atlas\\other",
    ]) {
      expect(await lookupPublicWebsite(name, new AbortController().signal)).toBeUndefined();
    }
    expect(await lookupPublicWebsite("maps/atlas", AbortSignal.abort())).toBeUndefined();
    expect(started).toEqual([]);
  } finally {
    hook.disable();
  }
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd, windowsHide: true, encoding: "utf8",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0",
    },
  }).trim();
}

describe("project website capture", () => {
  let root: string;
  let projects: ProjectFinderDeps;

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-website-")));
    const db = openDatabase({ path: ":memory:" });
    migrate(db);
    let next = 0;
    projects = {
      db, nodeId: "node_local", now: nowInstant, newId: (prefix) => prefix + "_" + ++next,
      roots: () => [root], home: () => root, ignore: () => [],
    };
  });

  afterEach(async () => {
    await settled();
    projects.db.close();
    await removeTestDirectory(root);
  }, 45_000);

  function repository(origin = remote, folder = "first", markdown = readme) {
    const path = join(root, folder, "Atlas");
    mkdirSync(path, { recursive: true });
    git(path, "init", "--initial-branch=main");
    git(path, "remote", "add", "origin", origin);
    writeFileSync(join(path, "README.md"), markdown);
    git(path, "add", "README.md");
    git(path, "commit", "-m", "initial");
    const indexed = indexDirectoryPath(projects, path);
    if (!indexed.ok) throw new Error(indexed.message);
    return { path, projectId: indexed.projectId, head: git(path, "rev-parse", "HEAD") };
  }

  async function attempt(
    lookup: WebsiteCaptureHost["lookupPublicWebsite"] = async () => homepage,
    deny: "observe" | "capture" = "observe",
    signal = new AbortController().signal,
    taskId?: string,
    guidePath?: string,
  ) {
    const lookups: string[] = [];
    const checks: Parameters<WebsiteCaptureHost["allowed"]>[] = [];
    const host: WebsiteCaptureHost = {
      projects,
      lookupPublicWebsite(repository, stop) {
        lookups.push(repository);
        return lookup(repository, stop);
      },
      allowed(site, permission) {
        checks.push([site, permission]);
        return permission !== deny;
      },
    };
    // Observe actual DNS and connection attempts without replacing the resolver or browser.
    const network: string[] = [];
    const hook = createHook({
      init(_id, type) {
        if (["GETADDRINFOREQWRAP", "QUERYWRAP", "TCPCONNECTWRAP"].includes(type)) network.push(type);
      },
    }).enable();
    try {
      const result = guidePath === undefined
        ? await captureProjectHomepage(host, " atlas ", signal, taskId)
        : await captureProjectGuide(host, " atlas ", signal, taskId ?? "task_public_site", guidePath);
      expect(network).toEqual([]);
      return { result, lookups, checks };
    } finally {
      hook.disable();
    }
  }

  it("preflights the exact task checkout and README without exposing a path, then rechecks them at capture", async () => {
    const { projectId, head, path } = repository();
    const taskId = "task_public_site";
    const signal = new AbortController().signal;
    const site = await resolveProjectHomepage({ projects, lookupPublicWebsite: async () => homepage }, "Atlas", taskId, signal);
    expect(site).toEqual({
      projectId, repository: "maps/atlas", repositoryId: managedRepositoryId(taskId, path),
      head, branch: "main", origin: "https://atlas.invalid", readmeDigest,
    });
    expect(Object.isFrozen(site)).toBe(true);
    const same = await attempt(undefined, "capture", signal, taskId);
    expect(same.checks).toEqual([[site, "observe"], [site, "capture"]]);
    const changed = await attempt(async () => "https://other.invalid", "observe", signal, taskId);
    expect(changed.checks).toEqual([[{ ...site, origin: "https://other.invalid" }, "observe"]]);
  });

  it("offers two documented guides only for multiple images and scopes each permission to one document", async () => {
    const guidePath = "/guides/mcp-server/";
    const markdown = readme + "**[Guide](https://Atlas.invalid" + guidePath + ")**\n\n[Next](https://atlas.invalid/guides/setup)\n\n[Last](https://atlas.invalid/guides/third)";
    repository(remote, "first", markdown);
    const host = { projects, lookupPublicWebsite: async () => homepage };
    const taskId = "task_public_site";
    const signal = new AbortController().signal;
    const home = await resolveProjectHomepage(host, "Atlas", taskId, signal);
    expect(home).toBeDefined();
    expect(home).not.toHaveProperty("guidePath");
    const guide = await resolveProjectHomepage(host, "Atlas", taskId, signal, true);
    expect(guide).toEqual({ ...home, guidePath, alternateGuidePath: "/guides/setup" });
    expect(Object.isFrozen(guide)).toBe(true);
    if (!guide) throw new Error("Expected both approved paths");
    expect(await stillCurrentWebsite(host, "Atlas", taskId, signal, guide)).toBe(true);
    expect(await stillCurrentWebsite(host, "Atlas", taskId, signal, { ...guide, alternateGuidePath: "/guide/wrong" })).toBe(false);
    const unlisted = await attempt(undefined, "observe", signal, taskId, "/guides/third");
    expect(unlisted.result).toEqual({ ok: false, reason: "metadata" });
    expect(unlisted.checks).toEqual([]);
    expect((await attempt(undefined, "observe", signal, taskId)).checks).toEqual([[home, "observe"]]);
    for (const deny of ["observe", "capture"] as const) {
      const { result, checks } = await attempt(undefined, deny, signal, taskId, guidePath);
      expect(result).toEqual({ ok: false, reason: "permission" });
      const document = { ...home, guidePath };
      expect(checks).toEqual(deny === "observe" ? [[document, "observe"]] : [[document, "observe"], [document, "capture"]]);
      const backup = await attempt(undefined, deny, signal, taskId, "/guides/setup");
      expect(backup.result).toEqual({ ok: false, reason: "permission" });
      const alternate = { ...home, guidePath: "/guides/setup" };
      expect(backup.checks).toEqual(deny === "observe" ? [[alternate, "observe"]] : [[alternate, "observe"], [alternate, "capture"]]);
    }
  });

  it("rechecks the approved checkout and public metadata even when only the homepage can be offered", async () => {
    const { path } = repository(remote, "first", readme + "[Guide](https://atlas.invalid/guides/setup)");
    const taskId = "task_public_site";
    const signal = new AbortController().signal;
    const host = { projects, lookupPublicWebsite: async () => homepage };
    const site = await resolveProjectHomepage(host, "Atlas", taskId, signal, true);
    if (!site?.guidePath) throw new Error("Missing guide");
    const current = (origin = homepage) =>
      stillCurrentWebsite({ projects, lookupPublicWebsite: async () => origin }, "Atlas", taskId, signal, site);
    expect(await current()).toBe(true);
    expect(await current("https://other.invalid")).toBe(false);
    git(path, "commit", "--allow-empty", "-m", "advance while navigating");
    expect(await current()).toBe(false);
  });

  it("does not offer hidden examples, alternate origins, normalized paths or private actions as guides", async () => {
    const links = [
      "/guides/setup", "http://atlas.invalid/guides/setup", "https://other.invalid/guides/setup",
      "https://atlas.invalid.example/guides/setup", "https://reader@atlas.invalid/guides/setup",
      "https://atlas.invalid:443/guides/setup", "https://atlas.invalid/guides/setup?key=example",
      "https://atlas.invalid/guides/setup#top", "https://atlas.invalid/private/../guides/setup",
      "https://atlas.invalid/%2E%2E/guides/setup", "https://atlas.invalid/guides/setup%2Fprivate",
      "https://atlas.invalid/guides/../../dashboard", "https://atlas.invalid/dashboard",
      "https://atlas.invalid/guides/private", "https://atlas.invalid/guides/dashboard", "https://atlas.invalid/guides/ops",
      "https://atlas.invalid/guides/delete-account", "https://atlas.invalid/guides/reset-password",
      "https://atlas.invalid/guides/sk_live_example", "https://atlas.invalid/guides/abcdef1234567890abcdef",
    ];
    const hidden = "[Guide](https://atlas.invalid/guides/setup)";
    repository(remote, "first", [
      readme, "<!-- " + hidden + " -->", "`" + hidden + "`", "~~~md\n" + hidden + "\n~~~", "!" + hidden,
      "Visit https://atlas.invalid/guides/setup", "<a href='https://atlas.invalid/guides/setup'>Guide</a>",
      "[Guide][ref]\n\n[ref]: https://atlas.invalid/guides/setup", "[Guide](https://atlas.invalid/guides\\/setup)",
      ...links.map((url) => "[Guide](" + url + ")"),
    ].join("\n\n"));
    const site = await resolveProjectHomepage({ projects, lookupPublicWebsite: async () => homepage },
      "Atlas", "task_public_site", new AbortController().signal, true);
    expect(site?.origin).toBe("https://atlas.invalid");
    expect(site).not.toHaveProperty("guidePath");
  });

  it("never substitutes a caller's path, the homepage or a changed README for the approved guide", async () => {
    const { path } = repository(remote, "first", "[Guide](https://atlas.invalid/guides/setup)");
    const guide = (guidePath: string) => attempt(undefined, "observe", undefined, "task_public_site", guidePath);
    for (const proposed of ["/guides/other", "/guides/setup/", "", "/"]) {
      const { result, checks } = await guide(proposed);
      expect(result).toEqual({ ok: false, reason: "metadata" });
      expect(checks).toEqual([]);
    }
    const dirty = await attempt(async () => {
      writeFileSync(join(path, "README.md"), "[Guide](https://atlas.invalid/guides/changed)");
      return homepage;
    }, "observe", undefined, "task_public_site", "/guides/setup");
    expect(dirty).toEqual({ result: { ok: false, reason: "project" }, checks: [], lookups: ["maps/atlas"] });
    git(path, "commit", "-am", "replace guide");
    const { result, checks } = await guide("/guides/setup");
    expect(result).toEqual({ ok: false, reason: "metadata" });
    expect(checks).toEqual([]);
  });

  it("returns no approval subject if the checkout changes during discovery or Stop wins", async () => {
    const { path } = repository();
    const controller = new AbortController();
    const resolve = (lookupPublicWebsite: WebsiteCaptureHost["lookupPublicWebsite"]) =>
      resolveProjectHomepage({ projects, lookupPublicWebsite }, "Atlas", "task_public_site", controller.signal);
    expect(await resolve(async () => {
      git(path, "switch", "-c", "other");
      return homepage;
    })).toBeUndefined();
    expect(await resolve(async () => {
      controller.abort();
      return homepage;
    })).toBeUndefined();
  });

  for (const deny of ["observe", "capture"] as const) {
    it(`binds the ${deny} grant to the verified checkout and origin before resolving the site`, async () => {
      const { projectId, head, path } = repository(deny === "observe" ? remote : "https://github.com/maps/atlas.git");
      const { result, lookups, checks } = await attempt(undefined, deny);
      const site = {
        projectId, repository: "maps/atlas", head, branch: "main", origin: "https://atlas.invalid",
        repositoryId: expect.stringMatching(/^[a-f0-9]{64}$/), readmeDigest,
      };
      expect(lookups).toEqual(["maps/atlas"]);
      expect(checks).toEqual(deny === "observe" ? [[site, "observe"]] : [[site, "observe"], [site, "capture"]]);
      expect(result).toEqual({ ok: false, reason: "permission" });
      expect(git(path, "status", "--porcelain")).toBe("");
    });
  }

  it("does not substitute a README link for missing or unsafe metadata", async () => {
    repository();
    for (const value of [undefined, "https://reader@atlas.invalid/dashboard"]) {
      expect(await attempt(async () => value)).toEqual({
        result: { ok: false, reason: "metadata" }, lookups: ["maps/atlas"], checks: [],
      });
    }
  });

  it("rejects a remote with user information before consulting the connector", async () => {
    repository("https://reader@github.com/maps/atlas.git");
    expect(await attempt()).toEqual({ result: { ok: false, reason: "project" }, lookups: [], checks: [] });
  });

  it("refuses an indexed repository when its local origin has since changed", async () => {
    const { path } = repository();
    git(path, "remote", "set-url", "origin", "https://github.com/another/atlas.git");
    expect(await attempt()).toEqual({ result: { ok: false, reason: "project" }, lookups: [], checks: [] });
  });

  it("rejects a new HEAD during metadata lookup even when the README is unchanged", async () => {
    const { path, head } = repository();
    const outcome = await attempt(async () => {
      git(path, "commit", "--allow-empty", "-m", "advance");
      return homepage;
    });
    expect(git(path, "rev-parse", "HEAD")).not.toBe(head);
    expect(outcome).toEqual({ result: { ok: false, reason: "project" }, lookups: ["maps/atlas"], checks: [] });
  });

  it("refuses a different checkout substituted at the same path and revision during lookup", async () => {
    const { path, head } = repository();
    const saved = join(root, "original");
    const outcome = await attempt(async () => {
      renameSync(path, saved);
      cpSync(saved, path, { recursive: true });
      return homepage;
    });
    expect(git(path, "rev-parse", "HEAD")).toBe(head);
    expect(outcome).toEqual({ result: { ok: false, reason: "project" }, lookups: ["maps/atlas"], checks: [] });
  });

  it("requires a clean tracked README before consulting the connector", async () => {
    const { path } = repository();
    writeFileSync(join(path, "README.md"), "Uncommitted work");
    const { result, lookups, checks } = await attempt();
    expect(result.ok).toBe(false);
    expect(lookups).toEqual([]);
    expect(checks).toEqual([]);
  });

  it("does not choose between two indexed projects with the same name", async () => {
    repository();
    repository("https://github.com/another/atlas.git", "second");
    expect(await attempt()).toEqual({ result: { ok: false, reason: "project" }, lookups: [], checks: [] });
  });

  it("propagates Stop to the connector and discards a homepage returned during cancellation", async () => {
    repository();
    const controller = new AbortController();
    let cancelled = false;
    const outcome = await attempt(async (_repository, signal) => {
      controller.abort();
      cancelled = signal.aborted;
      return homepage;
    }, "observe", controller.signal);
    expect(cancelled).toBe(true);
    expect(outcome).toEqual({ result: { ok: false, reason: "stopped" }, lookups: ["maps/atlas"], checks: [] });
  });
});
