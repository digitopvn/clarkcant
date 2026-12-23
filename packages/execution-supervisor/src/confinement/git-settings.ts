import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * The programs and files a person's own Git settings name.
 *
 * Signing every commit with a helper, a global hooks folder or a shared ignore file are set once, for every repository,
 * and can be anywhere on the machine. Git fails without them, so they are readable inside.
 *
 * Only settings of the person or of the system count. A repository's own settings are part of the project: a command can
 * rewrite them, and would otherwise be choosing what the next command may read.
 */

const OWN_SCOPES = new Set(["system", "global"]);
/** Settings whose value starts with a program, sometimes followed by its arguments. */
const PROGRAM = /^(?:gpg(?:\..+)?\.(?:program|defaultkeycommand)|core\.(?:sshcommand|editor|pager)|credential(?:\..+)?\.helper)$/u;
/** Settings whose value is one file or folder. */
const FILE =
  /^(?:core\.(?:excludesfile|attributesfile|hookspath)|commit\.template|init\.templatedir|user\.signingkey|gpg\.ssh\.(?:allowedsignersfile|revocationfile)|http(?:\..+)?\.(?:sslcainfo|sslcapath|sslcert|sslkey))$/u;
/** Of those, the ones that hold a key of the person's: needed to sign and to push, and by nothing that only reads. */
const KEY = /^(?:user\.signingkey|http(?:\..+)?\.sslkey)$/u;
/** The first word of a command line, with the `!` Git puts before a shell command left out. */
const FIRST_WORD = /^!?\s*(?:"([^"]+)"|'([^']+)'|(\S+))/u;

/** Where Git itself is looked for: folders a project cannot write to, because this runs outside any isolation. */
const GIT_PROGRAMS = ["/usr/bin/git", "/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git", "/run/current-system/sw/bin/git"];
const TIMEOUT_MS = 2_000;

/** The records `git config --list --null --show-scope --show-origin` prints: a scope, an origin, and `key\nvalue`. */
export function pathsInGitSettings(listing: string, home: string | undefined, onlyReads = false): string[] {
  const absolute = (value: string | undefined): string[] => {
    if (value === undefined) return [];
    if (value.startsWith("~/")) return home === undefined ? [] : [join(home, value.slice(2))];
    return isAbsolute(value) ? [value] : [];
  };
  const fields = listing.split("\0");
  const found = new Set<string>();
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [scope = "", origin = "", setting = ""] = fields.slice(index, index + 3);
    if (!OWN_SCOPES.has(scope)) continue;
    // Settings can be spread over files that include one another.
    if (origin.startsWith("file:")) for (const path of absolute(origin.slice("file:".length))) found.add(path);
    const end = setting.indexOf("\n");
    if (end < 0) continue;
    const key = setting.slice(0, end);
    const value = setting.slice(end + 1);
    if (FILE.test(key) && !(onlyReads && KEY.test(key))) for (const path of absolute(value)) found.add(path);
    if (!PROGRAM.test(key)) continue;
    const word = FIRST_WORD.exec(value);
    for (const path of absolute(word?.[1] ?? word?.[2] ?? word?.[3])) found.add(path);
  }
  return [...found];
}

/** What this person's Git settings name, as they apply in each of these checkouts. Nothing when Git is not installed. */
export function namedByGitSettings(input: {
  home: string | undefined; variables: NodeJS.ProcessEnv; projects?: readonly string[]; gitOnlyReads?: boolean;
}): string[] {
  const git = GIT_PROGRAMS.find((path) => existsSync(path));
  if (git === undefined || input.home === undefined) return [];
  // Asked from inside each checkout, because a setting may apply only below some folder.
  return (input.projects ?? []).flatMap((project) => {
    const answer = spawnSync(git, ["-C", project, "config", "--list", "--includes", "--null", "--show-scope", "--show-origin"], {
      env: { ...input.variables, HOME: input.home },
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return answer.status === 0 ? pathsInGitSettings(answer.stdout, input.home, input.gitOnlyReads) : [];
  });
}
