/**
 * Reading a command line the way a shell would split it, as far as a permission decision needs.
 *
 * Not a shell, and it fails closed. It models plain words, quotes, escapes, `;`, `|`, `&&`, `||`, `&` and simple
 * redirections. Anything else (substitution, subshells, compound commands, comments, here-documents, ANSI-C quoting,
 * line continuations, control characters and the like) makes the line `opaque`: nobody may then treat it as a read or
 * cover it with a remembered permission. The segments of an opaque line are still returned, over-approximated, so that
 * a delete hidden in one is still found.
 *
 * The line may be run by `/bin/sh`, by the person's own shell in a terminal, or on Windows by cmd.exe or PowerShell,
 * so a construct any of them reads differently is opaque too.
 */

export interface ShellSegment {
  /** The words of one command, quotes and escapes removed. Redirections are not words. */
  words: readonly string[];
  /** Writes a file through `>`, `>>` or similar. A copy of one stream to another (`2>&1`) and the null device are not. */
  writes: boolean;
  /** Has a word the shell rewrites before the program sees it: a variable, braces, a glob, `~` or `!`. */
  expands: boolean;
  /** One of those rewrites could produce a flag: anything but a glob that starts with an ordinary character. */
  injects: boolean;
  /** Takes its input from a file, or runs in the background: more than the words say. */
  redirected: boolean;
}

export interface ShellLine {
  segments: readonly ShellSegment[];
  /** Holds something this reader does not model, so what the line does cannot be told from its segments. */
  opaque: boolean;
}

/** Words that open or continue a compound command, so the words after them are commands of their own. */
export const SHELL_KEYWORDS: ReadonlySet<string> = new Set([
  "if", "then", "else", "elif", "fi", "for", "foreach", "while", "until", "do", "done", "case", "esac", "select",
  "function", "coproc", "repeat", "end", "time", "!", "{", "}", "[[", "]]",
]);

/** Characters cmd.exe acts on even inside what a POSIX shell would read as single quotes. */
const CMD_ACTS_ON = /[&|<>^%!()"\n]/;

export function readShellLine(command: string, platform: NodeJS.Platform = process.platform): ShellLine {
  const windows = platform === "win32";
  const text = command.trim();
  const segments: ShellSegment[] = [];
  // Control characters are data to one shell and space or a new line to another.
  let opaque = /[^\P{Cc}\t\n]/u.test(text);
  // cmd.exe expands `%NAME%` even inside quotes; PowerShell reads typographic quotes and dashes as ASCII ones.
  if (windows && /%|[\u2013-\u2015\u2018-\u201f\u2028\u2029]/.test(text)) opaque = true;
  let words: string[] = [];
  let writes = false;
  let expands = false;
  let injects = false;
  let redirected = false;
  let word = "";
  let started = false;
  /** The current word has a quoted or escaped part, so it is not a keyword or a stream number. */
  let quoted = false;
  let wordExpands = false;
  /** The next word finished is where output goes, not an argument. */
  let redirect: "write" | "read" | undefined;
  let quote: "'" | '"' | undefined;

  const harmless = (target: string): boolean => target === "/dev/null" || (windows && target.toLowerCase() === "nul");
  const endWord = (): void => {
    if (!started) return;
    if (redirect === "write") {
      if (wordExpands || !harmless(word)) writes = true;
    } else if (redirect === undefined) {
      if (words.length === 0) {
        // A program name the shell has yet to work out, or a word that starts a compound command.
        if (wordExpands || (!quoted && (SHELL_KEYWORDS.has(word) || /^[=^@]/.test(word)))) opaque = true;
        if (windows && /[,;=]/.test(word)) opaque = true;
      }
      words.push(word);
    }
    redirect = undefined;
    word = "";
    started = false;
    quoted = false;
    wordExpands = false;
  };
  const endSegment = (): void => {
    endWord();
    if (redirect !== undefined) opaque = true;
    redirect = undefined;
    if (words.length > 0 || writes) segments.push({ words, writes, expands, injects, redirected });
    words = [];
    writes = false;
    expands = false;
    injects = false;
    redirected = false;
  };
  const expand = (glob = false): void => {
    if (!glob || word === "" || word.startsWith("-") || /^[*?[]/.test(word)) injects = true;
    expands = true;
    wordExpands = true;
  };
  /** `$` outside single quotes: a plain variable is an expansion, and every other form is not modelled. */
  const dollar = (index: number): void => {
    const rest = text.slice(index + 1);
    if (/^[([]/.test(rest) || (quote === undefined && /^['"]/.test(rest))) opaque = true;
    else if (rest.startsWith("{") && !/^\{[A-Za-z_]\w*\}/.test(rest)) opaque = true;
    expand();
  };
  /** `!` followed by something is history expansion in an interactive shell. */
  const bang = (index: number): void => {
    if (!/^($|[\s=("])/.test(text.slice(index + 1))) {
      opaque = true;
      expand();
    }
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    const next = text[index + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else {
        // fish lets `\'` stay inside single quotes; cmd.exe does not see single quotes at all.
        if ((char === "\\" && next === "'") || (windows && CMD_ACTS_ON.test(char))) opaque = true;
        word += char;
      }
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && !windows && next !== undefined && '"\\$`\n'.includes(next)) {
        if (next === "\n") opaque = true;
        else word += next;
        index += 1;
      } else {
        if (char === "`") opaque = true;
        else if (char === "$") dollar(index);
        else if (char === "!") bang(index);
        word += char;
      }
      continue;
    }
    if (char === "\\" && !windows) {
      // A trailing backslash or a continued line joins text this reader would keep apart.
      if (next === undefined || next === "\n") opaque = true;
      else {
        word += next;
        started = true;
        quoted = true;
      }
      index += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
      quoted = true;
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
    } else if (char === "\n" || char === ";" || char === "|") {
      // `;;` and `;&` belong to `case`.
      if (char === ";" && (next === ";" || next === "&")) opaque = true;
      endSegment();
      if (char === "|" && (next === "|" || next === "&")) index += 1;
    } else if (char === "&") {
      if (next === "&") {
        endSegment();
        index += 1;
      } else {
        // `&>` redirects in bash and backgrounds in sh, where the words after it are another command.
        if (next === ">" || next === "|" || next === "!") opaque = true;
        endWord();
        redirected = true;
        endSegment();
      }
    } else if (char === ">" || char === "<") {
      // A number written against the arrow names the stream, not an argument.
      if (!quoted && /^\d+$/.test(word)) {
        word = "";
        started = false;
      }
      endWord();
      if (next === "(") {
        opaque = true;
      } else if (char === "<" && /^&(\d+|-)(?=$|[\s;|&<>])/.test(text.slice(index + 1))) {
        redirected = true;
        index += (/^&(\d+|-)/.exec(text.slice(index + 1)) as RegExpExecArray)[0].length;
      } else if (char === "<") {
        // `<<` is a here-document or a here-string; `<>` opens for writing too.
        if (next === "<") opaque = true;
        redirect = next === ">" ? "write" : "read";
        if (redirect === "read") redirected = true;
        if (next === ">" || next === "<") index += 1;
      } else {
        const copy = /^&(\d+|-)(?=$|[\s;|&<>])/.exec(text.slice(index + 1));
        if (copy !== null) index += copy[0].length;
        else {
          redirect = "write";
          if (next === ">" || next === "|" || next === "&") index += 1;
        }
      }
    } else if (char === "`" || char === "(" || char === ")") {
      opaque = true;
      endSegment();
    } else if (char === "#" && !started) {
      // A comment to most shells and ordinary words to zsh at a prompt or to cmd.exe: nothing after it is certain.
      opaque = true;
      const end = text.indexOf("\n", index);
      index = (end === -1 ? text.length : end) - 1;
    } else {
      if (char === "$") dollar(index);
      else if (char === "!") bang(index);
      else if ("{}".includes(char)) expand();
      else if ("*?[".includes(char)) expand(true);
      // A home folder, at the start of a word or after `=` or `:`. It can only become a path, never a flag.
      else if (char === "~" && (!started || /[=:]$/.test(word))) {
        expands = true;
        wordExpands = true;
      }
      if (windows && (char === "^" || (char === "@" && !started))) opaque = true;
      word += char;
      started = true;
    }
  }
  if (quote !== undefined) opaque = true;
  endSegment();
  return { segments, opaque };
}

/**
 * Every run of words in a line that could be a command, with quoting ignored.
 *
 * Only for looking for something dangerous in an opaque line, where finding too much costs a question and finding too
 * little runs a delete.
 */
export function looseCommands(command: string): readonly (readonly string[])[] {
  const joined = command.replace(/[\\^`]\r?\n/g, "").replace(/\$\{?IFS\}?/g, " ");
  return [joined, joined.replace(/,/g, " ")].flatMap((text) =>
    text
      .split(/[\n\r;&|(){}`<>]+/)
      .map((piece) => piece.replace(/\$(?=['"])|['"^]|\\/g, "").split(/\s+/).filter((word) => word !== ""))
      .filter((words) => words.length > 0),
  );
}

/** The program a word names, without its folder or a Windows extension. */
export function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}
