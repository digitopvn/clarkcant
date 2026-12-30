import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import {
  type EffectCategory,
  type GuardClass,
  type GuardrailConstraint,
  guardClassFor,
} from "@clarkcant/contracts";
import { type ShellSegment, programName, readShellLine } from "@clarkcant/core";

import { COMMAND_LIMITS } from "./run-command.ts";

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
const DESTRUCTIVE_HEAD = /^(rm|rmdir|del|erase|rd|shred|truncate|format|mkfs(\..+)?|fdisk|shutdown|reboot|dd)$/i;
const DESTRUCTIVE_FORM = /\bgit\s+(clean\s+-[a-z]*f|reset\s+--hard|push\s+[^|;&]*--force)\b/i;
const RECURSIVE = /(^|\s)-[a-z]*r[a-z]*\b|(^|\s)--recursive\b|(^|\s)\/s\b/i;
/** Programs that run the command their own arguments name. */
const WRAPPER = /^(sudo|doas|env|nice|nohup|time|timeout|command|exec|stdbuf|setsid|xargs)$/;

/** The command a segment really runs, past `sudo`, `env NAME=x`, `timeout 5` and the like. */
function unwrapped(words: readonly string[]): readonly string[] {
  let index = 0;
  while (index < words.length) {
    const word = words[index] as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) index += 1;
    else if (WRAPPER.test(programName(word))) {
      index += 1;
      // The wrapper's own flags and counts come before the command it runs.
      while (index < words.length && /^(-|\d+(\.\d+)?[smhd]?$)/.test(words[index] as string)) index += 1;
    } else break;
  }
  return words.slice(index);
}

/** Whether one command deletes or overwrites, read from its words rather than from text anywhere in the line. */
function destroys(words: readonly string[]): boolean {
  const run = unwrapped(words);
  const head = programName(run[0] ?? "");
  const args = run.slice(1);
  if (DESTRUCTIVE_HEAD.test(head)) return true;
  if (head === "find") {
    if (args.includes("-delete")) return true;
    return args.some((arg, index) => /^-(exec|execdir|ok|okdir)$/.test(arg) && destroys(args.slice(index + 1)));
  }
  if (head !== "git") return false;
  const [sub, ...rest] = gitWords(args);
  const short = (letter: string): boolean => rest.some((arg) => new RegExp(`^-[a-zA-Z]*${letter}`).test(arg));
  switch (sub) {
    case "push":
      // A forced, mirrored or deleting push overwrites what is on the other side.
      return short("f") || short("d") || rest.some((arg) => /^(--(force(-with-lease)?|delete|mirror|prune)(=|$)|[+:].)/.test(arg));
    case "clean":
      return short("f") || rest.includes("--force");
    case "reset":
      return rest.includes("--hard");
    case "branch":
      return short("D") || (short("d") && (short("f") || rest.includes("--force")));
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

/** Commands that only read whatever they are given. */
const PLAIN_READER = /^(ls|dir|cat|type|head|tail|wc|stat|pwd|whoami|which|ps|df|du|grep|egrep|fgrep|jq|cut|tr|nl|cd|echo)$/;
const PACKAGE_READ = /^(list|why|outdated|ls)$/;
const GIT_READ = /^(status|log|diff|show|describe|rev-parse|ls-files|blame|grep)$/;
/** Options that make a reading `git` command write a file or run another program. */
const GIT_ACTS = /^(--output(=|$)|--ext-diff$|--textconv$|--open-files-in-pager|-O)/;
const SED_SCRIPT = /^((\d+|\$)(,(\d+|\$))?)?[pdq=]$|^s([/|#,])(?:\\.|(?!\5)[^\\\n])*\5(?:\\.|(?!\5)[^\\\n])*\5[gpiI0-9]*$/;

/**
 * Whether one command only reads. Named programs and, for those that can also act, only their reading forms; anything
 * unrecognised is not a read, which is the direction that keeps an effect from running unasked.
 */
function onlyReads(segment: ShellSegment): boolean {
  if (segment.writes) return false;
  const [first, ...args] = segment.words;
  if (first === undefined || first.includes("=")) return false;
  const head = programName(first);
  if (PLAIN_READER.test(head)) return true;
  // From here on a flag decides, so a word the shell rewrites could be any flag.
  if (segment.expands) return false;
  const has = (pattern: RegExp): boolean => args.some((arg) => pattern.test(arg));
  switch (head) {
    case "rg":
      return !has(/^--(pre|hostname-bin)(=|$)/);
    case "find":
      return !has(/^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/);
    case "tree":
      return !has(/^(-o|--output)/);
    case "file":
      return !has(/^(-[a-zA-Z]*C|--compile)/);
    case "sort":
      return !has(/^(-[a-zA-Z]*o|--output|--compress-program)/);
    case "uniq":
      // A second name is the file it writes to.
      return args.filter((arg) => !arg.startsWith("-")).length <= 1;
    case "env":
    case "printenv":
      // `env` with anything after it runs that.
      return head === "printenv" || args.every((arg) => arg === "-0" || arg === "--null");
    case "sed": {
      const scripts = args.filter((arg) => !arg.startsWith("-"));
      const flags = args.filter((arg) => arg.startsWith("-"));
      return flags.every((flag) => /^-[nEr]+$/.test(flag)) && SED_SCRIPT.test(scripts[0] ?? "");
    }
    case "node":
      return args.length === 1 && /^(--version|-v)$/.test(args[0] as string);
    case "npm":
    case "pnpm":
      return PACKAGE_READ.test(args[0] ?? "");
    case "git": {
      // Only the folder may be chosen before the subcommand: `-c` can make any reading command run a program.
      const rest = args[0] === "-C" ? args.slice(2) : args;
      const [sub, ...options] = rest;
      if (sub === undefined || options.some((arg) => GIT_ACTS.test(arg))) return false;
      if (GIT_READ.test(sub)) return true;
      if (sub === "branch") return options.every((arg) => /^(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose)$/.test(arg));
      if (sub === "remote") return options.length === 0 || options[0] === "-v" || options[0] === "show" || options[0] === "get-url";
      return false;
    }
    case "gh": {
      if (has(/^(-w|--web)$/)) return false;
      const [group, sub] = args;
      if (group === "api") return !ghWrites(segment.words.join(" "));
      if (group === "repo") return sub === "view" || sub === "list";
      if (group === "run") return sub === "view" || sub === "list";
      return /^(pr|issue|release)$/.test(group ?? "") && /^(view|list|status|checks|diff)$/.test(sub ?? "");
    }
    case "curl":
      // A fetch that prints what it got. Writing it to a file, or sending anything, is not a read.
      return !has(/^(-[a-zA-Z]*[oOdFTX]|--(output|remote-name|data|form|upload-file|request|config|cookie-jar|dump-header|trace))/) && !has(/^-K/);
    case "wget":
      // A plain fetch is a read, as this node has always counted it; naming a file to write, or sending, is not.
      return !has(/^--(post|method|output-|append-output)/) &&
        args.every((arg, index) => !/^-[a-zA-Z]*[oaO]/.test(arg) || /O-$/.test(arg) || (arg.endsWith("O") && args[index + 1] === "-"));
    default:
      return false;
  }
}

/** A fetch whose only other effect is a file it saves here. */
function savesAFetch(segment: ShellSegment): boolean {
  const head = programName(segment.words[0] ?? "");
  return head === "curl" || head === "wget";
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
const EXTERNAL_WRITE_FORM =
  /\b(git\s+push|npm\s+publish|pnpm\s+publish|docker\s+push)\b|\b(curl|wget)\b[^|;&]*(-X\s*(POST|PUT|PATCH|DELETE)|-d\b|--data|--form|-F\b|-T\b|--upload-file|--post-data|--post-file|--method)/i;
/**
 * `gh pr|issue|release|api`, and the rest of the segment after it.
 *
 * Read per segment, so the subcommand is the one that follows `gh`, not a word further along the line.
 */
const GH_COMMAND = /\bgh\s+(pr|issue|release|api)\b(.*)$/i;
/**
 * The `gh` subcommands that only read. Named rather than inferred, and every other subcommand of these groups is a
 * write: `gh pr checkout` changes the working tree and `gh pr merge` changes GitHub, and a subcommand this list has
 * never heard of is read the conservative way.
 */
const GH_READ_SUBCOMMAND = /^\s+(view|list|status|checks|diff)\b/i;
/** An explicit HTTP method on `gh api`: `-X POST`, `-XPOST`, `--method POST`, `--method=POST`. */
const GH_API_METHOD = /(?:^|\s)(?:-X|--method)(?:\s+|=)?['"]?([A-Za-z]+)/;
/** The flags that give `gh api` a body, which makes it a POST unless a method says otherwise. */
const GH_API_BODY = /(?:^|\s)(?:-f|-F|--field|--raw-field|--input)(?:\s|=|$)/;

/** Whether one segment of a line is a `gh` call that changes something. */
function ghWrites(segment: string): boolean {
  const gh = GH_COMMAND.exec(segment);
  if (gh === null) return false;
  const rest = gh[2] ?? "";
  if ((gh[1] ?? "").toLowerCase() !== "api") return !GH_READ_SUBCOMMAND.test(rest);
  const method = GH_API_METHOD.exec(rest)?.[1]?.toUpperCase();
  if (method !== undefined) return method !== "GET" && method !== "HEAD";
  return GH_API_BODY.test(rest);
}

/**
 * Whether a command changes something outside this node: pushes, publishes, uploads, writes to GitHub, or runs
 * somewhere else.
 *
 * What the effect ledger follows, and the external half of `classifyCommand`. Deleting a folder is destructive and
 * still inside the node, so it is not here; `git push --force` is both, and it is. A read that happens to use the
 * network — `gh pr view`, `gh api` with no body, a plain fetch — is not.
 */
export function changesSomethingOutside(command: string): boolean {
  const text = command.trim();
  return (
    readShellLine(text).segments.some((segment) => EXTERNAL_WRITE_HEAD.test(programName(unwrapped(segment.words)[0] ?? ""))) ||
    EXTERNAL_WRITE_FORM.test(text) ||
    text.split(/&&|\|\||;|\|/u).some(ghWrites)
  );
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

/**
 * Describe a command without judging it.
 *
 * The order matters and is stated so it can be argued with: destructive beats external beats
 * package-manager beats build beats read-only. `git push --force` is destructive *and* external, and
 * the destructive reading is the one worth showing a person afterwards.
 */
export function classifyCommand(command: string): CommandClassification {
  const text = command.trim();
  const line = readShellLine(text);
  const heads = line.segments.map((segment) => programName(unwrapped(segment.words)[0] ?? ""));
  const destructive = line.segments.some((segment) => destroys(segment.words)) || DESTRUCTIVE_FORM.test(text);
  const external =
    heads.some((head) => EXTERNAL_HEAD.test(head)) ||
    EXTERNAL_FORM.test(text) ||
    /\bgh\s+(repo|run|workflow|secret|variable|gist)\b/i.test(text) ||
    heads.some((head) => EXTERNAL_WRITE_HEAD.test(head));
  const externalWrite = changesSomethingOutside(text);
  // Every command in the line, not just one of them: `ls && npm install` installs.
  const readOnly = !line.substitutes && line.segments.length > 0 && line.segments.every(onlyReads);
  // What a fetch brings back and only saves stays local; handed to another program it could send anything anywhere.
  const onlySaved = !line.substitutes && line.segments.every((segment) => onlyReads(segment) || savesAFetch(segment));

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
  | "CAPABILITY_NOT_DISCOVERED";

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
