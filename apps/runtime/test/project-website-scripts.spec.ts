import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nowInstant } from "@clarkcant/contracts";
import { migrate, openDatabase } from "@clarkcant/storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import { captureProjectHomepage } from "../src/project-website.ts";

type Look = { trouble?: string; restless?: boolean; state?: { partial: boolean; moving: boolean } };
const site = vi.hoisted(() => ({ looks: {} as Record<"plain" | "scripted", Look>, opened: [] as { scripts: boolean; rules: unknown; url: string }[], closed: 0 }));

vi.mock("../src/task-browser.ts", () => ({ pinnedSites: async () => ({ ok: true, rules: ["MAP atlas.example 93.184.216.34"] }) }));
vi.mock("@clarkcant/browser-playwright", async (original) => ({
  ...await original<typeof import("@clarkcant/browser-playwright")>(),
  contentFrame: () => ({ kind: "rectangle", space: "viewport-css", x: 0, y: 0, width: 10, height: 10 }),
  inspectCaptures: async () => [{ ok: true, sourceDigest: "sha256:picture" }],
  createDriver: (input: { publicDocument: string; publicScripts: boolean; hostResolverRules: unknown }) => {
    const look = input.publicScripts ? site.looks.scripted : site.looks.plain;
    site.opened.push({ scripts: input.publicScripts, rules: input.hostResolverRules, url: input.publicDocument });
    return { ok: true, driver: {
      target: { targetId: "target_1" }, targetVersion: "1", startLease: () => 1, stop: () => undefined, close: async () => { site.closed++; },
      publicState: look.state,
      act: async () => look.restless ? { status: "failed", verification: "observed-absent" } : { status: "applied", verification: "not-applicable" },
      observe: async () => ({ url: input.publicDocument, observation: { observationId: "obs_1" }, firstScreen: { loading: false, ...(look.trouble && { trouble: look.trouble }) } }),
      captureArtifact: async () => ({ ok: true, artifact: { digest: "sha256:picture" } }),
    } };
  },
}));

let root: string;
let projects: ProjectFinderDeps;
beforeEach(() => {
  Object.assign(site, { opened: [], closed: 0, looks: { plain: {}, scripted: {} } });
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-website-scripts-")));
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  let next = 0;
  projects = { db, nodeId: "node_local", now: nowInstant, newId: (prefix) => prefix + "_" + ++next, roots: () => [root], home: () => root, ignore: () => [] };
  const path = join(root, "Atlas");
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: path });
  git("init", "--initial-branch=main");
  git("remote", "add", "origin", "https://github.com/maps/atlas.git");
  writeFileSync(join(path, "README.md"), "# Atlas\n");
  git("add", "README.md");
  git("commit", "-m", "initial");
  expect(indexDirectoryPath(projects, path).ok).toBe(true);
});
afterEach(async () => {
  projects.db.close();
  await removeTestDirectory(root);
});

const capture = (allowed = () => true) =>
  captureProjectHomepage({ projects, lookupPublicWebsite: async () => "https://atlas.example", allowed }, "Atlas", new AbortController().signal);

it("runs the code of a page only after a look without it found nothing", async () => {
  Object.assign(site.looks, { plain: { trouble: "scripts" }, scripted: { state: { partial: true, moving: false } } });
  expect(await capture()).toMatchObject({ ok: true, scripted: { partial: true, moving: false } });
  const address = { url: "https://atlas.example/", rules: ["MAP atlas.example 93.184.216.34"] };
  expect(site.opened).toEqual([{ ...address, scripts: false }, { ...address, scripts: true }]);
  expect(site.closed).toBeGreaterThanOrEqual(2);
});

it("never runs the code of a page that shows itself without it, or that is not the page at all", async () => {
  const plain = await capture();
  expect(plain.ok).toBe(true);
  expect(plain).not.toHaveProperty("scripted");
  site.looks.plain = { trouble: "maintenance" };
  expect(await capture()).toEqual({ ok: false, reason: "maintenance" });
  expect(site.opened.every(({ scripts }) => !scripts)).toBe(true);
});

it("says what a page still lacks with its code running, instead of taking half of it", async () => {
  site.looks.plain = { trouble: "scripts" };
  for (const [look, reason] of [[{ trouble: "scripts" }, "scripts"], [{ restless: true }, "restless"], [{ trouble: "error" }, "error"]] as const) {
    site.looks.scripted = look;
    expect(await capture()).toEqual({ ok: false, reason });
  }
});

it("asks for permission again before the second look", async () => {
  site.looks.plain = { trouble: "scripts" };
  let looked = false;
  expect(await capture(() => { if (site.opened.length && site.closed) looked = true; return !looked; })).toEqual({ ok: false, reason: "permission" });
  expect(site.opened).toHaveLength(1);
});
