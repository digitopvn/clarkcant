/**
 * Which forms of a command only read.
 *
 * Each program lists the flags it may be given and still be a read. A flag that is not listed, including a shortened
 * spelling of a listed one, means not a read: programs keep gaining options that write, send or run something, and
 * many accept any unambiguous beginning of a long one.
 */
import { type ShellSegment, programName } from "@clarkcant/core";

interface FlagSpec {
  /** Letters that may stand alone or bundled. */
  short?: string;
  /** Letters that take a value, attached or as the next word. */
  shortValue?: string;
  /** Long flags that take nothing, or a value only after `=`. */
  long?: string;
  /** Long flags that take one value, after `=` or as the next word. */
  longValue?: string;
  /** Long flags that take the next two words. */
  longPair?: string;
  /** `-20` means a count. */
  count?: boolean;
}

/** The words that are not flags, and each flag's value, or nothing when some flag is not listed. */
function readArgs(args: readonly string[], spec: FlagSpec): { operands: string[]; values: [string, string][] } | undefined {
  const names = (list: string | undefined): Set<string> => new Set((list ?? "").split(" "));
  const long = names(spec.long);
  const longValue = names(spec.longValue);
  const longPair = names(spec.longPair);
  const operands: string[] = [];
  const values: [string, string][] = [];
  /*
   * The next word as a flag's value. Never one that looks like a flag: where the program takes that value only
   * attached, or not at all, it would read the word as the flag it looks like.
   */
  let index = 0;
  const following = (): string | undefined => {
    const value = args[++index];
    return value !== undefined && value.length > 1 && value.startsWith("-") ? undefined : value;
  };
  for (; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--") {
      operands.push(...args.slice(index + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const at = arg.indexOf("=");
      const name = arg.slice(2, at === -1 ? undefined : at);
      if (longValue.has(name)) {
        const value = at === -1 ? following() : arg.slice(at + 1);
        if (value === undefined) return undefined;
        values.push([name, value]);
      } else if (longPair.has(name) && at === -1) {
        if (following() === undefined || following() === undefined) return undefined;
      }
      else if (!long.has(name)) return undefined;
    } else if (arg.length > 1 && arg.startsWith("-")) {
      if (spec.count === true && /^-\d+$/.test(arg)) continue;
      for (let at = 1; at < arg.length; at += 1) {
        const letter = arg[at] as string;
        if (spec.shortValue?.includes(letter) === true) {
          const value = at + 1 < arg.length ? arg.slice(at + 1) : following();
          if (value === undefined) return undefined;
          values.push([letter, value]);
          break;
        }
        if (spec.short?.includes(letter) !== true) return undefined;
      }
    } else operands.push(arg);
  }
  return { operands, values };
}

const LS: FlagSpec = {
  short: "1aAbBcCdDfFgGhHiklLmnNopqQrRsStuUvxXZ",
  long: "all almost-all human-readable recursive color classify directory inode reverse size group-directories-first full-time",
  longValue: "sort time time-style",
};

/**
 * Programs with nothing that acts, so a word the shell rewrites cannot turn one into something that does. `echo` and
 * `cd` take anything.
 */
const PLAIN_READERS: Readonly<Record<string, FlagSpec | "any">> = {
  echo: "any",
  cd: "any",
  ls: LS,
  dir: LS,
  cat: { short: "AbeEnstTuv", long: "number number-nonblank show-all show-ends show-tabs squeeze-blank show-nonprinting" },
  type: { short: "afptP" },
  head: { short: "qvz", shortValue: "nc", long: "quiet verbose", longValue: "lines bytes", count: true },
  tail: { short: "fFqvz", shortValue: "nc", long: "follow quiet verbose retry", longValue: "lines bytes", count: true },
  wc: { short: "clmwL", long: "bytes chars lines words max-line-length" },
  stat: { short: "Lfxt", shortValue: "c", long: "dereference file-system terse", longValue: "format printf" },
  pwd: { short: "LP" },
  whoami: {},
  which: { short: "as", long: "all" },
  ps: {
    short: "aAcdefFHjlLMTuwxyZ",
    shortValue: "CgGoOpqstU",
    long: "forest no-headers headers",
    longValue: "sort pid ppid format user",
  },
  df: { short: "ahHiklPT", shortValue: "tx", long: "all human-readable inodes local total print-type", longValue: "type" },
  du: {
    short: "abchHklLmsx",
    shortValue: "dt",
    long: "all apparent-size bytes human-readable summarize total one-file-system",
    longValue: "max-depth exclude threshold",
  },
  grep: {},
  egrep: {},
  fgrep: {},
  jq: {
    short: "acCejMnrRsS",
    shortValue: "fL",
    long: "ascii-output compact-output color-output exit-status join-output monochrome-output null-input raw-output raw-input slurp sort-keys tab",
    longValue: "indent from-file",
    longPair: "arg argjson slurpfile rawfile",
  },
  cut: { short: "nsz", shortValue: "bcdf", long: "complement only-delimited", longValue: "bytes characters delimiter fields output-delimiter" },
  tr: { short: "cCdst", long: "complement delete squeeze-repeats truncate-set1" },
  nl: { short: "p", shortValue: "bdfhilnsvw" },
};
const GREP: FlagSpec = {
  short: "abcEFGhHiILnoPqrRsTUvwxzZ",
  shortValue: "ABCdDefm",
  long: "color colour recursive ignore-case line-number count files-with-matches files-without-match invert-match word-regexp line-regexp extended-regexp fixed-strings perl-regexp only-matching quiet silent no-messages with-filename no-filename text",
  longValue: "include exclude exclude-dir max-count context after-context before-context regexp file",
  count: true,
};

const RG: FlagSpec = {
  short: "cFhHiILlnNopPqsSuUvwx.",
  shortValue: "ABCdeEfgjmMrtT",
  long: "files hidden no-ignore no-ignore-vcs json stats count count-matches files-with-matches files-without-match line-number no-line-number no-heading heading ignore-case smart-case case-sensitive fixed-strings word-regexp line-regexp multiline pcre2 follow vimgrep only-matching trim column no-filename with-filename type-list invert-match no-messages quiet pretty null",
  longValue: "glob iglob type type-not context after-context before-context sort sortr color max-count max-depth max-columns regexp file",
};

const DIFF_FLAGS = {
  short: "pubwsiqRamMCcz",
  shortValue: "nUSGL",
  long: "patch no-patch stat numstat shortstat name-only name-status raw summary oneline graph all decorate cached staged abbrev-commit no-color color first-parent no-merges merges follow reverse word-diff ignore-all-space ignore-space-change relative left-right cherry-pick count branches tags remotes regexp-ignore-case full-history find-renames exit-code quiet check no-renames pretty merge-base",
  longValue: "max-count since until after before author committer grep format date unified diff-filter skip",
  count: true,
} satisfies FlagSpec;

/** `git` subcommands that read, with the flags they may be given and still only read. */
const GIT_READS: Readonly<Record<string, FlagSpec>> = {
  status: { short: "sbzv", shortValue: "u", long: "short branch porcelain long untracked-files ignored show-stash ahead-behind no-ahead-behind verbose" },
  log: DIFF_FLAGS,
  diff: DIFF_FLAGS,
  show: DIFF_FLAGS,
  "rev-parse": {
    short: "q",
    long: "show-toplevel abbrev-ref short verify is-inside-work-tree git-dir show-prefix symbolic-full-name quiet absolute-git-dir git-common-dir show-cdup is-bare-repository all branches tags remotes",
  },
  "ls-files": {
    short: "cdmosukiztv",
    shortValue: "xX",
    long: "cached deleted modified others ignored stage unmerged killed exclude-standard full-name error-unmatch",
    longValue: "exclude exclude-from",
  },
  blame: { short: "bceflnpstwCM", shortValue: "L", long: "porcelain line-porcelain show-email show-name show-number", longValue: "date" },
  describe: { long: "tags all always long abbrev dirty exact-match contains first-parent", longValue: "match exclude candidates" },
  grep: {
    short: "acEFGhHiIlLnopPqrvwWz",
    shortValue: "ABCef",
    long: "line-number ignore-case files-with-matches files-without-match name-only count word-regexp extended-regexp fixed-strings perl-regexp cached untracked heading break full-name color no-color invert-match and or not quiet",
    longValue: "max-depth context after-context before-context",
    count: true,
  },
};

const FIND_ALONE = new Set("-print -print0 -prune -not -and -or -a -o -L -H -P -ls -follow -xdev -mount -depth -daystart -readable -writable -executable -empty -nouser -nogroup -quit -true -false".split(" "));
const FIND_VALUE = new Set("-name -iname -path -ipath -wholename -iwholename -regex -iregex -regextype -type -xtype -maxdepth -mindepth -size -mtime -mmin -ctime -cmin -atime -amin -newer -user -group -uid -gid -perm -links -inum -samefile -lname -ilname -printf".split(" "));

function findReads(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (FIND_VALUE.has(arg)) index += 1;
    else if (arg.startsWith("-") && !FIND_ALONE.has(arg)) return false;
  }
  return true;
}

const SED_SCRIPT = /^((\d+|\$)(,(\d+|\$))?)?[pdq=]$|^s([/|#,])(?:\\.|(?!\5)[^\\\n])*\5(?:\\.|(?!\5)[^\\\n])*\5[gpiI0-9]*$/;

const GH_FLAGS: FlagSpec = {
  short: "c",
  shortValue: "RqtLslAaSBHjbu",
  long: "comments watch required log log-failed exit-status name-only patch draft",
  longValue: "repo json jq template limit state label author assignee search base head job workflow branch event status user interval",
};

/** `gh api` with nothing that gives the request a body, another method or another host. */
function ghApiReads(args: readonly string[]): boolean {
  const read = readArgs(args, {
    short: "i",
    shortValue: "XHqtp",
    long: "paginate slurp include silent verbose",
    longValue: "method header jq template cache preview",
  });
  return (
    read !== undefined &&
    read.operands.every((operand) => !operand.includes("://")) &&
    read.values.every(([name, value]) =>
      name === "X" || name === "method" ? /^(get|head)$/i.test(value) : !((name === "H" || name === "header") && value.startsWith("@")),
    )
  );
}

/** Whether a `gh` call, read from the words after `gh`, changes something on GitHub. */
export function ghWrites(args: readonly string[]): boolean {
  const [group, sub] = args;
  if (group === "api") {
    if (ghApiReads(args.slice(1))) return false;
    // A stated GET or HEAD sends nothing that changes anything, whatever else is on the line.
    const line = args.slice(1).join(" ");
    const methods = [...line.matchAll(/(?:^|\s)(?:-[a-zA-Z]*X|--method)[\s=]*([A-Za-z]+)/g)].map((found) => (found[1] as string).toUpperCase());
    return methods.length === 0 || methods.some((method) => method !== "GET" && method !== "HEAD");
  }
  if (group !== "pr" && group !== "issue" && group !== "release") return false;
  return !/^(view|list|status|checks|diff)$/.test(sub ?? "");
}

const CURL_READ: FlagSpec = {
  short: "sSLfIivkg46N#",
  shortValue: "HAemrw",
  long: "silent show-error location fail fail-with-body head include verbose insecure compressed globoff no-progress-meter ipv4 ipv6",
  longValue: "header user-agent referer max-time connect-timeout retry retry-delay range write-out url",
};

/** A value that names a file to send, or a format that writes one. */
const curlValueActs = ([name, value]: [string, string]): boolean =>
  // `--url @file` requests every line of the file.
  (name === "url" && value.startsWith("@")) ||
  ((name === "H" || name === "header") && value.startsWith("@")) ||
  ((name === "w" || name === "write-out") && (value.startsWith("@") || value.includes("%output")));

const WGET_READ: FlagSpec = {
  short: "qSv",
  shortValue: "tTUO",
  long: "quiet no-verbose verbose server-response spider no-check-certificate show-progress no-cache",
  longValue: "timeout tries user-agent header output-document",
};

/** wget's `-nv`, `-nc` and the like are one flag each, not a bundle. */
const wgetArgs = (args: readonly string[]): readonly string[] =>
  // After `-O` the same word is the name of the file to write.
  args.filter((arg, index) => !/^-n[vcdHp]$/.test(arg) || /^(-[a-zA-Z]*O|--output-document)$/.test(args[index - 1] ?? ""));

/** Whether a fetch prints or saves what it got and sends nothing of this machine's. */
export function savesAFetch(words: readonly string[]): boolean {
  const head = programName(words[0] ?? "");
  const args = words.slice(1);
  if (head === "curl") {
    const read = readArgs(args, {
      ...CURL_READ,
      short: `${CURL_READ.short}OJR`,
      shortValue: `${CURL_READ.shortValue}ocD`,
      long: `${CURL_READ.long} remote-name remote-header-name create-dirs remote-time`,
      longValue: `${CURL_READ.longValue} output cookie-jar dump-header etag-save output-dir trace trace-ascii stderr libcurl`,
    });
    return read !== undefined && !read.values.some(curlValueActs);
  }
  if (head !== "wget") return false;
  return (
    readArgs(wgetArgs(args), {
      ...WGET_READ,
      shortValue: `${WGET_READ.shortValue}oaP`,
      longValue: `${WGET_READ.longValue} output-file append-output directory-prefix save-cookies`,
    }) !== undefined
  );
}

function gitReads(args: readonly string[]): boolean {
  // Only the folder may be chosen before the subcommand: `-c` can make any reading command run a program.
  const [sub, ...options] = args[0] === "-C" ? args.slice(2) : args;
  if (sub === undefined) return false;
  if (sub === "branch") return options.every((arg) => /^(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose)$/.test(arg));
  if (sub === "remote") {
    const [first, ...rest] = options;
    if (first === undefined) return true;
    if (first === "-v" || first === "--verbose") return rest.length === 0;
    return (first === "show" || first === "get-url") && rest.every((arg) => !arg.startsWith("-") || /^(-n|--push|--all)$/.test(arg));
  }
  const spec = Object.hasOwn(GIT_READS, sub) ? GIT_READS[sub] : undefined;
  return spec !== undefined && readArgs(options, spec) !== undefined;
}

/**
 * Whether one command only reads. Named programs and, for those that can also act, only their reading forms; anything
 * unrecognised is not a read, which is the direction that keeps an effect from running unasked.
 */
export function onlyReads(segment: ShellSegment, platform: NodeJS.Platform): boolean {
  if (segment.writes) return false;
  const [first, ...args] = segment.words;
  if (first === undefined || first.includes("=")) return false;
  const head = programName(first);
  // A program named by a path may be anybody's file that happens to share a reader's name.
  if (/[/\\]/.test(first) && !/^\/(usr\/)?(local\/)?s?bin\/[^/]+$/.test(first)) return false;
  if (head === "grep" || head === "egrep" || head === "fgrep") return readArgs(args, GREP) !== undefined;
  const plain = Object.hasOwn(PLAIN_READERS, head) ? PLAIN_READERS[head] : undefined;
  if (plain !== undefined) return plain === "any" || readArgs(args, plain) !== undefined;
  // From here on a flag decides, so a word the shell rewrites could be any flag.
  if (segment.injects) return false;
  switch (head) {
    case "rg":
      return readArgs(args, RG) !== undefined;
    case "find":
      return findReads(args);
    case "tree":
      // tree takes the value of -L, -I and -P from the next word and reads on through the bundle, so `-Po name` writes
      // a file. Only the lone flag and its value are understood.
      return readArgs(args.filter((arg, index) => !/^-[LIP]$/.test(arg) && !(/^-[LIP]$/.test(args[index - 1] ?? "") && !arg.startsWith("-"))), {
        short: "aAdfFghinpsuxCDJNSl",
        long: "dirsfirst prune gitignore noreport",
        longValue: "filelimit",
      }) !== undefined;
    case "file":
      return readArgs(args, { short: "bhikLNprs", long: "brief mime mime-type mime-encoding dereference no-dereference" }) !== undefined;
    case "sort":
      // Windows' own `sort` writes with `/o`.
      return (
        !(platform === "win32" && args.some((arg) => arg.startsWith("/"))) &&
        readArgs(args, {
          short: "bcCdfghimMnrRsuVz",
          shortValue: "ktS",
          long: "ignore-leading-blanks dictionary-order ignore-case general-numeric-sort human-numeric-sort month-sort numeric-sort reverse version-sort unique stable check merge zero-terminated",
          longValue: "key field-separator buffer-size",
        }) !== undefined
      );
    case "uniq": {
      // A second name is the file it writes to, and a pattern can become two names.
      if (segment.expands) return false;
      const read = readArgs(args, {
        short: "cdDiuz",
        shortValue: "fsw",
        long: "count repeated ignore-case unique zero-terminated",
        longValue: "skip-fields skip-chars check-chars",
        count: true,
      });
      return read !== undefined && read.operands.length <= 1;
    }
    case "printenv":
      return readArgs(args, { short: "0", long: "null" }) !== undefined;
    case "env":
      // `env` with anything after it runs that.
      return args.every((arg) => arg === "-0" || arg === "--null");
    case "sed": {
      const read = readArgs(args, { short: "nEr", long: "quiet silent" });
      return read !== undefined && SED_SCRIPT.test(read.operands[0] ?? "");
    }
    case "node":
      return args.length === 1 && /^(--version|-v)$/.test(args[0] as string);
    case "npm":
    case "pnpm":
      return (
        /^(list|why|outdated|ls)$/.test(args[0] ?? "") &&
        readArgs(args.slice(1), {
          short: "aDglPr",
          long: "all dev global json long parseable prod recursive",
          longValue: "depth filter",
        }) !== undefined
      );
    case "git":
      return gitReads(args);
    case "gh": {
      const [group, sub] = args;
      if (group === "api") return ghApiReads(args.slice(1));
      const reads =
        group === "repo" || group === "run"
          ? sub === "view" || sub === "list"
          : /^(pr|issue|release)$/.test(group ?? "") && /^(view|list|status|checks|diff)$/.test(sub ?? "");
      return reads && readArgs(args.slice(2), GH_FLAGS) !== undefined;
    }
    case "curl": {
      const read = readArgs(args, CURL_READ);
      return read !== undefined && !read.values.some(curlValueActs);
    }
    case "wget": {
      // wget saves what it fetches unless it is told to print it, or only to look.
      const read = readArgs(wgetArgs(args), WGET_READ);
      if (read === undefined) return false;
      const outputs = read.values.filter(([name]) => name === "O" || name === "output-document");
      return outputs.length === 0 ? args.includes("--spider") : outputs.every(([, value]) => value === "-");
    }
    default:
      return false;
  }
}
