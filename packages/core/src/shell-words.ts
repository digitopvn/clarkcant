/**
 * Reading a command line the way a shell would split it, as far as a permission decision needs.
 *
 * Not a shell: it answers which commands a line runs, what each one's words are, and whether anything in it could make
 * the line do more than those words say (writing through a redirection, running a substituted command, a word the shell
 * expands into something else). Where it cannot be sure it says so, and the caller takes the stricter answer.
 */

export interface ShellSegment {
  /** The words of one command, quotes and escapes removed. Redirections are not words. */
  words: readonly string[];
  /** Writes a file through `>`, `>>`, `&>` or similar. A copy of one stream to another (`2>&1`) and `/dev/null` are not. */
  writes: boolean;
  /** Has a word the shell rewrites before the program sees it: a variable, braces, or `$'…'`. */
  expands: boolean;
}

export interface ShellLine {
  segments: readonly ShellSegment[];
  /** Runs a command inside another one (`$(…)`, backticks, `<(…)`, `(…)`), or has a quote that never closes. */
  substitutes: boolean;
}

const HARMLESS_TARGET = /^(\/dev\/null|nul)$/i;

export function readShellLine(command: string): ShellLine {
  const segments: ShellSegment[] = [];
  let substitutes = false;
  let words: string[] = [];
  let writes = false;
  let expands = false;
  let word = "";
  let started = false;
  /** The next word finished is where output goes, not an argument. */
  let redirect: "write" | "read" | undefined;
  let quote: "'" | '"' | undefined;

  const endWord = (): void => {
    if (!started) return;
    if (redirect === "write") {
      if (!HARMLESS_TARGET.test(word)) writes = true;
    } else if (redirect === undefined) words.push(word);
    redirect = undefined;
    word = "";
    started = false;
  };
  const endSegment = (): void => {
    endWord();
    if (redirect === "write") writes = true;
    redirect = undefined;
    if (words.length > 0 || writes) segments.push({ words, writes, expands });
    words = [];
    writes = false;
    expands = false;
  };

  const text = command.trim();
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    const next = text[index + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        word += next;
        index += 1;
      } else {
        if (char === "`" || (char === "$" && next === "(")) substitutes = true;
        else if (char === "$") expands = true;
        word += char;
      }
      continue;
    }
    if (char === "\\") {
      started = true;
      if (next !== undefined && next !== "\n") word += next;
      index += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
    } else if (char === "\n" || char === ";" || char === "|") {
      endSegment();
      if (char === "|" && (next === "|" || next === "&")) index += 1;
    } else if (char === "&") {
      if (next === ">") {
        endWord();
        redirect = "write";
        index += text[index + 2] === ">" ? 2 : 1;
      } else {
        endSegment();
        if (next === "&") index += 1;
      }
    } else if (char === ">" || char === "<") {
      // A number written against the arrow names the stream, not an argument.
      if (/^\d+$/.test(word)) {
        word = "";
        started = false;
      }
      endWord();
      if (next === "(") {
        substitutes = true;
        continue;
      }
      if (char === "<") {
        // `<>` opens for writing too; `<<` is a here-document whose body this reader does not follow.
        if (next === "<") substitutes = true;
        redirect = next === ">" ? "write" : "read";
        if (next === ">" || next === "<") index += 1;
        continue;
      }
      if (next === "&" && /[\d-]/.test(text[index + 2] ?? "")) {
        index += 2;
        continue;
      }
      redirect = "write";
      if (next === ">" || next === "|" || next === "&") index += 1;
    } else if (char === "`" || char === "(" || char === ")") {
      substitutes = true;
      endWord();
    } else if (char === "$" && next === "(") {
      substitutes = true;
      started = true;
    } else {
      if (char === "$" || char === "{") expands = true;
      word += char;
      started = true;
    }
  }
  if (quote !== undefined) substitutes = true;
  endSegment();
  return { segments, substitutes };
}

/** The program a word names, without its folder or a Windows extension. */
export function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
}
