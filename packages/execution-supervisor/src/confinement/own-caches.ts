import { chmodSync, copyFileSync, existsSync, type Dirent, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * Package caches that belong to one process, in a folder of its own.
 *
 * A command the person asked for shares the machine's caches, and what it downloads is there for the next project. A
 * process that acts by itself must not: a later install in another project would take what it left there, and run it. So
 * it is pointed here through the variable each tool documents for moving its cache, and only reads the machine's.
 */

/** Where each tool keeps what it downloads and builds. Tools that follow the XDG folders need no line of their own. */
const MOVED_BY: readonly (readonly [variable: string, folder: string])[] = [
  ["XDG_CACHE_HOME", "cache"],
  ["npm_config_cache", "npm"],
  ["pnpm_config_store_dir", "pnpm-store"],
  ["YARN_GLOBAL_FOLDER", "yarn-berry"],
  ["BUN_INSTALL_CACHE_DIR", "bun"],
  ["COREPACK_HOME", "corepack"],
  ["PIP_CACHE_DIR", "pip"],
  ["UV_CACHE_DIR", "uv"],
  ["POETRY_CACHE_DIR", "poetry"],
  ["PRE_COMMIT_HOME", "pre-commit"],
  ["CARGO_HOME", "cargo"],
  ["GOMODCACHE", "go-modules"],
  ["GOCACHE", "go-build"],
  ["GRADLE_USER_HOME", "gradle"],
  ["NUGET_PACKAGES", "nuget"],
  ["PUB_CACHE", "pub"],
  ["GEM_HOME", "gem"],
  ["GEM_SPEC_CACHE", "gem-specs"],
  ["BUNDLE_USER_HOME", "bundle"],
  ["COMPOSER_CACHE_DIR", "composer"],
  ["DENO_DIR", "deno"],
  ["CCACHE_DIR", "ccache"],
  ["ZIG_GLOBAL_CACHE_DIR", "zig"],
  ["PLAYWRIGHT_BROWSERS_PATH", "playwright"],
  ["PUPPETEER_CACHE_DIR", "puppeteer"],
  ["CYPRESS_CACHE_FOLDER", "cypress"],
  ["electron_config_cache", "electron"],
  ["ELECTRON_BUILDER_CACHE", "electron-builder"],
];

/** The variables that point the package tools at `folder`, given what the process was going to be told. */
export function ownCacheVariables(
  folder: string, variables: Readonly<Record<string, string>>, project: { usesPnpm: boolean; usesNewYarn: boolean; platform?: NodeJS.Platform },
): Record<string, string> {
  const repository = join(folder, "maven");
  return {
    ...Object.fromEntries(MOVED_BY.map(([variable, name]) => [variable, join(folder, name)])),
    // Versions of pnpm before 11 read npm's prefix, and npm warns about a setting it does not know.
    ...(project.usesPnpm ? { npm_config_store_dir: join(folder, "pnpm-store") } : {}),
    // Newer versions of Yarn may keep a project's packages in the project, and this would lead them away from there.
    ...(project.usesNewYarn ? {} : { YARN_CACHE_FOLDER: join(folder, "yarn") }),
    // Follows the XDG folder everywhere else.
    ...((project.platform ?? process.platform) === "darwin" ? { npm_config_devdir: join(folder, "node-gyp") } : {}),
    // Maven splits this at spaces and knows no way to write one.
    ...(/\s/u.test(repository) ? {} : { MAVEN_OPTS: [variables["MAVEN_OPTS"] ?? "", `-Dmaven.repo.local=${repository}`].join(" ").trim() }),
  };
}

/**
 * What is there ready to use by version, such as a browser a test runner downloaded, is used where it is: a link to each
 * version, `depth` folders down. A version that is missing is downloaded beside the links. Settings that a tool reads from
 * the folder that is moved come along the same way.
 */
const READY: readonly { own: string; shared: readonly string[]; depth: number; only?: readonly string[] }[] = [
  { own: "playwright", shared: [".cache/ms-playwright", "Library/Caches/ms-playwright"], depth: 1 },
  { own: "cypress", shared: [".cache/Cypress", "Library/Caches/Cypress"], depth: 1 },
  { own: "puppeteer", shared: [".cache/puppeteer"], depth: 2 },
  { own: "corepack", shared: [".cache/node/corepack"], depth: 3 },
  { own: "cargo", shared: [".cargo"], depth: 1, only: ["config", "config.toml"] },
  { own: "gradle", shared: [".gradle"], depth: 1, only: ["init.d"] },
];

function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

function linkReady(shared: string, own: string, depth: number, only?: readonly string[]): void {
  for (const entry of entriesOf(shared)) {
    if (only !== undefined && !only.includes(entry.name)) continue;
    const [from, to] = [join(shared, entry.name), join(own, entry.name)];
    if (depth > 1) {
      if (entry.isDirectory()) linkReady(from, to, depth - 1);
      continue;
    }
    if (only === undefined && !entry.isDirectory()) continue;
    mkdirSync(own, { recursive: true });
    symlinkSync(from, to);
  }
}

/**
 * Make the folder for one process's own caches, once. One that is there is left as it is: its owner has been in it, and
 * anything written there now would go wherever a link it left leads.
 */
export function makeOwnCaches(folder: string, machine: { home: string; cacheHome?: string | undefined }): void {
  if (existsSync(folder)) return;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { home, cacheHome } = machine;
  const at = (name: string): string =>
    name.startsWith(".cache/") && cacheHome !== undefined && isAbsolute(cacheHome) ? join(cacheHome, name.slice(".cache/".length)) : join(home, name);
  for (const { own, shared, depth, only } of READY) {
    const from = shared.map(at).find((path) => existsSync(path));
    if (from !== undefined) linkReady(from, join(folder, own), depth, only);
  }
  // Which version Corepack uses where a project names none. It writes to it, so this is a copy.
  const known = at(".cache/node/corepack/lastKnownGood.json");
  if (existsSync(known)) {
    mkdirSync(join(folder, "corepack"), { recursive: true });
    copyFileSync(known, join(folder, "corepack", "lastKnownGood.json"));
  }
}

/** Take such a folder away with everything in it. Go, for one, leaves folders nobody may write to, its owner included. */
export function removeOwnCaches(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    const open = (path: string): void => {
      if (!lstatSync(path).isDirectory()) return;
      chmodSync(path, 0o700);
      for (const entry of entriesOf(path)) if (entry.isDirectory()) open(join(path, entry.name));
    };
    open(folder);
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
