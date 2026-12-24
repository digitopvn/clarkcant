import { accessSync, constants, type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";

import { namedByGitSettings } from "./git-settings.ts";
import { isInside, realPath } from "./scope.ts";
import { xcodeToolRecords } from "./xcode-tools.ts";

/**
 * The parts of a machine a command needs besides its project: the system, the tools on `PATH`, and what those tools
 * keep in the home folder.
 *
 * The home folder itself is never here. It holds every other project a person has, so a tool gets the files it is
 * known to read there and the caches it is known to write, by name; anything not named is out of sight. Credentials
 * of Git, SSH and the GitHub CLI are named, because `git push` is ordinary work and reads them; those of cloud and
 * container tools are not.
 */

/** System folders, readable and never writable. A name that is a link on this machine is followed. */
const LINUX_SYSTEM = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
  "/etc",
  "/nix/store",
  "/nix/var/nix/profiles",
  // How many processors there are. The rest of /sys describes the machine and is not needed.
  "/sys/devices/system/cpu",
  "/sys/devices/system/node",
];

/** Files under /etc that are often links to somewhere else, which has to be there too. */
const LINUX_LINKED_FILES = ["/etc/resolv.conf", "/etc/hosts", "/etc/localtime", "/etc/ssl/certs", "/etc/pki", "/etc/static"];

const MACOS_SYSTEM = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/dev",
  "/Library",
  "/Applications/Xcode.app",
  "/opt/homebrew",
  "/private/etc",
  "/private/var/db/timezone",
  "/private/var/db/dyld",
  "/private/var/db/xcode_select_link",
  "/private/var/select",
];

/** Settings, credentials and installed tools in the home folder, read by ordinary development commands. */
const HOME_READABLE = [
  ".gitconfig",
  ".config/git",
  ".git-credentials",
  ".gitignore",
  ".gitignore_global",
  ".netrc",
  ".ssh",
  ".gnupg",
  ".config/gh",
  ".npmrc",
  ".config/pnpm",
  ".yarnrc",
  ".yarnrc.yml",
  ".bunfig.toml",
  ".config/pip",
  ".pip",
  ".condarc",
  ".config/uv",
  ".config/pypoetry",
  ".cargo/bin",
  ".cargo/env",
  ".cargo/config",
  ".cargo/config.toml",
  ".rustup",
  ".nvm",
  ".volta",
  ".local/share/fnm",
  ".asdf",
  ".asdfrc",
  ".tool-versions",
  ".config/mise",
  ".local/share/mise",
  ".node-version",
  ".python-version",
  ".pyenv",
  ".rbenv",
  ".rvm",
  ".sdkman",
  ".jenv",
  ".local/share/uv",
  ".local/bin",
  ".bun",
  // Skills hand an agent scripts to run by path. Only the folders that hold them: their neighbours hold sign-ins.
  ".agents/skills",
  ".claude/skills",
  ".pi/agent/skills",
  ".pi/agent/git",
  ".pi/agent/npm",
  ".deno",
  ".dotnet",
  ".m2/settings.xml",
  ".gradle/gradle.properties",
  ".gradle/init.d",
  ".bundle",
  ".editorconfig",
  ".ripgreprc",
  ".fonts",
  ".local/share/fonts",
  "go/bin",
  // macOS keeps the same things elsewhere.
  "Library/Application Support/fnm",
  "Library/Keychains",
  "Library/Preferences/pnpm",
  "Library/Preferences/pip",
];

/**
 * Download and build caches, writable so an install or a build works offline and is not repeated. A process given caches
 * of its own (`ExecutionScope.caches`) only reads these.
 *
 * Folders in which a tool keeps a running helper's address are left out on purpose (`.gradle/daemon`, Bazel's output
 * base): a build handed to a helper that was started outside would run outside.
 */
const HOME_CACHES = [
  ".npm/_cacache",
  ".npm/_npx",
  ".cache/node",
  ".cache/node-gyp",
  ".cache/pnpm",
  ".cache/yarn",
  ".yarn/berry",
  ".cache/pip",
  ".cache/uv",
  ".cache/pypoetry",
  ".cache/pre-commit",
  ".cache/go-build",
  "go/pkg",
  ".cargo/registry",
  ".cargo/git",
  ".cache/ccache",
  ".ccache",
  ".cache/zig",
  ".cache/ms-playwright",
  ".cache/puppeteer",
  ".cache/Cypress",
  ".cache/electron",
  ".cache/electron-builder",
  ".cache/prisma",
  ".cache/typescript",
  ".cache/deno",
  ".cache/composer",
  ".m2/repository",
  ".m2/wrapper",
  ".gradle/caches",
  ".gradle/wrapper",
  ".gradle/native",
  ".nuget/packages",
  ".pub-cache",
  ".gem",
  "Library/Caches/node-gyp",
  "Library/Caches/pnpm",
  "Library/Caches/Yarn",
  "Library/Caches/pip",
  "Library/Caches/go-build",
  "Library/Caches/ms-playwright",
  "Library/Caches/electron",
  "Library/Caches/Homebrew",
];

/** What an interactive shell reads when it starts. Only a terminal needs them, and they can hold exported keys. */
export const SHELL_STARTUP_FILES: readonly string[] = [
  ".bashrc",
  ".bash_profile",
  ".bash_aliases",
  ".bash_logout",
  ".profile",
  ".inputrc",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".p10k.zsh",
  ".oh-my-zsh",
  ".config/starship.toml",
  ".config/fish",
  ".terminfo",
];

/** Certificate bundles a machine behind a proxy points its tools at. */
const CERTIFICATE_VARIABLES = [
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
];

export interface HostPathsInput {
  home: string | undefined;
  /** The environment the process will be given, read for `PATH` and for folders a person moved. */
  variables: NodeJS.ProcessEnv;
  /** The Node program this node runs on, so `node` works even when it is not on `PATH`. */
  execPath?: string;
  platform?: NodeJS.Platform;
  /** The checkouts being worked in, asked which pnpm store they are linked from. */
  projects?: readonly string[];
  /** The checkouts' Git data is only read, so nothing in there signs or pushes with a key of the person's. */
  gitOnlyReads?: boolean;
  /**
   * Every folder known to hold somebody's work, this process's own included. A program found in one is part of that
   * work and not a tool of the machine, and a link in one is not followed: a command could have put it there to reach
   * further next time.
   */
  work?: readonly string[];
}

export interface HostPaths {
  readable: string[];
  /** Caches: writable, and holding packages rather than anybody's work. */
  caches: string[];
  /** Records inside the caches that name the projects using them. */
  hidden: string[];
  /** The pnpm store to go on using, when there is one. */
  pnpmStore: string | undefined;
}

/** Folders of a tool installed the usual way, next to the `bin` that is on `PATH`. */
const PREFIX_FOLDERS = ["lib", "lib64", "libexec", "include", "share", "etc", "conf", "ssl"];

/** The first folder below `home` on the way to `path`, or nothing when it is not below it. */
function firstBelow(home: string, path: string): string | undefined {
  if (home === path || !isInside(home, path)) return undefined;
  return path.slice(home.length + 1).split(sep)[0];
}

/**
 * The folders one tool needs, from the folder its program is in.
 *
 * In the home folder a tool is taken to live in a dot folder. Anything else there may be somebody's project with a
 * program in it, so only the folder `PATH` itself names is allowed, and nothing a link merely leads to.
 */
function toolFolders(programs: string, home: string | undefined, namedByPath: boolean): string[] {
  const parts = programs.split(sep);
  const modules = parts.indexOf("node_modules");
  const below = home === undefined ? undefined : firstBelow(home, programs);
  const inDotFolder = below?.startsWith(".") === true;
  if (below !== undefined && !inDotFolder && !namedByPath) return [];
  // A program from a package needs the package, and the packages beside it.
  if (modules > 0 && (below === undefined || inDotFolder)) return [parts.slice(0, modules + 1).join(sep)];
  if (basename(programs) !== "bin" && basename(programs) !== "sbin") return [programs];
  const prefix = dirname(programs);
  if (dirname(prefix) === prefix || prefix === home) return [programs];
  // Shared by many programs, so the folder above `bin` says nothing about this one.
  const shared = home !== undefined && [join(home, ".local"), join(home, ".cargo"), join(home, ".config")].includes(prefix);
  if (shared) return [programs];
  if (below === undefined || inDotFolder) return [prefix];
  return [programs, ...PREFIX_FOLDERS.map((name) => join(prefix, name)).filter((path) => existsSync(path))];
}

/** Whether a path is a program, and not some other file a link happens to lead to. */
function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Everything the programs on `PATH` need, by following each folder and each link in it.
 *
 * Only links are followed: a plain file in a folder on `PATH` is already covered by that folder.
 */
function pathTools(input: HostPathsInput, covered: (path: string) => boolean): string[] {
  const home = input.home;
  const found = new Set<string>();
  const isWork = (path: string): boolean => (input.work ?? []).some((folder) => isInside(folder, path));
  const add = (folder: string, namedByPath: boolean): void => {
    for (const path of toolFolders(folder, home, namedByPath)) if (!covered(path)) found.add(path);
  };
  const folders = (input.variables["PATH"] ?? "").split(delimiter).filter((entry) => entry !== "" && isAbsolute(entry));
  for (const folder of new Set(folders)) {
    // A project's own `node_modules/.bin` is part of that project, whoever put it on PATH.
    if (basename(folder) === ".bin") continue;
    const real = realPath(folder);
    if (real === undefined || isWork(real)) continue;
    add(real, true);
    if (real !== folder && !covered(folder)) found.add(folder);
    let entries: Dirent[];
    try {
      entries = readdirSync(real, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isSymbolicLink()) continue;
      const target = realPath(join(real, entry.name));
      if (target === undefined || covered(target) || dirname(target) === real) continue;
      if (!isWork(target) && isProgram(target)) add(dirname(target), false);
    }
  }
  const node = input.execPath === undefined ? undefined : realPath(input.execPath);
  if (node !== undefined && !covered(node)) add(dirname(node), true);
  return [...found];
}

/** A folder pnpm keeps packages in, told by its shape, so a file in a project cannot name any other folder as one. */
function isPnpmStore(path: string): boolean {
  return (
    /^v\d+$/u.test(basename(path)) &&
    ["store", ".pnpm-store"].includes(basename(dirname(path))) &&
    existsSync(join(path, "files"))
  );
}

/**
 * The pnpm store to share.
 *
 * pnpm picks a store by trying to hard-link into the project, which cannot work across the boundary, and would then
 * start a new store inside the project and refuse the one its `node_modules` came from. So the store is named to it.
 */
function pnpmStoreOf(input: HostPathsInput, dataHome: string | undefined): string | undefined {
  for (const project of input.projects ?? []) {
    try {
      const record = readFileSync(join(project, "node_modules", ".modules.yaml"), "utf8");
      const named = realPath(/"?storeDir"?:\s*"?([^"\n]+?)"?,?\s*$/mu.exec(record)?.[1] ?? "");
      if (named !== undefined && isPnpmStore(named)) return dirname(named);
    } catch {
      // Not installed with pnpm, or not installed yet.
    }
  }
  const candidates = [
    ...(dataHome === undefined ? [] : [join(dataHome, "pnpm", "store")]),
    ...(input.home === undefined ? [] : [join(input.home, "Library", "pnpm", "store")]),
  ];
  return candidates.map(realPath).find((path) => path !== undefined);
}

function namesIn(folder: string): string[] {
  try {
    return statSync(folder).isDirectory() ? readdirSync(folder) : [];
  } catch {
    return [];
  }
}

/** Where this machine keeps what a development command needs. Reads folder listings and the person's Git settings. */
export function hostPaths(input: HostPathsInput): HostPaths {
  const { home, variables } = input;
  const platform = input.platform ?? process.platform;
  // The three folders a person may have moved, by the variables that move them.
  const moved = (variable: string, usual: string): string | undefined => {
    const named = variables[variable];
    if (named !== undefined && isAbsolute(named)) return named;
    return home === undefined ? undefined : join(home, usual);
  };
  const dataHome = moved("XDG_DATA_HOME", join(".local", "share"));
  const bases: readonly (readonly [string, string | undefined])[] = [
    [".cache/", moved("XDG_CACHE_HOME", ".cache")],
    [".config/", moved("XDG_CONFIG_HOME", ".config")],
    [".local/share/", dataHome],
  ];
  const inHome = (name: string): string[] => {
    const base = bases.find(([prefix]) => name.startsWith(prefix));
    const root = base === undefined ? home : base[1];
    if (root === undefined) return [];
    const path = join(root, base === undefined ? name : name.slice(base[0].length));
    return existsSync(path) ? [path] : [];
  };

  const system = (platform === "darwin" ? MACOS_SYSTEM : [...LINUX_SYSTEM, ...LINUX_LINKED_FILES]).filter((path) => existsSync(path));
  const known = [...system, ...HOME_READABLE.flatMap(inHome)];
  const caches = HOME_CACHES.flatMap(inHome);
  const roots = [...known, ...caches].flatMap((path) => realPath(path) ?? []);
  const covered = (path: string): boolean => roots.some((root) => isInside(root, path));

  const certificates = CERTIFICATE_VARIABLES.flatMap((name) => {
    const path = variables[name];
    return path !== undefined && isAbsolute(path) && existsSync(path) ? [path] : [];
  });
  // The key agent that signs commits answers over a socket; without it a repository that signs cannot commit.
  const agent = typeof process.getuid === "function" ? `/run/user/${String(process.getuid())}/gnupg` : undefined;
  const gitNamed = namedByGitSettings(input).filter((path) => {
    const real = realPath(path);
    // A setting naming the home folder, or a folder around it, is not a reason to show everything in it.
    if (real === undefined || covered(real) || (home !== undefined && isInside(real, home))) return false;
    return !(input.work ?? []).some((folder) => isInside(folder, real) || isInside(real, folder));
  });
  const pnpmStore = pnpmStoreOf(input, dataHome);
  const versions = pnpmStore === undefined ? [] : namesIn(pnpmStore).filter((name) => /^v\d+$/u.test(name));

  return {
    readable: [
      ...known,
      ...pathTools(input, covered),
      ...certificates,
      ...gitNamed,
      ...(agent !== undefined && existsSync(agent) ? [agent] : []),
      ...xcodeToolRecords(platform),
    ],
    caches: [...caches, ...(pnpmStore === undefined ? [] : [pnpmStore])],
    hidden: versions.map((name) => join(pnpmStore ?? "", name, "projects")).filter((path) => existsSync(path)),
    pnpmStore,
  };
}
