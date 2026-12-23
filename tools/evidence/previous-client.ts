import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REPO_ROOT } from "./store.ts";

/**
 * The page of the release people have now, built from its own source, so it can be opened against the node in this
 * folder. Kept under `.data/`, which Git ignores, by commit: building it takes minutes and the commit does not change.
 */
export interface PreviousClient {
  commit: string;
  /** The built page's folder. */
  dist: string;
}

const HOME = join(REPO_ROOT, ".data", "previous-client");
const LATEST = join(HOME, "latest.json");

/** The one built last, or nothing when none was built here. */
export function previousClient(): PreviousClient | undefined {
  if (!existsSync(LATEST)) return undefined;
  // SAFETY: this file is only written below; a page that is no longer there is treated as never built.
  const built = JSON.parse(readFileSync(LATEST, "utf8")) as PreviousClient;
  return existsSync(join(built.dist, "index.html")) ? built : undefined;
}

export function buildPreviousClient(ref: string): PreviousClient {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const commit = git("rev-parse", "--verify", `${ref}^{commit}`);
  const built: PreviousClient = { commit, dist: join(HOME, commit, "page") };
  if (!existsSync(join(built.dist, "index.html"))) {
    const source = mkdtempSync(join(tmpdir(), "clarkcant-previous-"));
    try {
      git("archive", "--format=tar", `--output=${join(source, "source.tar")}`, commit);
      const run = (program: string, ...args: string[]): void => {
        execFileSync(program, args, { cwd: source, stdio: ["ignore", process.stderr, process.stderr], shell: process.platform === "win32" });
      };
      run("tar", "-xf", "source.tar");
      // Its own lockfile, and only what the page needs. No package's install script runs.
      run("corepack", "pnpm", "install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts", "--filter", "@clarkcant/app-web...");
      run("corepack", "pnpm", "--filter", "@clarkcant/app-web", "run", "build");
      rmSync(built.dist, { recursive: true, force: true });
      cpSync(join(source, "apps", "web", "dist"), built.dist, { recursive: true });
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  }
  mkdirSync(HOME, { recursive: true });
  writeFileSync(LATEST, `${JSON.stringify(built, null, 2)}\n`);
  return built;
}
