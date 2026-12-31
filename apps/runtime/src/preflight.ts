import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import {
  type EffectCategory,
  type GuardClass,
  type GuardrailConstraint,
  guardClassFor,
} from "@clarkcant/contracts";
import { type ShellSegment, SHELL_KEYWORDS, looseCommands, programName, readShellLine } from "@clarkcant/core";

import { ghWrites, onlyReads, savesAFetch } from "./command-reads.ts";
import { COMMAND_LIMITS } from "./run-command.ts";
import { refused } from "./tool-outcome.ts";

/**
 * The deterministic gate, and the reason autonomy is allowed to be the default.
 *
 * Everything here runs before any model is consulted, costs nothing, and cannot be argued with. That
 * ordering is the architecture: the guardrail is a judgment layer that may narrow what the host already
 * decided is technically possible, and the host's decision is this file.
 *
 * What it does *not* do is as important as what it does. It does not decide whether an operation is
 * wise — that is the guardrail's job. It decides whether the operation is *possible and owned*:
 *
 *   - **Ownership.** Every effect resolves inside a directory this node owns, so an instruction that
 *     arrives from a webpage, a repository README or a model's own improvisation cannot reach outside
 *     the places the operator put in this node's hands. This replaced a folder restriction that had been
 *     removed in favour of an approval card; with the card no longer in the default path, containment
 *     belongs back in the host, where a model cannot talk its way past it.
 *   - **Existence.** A directory that is not there is refused while the model can still correct itself,
 *     rather than becoming a spawn error three layers down.
 *   - **Budget.** A deadline and an output ceiling travel with the operation, so a hang or a flood is
 *     bounded by construction instead of by the good behaviour of whatever was run.
 *   - **Capability existence.** A capability this node has not discovered cannot be invoked, whatever a
 *     proposal claims about it.
 *
 * A denial is written to be read by the model, because the model is holding the turn.
 */

/** Directories this node may act inside. Resolved and deduplicated at construction. */
export interface OwnedResources {
  roots: readonly string[];
}

/**
 * Build the ownership set.
 *
 * Order does not matter; the longest matching root is reported for the receipt. Empty entries are
 * dropped rather than treated as "everything", because `""` resolving to the process's own directory
 * would be a containment check that silently passes for the wrong reason.
 */
export function ownedResources(roots: readonly (string | undefined)[]): OwnedResources {
  const resolved = new Set<string>();
  for (const root of roots) {
    if (root === undefined || root.trim() === "") continue;
    resolved.add(resolve(root));
  }
  return { roots: [...resolved] };
}

/** Whether a path resolves inside one of the owned roots. Equal to a root counts as inside it. */
export function containingRoot(resources: OwnedResources, target: string): string | undefined {
  const absolute = resolve(target);
  // Longest first, so a nested root is reported rather than the tree it sits in.
  const ordered = [...resources.roots].sort((left, right) => right.length - left.length);
  for (const root of ordered) {
    const rel = relative(root, absolute);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return root;
  }
  return undefined;
}

/** What a command looks like, described rather than judged. */
export interface CommandClassification {
  /**
   * A coarse family, e.g. `filesystem.delete`, `git`, `package-manager`, `network`, `build`, `read`.
   *
   * Coarse on purpose: it exists to tell the guardrail what kind of thing is about to happen, and to
   * pick a receipt label. It is never a permission decision.
   */
  commandClass: string;
  destructive: boolean;
  recursive: boolean;
  /**
   * How many arguments look like paths.
   *
   * A cheap proxy rather than a real glob: counting what a command will actually touch means walking
   * the filesystem before deciding whether to touch it, which is both slow and a side channel. It is
   * reported as what it is — a count of path-shaped arguments.
   */
  estimatedTargets: number;
  effectCategory: EffectCategory;
}

/** Deleting, overwriting or reformatting: the family a guardrail exists for. */
const DESTRUCTIVE_HEAD = /^(rm|rmdir|del|erase|rd|shred|truncate|format|mkfs(\..+)?|fdisk|shutdown|reboot|dd|remove-item|ri)$/i;
/** The ones that are not also ordinary words. */
const WRAPPED_DELETE = /^(rm|rmdir|del|erase|shred|truncate|mkfs(\..+)?|dd)$/i;
/** cmd.exe runs these with the switch written against the name. */
const CMD_DELETE = /^(del|erase|rd|rmdir|format)[/.,;=]/i;
const DESTRUCTIVE_FORM = /\bgit\s+(clean\s+-[a-z]*f|reset\s+--hard|push\s+[^|;&]*--force)\b/i;
const RECURSIVE = /(^|\s)-[a-z]*r[a-z]*\b|(^|\s)--recursive\b|(^|\s)\/s\b/i;
/** Programs that run the command their own arguments name. */
const WRAPPER = /^(sudo|doas|env|nice|nohup|time|timeout|command|builtin|exec|noglob|nocorrect|stdbuf|setsid|xargs|busybox)$/;
/** Programs handed a whole line to run as their argument. */
const SHELL_HEAD = /^(sh|bash|zsh|dash|ksh|fish|cmd|powershell|pwsh)$/;

/** Where the command a segment really runs starts, past keywords, `sudo`, `env NAME=x`, `timeout 5` and the like. */
function unwrap(words: readonly string[]): { run: readonly string[]; flagged: boolean } {
  let index = 0;
  let flagged = false;
  while (index < words.length) {
    const word = words[index] as string;
    if (/^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(word)) index += 1;
    else if (WRAPPER.test(programName(word))) {
      index += 1;
      // The wrapper's own flags and counts come before the command it runs.
      while (index < words.length && /^(-|\d+(\.\d+)?[smhd]?$)/.test(words[index] as string)) {
        if ((words[index] as string).startsWith("-")) flagged = true;
        index += 1;
      }
    } else if (SHELL_KEYWORDS.has(word)) index += 1;
    else break;
  }
  return { run: words.slice(index), flagged };
}

const unwrapped = (words: readonly string[]): readonly string[] => unwrap(words).run;

/** Whether one command deletes or overwrites, read from its words rather than from text anywhere in the line. */
function destroys(words: readonly string[], depth = 0): boolean {
  const { run, flagged } = unwrap(words);
  // A wrapper's option may take a value this does not know, so a later word may be the program it runs.
  if (flagged && run.slice(1).some((word) => WRAPPED_DELETE.test(programName(word)))) return true;
  const first = run[0] ?? "";
  const head = programName(first);
  const args = run.slice(1);
  if (DESTRUCTIVE_HEAD.test(head) || CMD_DELETE.test(first)) return true;
  if (depth < 3 && (head === "eval" || SHELL_HEAD.test(head))) {
    const flag = head === "eval" ? -1 : args.findIndex((arg) => /^(-[a-z]*c|\/[ck]|-command)$/i.test(arg));
    if (head === "eval" || flag !== -1) {
      return looseCommands(args.slice(flag + 1).join(" ")).some((inner) => destroys(inner, depth + 1));
    }
  }
  if (head === "find") {
    if (args.includes("-delete")) return true;
    return args.some((arg, index) => /^-(exec|execdir|ok|okdir)$/.test(arg) && destroys(args.slice(index + 1), depth));
  }
  if (head !== "git") return false;
  const [sub, ...rest] = gitWords(args);
  const short = (letter: string): boolean => rest.some((arg) => new RegExp(`^-[a-zA-Z]*${letter}`).test(arg));
  // git takes any unambiguous beginning of a long option.
  const long = (...names: string[]): boolean =>
    rest.some((arg) => {
      const written = /^--([a-z][a-z-]+)/.exec(arg)?.[1];
      return written !== undefined && names.some((name) => name.startsWith(written));
    });
  switch (sub) {
    case "push":
      // A forced, mirrored or deleting push overwrites what is on the other side.
      return short("f") || short("d") || long("force", "force-with-lease", "delete", "mirror", "prune") || rest.some((arg) => /^[+:]./.test(arg));
    case "clean":
      return short("f") || long("force");
    case "reset":
      return long("hard");
    case "branch":
      return short("D") || ((short("d") || long("delete")) && (short("f") || long("force")));
    default:
      return false;
  }
}

/** A `git` call's words from the subcommand on, past the options that come before it. */
function gitWords(args: readonly string[]): readonly string[] {
  let index = 0;
  while (index < args.length && (args[index] as string).startsWith("-")) {
    index += args[index] === "-C" || args[index] === "-c" ? 2 : 1;
  }
  return args.slice(index);
}

/** The word lists a line may run: its segments, and for a line that cannot be read, every run of words in it. */
function commandsOf(command: string, platform: NodeJS.Platform): readonly (readonly string[])[] {
  const line = readShellLine(command, platform);
  const read = line.segments.map((segment: ShellSegment) => segment.words);
  return line.opaque ? [...read, ...looseCommands(command)] : read;
}

/** Effects that leave this machine, or reach another account. */
const EXTERNAL_HEAD = /^(curl|wget|scp|ssh|sftp|rsync)$/i;
const EXTERNAL_FORM = /\b(git\s+push|npm\s+publish|pnpm\s+publish|gh\s+(pr|issue|release|api)|docker\s+push)\b/i;
/**
 * The external effects that change something on the other side.
 *
 * A fetch and an upload both reach outward, and only one of them changes anything out there. Everything external that
 * is not a plain fetch is treated as a write, because the conservative direction is the one that keeps working when a
 * rule is incomplete: an unlisted command that sends, runs or uploads something is not a read.
 */
const EXTERNAL_WRITE_HEAD = /^(scp|ssh|sftp|rsync)$/i;
const EXTERNAL_WRITE_FORM = /\b(git\s+push|npm\s+publish|pnpm\s+publish|docker\s+push)\b/i;

/**
 * Whether a command changes something outside this node: pushes, publishes, uploads, writes to GitHub, or runs
 * somewhere else.
 *
 * What the effect ledger follows, and the external half of `classifyCommand`. Deleting a folder is destructive and
 * still inside the node, so it is not here; `git push --force` is both, and it is. A read that happens to use the
 * network — `gh pr view`, `gh api` with no body, a plain fetch — is not.
 */
export function changesSomethingOutside(command: string, platform: NodeJS.Platform = process.platform): boolean {
  const text = command.trim();
  if (EXTERNAL_WRITE_FORM.test(text)) return true;
  return commandsOf(text, platform).some((words) => {
    const run = unwrapped(words);
    const head = programName(run[0] ?? "");
    if (EXTERNAL_WRITE_HEAD.test(head)) return true;
    if (head === "git") return gitWords(run.slice(1))[0] === "push";
    if (head === "gh") return ghWrites(run.slice(1));
    // A fetch with any flag not known to only fetch or save may send.
    return (head === "curl" || head === "wget") && !savesAFetch(run);
  });
}

/**
 * How many commands a line runs, reading quotes and escapes the way a shell does.
 *
 * `gh pr create --title "fix: a; b"` is one command; `git push && gh pr create` is two, and so is anything piped,
 * sequenced, backgrounded or substituted, because its exit status is no longer the status of each part. Command
 * substitution and an unterminated quote count as more than one: when the line cannot be read with confidence, the
 * answer that keeps an outcome from being misread is the one given.
 */
export function commandSegmentCount(command: string): number {
  let segments = 1;
  let quote: "'" | '"' | undefined;
  const text = command.trim();
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      continue;
    }
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "`" || (char === "$" && next === "(")) return Math.max(segments, 2);
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "`" || (char === "$" && next === "(")) {
      return Math.max(segments, 2);
    } else if (char === ";" || char === "\n") {
      segments += 1;
    } else if (char === "|") {
      segments += 1;
      if (next === "|") index += 1;
    } else if (char === "&") {
      if (next === "&") {
        segments += 1;
        index += 1;
      } else if (text[index - 1] !== ">" && text[index - 1] !== "<" && next !== ">") {
        // A lone `&` backgrounds what came before it; `2>&1` and `&>` are redirections.
        segments += 1;
      }
    }
  }
  return quote === undefined ? segments : Math.max(segments, 2);
}
const PACKAGE_MANAGER = /^\s*(pnpm|npm|yarn|pip|pip3|poetry|cargo|go)\b/i;
const BUILD = /^\s*(pnpm|npm|yarn|make|cmake|cargo|go|tsc|vite|vitest|playwright)\b.*\b(build|test|run|install|ci|lint|typecheck)\b/i;

/** The CLI under the name it is installed as, or run from its source. */
const CLI_SOURCE = /(^|[\\/])cli[\\/]src[\\/]main\.ts$/;
/** The CLI's options that take the next word as their value. */
const CLI_VALUE_OPTIONS = /^(--(url|token|data-dir|conversation|label|origin|to)|-c)$/;

/** Programs that start another program their arguments name, so the CLI may stand further along. */
const RUNNER = /^(pnpm|npm|npx|yarn|bun|bunx|corepack|node|tsx|docker|docker-compose|podman|kubectl|find|parallel|watch|flock|su|runuser|script|chroot|nsenter|unshare|ionice|taskset|sshpass|wsl|start|systemd-run|strace|ltrace)$/;
/** Programs that only show or look up the words they are given, so a CLI named after one is not run. */
const ONLY_MENTIONS = /^(echo|printf|grep|egrep|fgrep|rg|ag|man|cat|less|which|whereis|type|ls|git|sed|awk)$/;
/** ssh's options that take the next word as their value. */
const SSH_VALUE_OPTIONS = /^-[46AaCfGgKkMNnqsTtVvXxYy]*[BbcDEeFIiJLlmOoPpQRSWw]$/;

/** The line `ssh` hands to the other side: what follows its options and the host. */
function sshLine(args: readonly string[]): readonly string[] {
  let index = 0;
  while (index < args.length && (args[index] as string).startsWith("-")) index += SSH_VALUE_OPTIONS.test(args[index] as string) ? 2 : 1;
  return args.slice(index + 1);
}

/**
 * Whether words run `clarkcant web code`: the CLI is the program, or a runner such as `pnpm`, `docker compose exec` or
 * `ssh` starts it. A line that only mentions it, such as a search or an `echo`, does not run it.
 */
function mintsSignInCode(words: readonly string[], depth = 0): boolean {
  const { run, flagged } = unwrap(words);
  const head = programName(run[0] ?? "");
  if (depth < 3 && (head === "eval" || head === "ssh" || SHELL_HEAD.test(head))) {
    const flag = run.findIndex((arg) => /^(-[a-z]*c|\/[ck]|-command)$/i.test(arg));
    const line = head === "eval" ? run.slice(1) : head === "ssh" ? sshLine(run.slice(1)) : flag === -1 ? [] : run.slice(flag + 1);
    if (looseCommands(line.join(" ")).some((inner) => mintsSignInCode(inner, depth + 1))) return true;
  }
  // A wrapper's option may take a value this does not know, so a later word may be the program it runs.
  const further = flagged || RUNNER.test(head) || head.startsWith("$");
  return run.some((word, at) => {
    if (programName(word) !== "clarkcant" && !CLI_SOURCE.test(word)) return false;
    if (at > 0 && (!further || run.slice(0, at).some((before) => ONLY_MENTIONS.test(programName(before))))) return false;
    const rest = run.slice(at + 1);
    const positional = rest.filter((arg, index) => !arg.startsWith("-") && !CLI_VALUE_OPTIONS.test(rest[index - 1] ?? ""));
    return positional[0] === "web" && positional[1] === "code";
  });
}

/**
 * A line without what a POSIX shell never runs: comments, and the body of a here-document that no shell reads.
 *
 * Only for the sign-in question, which the CLI's own refusal backs; a permission decision keeps every word.
 */
function withoutUnrunText(command: string): string {
  let out = "";
  let quote: "'" | '"' | undefined;
  /** Here-documents opened on the current line, in order. */
  let open: { end: string; literal: boolean; tabs: boolean }[] = [];
  let lineStart = 0;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string;
    if (char === "\\" && quote !== "'") {
      out += command.slice(index, index + 2);
      index += 1;
      continue;
    }
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "#" && (index === 0 || /[\s;&|()]/.test(command[index - 1] as string))) {
      const end = command.indexOf("\n", index);
      index = (end === -1 ? command.length : end) - 1;
      continue;
    } else if (char === "<" && command[index + 1] === "<" && command[index - 1] !== "<") {
      const here = /^<<(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2/.exec(command.slice(index));
      if (here !== null) {
        open.push({ end: here[3] as string, literal: here[2] !== "", tabs: here[1] === "-" });
        out += here[0];
        index += here[0].length - 1;
        continue;
      }
    } else if (char === "\n") {
      // `sh <<EOF` and `cat <<EOF | sh` run the body.
      const run = looseCommands(out.slice(lineStart)).some((words) => SHELL_HEAD.test(programName(unwrapped(words)[0] ?? "")));
      out += char;
      for (const doc of open) {
        const lines = command.slice(index + 1).split("\n");
        const last = lines.findIndex((line) => (doc.tabs ? line.replace(/^\t+/, "") : line) === doc.end);
        // Never closed: nothing is certain about where it ends, so every word stays.
        if (last === -1) break;
        const body = lines.slice(0, last).join("\n");
        // An unquoted body still runs what it substitutes.
        if (run) out += `${body}\n`;
        else if (!doc.literal) out += (body.match(/\$\([^)]*\)|`[^`]*`/g) ?? []).map((part) => `${part}\n`).join("");
        index += lines.slice(0, last + 1).join("\n").length + 1;
      }
      open = [];
      lineStart = out.length;
      continue;
    }
    out += char;
  }
  return out;
}

/**
 * Whether a line asks the node for a browser sign-in code through the CLI, which only the person may.
 *
 * Read from the line's words, so a script or a variable hides it. The CLI's own refusal in a marked shell
 * (`AGENT_SHELL_VARIABLE`) is what meets those.
 */
export function asksForSignInCode(command: string, platform: NodeJS.Platform = process.platform): boolean {
  const run = platform === "win32" ? command : withoutUnrunText(command);
  return commandsOf(run.trim(), platform).some((words) => mintsSignInCode(words));
}

/**
 * Describe a command without judging it.
 *
 * The order matters and is stated so it can be argued with: destructive beats external beats
 * package-manager beats build beats read-only. `git push --force` is destructive *and* external, and
 * the destructive reading is the one worth showing a person afterwards.
 */
export function classifyCommand(command: string, platform: NodeJS.Platform = process.platform): CommandClassification {
  const text = command.trim();
  const line = readShellLine(text, platform);
  const commands = commandsOf(text, platform);
  const heads = commands.map((words) => programName(unwrapped(words)[0] ?? ""));
  const destructive = commands.some((words) => destroys(words)) || DESTRUCTIVE_FORM.test(text);
  const external =
    heads.some((head) => EXTERNAL_HEAD.test(head)) ||
    EXTERNAL_FORM.test(text) ||
    /\bgh\s+(repo|run|workflow|secret|variable|gist)\b/i.test(text) ||
    heads.some((head) => EXTERNAL_WRITE_HEAD.test(head));
  const externalWrite = changesSomethingOutside(text, platform);
  // Every command in the line, not just one of them: `ls && npm install` installs.
  const readOnly = !line.opaque && line.segments.length > 0 && line.segments.every((segment) => onlyReads(segment, platform));
  // What a fetch brings back and only saves stays local; handed to another program it could send anything anywhere.
  const onlySaved = !line.opaque && line.segments.every((segment) => onlyReads(segment, platform) || savesAFetch(segment.words));

  const effectCategory: EffectCategory = destructive
    ? "destructive"
    : externalWrite
      ? "external-write"
      : readOnly
        ? "read"
        : external && !onlySaved
          ? "external-write"
          : "local-write";

  const commandClass = destructive
    ? "filesystem.delete"
    : external
      ? "network"
      : readOnly
        ? "read"
        : PACKAGE_MANAGER.test(text)
          ? "package-manager"
          : BUILD.test(text)
            ? "build"
            : "shell";

  return {
    commandClass,
    destructive,
    recursive: destructive && RECURSIVE.test(text),
    estimatedTargets: countPathArguments(text),
    effectCategory,
  };
}

/** Arguments that look like paths: contain a separator, or start with `.` or `~`. Quotes are ignored. */
function countPathArguments(command: string): number {
  let count = 0;
  for (const token of command.split(/\s+/)) {
    const bare = token.replace(/^['"]|['"]$/g, "");
    if (bare === "" || bare.startsWith("-")) continue;
    if (bare.includes("/") || bare.includes("\\") || bare.startsWith(".") || bare.startsWith("~")) count += 1;
  }
  return count;
}

export type PreflightDenialCode =
  | "EMPTY_COMMAND"
  | "COMMAND_TOO_LONG"
  | "UNKNOWN_DIRECTORY"
  | "OUTSIDE_OWNED_RESOURCES"
  | "CAPABILITY_NOT_DISCOVERED"
  | "PERSON_ONLY";

export interface CommandEnvelope {
  kind: "command";
  surface: "command";
  command: string;
  /** The directory the command would run in, resolved inside an owned root. */
  cwd: string;
  /** Which owned root contains it, for the receipt. */
  root: string;
  effectCategory: EffectCategory;
  guardClass: GuardClass;
  classification: CommandClassification;
  budget: { timeoutMs: number; maxOutputBytes: number };
  /** The folder does not exist yet and is made when the command starts. */
  newFolder?: true;
}

export interface CapabilityEnvelope {
  kind: "capability";
  surface: "capability";
  capabilityRef: string;
  effectCategory: EffectCategory;
  guardClass: GuardClass;
}

export type PreflightResult =
  | { ok: true; envelope: CommandEnvelope | CapabilityEnvelope }
  | { ok: false; code: PreflightDenialCode; message: string };

/**
 * A preflight refusal as the model reads it. `message` above is the person's wording; this says the same condition in the
 * model's language, with what to do next.
 */
export function preflightFailure(
  refusal: { code: PreflightDenialCode },
  at: { cwd?: string | undefined; roots: readonly string[] },
): { text: string; isError: true } {
  const folder = at.cwd === undefined || at.cwd === "" ? "that folder" : at.cwd;
  const owned = at.roots.length === 0 ? "none is configured" : at.roots.join(", ");
  const said: Record<PreflightDenialCode, readonly [string, string]> = {
    EMPTY_COMMAND: ["This needs a command to run.", "Call again with `command`."],
    COMMAND_TOO_LONG: [
      `The command is longer than ${String(COMMAND_LIMITS.maxCommandLength)} characters.`,
      "Write it into a script file and run that file.",
    ],
    UNKNOWN_DIRECTORY: [`There is no folder to run this in: ${folder} is not on this machine.`, "Check the path, or name the project in `where`."],
    OUTSIDE_OWNED_RESOURCES: [`${folder} is outside the folders Clark may use (${owned}).`, "Choose a folder inside one of them."],
    CAPABILITY_NOT_DISCOVERED: ["That capability has not been discovered on this node.", "Discover it with find_capabilities first."],
    PERSON_ONLY: [
      "Only the user can get a browser sign-in code, so this command does not run.",
      "Ask the user to run `clarkcant web code` in their own terminal, outside Clark.",
    ],
  };
  const [message, nextAction] = said[refusal.code];
  return refused(refusal.code, `${message} Nothing was run.`, nextAction);
}

/**
 * Decide whether this command can run at all, and inside what envelope.
 *
 * The refusal messages name the condition rather than the rule, because they are read by a model that
 * has to do something next: "outside the folders this node owns" tells it to look for a folder it owns,
 * while "not permitted" tells it to give up.
 */
export function preflightCommand(input: {
  command: unknown;
  cwd?: unknown;
  resources: OwnedResources;
  /** Used when the caller did not name a directory at all, e.g. the node's own working directory. */
  fallbackCwd?: string;
  /** The caller asked for the named folder to be made. It may then be missing, as long as the one it goes in is there. */
  newFolder?: boolean;
}): PreflightResult {
  const command = typeof input.command === "string" ? input.command.trim() : "";
  if (command === "") return { ok: false, code: "EMPTY_COMMAND", message: "Cần một lệnh để chạy." };
  if (command.length > COMMAND_LIMITS.maxCommandLength) {
    return {
      ok: false,
      code: "COMMAND_TOO_LONG",
      message: `Lệnh dài hơn ${COMMAND_LIMITS.maxCommandLength} ký tự. Hãy đưa nó vào một tệp rồi chạy tệp đó.`,
    };
  }

  if (asksForSignInCode(command)) {
    return {
      ok: false,
      code: "PERSON_ONLY",
      message:
        "Chỉ người dùng mới lấy được mã đăng nhập trình duyệt, nên lệnh này không được chạy. " +
        "Người dùng tự chạy `clarkcant web code` trong terminal của họ, bên ngoài Clark.",
    };
  }

  const requested =
    typeof input.cwd === "string" && input.cwd.trim() !== "" ? input.cwd.trim() : (input.fallbackCwd ?? "");
  if (requested === "") {
    return {
      ok: false,
      code: "UNKNOWN_DIRECTORY",
      message: "Cần một thư mục để chạy lệnh, và Clark không có thư mục mặc định nào.",
    };
  }

  const cwd = resolve(requested);
  const root = containingRoot(input.resources, cwd);
  if (root === undefined) {
    const owned = input.resources.roots.length === 0 ? "chưa cấu hình thư mục nào" : input.resources.roots.join(", ");
    return {
      ok: false,
      code: "OUTSIDE_OWNED_RESOURCES",
      message: `Thư mục ${cwd} nằm ngoài những thư mục Clark được dùng (${owned}). Hãy chọn một thư mục trong đó.`,
    };
  }

  const making = input.newFolder === true && !existsSync(cwd);
  const there = making ? dirname(cwd) : cwd;
  if (!existsSync(there) || !statSync(there).isDirectory()) {
    return {
      ok: false,
      code: "UNKNOWN_DIRECTORY",
      message: `Thư mục ${cwd} không có trên máy đang chạy Clark. Kiểm tra lại đường dẫn rồi thử lại.`,
    };
  }

  const classification = classifyCommand(command);
  return {
    ok: true,
    envelope: {
      kind: "command",
      surface: "command",
      command,
      cwd,
      root,
      effectCategory: classification.effectCategory,
      guardClass: guardClassFor({ surface: "command", effectCategory: classification.effectCategory }),
      classification,
      budget: { timeoutMs: COMMAND_LIMITS.timeoutMs, maxOutputBytes: COMMAND_LIMITS.maxOutputBytes },
      ...(making ? { newFolder: true as const } : {}),
    },
  };
}

/**
 * The same gate for a capability or widget action.
 *
 * A capability that has not been discovered on this node does not exist here, whatever a proposal calls
 * it. The message is the one `bindAgentAction` already uses for the same condition, so the two paths
 * cannot drift into two different explanations of one fact.
 */
export function preflightCapability(input: {
  capabilityRef: unknown;
  effectCategory: EffectCategory;
  discovered: ReadonlySet<string>;
}): PreflightResult {
  const ref = typeof input.capabilityRef === "string" ? input.capabilityRef.trim() : "";
  if (ref === "" || !input.discovered.has(ref)) {
    return {
      ok: false,
      code: "CAPABILITY_NOT_DISCOVERED",
      message: `${ref === "" ? "capability không tên" : ref} chưa được discover trên máy này, nên chưa gọi được. Discover nó trước.`,
    };
  }
  return {
    ok: true,
    envelope: {
      kind: "capability",
      surface: "capability",
      capabilityRef: ref,
      effectCategory: input.effectCategory,
      guardClass: guardClassFor({ surface: "capability", effectCategory: input.effectCategory }),
    },
  };
}

export type NarrowingResult =
  | { ok: true; envelope: CommandEnvelope; applied: readonly GuardrailConstraint[] }
  | { ok: false; code: "GUARDRAIL_WIDENS"; message: string };

/**
 * Apply what a guardrail asked for, or refuse the whole answer.
 *
 * The single invariant that makes the guardrail a judgment layer rather than an authority: it may only
 * shrink. A constraint that would extend the deadline, raise the output ceiling, or move the directory
 * outside the one the host resolved is refused outright rather than clamped, because clamping would
 * silently turn "widen this" into "do something else" and the caller would never learn that the policy
 * layer is not the one it thought it was talking to.
 */
export function applyGuardrailConstraints(
  envelope: CommandEnvelope,
  constraints: readonly GuardrailConstraint[],
): NarrowingResult {
  let next: CommandEnvelope = envelope;
  const applied: GuardrailConstraint[] = [];

  for (const constraint of constraints) {
    if (constraint.kind === "timeout-ms") {
      if (constraint.value > next.budget.timeoutMs) {
        return {
          ok: false,
          code: "GUARDRAIL_WIDENS",
          message: `rào chắn xin thêm thời gian (${constraint.value} ms > ${next.budget.timeoutMs} ms), và nó chỉ được thu hẹp.`,
        };
      }
      next = { ...next, budget: { ...next.budget, timeoutMs: constraint.value } };
    } else if (constraint.kind === "max-output-bytes") {
      if (constraint.value > next.budget.maxOutputBytes) {
        return {
          ok: false,
          code: "GUARDRAIL_WIDENS",
          message: `rào chắn xin nới giới hạn kết quả (${constraint.value} > ${next.budget.maxOutputBytes} byte), và nó chỉ được thu hẹp.`,
        };
      }
      next = { ...next, budget: { ...next.budget, maxOutputBytes: constraint.value } };
    } else {
      const target = resolve(constraint.value);
      const insideCurrent = containingRoot({ roots: [next.cwd] }, target) !== undefined;
      // Two checks, not one: inside the directory that was resolved *and* still inside the owned root.
      // A relative path that climbs out of `cwd` would pass the first check on a naive comparison and
      // fail the second, which is the one that matters.
      if (!insideCurrent || containingRoot({ roots: [next.root] }, target) === undefined) {
        return {
          ok: false,
          code: "GUARDRAIL_WIDENS",
          message: `rào chắn xin chạy ở ${target}, ngoài thư mục ${next.cwd} mà Clark đã xác định.`,
        };
      }
      next = { ...next, cwd: target };
    }
    applied.push(constraint);
  }

  return { ok: true, envelope: next, applied };
}
